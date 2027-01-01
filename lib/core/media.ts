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
} from "node:fs";
import { readdir, copyFile, constants } from "node:fs/promises";
import { join, basename, dirname, extname, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { all, get, one, run, need, root, state, Problem, type Row } from "./db";
import { parseName, search, details } from "./catalog";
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
export async function scan(folder: string, id: number) {
  for await (const file of walk(folder)) {
    try {
      if (
        one("SELECT path FROM locations WHERE path=? OR source=?", file, file)
      )
        continue;
      const abs = safe(file),
        before = stamp(abs);
      if (one("SELECT id FROM files WHERE path=? AND stamp=?", file, before))
        continue;
      const digest = await hash(abs);
      if (!one("SELECT hash FROM assets WHERE hash=?", digest)) {
        const facts = await probe(abs);
        run(
          "INSERT OR IGNORE INTO assets VALUES(?,?)",
          digest,
          JSON.stringify(facts),
        );
      }
      const guess = parseName(file);
      let match = null;
      if (get("key"))
        try {
          const choices = (
            await search(guess.title, guess.season !== null)
          ).filter(
            (m: Row) =>
              m.title.toLowerCase() === guess.title.toLowerCase() &&
              (!guess.year || m.year === guess.year),
          );
          if (choices.length === 1)
            match = await details({ ...guess, ...choices[0] });
        } catch {
          /* An offline provider must not prevent manual matching. */
        }
      need(before === stamp(abs), "Changed while scanning.");
      run(
        "INSERT OR REPLACE INTO files(path,stamp,hash,match,status) VALUES(?,?,?,?,?)",
        file,
        before,
        digest,
        JSON.stringify(match),
        "pending",
      );
    } catch {
      run("UPDATE jobs SET errors=errors+1 WHERE id=?", id);
    }
  }
}
let running = false;
export function wake() {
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
          await scan(job.folder, job.id);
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
    "SELECT files.*,facts,(SELECT COUNT(*) FROM locations l WHERE l.hash=files.hash)+(SELECT COUNT(*) FROM files f WHERE f.hash=files.hash AND f.id!=files.id AND f.status='pending') AS duplicates FROM files JOIN assets USING(hash) WHERE status='pending'",
  ).map(
    (f) =>
      ({ ...f, match: JSON.parse(f.match), facts: JSON.parse(f.facts) }) as Row,
  );
}
const clean = (s: string) =>
  s
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100);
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
  return join(
    get("library"),
    tv ? "TV Shows" : "Movies",
    t,
    tv ? "Season " + s : "",
    name + " " + tags + extname(f.path),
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
export function preview(ids: number[], mode: string, existing = false) {
  need(["copy", "move"].includes(mode), "Choose Move or Copy.");
  need(new Set(ids).size === ids.length, "Choose each file once.");
  const files: Row[] = existing
    ? ids.map(indexed)
    : pending().filter((f) => ids.includes(f.id));
  need(files.length && files.length === ids.length, "Review your selection.");
  const taken = new Set<string>();
  const changes: Row[] = files.map((f) => {
    need(f.match, "Match each file first.");
    let dest = destination(f);
    if (taken.has(dest) || (dest !== f.path && existsSync(safe(dest))))
      dest =
        dest.slice(0, -extname(dest).length) +
        " [" +
        f.hash.slice(0, 10) +
        "-" +
        f.id +
        "]" +
        extname(dest);
    need(
      !taken.has(dest) && (dest === f.path || !existsSync(safe(dest))),
      "Destination exists.",
    );
    taken.add(dest);
    return { ...f, dest };
  });
  const id = randomUUID(),
    bytes =
      mode === "copy"
        ? changes.reduce(
            (n, f) => n + (f.dest === f.path ? 0 : f.facts.size),
            0,
          )
        : 0;
  const plan = { id, mode, changes, bytes, library: get("library") };
  run("INSERT INTO plans VALUES(?,?,'ready')", id, JSON.stringify(plan));
  return plan;
}
function validate(f: Row) {
  if (f.existing) {
    const now = indexed(f.id);
    need(
      now.stamp === f.stamp &&
        now.path === f.path &&
        now.hash === f.hash &&
        JSON.stringify(now.match) === JSON.stringify(f.match),
      "Version changed. Review again.",
    );
  } else {
    const row = one("SELECT * FROM files WHERE id=?", f.id);
    need(
      row?.status === "pending" &&
        row?.match === JSON.stringify(f.match) &&
        row.stamp === f.stamp &&
        stamp(safe(f.path)) === f.stamp,
      "Source changed. Review again.",
    );
  }
  need(
    f.path === f.dest || !existsSync(safe(f.dest)),
    "Destination changed. Review again.",
  );
}
export async function apply(id: string) {
  const plan = one(
    "UPDATE plans SET status='running' WHERE id=? AND status='ready' RETURNING body",
    id,
  );
  need(plan, "Review the import again.");
  const { changes, mode, bytes, library } = JSON.parse(plan.body);
  need(get("library") === library, "Library changed.");
  changes.forEach(validate);
  const fs = statfsSync(safe(library));
  need(bytes <= fs.bavail * fs.bsize, "Not enough space.");
  const outcomes = [];
  for (const f of changes) {
    try {
      validate(f);
      const src = safe(f.path),
        dst = safe(f.dest);
      need((await hash(src)) === f.hash, "Source changed.");
      validate(f);
      if (src !== dst) {
        mkdirSync(dirname(dst), { recursive: true });
        safe(f.dest);
        if (mode === "move") {
          need(
            statSync(src).dev === statSync(dirname(dst)).dev,
            "Choose Copy across filesystems.",
          );
          linkSync(src, dst);
        } else {
          const tmp = join(dirname(dst), ".marrvelous-" + randomUUID());
          await copyFile(src, tmp, constants.COPYFILE_EXCL);
          try {
            need((await hash(tmp)) === f.hash, "Copy verification failed.");
            validate(f);
            linkSync(tmp, dst);
          } finally {
            unlinkSync(tmp);
          }
        }
      }
      if (f.existing) {
        run(
          "UPDATE locations SET path=? WHERE rowid=? AND path=?",
          f.dest,
          f.id,
          f.path,
        );
      } else {
        const m = f.match,
          key = m.remote
            ? [m.kind, m.remote, m.season, m.episode].join(":")
            : "custom:" + m.title + ":" + (m.year || "");
        run(
          "INSERT OR IGNORE INTO titles(identity,metadata,edits) VALUES(?,?,'{}')",
          key,
          JSON.stringify(m),
        );
        const title = one("SELECT id FROM titles WHERE identity=?", key)!.id;
        const stem = basename(src, extname(src));
        const captions = (await readdir(dirname(src))).filter(
          (n) =>
            n.startsWith(stem + ".") &&
            /^(?:[a-z]{2,3}\.)?vtt$/i.test(n.slice(stem.length + 1)),
        );
        const loc = run(
          "INSERT INTO locations VALUES(?,?,?,?)",
          f.dest,
          f.hash,
          title,
          mode === "copy" ? f.path : null,
        );
        for (const n of captions) {
          const language = n.slice(stem.length + 1).split(".");
          run(
            "INSERT INTO captions(location,path,lang) VALUES(?,?,?)",
            Number(loc.lastInsertRowid),
            join(dirname(f.path), n),
            language.length > 1 ? language[0] : "und",
          );
        }
      }
      if (
        src !== dst &&
        mode === "move" &&
        stamp(src) === f.stamp &&
        stamp(dst) === f.stamp
      )
        unlinkSync(src);
      if (!f.existing) run("DELETE FROM files WHERE id=?", f.id);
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
