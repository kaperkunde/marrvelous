import { Readable } from "node:stream";
import { context } from "../../../../../lib/auth";
import { Problem } from "../../../../../lib/core/db";
import { serve } from "../../../../../lib/core/stream";
type Params = { params: Promise<{ id: string; file: string }> };
export async function GET(req: Request, { params }: Params) {
  const c = await context(req.headers);
  if (!c?.profile) return new Response(null, { status: 401 });
  const { id, file } = await params;
  const headers = new Headers({
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  });
  try {
    const found = /^\d{1,15}$/.test(id)
      ? await serve(
          Number(id),
          file,
          new URL(req.url).searchParams.get("audio"),
          c.key,
          req.signal,
        )
      : undefined;
    if (!found) return new Response(null, { status: 404, headers });
    const { type, body } = found;
    headers.set("Content-Type", type);
    if (typeof body === "string" || Buffer.isBuffer(body)) {
      headers.set("Content-Length", String(Buffer.byteLength(body)));
      return new Response(req.method === "HEAD" ? null : (body as BodyInit), {
        headers,
      });
    }
    headers.set("Content-Length", String(body.size));
    if (req.method === "HEAD") {
      await body.file.close();
      return new Response(null, { headers });
    }
    const stream = body.file.createReadStream();
    stream.unshift(body.head);
    return new Response(Readable.toWeb(stream) as ReadableStream, { headers });
  } catch (e) {
    return new Response(e instanceof Problem ? e.message : null, {
      status: 503,
      headers,
    });
  }
}
