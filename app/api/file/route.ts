import { context } from "../../../lib/auth";
import { one, state } from "../../../lib/core/db";
import { safe } from "../../../lib/core/media";
import { watching } from "../../../lib/core/stream";
import { open } from "node:fs/promises";
import { Readable } from "node:stream";
import { extname } from "node:path";
const types: Record<string, string> = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mkv": "video/x-matroska",
  ".vtt": "text/vtt",
  ".webp": "image/webp",
  ".ogv": "video/ogg",
};
export async function GET(req: Request) {
  const c = await context(req.headers);
  if (!c?.profile) return new Response(null, { status: 401 });
  const q = new URL(req.url).searchParams,
    art = q.get("art");
  const row = q.has("caption")
    ? one("SELECT path FROM captions WHERE id=?", Number(q.get("caption")))
    : one("SELECT path FROM locations WHERE rowid=?", Number(q.get("id")));
  if (q.has("id")) watching();
  try {
    const file =
      art && /^[a-f0-9-]{36}\.webp$/.test(art)
        ? state + "/art/" + art
        : safe(row!.path);
    const handle = await open(file, "r");
    const { size } = await handle.stat();
    const range = req.headers.get("range");
    let start = 0,
      end = size - 1;
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (m) {
        start = m[1] ? +m[1] : Math.max(0, size - Number(m[2]));
        if (m[1] && m[2]) end = Math.min(end, +m[2]);
      }
      if (!m || start > end || !Number.isSafeInteger(start)) {
        await handle.close();
        return new Response(null, {
          status: 416,
          headers: { "Content-Range": "bytes */" + size },
        });
      }
    }
    const headers = new Headers({
      "Content-Type":
        types[extname(file).toLowerCase()] || "application/octet-stream",
      "Accept-Ranges": "bytes",
      "Content-Length": String(end - start + 1),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    });
    if (range)
      headers.set("Content-Range", "bytes " + start + "-" + end + "/" + size);
    if (req.method === "HEAD") await handle.close();
    return new Response(
      req.method === "HEAD"
        ? null
        : (Readable.toWeb(
            handle.createReadStream({ start, end }),
          ) as ReadableStream),
      { status: range ? 206 : 200, headers },
    );
  } catch {
    return new Response(null, { status: 404 });
  }
}
