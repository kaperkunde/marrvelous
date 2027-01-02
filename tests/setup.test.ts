import test from "node:test";
import assert from "node:assert/strict";
import { install, owner } from "./http";

const site = "http://localhost:3000";
const app = await install(site);
const { get, box, all } = await import("../lib/core/db");
const { action } = await import("../lib/actions");

test("the key step needs the administrator and never calls TMDB", async () => {
  const saved = global.fetch;
  let calls = 0;
  global.fetch = async () => {
    calls++;
    throw Error("offline");
  };
  try {
    assert.equal((await app.action("setup", owner)).status, 200);
    const refused = await app.action("setup_key", { key: "fixture-key" });
    assert.equal(refused.status, 400);
    assert.equal(get("key"), "");
    assert.equal(all("SELECT * FROM jobs").length, 0);

    const signedIn = await app.signIn(owner.email, owner.password);
    const cookie = signedIn.headers.get("set-cookie")!.split(";")[0];
    const status = async () => (await app.action("status", {}, cookie)).json();
    // Still there after a reload.
    assert.equal((await status()).keyStep, true);
    assert.equal((await status()).keyStep, true);

    const key = { key: "fixture-key" };
    assert.equal((await app.action("setup_key", key, cookie)).status, 200);
    assert.notEqual(get("key"), key.key);
    assert.equal(box().open(get("key")), key.key);
    assert.equal((await status()).keyStep, undefined);
    // The mount holds no media folder, so nothing is scanned.
    assert.equal(all("SELECT * FROM jobs").length, 0);
    // Media is still the library, and Settings can be saved before it exists.
    assert.equal(get("library"), "Media");
    const admin = { owner: 1, profile: 1, key: "x", admin: true, pin: false };
    await action(admin, "settings", { folder: "Media" });

    // Afterwards the key changes in Settings only, behind the admin lock.
    const again = await app.action("setup_key", { key: "other" }, cookie);
    assert.equal(again.status, 400);
    assert.equal(box().open(get("key")), key.key);
    assert.equal(calls, 0);
  } finally {
    global.fetch = saved;
  }
});
