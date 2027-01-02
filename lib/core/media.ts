import { createHash, randomUUID } from "node:crypto";
import {
  createReadStream,
  existsSync,
  realpathSync,
  lstatSync,
  statfsSync,
  mkdirSync,
  linkSync,
  unlinkSync,
  statSync,
  readdirSync,
} from "node:fs";
import { readdir, copyFile, constants } from "node:fs/promises";
import { join, basename, dirname, extname, relative, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  all,
  get,
  set,
  one,
  run,
  need,
  root,
  state,
  Problem,
  type Row,
} from "./db";
import { search, details, byId, Missing, Unauthorized } from "./catalog";
import { parsePath, normalize, folderTypes, seasonFolder } from "./names";
export function safe(path: string) {
  const abs = resolve(root, path);
  need(
    !path.startsWith("/") &&
      !path.split("/").includes("..") &&
      (abs === root || abs.startsWith(root + "/")) &&
      abs !== state &&
      !abs.startsWith(state + "/"),
    "Outside media folder.",
  );
  let parent = abs;
  while (!existsSync(parent) && parent !== root) parent = dirname(parent);
  need(
    existsSync(root) && realpathSync(parent) === parent,
    "Check the media mount. Links are not supported.",
  );
  return abs;
}
export async function folders(path: string) {
  const items = await readdir(safe(path), { withFileTypes: true });
  return items
    .filter((e) => e.isDirectory() && !e.name.startsWith("."))
    .map((e) => join(path, e.name))
    .sort();
}
/**
 * Where the library lives and what the first scan covers, never a mounted
 * folder that holds other things. A container hides the host's folder name, so
 * a mount with Movies or TV folders in it counts as the media folder itself.
 */
export function mediaFolders() {
  const names = readdirSync(safe(""), { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith("."))
    .map((e) => e.name)
    .sort();
  const media = names.find((n) => n.toLowerCase() === "media");
  if (media) return { library: media, scan: [media] };
  if (basename(root).toLowerCase() === "media")
    return { library: "", scan: [""] };
  const own = names.filter((n) =>
    /^(movies|films|series|shows|tv([ _-]?shows)?)$/i.test(n),
  );
  return own.length
    ? { library: "", scan: own }
    : { library: "Media", scan: [] };
}
/**
 * Setup used to scan everything mounted. Drops the untouched entries that only
 * that scan can have found outside the media folder. Files are left alone.
 */
function tidy() {
  if (get("tidied")) return;
  const first = one(
    "SELECT status FROM jobs WHERE id=1 AND folder='' AND kind='scan'",
  );
  let resume: string[] = [];
  // Setup saved the library folder in the same step as it queued that scan.
  if (first && one("SELECT k FROM settings WHERE k='library'")) {
    let scanned: string[];
    try {
      scanned = mediaFolders().scan;
    } catch {
      return; // Try again once the mount is back.
    }
    const kept = [
      ...scanned,
      ...(get("library") ? [get("library")] : []),
      ...all("SELECT folder FROM jobs WHERE id>1 AND kind='scan'").map(
        (j) => j.folder,
      ),
    ];
    for (const f of all(
      "SELECT id,path FROM files WHERE status='pending' AND match='null'",
    ))
      if (!kept.some((k) => within(f.path, k)))
        run("DELETE FROM files WHERE id=?", f.id);
    if (["queued", "running"].includes(first.status)) {
      run("UPDATE jobs SET status='done' WHERE id=1");
      resume = scanned;
    }
  }
  set("tidied", "1");
  resume.forEach(enqueue);
}
/** Whole folder names only, so Home never covers Home Movies. "" is the root. */
const within = (path: string, folder: string) =>
  folder === "" || path.startsWith(folder + "/");
export function ignoredFolders(): string[] {
  return all("SELECT folder FROM ignored ORDER BY folder").map((r) => r.folder);
}
const ignored = (path: string) =>
  ignoredFolders().some((folder) => within(path, folder));
const named = (folder: string) => relative(root, safe(folder));
/** Drops the folder's waiting entries and keeps later scans out of it. */
export function ignore(folder: string) {
  const name = named(folder);
  run("INSERT OR IGNORE INTO ignored VALUES(?)", name);
  for (const f of all(
    "SELECT id,path FROM files WHERE status IN ('pending','queued')",
  ))
    if (within(f.path, name)) run("DELETE FROM files WHERE id=?", f.id);
}
export function unignore(folder: string) {
  run("DELETE FROM ignored WHERE folder=?", named(folder));
}
function stamp(path: string) {
  const s = lstatSync(path);
  need(s.isFile(), "Expected a regular file.");
  return [s.dev, s.ino, s.size, s.mtimeMs].join(":");
}
async function hash(path: string) {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(path)) h.update(chunk);
  return h.digest("hex");
}
async function probe(path: string) {
  const { stdout } = await promisify(execFile)(
    "ffprobe",
    [
      "-v",
      "error",
      "-protocol_whitelist",
      "file",
      "-show_streams",
      "-show_format",
      "-of",
      "json",
      path,
    ],
    { timeout: 30000, maxBuffer: 4000000 },
  );
  const { streams, format } = JSON.parse(stdout);
  const video = streams.find(
    (s: Row) => s.codec_type === "video" && !s.disposition?.attached_pic,
  );
  need(video, "No video stream.");
  return {
    width: video.width,
    height: video.height,
    codec: video.codec_name,
    bitrate: Number(format.bit_rate) || 0,
    container: format.format_name,
    duration: Number(format.duration) || 0,
    size: Number(format.size),
    tracks: streams
      .filter((s: Row) => ["audio", "subtitle"].includes(s.codec_type))
      .map((s: Row) => ({
        type: s.codec_type,
        codec: s.codec_name,
        channels: s.channels,
        language: s.tags?.language || "und",
      })),
  };
}
async function* walk(folder: string): AsyncGenerator<string> {
  for (const e of await readdir(safe(folder), { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue;
    const file = join(folder, e.name);
    if (e.isDirectory()) yield* walk(file);
    else if (
      e.isFile() &&
      /\.(mp4|m4v|mov|mkv|avi|webm|mpg|mpeg|ts|m2ts|ogv)$/i.test(file)
    )
      yield file;
  }
}
/** A destination that an unfinished import or rename is still writing. */
const incoming = (path: string) =>
  one("SELECT id FROM moves WHERE dest=? AND done IS NULL", path);
const known = (path: string) =>
  incoming(path) ||
  one("SELECT path FROM locations WHERE path=? OR source=?", path, path);
async function read(path: string) {
  const abs = safe(path),
    before = stamp(abs);
  const digest = await hash(abs);
  if (!one("SELECT hash FROM assets WHERE hash=?", digest))
    run(
      "INSERT OR IGNORE INTO assets VALUES(?,?)",
      digest,
      JSON.stringify(await probe(abs)),
    );
  need(before === stamp(abs), "Changed while scanning.");
  return { stamp: before, hash: digest };
}
export async function scan(folder: string, id: number) {
  for await (const file of walk(folder)) {
    try {
      if (ignored(file) || known(file)) continue;
      if (
        one(
          "SELECT id FROM files WHERE path=? AND stamp=?",
          file,
          stamp(safe(file)),
        )
      )
        continue;
      const now = await read(file);
      // Ignored or imported while it was being read.
      if (ignored(file) || known(file)) continue;
      // A file that changed keeps the match or name chosen for it.
      const old = one("SELECT match,candidates FROM files WHERE path=?", file);
      run(
        "INSERT OR REPLACE INTO files(path,stamp,hash,match,status,candidates) VALUES(?,?,?,?,'pending',?)",
        file,
        now.stamp,
        now.hash,
        old?.match || "null",
        old?.candidates || "[]",
      );
    } catch {
      // A file that an import has just moved away is not unreadable.
      if (existsSync(root + "/" + file))
        run("UPDATE jobs SET errors=errors+1 WHERE id=?", id);
    }
  }
}
const unlooked =
  "SELECT id,path FROM files WHERE status='pending' AND match='null' AND looked=0";
/** Takes a decision on a waiting file. Its import starts at once, and once. */
export function decide(id: number, match: Row) {
  run(
    "UPDATE files SET match=?,status='queued',problem=NULL WHERE id=? AND status='pending'",
    JSON.stringify(match),
    id,
  );
  runImports();
}
/** Matched files that already sit in a library structure need no question. */
function queueStructured() {
  for (const f of pending())
    if (f.status === "pending" && !f.problem && f.match?.remote)
      if (parsePath(f.path).structured) decide(f.id, f.match);
}
/** A title chosen by a person, or taken with one tap. */
export async function choose(id: number, choice: Row) {
  const f = one("SELECT path,status,match FROM files WHERE id=?", id);
  need(f, "Check this file.");
  // A second tap changes nothing.
  if (f.status !== "pending") return JSON.parse(f.match);
  const name = parsePath(f.path);
  const match = await details({
    season: name.season,
    episode: name.episode,
    ...choice,
  });
  decide(id, match);
  return match;
}
/** Tries an import again, or takes the match a file already has. */
export async function retry(id: number, keepBoth = false) {
  const f = one("SELECT * FROM files WHERE id=? AND status='pending'", id);
  if (!f) return;
  need(f.match !== "null", "Match this file first.");
  if (stamp(safe(f.path)) !== f.stamp) {
    const now = await read(f.path);
    run("UPDATE files SET stamp=?,hash=? WHERE id=?", now.stamp, now.hash, id);
  }
  if (keepBoth) run("UPDATE files SET keep_both=1 WHERE id=?", id);
  decide(id, JSON.parse(f.match));
}
const suffixed = (path: string, hash: string, id: number) =>
  path.slice(0, -extname(path).length) +
  " [" +
  hash.slice(0, 10) +
  "-" +
  id +
  "]" +
  extname(path);
/**
 * Links or copies a file to a new name. It never replaces anything: linking
 * onto an existing name fails.
 */
async function place(from: string, to: string, mode: string, digest: string) {
  const src = safe(from),
    dst = safe(to);
  mkdirSync(dirname(dst), { recursive: true });
  safe(to);
  if (mode === "move") {
    need(
      statSync(src).dev === statSync(dirname(dst)).dev,
      "Choose Copy across filesystems.",
    );
    linkSync(src, dst);
    return;
  }
  const disk = statfsSync(dirname(dst));
  need(statSync(src).size <= disk.bavail * disk.bsize, "Not enough space.");
  const tmp = join(dirname(dst), ".marrvelous-" + randomUUID());
  try {
    await copyFile(src, tmp, constants.COPYFILE_EXCL);
    need((await hash(tmp)) === digest, "Copy verification failed.");
    linkSync(tmp, dst);
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp);
  }
}
/** Removes the old name, only while both names are the one unchanged file. */
function release(from: string, to: string, expected: string) {
  const src = safe(from);
  if (
    existsSync(src) &&
    stamp(src) === expected &&
    stamp(safe(to)) === expected
  )
    unlinkSync(src);
}
const record = (file: number, from: string, to: string, mode: string) =>
  Number(
    run(
      "INSERT INTO moves(file,source,dest,mode,at) VALUES(?,?,?,?,?)",
      file,
      from,
      to,
      mode,
      Date.now(),
    ).lastInsertRowid,
  );
const finished = (move: number) =>
  run("UPDATE moves SET done=? WHERE id=?", Date.now(), move);
/**
 * Imports one decided file. Every step can be repeated, so a crash anywhere
 * is picked up by running it again.
 */
async function importFile(f: Row) {
  need(!ignored(f.path), "This folder is ignored.");
  const name = parsePath(f.path);
  let move = one("SELECT * FROM moves WHERE file=? AND done IS NULL", f.id);
  const arrived =
    !!move &&
    existsSync(safe(move.dest)) &&
    (await hash(safe(move.dest))) === f.hash;
  if (!arrived) {
    need(stamp(safe(f.path)) === f.stamp, "The file changed.");
    need((await hash(safe(f.path))) === f.hash, "The file changed.");
    if (move) run("DELETE FROM moves WHERE id=?", move.id);
    move = undefined;
  }
  for (const other of all(
    "SELECT path FROM locations WHERE hash=? AND path NOT IN (?,?)",
    f.hash,
    f.path,
    move?.dest || f.path,
  ))
    need(!existsSync(safe(other.path)), "Already in your library.");
  const match = JSON.parse(f.match);
  const mode = move?.mode || get("mode") || "move";
  let dest: string = move?.dest ?? f.path;
  if (!move && !name.structured) {
    const facts = one("SELECT facts FROM assets WHERE hash=?", f.hash)!.facts;
    dest = destination({ path: f.path, match, facts: JSON.parse(facts) });
    if (dest !== f.path && existsSync(safe(dest))) {
      need(f.keep_both, "A different file has this name.");
      dest = suffixed(dest, f.hash, f.id);
    }
  }
  if (!move && dest !== f.path) {
    const id = record(f.id, f.path, dest, mode);
    try {
      await place(f.path, dest, mode, f.hash);
    } catch (e) {
      run("DELETE FROM moves WHERE id=?", id);
      throw e;
    }
    move = { id };
  }
  await catalogue(
    dest,
    f.hash,
    match,
    mode === "copy" && dest !== f.path ? f.path : null,
    f.path,
    dest !== f.path,
  );
  if (mode === "move" && dest !== f.path) release(f.path, dest, f.stamp);
  run("DELETE FROM files WHERE id=?", f.id);
  if (move) finished(move.id);
}
let importing = false;
/** Imports decided files one by one, beside any scan that is running. */
export function runImports() {
  if (importing) return;
  importing = true;
  void (async () => {
    try {
      for (;;) {
        const f = one(
          "UPDATE files SET status='importing',claimed=? WHERE id=(SELECT id FROM files WHERE status='queued' OR (status='importing' AND claimed<?) ORDER BY id LIMIT 1) RETURNING *",
          Date.now(),
          Date.now() - 60000,
        );
        if (!f) break;
        const timer = setInterval(
          () => run("UPDATE files SET claimed=? WHERE id=?", Date.now(), f.id),
          10000,
        );
        try {
          await importFile(f);
        } catch (e) {
          run(
            "UPDATE files SET status='pending',problem=? WHERE id=?",
            e instanceof Problem
              ? e.message
              : "Check file permissions and paths.",
            f.id,
          );
        } finally {
          clearInterval(timer);
        }
      }
    } finally {
      importing = false;
    }
  })();
}
/** A shorter search for when the whole title finds nothing. */
function shorter(title: string) {
  const head = title.split(/ - |: /)[0];
  if (head !== title) return head;
  const words = title.split(" ");
  return words.length > 2 ? words.slice(0, -1).join(" ") : "";
}
/**
 * Saves the likely titles for a pending file, and takes the first one when
 * there is no doubt: an id in the name, the same title and year, or without a
 * year the only title of that name. An episode also needs one clear number.
 */
async function identify(id: number, path: string) {
  const name = parsePath(path);
  const tv = name.season !== null;
  const episode = tv ? { season: name.season, episode: name.episode } : {};
  const known = name.id && (await byId(name.id, tv));
  let found: Row[] = known ? [known] : [];
  if (!known && name.title) {
    found = await search(name.title, tv, name.year);
    const short = !found.length && shorter(name.title);
    // Only a suggestion: it cannot equal the whole title below.
    if (short) found = await search(short, tv, name.year);
  }
  found = found.map((m) => ({ ...m, ...episode }));
  // A match or name chosen meanwhile stays.
  const open = "WHERE id=? AND status='pending' AND match='null'";
  run("UPDATE files SET candidates=? " + open, JSON.stringify(found), id);
  const same = known
    ? found
    : found.filter(
        (m) =>
          normalize(m.title) === normalize(name.title) &&
          (!name.year || m.year === name.year),
      );
  if (same.length === 1 && !name.several)
    try {
      const match = await details(same[0]);
      const file = one(
        "SELECT facts FROM files JOIN assets USING(hash) WHERE id=?",
        id,
      );
      const minutes = JSON.parse(file?.facts || "{}").duration / 60;
      const fits =
        match.runtime > 0 &&
        Math.abs(minutes - match.runtime) <= Math.max(10, match.runtime * 0.15);
      // Files move without review, so a film outside a library must also have
      // the right length. Without a year, the length has to be known.
      const doubt =
        !name.structured &&
        !known &&
        !tv &&
        !fits &&
        (match.runtime > 0 || !name.year);
      if (
        !doubt &&
        one(
          "SELECT id FROM files WHERE id=? AND status='pending' AND match='null'",
          id,
        )
      )
        decide(id, match);
    } catch (e) {
      if (!(e instanceof Missing)) throw e;
    }
  run("UPDATE files SET looked=1 WHERE id=?", id);
}
async function matchPending() {
  let failures = 0,
    failed = false;
  for (const f of all(unlooked + " ORDER BY path")) {
    // Skipped, ignored or matched by hand while the job was running.
    if (!one(unlooked + " AND id=?", f.id)) continue;
    try {
      await identify(f.id, f.path);
      failures = 0;
    } catch (e) {
      if (e instanceof Unauthorized || ++failures === 3) throw e;
      failed = true;
    }
  }
  need(!failed, "Matching failed.");
}
/** Queues a lookup for the pending files that have not had one. */
export function enqueueMatch() {
  if (
    get("key") &&
    one(unlooked) &&
    !one("SELECT id FROM jobs WHERE kind='match' AND status='queued'")
  )
    run(
      "INSERT INTO jobs(folder,status,updated,kind) VALUES('','queued',?,'match')",
      Date.now(),
    );
  wake();
}
let running = false;
export function wake() {
  tidy();
  runImports();
  if (running) return;
  running = true;
  void (async () => {
    try {
      for (;;) {
        const job = one(
          "UPDATE jobs SET status='running',updated=? WHERE id=(SELECT id FROM jobs WHERE status='queued' OR (status='running' AND updated<?) ORDER BY id LIMIT 1) RETURNING *",
          Date.now(),
          Date.now() - 60000,
        );
        if (!job) break;
        const timer = setInterval(
          () => run("UPDATE jobs SET updated=? WHERE id=?", Date.now(), job.id),
          10000,
        );
        try {
          if (job.kind === "match") await matchPending();
          else {
            await scan(job.folder, job.id);
            queueStructured();
            enqueueMatch();
          }
          run("UPDATE jobs SET status='done' WHERE id=?", job.id);
        } catch {
          run("UPDATE jobs SET status='failed' WHERE id=?", job.id);
        } finally {
          clearInterval(timer);
        }
      }
    } finally {
      running = false;
    }
  })();
}
export function enqueue(folder: string) {
  safe(folder);
  run(
    "INSERT INTO jobs(folder,status,updated) VALUES(?,'queued',?)",
    folder,
    Date.now(),
  );
  wake();
}
export function pending() {
  return all(
    "SELECT files.*,facts,(SELECT COUNT(*) FROM locations l WHERE l.hash=files.hash)+(SELECT COUNT(*) FROM files f WHERE f.hash=files.hash AND f.id!=files.id AND f.status!='skipped') AS duplicates FROM files JOIN assets USING(hash) WHERE status IN ('pending','queued','importing')",
  ).map(
    (f) =>
      ({
        ...f,
        match: JSON.parse(f.match),
        candidates: JSON.parse(f.candidates),
        facts: JSON.parse(f.facts),
      }) as Row,
  );
}
const clean = (s: string) =>
  s
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100);
function subfolders(path: string) {
  const dir = safe(path);
  return existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort()
    : [];
}
/** The folder an imported show already has inside the library. */
function showFolder(remote: number, except = 0) {
  const library = get("library");
  for (const l of all(
    "SELECT l.path FROM locations l JOIN titles t ON t.id=l.title WHERE json_extract(t.metadata,'$.kind')='tv' AND json_extract(t.metadata,'$.remote')=? AND t.id!=? ORDER BY l.path",
    remote,
    except,
  )) {
    const parts = String(l.path).split("/");
    const show = parts.slice(0, -2).join("/");
    if (
      parts.length > 2 &&
      seasonFolder(parts.at(-2)!) !== null &&
      show.startsWith(library ? library + "/" : "") &&
      existsSync(safe(show))
    )
      return show;
  }
}
function destination(f: Row) {
  const m = f.match,
    t = clean(m.title) + (m.year ? " (" + clean(String(m.year)) + ")" : "");
  need(t && t !== "." && t !== "..", "Check title.");
  const tv = m.season != null,
    s = String(m.season).padStart(2, "0");
  const name =
    t +
    (tv
      ? " - S" +
        s +
        "E" +
        String(m.episode).padStart(2, "0") +
        (m.subtitle ? " - " + clean(m.subtitle) : "")
      : "");
  const a = f.facts.tracks.find((v: Row) => v.type === "audio");
  const tags =
    "[" +
    f.facts.height +
    "p]" +
    (a
      ? "[" +
        clean(a.codec) +
        " " +
        (a.channels === 6
          ? "5.1"
          : a.channels === 8
            ? "7.1"
            : a.channels + ".0") +
        "]"
      : "") +
    "[" +
    clean(f.facts.codec) +
    "]";
  const usual = tv ? "TV Shows" : "Movies";
  const existing = subfolders(get("library")).filter((n) =>
    folderTypes[tv ? "tv" : "movie"].test(n),
  );
  const show =
    (tv && !f.existing && m.remote && showFolder(m.remote, f.except)) ||
    join(
      get("library"),
      existing.includes(usual) ? usual : existing[0] || usual,
      t,
    );
  const season = tv
    ? subfolders(show).find((n) => seasonFolder(n) === m.season) ||
      "Season " + s
    : "";
  return join(show, season, name + " " + tags + extname(f.path));
}
function indexed(id: number) {
  const item = one(
    "SELECT l.rowid id,l.path,l.hash,l.title,a.facts,t.metadata,t.edits FROM locations l JOIN assets a USING(hash) JOIN titles t ON t.id=l.title WHERE l.rowid=?",
    id,
  );
  need(item, "Check this version.");
  return {
    id,
    path: item.path,
    hash: item.hash,
    existing: item.title,
    stamp: stamp(safe(item.path)),
    facts: JSON.parse(item.facts),
    match: { ...JSON.parse(item.metadata), ...JSON.parse(item.edits) },
  };
}
/** Plans a rename of files already in the library, for review. */
export function preview(ids: number[]) {
  need(new Set(ids).size === ids.length, "Choose each file once.");
  const taken = new Set<string>();
  const changes: Row[] = ids.map(indexed).map((f) => {
    let dest = destination(f);
    if (taken.has(dest) || (dest !== f.path && existsSync(safe(dest))))
      dest = suffixed(dest, f.hash, f.id);
    need(
      !taken.has(dest) && (dest === f.path || !existsSync(safe(dest))),
      "Destination exists.",
    );
    taken.add(dest);
    return { ...f, dest };
  });
  const id = randomUUID();
  const plan = { id, changes, library: get("library") };
  run("INSERT INTO plans VALUES(?,?,'ready')", id, JSON.stringify(plan));
  return plan;
}
function validate(f: Row) {
  const now = indexed(f.id);
  need(
    now.stamp === f.stamp &&
      now.path === f.path &&
      now.hash === f.hash &&
      JSON.stringify(now.match) === JSON.stringify(f.match),
    "Version changed. Review again.",
  );
  need(
    f.path === f.dest || !existsSync(safe(f.dest)),
    "Destination changed. Review again.",
  );
}
/** Renames one library file, keeping a record of it. */
async function rename(
  location: number,
  from: string,
  to: string,
  digest: string,
) {
  const expected = stamp(safe(from));
  const move = record(0, from, to, "move");
  try {
    await place(from, to, "move", digest);
  } catch (e) {
    run("DELETE FROM moves WHERE id=?", move);
    throw e;
  }
  run(
    "UPDATE locations SET path=?,placed=1 WHERE rowid=? AND path=?",
    to,
    location,
    from,
  );
  release(from, to, expected);
  finished(move);
}
const identity = (m: Row) =>
  m.remote
    ? [m.kind, m.remote, m.season, m.episode].join(":")
    : "custom:" + m.title + ":" + (m.year || "");
/** Puts a file in the library, with the captions found beside its origin. */
async function catalogue(
  path: string,
  hash: string,
  m: Row,
  source: string | null,
  origin: string,
  placed: boolean,
) {
  const key = identity(m);
  const stem = basename(origin, extname(origin));
  const captions = (await readdir(safe(dirname(origin)))).filter(
    (n) =>
      n.startsWith(stem + ".") &&
      /^(?:[a-z]{2,3}\.)?vtt$/i.test(n.slice(stem.length + 1)),
  );
  run(
    "INSERT OR IGNORE INTO titles(identity,metadata,edits) VALUES(?,?,'{}')",
    key,
    JSON.stringify(m),
  );
  const title = one("SELECT id FROM titles WHERE identity=?", key)!.id;
  const loc = run(
    "INSERT OR IGNORE INTO locations(path,hash,title,source,placed) VALUES(?,?,?,?,?)",
    path,
    hash,
    title,
    source,
    placed ? 1 : 0,
  );
  if (!loc.changes) return;
  for (const n of captions) {
    const language = n.slice(stem.length + 1).split(".");
    run(
      "INSERT INTO captions(location,path,lang) VALUES(?,?,?)",
      Number(loc.lastInsertRowid),
      join(dirname(origin), n),
      language.length > 1 ? language[0] : "und",
    );
  }
}
export async function apply(id: string) {
  const plan = one(
    "UPDATE plans SET status='running' WHERE id=? AND status='ready' RETURNING body",
    id,
  );
  need(plan, "Review the change again.");
  const { changes, library } = JSON.parse(plan.body);
  need(get("library") === library, "Library changed.");
  changes.forEach(validate);
  const outcomes = [];
  for (const f of changes) {
    try {
      validate(f);
      need((await hash(safe(f.path))) === f.hash, "Source changed.");
      validate(f);
      if (f.path !== f.dest) await rename(f.id, f.path, f.dest, f.hash);
      outcomes.push({ path: f.path, ok: true });
    } catch (e) {
      outcomes.push({
        path: f.path,
        error:
          e instanceof Problem
            ? e.message
            : "Check file permissions and paths.",
      });
    }
  }
  run("UPDATE plans SET status='finished' WHERE id=?", id);
  return outcomes;
}
/**
 * Puts a library title right. Files that Marrvelous placed are renamed to fit;
 * files adopted where they were keep their names.
 */
export async function fixMatch(title: number, choice: Row) {
  need(one("SELECT id FROM titles WHERE id=?", title), "Unknown title.");
  const match = await details(choice);
  const files = all(
    "SELECT l.rowid id,l.path,l.hash,l.placed,a.facts FROM locations l JOIN assets a USING(hash) WHERE l.title=?",
    title,
  );
  // Named before the title changes, so its own old folder is not taken over.
  const renames = files
    .filter((f) => f.placed)
    .map((f): Row => ({
      ...f,
      dest: destination({
        path: f.path,
        match,
        facts: JSON.parse(f.facts),
        except: title,
      }),
    }));
  const key = identity(match);
  const other = one(
    "SELECT id FROM titles WHERE identity=? AND id!=?",
    key,
    title,
  );
  if (other) {
    run("UPDATE locations SET title=? WHERE title=?", other.id, title);
    run("UPDATE OR IGNORE progress SET title=? WHERE title=?", other.id, title);
    run("DELETE FROM progress WHERE title=?", title);
    run("DELETE FROM titles WHERE id=?", title);
  } else
    run(
      "UPDATE titles SET identity=?,metadata=? WHERE id=?",
      key,
      JSON.stringify(match),
      title,
    );
  let kept = 0;
  for (const f of renames) {
    if (f.path === f.dest) continue;
    try {
      need(!existsSync(safe(f.dest)), "A different file has this name.");
      need((await hash(safe(f.path))) === f.hash, "The file changed.");
      await rename(f.id, f.path, f.dest, f.hash);
    } catch {
      kept++;
    }
  }
  return { title: other?.id ?? title, kept };
}
