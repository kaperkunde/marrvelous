import test from "node:test";
import assert from "node:assert/strict";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname } from "node:path";
import { execFileSync } from "node:child_process";
import { settled } from "./wait";

const base = mkdtempSync(tmpdir() + "/marr-update-");
process.env.STATE_DIR = base + "/state";
process.env.MEDIA_DIR = base + "/data";
const { root, all, one, run, set, box } = await import("../lib/core/db");
const media = await import("../lib/core/media");
const { action, library } = await import("../lib/actions");
const admin = { owner: 1, profile: 1, key: "fixture", admin: true, pin: false };
media.quiet.ms = 0;

/** The shapes of a real library, with other titles, and more episodes. */
const listed = readFileSync("tests/fixtures/library-paths.txt", "utf8")
  .trim()
  .split("\n");
const more = [
  [/S01E01 \(1080p/, "S01E02 (1080p", "S01E03 (1080p"],
  [/S15E18 Dusk/, "S15E19 Embers", "S15E20 Dawn"],
  [/S02E01 Crossing/, "S02E02 Ashes"],
  [/S09E01\.Orb/, "S09E02.Orb"],
] as const;
const paths = listed.flatMap((path) => {
  const rule = more.find(([marker]) => marker.test(path));
  return rule
    ? [path, ...rule.slice(1).map((to) => path.replace(rule[0], String(to)))]
    : [path];
});
const films = paths.filter((p) => p.startsWith("Media/Movies/"));

type Title = [number, string, number, number];
const movies: Title[] = [
  [1, "Before Sunrise", 1995, 20],
  [2, "Pacific Rim", 2013, 30],
  [3, "Pacific", 2013, 90],
  [4, "Pacific", 2005, 20],
  [5, "Wallace & Gromit: The Curse of the Were-Rabbit", 2005, 60],
  [6, "Knives Out", 2019, 50],
  [7, "The Lord of the Rings: The Two Towers", 2002, 80],
  [8, "The Lord of the Rings: The Return of the King", 2003, 80],
  [9, "Die Hard", 1988, 70],
  [10, "Die Hard 2: Die Harder", 1990, 60],
  [11, "Lantern Hill", 2026, 40],
  [12, "Lantern Hill", 1976, 10],
  [13, "Blue Harbor", 2020, 30],
  [14, "Moon-Runner: First Light", 2026, 90],
  [15, "Drive", 2011, 60],
  [16, "Drive", 2010, 5],
  [17, "Drive", 1997, 5],
  [18, "The Grand Budapest Hotel", 2014, 60],
  [19, "The Tempest", 2026, 70],
  [20, "The Tempest", 2010, 20],
  [21, "We Were Only Passing Through", 2026, 5],
];
const shows: Title[] = [
  [31, "Twin Peaks", 1990, 60],
  [32, "Adventure Time", 2010, 200],
  [33, "Battlestar Galactica", 2004, 300],
  [34, "Battlestar Galactica", 1978, 8],
  [35, "The Bridge", 2011, 60],
];
const seasonCount: Record<number, number> = { 31: 3, 34: 1, 35: 6, 32: 9 };
const answer = ([id, title, year, popularity]: Title) => ({
  id,
  title,
  name: title,
  popularity,
  release_date: year + "-01-01",
  first_air_date: year + "-01-01",
});
const calls: string[] = [];
global.fetch = async (input) => {
  const url = new URL(String(input));
  const query = url.searchParams.get("query");
  const [, kind, id, , season] = url.pathname.slice(2).split("/");
  calls.push(query ? kind + " " + id + " " + query : url.pathname.slice(2));
  if (query !== null) {
    // Like TMDB, rivals come along: anything that shares the first word.
    const word = query.split(" ")[0];
    return Response.json({
      results: (url.pathname.includes("/tv") ? shows : movies)
        .filter((t) => t[1].toLowerCase().split(/[ :]/)[0] === word)
        .map(answer),
    });
  }
  if (season)
    return Response.json({
      episodes: Array.from({ length: 22 }, (_, i) => ({
        episode_number: i + 1,
        name: "Part " + (i + 1),
      })),
    });
  const found = (kind === "tv" ? shows : movies).find((t) => t[0] === +id)!;
  return Response.json({
    ...answer(found),
    runtime: 120,
    seasons: Array.from({ length: seasonCount[+id] ?? 15 }, (_, i) => ({
      season_number: i + 1,
      episode_count: 22,
    })),
  });
};

let made = 0;
function video(path: string, seconds = ++made) {
  mkdirSync(dirname(root + "/" + path), { recursive: true });
  execFileSync("ffmpeg", [
    ...["-v", "error", "-f", "lavfi", "-i"],
    `color=c=navy:s=64x36:r=1:d=${seconds}`,
    ...["-c:v", "libx264", `${root}/${path}`],
  ]);
}
const files = () =>
  readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((p) => statSync(root + "/" + p).isFile())
    .sort()
    .map((p) => {
      const s = statSync(root + "/" + p);
      return [p, s.ino, s.size, s.mtimeMs].join(" ");
    });

test("an update takes the waiting library in, without one question", async () => {
  for (const path of paths) video(path);
  const partial = films.find((p) => p.includes("Pacific"))!;
  const ampersand = films.find((p) => p.includes("Gromit"))!;
  const rivals = films.find((p) => p.includes("Drive"))!;
  const seeding = [ampersand, partial, rivals].map(
    (p) => "Torrents/" + p.split("/").pop(),
  );
  mkdirSync(root + "/Torrents");
  for (const [i, path] of [ampersand, partial, rivals].entries())
    copyFileSync(root + "/" + path, root + "/" + seeding[i]);
  video("Torrents/skipped.mp4");

  // The database as the old version left it: one scan of everything, old
  // matches on some entries, nothing looked up since.
  set("key", "");
  await media.scan("", 0);
  // The old version had no other state than pending.
  run("UPDATE files SET status='pending',looked=0");
  const old = (like: string, match: object) =>
    run(
      "UPDATE files SET match=? WHERE path LIKE ?",
      JSON.stringify(match),
      like,
    );
  for (const [id, title, year] of movies.filter((m) =>
    [2, 5, 6, 9, 15].includes(m[0]),
  ))
    old(`%/${title.split(":")[0]}%`, {
      kind: "movie",
      remote: id,
      title,
      year: String(year),
    });
  // One that no longer says what the path says.
  old("Media/Movies/Blue Harbor%", {
    kind: "movie",
    remote: 4,
    title: "Pacific",
    year: "2005",
  });
  old("%Twin Peaks S01E03%", {
    kind: "tv",
    remote: 31,
    title: "Twin Peaks",
    year: "1990",
    season: 1,
    episode: 3,
  });
  old("Torrents/Wallace%", { kind: "movie", remote: 5, title: "D", year: "" });
  run("UPDATE files SET status='skipped' WHERE path='Torrents/skipped.mp4'");
  run("DELETE FROM jobs");
  run("INSERT INTO jobs(id,folder,status,updated) VALUES(1,'','done',0)");
  run("DELETE FROM settings WHERE k='matcher'");
  set("library", "Media");
  set("tidied", "1");
  set("key", box().seal("fixture"));
  const before = files();

  // Opening the app is all it takes.
  await action(admin, "imports", {});
  await settled(one);

  assert.deepEqual(
    all("SELECT path,status FROM files").map((f) => f.path + " " + f.status),
    ["Torrents/skipped.mp4 skipped"],
  );
  assert.deepEqual(
    all("SELECT path FROM locations")
      .map((l) => l.path)
      .sort(),
    [...paths].sort(),
  );
  assert.deepEqual(files(), before, "no file moved, renamed or copied");
  assert.deepEqual(
    [...new Set(library(1).map((t) => t.remote))].sort((a, b) => a - b),
    [1, 2, 5, 6, 7, 8, 9, 10, 11, 13, 14, 15, 18, 19, 21, 31, 32, 33, 35],
  );
  // Once per film, show and season.
  assert.equal(new Set(calls).size, calls.length, calls.join("\n"));
  assert.equal(
    calls.filter((c) => c === "search tv battlestar galactica").length,
    1,
  );
  assert.equal(calls.filter((c) => c.startsWith("/tv/33/season")).length, 2);

  // A restart repeats nothing.
  const count = calls.length;
  const jobs = all("SELECT id FROM jobs").length;
  media.wake();
  await action(admin, "imports", {});
  await settled(one);
  assert.equal(calls.length, count);
  assert.equal(all("SELECT id FROM jobs").length, jobs);

  // Scanning the seeding folder on purpose neither moves nor asks.
  media.enqueue("Torrents");
  await settled(one);
  assert.equal(media.pending().length, 0);
  assert.deepEqual(files(), before);
});

test("a disc folder: the stream as long as the film is the film", async () => {
  movies.push([40, "Disc Film", 2001, 5]);
  video("Media/Movies/Disc Film (2001)/00001.m2ts", 60);
  video("Media/Movies/Disc Film (2001)/00002.m2ts", 7200);
  media.enqueue("Media/Movies/Disc Film (2001)");
  await settled(one);
  assert.deepEqual(
    all("SELECT path FROM locations WHERE path LIKE '%Disc Film%'").map(
      (l) => l.path,
    ),
    ["Media/Movies/Disc Film (2001)/00002.m2ts"],
  );
  assert.equal(media.pending().length, 0);
});

test("a show in real doubt is one question for all its episodes", async () => {
  shows.push([50, "Twin", 2001, 10], [51, "Twin", 2010, 11]);
  const episodes = ["1/Twin S01E01", "1/Twin S01E02", "2/Twin S02E01"].map(
    (e) => `Media/TV/Twin/Season ${e}.mp4`,
  );
  for (const path of episodes) video(path);
  media.enqueue("Media/TV/Twin");
  await settled(one);
  const asked = (await action(admin, "imports", {})) as {
    files: { id: number; show: string; candidates: { remote: number }[] }[];
  };
  assert.equal(asked.files.length, 3);
  assert.equal(new Set(asked.files.map((f) => f.show)).size, 1);
  await action(admin, "match", {
    ids: asked.files.map((f) => f.id),
    remote: asked.files[0].candidates[0].remote,
    kind: "tv",
  });
  await settled(one);
  assert.equal(media.pending().length, 0);
});
