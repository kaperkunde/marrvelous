import test from "node:test";
import assert from "node:assert/strict";
import { install, owner, token } from "./http";

const site = "https://films.example.com";
const app = await install(site);

test("HTTPS keeps OAuth and secure cookies, and takes the token too", async () => {
  assert.equal((await app.action("setup", owner)).status, 200);
  const signedIn = await app.signIn(owner.email, owner.password);
  assert.equal(signedIn.status, 200);
  assert.match(signedIn.headers.get("set-cookie")!, /;\s*Secure/i);

  const refused = await app.mcp("tools/list", {});
  assert.equal(refused.status, 401);
  assert.match(
    refused.headers.get("www-authenticate")!,
    /resource_metadata="https:\/\/films\.example\.com\//,
  );
  assert.equal(
    (await app.resource.GET().json()).resource,
    "https://films.example.com/mcp",
  );
  const registered = await app.auth.POST(
    new Request(site + "/api/auth/oauth2/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Fixture",
        redirect_uris: ["https://client.example.com/callback"],
        token_endpoint_auth_method: "none",
      }),
    }),
  );
  assert.ok(registered.ok, await registered.clone().text());
  assert.ok((await registered.json()).client_id);
  assert.equal((await app.mcp("tools/list", {}, token)).status, 200);
});
