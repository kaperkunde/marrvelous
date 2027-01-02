import { filenameParse } from "@ctrl/video-filename-parser";

/** What a file's name and folders say it is. Paths are relative to the mount. */
export type Name = {
  title: string;
  year: string;
  season: number | null;
  episode: number | null;
  /** One file holding several episodes. */
  several: boolean;
  /** A trailer, sample or other extra: never matched without a person. */
  extra: boolean;
  /** In a TRaSH-style library folder, so it can stay where it is. */
  structured: boolean;
  id?: { source: "tmdb" | "tvdb" | "imdb"; value: string };
};
export const folderTypes = {
  tv: /^(tv|tv[ _-]?shows|shows|series)$/i,
  movie: /^(movies|films)$/i,
};
/**
 * Already inside a Movies or TV folder. Importing never moves or renames such a
 * file, however it is named.
 */
export const shelved = (path: string) =>
  path
    .split("/")
    .slice(0, -1)
    .some((f) => folderTypes.tv.test(f) || folderTypes.movie.test(f));
/** The number of a "Season 01" or "Specials" folder. */
export function seasonFolder(name: string) {
  const m = /^(?:season[ ._-]?(\d{1,3})|s(\d{1,2})|specials)$/i.exec(name);
  return m ? Number(m[1] || m[2] || 0) : null;
}
/** Titles that only differ in case, accents, punctuation or "&" are equal. */
export function normalize(title: string) {
  return title
    .normalize("NFKD")
    .replace(/\p{M}|['\u2019]/gu, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}
const ids = /[[{](tmdb|tvdb|imdb)(?:id)?[-= ](tt\d+|\d+)[\]}]/gi;
const generic = /^(movie|video|film|main|feature|title|disc ?\d*|vts.*|\d)$/i;
/** A Blu-ray stream, like 00002.m2ts. Only a library folder is taken as a disc. */
export const discFile = (path: string) =>
  shelved(path) && /(^|\/)\d{5}\.[^./]+$/.test(path);
const marker =
  /(?<![a-z0-9])(?:s(\d{1,2})[ ._-]?e(\d{1,3})|(\d{1,2})x(\d{2,3})(?!\d))/i;
// "E01E02", "E01-E02", "E01-02", "E01 to E03", "1x02-03".
const several =
  /(?:s\d+[ ._-]?e\d+|(?<![a-z0-9])\d{1,2}x\d{2,3})(?:[ ._+&-]{0,3}(?:s\d+[ ._-]?)?e\d+|[ ._+&-]{0,3}\d{1,2}x\d{2,3}|-\d{1,3}(?![\dp])|[ ._-]{0,3}(?:to|thru|through|and)[ ._-]{1,3}(?:s\d+[ ._-]?)?(?:e\d+|\d{1,3}(?![\dp])))/i;
// The suffixes and folder names that Plex and TRaSH libraries use for extras.
const extraFile =
  /(?:-(?:trailer|sample|scene|clip|interview|behindthescenes|deleted|deletedscene|featurette|short|other)|(?:^|[ ._])(?:trailer|sample))$|^sample[-._ ]/i;
const extraFolder =
  /^(?:behind the scenes|deleted scenes|featurettes|interviews|scenes|shorts|trailers|other|extras|samples?)$/i;
/** The title and year of one name, without ids and release tags. */
function titled(name: string) {
  const text = name.replace(ids, " ").trim();
  const parsed = text ? filenameParse(text) : undefined;
  const title = (parsed?.title || "").replace(/[\s([-]+$/, ""),
    year = parsed?.year || "";
  // A year that has not come yet belongs to the title: Blade Runner 2049.
  return Number(year) > new Date().getFullYear() + 2
    ? { title: title + " " + year, year: "" }
    : { title, year };
}
// A path always reads the same, and one show's episodes are compared often.
const read = new Map<string, Name>();
export function parsePath(path: string): Name {
  let name = read.get(path);
  if (!name) {
    if (read.size > 50000) read.clear();
    read.set(path, (name = parse(path)));
  }
  return { ...name };
}
function parse(path: string): Name {
  const folders = path.split("/");
  const stem = folders.pop()!.replace(/\.[^.]+$/, "");
  const type = folders.findLastIndex(
    (f) => folderTypes.tv.test(f) || folderTypes.movie.test(f),
  );
  const tv = type >= 0 && folderTypes.tv.test(folders[type]);
  const inside = type >= 0 ? folders.slice(type + 1) : [];
  const found = marker.exec(stem);
  const season = found ? Number(found[1] ?? found[3]) : null;
  const episode = found ? Number(found[2] ?? found[4]) : null;
  const id = (...names: (string | undefined)[]) => {
    for (const name of names) {
      const m = name && [...name.matchAll(ids)][0];
      if (m)
        return {
          source: m[1].toLowerCase() as "tmdb" | "tvdb" | "imdb",
          value: m[2],
        };
    }
  };
  // The folder right after "TV" or "Movies" is a title, whatever it is called.
  const extra =
    extraFile.test(stem) ||
    folders.some(
      (f, i) => (type < 0 || i !== type + 1) && extraFolder.test(f),
    ) ||
    // A TV folder holds episodes. Anything else in it is an extra.
    (tv && !found);
  const base = { season, episode, several: several.test(stem), extra };
  const plain =
    generic.test(stem) || (type >= 0 && !tv && /^\d{5}$/.test(stem));

  if (found) {
    const own = titled(stem.slice(0, found.index));
    // TV/Show (Year)/Season 01/episode
    if (tv && inside.length === 2 && seasonFolder(inside[1]) === season) {
      const show = titled(inside[0]),
        known = id(inside[0], stem);
      if (show.title) return { ...base, ...show, id: known, structured: true };
    }
    // In a TV folder the show's own folder says more than anything below it.
    if (
      tv &&
      inside.length >= 2 &&
      seasonFolder(inside[0]) === null &&
      !marker.test(inside[0])
    ) {
      const show = titled(inside[0]);
      if (show.title)
        return {
          ...base,
          ...show,
          id: id(inside[0], stem),
          structured: false,
        };
    }
    const above = folders.findLast(
      (f) => seasonFolder(f) === null && !folderTypes.tv.test(f),
    );
    const show = titled(above || "");
    const named = !own.title
      ? show
      : !own.year && normalize(own.title) === normalize(show.title)
        ? show
        : own;
    return { ...base, ...named, id: id(above, stem), structured: false };
  }

  const parent = folders.at(-1);
  const own = titled(stem);
  const folder =
    parent && !folderTypes.tv.test(parent) && !folderTypes.movie.test(parent)
      ? titled(parent)
      : undefined;
  const words = new Set(normalize(folder?.title || "").split(" "));
  const related =
    own.title.length <= 4 ||
    normalize(own.title)
      .split(" ")
      .some((w) => words.has(w));
  // A library folder "Title (Year)" also covers a shorter file name in it.
  const shorter =
    type >= 0 &&
    !tv &&
    !!folder?.year &&
    (!own.year || own.year === folder.year) &&
    normalize(own.title)
      .split(" ")
      .every((w) => words.has(w));
  const named =
    folder?.title && (plain || shorter || (folder.year && !own.year && related))
      ? folder
      : own;
  // A folder's id is for the film in it, not for whatever else lies there.
  const main = plain || normalize(own.title) === normalize(folder?.title || "");
  const known = extra ? undefined : id(stem, main ? parent : undefined);
  // Movies/Title (Year)/file, leaving out samples, trailers and other extras.
  const structured =
    type >= 0 &&
    !tv &&
    inside.length === 1 &&
    !!folder?.title &&
    !!(folder.year || known) &&
    !extra &&
    main;
  return {
    ...base,
    ...(structured ? folder! : named),
    id: known,
    structured,
  };
}

/** One show's episodes: by folder in a library, otherwise by title and year. */
export function showKey(path: string, name = parsePath(path)) {
  const folder = name.structured
    ? path.split("/").slice(0, -2).join("/")
    : name.year;
  return folder + "|" + normalize(name.title);
}
const bare = (title: string) => normalize(title).replace(/^(the|an?) /, "");
// The words that tell one part of a series from another.
const counts = (title: string) =>
  (
    title.match(
      /\b(\d+(st|nd|rd|th)?|[ivx]+|one|two|three|four|five|six|seven|eight|nine|ten|first|second|third|fourth|fifth)\b/g,
    ) || []
  ).join();
function distance(a: string, b: string) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++)
      next[j] = Math.min(
        next[j - 1] + 1,
        row[j] + 1,
        row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    row = next;
  }
  return row[b.length];
}
/**
 * The same title, give or take an article or a letter. Part of a title is not
 * close, and neither is another number in a series.
 */
export function closeTitle(a: string, b: string) {
  const x = bare(a),
    y = bare(b);
  if (x === y) return true;
  return (
    x.length >= 10 &&
    counts(x) === counts(y) &&
    distance(x, y) <= Math.floor(x.length * 0.08)
  );
}
