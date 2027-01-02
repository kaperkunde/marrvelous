import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname } from "node:path";
import { execFileSync } from "node:child_process";

const base = mkdtempSync(tmpdir() + "/marr-first-");
process.env.STATE_DIR = base + "/state";
process.env.MEDIA_DIR = base + "/data";
const { root, all, run, set } = await import("../lib/core/db");
const { mediaFolders, wake, scan, pending } = await import("../lib/core/media");
(await import("../lib/core/media")).quiet.ms = 0;
const { action } = await import("../lib/actions");

test("the first scan never takes a mount that holds other things", () => {
  mkdirSync(root + "/Holiday", { recursive: true });
  assert.deepEqual(mediaFolders(), { library: "Media", scan: [] });
  // The mount is the media folder: only its Movies and TV folders.
  mkdirSync(root + "/movies");
  mkdirSync(root + "/TV Shows");
  assert.deepEqual(mediaFolders(), {
    library: "",
    scan: ["TV Shows", "movies"],
  });
  mkdirSync(root + "/media");
  assert.deepEqual(mediaFolders(), { library: "media", scan: ["media"] });
});

test("an upgrade drops only untouched entries of the old root scan", () => {
  const add = (path: string, match: string, status = "pending") =>
    run(
      "INSERT INTO files(path,stamp,hash,match,status) VALUES(?,'','',?,?)",
      path,
      match,
      status,
    );
  set("library", "media");
  run("INSERT INTO jobs(folder,status,updated) VALUES('','done',0)");
  run("INSERT INTO jobs(folder,status,updated) VALUES('Chosen','done',0)");
  mkdirSync(root + "/Holiday", { recursive: true });
  writeFileSync(root + "/Holiday/beach.mp4", "video");
  add("Holiday/beach.mp4", "null");
  add("Holiday/named.mp4", '{"title":"Named"}');
  add("Holiday/skipped.mp4", "null", "skipped");
  add("media/Film.mp4", "null");
  add("Chosen/Film.mp4", "null");
  wake();
  assert.deepEqual(
    all("SELECT path FROM files ORDER BY path").map((f) => f.path),
    [
      "Chosen/Film.mp4",
      "Holiday/named.mp4",
      "Holiday/skipped.mp4",
      "media/Film.mp4",
    ],
  );
  assert.ok(existsSync(root + "/Holiday/beach.mp4"));
  // Once only.
  add("Holiday/later.mp4", "null");
  wake();
  assert.equal(all("SELECT * FROM files").length, 5);
});

test("an ignored folder stays out of scans until it is not", async () => {
  run("DELETE FROM files");
  for (const [i, path] of [
    "Home/a",
    "Home/Trip/b",
    "Home Movies/c",
  ].entries()) {
    mkdirSync(dirname(root + "/" + path), { recursive: true });
    execFileSync("ffmpeg", [
      ...["-v", "error", "-f", "lavfi", "-i"],
      `color=c=navy:s=320x180:d=${i + 1}`,
      ...["-c:v", "libx264", `${root}/${path}.mp4`],
    ]);
  }
  const admin = { owner: 1, profile: 1, key: "x", admin: true, pin: false };
  const paths = () =>
    pending()
      .map((f) => f.path)
      .sort();
  // The text file from the test above is not a video and counts as an error.
  await scan("", 0);
  const everything = paths();
  assert.ok(everything.includes("Home/Trip/b.mp4"));
  await assert.rejects(
    action({ ...admin, admin: false }, "ignore_folder", { folder: "Home" }),
    /Administrator/,
  );
  const rest = everything.filter((p) => !p.startsWith("Home/"));
  assert.equal(rest.length, everything.length - 2);
  await action(admin, "ignore_folder", { folder: "Home" });
  assert.deepEqual(paths(), rest);
  await scan("", 0);
  assert.deepEqual(paths(), rest);
  assert.ok(existsSync(root + "/Home/Trip/b.mp4"));
  const listed = (await action(admin, "imports", {})) as { ignored: string[] };
  assert.deepEqual(listed.ignored, ["Home"]);
  await action(admin, "unignore_folder", { folder: "Home" });
  await scan("", 0);
  assert.deepEqual(paths(), everything);
});
