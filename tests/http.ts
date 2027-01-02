import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";

export const token = "fixture-token-".repeat(3);
/** The routes of a fresh installation at this address. */
export async function install(site: string) {
  const base = mkdtempSync(tmpdir() + "/marr-http-");
  process.env.STATE_DIR = base + "/state";
  process.env.MEDIA_DIR = base;
  process.env.SITE_URL = site;
  process.env.MCP_TOKEN = token;
  const action = await import("../app/api/action/route");
  const auth = await import("../app/api/auth/[...all]/route");
  const mcp = await import("../app/mcp/route");
  const stream = await import("../app/api/stream/[id]/[file]/route");
  const resource =
    await import("../app/.well-known/oauth-protected-resource/mcp/route");
  const json = { "Content-Type": "application/json" };
  const post = (path: string, body: object, headers: object) =>
    new Request(site + path, {
      method: "POST",
      headers: { ...json, ...headers } as Record<string, string>,
      body: JSON.stringify(body),
    });
  return {
    resource,
    auth,
    stream: (id: string, file: string, cookie = "") =>
      stream.GET(
        new Request(`${site}/api/stream/${id}/${file}`, {
          headers: { cookie },
        }),
        { params: Promise.resolve({ id, file }) },
      ),
    action: (name: string, body = {}, cookie = "", origin = site) =>
      action.POST(post("/api/action", { name, ...body }, { origin, cookie })),
    signIn: (email: string, password: string, origin = site) =>
      auth.POST(
        post("/api/auth/sign-in/email", { email, password }, { origin }),
      ),
    mcp: (method: string, params: object, bearer?: string) =>
      mcp.POST(
        post(
          "/mcp",
          { jsonrpc: "2.0", id: 1, method, params },
          {
            Accept: "application/json, text/event-stream",
            ...(bearer ? { Authorization: "Bearer " + bearer } : {}),
          },
        ),
      ),
  };
}
export const owner = {
  username: "Owner",
  email: "owner@example.com",
  password: "fixture-password",
};
