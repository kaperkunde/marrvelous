import { normalize } from "./text";

/** A library title: a film, or one episode of a show. */
export type Item = Record<string, any>;
/** `play` is the episode that Play starts. */
export type Season = { season: number; episodes: Item[]; play: Item };
/** Put together from its episodes each time. Nothing about it is stored. */
export type Show = {
  show: string;
  title: string;
  year: string;
  poster?: string;
  backdrop?: string;
  seasons: Season[];
  play: Item;
  /** Something was watched, and there is more to watch. */
  going: boolean;
  /** When it was last watched, or 0. */
  updated: number;
  /** The newest title in it. Titles are numbered as they are added. */
  added: number;
};
export type Card = Item | Show;
export type HomeRow = { label: string; kind?: "tv" | "movie"; cards: Card[] };

const collator = new Intl.Collator("en", { numeric: true });
const sortTitle = (title: string) =>
  normalize(title).replace(/^(the|an?) (?=.)/, "") || title;
const byTitle = (a: Card, b: Card) =>
  collator.compare(sortTitle(a.title), sortTitle(b.title)) ||
  collator.compare(a.year || "", b.year || "");
/** The letter a title is filed under. */
export function initial(title: string) {
  const first = [...sortTitle(title)][0].toUpperCase();
  return /\p{L}/u.test(first) ? first : "#";
}

/** Ended, or stopped in the credits. The player saves 0 at the end. */
export const finished = (p: Item) =>
  !!p.updated && (!p.seconds || p.seconds >= p.total * 0.95);

/** Which show an episode is part of. Undefined for films. */
export function showId(t: Item): string | undefined {
  if (t.season == null || t.episode == null) return;
  if (t.remote) return "tmdb-" + t.remote;
  const name = normalize(t.title).replaceAll(" ", "-") || t.title;
  return ["own", name, t.year].filter(Boolean).join("-");
}
export const isShow = (c: Card): c is Show => "seasons" in c;
export const seasonName = (n: number) => (n ? "Season " + n : "Specials");

// Specials come after the numbered seasons.
const rank = (t: Item) => t.season || Number.MAX_SAFE_INTEGER;
const order = (a: Item, b: Item) => rank(a) - rank(b) || a.episode - b.episode;
/** What most episodes say, so that editing one does not rename the show. */
function usual(episodes: Item[], key: string) {
  const counts = new Map<string, number>();
  for (const e of episodes)
    if (e[key]) counts.set(e[key], (counts.get(e[key]) || 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
}
const latest = (list: Item[]) =>
  list.reduce<Item | undefined>(
    (a, b) => (a && a.updated >= b.updated ? a : b),
    undefined,
  );
/** The one in progress, then the next unwatched, then the first. */
function choose(episodes: Item[]) {
  const numbered = episodes.filter((e) => e.season);
  const main = numbered.length ? numbered : episodes;
  const open = latest(episodes.filter((e) => e.seconds > 0));
  const seen = latest(main.filter((e) => e.watched));
  const next =
    seen && main.slice(main.indexOf(seen) + 1).find((e) => !e.watched);
  return {
    play: open || next || main.find((e) => !e.watched) || main[0],
    going: !!(open || next),
  };
}
function group(show: string, found: Item[]): Show {
  const episodes = [...found].sort(order);
  return {
    show,
    title: usual(episodes, "title") || episodes[0].title,
    year: usual(episodes, "year") || "",
    poster: usual(episodes, "poster"),
    backdrop: usual(episodes, "backdrop"),
    seasons: [...Map.groupBy(episodes, (e) => Number(e.season))].map(
      ([season, episodes]) => ({
        season,
        episodes,
        play: choose(episodes).play,
      }),
    ),
    ...choose(episodes),
    updated: Math.max(...episodes.map((e) => e.updated || 0)),
    added: Math.max(...episodes.map((e) => e.id)),
  };
}
// A title whose files are all gone is not in the library.
const here = (t: Item) => t.versions.length > 0;

/** Every show, in alphabetical order. */
export function shows(items: Item[]): Show[] {
  const groups = Map.groupBy(items.filter(here), showId);
  groups.delete(undefined);
  return [...groups].map(([id, list]) => group(id!, list)).sort(byTitle);
}
/** Every film, in alphabetical order. */
export function movies(items: Item[]): Item[] {
  return items.filter((t) => here(t) && !showId(t)).sort(byTitle);
}
/** The episode after this one, also in the next season. */
export function nextEpisode(items: Item[], t: Item): Item | undefined {
  const id = showId(t);
  if (!id) return;
  return items
    .filter(
      (e) =>
        here(e) &&
        showId(e) === id &&
        !e.season === !t.season &&
        order(e, t) > 0,
    )
    .sort(order)[0];
}

const ROW = 20;
const added = (c: Card) => (isShow(c) ? c.added : c.id);
export function home(items: Item[]): { featured?: Card; rows: HomeRow[] } {
  const films = movies(items),
    series = shows(items);
  const going: Card[] = [
    ...films.filter((t) => t.seconds > 0),
    ...series.filter((s) => s.going),
  ].sort((a, b) => b.updated - a.updated);
  const recent = [...films, ...series]
    .sort((a, b) => added(b) - added(a))
    .slice(0, ROW);
  const rows: HomeRow[] = [
    // The featured title already offers a single one.
    { label: "Continue watching", cards: going.length > 1 ? going : [] },
    { label: "TV shows", kind: "tv", cards: series.slice(0, ROW) },
    { label: "Movies", kind: "movie", cards: films.slice(0, ROW) },
  ];
  if (!rows.some((r) => r.kind && recent.every((c) => r.cards.includes(c))))
    rows.push({ label: "Recently added", cards: recent });
  return {
    featured: going[0] || recent[0],
    rows: rows.filter((r) => r.cards.length),
  };
}

/** Shows and films by name, episodes only by their own title. */
export function find(items: Item[], query: string) {
  const text = (s: string) => normalize(s) || s.trim().toLowerCase();
  const q = text(query);
  const among = <T extends Card>(list: T[], name: (c: T) => string) => {
    if (!q) return [];
    const starts = (c: T) => Number(text(name(c)).startsWith(q));
    return list
      .filter((c) => text(name(c)).includes(q))
      .sort((a, b) => starts(b) - starts(a));
  };
  return {
    shows: among(shows(items), (s) => s.title),
    movies: among(movies(items), (t) => t.title),
    episodes: among(
      items
        .filter((t) => here(t) && showId(t))
        .sort((a, b) => byTitle(a, b) || order(a, b)),
      (t) => t.subtitle || "",
    ),
  };
}

/** What an assistant needs to know about a title or show in a list. */
export function brief(c: Card): Item {
  if (isShow(c))
    return {
      show: c.show,
      title: c.title,
      year: c.year,
      seasons: c.seasons.map((s) => s.season),
      episodes: c.seasons.reduce((n, s) => n + s.episodes.length, 0),
      play: c.play.id,
    };
  const { id, title, year, show, season, episode, subtitle } = c;
  const { seconds, total, watched } = c;
  return {
    ...{ id, title, year, show, season, episode, subtitle },
    ...{ seconds, total, watched, play: id },
  };
}
