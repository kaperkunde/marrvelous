import test from "node:test";
import assert from "node:assert/strict";
import { install, owner, token } from "./http";

const site = "http://192.168.1.10:3000";
const app = await install(site);

test("plain HTTP on a local network: setup, sign-in and origin checks", async () => {
  const wrong = await app.action("status", {}, "", "http://192.168.1.99:3000");
  assert.equal(wrong.status, 400);
  assert.match((await wrong.json()).error, /SITE_URL/);
  const status = await app.action("status");
  assert.equal(status.status, 200);
  assert.deepEqual(await status.json(), {
    first: true,
    session: null,
    profiles: [],
  });
  // Nobody to act as before setup, so the token opens nothing yet.
  assert.equal((await app.mcp("tools/list", {}, token)).status, 401);

  assert.equal((await app.action("setup", owner)).status, 200);
  assert.equal((await app.signIn(owner.email, "wrong-password")).status, 401);
  assert.equal(
    (await app.action("library")).status,
    400,
    "no session, no library",
  );
  const signedIn = await app.signIn(owner.email, owner.password);
  assert.equal(signedIn.status, 200);
  const set = signedIn.headers.get("set-cookie")!;
  assert.doesNotMatch(set, /;\s*Secure/i);
  assert.match(set, /HttpOnly/i);
  const cookie = set.split(";")[0];
  const session = await app.auth.GET(
    new Request(site + "/api/auth/get-session", { headers: { cookie } }),
  );
  assert.equal((await session.json()).user.email, owner.email);
  // Segments need a session and a viewer, like the files themselves.
  assert.equal((await app.stream("1", "main.m3u8")).status, 401);
  assert.equal((await app.stream("1", "main.m3u8", cookie)).status, 401);
  const pending = await (await app.action("status", {}, cookie)).json();
  assert.ok(pending.session);
  assert.equal(pending.keyStep, true);
  // Skipping ends the step, also when sent twice.
  assert.equal((await app.action("setup_key", {}, cookie)).status, 200);
  assert.equal((await app.action("setup_key", {}, cookie)).status, 200);
  const done = await (await app.action("status", {}, cookie)).json();
  assert.equal(done.keyStep, undefined);
});
test("plain HTTP on a local network: MCP takes only the token", async () => {
  for (const bearer of [undefined, "wrong", token + "x", "a.b.c"]) {
    const refused = await app.mcp("tools/list", {}, bearer);
    assert.equal(refused.status, 401);
    assert.equal(refused.headers.get("www-authenticate"), "Bearer");
  }
  const list = await app.mcp("tools/list", {}, token);
  assert.equal(list.status, 200);
  assert.ok((await list.json()).result.tools.length);
  const call = await app.mcp(
    "tools/call",
    { name: "add_profile", arguments: { username: "Viewer" } },
    token,
  );
  assert.ok(!(await call.json()).result.isError);
  assert.equal(app.resource.GET().status, 404);
});
