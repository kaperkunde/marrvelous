import test from "node:test";
import assert from "node:assert/strict";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  ftruncateSync,
  writeSync,
  statSync,
  mkdtempSync,
  readFileSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname } from "node:path";
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { settled } from "./wait";

// Cases where the wrong file moved, each found by review.
const base = mkdtempSync(tmpdir() + "/marr-safety-");
process.env.STATE_DIR = base + "/state";
process.env.MEDIA_DIR = base + "/data";
const { root, all, one, set, box } = await import("../lib/core/db");
const media = await import("../lib/core/media");
const { action } = await import("../lib/actions");
const admin = { owner: 1, profile: 1, key: "fixture", admin: true, pin: false };
const quiet = (ms: number) => {
  if (media.quiet) media.quiet.ms = ms;
};

const films: Record<number, [string, string, number]> = {
  27205: ["Inception", "2010", 10],
  1396: ["Mirror", "1975", 10],
  50: ["Christmas", "2019", 0],
  51: ["Birthday", "2011", 9],
  52: ["Secret", "2001", 10],
  70: ["Arrival", "2016", 5],
  80: ["Sparse", "2002", 5],
  81: ["Filled", "2003", 5],
  82: ["Whole", "2004", 5],
  83: ["Otter", "2001", 10],
};
const shows: Record<number, [string, string]> = {
  1396: ["Breaking Bad", "2008"],
  60: ["Lost", "2004"],
};
global.fetch = async (input) => {
  const url = new URL(String(input));
  const query = url.searchParams.get("query");
  const parts = url.pathname.slice(2).split("/");
  const tv = parts.includes("tv");
  const title = (id: number) => {
    const [name, year, runtime] = (tv ? shows : films)[id] as [
      string,
      string,
      number?,
    ];
    return {
      id,
      name,
      title: name,
      release_date: year + "-01-01",
      first_air_date: year + "-01-01",
      runtime,
    };
  };
  if (query !== null)
    return Response.json({
      results: Object.keys(tv ? shows : films)
        .map(Number)
        .map(title)
        .filter((t) => t.title.toLowerCase() === query),
    });
  if (parts.includes("season"))
    return Response.json({
      episodes: [1, 2, 3].map((n) => ({ episode_number: n, runtime: 10 })),
    });
  const id = Number(parts[2]);
  return (tv ? shows : films)[id]
    ? Response.json(title(id))
    : new Response(null, { status: 404 });
};
set("key", box().seal("fixture"));
set("library", "");

let made = 0;
function video(path: string, seconds = 600) {
  mkdirSync(dirname(root + "/" + path), { recursive: true });
  execFileSync("ffmpeg", [
    ...["-v", "error", "-y", "-f", "lavfi", "-i"],
    `color=c=navy:s=64x36:r=1:d=${seconds + ++made}`,
    ...["-c:v", "libx264", `${root}/${path}`],
  ]);
}
async function scanned() {
  media.enqueue("");
  await settled(one);
}
const here = (path: string) => existsSync(root + "/" + path);
const stays = (...paths: string[]) => {
  for (const path of paths) assert.ok(here(path), path + " was moved");
};

test("extras and folder ids never move as films", async () => {
  quiet(0);
  const extras = [
    "Movies/Inception (2010) {tmdb-27205}/Inception-trailer.mp4",
    "Movies/Inception (2010) {tmdb-27205}/Making of.mp4",
    "Movies/Inception (2010) {tmdb-27205}/Featurettes/Inception (2010).mp4",
    "TV/Breaking Bad (2008) [tmdb-1396]/Gag reel.mp4",
  ];
  for (const path of extras) video(path);
  await scanned();
  stays(...extras);
});

test("a personal clip needs a known and fitting length", async () => {
  video("Phone/Christmas 2019.mp4");
  video("Phone/Birthday.mp4", 20);
  await scanned();
  stays("Phone/Christmas 2019.mp4", "Phone/Birthday.mp4");
  const file = media.pending().find((f) => f.path === "Phone/Birthday.mp4")!;
  assert.equal(file.candidates[0].title, "Birthday", "one tap away");
});

test("a skip survives a touched file", async () => {
  video("Keep/Secret 2001.mp4");
  set("key", "");
  await scanned();
  const id = media.pending().find((f) => f.path.startsWith("Keep"))!.id;
  await action(admin, "skip", { id });
  set("key", box().seal("fixture"));
  utimesSync(root + "/Keep/Secret 2001.mp4", 1, 1);
  await scanned();
  stays("Keep/Secret 2001.mp4");
});

test("several episodes in one file are asked about and keep their name", async () => {
  const paths = ["In/Lost S01E01-S01E02.mp4", "In/Lost 1x02-03.mp4"];
  for (const path of paths) video(path);
  await scanned();
  stays(...paths);
  const file = media.pending().find((f) => f.path === paths[0])!;
  await action(admin, "match", { id: file.id, remote: 60, kind: "tv" });
  await settled(one);
  assert.ok(here("TV Shows") === false, "an existing TV folder is used");
  assert.ok(here("TV/Lost (2004)/Season 01/Lost S01E01-S01E02.mp4"));
});

test("sorted shows without a year or with S01 folders stay put", async () => {
  const paths = [
    "TV/Lost/Season 01/Lost S01E03.mp4",
    "TV/Lost (2004)/S01/Lost S01E02.mp4",
  ];
  for (const path of paths) video(path);
  await scanned();
  stays(...paths);
  for (const path of paths)
    assert.ok(one("SELECT path FROM locations WHERE path=?", path), path);
});

test("a changing or incomplete file waits, and imports by itself", async () => {
  const path = "DL/Arrival 2016.mkv";
  mkdirSync(root + "/DL", { recursive: true });
  execFileSync("ffmpeg", [
    ...["-v", "error", "-f", "lavfi", "-i", "testsrc=s=160x90:r=5:d=300"],
    ...["-c:v", "libx264", base + "/whole.mkv"],
  ]);
  const whole = readFileSync(base + "/whole.mkv");
  writeFileSync(root + "/" + path, whole.subarray(0, whole.length >> 1));
  // Quiet, but only half there.
  await scanned();
  stays(path);
  // Whole, but just written.
  writeFileSync(root + "/" + path, whole);
  quiet(3000);
  await scanned();
  stays(path);
  // Left alone long enough: it goes in without another scan.
  const end = Date.now() + 10000;
  while (here(path) && Date.now() < end) {
    media.wake();
    await delay(200);
  }
  await settled(one);
  assert.ok(!here(path));
  quiet(0);

  // The library file is deleted and a different one takes its name.
  const old = one("SELECT * FROM locations WHERE path LIKE '%Arrival%'")!;
  unlinkSync(root + "/" + old.path);
  // The same picture size, so the same name.
  execFileSync("ffmpeg", [
    ...["-v", "error", "-f", "lavfi", "-i", "color=s=160x90:r=5:d=300"],
    ...["-c:v", "libx264", root + "/" + path],
  ]);
  await scanned();
  const rows = all("SELECT * FROM locations WHERE path=?", old.path);
  assert.equal(rows.length, 1);
  assert.notEqual(rows[0].hash, old.hash);
  assert.ok(here(old.path));
});

test("a file with its index in front and data missing is not moved", async () => {
  quiet(0);
  mkdirSync(root + "/Gaps", { recursive: true });
  execFileSync("ffmpeg", [
    ...["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=10:d=300"],
    ...["-c:v", "libx264", "-g", "50", "-movflags", "+faststart"],
    base + "/full.mp4",
  ]);
  const full = readFileSync(base + "/full.mp4");
  const part = (path: string, write: (fd: number) => void) => {
    const fd = openSync(root + "/" + path, "w");
    write(fd);
    closeSync(fd);
  };
  // Sparse: the full size, a third of the data, and the end.
  part("Gaps/Sparse 2002.mp4", (fd) => {
    ftruncateSync(fd, full.length);
    writeSync(fd, full, 0, Math.floor(full.length * 0.31), 0);
    const end = full.length - 100000;
    writeSync(fd, full, end, 100000, end);
  });
  // Preallocated with zeros, with a gap in the middle.
  const zeroed = Buffer.from(full);
  zeroed.fill(0, Math.floor(full.length * 0.4), Math.floor(full.length * 0.7));
  writeFileSync(root + "/Gaps/Filled 2003.mp4", zeroed);
  writeFileSync(root + "/Gaps/Whole 2004.mp4", full);
  await scanned();
  stays("Gaps/Sparse 2002.mp4", "Gaps/Filled 2003.mp4");
  assert.ok(!here("Gaps/Whole 2004.mp4"), "the whole one imports by itself");
  const asked = (await action(admin, "imports", {})) as {
    broken: { id: number; path: string; problem: string }[];
    waiting: unknown[];
  };
  assert.equal(
    asked.broken.filter((f) => f.path.startsWith("Gaps/")).length,
    2,
  );
  assert.ok(asked.broken.every((f) => f.problem));
  assert.equal(asked.waiting.length, 0);
});

test("a name a person gave stays with a file that waits again", async () => {
  video("Own/Otter 2001.mp4");
  // Something else has the name it would get.
  const taken = "Movies/Our otters/Our otters [36p][h264].mp4";
  mkdirSync(dirname(root + "/" + taken), { recursive: true });
  writeFileSync(root + "/" + taken, "someone else's");
  set("key", "");
  await scanned();
  const named = () =>
    one("SELECT match,status FROM files WHERE path='Own/Otter 2001.mp4'")!;
  const id = media.pending().find((f) => f.path.startsWith("Own/"))!.id;
  await action(admin, "custom", { id, title: "Our otters" });
  await settled(one);
  set("key", box().seal("fixture"));
  utimesSync(root + "/Own/Otter 2001.mp4", 1, 1);
  quiet(2000);
  await scanned();
  assert.equal(named().status, "arriving");
  assert.match(named().match, /Our otters/);
  await delay(2100);
  quiet(0);
  await scanned();
  assert.match(named().match, /Our otters/);
  stays("Own/Otter 2001.mp4");
});

test("a skipped file can come back, and other content is a new file", async () => {
  set("key", "");
  video("Skips/one.mp4");
  await scanned();
  const id = media.pending().find((f) => f.path === "Skips/one.mp4")!.id;
  await action(admin, "skip", { id });
  const listed = (await action(admin, "imports", {})) as {
    skipped: { path: string }[];
  };
  assert.ok(listed.skipped.some((f) => f.path === "Skips/one.mp4"));
  await action(admin, "restore", { id });
  const back = () => media.pending().some((f) => f.path === "Skips/one.mp4");
  for (let i = 0; i < 100 && !back(); i++) await delay(50);
  assert.ok(back());
  await action(admin, "skip", {
    id: media.pending().find((f) => f.path === "Skips/one.mp4")!.id,
  });
  await scanned();
  assert.ok(!back());
  video("Skips/one.mp4");
  await scanned();
  assert.ok(back());
});

test("a skipped file with new content is only ever a question", async () => {
  quiet(0);
  mkdirSync(root + "/Again", { recursive: true });
  execFileSync("ffmpeg", [
    ...["-v", "error", "-f", "lavfi", "-i", "testsrc=s=160x90:r=5:d=300"],
    ...["-c:v", "libx264", base + "/done.mkv"],
  ]);
  const done = readFileSync(base + "/done.mkv");
  // Skipped while broken, then the downloads finish: one before a TMDB key.
  const paths = ["Again/Arrival 2016.mkv", "Again/Whole 2004.mkv"];
  const arrive = async (path: string, key: string) => {
    writeFileSync(root + "/" + path, done.subarray(0, done.length >> 1));
    set("key", "");
    await scanned();
    const { id } = one("SELECT id FROM files WHERE path='" + path + "'")!;
    await action(admin, "skip", { id });
    writeFileSync(root + "/" + path, Buffer.concat([done, Buffer.from(path)]));
    set("key", key);
    await scanned();
  };
  await arrive(paths[0], "");
  await arrive(paths[1], box().seal("fixture"));
  set("key", box().seal("fixture"));
  media.enqueueMatch();
  await settled(one);
  // Further rescans, touching, waiting and a dropped entry change nothing.
  await scanned();
  quiet(2000);
  for (const path of paths) utimesSync(root + "/" + path, 1, 1);
  await scanned();
  await delay(2100);
  quiet(0);
  await scanned();
  media.ignore("Again");
  media.unignore("Again");
  await scanned();
  stays(...paths);
  const asked = media.pending().filter((f) => f.path.startsWith("Again/"));
  assert.equal(asked.length, 2);
  for (const f of asked) assert.ok(f.candidates.length, "one tap away");
  // One tap imports it.
  const { id } = asked.find((f) => f.path === paths[1])!;
  await action(admin, "match", { id, remote: 82, kind: "movie" });
  await settled(one);
  assert.ok(!here(paths[1]));
});
