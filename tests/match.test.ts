import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { settled } from "./wait";

const base = mkdtempSync(tmpdir() + "/marr-match-");
process.env.STATE_DIR = base + "/state";
process.env.MEDIA_DIR = base + "/data";
const { root, all, one, set } = await import("../lib/core/db");
const { scan, pending } = await import("../lib/core/media");
(await import("../lib/core/media")).quiet.ms = 0;
const { action, library } = await import("../lib/actions");
const admin = { owner: 1, profile: 1, key: "fixture", admin: true, pin: false };

async function save(key: string) {
  await action(admin, "settings", { folder: "Media", key });
  await settled(one);
}

test("a later key matches waiting files once, into a new Media folder", async () => {
  mkdirSync(root + "/Inbox", { recursive: true });
  for (const [i, name] of ["Alpha", "Beta", "Home"].entries())
    execFileSync("ffmpeg", [
      ...["-v", "error", "-f", "lavfi", "-i"],
      `color=c=navy:s=64x36:r=1:d=${600 + i}`,
      ...["-c:v", "libx264", `${root}/Inbox/${name}.2020.mp4`],
    ]);
  set("library", "Media");
  const saved = global.fetch;
  const calls: string[] = [];
  let status = 401;
  global.fetch = async (input) => {
    const url = new URL(String(input));
    calls.push(url.pathname);
    if (status !== 200) return new Response(null, { status });
    const title = url.searchParams.get("query");
    return Response.json(
      title
        ? {
            results: [
              {
                id: title === "alpha" ? 1 : 2,
                title,
                release_date: "2020-01-01",
              },
            ],
          }
        : {
            id: Number(url.pathname.split("/").pop()),
            title: url.pathname.endsWith("/1") ? "Alpha" : "Beta",
            release_date: "2020-01-01",
            runtime: 10,
          },
    );
  };
  try {
    await scan("", 0);
    assert.ok(!existsSync(root + "/Media"));
    const home = pending().find((f) => f.path.includes("Home"))!.id;
    await action(admin, "custom", { id: home, title: "Home video" });
    await settled(one);
    assert.equal(calls.length, 0);

    // A refused key stops at once and leaves the files for the next one.
    await save("wrong");
    assert.equal(calls.length, 1);
    assert.equal(one("SELECT status FROM jobs")!.status, "failed");

    status = 200;
    await save("good");
    assert.equal(calls.length, 5);
    assert.equal(pending().length, 0);
    assert.deepEqual(
      library(1)
        .map((t) => t.title)
        .sort(),
      ["Alpha", "Beta", "Home video"],
    );
    for (const row of all("SELECT path FROM locations"))
      assert.match(row.path, /^Media\/Movies\//);

    const jobs = all("SELECT * FROM jobs").length;
    await save("another");
    await action(admin, "imports", {});
    assert.equal(all("SELECT * FROM jobs").length, jobs);
    assert.equal(calls.length, 5);
  } finally {
    global.fetch = saved;
  }
});
