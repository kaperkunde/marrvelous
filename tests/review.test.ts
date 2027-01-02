import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname } from "node:path";
import { execFileSync } from "node:child_process";
import { settled } from "./wait";

// Cases where review found a wrong move, a hidden file or a stranded upgrade.
const base = mkdtempSync(tmpdir() + "/marr-review-");
process.env.STATE_DIR = base + "/state";
process.env.MEDIA_DIR = base + "/data";
const { root, all, one, get, run, set, box } = await import("../lib/core/db");
const media = await import("../lib/core/media");
const { action } = await import("../lib/actions");
const admin = { owner: 1, profile: 1, key: "fixture", admin: true, pin: false };
media.quiet.ms = 0;

type Title = [number, string, number];
const films: Title[] = [
  [1, "The Matrix", 1999],
  [2, "Star Wars: Episode IV - A New Hope", 1977],
  [3, "The Wedding", 2018],
  [4, "Christmas", 2011],
  [5, "Christmas", 1998],
  [6, "Christmas", 2005],
  [7, "Christmas", 2020],
  [8, "Mission: Impossible - Dead Reckoning Part One", 2023],
  [9, "Skiing", 2019],
  [10, "Star Wars", 1977],
];
const shows: Title[] = [[20, "Westworld", 2016]];
let outage = 0;
const calls: string[] = [];
global.fetch = async (input) => {
  const url = new URL(String(input));
  calls.push(url.pathname);
  if (outage) return new Response(null, { status: outage });
  const query = url.searchParams.get("query");
  const tv = url.pathname.includes("/tv");
  const titles = tv ? shows : films;
  const answer = ([id, title, year]: Title) => ({
    id,
    title,
    name: title,
    release_date: year + "-01-01",
    first_air_date: year + "-01-01",
    runtime: 10,
  });
  if (query !== null) {
    const words = query.split(" ");
    return Response.json({
      results: titles
        .filter((t) => words.some((w) => t[1].toLowerCase().includes(w)))
        .map(answer),
    });
  }
  if (url.pathname.includes("/season/"))
    return Response.json({
      episodes: [1, 2].map((n) => ({ episode_number: n, runtime: 10 })),
    });
  return Response.json(
    answer(titles.find((t) => t[0] === +url.pathname.split("/")[3])!),
  );
};

let made = 0;
function video(path: string, seconds = 600) {
  mkdirSync(dirname(root + "/" + path), { recursive: true });
  execFileSync("ffmpeg", [
    ...["-v", "error", "-f", "lavfi", "-i"],
    `color=c=navy:s=64x36:r=1:d=${seconds + ++made}`,
    ...["-c:v", "libx264", `${root}/${path}`],
  ]);
}
async function scanned(folder = "") {
  media.enqueue(folder);
  await settled(one);
}
const here = (path: string) => existsSync(root + "/" + path);
const adopted = (path: string) =>
  !!one("SELECT path FROM locations WHERE path=?", path);
const imports = async () =>
  (await action(admin, "imports", {})) as {
    files: { id: number; path: string; candidates: unknown[] }[];
    aside: { path: string }[];
    waiting: { path: string }[];
    broken: { path: string }[];
    skipped: { path: string }[];
  };

const loose = [
  "Movies/The Matrix (1999)/Matrix.1999.1080p.mp4",
  "Movies/Star Wars - Episode IV - A New Hope (1977)/Star.Wars.1977.mp4",
  "TV/Westworld/Season 2/Westworld.S02E01.1080p/Westworld.S02E01.mp4",
];
test("nothing inside a Movies or TV folder is moved or renamed", async () => {
  set("key", box().seal("fixture"));
  set("library", "");
  for (const path of loose) video(path, 30);
  await scanned();
  for (const path of loose) assert.ok(here(path) && adopted(path), path);
  assert.equal(
    one(
      "SELECT json_extract(metadata,'$.remote') r FROM titles t JOIN locations l ON l.title=t.id WHERE path=?",
      loose[1],
    )!.r,
    2,
  );
  // A question there, answered with one tap, stays put too.
  const odd = "Movies/Odd/whatever.mp4";
  video(odd);
  await scanned();
  const { id } = (await imports()).files.find((f) => f.path === odd)!;
  await action(admin, "custom", { id, title: "Whatever" });
  await settled(one);
  assert.ok(here(odd) && adopted(odd));
});

test("outside them only the exact title and year move a file", async () => {
  const paths = [
    "Phone/Wedding 2019.mp4",
    "Phone/Christmas.mp4",
    "Phone/Mission.Impossible.Dead.Reckoning.Part.Two.2024.mp4",
  ];
  for (const path of paths) video(path);
  await scanned();
  for (const path of paths) assert.ok(here(path), path + " was moved");
  const { files } = await imports();
  assert.ok(files.find((f) => f.path === paths[0])!.candidates.length);
});

test("camcorder clips are no disc, and every file can be seen", async () => {
  const clips = [
    "Camera/Skiing 2019/00001.mp4",
    "Camera/Skiing 2019/00002.mp4",
  ];
  video(clips[0], 60);
  video(clips[1]);
  video("Movies/Disc (2001)/00001.mp4", 60);
  video("Movies/Disc (2001)/00002.mp4");
  films.push([30, "Disc", 2001]);
  await scanned();
  assert.ok(here(clips[0]));
  const listed = await imports();
  const seen = new Set(
    [
      listed.files,
      listed.aside,
      listed.waiting,
      listed.broken,
      listed.skipped,
    ].flatMap((list) => list.map((f) => f.path)),
  );
  for (const row of all("SELECT path,status FROM files"))
    assert.ok(seen.has(row.path), row.path + " is hidden as " + row.status);
  assert.ok(listed.aside.some((f) => f.path.startsWith("Movies/Disc")));
});

test("an outage does not strand the upgrade, and a bad key stops", async () => {
  run("DELETE FROM files");
  run("DELETE FROM jobs");
  run("DELETE FROM cache");
  set("key", "");
  const names = ["Alpha", "Bravo", "Delta", "Gamma", "Omega"];
  for (const [i, name] of names.entries()) {
    films.push([40 + i, name, 2000]);
    video(`Movies/${name} (2000)/${name} (2000).mp4`, 30);
  }
  await media.scan("", 0);
  // As an updated install: rows waiting, nothing looked up.
  run("DELETE FROM settings WHERE k IN ('matcher','prepared','retry')");
  set("key", box().seal("fixture"));
  const waiting = () =>
    one(
      "SELECT count(*) n FROM files WHERE path LIKE 'Movies/% (2000)/%' AND status='pending'",
    )!.n;
  const open = async () => {
    await imports();
    await settled(one);
  };
  outage = 400;
  await open();
  assert.notEqual(get("matcher"), "1", "not done");
  assert.equal(waiting(), names.length);
  let count = calls.length;
  await open();
  assert.equal(calls.length, count, "waits before the next try");
  const first = JSON.parse(get("retry"));
  assert.ok(first.at > Date.now());

  // The wait is stored, so a restart keeps it. When it is over, it tries again
  // and waits longer.
  set("retry", JSON.stringify({ ...first, at: 1 }));
  await open();
  assert.ok(calls.length > count);
  assert.ok(JSON.parse(get("retry")).at - Date.now() > first.at - Date.now());

  // A refused key stops, until it changes.
  outage = 401;
  set("retry", JSON.stringify({ tries: 2, at: 1 }));
  await open();
  count = calls.length;
  await open();
  await scanned("Movies");
  assert.equal(calls.length, count);

  outage = 0;
  await action(admin, "settings", { folder: "", key: "another" });
  await settled(one);
  await open();
  assert.equal(waiting(), 0);
  assert.equal(get("matcher"), "1");
});
