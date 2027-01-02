"use client";
import {
  useDeferredValue,
  useMemo,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import {
  find,
  home,
  initial,
  isShow,
  movies,
  seasonName,
  shows,
  type Card,
  type Item,
  type Season,
  type Show,
} from "../lib/core/shows";
import { href, open, type, type Route } from "./navigation";
import "./browse.css";

type Start = (t: Item) => void;
const art = (id: string) => "/api/file?art=" + id;

export function Link({
  to,
  children,
  ...rest
}: {
  to: Route;
  children: ReactNode;
  className?: string;
  "aria-label"?: string;
}) {
  return (
    <a
      {...rest}
      href={href(to)}
      onClick={(e: MouseEvent) => {
        // New tabs and windows are the browser's.
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        open(to);
      }}
    >
      {children}
    </a>
  );
}
const toTitle = (t: Item): Route => ({ page: "title", title: t.id });
const toShow = (show: string, season?: number): Route => ({
  page: "show",
  show,
  season,
});
const toCard = (c: Card) => (isShow(c) ? toShow(c.show) : toTitle(c));
const count = (n: number, what: string) =>
  n + " " + what + (n === 1 ? "" : "s");
const episodeName = (t: Item) => t.subtitle || "Episode " + t.episode;

/** The way up from an episode: show › season. */
export function Path({ item, title }: { item: Item; title?: string }) {
  return (
    <nav className="path" aria-label="Show">
      <Link to={toShow(item.show)}>{title || item.title}</Link>
      <span aria-hidden="true">›</span>
      <Link to={toShow(item.show, item.season)}>{seasonName(item.season)}</Link>
    </nav>
  );
}
/** The name and facts above the buttons of a title page. */
export function TitleHeading({ item, items }: { item: Item; items: Item[] }) {
  if (!item.show)
    return (
      <>
        <small>{item.year}</small>
        <h1>{item.title}</h1>
      </>
    );
  const show = shows(items).find((s) => s.show === item.show);
  return (
    <>
      <Path item={item} title={show?.title} />
      <h1>{episodeName(item)}</h1>
      <small>
        {"Episode " + item.episode + (item.watched ? " · Watched" : "")}
      </small>
    </>
  );
}

function Poster({ card, children }: { card: Card; children?: ReactNode }) {
  const [broken, setBroken] = useState("");
  const picture = card.poster && card.poster !== broken;
  return (
    <span className="poster">
      {picture ? (
        <img
          src={art(card.poster)}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setBroken(card.poster)}
        />
      ) : (
        <b aria-hidden="true">{card.title}</b>
      )}
      {children}
    </span>
  );
}
function Progress({ item }: { item: Item }) {
  return item.seconds > 0 ? (
    <progress
      value={item.seconds}
      max={item.total}
      aria-label={Math.round((100 * item.seconds) / item.total) + "% watched"}
    />
  ) : null;
}
function Tile({ card, start }: { card: Card; start?: Start }) {
  const now = isShow(card) ? card.play : card;
  return (
    <li>
      <Link to={toCard(card)}>
        <Poster card={card}>{start && <Progress item={now} />}</Poster>
        {card.title}
      </Link>
      {start && (
        <button
          className="resume"
          aria-label={(now.seconds ? "Resume " : "Play ") + card.title}
          onClick={() => start(now)}
        >
          <span aria-hidden="true">▶</span>
        </button>
      )}
      {start && isShow(card) ? (
        <small>
          <Link to={toTitle(now)}>
            S{now.season} · E{now.episode}
          </Link>
        </small>
      ) : (
        card.year && <small>{card.year}</small>
      )}
    </li>
  );
}
function Hero({
  card,
  low,
  children,
}: {
  card: Card;
  low?: boolean;
  children: ReactNode;
}) {
  const picture = card.backdrop || card.poster;
  return (
    <div
      className={low ? "hero low" : "hero"}
      style={{
        backgroundImage:
          "linear-gradient(0deg,#0b1b45,transparent 58%),linear-gradient(90deg,rgba(5,15,45,.95),transparent)" +
          (picture ? ",url(" + art(picture) + ")" : ""),
      }}
    >
      <div>{children}</div>
    </div>
  );
}
function Play({
  item,
  name = "",
  start,
}: {
  item: Item;
  name?: string;
  start: Start;
}) {
  return (
    <button className="primary" onClick={() => start(item)}>
      <span aria-hidden="true">▶　</span>
      {item.seconds ? "Resume" : "Play"}
      {name && " " + name}
    </button>
  );
}

export function Home({
  items,
  start,
  empty,
}: {
  items: Item[];
  start: Start;
  empty: ReactNode;
}) {
  const { featured, rows } = useMemo(() => home(items), [items]);
  if (!featured) return empty;
  const now = isShow(featured) ? featured.play : featured;
  return (
    <main className="browse">
      <Hero card={featured}>
        {isShow(featured) && featured.going ? (
          <nav className="path" aria-label="Episode">
            <Link to={toShow(featured.show, now.season)}>
              {seasonName(now.season)}
            </Link>
            <span aria-hidden="true">›</span>
            <Link to={toTitle(now)}>
              {now.episode + (now.subtitle ? ". " + now.subtitle : "")}
            </Link>
          </nav>
        ) : (
          <small>{featured.year}</small>
        )}
        <h1>
          <Link to={toCard(featured)}>{featured.title}</Link>
        </h1>
        <div className="row">
          <Play item={now} start={start} />
          <Link className="button" to={toCard(featured)}>
            {isShow(featured) ? "Episodes" : "Details"}
          </Link>
        </div>
      </Hero>
      {rows.map(({ label, kind, cards }) => (
        <section key={label} aria-label={label}>
          <div className="heading">
            <h2>{label}</h2>
            {kind && (
              <Link
                to={{ page: "browse", kind }}
                aria-label={"See all " + label}
              >
                See all
              </Link>
            )}
          </div>
          <ul className="posters">
            {cards.map((c) => (
              <Tile
                key={isShow(c) ? c.show : c.id}
                card={c}
                start={label === "Continue watching" ? start : undefined}
              />
            ))}
          </ul>
        </section>
      ))}
    </main>
  );
}

// Fewer titles than this are quick to scroll through.
const MANY = 60;
export function Grid({ items, kind }: { items: Item[]; kind: "tv" | "movie" }) {
  const cards: Card[] = useMemo(
    () => (kind === "tv" ? shows(items) : movies(items)),
    [items, kind],
  );
  const letters = useMemo(
    () => [...Map.groupBy(cards, (c) => initial(c.title))],
    [cards],
  );
  return (
    <main className="wide">
      <h1>{kind === "tv" ? "TV shows" : "Movies"}</h1>
      {!cards.length && <p>Nothing here yet</p>}
      {cards.length > MANY && (
        <nav className="letters" aria-label="Jump to letter">
          {letters.map(([letter]) => (
            <button
              key={letter}
              onClick={() => {
                const first = document.getElementById("letter-" + letter);
                first?.scrollIntoView();
                first?.querySelector("a")?.focus({ preventScroll: true });
              }}
            >
              {letter}
            </button>
          ))}
        </nav>
      )}
      {letters.map(([letter, group]) => (
        <ul
          key={letter}
          id={"letter-" + letter}
          className={cards.length > MANY ? "grid" : "grid joined"}
        >
          {group.map((c) => (
            <Tile key={isShow(c) ? c.show : c.id} card={c} />
          ))}
        </ul>
      ))}
    </main>
  );
}

function left(t: Item) {
  const total = t.total || t.versions[0].duration;
  const minutes = (s: number) => Math.max(1, Math.round(s / 60)) + " min";
  if (t.seconds) return minutes(t.total - t.seconds) + " left";
  return t.watched ? "" : minutes(total);
}
function Episodes({ season, show }: { season: Season; show: Show }) {
  return (
    <ol className="list">
      {season.episodes.map((t) => (
        <li key={t.id}>
          <Link to={toTitle(t)}>
            <span className="number">{t.episode}</span>
            {/* The show's own poster on every line says nothing. */}
            {t.poster && t.poster !== show.poster && (
              <img
                className="thumb"
                src={art(t.poster)}
                alt=""
                loading="lazy"
              />
            )}
            <span className="what">
              {episodeName(t)}
              <Progress item={t} />
            </span>
            <small>
              {left(t)}
              {t.watched && (
                <span role="img" aria-label="Watched">
                  ✓
                </span>
              )}
            </small>
          </Link>
        </li>
      ))}
    </ol>
  );
}
const seen = (s: Season) => {
  const watched = s.episodes.filter((e) => e.watched).length;
  return (
    count(s.episodes.length, "episode") +
    (watched === s.episodes.length
      ? " · Watched"
      : watched
        ? " · " + watched + " watched"
        : "")
  );
};
export function ShowPage({
  items,
  id,
  season: number,
  start,
}: {
  items: Item[];
  id: string;
  season?: number;
  start: Start;
}) {
  const show = useMemo(
    () => shows(items).find((s) => s.show === id),
    [items, id],
  );
  const season = show?.seasons.find((s) => s.season === number);
  if (!show || (number !== undefined && !season)) return <Gone />;
  if (season)
    return (
      <main className="browse">
        <Hero card={show} low>
          <nav className="path" aria-label="Show">
            <Link to={toShow(show.show)}>{show.title}</Link>
          </nav>
          <h1>{seasonName(season.season)}</h1>
          <p>{seen(season)}</p>
          <Play
            item={season.play}
            name={"E" + season.play.episode}
            start={start}
          />
        </Hero>
        <section aria-label="Episodes">
          <Episodes season={season} show={show} />
        </section>
      </main>
    );
  const only = show.seasons.length === 1 && show.seasons[0];
  const numbered = show.seasons.filter((s) => s.season).length;
  return (
    <main className="browse">
      <Hero card={show} low>
        <h1>{show.title}</h1>
        <p>
          {[show.year, numbered && count(numbered, "season")]
            .filter(Boolean)
            .join(" · ")}
        </p>
        <Play
          item={show.play}
          name={"S" + show.play.season + " E" + show.play.episode}
          start={start}
        />
      </Hero>
      {only ? (
        <section aria-label={seasonName(only.season)}>
          <h2>
            <Link to={toShow(show.show, only.season)}>
              {seasonName(only.season)}
            </Link>
          </h2>
          <Episodes season={only} show={show} />
        </section>
      ) : (
        <section aria-label="Seasons">
          <ul className="list">
            {show.seasons.map((s) => (
              <li key={s.season}>
                <Link to={toShow(show.show, s.season)}>
                  <span className="what">{seasonName(s.season)}</span>
                  <small>{seen(s)}</small>
                  <span aria-hidden="true">›</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
/** An address whose title, show or season has left the library. */
export function Gone() {
  return (
    <main className="center">
      <h1>Not in your library</h1>
      <Link className="button" to={{ page: "library" }}>
        Library
      </Link>
    </main>
  );
}

export function Search({ items, query }: { items: Item[]; query: string }) {
  const wanted = useDeferredValue(query);
  const found = useMemo(() => find(items, wanted), [items, wanted]);
  const names = useMemo(
    () => new Map(shows(items).map((s) => [s.show, s.title])),
    [items],
  );
  const rows = [
    ["TV shows", found.shows],
    ["Movies", found.movies],
  ] as const;
  const none = !rows.some(([, c]) => c.length) && !found.episodes.length;
  return (
    <main className="wide">
      <h1 className="unseen">Search</h1>
      <input
        autoFocus
        type="search"
        aria-label="Search your library"
        value={query}
        onChange={(e) => type(e.target.value)}
        placeholder="Search your library"
      />
      {rows.map(
        ([label, cards]) =>
          cards.length > 0 && (
            <div key={label}>
              <h2>{label}</h2>
              <ul className="grid">
                {cards.map((c) => (
                  <Tile key={isShow(c) ? c.show : c.id} card={c} />
                ))}
              </ul>
            </div>
          ),
      )}
      {found.episodes.length > 0 && (
        <>
          <h2>Episodes</h2>
          <ul className="list results">
            {found.episodes.map((t) => (
              <li key={t.id}>
                <Link to={toTitle(t)}>
                  <span className="what">{t.subtitle}</span>
                  <small>Episode {t.episode}</small>
                </Link>
                <Path item={t} title={names.get(t.show)} />
              </li>
            ))}
          </ul>
        </>
      )}
      <p role="status">{wanted.trim() && none ? "No results" : ""}</p>
    </main>
  );
}
