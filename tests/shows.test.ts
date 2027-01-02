import test from "node:test";
import assert from "node:assert/strict";
import { install, owner, token } from "./http";

const site = "http://192.168.1.10:3000";
const app = await install(site);
const { run, one } = await import("../lib/core/db");
const { library } = await import("../lib/actions");
const { home, shows, movies, find, nextEpisode, initial, showId } =
  await import("../lib/core/shows");
const { parse, href } = await import("../app/navigation");

// Any provider request in this file is a failure.
let calls = 0;
global.fetch = async () => {
  calls++;
  throw Error("No requests from a view.");
};
const facts = JSON.stringify({ duration: 1500, height: 1080, tracks: [] });
run("INSERT INTO assets VALUES('hash',?)", facts);
let made = 0;
function add(m: object, edits = {}, file = true) {
  const id = Number(
    run(
      "INSERT INTO titles(identity,metadata,edits) VALUES(?,?,?)",
      "fixture " + ++made,
      JSON.stringify(m),
      JSON.stringify(edits),
    ).lastInsertRowid,
  );
  if (file)
    run(
      "INSERT INTO locations(path,hash,title) VALUES(?,'hash',?)",
      id + ".mp4",
      id,
    );
  return id;
}
const episode = (
  remote: number | undefined,
  title: string,
  season: number,
  number: number,
  subtitle = "Part " + number,
) => ({ kind: "tv", remote, title, season, episode: number, subtitle });
const ids: Record<string, number> = {};
for (const [s, e] of [
  [2, 1],
  [1, 2],
  [0, 1],
  [1, 10],
  [1, 1],
])
  ids[`s${s}e${e}`] = add(
    episode(
      7,
      "The Lantern Coast",
      s,
      e,
      e === 10 ? "Quarry Night" : undefined,
    ),
  );
const quarry = add({ kind: "movie", remote: 7, title: "Quarry", year: "2001" });
const custom = [1, 2].map((e) => add(episode(undefined, "Garden Diary", 1, e)));
const gone = add(episode(7, "The Lantern Coast", 1, 3), {}, false);
let clock = 1000;
const watch = (title: number, seconds: number, profile = 1) =>
  run(
    "INSERT OR REPLACE INTO progress VALUES(?,?,?,1500,?)",
    profile,
    title,
    seconds,
    ++clock,
  );
const show = (profile = 1) =>
  shows(library(profile)).find((s) => s.show === "tmdb-7")!;

test("episodes become one show, films stay films", () => {
  const items = library(1);
  assert.deepEqual(
    shows(items).map((s) => [s.show, s.title]),
    [
      ["own-garden-diary", "Garden Diary"],
      ["tmdb-7", "The Lantern Coast"],
    ],
  );
  assert.deepEqual(
    movies(items).map((t) => t.id),
    [quarry],
  );
  // In order, specials last, and without the episode whose file is gone.
  assert.deepEqual(
    show().seasons.map((s) => [s.season, s.episodes.map((e) => e.episode)]),
    [
      [1, [1, 2, 10]],
      [2, [1]],
      [0, [1]],
    ],
  );
  assert.ok(!show().seasons[0].episodes.some((e) => e.id === gone));
  assert.equal(initial("The Lantern Coast"), "L");
  assert.equal(initial("2 Boats"), "#");
  assert.notEqual(
    showId(episode(undefined, "1", 1, 1)),
    showId(episode(1, "1", 1, 1)),
  );
});
test("editing one episode does not rename its show", () => {
  run("UPDATE titles SET edits=? WHERE id=?", '{"title":"Odd"}', ids.s1e1);
  assert.equal(show().title, "The Lantern Coast");
  assert.equal(shows(library(1)).length, 2);
  run("UPDATE titles SET edits='{}' WHERE id=?", ids.s1e1);
});
test("Play takes the one in progress, the next unwatched, then the first", () => {
  assert.equal(show().play.id, ids.s1e1);
  assert.equal(show().going, false);
  watch(ids.s1e1, 0);
  assert.equal(show().play.id, ids.s1e2);
  watch(ids.s1e2, 600);
  watch(ids.s1e10, 0);
  assert.equal(show().play.id, ids.s1e2, "in progress comes first");
  watch(ids.s1e2, 1480);
  watch(ids.s1e10, 1500);
  assert.equal(show().seasons[0].episodes[1].watched, true, "credits");
  assert.equal(show().play.id, ids.s2e1, "over to the next season");
  assert.equal(show().seasons[1].play.id, ids.s2e1);
  assert.equal(show().seasons[0].play.id, ids.s1e1);
  assert.equal(show().going, true);
  watch(ids.s2e1, 0);
  assert.equal(show().play.id, ids.s1e1, "all watched");
  assert.equal(show().going, false);
  assert.equal(show(2).play.id, ids.s1e1, "each profile has its own");
  assert.equal(show(2).updated, 0);
});
test("the next episode crosses seasons and stops at the end", () => {
  const items = library(1);
  const after = (id: number) =>
    nextEpisode(
      items,
      items.find((t) => t.id === id)!,
    )?.id;
  assert.equal(after(ids.s1e2), ids.s1e10);
  assert.equal(after(ids.s1e10), ids.s2e1);
  assert.equal(after(ids.s2e1), undefined);
  assert.equal(after(quarry), undefined);
});
test("home: one card per show, no repeated or empty rows", () => {
  run("DELETE FROM progress");
  const fresh = home(library(1));
  assert.deepEqual(
    fresh.rows.map((r) => r.label),
    ["TV shows", "Movies", "Recently added"],
  );
  assert.equal(fresh.featured?.show, "own-garden-diary", "the newest show");
  for (const { cards } of fresh.rows)
    assert.equal(
      new Set(cards.map((c) => c.show ?? (c as { id: number }).id)).size,
      cards.length,
    );
  watch(quarry, 300);
  const one = home(library(1));
  assert.equal(
    one.featured,
    one.rows.find((r) => r.kind === "movie")?.cards[0],
  );
  assert.ok(!one.rows.some((r) => r.label === "Continue watching"));
  watch(ids.s1e1, 300);
  watch(ids.s1e2, 300);
  const two = home(library(1));
  assert.equal(two.featured?.show, "tmdb-7");
  assert.equal(two.rows[0].label, "Continue watching");
  assert.equal(two.rows[0].cards.length, 2);
  const films = home(library(1).filter((t) => t.id === quarry));
  assert.deepEqual(
    films.rows.map((r) => r.label),
    ["Movies"],
  );
  assert.deepEqual(home([]), { featured: undefined, rows: [] });
});
test("search: the show once, films, then episodes by their own title", () => {
  const found = find(library(1), "lantern");
  assert.deepEqual(
    [found.shows.length, found.movies.length, found.episodes.length],
    [1, 0, 0],
  );
  const both = find(library(1), "QUARRY");
  assert.deepEqual(
    both.movies.map((t) => t.id),
    [quarry],
  );
  assert.deepEqual(
    both.episodes.map((t) => t.id),
    [ids.s1e10],
  );
  assert.equal(find(library(1), "  ").movies.length, 0);
});
test("every view has an address", () => {
  for (const route of [
    { page: "library" },
    { page: "title", title: 4 },
    { page: "show", show: "own-it's-50%-&-more" },
    { page: "show", show: "tmdb-7", season: 0 },
    { page: "browse", kind: "tv" as const },
    { page: "search", query: "a & b" },
    { page: "import" },
  ])
    assert.deepEqual(parse("/", href(route).slice(1)), route);
  assert.deepEqual(parse("/consent", "?show=x"), { page: "library" });
  assert.deepEqual(parse("/", "?title=x&browse=y"), { page: "library" });
});
test("viewers and assistants get the same answers, and nothing asks a provider", async () => {
  await app.action("setup", owner);
  const signedIn = await app.signIn(owner.email, owner.password);
  const cookie = signedIn.headers.get("set-cookie")!.split(";")[0];
  await app.action("setup_key", {}, cookie);
  run("INSERT INTO profiles(id,name) VALUES(2,'Viewer')");
  await app.action("select", { id: 2 }, cookie);
  for (const [name, args] of [
    ["home", {}],
    ["browse", { kind: "tv" }],
    ["browse", { kind: "movie" }],
    ["show", { show: "tmdb-7" }],
    ["show", { show: "tmdb-7", season: 2 }],
    ["search", { query: "part" }],
  ] as const) {
    const viewer = await app.action(name, args, cookie);
    assert.equal(viewer.status, 200, name);
    const other = await app.action(name, { ...args, profile: 1 }, cookie);
    assert.equal(other.status, 400, "another profile needs an administrator");
    const call = await app.mcp(
      "tools/call",
      { name, arguments: { ...args, profile: 2 } },
      token,
    );
    const { result } = await call.json();
    assert.ok(!result.isError, result.content[0].text);
    assert.deepEqual(JSON.parse(result.content[0].text), await viewer.json());
  }
  const missing = await app.action("show", { show: "tmdb-8" }, cookie);
  assert.match((await missing.json()).error, /Unknown show/);
  // Closing a player that never began is not watching it.
  const progress = (seconds: number) =>
    app.action("progress", { title: custom[0], seconds, total: 1500 }, cookie);
  const saved = () =>
    one("SELECT seconds FROM progress WHERE profile=2 AND title=?", custom[0]);
  await progress(0);
  assert.equal(saved(), undefined);
  await progress(20);
  await progress(0);
  assert.equal(saved()?.seconds, 0);
  assert.equal(calls, 0);
});
