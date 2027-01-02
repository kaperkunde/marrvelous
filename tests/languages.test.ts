import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import type { Sound } from "../lib/core/playable";
import type { Languages, Text } from "../lib/core/languages";
const base = mkdtempSync(tmpdir() + "/marr-");
after(() => rmSync(base, { recursive: true, force: true }));
process.env.STATE_DIR = base + "/state";
process.env.MEDIA_DIR = base;
let calls = 0;
globalThis.fetch = async () => {
  calls++;
  return Response.json({
    id: 7,
    title: "Split",
    release_date: "2017-01-01",
    original_language: "en",
  });
};
const { labels, pair, resolve, spoken, usual } =
  await import("../lib/core/languages");
const { arrange, plan } = await import("../lib/core/playable");
const { one, run, set, box } = await import("../lib/core/db");
const { streams, serve } = await import("../lib/core/stream");
const { action, library, profiles } = await import("../lib/actions");

const sound = (id: number, language: string, more = {}): Sound => ({
  ...{ id, language, codec: "aac", codecs: "mp4a.40.2", channels: 2 },
  ...{ title: "", default: id === 1, comment: false, ...more },
});
const text = (id: number, language: string, more = {}): Text => ({
  ...{ id, language, ...more },
});
const subs: Languages = { speak: ["en", "nl"], foreign: "subs" },
  dubs: Languages = { speak: ["en", "nl"], foreign: "dubs" };
const ja = sound(1, "jpn"),
  en = sound(2, "eng");

test("a film in a language you know plays as it is, without subtitles", () => {
  const all = [text(3, "chi", { default: true }), text(4, "eng")];
  assert.deepEqual(resolve(subs, "en", [ja, en], all), {
    ...{ audio: 2, text: undefined },
  });
  // Lines for the parts in another language do show: first as it is spoken.
  const forced = [text(5, "dut", { forced: true }), ...all];
  assert.equal(resolve(subs, "en", [en], forced).text, 5);
  forced.push(text(6, "eng", { title: "Signs & Songs" }));
  assert.equal(resolve(subs, "en", [en], forced).text, 6);
  // Forced lines in a language you don't know never do.
  const foreign = [text(5, "ara", { forced: true, default: true })];
  assert.equal(resolve(subs, "en", [en], foreign).text, undefined);
});
test("subs: original sound and subtitles, else a dub, else the original", () => {
  const sdh = text(3, "eng", { sdh: true }),
    full = text(4, "eng"),
    signs = text(5, "eng", { forced: true });
  const see = (audio: Sound[], list: Text[], who = subs) => {
    const { audio: a, text: t } = resolve(who, "ja", audio, list);
    return [a, t];
  };
  assert.deepEqual(see([ja, en], [signs, sdh, full]), [1, 4]);
  assert.deepEqual(see([ja, en], [sdh]), [1, 3]);
  assert.deepEqual(see([ja, en], [text(6, "dut"), full]), [1, 4]);
  assert.deepEqual(see([ja, en], [text(6, "dut")]), [1, 6]);
  assert.deepEqual(see([ja, en], [text(6, "fre")]), [2, undefined]);
  // Signs alone don't make a film readable, but go with the dub.
  assert.deepEqual(see([ja, en], [signs]), [2, 5]);
  assert.deepEqual(see([ja], [text(6, "fre")]), [1, undefined]);
  // Sound that nobody named is the original. Commentary is no dub.
  assert.deepEqual(see([sound(1, "und"), en], [full]), [1, 4]);
  const talk = sound(2, "eng", { comment: true });
  assert.deepEqual(see([ja, talk], []), [1, undefined]);
});
test("dubs: the other way around", () => {
  const see = (audio: Sound[], list: Text[]) => {
    const { audio: a, text: t } = resolve(dubs, "ja", audio, list);
    return [a, t];
  };
  assert.deepEqual(see([ja, en], [text(4, "eng")]), [2, undefined]);
  assert.deepEqual(see([ja], [text(4, "eng")]), [1, 4]);
  assert.deepEqual(see([ja], []), [1, undefined]);
});
test("an unknown original language leaves the sound to the file", () => {
  assert.deepEqual(resolve(subs, undefined, [ja, en], [text(4, "eng")]), {
    ...{ audio: 1, text: 4 },
  });
  assert.equal(resolve(dubs, "xx", [ja, en], []).audio, 1);
  assert.deepEqual(resolve(subs, undefined, [en], [text(4, "eng")]), {
    ...{ audio: 2, text: undefined },
  });
});
test("language codes of files, browsers and TMDB meet", () => {
  for (const [a, b] of [
    ["jpn", "ja"],
    ["ger", "de-AT"],
    ["cn", "zho"],
    ["nob", "no"],
  ])
    assert.equal(spoken(a), spoken(b));
  assert.equal(spoken("und") + spoken("xx") + spoken("?"), "");
  assert.deepEqual(usual(["nl-NL", "nl", "en-US"]), {
    ...{ speak: ["nl", "en"], foreign: "subs" },
  });
  assert.deepEqual(usual([]).speak, ["en"]);
});
test("names tell tracks apart, and find them in the player", () => {
  const list = [
    text(1, "eng", { title: "" }),
    text(2, "eng", { title: "", forced: true }),
    text(3, "eng", { title: "English (SDH)", sdh: true }),
    text(4, "eng", { title: "" }),
    text(5, "und", { title: "" }),
  ];
  const names = labels(list);
  assert.deepEqual(names, [
    ...["English", "English · Forced", "English (SDH)", "English 2"],
    "Unknown",
  ]);
  const known = list.map((t, i) => ({ ...t, label: names[i] }));
  assert.deepEqual(pair(known, [...known].reverse()), [4, 3, 2, 1, 0]);
  const plain = (...codes: string[]) =>
    codes.map((language) => ({ label: "", language }));
  assert.deepEqual(pair(plain("eng", "dut"), plain("en", "nl")), [0, 1]);
  assert.deepEqual(pair(plain("eng", "dut"), plain("nl")), [-1, 0]);
});
test("other sound needs a device that can switch, or the rewrap", async () => {
  const file = (rewrap: boolean) => ({
    ...{ rewrap, audio: [en, ja].map((a) => ({ ...a, default: a === en })) },
    video: { codec: "h264", codecs: "avc1.640028", direct: "avc1.640028" },
    text: [text(4, "eng")],
  });
  const go = (rewrap: boolean, lists: boolean, direct = true) =>
    arrange(file(rewrap), "mp4", () => true, subs, "ja", [], lists, direct);
  const phone = await go(false, true);
  assert.deepEqual(phone, {
    ...{ mode: "direct", audio: 1, text: 4, sounds: [2, 1] },
    texts: [text(4, "eng")],
  });
  // The file's subtitles can't be shown here, so the dub it is.
  assert.deepEqual(await go(true, false), {
    ...{ mode: "direct", text: undefined, sounds: [2, 1], texts: [] },
  });
  assert.deepEqual(await plan(file(true), "mp4", () => true, true, 1), {
    ...{ mode: "rewrap", audio: [1, 2] },
  });
  // Without a way to switch, only what plays is offered.
  assert.deepEqual((await go(false, false)).sounds, [2]);
  const moved = await go(true, true, false);
  assert.deepEqual([moved.mode, moved.text], ["rewrap", 4]);
});

test("a film with several subtitles starts with none of them on", async () => {
  for (const [name, words] of [
    ["zh", "你好\nHello"],
    ["ar", "مرحبا"],
    ["en", "Hello"],
  ])
    writeFileSync(
      `${base}/${name}.srt`,
      `1\n00:00:00,500 --> 00:00:02,000\n${words}\n\n`,
    );
  const make = (out: string, codec: string) =>
    execFileSync("ffmpeg", [
      ...["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=320x180:d=3"],
      ...["-f", "lavfi", "-i", "sine=440:d=3"],
      ...["zh", "ar", "en"].flatMap((n) => ["-i", `${base}/${n}.srt`]),
      ...["0", "1", "2", "3", "4"].flatMap((n) => ["-map", n]),
      ...["-c:v", "libx264", "-c:a", "aac", "-c:s", codec],
      ...["-metadata:s:a:0", "language=eng", "-metadata:s:s:0"],
      ...["language=chi", "-metadata:s:s:1", "language=ara"],
      ...["-metadata:s:s:2", "language=eng", "-disposition:s:0", "default"],
      ...["-disposition:s:1", "default+forced", `${base}/${out}`],
    ]);
  make("split.mkv", "srt");
  make("split.mp4", "mov_text");
  const add = (name: string, container: string, tracks?: object[]) => {
    const { length: size } = readFileSync(`${base}/${name}`);
    run(
      "INSERT INTO assets VALUES(?,?)",
      name,
      JSON.stringify({ size, container, tracks }),
    );
    return Number(
      run(
        "INSERT INTO locations(path,hash,title) VALUES(?,?,1)",
        ...[name, name],
      ).lastInsertRowid,
    );
  };
  const id = add("split.mkv", "matroska,webm");
  const read = async (name: string) => {
    const r = await serve(id, name, null, "a", new AbortController().signal);
    if (typeof r!.body === "string") return r!.body;
    return "";
  };
  const main = await read("main.m3u8");
  const lines = main.split("\n").filter((l) => l.includes("SUBTITLES,"));
  assert.equal(lines.length, 3);
  for (const l of lines) assert.match(l, /DEFAULT=NO,AUTOSELECT=NO/);
  assert.match(lines[1], /NAME="Arabic · Forced".*FORCED=YES/);
  const ask = (type: string) => !type.includes("matroska");
  const phone = await arrange(
    ...([
      await streams(id),
      "mkv",
      ask,
      subs,
      "en",
      [] as Text[],
      true,
    ] as const),
  );
  assert.equal(phone.mode, "rewrap");
  assert.equal(phone.texts.length, 3);
  assert.equal(phone.text, undefined);
  // An MP4 is played as it is, and what is in it comes from the scan.
  const mp4 = add("split.mp4", "mov,mp4", [
    { type: "audio", codec: "aac", language: "eng" },
    { type: "subtitle", codec: "mov_text", language: "chi" },
    { type: "subtitle", codec: "dvd_subtitle", language: "eng" },
  ]);
  assert.deepEqual(
    (await streams(mp4)).text.map((t) => [t.id, t.language]),
    [[1, "chi"]],
  );
  assert.equal(calls, 0);
});

test("everyone has their own languages, and refresh keeps the original one", async () => {
  run("INSERT INTO profiles(id,name,userId) VALUES(1,'Owner','test')");
  run("INSERT INTO profiles(id,name) VALUES(2,'Viewer')");
  const viewer = { owner: 1, profile: 2, key: "k", admin: false, pin: false };
  await action(viewer, "set_languages", { speak: ["nl", "en", "nl"] });
  const [owner, other] = profiles();
  assert.equal(owner.languages, null);
  assert.deepEqual(other.languages, { speak: ["nl", "en"], foreign: "subs" });
  await action(viewer, "set_languages", { speak: ["nl"], foreign: "dubs" });
  assert.equal(profiles()[1].languages.foreign, "dubs");
  for (const wrong of [{ speak: [] }, { speak: ["??"] }])
    await assert.rejects(action(viewer, "set_languages", wrong));
  await assert.rejects(
    action(viewer, "set_languages", { speak: ["en"], profile: 1 }),
    /Administrator/,
  );
  set("key", box().seal("fixture"));
  const film = { kind: "movie", remote: 7, title: "Split" };
  run(
    "INSERT INTO titles(id,identity,metadata,edits) VALUES(1,'movie:7',?,'{}')",
    JSON.stringify(film),
  );
  assert.equal(library(2)[0].originalLanguage, undefined);
  assert.equal(calls, 0);
  await action({ ...viewer, profile: 1, admin: true }, "refresh", { id: 1 });
  assert.equal(library(2)[0].originalLanguage, "en");
  assert.equal(calls, 1);
  // A title from before it was kept gets it from the saved answer at a start.
  run("UPDATE titles SET metadata=? WHERE id=1", JSON.stringify(film));
  execFileSync(
    process.execPath,
    [
      ...["--import", "tsx", "-e"],
      'import("./lib/core/db.ts").then((m) => m.db())',
    ],
    { env: process.env },
  );
  assert.equal(library(2)[0].originalLanguage, "en");
  assert.equal(calls, 1);
  assert.ok(one("SELECT 1 FROM cache WHERE k='/movie/7'"));
});
