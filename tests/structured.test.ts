import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname } from "node:path";
import { execFileSync } from "node:child_process";
import { settled } from "./wait";

const base = mkdtempSync(tmpdir() + "/marr-tree-");
process.env.STATE_DIR = base + "/state";
process.env.MEDIA_DIR = base + "/data";
const { root, all, one, set, box } = await import("../lib/core/db");
const { enqueue, pending } = await import("../lib/core/media");
(await import("../lib/core/media")).quiet.ms = 0;
const { action, library } = await import("../lib/actions");
const admin = { owner: 1, profile: 1, key: "fixture", admin: true, pin: false };

async function scanned() {
  enqueue("");
  await settled(one);
}
let made = 0;
function video(path: string, seconds?: number) {
  mkdirSync(dirname(root + "/" + path), { recursive: true });
  execFileSync("ffmpeg", [
    ...["-v", "error", "-f", "lavfi", "-i"],
    `color=c=navy:s=160x90:r=10:d=${seconds ?? (++made / 10).toFixed(1)}`,
    ...["-c:v", "libx264", `${root}/${path}`],
  ]);
}
const files = () =>
  readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((p) => statSync(root + "/" + p).isFile())
    .sort();
const show = "TV/Battlestar Galactica (2005)";

test("a sorted library is read in place, once per show and season", async () => {
  for (const [season, episode] of [
    [1, 1],
    [1, 2],
    [1, 3],
    [2, 1],
    [2, 2],
  ])
    video(
      `${show}/Season 0${season}/Battlestar Galactica (2005) - S0${season}E0${episode}.mp4`,
    );
  video("Films/Pacific Rim (2021)/Pacific Rim (2021).mp4");
  video("Films/Tagged (2000) {tmdb-77}/Tagged (2000).mp4");
  // Two shows of that name and no year to tell them apart.
  video("Odd/Doubt.S01E01.mp4");
  video("Odd/Doubt.S01E02.mp4");
  video("Odd/holiday.mp4");
  set("key", box().seal("fixture"));
  const before = files();
  const saved = global.fetch;
  const calls: string[] = [];
  global.fetch = async (input) => {
    const url = new URL(String(input));
    const query = url.searchParams.get("query");
    const path = url.pathname.slice(2);
    calls.push(query ? path + " " + query : path);
    const named = (id: number, name: string, year: string) => ({
      id,
      name,
      title: name,
      first_air_date: year + "-01-01",
      release_date: year + "-01-01",
    });
    const titles: Record<string, object[]> = {
      "battlestar galactica": [named(1, "Battlestar Galactica", "2005")],
      "pacific rim": [
        named(2, "Pacific", "2021"),
        named(3, "Pacific Rim", "2021"),
      ],
      doubt: [named(4, "Doubt", "2001"), named(5, "Doubt", "2017")],
    };
    if (query) return Response.json({ results: titles[query] || [] });
    if (path.includes("/season/"))
      return Response.json({
        episodes: [1, 2, 3].map((n) => ({
          episode_number: n,
          name: "E" + n,
          runtime: 10,
        })),
      });
    const id = Number(path.split("/")[2]);
    const [name, year] = [
      ["", ""],
      ["Battlestar Galactica", "2005"],
      ["Pacific", "2021"],
      ["Pacific Rim", "2021"],
      ["Doubt", "2001"],
      ["Doubt", "2017"],
    ][id] || ["Tagged", "2000"];
    return Response.json(named(id, name, year));
  };
  try {
    await scanned();
    assert.deepEqual(calls.sort(), [
      "/movie/3",
      "/movie/77",
      "/search/movie holiday",
      "/search/movie pacific rim",
      "/search/tv battlestar galactica",
      "/search/tv doubt",
      "/tv/1",
      "/tv/1/season/1",
      "/tv/1/season/2",
      // Two shows of one name are looked at for the seasons they have.
      "/tv/4",
      "/tv/5",
    ]);
    assert.deepEqual(files(), before, "nothing moved, renamed or copied");
    assert.equal(library(1, "Battlestar Galactica").length, 5);
    assert.equal(library(1, "Pacific Rim").length, 1);
    assert.equal(library(1, "Tagged").length, 1);
    assert.deepEqual(
      pending()
        .map((f) => f.path)
        .sort(),
      ["Odd/Doubt.S01E01.mp4", "Odd/Doubt.S01E02.mp4", "Odd/holiday.mp4"],
    );

    const count = calls.length;
    await scanned();
    await action(admin, "imports", {});
    assert.equal(calls.length, count, "a rescan asks nothing");

    // One answer settles the show and imports it, into the existing TV folder.
    await action(admin, "match", {
      ids: pending()
        .filter((f) => f.path.includes("Doubt"))
        .map((f) => f.id),
      remote: 4,
      kind: "tv",
    });
    await settled(one);
    const imported = () => files().filter((p) => p.includes("Doubt"));
    assert.equal(imported().length, 2);
    for (const path of imported())
      assert.match(path, /^TV\/Doubt \(2001\)\/Season 01\//);
    assert.equal(all("SELECT * FROM moves WHERE done IS NOT NULL").length, 2);

    // Fix match renames what Marrvelous placed, and nothing it adopted.
    const doubt = library(1, "Doubt").find((t) => t.episode === 1)!;
    await action(admin, "fix_match", {
      id: doubt.id,
      remote: 5,
      kind: "tv",
      season: 1,
      episode: 1,
    });
    assert.equal(
      imported().filter((p) => p.startsWith("TV/Doubt (2017)/")).length,
      1,
    );
    const adopted = files().filter((p) => p.startsWith(show));
    const first = library(1, "Battlestar Galactica").find(
      (t) => t.season === 1 && t.episode === 1,
    )!;
    await action(admin, "fix_match", {
      id: first.id,
      remote: 5,
      kind: "tv",
      season: 2,
      episode: 3,
    });
    assert.deepEqual(
      files().filter((p) => p.startsWith(show)),
      adopted,
    );

    // A later episode goes into the show's own folder.
    video("New/Battlestar Galactica.S02E03.mp4", 600);
    await scanned();
    assert.ok(
      files().some((p) =>
        p.startsWith(show + "/Season 02/Battlestar Galactica (2005) - S02E03"),
      ),
    );
  } finally {
    global.fetch = saved;
  }
});
