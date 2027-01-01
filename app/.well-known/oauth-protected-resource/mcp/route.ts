import { oauth, urls } from "../../../../lib/auth";
export const dynamic = "force-dynamic";
export function GET() {
  if (!oauth) return new Response(null, { status: 404 });
  return Response.json(
    {
      resource: urls.resource,
      authorization_servers: [urls.issuer],
      scopes_supported: ["library"],
      bearer_methods_supported: ["header"],
    },
    { headers: { "Access-Control-Allow-Origin": "*" } },
  );
}
