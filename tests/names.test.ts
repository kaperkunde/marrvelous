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
  ["Pacific.Rim.2013.1080p.BluRay.x264-GRP.mkv", "Pacific Rim", "2013"],
  ["Pacific_Rim_2013_2160p.mkv", "Pacific Rim", "2013"],
  ["Pacific.Rim.1080p.WEBRip.x265-GRP.mkv", "Pacific Rim", ""],
  ["[GRP] Pacific Rim [1080p].mkv", "Pacific Rim", ""],
  ["Pacific Rim (2013)/movie.mkv", "Pacific Rim", "2013"],
  ["Pacific Rim (2013)/pr-1080p-grp.mkv", "Pacific Rim", "2013"],
  ["Downloads/Pacific.Rim.mkv", "Pacific Rim", ""],
  [
    "Wallace & Gromit: The Curse of the Were-Rabbit.mkv",
    "Wallace & Gromit: The Curse of the Were-Rabbit",
    "",
  ],
  [
    "Wallace.and.Gromit.The.Curse.of.the.Were.Rabbit.2005.REPACK.mkv",
    "Wallace and Gromit The Curse of the Were Rabbit",
    "2005",
  ],
  ["2012.2009.1080p.mkv", "2012", "2009"],
  ["1917.2019.mkv", "1917", "2019"],
  ["Blade.Runner.2049.2017.2160p.mkv", "Blade Runner 2049", "2017"],
  ["Blade Runner 2049.mkv", "Blade Runner 2049", ""],
  ["Show.Name.S01E02.Title.1080p.mkv", "Show Name", "", 1, 2],
  ["Show Name/Season 1/Show Name - 1x02.mkv", "Show Name", "", 1, 2],
  ["Show Name (2019)/Season 2/S02E03.mkv", "Show Name", "2019", 2, 3],
  [
    "Media/TV/Battlestar Galactica (2004)/Season 01/Battlestar Galactica (2004) - S01E02 - Water [WEBDL-1080p].mkv",
    "Battlestar Galactica",
    "2004",
    1,
    2,
    true,
  ],
  [
    "tv shows/Battlestar Galactica (2004)/Specials/Battlestar Galactica - S00E01.mkv",
    "Battlestar Galactica",
    "2004",
    0,
    1,
    true,
  ],
  [
    "Films/Pacific Rim (2013)/Pacific Rim (2013) [Bluray-1080p].mkv",
    "Pacific Rim",
    "2013",
    undefined,
    undefined,
    true,
  ],
  [
    "Movies/Pacific Rim (2013)/Pacific Rim (2013)-trailer.mkv",
    "Pacific Rim",
    "2013",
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
      { title: "Pacific", year: "2013" },
      { title: "Pacific Rim", year: "2019" },
    ],
    "Pacific Rim",
    "2013",
  );
  assert.equal(found[0].title, "Pacific Rim");
});
