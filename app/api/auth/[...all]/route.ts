import { auth, context } from "../../../../lib/auth";
export async function GET(req: Request) {
  const path = new URL(req.url).pathname;
  if (
    !/^\/api\/auth\/(oauth2\/[a-z0-9_./-]+|jwks|sign-in\/email|sign-out|get-session)$/.test(
      path,
    )
  )
    return new Response(null, { status: 404 });
  if (path.endsWith("/oauth2/consent") && !(await context(req.headers))?.admin)
    return Response.json(
      { message: "Unlock administrator access first." },
      { status: 403 },
    );
  return (await auth()).handler(req);
}
export const POST = GET;
