import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { settled } from "./wait";

const base = mkdtempSync(tmpdir() + "/marr-matching-");
process.env.STATE_DIR = base + "/state";
process.env.MEDIA_DIR = base + "/data";
const { root, one, set, box } = await import("../lib/core/db");
const { enqueue, pending, ignore } = await import("../lib/core/media");
(await import("../lib/core/media")).quiet.ms = 0;
const { action, library } = await import("../lib/actions");
const admin = { owner: 1, profile: 1, key: "fixture", admin: true, pin: false };

async function scanned() {
  enqueue("");
  await settled(one);
}
const titles: Record<string, [string, string][]> = {
  // Only found with "&", as TMDB writes it.
  "wallace & gromit the curse of the were rabbit": [
    ["Wallace & Gromit: The Curse of the Were-Rabbit", "2023"],
  ],
  alien: [
    ["Alien", "1979"],
    ["Alien", "2004"],
  ],
  solaris: [
    ["Solaris", "1972"],
    ["Solaris", "2002"],
  ],
  show: [["Show", "2022"]],
  wedding: [["Wedding", "2018"]],
  // The whole title finds nothing, a shorter one only part of it.
  "pacific rim": [["Pacific", "2021"]],
};

test("certain, unsure, unknown and failed lookups", async () => {
  const names = [
    "Wallace.and.Gromit.The.Curse.of.the.Were.Rabbit",
    "Alien",
    "Solaris.2002",
    "Show.S01E02",
    "Show.S01E03E04",
    "Nothing.2020",
    "Broken.2020",
    "Pacific.Rim.Extra.2021",
    // A clip of ten minutes that shares its name with a film of two hours.
    "Wedding",
    "Private/Alien",
  ];
  mkdirSync(root + "/Private", { recursive: true });
  for (const [i, name] of names.entries())
    execFileSync("ffmpeg", [
      ...["-v", "error", "-f", "lavfi", "-i"],
      `color=c=navy:s=64x36:r=1:d=${600 + i}`,
      ...["-c:v", "libx264", `${root}/${name}.mp4`],
    ]);
  set("key", box().seal("fixture"));
  ignore("Private");
  const saved = global.fetch;
  const calls: string[] = [];
  global.fetch = async (input) => {
    const url = new URL(String(input));
    const query = url.searchParams.get("query");
    calls.push(query ?? url.pathname);
    if (query === "broken") return new Response(null, { status: 400 });
    if (query !== null)
      return Response.json({
        results: (titles[query] || []).map(([title, year], i) => ({
          id: query.length * 10 + i,
          title,
          release_date: year + "-01-01",
        })),
      });
    if (url.pathname.includes("/season/"))
      return Response.json({
        episodes: [
          { episode_number: 2, runtime: 10 },
          { episode_number: 3, runtime: 10 },
        ],
      });
    const id = Number(url.pathname.split("/")[3]);
    const show = url.pathname.startsWith("/3/tv/");
    return Response.json({
      id,
      name: show ? "Show" : "Film " + id,
      release_date: "2000-01-01",
      runtime: id === 70 ? 120 : 10,
    });
  };
  try {
    await scanned();
    const file = (name: string) =>
      pending().find((f) => f.path === name + ".mp4")!;
    // The certain ones are in the library already.
    for (const name of [names[0], "Solaris.2002", "Show.S01E02"]) {
      assert.equal(file(name), undefined, name);
      assert.ok(!existsSync(`${root}/${name}.mp4`), name);
    }
    assert.equal(library(1).length, 3);
    for (const name of [
      "Alien",
      "Show.S01E03E04",
      "Pacific.Rim.Extra.2021",
      "Wedding",
    ]) {
      assert.equal(file(name).match, null, name);
      assert.ok(file(name).candidates.length, name);
      assert.ok(existsSync(`${root}/${name}.mp4`), name);
    }
    for (const name of ["Nothing.2020", "Broken.2020"]) {
      assert.equal(file(name).match, null);
      assert.deepEqual(file(name).candidates, []);
    }
    // No result is remembered. An error is not.
    assert.equal(file("Nothing.2020").looked, 1);
    assert.equal(file("Broken.2020").looked, 0);
    // One search per title, and none for the ignored folder.
    assert.equal(calls.filter((c) => c === "alien").length, 1);
    assert.equal(calls.filter((c) => c === "show").length, 1);
    assert.ok(existsSync(root + "/Private/Alien.mp4"));

    const count = calls.length;
    await action(admin, "imports", {});
    await action(admin, "imports", {});
    assert.equal(calls.length, count);

    // Only the failure is tried again.
    await scanned();
    assert.deepEqual(calls.slice(count), ["broken"]);
  } finally {
    global.fetch = saved;
  }
});
