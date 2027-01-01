import test from "node:test";
import assert from "node:assert/strict";
import {
  isMcpToken,
  originProblem,
  siteProblem,
  supportsOAuth,
} from "../lib/core/site";

test("OAuth is for HTTPS and loopback addresses", () => {
  for (const site of [
    "https://films.example.com",
    "https://192.168.1.10",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://[::1]:3000",
  ])
    assert.equal(supportsOAuth(site), true, site);
  for (const site of [
    "http://192.168.1.10:3000",
    "http://nas:3000",
    "http://localhost.example.com",
    "http://127.0.0.1.example.com",
    "nas:3000",
  ])
    assert.equal(supportsOAuth(site), false, site);
});
test("SITE_URL problems say what to set", () => {
  for (const site of [
    "http://192.168.1.10:3000/",
    "http://nas.local:3000",
    "http://[fd00::1]:3000",
    "https://8.8.8.8",
  ])
    assert.equal(siteProblem(site), undefined, site);
  for (const site of ["", "nas:3000", "192.168.1.10:3000", "ftp://nas"])
    assert.match(siteProblem(site)!, /full address/, site);
  assert.match(siteProblem("http://8.8.8.8:3000")!, /HTTPS/);
  const site = "http://localhost:3000";
  assert.equal(originProblem(site, site), undefined);
  assert.match(
    originProblem(site, "http://192.168.1.10:3000")!,
    /set SITE_URL to http:\/\/192\.168\.1\.10:3000 /,
  );
  assert.ok(originProblem(site, null));
  assert.ok(originProblem(site, "null"));
});
test("the MCP token must be set, long enough and equal", () => {
  const token = "t".repeat(40);
  assert.equal(isMcpToken(token, token), true);
  assert.equal(isMcpToken("x".repeat(40), token), false);
  assert.equal(isMcpToken("short", "short"), false);
  assert.equal(isMcpToken("", ""), false);
  assert.equal(isMcpToken(token, undefined), false);
});
