import { get, box, need, one, run, state, Problem, type Row } from "./db";
import sharp from "sharp";
import { normalize } from "./names";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { AsyncLocalStorage } from "node:async_hooks";

/** Inside this, saved provider data is used however old it is. */
export const savedFirst = new AsyncLocalStorage<boolean>();

export class Unauthorized extends Problem {}
export class Missing extends Problem {}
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
  if (!force && saved && (saved.expires > Date.now() || savedFirst.getStore()))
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
        const refused = "TMDB could not complete this request. Check your key.";
        if (r.status === 401 || r.status === 403)
          throw new Unauthorized(refused);
        if (r.status === 404) throw new Missing("TMDB has no such title.");
        need(r.ok, refused);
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
const words = (title: string) => new Set(normalize(title).split(" "));
/** How much of two titles is shared, from 0 to 1. */
function similarity(a: string, b: string) {
  const x = words(a),
    y = words(b);
  return (2 * [...x].filter((w) => y.has(w)).length) / (x.size + y.size);
}
/**
 * Most likely first: the whole title, then the shared words, then the closest
 * year, then TMDB's order.
 */
export function rank(found: Row[], title: string, year = "") {
  const score = (m: Row) =>
    (normalize(m.title) === normalize(title) ? 100 : 0) +
    similarity(m.title, title) * 10 +
    (year && m.year
      ? Math.max(0, 2 - Math.abs(Number(m.year) - Number(year)))
      : 0);
  return [...found].sort((a, b) => score(b) - score(a));
}
const result = (kind: string, m: Row): Row => ({
  kind,
  remote: m.id,
  title: m.title || m.name,
  year: (m.release_date || m.first_air_date || "").slice(0, 4),
  original: m.original_title || m.original_name,
  popularity: m.popularity || 0,
});
export async function search(q: string, tv: boolean, year = "") {
  const kind = tv ? "tv" : "movie";
  // Folder names write the ":" of a title as " - ".
  const query = q.trim().toLowerCase().replace(/ - /g, " ");
  const find = (text: string) =>
    lookup("/search/" + kind + "?query=" + encodeURIComponent(text));
  let data = await find(query);
  if (!data.results.length && query.includes(" and "))
    data = await find(query.replace(/ and /g, " & "));
  return rank(
    (data.results as Row[]).map((m) => result(kind, m)),
    q,
    year,
  ).slice(0, 8);
}
/** The title behind an id in a file name. */
export async function byId(id: { source: string; value: string }, tv: boolean) {
  const kind = tv ? "tv" : "movie";
  if (id.source === "tmdb")
    return result(kind, await lookup("/" + kind + "/" + id.value));
  const data = await lookup(
    "/find/" + id.value + "?external_source=" + id.source + "_id",
  );
  const found = data[kind + "_results"]?.[0];
  return found && result(kind, found);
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
    runtime: d.runtime,
    originalLanguage: d.original_language,
  };
  if (m.kind === "tv") {
    need(
      Number.isInteger(m.season) && Number.isInteger(m.episode),
      "Choose a season and episode.",
    );
    // One request covers every episode of the season.
    const season = await lookup(path + "/season/" + m.season, force);
    const ep = season.episodes?.find(
      (e: Row) => e.episode_number === m.episode,
    );
    if (!ep) throw new Missing("TMDB has no such episode.");
    Object.assign(result, {
      season: m.season,
      episode: m.episode,
      subtitle: ep.name,
      description: ep.overview,
      runtime: ep.runtime,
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
