import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  symlinkSync,
  existsSync,
  appendFileSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
const base = mkdtempSync(tmpdir() + "/marr-");
process.env.STATE_DIR = base + "/state";
process.env.MEDIA_DIR = base + "/media";
const { root, all, one, run, set, box } = await import("../lib/core/db");
const { safe, scan, pending, preview, apply } =
  await import("../lib/core/media");
(await import("../lib/core/media")).quiet.ms = 0;
const { action, library } = await import("../lib/actions");
const { settled } = await import("./wait");
const { lookup } = await import("../lib/core/catalog");
const { parsePath } = await import("../lib/core/names");
const admin = { owner: 1, profile: 1, key: "fixture", admin: true, pin: false };
mkdirSync(root + "/Inbox", { recursive: true });
const source = root + "/Inbox/Example.2020.mp4";
test("scan, copy, direct library lookup, reimport, move and stale approval", async () => {
  const video = (path: string, seconds: number) =>
    execFileSync("ffmpeg", [
      ...["-v", "error", "-f", "lavfi", "-i"],
      `color=c=navy:s=320x180:d=${seconds}`,
      ...["-c:v", "libx264", path],
    ]);
  video(source, 1);
  writeFileSync(source.replace(".mp4", ".en.vtt"), "WEBVTT\n");
  const original = readFileSync(source);
  await scan("", 0);
  const file = pending()[0];
  assert.equal(file.facts.height, 180);
  assert.equal(file.match, null);
  set("mode", "copy");
  await action(admin, "custom", {
    id: file.id,
    title: "Example",
    year: "2020",
  });
  await settled(one);
  const copied = String(one("SELECT path FROM locations")!.path);
  assert.deepEqual(readFileSync(source), original);
  assert.deepEqual(readFileSync(safe(copied)), original);
  await scan("", 0);
  assert.equal(pending().length, 0);
  set("mode", "move");
  video(root + "/Inbox/second.mp4", 2);
  await scan("", 0);
  await action(admin, "custom", { id: pending()[0].id, title: "Another" });
  await settled(one);
  assert.ok(!existsSync(root + "/Inbox/second.mp4"));
  assert.equal(library(1).length, 2);
  await action(admin, "progress", { title: 1, seconds: 0.5, total: 1 });
  assert.equal(library(1, "Example")[0].seconds, 0.5);
  assert.equal(library(2, "Example")[0].seconds, null);
  const existing = library(1, "Example")[0];
  await action(admin, "edit", { id: existing.id, title: "Renamed" });
  const updated = (await action(admin, "reorganize", {
    versions: [existing.versions[0].id],
  })) as ReturnType<typeof preview>;
  assert.equal(existing.versions[0].captions[0].lang, "en");
  assert.match(updated.changes[0].dest, /Renamed/);
  assert.ok((await apply(updated.id))[0].ok);
  await assert.rejects(apply(updated.id));
  assert.equal(library(1, "Renamed")[0].seconds, 0.5);
  assert.deepEqual(readFileSync(safe(updated.changes[0].dest)), original);
  await action(admin, "edit", { id: existing.id, title: "Again" });
  const stale = preview([existing.versions[0].id]);
  appendFileSync(safe(updated.changes[0].dest), "changed");
  await assert.rejects(apply(stale.id), /changed/);
  assert.ok(existsSync(safe(updated.changes[0].dest)));
});
test("folder containment and viewer access", async () => {
  symlinkSync(base, root + "/escape");
  for (const path of ["../state", "/etc", "escape/state"])
    assert.throws(() => safe(path));
  for (const name of [
    "scan",
    "approve",
    "edit",
    "settings",
    "set_pin",
    "custom",
    "add_profile",
  ])
    await assert.rejects(action({ ...admin, admin: false }, name, {}));
  await assert.rejects(
    action({ ...admin, admin: false }, "scan", { folder: "" }),
    /Administrator/,
  );
  assert.equal(parsePath("The.Show.S01E02.1080p.mkv").episode, 2);
});
test("coalesce lookups, reuse results, preserve data on provider failure", async () => {
  const saved = global.fetch;
  let calls = 0;
  global.fetch = async () => {
    calls++;
    return Response.json({ results: [1] });
  };
  try {
    set("key", box().seal("fixture"));
    const path = "/search/movie?query=test";
    await Promise.all([lookup(path), lookup(path)]);
    await lookup(path);
    library(1);
    assert.equal(calls, 1);
    global.fetch = async () => new Response(null, { status: 401 });
    await assert.rejects(lookup(path, true));
    assert.deepEqual(await lookup(path), { results: [1] });
  } finally {
    global.fetch = saved;
  }
});

test("administrator lock is session-specific and resets on viewer selection", async () => {
  run("INSERT INTO profiles(id,name,userId) VALUES(1,'Owner','test')");
  run("INSERT INTO profiles(id,name) VALUES(2,'Viewer')");
  await action(admin, "select", { id: 1 });
  await action(admin, "set_pin", { pin: "7315" });
  await assert.rejects(
    action({ ...admin, admin: false }, "unlock", { pin: "0000" }),
    /Incorrect PIN/,
  );
  await action({ ...admin, admin: false }, "unlock", { pin: "7315" });
  assert.ok(all("SELECT unlocked FROM active")[0].unlocked > Date.now());
  await action(admin, "select", { id: 2 });
  assert.equal(all("SELECT unlocked FROM active")[0].unlocked, 0);
  await assert.rejects(
    action({ ...admin, profile: 2, admin: false }, "unlock", { pin: "7315" }),
    /administrator profile/,
  );
});

test("TV match, offline library reads and refresh preserve manual edits", async () => {
  const saved = global.fetch;
  let calls = 0;
  global.fetch = async (input) => {
    calls++;
    const url = String(input);
    if (url.includes("season/2"))
      return Response.json({
        episodes: [
          {
            episode_number: 4,
            name: "The fourth",
            overview: "New description",
          },
        ],
      });
    return Response.json({
      id: 93,
      name: "Show",
      first_air_date: "2022-01-02",
    });
  };
  try {
    const metadata = {
      kind: "tv",
      remote: 93,
      season: 2,
      episode: 4,
      title: "Show",
    };
    const id = Number(
      run(
        "INSERT INTO titles(identity,metadata,edits) VALUES(?,?,?)",
        "tv:93:2:4",
        JSON.stringify(metadata),
        JSON.stringify({ title: "Hand edited" }),
      ).lastInsertRowid,
    );
    await action(admin, "refresh", { id });
    assert.equal(calls, 2);
    global.fetch = async () => {
      throw Error("offline");
    };
    await assert.rejects(action(admin, "refresh", { id }));
    const item = library(1, "hand edited")[0];
    assert.equal(item.subtitle, "The fourth");
    assert.equal(item.description, "New description");
    assert.equal(item.year, "2022");
  } finally {
    global.fetch = saved;
  }
});
