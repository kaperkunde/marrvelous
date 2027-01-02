import { noStore } from "@kaperkunde/mcp/next";
import {
  McpServer,
  WebStandardStreamableHTTPServerTransport,
} from "@modelcontextprotocol/server";
import {
  bearerTokenFrom,
  effectiveScopes,
  isOpaqueToken,
  opaqueTokenClaims,
  hashOpaqueToken,
} from "@kaperkunde/auth";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { action, tools } from "../../lib/actions";
import { auth, oauth, site, urls } from "../../lib/auth";
import { isMcpToken, siteProblem } from "../../lib/core/site";
import { one, Problem } from "../../lib/core/db";
const keys = createRemoteJWKSet(new URL(urls.jwksUrl));
async function identify(req: Request) {
  const token = bearerTokenFrom(req);
  if (!token || siteProblem(site)) return;
  // Set by whoever runs the server, so it acts as the first administrator.
  if (isMcpToken(token))
    return one(
      "SELECT id FROM profiles WHERE userId IS NOT NULL ORDER BY id LIMIT 1",
    )?.id;
  if (!oauth) return;
  await auth();
  let claims;
  if (isOpaqueToken(token)) {
    const r = one(
      "SELECT * FROM oauthAccessToken WHERE token=?",
      hashOpaqueToken(token),
    );
    if (!r) return;
    claims = opaqueTokenClaims(
      { ...r, expiresAt: new Date(r.expiresAt) } as any,
      urls.resource,
    );
  } else
    claims = (
      await jwtVerify(token, keys, {
        issuer: urls.issuer,
        audience: urls.resource,
      })
    ).payload;
  if (!claims) return;
  const client = String(claims.azp || claims.client_id || "");
  const row = one(
    "SELECT p.id,c.scopes FROM profiles p JOIN oauthConsent c ON c.userId=p.userId JOIN oauthClient a ON a.clientId=c.clientId WHERE p.userId=? AND c.clientId=? AND coalesce(a.disabled,0)=0",
    String(claims.sub),
    client,
  );
  if (row && effectiveScopes(claims.scope, row.scopes)?.includes("library"))
    return row.id;
}
const descriptions: Record<string, string> = {
  library: "Search local titles, playback history and versions.",
  streams:
    "Read the video and audio streams of a version as a browser would be asked about them, and whether they can be put in another container for playback. Also tells when its drive is missing.",
  home: "Read the library home: the featured title and its rows. Each show appears once per row. play is the title ID to send to play.",
  browse: "List all TV shows or all movies in alphabetical order.",
  show: "List a show's seasons and episodes with progress and watched state, or one season. Use the show value from library, home, browse or search. play is the episode to continue with, next the episode after one.",
  search:
    "Search the local library: shows and movies by name, episodes by their own title.",
  progress:
    "Save progress in seconds for a title. Within the last 5% it counts as watched.",
  list_profiles:
    "List viewers and administrators with the languages they know. Without any, their browser's languages count.",
  set_languages:
    "Set the languages a viewer knows, best first, as ISO 639-1 codes, and whether films in other languages are better with subtitles (subs) or dubbed (dubs).",
  play: "Send a play or pause request to a signed-in viewer.",
  list_folders:
    "List subfolders relative to the mounted data root. Start with an empty string.",
  scan: "Queue an incremental scan of a relative folder.",
  imports:
    "Read scan progress, files that need a decision or are importing, files waiting to finish, broken and skipped files, library titles a recheck is unsure of, extras and copies that are left alone, their problems, and ignored folders.",
  search_tmdb: "Search TMDB by name. Use tv for series.",
  match:
    "Match a pending file ID, or several episode IDs of one show, to a TMDB ID. This imports at once: files outside a library structure are moved or copied, per settings, with no plan or approval.",
  custom:
    "Name an unmatched file and import it at once, with no plan or approval. Image is optional base64 artwork.",
  edit: "Edit title metadata and optional base64 artwork.",
  refresh: "Refresh a TMDB title while preserving edits.",
  skip: "Leave an unmatched file untouched.",
  keep_match:
    "Confirm the current match of a library title that imports lists as unsure. Use fix_match to change it instead.",
  restore:
    "Bring back a skipped file or an extra, or use a broken file anyway despite its failed check. All are listed by imports. A certain match may then import at once.",
  ignore_folder:
    "Ignore a folder and its subfolders: pending entries leave the list and scans skip it. An empty string is the whole mount. Files stay untouched.",
  unignore_folder:
    "Stop ignoring a folder listed by imports. A later scan finds its files.",
  reorganize:
    "Preview moving and renaming indexed versions under the configured library folder using current metadata. Supply version IDs from library, then approve the plan.",
  approve: "Execute a reviewed reorganize plan by ID.",
  settings:
    "Set the relative library folder, how files are imported (move or copy) and an optional TMDB key.",
  retry:
    "Import a file that has a match: after a problem, or to accept the match it shows. keepBoth keeps a second file of the same name beside the first.",
  fix_match:
    "Change the match of a library title. Renames files that Marrvelous placed, at once. Files adopted in place keep their names.",
  add_profile:
    "Add a viewer or supply an email and password for another administrator.",
  set_pin: "Change your admin PIN. Empty removes it.",
};
export async function POST(req: Request) {
  const owner = await identify(req).catch(() => null);
  if (!owner)
    return new Response(null, {
      status: 401,
      headers: {
        "WWW-Authenticate": oauth
          ? 'Bearer resource_metadata="' + urls.resourceMetadataUrl + '"'
          : "Bearer",
      },
    });
  if (req.method !== "POST") return new Response(null, { status: 405 });
  const server = new McpServer({ name: "marrvelous", version: "1.0.0" });
  for (const [name, inputSchema] of Object.entries(tools)) {
    server.registerTool(
      name,
      {
        description: descriptions[name],
        inputSchema: inputSchema as any,
        annotations: {
          readOnlyHint: [
            "library",
            "streams",
            "home",
            "browse",
            "show",
            "search",
            "list_profiles",
            "imports",
            "list_folders",
            "search_tmdb",
          ].includes(name),
        },
      },
      async (a: any) => {
        try {
          const value = await action(
            { owner, key: "oauth", admin: true, profile: owner, pin: false },
            name,
            a,
          );
          return {
            content: [{ type: "text" as const, text: JSON.stringify(value) }],
          };
        } catch (e) {
          return {
            isError: true,
            content: [
              {
                type: "text" as const,
                text:
                  e instanceof Problem
                    ? e.message
                    : "Could not complete the request.",
              },
            ],
          };
        }
      },
    );
  }
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return noStore(await transport.handleRequest(req));
}
export const GET = POST;
