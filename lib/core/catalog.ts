import { get, box, need, one, run, state, Problem, type Row } from "./db";
import sharp from "sharp";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const pending = new Map<string, Promise<any>>();
let queue = Promise.resolve(),
  next = 0;
export async function upload(bytes: Buffer) {
  need(bytes.length <= 5e6, "Choose an image under 5 MB.");
  const name = randomUUID() + ".webp";
  await sharp(bytes, { limitInputPixels: 30000000 })
    .rotate()
    .resize({ width: 1400, withoutEnlargement: true })
    .webp()
    .toFile(state + "/art/" + name);
  return name;
}
export function lookup(path: string, force = false) {
  const saved = one("SELECT * FROM cache WHERE k=?", path);
  if (!force && saved && saved.expires > Date.now())
    return Promise.resolve(JSON.parse(saved.data));
  if (pending.has(path)) return pending.get(path)!;
  const job = queue
    .then(async () => {
      need(get("key"), "Add your TMDB key in Settings.");
      const key = box().open(get("key"));
      const art = path.startsWith("/image/");
      const url = new URL(
        art
          ? "https://image.tmdb.org/t/p/w780/" + path.slice(7)
          : "https://api.themoviedb.org/3" + path,
      );
      const headers: Record<string, string> = {};
      if (!art) {
        if (key.includes(".")) headers.Authorization = "Bearer " + key;
        else url.searchParams.set("api_key", key);
      }
      for (let i = 0; i < 3; i++) {
        if (next - Date.now() > 15000)
          throw new Problem("TMDB is busy. Try again later.");
        await delay(Math.max(0, next - Date.now()));
        next = Date.now() + 300;
        const r = await fetch(url, {
          headers,
          signal: AbortSignal.timeout(10000),
          redirect: "error",
          cache: "no-store",
        });
        if (r.status === 429 || r.status >= 500) {
          const retry = r.headers.get("retry-after");
          next =
            Date.now() +
            Math.max(
              1000 * 2 ** i + Math.random() * 500,
              retry
                ? Number(retry) * 1000 || Date.parse(retry) - Date.now() || 0
                : 0,
            );
          continue;
        }
        need(r.ok, "TMDB could not complete this request. Check your key.");
        let data;
        if (art) {
          need(
            Number(r.headers.get("content-length")) <= 5e6,
            "Artwork too large.",
          );
          data = await upload(Buffer.from(await r.arrayBuffer()));
        } else data = await r.json();
        run(
          "INSERT OR REPLACE INTO cache VALUES(?,?,?)",
          path,
          JSON.stringify(data),
          Date.now() + (data.results?.length === 0 ? 1 : 30) * 86400000,
        );
        return data;
      }
      throw new Problem("TMDB is busy. Try again later.");
    })
    .finally(() => pending.delete(path));
  queue = job.then(
    () => {},
    () => {},
  );
  pending.set(path, job);
  return job;
}
export function parseName(file: string) {
  const name = file
    .split("/")
    .pop()!
    .replace(/\.[^.]+$/, "")
    .replace(/[._]/g, " ");
  const ep = name.match(/\bS(\d{1,2})E(\d{1,3})/i);
  const year = name.match(/\b(19\d\d|20\d\d)\b/);
  const title = name
    .split(/\b(?:S\d+E\d+|19\d\d|20\d\d|\d{3,4}p|WEB-DL|BluRay)\b/i)[0]
    .replace(/[ (\[-]+$/, "")
    .trim();
  return {
    title: title || name,
    year: year?.[0] || "",
    season: ep ? +ep[1] : null,
    episode: ep ? +ep[2] : null,
  };
}
export async function search(q: string, tv: boolean) {
  const kind = tv ? "tv" : "movie";
  const data = await lookup(
    "/search/" + kind + "?query=" + encodeURIComponent(q.trim().toLowerCase()),
  );
  return data.results.slice(0, 8).map((m: Row) => ({
    kind,
    remote: m.id,
    title: m.title || m.name,
    year: (m.release_date || m.first_air_date || "").slice(0, 4),
  }));
}
export async function details(m: Row, force = false) {
  need(
    ["movie", "tv"].includes(m.kind) && Number.isSafeInteger(m.remote),
    "Choose a match.",
  );
  const path = "/" + m.kind + "/" + m.remote;
  const d = await lookup(path, force);
  const result: Row = {
    kind: m.kind,
    remote: d.id,
    title: d.name || d.title,
    year: (d.first_air_date || d.release_date || "").slice(0, 4),
    description: d.overview,
  };
  if (m.kind === "tv") {
    need(
      Number.isInteger(m.season) && Number.isInteger(m.episode),
      "Choose a season and episode.",
    );
    const ep = await lookup(
      path + "/season/" + m.season + "/episode/" + m.episode,
      force,
    );
    Object.assign(result, {
      season: m.season,
      episode: m.episode,
      subtitle: ep.name,
      description: ep.overview,
    });
  }
  for (const [k, url] of [
    ["poster", d.poster_path],
    ["backdrop", d.backdrop_path],
  ])
    if (url && /^\/[\w.-]+$/.test(url))
      result[k] = await lookup("/image" + url, force);
  return result;
}
