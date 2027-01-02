import test, { after } from "node:test";
import assert from "node:assert/strict";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
const base = mkdtempSync(tmpdir() + "/marr-");
after(() => rmSync(base, { recursive: true, force: true }));
process.env.STATE_DIR = base + "/state";
process.env.MEDIA_DIR = base + "/media";
// Playback has no business on the network.
globalThis.fetch = async () => {
  throw Error("Playback made a request.");
};
const { root, run, one, state } = await import("../lib/core/db");
const { serve, streams, limits, shared, tidy, cue } =
  await import("../lib/core/stream");
const { plan } = await import("../lib/core/playable");
mkdirSync(root, { recursive: true });
const ffmpeg = (...args: string[]) =>
  execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
const picture = (seconds: number) =>
  `-f lavfi -i testsrc2=s=320x180:r=24000/1001:d=${seconds}`.split(" ");
const tone = (seconds: number, hz = 440) =>
  `-f lavfi -i sine=${hz}:r=48000:d=${seconds}`.split(" ");

type Packet = {
  pts: number;
  dts: number;
  length: number;
  key: boolean;
  hash: string;
};
/** Every packet of one stream: when it plays and a hash of its bytes. */
function packets(path: string, index: number): Packet[] {
  const { packets } = JSON.parse(
    execFileSync(
      "ffprobe",
      [
        ...["-v", "error", "-select_streams", String(index)],
        ...["-show_packets", "-show_data_hash", "sha256", "-of", "json", path],
      ],
      { maxBuffer: 2 ** 28 },
    ).toString(),
  );
  return packets.map((p: Record<string, string>) => ({
    pts: Number(p.pts_time),
    dts: Number(p.dts_time),
    length: Number(p.duration_time) || 0,
    key: p.flags.startsWith("K"),
    hash: p.data_hash,
  }));
}
let added = 0;
/** Puts a file in the library the way a finished import does. */
function add(name: string) {
  const size = readFileSync(root + "/" + name).length;
  const hash = createHash("sha256").update(name).digest("hex");
  const container = /\.m?2?ts$/.test(name)
    ? "mpegts"
    : name.endsWith("mp4")
      ? "mov,mp4"
      : "matroska,webm";
  run(
    "INSERT INTO assets VALUES(?,?)",
    hash,
    JSON.stringify({ size, container }),
  );
  run(
    "INSERT INTO locations(path,hash,title) VALUES(?,?,?)",
    name,
    hash,
    ++added,
  );
  return Number(
    one("SELECT rowid AS id FROM locations WHERE path=?", name)!.id,
  );
}
const never = new AbortController().signal;
async function fetched(id: number, name: string, signal = never, who = "a") {
  const r = await serve(id, name, null, who, signal);
  assert.ok(r, name);
  if (typeof r.body === "string") return Buffer.from(r.body);
  if (Buffer.isBuffer(r.body)) return r.body;
  const data = await (r.body as FileHandle).readFile();
  await (r.body as FileHandle).close();
  return data;
}
/** Reads a playlist strictly and returns its segments and their lengths. */
async function listed(id: number, name: string) {
  const text = String(await fetched(id, name + ".m3u8"));
  assert.match(text, /^#EXTM3U\n#EXT-X-VERSION:7\n/);
  assert.match(text, /#EXT-X-PLAYLIST-TYPE:VOD\n/);
  assert.match(text, /\n#EXT-X-ENDLIST\n$/);
  const most = Number(/TARGETDURATION:(\d+)\n/.exec(text)![1]);
  const found = [...text.matchAll(/#EXTINF:([\d.]+),\n(\S+)\n/g)].map((m) => ({
    length: Number(m[1]),
    name: m[2],
  }));
  for (const s of found) assert.ok(Math.round(s.length) <= most);
  return found;
}
/** Joins a track's segments and checks each against the playlist. */
async function joined(id: number, track: string, frame: number) {
  const header = await fetched(id, track + ".mp4"),
    parts: Packet[][] = [];
  let at = 0;
  for (const s of await listed(id, track)) {
    const path = base + "/piece.mp4";
    writeFileSync(path, Buffer.concat([header, await fetched(id, s.name)]));
    const found = packets(path, 0);
    // ffprobe moves everything up when pictures are decoded out of order, as
    // it takes the decode times to be late. They start together.
    const late =
      Math.min(...found.map((p) => p.pts)) -
      Math.min(...found.map((p) => p.dts));
    for (const p of found) p.pts -= late;
    const start = Math.min(...found.map((p) => p.pts)),
      end = Math.max(...found.map((p) => p.pts + p.length));
    // Each one starts where the last ended, and ends where the list says.
    assert.ok(
      Math.abs(start - at) <= frame,
      `${s.name} starts ${start}, ${at}`,
    );
    at += s.length;
    assert.ok(Math.abs(end - at) <= frame, `${s.name} ends ${end}, ${at}`);
    if (track === "video") assert.ok(found[0].key, s.name);
    parts.push(found);
  }
  return { parts, all: parts.flat(), end: at };
}
/** The same packets in the same order, at the same times. */
function same(made: Packet[], whole: Packet[], slack = 0.002) {
  // Sound from before the first picture is left out.
  const from = whole.findIndex((p) => p.hash === made[0].hash);
  assert.ok(from >= 0 && from < 3, "starts at " + from);
  const source = whole.slice(from);
  assert.equal(made.length, source.length);
  assert.equal(
    made.findIndex((p, i) => p.hash !== source[i].hash),
    -1,
  );
  const shift = source[0].pts - made[0].pts;
  made.forEach((p, i) =>
    assert.ok(
      Math.abs(p.pts + shift - source[i].pts) < slack,
      `packet ${i}: ${p.pts + shift} is not ${source[i].pts}`,
    ),
  );
  return shift;
}
const keys = "0,1.1,2,7.3,7.9,20,21.5,33";
writeFileSync(
  base + "/a.srt",
  "1\n00:00:01,000 --> 00:00:03,500\n<i>Hi</i> & <font color=red>you</font>\n\n2\n00:00:25,000 --> 00:00:26,000\nLater\n\n",
);

test("copies h264 with several tracks, long and irregular GOPs bit for bit", async () => {
  ffmpeg(
    ...[...picture(40), ...tone(40), ...tone(40, 220), ...tone(40, 880)],
    ...["-i", base + "/a.srt", "-map", "0", "-map", "1", "-map", "2"],
    ...["-map", "3", "-map", "4", "-map", "4", "-c:v", "libx264"],
    ...["-preset", "fast", "-bf", "3", "-g", "2000", "-sc_threshold", "0"],
    ...["-x264-params", "b-pyramid=normal", "-force_key_frames", keys],
    ...["-c:a:0", "eac3", "-c:a:1", "ac3", "-ac:a:1", "6", "-c:a:2", "aac"],
    ...["-c:s:0", "srt", "-c:s:1", "ass"],
    ...["-metadata:s:a:0", "language=eng", "-metadata:s:a:1", "language=dut"],
    ...["-metadata:s:a:2", "language=eng", "-metadata:s:s:0", "language=eng"],
    root + "/many.mkv",
  );
  const id = add("many.mkv");
  const info = await streams(id);
  assert.match(info.video.codecs!, /^avc1\.64[0-9a-f]{4}$/);
  assert.deepEqual(
    info.audio.map((a) => a.codecs),
    ["ec-3", "ac-3", "mp4a.40.2"],
  );
  const video = await joined(id, "video", 0.0417);
  // A GOP of 12 seconds is one segment. Short ones share.
  assert.deepEqual(
    video.parts.map((p) => Math.round(p[0].pts * 10) / 10),
    [0, 2, 7.9, 20, 21.5, 33],
  );
  const shift = same(video.all, packets(root + "/many.mkv", 0));
  assert.ok(Math.abs(video.end - 40) < 0.05);
  for (const [track, index] of [
    ["audio-1", 1],
    ["audio-2", 2],
    ["audio-3", 3],
  ] as const) {
    const source = packets(root + "/many.mkv", index);
    const made = await joined(id, track, 0.05);
    // Sound stays in step with the picture.
    assert.ok(Math.abs(same(made.all, source) - shift) < 0.002);
    for (let i = 1; i < made.all.length; i++)
      assert.ok(
        // ffprobe gives no length for the first packet of an AAC piece.
        !made.all[i - 1].length ||
          Math.abs(
            made.all[i].pts - made.all[i - 1].pts - made.all[i - 1].length,
          ) < 0.0001,
        `${track} packet ${i}: ${made.all[i - 1].pts} to ${made.all[i].pts}`,
      );
  }
  const main = String(
    await (await serve(id, "main.m3u8", "3,1,99", "a", never))!.body,
  );
  assert.match(main, /LANGUAGE="en",DEFAULT=YES.*URI="audio-3.m3u8"\n/);
  assert.match(main, /CODECS="avc1\.64\w{4},mp4a\.40\.2,ec-3"/);
  assert.match(main, /RESOLUTION=320x180,FRAME-RATE=23.976,VIDEO-RANGE=SDR/);
  assert.ok(!main.includes("audio-2") && !main.includes("99"));
  // Text comes along with the segment it belongs to.
  for (const track of ["text-4", "text-5"]) {
    const list = await listed(id, track);
    const first = String(await fetched(id, list[0].name));
    assert.match(
      first,
      /^WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:0,LOCAL:00:00:00.000\n/,
    );
    assert.match(first, /00:00:01.000 --> 00:00:03.500\n.*Hi.* &amp; you\n/);
    assert.match(
      String(await fetched(id, list[4].name)),
      /25.000 --> .*\nLater/,
    );
  }
});

test("copies open-GOP HEVC and offers the AC-3 track when DTS can't play", async () => {
  ffmpeg(
    ...[...picture(20), ...tone(20), ...tone(20, 220)],
    ...["-map", "0", "-map", "1", "-map", "2", "-c:v", "libx265"],
    ...["-pix_fmt", "yuv420p10le", "-preset", "fast", "-x265-params"],
    "log-level=error:keyint=60:min-keyint=60:open-gop=1:bframes=4:scenecut=0:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc",
    ...["-c:a:0", "dca", "-strict", "-2", "-c:a:1", "ac3", "-ac", "2"],
    ...["-metadata:s:a:0", "language=eng", "-metadata:s:a:1", "language=eng"],
    ...["-disposition:a:0", "default", root + "/hdr.mkv"],
  );
  const id = add("hdr.mkv"),
    info = await streams(id);
  assert.match(info.video.codecs!, /^hvc1\.2\.4\.L\d+\.90$/);
  assert.ok((await fetched(id, "video.mp4")).includes("hvc1"));
  same((await joined(id, "video", 0.21)).all, packets(root + "/hdr.mkv", 0));
  assert.match(String(await fetched(id, "main.m3u8")), /VIDEO-RANGE=PQ/);
  const phone = (type: string) => !/matroska|dts/.test(type);
  assert.deepEqual(await plan(info, "mkv", phone), {
    mode: "rewrap",
    audio: [2],
  });
  assert.deepEqual(
    await plan({ ...info, audio: [info.audio[0]] }, "mkv", phone),
    { mode: "none", reason: "This device can't play DTS sound." },
  );
  assert.deepEqual(
    await plan(info, "mkv", (t) => phone(t) && !t.includes("hvc1")),
    { mode: "none", reason: "This device can't play HEVC video." },
  );
  assert.deepEqual(
    await plan(info, "mkv", (t) => phone(t) && !t.includes("mpegurl")),
    { mode: "none", reason: "This device can't open MKV files." },
  );
  assert.deepEqual(
    await plan({ ...info, audio: [info.audio[1]] }, "mkv", () => true),
    { mode: "direct" },
  );
  // Tried directly without luck.
  assert.equal((await plan(info, "mkv", () => true, false)).mode, "rewrap");
});

test("says so when TrueHD is the only sound", async () => {
  ffmpeg(
    ...[...picture(3), ...tone(3), "-c:v", "libx264", "-c:a", "truehd"],
    ...["-strict", "-2", root + "/lossless.mkv"],
  );
  assert.deepEqual(
    await plan(await streams(add("lossless.mkv")), "mkv", (t) =>
      /mpegurl|avc1/.test(t),
    ),
    { mode: "none", reason: "This device can't play Dolby TrueHD sound." },
  );
});

test("copies transport streams without an index", async () => {
  for (const [name, video, mode, second] of [
    [
      "disc.m2ts",
      ["libx265", "-x265-params", "log-level=error:keyint=40"],
      "1",
      "dca",
    ],
    ["tv.ts", ["libx264", "-g", "60", "-bf", "2"], "0", "dca"],
  ] as const) {
    ffmpeg(
      ...[...picture(25), ...tone(25), ...tone(25, 220)],
      ...["-map", "0", "-map", "1", "-map", "2", "-c:v", ...video],
      ...["-b:v", "3M", "-c:a:0", "ac3", "-c:a:1", second, "-strict", "-2"],
      ...["-ac", "2", "-output_ts_offset", "600", "-mpegts_m2ts_mode", mode],
      root + "/" + name,
    );
    const id = add(name);
    assert.ok((await streams(id)).rewrap);
    const made = await joined(id, "video", 0.21);
    assert.ok(made.parts.length >= 3);
    // The container's framing of each picture differs, so compare raw streams.
    const pieces = [await fetched(id, "video.mp4")];
    for (const s of await listed(id, "video"))
      pieces.push(await fetched(id, s.name));
    writeFileSync(base + "/whole.mp4", Buffer.concat(pieces));
    const pictures = (path: string) =>
      ffmpeg(
        ...["-i", path, "-map", "0:v", "-fps_mode", "passthrough"],
        ...["-f", "framehash", "-"],
      )
        .toString()
        .split("\n")
        .filter((l) => l && !l.startsWith("#"))
        .map((l) => l.split(",").pop()!.trim());
    assert.deepEqual(
      pictures(base + "/whole.mp4"),
      pictures(root + "/" + name),
    );
    same(
      (await joined(id, "audio-1", 0.045)).all,
      packets(root + "/" + name, 1),
    );
  }
  // AAC in one is not supported, and that is what it says.
  ffmpeg(
    ...[...picture(2), ...tone(2), "-c:v", "libx264", "-c:a", "aac"],
    root + "/aac.ts",
  );
  assert.deepEqual(
    await plan(await streams(add("aac.ts")), "ts", (t) => !/webm/.test(t)),
    { mode: "none", reason: "This device can't open TS files." },
  );
  assert.equal(shared.processes.size, 0);
});

test("finds keyframes without Cues, and names Dolby Vision", async () => {
  // The same file with its index cut off and a Dolby Vision record added.
  const file = readFileSync(root + "/hdr.mkv");
  const cues = file.lastIndexOf(Buffer.from("1c53bb6b", "hex"));
  writeFileSync(root + "/bare.mkv", file.subarray(0, cues));
  const bare = add("bare.mkv");
  same((await joined(bare, "video", 0.21)).all, packets(root + "/hdr.mkv", 0));
  const { withDolby } = await import("./dolby");
  for (const [profile, compatible, brand] of [
    [8, 1, 'CODECS="hvc1.*SUPPLEMENTAL-CODECS="dvh1.08.06/db1p"'],
    [5, 0, 'CODECS="dvh1.05.06'],
    [7, 6, 'CODECS="hvc1'],
  ] as const) {
    const name = `dolby-${profile}.mkv`;
    writeFileSync(
      root + "/" + name,
      withDolby(file.subarray(0, cues), profile, compatible),
    );
    const id = add(name),
      main = String(await fetched(id, "main.m3u8"));
    assert.match(main, new RegExp(brand));
    assert.match(main, /VIDEO-RANGE=PQ/);
    assert.equal(main.includes("SUPPLEMENTAL"), profile === 8);
    const header = await fetched(id, "video.mp4");
    assert.equal(/dv[cv]C/.test(header.toString("latin1")), profile !== 7);
  }
});

test("makes only what is asked for, shares it, and stops when nobody waits", async () => {
  await rm();
  const id = Number(
    one("SELECT rowid AS id FROM locations WHERE path='disc.m2ts'")!.id,
  );
  const started: number[] = [];
  const add_ = shared.processes.add.bind(shared.processes);
  shared.processes.add = (pid) => {
    started.push(pid);
    return add_(pid);
  };
  const names = (await listed(id, "video")).map((s) => s.name);
  assert.equal(started.length, 0);
  const second = await Promise.all([
    fetched(id, names[1]),
    fetched(id, names[1], never, "b"),
    fetched(id, names[1].replace("video", "audio-1")),
  ]);
  assert.deepEqual(second[0], second[1]);
  assert.equal(started.length, 1);
  assert.deepEqual([...shared.kept.keys()].length, 1);
  // Leaving early ends the process.
  const leave = new AbortController();
  const gone = assert.rejects(fetched(id, names[2], leave.signal));
  while (!shared.processes.size) await new Promise((go) => setTimeout(go, 1));
  leave.abort();
  await gone;
  for (let i = 0; shared.active.size && i < 200; i++)
    await new Promise((go) => setTimeout(go, 10));
  assert.equal(shared.processes.size, 0);
  assert.equal(shared.active.size, 0);
  assert.throws(() => process.kill(started.at(-1)!, 0));
  // Never more at once than allowed, for one viewer or for everyone.
  Object.assign(limits, { viewer: 1, total: 2 });
  let most = 0;
  shared.processes.add = (pid) => {
    add_(pid);
    most = Math.max(most, shared.processes.size);
    return shared.processes;
  };
  await Promise.all(
    ["a", "a", "b", "c"].map((who, i) =>
      fetched(id, names[[0, 2, 3, 2][i]], never, who),
    ),
  );
  assert.ok(most <= 2, String(most));
  Object.assign(limits, { viewer: 2, total: 4 });
  shared.processes.add = add_;
});

async function rm() {
  for (const k of shared.kept.values()) k.used = 0;
  await tidy();
  assert.equal(shared.kept.size, 0);
}
test("keeps little, and nothing beside the media", async () => {
  await rm();
  const before = readdirSync(root).sort();
  const id = Number(
    one("SELECT rowid AS id FROM locations WHERE path='many.mkv'")!.id,
  );
  const names = (await listed(id, "video")).map((s) => s.name);
  const total = () => [...shared.kept.values()].reduce((n, k) => n + k.size, 0);
  for (const name of names) await fetched(id, name);
  assert.equal(shared.kept.size, names.length);
  limits.cache = Math.round(total() * 0.6);
  await rm();
  for (const name of names) await fetched(id, name);
  const sum = total();
  assert.ok(sum <= limits.cache && shared.kept.size < names.length);
  assert.equal(readdirSync(state + "/segments").length, shared.kept.size);
  await rm();
  assert.deepEqual(readdirSync(state + "/segments"), []);
  assert.deepEqual(readdirSync(root).sort(), before);
});

test("refuses what is not in the library, and says when a drive is gone", async () => {
  const id = Number(
    one("SELECT rowid AS id FROM locations WHERE path='many.mkv'")!.id,
  );
  // Listed for import, ignored or skipped: no version, so nothing to play.
  run("INSERT INTO files(id,path,status) VALUES(9000,'many.mkv','skipped')");
  for (const [which, name] of [
    [9000, "main.m3u8"],
    [id, "../main.m3u8"],
    [id, "video-99.m4s"],
    [id, "audio-77.m3u8"],
    [id, "video-0.vtt"],
    [id, "text-4.mp4"],
  ] as const)
    assert.equal(await serve(which, name, null, "a", never), undefined, name);
  run(
    "INSERT INTO locations(path,hash,title) VALUES('../out.mkv',?,99)",
    String(one("SELECT hash FROM locations WHERE path='many.mkv'")!.hash),
  );
  const outside = Number(
    one("SELECT rowid AS id FROM locations WHERE title=99")!.id,
  );
  await assert.rejects(serve(outside, "main.m3u8", null, "a", never));
  run("DELETE FROM locations WHERE title=99");
  const rows = one("SELECT COUNT(*) AS n FROM locations")!.n;
  renameSync(root, root + "-away");
  for (const act of [
    () => serve(id, "video-0.m4s", null, "a", never),
    () => streams(id),
  ])
    await assert.rejects(act, /Check that its drive is connected/);
  renameSync(root + "-away", root);
  assert.equal(one("SELECT COUNT(*) AS n FROM locations")!.n, rows);
  assert.ok((await fetched(id, "video-0.m4s")).length);
  appendFileSync(root + "/many.mkv", "x");
  await assert.rejects(streams(id), /has changed/);
  assert.ok(existsSync(root + "/many.mkv"));
});

test("turns styled lines into plain WebVTT", () => {
  const line = (text: string, ass = true) =>
    cue({ time: 2e9, span: 1e9, data: Buffer.from(text) }, 0, ass);
  const dialogue = "0,0,Default,,0,0,0,,";
  assert.equal(
    line(dialogue + "{\\an8\\b1}One, two\\Nthree < four"),
    "00:00:02.000 --> 00:00:03.000\nOne, two\nthree &lt; four\n\n",
  );
  assert.equal(line(dialogue + "{\\p1}m 0 0 l 9 9"), "");
  assert.equal(line("<b>A</b>\r\n\r\nB", false).split("\n")[2], "B");
});
