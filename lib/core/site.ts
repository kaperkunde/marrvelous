import { isPublicAddress } from "@kaperkunde/security/net";
import { matchesSecret, secretProblem } from "@kaperkunde/security";

function parse(site: string) {
  const url = URL.canParse(site) ? new URL(site) : undefined;
  return url && /^https?:$/.test(url.protocol) ? url : undefined;
}
/**
 * Whether this address can carry MCP OAuth. The OAuth plugin refuses plain
 * HTTP anywhere but on loopback, so a local network address signs browsers in
 * without it.
 */
export function supportsOAuth(site: string) {
  const url = parse(site);
  return (
    url?.protocol === "https:" ||
    (!!url &&
      /^(localhost|.+\.localhost|127(\.\d+){3}|\[::1\])$/.test(url.hostname))
  );
}
/** What is wrong with SITE_URL, in words for whoever set up the server. */
export function siteProblem(site: string) {
  const url = parse(site);
  if (!url)
    return "Set SITE_URL to a full address, like http://192.168.1.10:3000, and restart Marrvelous.";
  if (url.protocol === "http:" && isPublicAddress(url.hostname))
    return "SITE_URL is a public address. Use HTTPS, or an address on your local network.";
}
/** As siteProblem, and whether the browser is at that address. */
export function originProblem(site: string, origin: string | null) {
  const problem = siteProblem(site);
  if (problem) return problem;
  const expected = new URL(site).origin;
  if (origin === expected) return;
  return (
    `Open Marrvelous at ${expected}` +
    (origin && parse(origin)
      ? `, or set SITE_URL to ${origin} and restart it.`
      : ".")
  );
}
/** Whether a bearer token is the one set in MCP_TOKEN. Unset or weak: never. */
export function isMcpToken(given: string, expected = process.env.MCP_TOKEN) {
  return (
    !!expected &&
    !secretProblem("MCP_TOKEN", expected, { minLength: 32 }) &&
    matchesSecret(given, expected)
  );
}
