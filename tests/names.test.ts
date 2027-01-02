import test from "node:test";
import assert from "node:assert/strict";
import { parsePath } from "../lib/core/names";
import { rank } from "../lib/core/catalog";

type Row = [
  path: string,
  title: string,
  year: string,
  season?: number,
  episode?: number,
  structured?: boolean,
];
const names: Row[] = [
  ["Chaos.Walking.2021.1080p.BluRay.x264-GRP.mkv", "Chaos Walking", "2021"],
  ["Chaos_Walking_2021_2160p.mkv", "Chaos Walking", "2021"],
  ["Chaos.Walking.1080p.WEBRip.x265-GRP.mkv", "Chaos Walking", ""],
  ["[GRP] Chaos Walking [1080p].mkv", "Chaos Walking", ""],
  ["Chaos Walking (2021)/movie.mkv", "Chaos Walking", "2021"],
  ["Chaos Walking (2021)/cw-1080p-grp.mkv", "Chaos Walking", "2021"],
  ["Downloads/Chaos.Walking.mkv", "Chaos Walking", ""],
  [
    "Dungeons & Dragons: Honor Among Thieves.mkv",
    "Dungeons & Dragons: Honor Among Thieves",
    "",
  ],
  [
    "Dungeons.and.Dragons.Honor.Among.Thieves.2023.REPACK.mkv",
    "Dungeons and Dragons Honor Among Thieves",
    "2023",
  ],
  ["2012.2009.1080p.mkv", "2012", "2009"],
  ["1917.2019.mkv", "1917", "2019"],
  ["Blade.Runner.2049.2017.2160p.mkv", "Blade Runner 2049", "2017"],
  ["Blade Runner 2049.mkv", "Blade Runner 2049", ""],
  ["Show.Name.S01E02.Title.1080p.mkv", "Show Name", "", 1, 2],
  ["Show Name/Season 1/Show Name - 1x02.mkv", "Show Name", "", 1, 2],
  ["Show Name (2019)/Season 2/S02E03.mkv", "Show Name", "2019", 2, 3],
  [
    "Media/TV/Supernatural (2005)/Season 01/Supernatural (2005) - S01E02 - Wendigo [WEBDL-1080p].mkv",
    "Supernatural",
    "2005",
    1,
    2,
    true,
  ],
  [
    "tv shows/Supernatural (2005)/Specials/Supernatural - S00E01.mkv",
    "Supernatural",
    "2005",
    0,
    1,
    true,
  ],
  [
    "Films/Chaos Walking (2021)/Chaos Walking (2021) [Bluray-1080p].mkv",
    "Chaos Walking",
    "2021",
    undefined,
    undefined,
    true,
  ],
  [
    "Movies/Chaos Walking (2021)/Chaos Walking (2021)-trailer.mkv",
    "Chaos Walking",
    "2021",
  ],
];

test("names and folders give the whole title", () => {
  for (const [path, title, year, season, episode, structured] of names) {
    const name = parsePath(path);
    assert.deepEqual(
      [name.title, name.year, name.season, name.episode, name.structured],
      [title, year, season ?? null, episode ?? null, !!structured],
      path,
    );
  }
  for (const name of [
    "Show.S01E01E02.mkv",
    "Show.S01E01-S01E02.mkv",
    "Show 1x02-03.mkv",
    "Show S01E01 to E03.mkv",
  ])
    assert.ok(parsePath(name).several, name);
  assert.ok(!parsePath("Show.S01E01-1080p.mkv").several);
  for (const [tag, source, value] of [
    ["{tmdb-123}", "tmdb", "123"],
    ["{tvdb-123}", "tvdb", "123"],
    ["{imdb-tt123}", "imdb", "tt123"],
    ["[tmdbid-123]", "tmdb", "123"],
  ]) {
    const name = parsePath(`Movies/Film (2019) ${tag}/Film (2019).mkv`);
    assert.deepEqual([name.title, name.id], ["Film", { source, value }]);
  }
});
test("part of a title never ranks above the whole one", () => {
  const found = rank(
    [
      { title: "Chaos", year: "2021" },
      { title: "Chaos Walking", year: "2019" },
    ],
    "Chaos Walking",
    "2021",
  );
  assert.equal(found[0].title, "Chaos Walking");
});
