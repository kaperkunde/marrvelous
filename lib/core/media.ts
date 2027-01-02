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
  openSync,
  readSync,
  closeSync,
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
import {
  search,
  details,
  byId,
  lookup,
  savedFirst,
  Missing,
  Unauthorized,
} from "./catalog";
import {
  parsePath,
  folderTypes,
  seasonFolder,
  closeTitle,
  discFile,
  shelved,
  showKey,
  normalize,
  type Name,
} from "./names";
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
 * The version of the fingerprint: how a file is matched to a title. Raise it
 * when matching improves. Waiting entries then get another go, and the library
 * is checked again. Only names, folders, length and provider data go into it
 * so far; evidence has room for a fingerprint of the picture or sound.
 */
export const fingerprint = { version: 1, batch: 20 };
/**
 * Setup used to scan everything mounted. Drops the entries that only that scan
 * can have found outside the media folder. Files, skips and names given by hand
 * are left alone.
 */
function dropOutside() {
  // Setup saved the library folder in the same step as it queued that scan.
  const first = one(
    "SELECT status FROM jobs WHERE id=1 AND folder='' AND kind='scan'",
  );
  if (!first || !one("SELECT k FROM settings WHERE k='library'")) return [];
  const scanned = mediaFolders().scan;
  const kept = [
    ...scanned,
    ...(get("library") ? [get("library")] : []),
    ...all("SELECT folder FROM jobs WHERE id>1 AND kind='scan'").map(
      (j) => j.folder,
    ),
  ];
  for (const f of all("SELECT id,path,match FROM files WHERE status='pending'"))
    if (
      !kept.some((k) => within(f.path, k)) &&
      (f.match === "null" || JSON.parse(f.match).remote)
    )
      run("DELETE FROM files WHERE id=?", f.id);
  if (!["queued", "running"].includes(first.status)) return [];
  run("UPDATE jobs SET status='done' WHERE id=1");
  return scanned;
}
/** Whether a match made earlier says what the path says. */
function agrees(match: Row, name: Name) {
  return (
    closeTitle(match.title, name.title) &&
    (!name.year || Math.abs(Number(match.year) - Number(name.year)) <= 1) &&
    (name.season === null
      ? match.kind === "movie"
      : match.season === name.season && match.episode === name.episode)
  );
}
/**
 * After an update, takes the waiting entries through the current matching
 * without anyone asking. Only local entries: nothing saved is refreshed.
 */
function upgrade() {
  if (Number(get("matcher")) >= fingerprint.version) return;
  if (Number(get("prepared")) >= fingerprint.version) {
    // Done only once every waiting entry has really been looked up.
    if (!one(unlooked)) set("matcher", String(fingerprint.version));
    return;
  }
  let resume: string[] = [];
  if (!get("prepared"))
    try {
      resume = dropOutside();
    } catch {
      return; // Try again once the mount is back.
    }
  const sorted: [number, Row, boolean][] = [];
  for (const f of all(
    "SELECT * FROM files WHERE status='pending' AND problem IS NULL AND (match='null' OR (looked=0 AND auto=0))",
  )) {
    let now: string;
    try {
      now = stamp(safe(f.path));
    } catch {
      continue;
    }
    // A new container can number the disk differently. Size and time tell.
    const same = (s: string) => s.split(":").slice(2).join(":");
    if (now !== f.stamp) {
      if (same(now) !== same(f.stamp)) {
        run(
          "UPDATE files SET status='arriving',match='null',claimed=0 WHERE id=?",
          f.id,
        );
        continue;
      }
      run("UPDATE files SET stamp=? WHERE id=?", now, f.id);
    }
    const match = JSON.parse(f.match),
      name = parsePath(f.path);
    if (match && !match.remote) {
      run("UPDATE files SET looked=1 WHERE id=?", f.id); // Named by hand.
      continue;
    }
    if (match && shelved(f.path) && !name.several && agrees(match, name))
      sorted.push([f.id, match, true]);
    else
      run(
        "UPDATE files SET match='null',candidates='[]',looked=0 WHERE id=?",
        f.id,
      );
  }
  hideCopies();
  for (const args of sorted) decide(...args);
  set("prepared", String(fingerprint.version));
  resume.forEach(enqueue);
  enqueueMatch();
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
    "SELECT id,path FROM files WHERE status IN ('pending','queued','arriving','broken')",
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
        title: s.tags?.title,
        forced: s.disposition?.forced ? true : undefined,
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
/** How long a file must be left alone before it may be imported by itself. */
export const quiet = { ms: 5 * 60000 };
const calm = (abs: string) => {
  const s = lstatSync(abs);
  return Date.now() - Math.max(s.mtimeMs, s.ctimeMs) >= quiet.ms;
};
/** A downloader's own marker beside a file that it is still writing. */
const unfinished = (abs: string) =>
  [".part", ".partial", ".!qB", ".!ut", ".crdownload", ".aria2", ".tmp"].some(
    (end) => existsSync(abs + end),
  );
/** Whether the video really reaches as far as its header says. */
async function complete(abs: string, digest: string) {
  const facts = one("SELECT facts FROM assets WHERE hash=?", digest)!.facts;
  const { duration } = JSON.parse(facts);
  if (!duration) return true;
  try {
    const { stdout } = await promisify(execFile)(
      "ffprobe",
      [
        ...["-v", "error", "-protocol_whitelist", "file"],
        ...["-read_intervals", Math.max(0, duration - 20) + "%"],
        ...["-show_entries", "packet=pts_time:format=start_time"],
        ...["-of", "json", abs],
      ],
      { timeout: 60000, maxBuffer: 64000000 },
    );
    const { packets = [], format } = JSON.parse(stdout);
    let last = 0;
    for (const p of packets) last = Math.max(last, Number(p.pts_time) || 0);
    const start = Number(format?.start_time) || 0;
    return last - start >= duration - Math.max(5, duration * 0.02);
  } catch {
    return false;
  }
}
/**
 * Looks through a file for parts that never arrived: stretches of nothing but
 * zeros, and places that will not decode. A preallocated or sparse download
 * has a whole index and the right size, so only its contents tell.
 */
async function unsound(abs: string, duration: number) {
  const { size, blocks } = statSync(abs);
  const chunk = Math.min(65536, size),
    // Holes, or compression as on btrfs and ZFS: look closer to tell which.
    most = blocks * 512 < size * 0.9 ? 1024 : 256,
    samples = Math.max(1, Math.min(most, Math.ceil(size / chunk)));
  const buffer = Buffer.alloc(chunk),
    zeros = Buffer.alloc(chunk),
    file = openSync(abs, "r");
  try {
    for (let i = 0; i < samples; i++) {
      const at = Math.floor(((size - chunk) * i) / Math.max(1, samples - 1));
      readSync(file, buffer, 0, chunk, at);
      if (buffer.equals(zeros)) return "Part of it is empty.";
    }
  } finally {
    closeSync(file);
  }
  const points = [0, 0.25, 0.5, 0.75].map((p) => p * duration);
  points.push(Math.max(0, duration - 3));
  for (const at of points)
    try {
      const { stdout, stderr } = await promisify(execFile)(
        "ffmpeg",
        [
          ...["-v", "error", "-xerror", "-nostdin"],
          ...["-protocol_whitelist", "file,pipe", "-ss", String(at)],
          ...["-i", abs, "-map", "0:v:0", "-frames:v", "8"],
          ...["-f", "framemd5", "-"],
        ],
        { timeout: 30000, maxBuffer: 1000000 },
      );
      if (stderr.trim() || !/^\d/m.test(stdout))
        return "Part of it won't play.";
    } catch {
      return "Part of it won't play.";
    }
}
const skipped = (path: string) =>
  one("SELECT id FROM files WHERE path=? AND status='skipped'", path);
const pause = () => Math.max(quiet.ms, 1000);
/**
 * Lists one file. A file that is still changing waits and is looked at again.
 * One that has stopped changing but is not whole becomes a question.
 */
async function admit(file: string) {
  const abs = safe(file),
    seen = stamp(abs),
    trusted = one("SELECT trusted FROM files WHERE path=?", file)?.trusted;
  let now: { stamp: string; hash: string } | undefined,
    status = "pending",
    reason: string | null = null,
    failure: unknown;
  if (!calm(abs) || unfinished(abs))
    [status, reason] = ["arriving", "Waiting for it to finish."];
  else
    try {
      now = await read(file);
      if (trusted !== now.stamp && !(await complete(abs, now.hash)))
        [status, reason] = ["broken", "Looks incomplete."];
    } catch (e) {
      [status, reason] = ["broken", "Can't be read."];
      failure = e;
    }
  // Ignored, skipped or imported while it was being read.
  if (ignored(file) || known(file) || skipped(file)) return;
  // What a person chose stays with the file. A match made automatically is
  // made again.
  const old = one("SELECT * FROM files WHERE path=?", file);
  const chosen = !!old && old.match !== "null" && !old.auto;
  run(
    "INSERT OR REPLACE INTO files(path,stamp,hash,match,status,candidates,looked,keep_both,trusted,problem,claimed) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    file,
    now?.stamp ?? (status === "broken" ? seen : ""),
    now?.hash ?? "",
    chosen ? old.match : "null",
    status === "pending" && copied({ path: file, hash: now!.hash })
      ? "copy"
      : status,
    old?.candidates || "[]",
    chosen ? 1 : 0,
    old?.keep_both || 0,
    old?.trusted ?? null,
    reason,
    status === "arriving" ? Date.now() + pause() : 0,
  );
  if (status === "arriving") later();
  if (failure) throw failure;
}
let timer: NodeJS.Timeout | undefined;
function later() {
  timer ??= setTimeout(() => {
    timer = undefined;
    wake();
  }, pause()).unref();
}
let admitting = false;
/** Looks again at the files that were not ready. */
function admitWaiting() {
  if (admitting) return;
  const rows = all(
    "SELECT path,status,stamp,claimed FROM files WHERE status IN ('arriving','broken')",
  );
  if (rows.some((f) => f.status === "arriving")) later();
  // A broken file is looked at again once it changes.
  const due = rows.filter((f) => {
    if (f.status === "arriving") return f.claimed < Date.now();
    try {
      return stamp(safe(f.path)) !== f.stamp;
    } catch {
      return true;
    }
  });
  if (!due.length) return;
  admitting = true;
  void (async () => {
    try {
      for (const { path } of due)
        try {
          if (ignored(path) || !existsSync(safe(path)))
            run(
              "DELETE FROM files WHERE path=? AND status IN ('arriving','broken')",
              path,
            );
          else await admit(path);
        } catch {
          /* it stays listed */
        }
      enqueueMatch();
    } finally {
      admitting = false;
    }
  })();
}
/** Brings a skipped file back, or uses one that failed a check anyway. */
export function restore(id: number) {
  const f = one(
    "SELECT path,status FROM files WHERE id=? AND status IN ('skipped','broken','extra')",
    id,
  );
  if (!f) return;
  // An extra brought back is a question for a person.
  if (f.status === "extra")
    return void run("UPDATE files SET status='pending' WHERE id=?", id);
  run(
    "UPDATE files SET status='arriving',claimed=0,trusted=? WHERE id=?",
    f.status === "broken" ? stamp(safe(f.path)) : null,
    id,
  );
  wake();
}
/**
 * A skip holds for the file that was skipped. Other content saved under the
 * same name is a new file.
 */
async function replaced(file: string) {
  const row = one(
    "SELECT id,stamp,hash FROM files WHERE path=? AND status='skipped'",
    file,
  );
  if (!row) return true;
  const abs = safe(file);
  if (!row.hash || row.stamp === stamp(abs) || !calm(abs)) return false;
  const now = stamp(abs);
  if ((await hash(abs)) === row.hash) {
    run("UPDATE files SET stamp=? WHERE id=?", now, row.id);
    return false;
  }
  // A person turned this name down once, so only a person may import it. Kept
  // apart from the entry, which can be dropped and listed again.
  run("INSERT OR IGNORE INTO asks VALUES(?)", file);
  run("DELETE FROM files WHERE id=?", row.id);
  return true;
}
/**
 * Whether the same bytes are already in the library, or in a sorted folder
 * while this file is not in one. Such a file is left where it is, unasked.
 */
function copied(f: Row) {
  const there = (path: string) => existsSync(root + "/" + path);
  return (
    !!f.hash &&
    (all(
      "SELECT path FROM locations WHERE hash=? AND path!=?",
      f.hash,
      f.path,
    ).some((o) => there(o.path)) ||
      (!shelved(f.path) &&
        all(
          "SELECT path FROM files WHERE hash=? AND path!=? AND status!='copy'",
          f.hash,
          f.path,
        ).some((o) => shelved(o.path) && there(o.path))))
  );
}
function hideCopies() {
  for (const f of all("SELECT id,path,hash FROM files WHERE status='pending'"))
    if (copied(f)) run("UPDATE files SET status='copy' WHERE id=?", f.id);
}
export async function scan(folder: string, id: number) {
  for await (const file of walk(folder)) {
    try {
      if (ignored(file) || known(file) || !(await replaced(file))) continue;
      const copy = one(
        "SELECT id,path,hash FROM files WHERE path=? AND status='copy'",
        file,
      );
      // The other one is gone, so this one counts again.
      if (copy && !copied(copy))
        run("UPDATE files SET status='pending',looked=0 WHERE id=?", copy.id);
      if (
        one(
          "SELECT id FROM files WHERE path=? AND stamp=?",
          file,
          stamp(safe(file)),
        )
      )
        continue;
      await admit(file);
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
export function decide(id: number, match: Row, auto = false) {
  if (
    auto &&
    one("SELECT path FROM asks JOIN files USING(path) WHERE files.id=?", id)
  )
    return;
  run(
    "UPDATE files SET match=?,status='queued',problem=NULL,auto=? WHERE id=? AND status='pending'",
    JSON.stringify(match),
    auto ? 1 : 0,
    id,
  );
  runImports();
}
/** Matched files that already sit in a library structure need no question. */
function queueStructured() {
  for (const f of pending())
    if (f.status === "pending" && !f.problem && f.match?.remote)
      if (shelved(f.path) && !parsePath(f.path).several)
        decide(f.id, f.match, !!f.auto);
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
/** An automatic import found the file changing after all. It waits again. */
class Unready extends Problem {}
/** An automatic import found part of the file missing. A person decides. */
class Broken extends Problem {}
/**
 * Imports one decided file. Every step can be repeated, so a crash anywhere
 * is picked up by running it again.
 */
async function importFile(f: Row) {
  need(!ignored(f.path), "This folder is ignored.");
  const name = parsePath(f.path);
  const stays = shelved(f.path);
  let move = one("SELECT * FROM moves WHERE file=? AND done IS NULL", f.id);
  const arrived =
    !!move &&
    existsSync(safe(move.dest)) &&
    (await hash(safe(move.dest))) === f.hash;
  if (!arrived) {
    const abs = safe(f.path);
    if (f.auto && (stamp(abs) !== f.stamp || !calm(abs) || unfinished(abs)))
      throw new Unready("Waiting for it to finish.");
    need(stamp(safe(f.path)) === f.stamp, "The file changed.");
    // A file that stays where it is needs no second read.
    if (!stays)
      need((await hash(safe(f.path))) === f.hash, "The file changed.");
    if (move) run("DELETE FROM moves WHERE id=?", move.id);
    move = undefined;
  }
  // A copy of what is already kept stays where it is.
  if (!move && copied(f)) {
    run("UPDATE files SET status='copy' WHERE id=?", f.id);
    return;
  }
  const match = JSON.parse(f.match);
  const mode = move?.mode || get("mode") || "move";
  let dest: string = move?.dest ?? f.path;
  if (!move && !stays) {
    const facts = one("SELECT facts FROM assets WHERE hash=?", f.hash)!.facts;
    dest = destination({ path: f.path, match, facts: JSON.parse(facts) });
    if (dest !== f.path && existsSync(safe(dest))) {
      need(f.keep_both, "A different file has this name.");
      dest = suffixed(dest, f.hash, f.id);
    }
  }
  // Nothing moves by itself before its contents are checked.
  if (!move && dest !== f.path && f.auto && f.trusted !== f.stamp) {
    const facts = one("SELECT facts FROM assets WHERE hash=?", f.hash)!.facts;
    const reason = await unsound(safe(f.path), JSON.parse(facts).duration);
    if (reason) throw new Broken(reason);
    need(stamp(safe(f.path)) === f.stamp, "The file changed.");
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
  run(
    "UPDATE locations SET version=?,evidence=?,decider=?,doubt=NULL,suggestion=NULL WHERE path=?",
    fingerprint.version,
    JSON.stringify({
      path: f.path,
      title: name.title,
      year: name.year,
      season: name.season,
      episode: name.episode,
      minutes: minutes(f.hash),
      runtime: match.runtime,
      score: match.score,
    }),
    f.auto ? "matcher" : "person",
    dest,
  );
  if (mode === "move" && dest !== f.path) release(f.path, dest, f.stamp);
  run("DELETE FROM asks WHERE path=?", f.path);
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
          if (e instanceof Unready) {
            run(
              "UPDATE files SET status='arriving',match='null',looked=0,problem=?,claimed=? WHERE id=?",
              e.message,
              Date.now() + pause(),
              f.id,
            );
            later();
          } else if (e instanceof Broken)
            run(
              "UPDATE files SET status='broken',problem=? WHERE id=?",
              e.message,
              f.id,
            );
          else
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
async function titles(title: string, tv: boolean, year: string) {
  const found = await search(title, tv, year);
  const short = !found.length && shorter(title);
  return short ? search(short, tv, year) : found;
}
const near = (m: Row, title: string, year: string) =>
  (closeTitle(m.title, title) ||
    (!!m.original && closeTitle(m.original, title))) &&
  (!year || !m.year || Math.abs(Number(m.year) - Number(year)) <= 1);
/** Far more popular than the next one: the last thing to go by. */
const dwarfs = (a: Row, b: Row) =>
  a.popularity > 0 && a.popularity >= 3 * b.popularity;
const fits = (minutes: number, runtime: number) =>
  runtime > 0 && Math.abs(minutes - runtime) <= runtime * 0.15;
const minutes = (hash: string) =>
  JSON.parse(one("SELECT facts FROM assets WHERE hash=?", hash)?.facts || "{}")
    .duration / 60;
type Verdict = { found: Row[]; best?: Row };
/**
 * What may move a file by itself: the one title of exactly this name, and of
 * exactly this year if the name has one.
 */
function only(found: Row[], title: string, year: string) {
  const same = found.filter(
    (m) =>
      [m.title, m.original].some(
        (t) => t && normalize(t) === normalize(title),
      ) &&
      (!year || m.year === year),
  );
  return same.length === 1 ? same[0] : undefined;
}
/** Which film a file is, by title, year and length. */
async function film(
  name: Name,
  length: number,
  stays: boolean,
): Promise<Verdict> {
  if (name.id) {
    const best = await byId(name.id, false);
    if (best) {
      const { runtime } = await lookup("/movie/" + best.remote);
      return {
        found: [best],
        best: stays || fits(length, runtime) ? best : undefined,
      };
    }
  }
  if (!name.title) return { found: [] };
  const found = await titles(name.title, false, name.year);
  const close = found.filter((m) => near(m, name.title, name.year));
  const scored: Row[] = [];
  // Only the few best are worth a look at their length.
  for (const m of close.slice(0, 3)) {
    const { runtime } = await lookup("/movie/" + m.remote);
    const year = name.year && m.year ? (m.year === name.year ? 3 : 1.5) : 0;
    scored.push({
      ...m,
      runtime,
      score: year + (fits(length, runtime) ? 2 : runtime > 0 ? -2 : 0),
    });
  }
  scored.sort((a, b) => b.score - a.score || b.popularity - a.popularity);
  const [best, next] = scored;
  const ahead =
    best &&
    (!next ||
      best.score - next.score >= 1 ||
      (best.score === next.score && dwarfs(best, next)));
  const all = [...scored, ...found.filter((m) => !close.includes(m))];
  // Nothing moves in a library folder, so close evidence will do there.
  if (stays) return { found: all, best: ahead ? best : undefined };
  const exact = only(found, name.title, name.year);
  const sure =
    exact &&
    fits(length, (await lookup("/movie/" + exact.remote)).runtime) &&
    exact;
  return { found: all, best: sure || undefined };
}
/** Which show a folder of episodes is, settled from all of them together. */
async function show(
  name: Name,
  key: string,
  stays: boolean,
  trust = true,
): Promise<Verdict> {
  if (name.id) {
    const best = await byId(name.id, true);
    if (best) return { found: [best], best };
  }
  if (!name.title) return { found: [] };
  const mates = all(
    "SELECT path,match FROM files UNION ALL SELECT json_extract(l.evidence,'$.path'),t.metadata FROM locations l JOIN titles t ON t.id=l.title WHERE l.evidence IS NOT NULL",
  )
    .map((f): Row => ({ ...f, name: parsePath(f.path) }))
    .filter((f) => f.name.season !== null && showKey(f.path, f.name) === key);
  const year =
    name.year ||
    mates
      .map((f) => /\(((?:19|20)\d\d)\)[^/]*$/.exec(f.path)?.[1])
      .find(Boolean) ||
    "";
  const found = await titles(name.title, true, year);
  let close = found.filter((m) => near(m, name.title, year));
  const earlier = mates.map((f) => JSON.parse(f.match)?.remote);
  const settled = trust && close.find((m) => earlier.includes(m.remote));
  if (settled && stays) return { found: close, best: settled };
  if (close.length > 1) {
    // Only a show that has all these episodes can be the one.
    const able: Row[] = [];
    for (const m of close.slice(0, 3)) {
      const { seasons } = await lookup("/tv/" + m.remote);
      if (
        !seasons ||
        mates.every((f) =>
          seasons.some(
            (s: Row) =>
              s.season_number === f.name.season &&
              s.episode_count >= f.name.episode,
          ),
        )
      )
        able.push(m);
    }
    if (able.length) close = able;
  }
  close.sort(
    (a, b) =>
      Number(b.year === year) - Number(a.year === year) ||
      b.popularity - a.popularity,
  );
  const [best, next] = close;
  const sure =
    best &&
    (!next ||
      (!!year && best.year === year && next.year !== year) ||
      dwarfs(best, next));
  return {
    found: [...close, ...found.filter((m) => !close.includes(m))],
    best: stays ? (sure ? best : undefined) : only(found, name.title, year),
  };
}
/**
 * A disc folder holds several numbered streams. The one as long as the film is
 * the film, and the rest are extras.
 */
function feature(f: Row, runtime: number) {
  const folder = dirname(f.path);
  const streams = all(
    "SELECT id,path,hash FROM files WHERE status='pending' AND hash!=''",
  )
    .filter((s) => dirname(s.path) === folder && discFile(s.path))
    .map((s): Row => ({ ...s, length: minutes(s.hash) }));
  if (streams.length < 2) return Number(f.id);
  const [first, second] = streams.sort((a, b) =>
    runtime > 0
      ? Math.abs(a.length - runtime) - Math.abs(b.length - runtime)
      : b.length - a.length,
  );
  if (
    runtime > 0
      ? !fits(first.length, runtime)
      : first.length < 1.5 * second.length
  )
    return;
  for (const s of streams.slice(1))
    run("UPDATE files SET status='extra',looked=1 WHERE id=?", s.id);
  return Number(first.id);
}
/**
 * Saves the likely titles for a pending file, and takes the best one when the
 * evidence is clear. An episode also needs one clear number.
 */
async function identify(id: number, path: string) {
  const name = parsePath(path);
  if (name.extra) {
    run("UPDATE files SET looked=1 WHERE id=?", id);
    return;
  }
  const file = one("SELECT id,path,hash FROM files WHERE id=?", id)!;
  const length = minutes(file.hash);
  const tv = name.season !== null;
  const disc = !tv && discFile(path);
  const stays = shelved(path);
  // Choose among a disc's streams only once all of them are in.
  if (
    disc &&
    all("SELECT path FROM files WHERE status='arriving'").some(
      (s) => dirname(s.path) === dirname(path) && discFile(s.path),
    )
  )
    return;
  // Which stream of a disc is the film is decided below, by its length.
  const verdict = tv
    ? await show(name, showKey(path, name), stays)
    : await film(name, length, stays);
  const episode = tv ? { season: name.season, episode: name.episode } : {};
  // A match or name chosen meanwhile stays.
  const open = "WHERE id=? AND status='pending' AND match='null'";
  run(
    "UPDATE files SET candidates=? " + open,
    JSON.stringify(
      verdict.found.slice(0, 8).map((m) => ({ ...m, ...episode })),
    ),
    id,
  );
  if (verdict.best && !name.several)
    try {
      const match = await details({ ...verdict.best, ...episode });
      match.score = verdict.best.score;
      const chosen = disc ? feature(file, match.runtime) : id;
      const doubt = tv && !stays && !fits(length, match.runtime);
      if (!doubt && chosen && one("SELECT id FROM files " + open, chosen))
        decide(chosen, match, true);
    } catch (e) {
      if (!(e instanceof Missing)) throw e;
    }
  run("UPDATE files SET looked=1 WHERE id=?", id);
}
/** Why a match no longer holds, with what fits instead, or nothing. */
async function doubts(file: Row) {
  const m = JSON.parse(file.metadata);
  const path = JSON.parse(file.evidence || "{}").path || file.path;
  const name = parsePath(path),
    length = minutes(file.hash);
  const tv = name.season !== null;
  const stays = shelved(path);
  const verdict = tv
    ? await show(name, showKey(path, name), stays, false)
    : await film(name, length, stays);
  const suggestion = verdict.best || verdict.found[0];
  const doubt = (reason: string) => ({ reason, suggestion });
  if (!verdict.best)
    return doubt(
      verdict.found.some(
        (f) => f.remote === m.remote && near(f, name.title, name.year),
      )
        ? "Another title or length fits as well."
        : "The name no longer fits.",
    );
  if (verdict.best.remote !== m.remote)
    return doubt("Another title fits better.");
  if (!tv) return;
  const season = await lookup("/tv/" + m.remote + "/season/" + name.season);
  const episode = season.episodes?.find(
    (e: Row) => e.episode_number === name.episode,
  );
  if (!episode) return doubt("TMDB has no such episode.");
  if (!stays && !fits(length, episode.runtime))
    return doubt("The length doesn't fit.");
}
/**
 * Checks a few library files whose fingerprint is older, from what is stored.
 * It changes no file and no title: a match in doubt becomes a question. Titles
 * that a person chose or edited are left alone.
 */
async function recheck() {
  const older =
    "SELECT l.rowid id,l.path,l.hash,l.decider,l.evidence,t.metadata,t.edits FROM locations l JOIN titles t ON t.id=l.title WHERE l.version<?";
  let failures = 0,
    failed = false;
  for (const file of all(
    older + " ORDER BY l.rowid LIMIT ?",
    fingerprint.version,
    fingerprint.batch,
  )) {
    let found: { reason: string; suggestion?: Row } | undefined;
    if (
      file.decider === "matcher" &&
      file.edits === "{}" &&
      JSON.parse(file.metadata).remote
    )
      try {
        found = await savedFirst.run(true, () => doubts(file));
        failures = 0;
      } catch (e) {
        if (e instanceof Missing) found = { reason: "TMDB no longer has it." };
        else if (e instanceof Unauthorized || ++failures === 3) throw e;
        else {
          failed = true; // Its version stays, for the next attempt.
          continue;
        }
      }
    run(
      "UPDATE locations SET version=?,doubt=?,suggestion=? WHERE rowid=?",
      fingerprint.version,
      found?.reason ?? null,
      found?.suggestion ? JSON.stringify(found.suggestion) : null,
      file.id,
    );
  }
  need(!failed, "Some files could not be checked.");
  if (one(older, fingerprint.version)) addRecheck();
}
const addRecheck = () =>
  run(
    "INSERT INTO jobs(folder,status,updated,kind) VALUES('','queued',?,'recheck')",
    Date.now(),
  );
/** Queues a recheck if one is needed. A failed one waits an hour. */
function queueRecheck() {
  if (refused()) return;
  if (!one("SELECT path FROM locations WHERE version<?", fingerprint.version))
    return;
  const last = one(
    "SELECT status,updated FROM jobs WHERE kind='recheck' ORDER BY id DESC LIMIT 1",
  );
  if (
    !last ||
    last.status === "done" ||
    (last.status === "failed" && Date.now() - last.updated > 3600000)
  )
    addRecheck();
}
/** A person says the title is right. */
export function keepMatch(title: number) {
  run(
    "UPDATE locations SET decider='person',doubt=NULL,suggestion=NULL WHERE title=?",
    title,
  );
}
/** Library files whose match a recheck could not confirm. */
export function unsure() {
  return all(
    "SELECT t.id,l.path,l.doubt,l.suggestion,l.evidence,t.metadata FROM locations l JOIN titles t ON t.id=l.title WHERE l.doubt IS NOT NULL GROUP BY t.id ORDER BY l.path",
  ).map((f) => {
    const path = JSON.parse(f.evidence || "{}").path || f.path;
    const guess = parsePath(path);
    return {
      id: f.id,
      path: f.path,
      problem: f.doubt,
      current: JSON.parse(f.metadata),
      suggestion: JSON.parse(f.suggestion || "null"),
      guess,
      show: guess.season === null ? undefined : showKey(path, guess),
    };
  });
}
async function matchPending() {
  let failures = 0,
    failed = false;
  hideCopies();
  // Library folders first, so that copies elsewhere are seen for what they are.
  const sorted = (f: Row) => Number(parsePath(f.path).structured);
  for (const f of all(unlooked + " ORDER BY path").sort(
    (a, b) => sorted(b) - sorted(a),
  )) {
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
/** What is kept, across restarts, about lookups that failed. */
const failedBefore = (): { tries?: number; at?: number; refused?: string } =>
  JSON.parse(get("retry") || "{}");
/** TMDB turned this key down. Nothing is tried again until it changes. */
const refused = () => !!get("key") && failedBefore().refused === get("key");
function backOff(error: unknown) {
  if (error instanceof Unauthorized)
    return set("retry", JSON.stringify({ refused: get("key") }));
  const tries = (failedBefore().tries || 0) + 1;
  // One minute, doubling up to six hours.
  const wait = Math.min(6 * 3600000, 60000 * 2 ** (tries - 1));
  set("retry", JSON.stringify({ tries, at: Date.now() + wait }));
}
function addMatch() {
  if (
    get("key") &&
    !refused() &&
    one(unlooked) &&
    !one("SELECT id FROM jobs WHERE kind='match' AND status='queued'")
  )
    run(
      "INSERT INTO jobs(folder,status,updated,kind) VALUES('','queued',?,'match')",
      Date.now(),
    );
}
/** Queues a lookup for the pending files that have not had one. */
export function enqueueMatch() {
  addMatch();
  wake();
}
let retrying: NodeJS.Timeout | undefined;
/** Tries failed lookups again once their wait is over, or the key changed. */
function retryMatch() {
  const before = failedBefore();
  if (!(before.at || before.refused) || refused()) return;
  if (before.at && before.at > Date.now()) {
    retrying ??= setTimeout(() => {
      retrying = undefined;
      wake();
    }, before.at - Date.now()).unref();
  } else if (
    !one("SELECT id FROM jobs WHERE kind='match' AND status='running'")
  )
    addMatch();
}
let running = false;
export function wake() {
  upgrade();
  retryMatch();
  queueRecheck();
  admitWaiting();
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
          if (job.kind === "recheck") await recheck();
          else if (job.kind === "match") await matchPending();
          else {
            await scan(job.folder, job.id);
            hideCopies();
            queueStructured();
            enqueueMatch();
          }
          if (job.kind === "match") set("retry", "");
          run("UPDATE jobs SET status='done' WHERE id=?", job.id);
        } catch (e) {
          if (job.kind === "match") backOff(e);
          else if (e instanceof Unauthorized) backOff(e);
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
  // One file with several episodes never takes the name of one of them.
  const whole = tv && parsePath(f.path).several;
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
  return join(
    show,
    season,
    whole ? basename(f.path) : name + " " + tags + extname(f.path),
  );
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
    : ["custom", m.title, m.year || ""]
        .concat(m.season != null ? [m.season, m.episode] : [])
        .join(":");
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
  const old = one("SELECT rowid id,hash FROM locations WHERE path=?", path);
  if (old?.hash === hash) return;
  let location = old?.id;
  if (old) {
    // The file that was here is gone, and this one took its name.
    run(
      "UPDATE locations SET hash=?,title=?,source=?,placed=? WHERE rowid=?",
      hash,
      title,
      source,
      placed ? 1 : 0,
      old.id,
    );
    run("DELETE FROM captions WHERE location=?", old.id);
  } else
    location = Number(
      run(
        "INSERT INTO locations(path,hash,title,source,placed) VALUES(?,?,?,?,?)",
        path,
        hash,
        title,
        source,
        placed ? 1 : 0,
      ).lastInsertRowid,
    );
  for (const n of captions) {
    const language = n.slice(stem.length + 1).split(".");
    run(
      "INSERT INTO captions(location,path,lang) VALUES(?,?,?)",
      location,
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
  keepMatch(other?.id ?? title);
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
