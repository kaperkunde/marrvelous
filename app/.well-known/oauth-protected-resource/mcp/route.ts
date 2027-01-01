import { urls } from "../../../../lib/auth";
export function GET() {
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
