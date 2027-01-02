import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname } from "node:path";
import { execFileSync } from "node:child_process";
import { settled } from "./wait";

const base = mkdtempSync(tmpdir() + "/marr-recheck-");
process.env.STATE_DIR = base + "/state";
process.env.MEDIA_DIR = base + "/data";
const { root, all, one, run, set, box } = await import("../lib/core/db");
const media = await import("../lib/core/media");
const { action, library } = await import("../lib/actions");
const admin = { owner: 1, profile: 1, key: "fixture", admin: true, pin: false };
media.quiet.ms = 0;

const names = ["Right", "Wrong", "Chosen", "Edited", "Ancient", "Later"];
const calls: string[] = [];
let offline = "";
global.fetch = async (input) => {
  const url = new URL(String(input));
  const query = url.searchParams.get("query");
  calls.push(query ?? url.pathname);
  if (offline && (query ?? url.pathname).includes(offline))
    throw Error("offline");
  const film = (id: number) => ({
    id,
    title: names[id - 1],
    release_date: "2000-01-01",
  });
  if (query !== null)
    return Response.json({
      results: [film(names.findIndex((n) => n.toLowerCase() === query) + 1)],
    });
  return Response.json(film(Number(url.pathname.split("/").pop())));
};
const row = (name: string) =>
  one(
    "SELECT * FROM locations WHERE path=?",
    `Movies/${name} (2000)/${name} (2000).mp4`,
  )!;
const title = (name: string) => Number(row(name).title);
const versions = () => names.map((n) => Number(row(n).version));
const asked = async () =>
  (
    (await action(admin, "imports", {})) as {
      unsure: {
        id: number;
        problem: string;
        suggestion: { remote: number };
      }[];
    }
  ).unsure;

test("a new fingerprint version rechecks, and asks only about doubt", async () => {
  set("key", box().seal("fixture"));
  set("library", "");
  for (const [i, name] of names.entries()) {
    const path = `${root}/Movies/${name} (2000)/${name} (2000).mp4`;
    mkdirSync(dirname(path), { recursive: true });
    execFileSync("ffmpeg", [
      ...["-v", "error", "-f", "lavfi", "-i"],
      `color=c=navy:s=64x36:r=1:d=${i + 1}`,
      ...["-c:v", "libx264", path],
    ]);
  }
  media.enqueue("");
  await settled(one);
  assert.equal(all("SELECT * FROM locations").length, names.length);
  assert.deepEqual(
    versions(),
    names.map(() => 1),
  );
  const proof = JSON.parse(row("Right").evidence);
  assert.equal(proof.year, "2000");
  assert.ok(proof.minutes > 0 && proof.score > 0);
  assert.equal(row("Right").decider, "matcher");

  // As an older matcher might have left them: wrong titles, some by a person,
  // one edited, and one from before evidence was stored.
  for (const name of ["Wrong", "Chosen", "Edited", "Ancient"])
    run(
      "UPDATE titles SET metadata=json_set(metadata,'$.remote',99) WHERE id=?",
      title(name),
    );
  run("UPDATE locations SET decider='person' WHERE title=?", title("Chosen"));
  await action(admin, "edit", { id: title("Edited"), title: "Mine" });
  run(
    "UPDATE locations SET decider=NULL,evidence=NULL,version=0 WHERE title=?",
    title("Ancient"),
  );
  await action(admin, "progress", {
    title: title("Wrong"),
    seconds: 1,
    total: 2,
  });
  const files = () => readdirSync(root, { recursive: true }).sort();
  const before = files();
  const count = calls.length;

  // Interrupted: one file at a time, and the provider goes away at "Later",
  // whose saved search is lost.
  run("DELETE FROM cache WHERE k LIKE '%later%'");
  offline = "later";
  media.fingerprint.version = 2;
  media.fingerprint.batch = 1;
  media.wake();
  await settled(one);
  // In the order they were imported: Ancient, Chosen and Edited are done.
  assert.deepEqual(versions(), [1, 1, 2, 2, 2, 1]);
  assert.deepEqual(calls.slice(count), ["later"], "only what was missing");
  media.wake();
  await settled(one);
  assert.equal(calls.length, count + 1, "a failure is not retried at once");

  offline = "";
  run("UPDATE jobs SET updated=0 WHERE kind='recheck'");
  media.wake();
  await settled(one);
  assert.deepEqual(versions(), [2, 2, 2, 2, 2, 2]);
  assert.deepEqual(calls.slice(count), ["later", "later"]);

  const doubts = await asked();
  assert.deepEqual(
    doubts.map((d) => d.id),
    [title("Wrong")],
  );
  assert.ok(doubts[0].problem);
  assert.equal(doubts[0].suggestion.remote, 2);
  assert.deepEqual(files(), before, "a recheck moves nothing");
  const wrong = library(1).find((t) => t.id === title("Wrong"))!;
  assert.equal(wrong.seconds, 1);
  assert.equal(wrong.versions.length, 1, "still playable");
  assert.ok(library(1, "Mine").length);

  await action(admin, "keep_match", { id: title("Wrong") });
  assert.equal((await asked()).length, 0);
  media.fingerprint.version = 3;
  media.fingerprint.batch = 20;
  media.wake();
  await settled(one);
  assert.equal((await asked()).length, 0, "a person's answer stays");
});
