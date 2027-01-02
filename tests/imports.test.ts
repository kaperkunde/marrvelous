import test from "node:test";
import assert from "node:assert/strict";
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname } from "node:path";
import { execFileSync } from "node:child_process";
import { settled } from "./wait";

const base = mkdtempSync(tmpdir() + "/marr-imports-");
process.env.STATE_DIR = base + "/state";
process.env.MEDIA_DIR = base + "/data";
const { root, all, one, run } = await import("../lib/core/db");
const { scan, pending, wake, ignore } = await import("../lib/core/media");
(await import("../lib/core/media")).quiet.ms = 0;
const { action, library } = await import("../lib/actions");
const { shows } = await import("../lib/core/shows");
const admin = { owner: 1, profile: 1, key: "fixture", admin: true, pin: false };

let made = 0;
async function add(name: string) {
  mkdirSync(root + "/In", { recursive: true });
  execFileSync("ffmpeg", [
    ...["-v", "error", "-f", "lavfi", "-i"],
    `color=c=navy:s=160x90:d=${(++made / 10).toFixed(1)}`,
    ...["-c:v", "libx264", `${root}/In/${name}.mp4`],
  ]);
  await scan("", 0);
  return pending().find((f) => f.path === `In/${name}.mp4`)!;
}
const name = async (id: number, title: string) => {
  await action(admin, "custom", { id, title });
  await settled(one);
};
const row = (id: number) => pending().find((f) => f.id === id);
const dest = (title: string) => `Movies/${title}/${title} [90p][h264].mp4`;

test("one decision, one import, with a record", async () => {
  const f = await add("one");
  await Promise.all([
    action(admin, "custom", { id: f.id, title: "One" }),
    action(admin, "custom", { id: f.id, title: "One" }),
  ]);
  await action(admin, "retry", { id: f.id });
  await settled(one);
  assert.equal(all("SELECT * FROM locations").length, 1);
  const moves = all("SELECT * FROM moves");
  assert.equal(moves.length, 1);
  assert.deepEqual(
    [moves[0].source, moves[0].dest, !!moves[0].at, !!moves[0].done],
    ["In/one.mp4", dest("One"), true, true],
  );
  assert.ok(!existsSync(root + "/In/one.mp4"));
});

test("a different file with that name stays, and becomes a question", async () => {
  mkdirSync(dirname(root + "/" + dest("Two")), { recursive: true });
  writeFileSync(root + "/" + dest("Two"), "someone else's");
  const f = await add("two");
  await name(f.id, "Two");
  assert.equal(row(f.id)!.problem, "A different file has this name.");
  assert.ok(existsSync(root + "/In/two.mp4"));
  await action(admin, "retry", { id: f.id, keepBoth: true });
  await settled(one);
  assert.equal(row(f.id), undefined);
  assert.equal(
    readFileSync(root + "/" + dest("Two"), "utf8"),
    "someone else's",
  );
});

test("an exact duplicate is left alone", async () => {
  copyFileSync(root + "/" + dest("One"), root + "/In/again.mp4");
  await scan("", 0);
  // Never moved, and not asked about either.
  assert.ok(!pending().some((x) => x.path === "In/again.mp4"));
  await settled(one);
  assert.ok(existsSync(root + "/In/again.mp4"));
  assert.ok(!existsSync(root + "/" + dest("Elsewhere")));
});

test("a failure shows its reason and can be retried", async () => {
  writeFileSync(root + "/Movies/Three", "in the way");
  const f = await add("three");
  await name(f.id, "Three");
  assert.ok(row(f.id)!.problem);
  assert.ok(existsSync(root + "/In/three.mp4"));
  unlinkSync(root + "/Movies/Three");
  await action(admin, "retry", { id: f.id });
  await settled(one);
  assert.ok(existsSync(root + "/" + dest("Three")));
});

test("an import cut short by a crash is finished, before or after unlinking", async () => {
  for (const [title, unlinked] of [
    ["Four", false],
    ["Five", true],
  ] as const) {
    const f = await add(title);
    mkdirSync(dirname(root + "/" + dest(title)), { recursive: true });
    run(
      "UPDATE files SET match=?,status='importing',claimed=0 WHERE id=?",
      JSON.stringify({ title }),
      f.id,
    );
    run(
      "INSERT INTO moves(file,source,dest,mode,at) VALUES(?,?,?,'move',1)",
      f.id,
      f.path,
      dest(title),
    );
    linkSync(root + "/" + f.path, root + "/" + dest(title));
    if (unlinked) unlinkSync(root + "/" + f.path);
    wake();
    await settled(one);
    assert.equal(row(f.id), undefined, title);
    assert.ok(!existsSync(root + "/" + f.path));
    assert.ok(existsSync(root + "/" + dest(title)));
    assert.equal(
      all("SELECT * FROM locations WHERE path=?", dest(title)).length,
      1,
    );
  }
});

test("named episodes of one show keep their numbers and stay together", async () => {
  for (const n of ["Garden.S02E01", "Garden.S02E02"])
    await name((await add(n)).id, "Garden Diary");
  assert.deepEqual(
    shows(library(1)).map((s) => [
      s.title,
      s.seasons.map((x) => [x.season, x.episodes.map((e) => e.episode)]),
    ]),
    [["Garden Diary", [[2, [1, 2]]]]],
  );
  assert.ok(
    existsSync(
      root +
        "/TV Shows/Garden Diary/Season 02/Garden Diary - S02E02 [90p][h264].mp4",
    ),
  );
});

test("a changed file and an ignored folder are not imported", async () => {
  const f = await add("six");
  writeFileSync(root + "/In/six.mp4", "rewritten");
  await name(f.id, "Six");
  assert.equal(row(f.id)!.problem, "The file changed.");
  const g = await add("seven");
  ignore("In");
  await action(admin, "custom", { id: g.id, title: "Seven" }).catch(() => {});
  await settled(one);
  assert.ok(existsSync(root + "/In/seven.mp4"));
  assert.ok(!existsSync(root + "/" + dest("Seven")));
});
