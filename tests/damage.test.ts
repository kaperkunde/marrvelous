import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { deflateSync } from "node:zlib";
/** Damaged, hostile and awkward files, and impatient viewers. */
const base = mkdtempSync(tmpdir() + "/marr-");
after(() => rmSync(base, { recursive: true, force: true }));
process.env.STATE_DIR = base + "/state";
process.env.MEDIA_DIR = base + "/media";
const { root, run, one, state } = await import("../lib/core/db");
const { serve, streams, shared, tidy, limits, prepareLibrary } =
  await import("../lib/core/stream");
const { plan } = await import("../lib/core/playable");
const { element, hex, number } = await import("./dolby");
mkdirSync(root, { recursive: true });
const at = (name: string) => root + "/" + name;
const ffmpeg = (...args: string[]) =>
  execFileSync("ffmpeg", ["-v", "error", "-y", ...args], {
    maxBuffer: 2 ** 28,
  });
const picture = (seconds: number, size = "640x360") =>
  `-f lavfi -i testsrc2=s=${size}:r=24:d=${seconds}`.split(" ");
const tone = (seconds: number) =>
  `-f lavfi -i sine=440:r=48000:d=${seconds}`.split(" ");
const h264 = "-c:v libx264 -preset veryfast -g 48 -b:v 2M".split(" ");
let added = 0;
function add(name: string) {
  const { size } = statSync(at(name));
  const hash = createHash("sha256").update(name).digest("hex");
  const container = name.endsWith("ts") ? "mpegts" : "matroska,webm";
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
  const data = Buffer.concat([r.body.head, await r.body.file.readFile()]);
  await r.body.file.close();
  return data;
}
async function listed(id: number, track: string) {
  const text = String(await fetched(id, track + ".m3u8"));
  return [...text.matchAll(/#EXTINF:([\d.]+),\n(\S+)/g)].map((m) => ({
    length: Number(m[1]),
    name: m[2],
  }));
}
/** When a segment starts and ends, and how many frames it has. */
function timed(segment: Buffer, scale: number) {
  const time = segment.indexOf("tfdt") + 8,
    table = segment.indexOf("trun") + 4;
  const count = segment.readUInt32BE(table + 4);
  let length = 0;
  for (let i = 0; i < count; i++)
    length += segment.readUInt32BE(table + 12 + i * 16);
  const start = Number(segment.readBigUInt64BE(time)) / scale;
  return { count, start, end: start + length / scale };
}
/** Every segment of a track is there, has frames, and follows on. */
async function unbroken(id: number, track: string, scale: number) {
  let end = 0;
  const list = await listed(id, track),
    found = [];
  for (const { name } of list) {
    const t = timed(await fetched(id, name), scale);
    assert.ok(t.count > 0, name + " is empty");
    assert.ok(Math.abs(t.start - end) < 0.05, `${name}: ${t.start}, ${end}`);
    end = t.end;
    found.push(t);
  }
  return { found, end, list };
}
const forget = async () => {
  for (const k of shared.kept.values()) k.used = 0;
  await tidy();
};
ffmpeg(...picture(40), ...tone(40), ...h264, "-c:a", "ac3", at("base.mkv"));
ffmpeg(...picture(40), ...tone(40), ...h264, "-c:a", "ac3", at("whole.ts"));
const good = readFileSync(at("base.mkv"));

test("a damaged stretch costs frames, not the film", async () => {
  for (const [name, from, size] of [
    ["middle", good.length >> 1, 4096],
    ["wide", good.length >> 1, 900000],
  ] as const) {
    const bad = Buffer.from(good);
    bad.fill(0, from, from + size);
    writeFileSync(at(name + ".mkv"), bad);
    const id = add(name + ".mkv");
    const video = await unbroken(id, "video", 90000);
    assert.ok(Math.abs(video.end - 40) < 0.1);
    const frames = video.found.reduce((n, f) => n + f.count, 0);
    assert.ok(frames >= 960 - (size / good.length) * 960 - 130, String(frames));
    await unbroken(id, "audio-1", 48000);
  }
  const bad = readFileSync(at("whole.ts"));
  bad.fill(0, bad.length >> 1, (bad.length >> 1) + 5000);
  writeFileSync(at("bad.ts"), bad);
  await unbroken(add("bad.ts"), "video", 90000);
});

test("asking again after leaving gets the segment", async () => {
  const id = add("base.mkv");
  await streams(id);
  const whole = await fetched(id, "video-1.m4s");
  for (let i = 0; i < 60; i++) {
    await forget();
    const leave = new AbortController();
    const left = fetched(id, "video-1.m4s", leave.signal).catch(() => {});
    await delay(i % 15);
    leave.abort();
    assert.deepEqual(await fetched(id, "video-1.m4s"), whole);
    await left;
  }
  await delay(50);
  // Nothing of what was given up is left behind.
  assert.equal(readdirSync(state + "/segments").length, shared.kept.size);
  assert.equal(shared.active.size, 0);
});

test("a size in the file is not believed", async () => {
  const bad = Buffer.from(good);
  // One block in the middle says that it is 1.9 GB, in a file that could be.
  let i = bad.indexOf(hex("1f43b675"), bad.length >> 1);
  i = bad.indexOf(0xe7, i);
  i += 2 + (bad[i + 1] & 0x7f);
  while (bad[i] !== 0xa3) i++;
  hex("a30100000071000000" + "81000000").copy(bad, i);
  writeFileSync(at("huge.mkv"), bad);
  truncateSync(at("huge.mkv"), 2.5e9);
  const id = add("huge.mkv");
  let peak = 0;
  const watch = setInterval(
    () => (peak = Math.max(peak, process.memoryUsage().rss)),
    5,
  );
  const before = process.memoryUsage().rss;
  // The empty tail may make it unplayable, but never costs memory.
  if ((await streams(id)).rewrap)
    for (const { name } of await listed(id, "video"))
      await fetched(id, name).catch(() => {});
  clearInterval(watch);
  assert.ok(peak - before < 3e8, String(peak - before));
  // The same without the tail plays on.
  writeFileSync(at("liar.mkv"), bad);
  await unbroken(add("liar.mkv"), "video", 90000);
});

/** A film whose subtitle line is packed, with the given bytes. */
function packed(line: Buffer) {
  const out: Buffer[] = [];
  const read = (i: number) => {
    const w = Math.clz32(subbed[i]) - 23,
      l = Math.clz32(subbed[i + w]) - 23;
    let size = subbed[i + w] & (0xff >> l);
    for (let k = 1; k < l; k++) size = size * 256 + subbed[i + w + k];
    const start = i + w + l;
    return { id: subbed.toString("hex", i, i + w), start, end: start + size };
  };
  const inner = (
    from: number,
    to: number,
    change: (x: any, b: Buffer) => Buffer,
  ) => {
    const parts: Buffer[] = [];
    for (let i = from; i < to;) {
      const x = read(i);
      parts.push(change(x, subbed.subarray(i, x.end)));
      i = x.end;
    }
    return Buffer.concat(parts);
  };
  const zlib = element(
    "6d80",
    element("6240", element("5034", element("4254", number(0)))),
  );
  const head = read(0),
    segment = read(head.end);
  for (let i = segment.start; i < subbed.length;) {
    const e = read(i);
    if (e.id === "1654ae6b")
      out.push(
        element(
          e.id,
          inner(e.start, e.end, (x, b) =>
            b.includes("S_TEXT")
              ? element(
                  "ae",
                  Buffer.concat([subbed.subarray(x.start, x.end), zlib]),
                )
              : b,
          ),
        ),
      );
    else if (e.id === "1f43b675")
      out.push(
        element(
          e.id,
          inner(e.start, e.end, (x, b) => {
            if (x.id !== "a0" || !b.includes("xxxxxxxx")) return b;
            const y = read(x.start);
            const block = Buffer.concat([
              subbed.subarray(y.start, y.start + 4),
              line,
            ]);
            return element(
              "a0",
              Buffer.concat([
                element("a1", block),
                subbed.subarray(y.end, x.end),
              ]),
            );
          }),
        ),
      );
    else if (!["114d9b74", "1c53bb6b"].includes(e.id))
      out.push(subbed.subarray(i, e.end));
    i = e.end;
  }
  return Buffer.concat([
    subbed.subarray(0, head.end),
    hex("18538067" + "01ffffffffffffff"),
    ...out,
  ]);
}
let subbed: Buffer;
test("a bad or swollen subtitle does no harm", async () => {
  writeFileSync(
    base + "/x.srt",
    `1\n00:00:08,000 --> 00:00:09,000\n${"x".repeat(500)}\n\n`,
  );
  ffmpeg(
    ...["-i", at("base.mkv"), "-i", base + "/x.srt", "-map", "0", "-map", "1"],
    ...["-c", "copy", "-c:s", "srt", at("subbed.mkv")],
  );
  subbed = readFileSync(at("subbed.mkv"));
  for (const [name, line] of [
    ["fine", deflateSync(Buffer.from("Fine"))],
    ["broken", Buffer.from("damaged!")],
    ["bomb", deflateSync(Buffer.alloc(3e8, 65))],
  ] as const) {
    writeFileSync(at(name + ".mkv"), packed(line));
    const id = add(name + ".mkv"),
      before = process.memoryUsage().rss;
    await unbroken(id, "video", 90000);
    const text = String(await fetched(id, "text-2-1.vtt"));
    assert.equal(/Fine/.test(text), name === "fine");
    assert.ok(process.memoryUsage().rss - before < 2e8);
  }
});

test("a transport stream is looked into with a few small reads", async () => {
  // Ten minutes at 30 Mbit/s, with a keyframe each second.
  ffmpeg(
    ..."-f lavfi -i testsrc2=s=1280x720:r=24:d=20,noise=alls=60:allf=t".split(
      " ",
    ),
    ...tone(20),
    ..."-c:v libx264 -preset ultrafast -g 24 -sc_threshold 0 -b:v 30M".split(
      " ",
    ),
    ..."-minrate 30M -maxrate 30M -bufsize 30M -c:a ac3".split(" "),
    base + "/short.ts",
  );
  ffmpeg(
    ...["-stream_loop", "29", "-i", base + "/short.ts", "-map", "0"],
    ...["-c", "copy", at("long.ts")],
  );
  const { size } = statSync(at("long.ts")),
    id = add("long.ts");
  const io = () =>
    Number(/rchar: (\d+)/.exec(readFileSync("/proc/self/io", "utf8"))![1]);
  const before = io();
  assert.ok((await streams(id)).rewrap);
  const read = io() - before;
  assert.ok(read < 1e8, `${read} of ${size}`);
  // A cut in the middle costs its own segment and little more.
  const list = await listed(id, "video"),
    file = await open(at("long.ts")),
    reader = Object.getPrototypeOf(file),
    real = reader.read;
  await file.close();
  let cost = 0;
  reader.read = async function (...args: unknown[]) {
    const done = await real.apply(this, args);
    cost += done.bytesRead;
    return done;
  };
  const made = await fetched(id, list[50].name);
  reader.read = real;
  console.log(
    "looked into",
    read,
    "of",
    size,
    "and cut",
    made.length,
    "for",
    cost,
  );
  assert.ok(cost < made.length * 1.5 + 2e7, String(cost));
  rmSync(at("long.ts"));
});

test("looking ahead waits for whoever is watching", async () => {
  ffmpeg("-i", at("whole.ts"), "-c", "copy", at("ahead.ts"));
  const id = add("ahead.ts"),
    hash = one("SELECT hash FROM locations WHERE path='ahead.ts'")!.hash;
  const seen = () => one("SELECT hash FROM streams WHERE hash=?", hash);
  shared.served = 0;
  prepareLibrary();
  await delay(40);
  // Someone starts a film while it is under way.
  shared.served = Date.now();
  await delay(1500);
  assert.ok(!seen());
  // Whoever asks for that file does not wait behind it.
  const began = Date.now();
  await streams(id);
  assert.ok(Date.now() - began < 5000);
  assert.ok(seen());
});

test("a clock that wraps plays through", async () => {
  ffmpeg(
    ...["-i", at("whole.ts"), "-c", "copy", "-output_ts_offset", "95425"],
    at("wrap.ts"),
  );
  const id = add("wrap.ts");
  const video = await unbroken(id, "video", 90000);
  assert.ok(Math.abs(video.end - 40) < 0.1, String(video.end));
  assert.equal(
    video.found.reduce((n, f) => n + f.count, 0),
    960,
  );
  await unbroken(id, "audio-1", 48000);
});

test("half a segment from ffmpeg is never served or kept", async () => {
  const id = Number(
    one("SELECT rowid AS id FROM locations WHERE path='whole.ts'")?.id ??
      add("whole.ts"),
  );
  await streams(id);
  const last = (await listed(id, "video")).at(-1)!.name,
    whole = await fetched(id, last);
  await forget();
  // An ffmpeg that ends early, as one does that is out of memory.
  const real = execFileSync("which", ["ffmpeg"]).toString().trim(),
    path = process.env.PATH;
  mkdirSync(base + "/bin");
  writeFileSync(
    base + "/bin/ffmpeg",
    `#!/bin/sh\n"${real}" "$@" | { head -c ${Math.round(whole.length * 1.3)}; cat > /dev/null; }\nexit 1\n`,
    { mode: 0o755 },
  );
  process.env.PATH = base + "/bin:" + path;
  try {
    await assert.rejects(fetched(id, last));
    assert.equal(shared.kept.size, 0);
  } finally {
    process.env.PATH = path;
  }
  assert.deepEqual(await fetched(id, last), whole);
});

test("big segments do not fill the memory", async () => {
  ffmpeg(
    ..."-f lavfi -i nullsrc=s=1280x720:r=24:d=40,geq=random(1)*255:128:128".split(
      " ",
    ),
    ..."-c:v libx264 -preset ultrafast -g 240 -keyint_min 240".split(" "),
    ..."-sc_threshold 0 -b:v 80M -minrate 80M -maxrate 80M -bufsize 80M".split(
      " ",
    ),
    at("fat.mkv"),
  );
  const id = add("fat.mkv");
  const list = await listed(id, "video");
  assert.equal(list.length, 4);
  globalThis.gc?.();
  const before = process.memoryUsage().rss;
  let peak = before;
  const watch = setInterval(
    () => (peak = Math.max(peak, process.memoryUsage().rss)),
    5,
  );
  await Promise.all(
    list.map(async ({ name }, i) => {
      const r = await serve(id, name, null, "v" + i, never);
      const { file, size } = r!.body as Exclude<
        NonNullable<typeof r>["body"],
        string | Buffer
      >;
      assert.ok(size > 5e7, String(size));
      await file.close();
    }),
  );
  clearInterval(watch);
  console.log("memory for four", Math.round((peak - before) / 1e6), "MB");
  assert.ok(peak - before < 3e8, String(peak - before));
  const kept = [...shared.kept.values()].reduce((n, k) => n + k.size, 0);
  assert.ok(kept <= limits.cache);
  rmSync(at("fat.mkv"));
});

test("AAC in a transport stream plays, beside others and alone", async () => {
  ffmpeg(
    ...[...picture(20), ...tone(20), ...tone(20), "-map", "0", "-map", "1"],
    ...["-map", "2", ...h264, "-c:a:0", "ac3", "-c:a:1", "aac", at("two.ts")],
  );
  ffmpeg(...picture(20), ...tone(20), ...h264, "-c:a", "aac", at("aac.ts"));
  const two = add("two.ts"),
    alone = add("aac.ts");
  const ask = (t: string) => !/ac-3|webm/.test(t);
  assert.deepEqual(await plan(await streams(two), "ts", ask), {
    mode: "rewrap",
    audio: [2],
  });
  for (const [id, track] of [
    [two, 2],
    [alone, 1],
  ] as const) {
    await unbroken(id, "audio-" + track, 48000);
    const pieces = [await fetched(id, `audio-${track}.mp4`)];
    for (const { name } of await listed(id, "audio-" + track))
      pieces.push(await fetched(id, name));
    writeFileSync(base + "/sound.mp4", Buffer.concat(pieces));
    const hashes = (path: string, map: string, ...args: string[]) =>
      ffmpeg(
        ...["-i", path, "-map", map, "-c", "copy", ...args],
        ...["-f", "framehash", "-"],
      )
        .toString()
        .split("\n")
        .filter((l) => l && !l.startsWith("#"))
        .map((l) => l.split(",")[5].trim());
    const made = hashes(base + "/sound.mp4", "0:0"),
      all = hashes(
        ...([at(id === two ? "two.ts" : "aac.ts"), "0:" + track] as const),
        ...["-bsf:a", "aac_adtstoasc"],
      );
    const from = all.indexOf(made[0]);
    assert.ok(from >= 0 && from < 4);
    assert.deepEqual(made, all.slice(from));
  }
});

test("sound that ends early goes on as silence", async () => {
  for (const codec of ["ac3", "eac3", "aac"]) {
    ffmpeg(
      ...[...picture(40), ...tone(12), ...h264, "-c:a", codec],
      at(codec + "-short.mkv"),
    );
    const id = add(codec + "-short.mkv");
    const { end } = await unbroken(id, "audio-1", 48000);
    assert.ok(Math.abs(end - 40) < 0.1, String(end));
    const pieces = [await fetched(id, "audio-1.mp4")];
    for (const { name } of await listed(id, "audio-1"))
      pieces.push(await fetched(id, name));
    writeFileSync(base + "/sound.mp4", Buffer.concat(pieces));
    const loud = execFileSync("bash", [
      "-c",
      `ffmpeg -v info -xerror -ss 14 -i ${base}/sound.mp4 -af volumedetect -f null - 2>&1`,
    ]).toString();
    assert.match(loud, /max_volume: -(9\d|inf|1\d\d)/);
  }
});

test("a line that came up before is in the next segments too", async () => {
  writeFileSync(
    base + "/long.srt",
    "1\n00:00:05,000 --> 00:00:20,000\nLong line\n\n",
  );
  ffmpeg(
    ...["-i", at("base.mkv"), "-i", base + "/long.srt", "-map", "0"],
    ...["-map", "1", "-c", "copy", "-c:s", "srt", at("line.mkv")],
  );
  const id = add("line.mkv");
  let time = 0;
  for (const { name, length } of await listed(id, "text-2")) {
    const shown = time < 20 && time + length > 5;
    const text = String(await fetched(id, name));
    assert.equal(text.split("Long line").length - 1, shown ? 1 : 0, name);
    time += length;
  }
});

test("hvc1 has its parameter sets in the header and nowhere else", async () => {
  ffmpeg(
    ...[...picture(10), "-c:v", "libx265", "-x265-params"],
    ...["log-level=error:keyint=48:repeat-headers=1", at("repeat.mkv")],
  );
  const id = add("repeat.mkv");
  const head = await fetched(id, "video.mp4"),
    c = head.subarray(head.indexOf("hvcC") + 4);
  let i = 23;
  for (let n = c[22]; n; n--) {
    if ((c[i] & 63) < 35) assert.ok(c[i] & 0x80, "complete");
    let count = c.readUInt16BE(i + 1);
    for (i += 3; count; count--) i += 2 + c.readUInt16BE(i);
  }
  const pieces = [head];
  for (const { name } of await listed(id, "video")) {
    const s = await fetched(id, name);
    pieces.push(s);
    for (let at = s.indexOf("mdat") + 4; at < s.length;) {
      const type = (s[at + 4] >> 1) & 63;
      assert.ok(type < 32 || type > 34, `${name} has ${type}`);
      at += 4 + s.readUInt32BE(at);
    }
  }
  writeFileSync(base + "/h.mp4", Buffer.concat(pieces));
  const shown = (path: string) =>
    ffmpeg(
      ...["-i", path, "-map", "0:v", "-fps_mode", "passthrough"],
      ...["-f", "framehash", "-"],
    )
      .toString()
      .split("\n")
      .filter((l) => l && !l.startsWith("#"))
      .map((l) => l.split(",").pop());
  assert.deepEqual(shown(base + "/h.mp4"), shown(at("repeat.mkv")));
});
