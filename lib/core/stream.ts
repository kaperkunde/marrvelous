import { execFile, spawn } from "node:child_process";
import { mkdir, open, rm, writeFile, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { all, need, one, Problem, run, state, type Row } from "./db";
import * as mp4 from "./fmp4";
import {
  FileSource,
  frames,
  openMkv,
  Source,
  unreadable,
  type Frame,
  type Key,
  type MkvTrack,
} from "./matroska";
import { safe } from "./media";
import { indexTs } from "./mpegts";
import type { Sound, Streams } from "./playable";
/**
 * Plays files whose container a browser can't open. The video and sound are
 * copied as they are into fMP4 segments for HLS, one segment at a time and only
 * when asked for. Matroska is read here, without a process per segment. ffmpeg
 * makes the headers, once per file, and unpacks transport streams.
 */
export const limits = {
  /** Segments being made at once. */
  viewer: 2,
  total: 4,
  /** Bytes and time that finished segments are kept. */
  cache: 512 * 2 ** 20,
  idle: 10 * 60000,
  /** Longest wait for one segment. */
  wait: 120000,
};
/** Raise when what is saved per file changes. */
const version = 1;
const second = 1e9,
  /** Segments end at the last keyframe within this time, as Apple advises. */
  target = 6 * second,
  /** Past these a segment is too much to hold in memory. */
  longest = 120 * second,
  largest = 2 ** 29;

type Part = {
  /** The stream's number in the file, as ffprobe counts. */
  id: number;
  name: string;
  header: string;
  scale: number;
  frame: number;
  adts?: boolean;
  /** When its first frame plays, which the others line up with. */
  phase: number;
  track: MkvTrack;
};
type Text = { id: number; name: string; ass: boolean; track: MkvTrack };
type Layout = {
  size: number;
  kind: "mkv" | "ts";
  timescale: number;
  /** PAT and PMT, for a transport stream. */
  tables?: string;
  origin: number;
  end: number;
  points: Key[];
  parts: Part[];
  texts: Text[];
};
type Sub = { id: number; language: string; title: string } & {
  default: boolean;
  forced: boolean;
  sdh: boolean;
};
export type Info = Streams & {
  text: Sub[];
  atmos: number[];
  supplemental?: string;
  range: string;
  fps: number;
  width: number;
  height: number;
};

// Routes may be bundled apart but have to share one set of limits.
type Job = { done: Promise<void>; waiting: number; stop: AbortController };
type Shared = {
  active: Map<string, number>;
  queue: { viewer: string; go: () => void }[];
  jobs: Map<string, Job>;
  kept: Map<string, { size: number; used: number }>;
  preparing: Map<string, Promise<void>>;
  failed: Set<string>;
  processes: Set<number>;
  ready?: Promise<unknown>;
  served: number;
  background: boolean;
};
const store = globalThis as unknown as Record<symbol, Shared | undefined>;
export const shared: Shared = (store[Symbol.for("marrvelous.stream")] ??= {
  active: new Map(),
  queue: [],
  jobs: new Map(),
  kept: new Map(),
  preparing: new Map(),
  failed: new Set(),
  processes: new Set(),
  served: 0,
  background: false,
});
const folder = join(state, "segments");

/* Turns */
function next() {
  for (let i = 0; i < shared.queue.length; i++) {
    const { viewer, go } = shared.queue[i],
      own = shared.active.get(viewer) ?? 0;
    const sum = [...shared.active.values()].reduce((a, b) => a + b, 0);
    if (sum >= limits.total) return;
    if (own >= limits.viewer) continue;
    shared.queue.splice(i--, 1);
    shared.active.set(viewer, own + 1);
    go();
  }
}
async function turn<T>(
  viewer: string,
  signal: AbortSignal,
  work: () => Promise<T>,
) {
  await new Promise<void>((go, no) => {
    signal.throwIfAborted();
    const entry = {
      viewer,
      go: () => {
        signal.removeEventListener("abort", leave);
        go();
      },
    };
    const leave = () => {
      shared.queue = shared.queue.filter((e) => e !== entry);
      no(signal.reason);
    };
    signal.addEventListener("abort", leave, { once: true });
    shared.queue.push(entry);
    next();
  });
  try {
    return await work();
  } finally {
    const left = shared.active.get(viewer)! - 1;
    if (left) shared.active.set(viewer, left);
    else shared.active.delete(viewer);
    next();
  }
}

/* Files */
const changed = "This file has changed. Scan it again.";
const gone = "Can't find this file. Check that its drive is connected.";
async function openVersion(id: number) {
  const row = one(
    "SELECT l.path,l.hash,a.facts FROM locations l JOIN assets a USING(hash) WHERE l.rowid=?",
    id,
  );
  if (!row) return;
  const facts = JSON.parse(row.facts);
  let file: FileHandle | undefined;
  try {
    const path = safe(row.path);
    file = await open(path, "r");
    const { size } = await file.stat();
    need(size === facts.size, changed);
    return { path, file, facts, hash: String(row.hash) };
  } catch (e) {
    await file?.close();
    throw new Problem((e as Error).message === changed ? changed : gone);
  }
}
/** A read that fails because the drive went away. */
const unplugged = (e: unknown) =>
  ["EIO", "ENODEV", "ENXIO", "ESTALE", "ENOENT"].includes(
    (e as NodeJS.ErrnoException)?.code ?? "",
  );

/* What is in a file */
async function tool(name: string, args: string[], signal?: AbortSignal) {
  const { stdout } = await promisify(execFile)(name, args, {
    ...{ timeout: 60000, maxBuffer: 2 ** 26, signal },
    ...{ killSignal: "SIGKILL", encoding: "buffer" },
  });
  return stdout;
}
const input = ["-protocol_whitelist", "file,pipe"];
const samples: Record<string, number> = {
  ...{ aac: 1024, ac3: 1536, eac3: 1536, mp3: 1152, opus: 960, flac: 0 },
  alac: 0,
};
const texts = ["subrip", "ass", "ssa", "webvtt"];
async function examine(path: string, file: FileHandle, facts: Row) {
  const { streams } = JSON.parse(
    String(
      await tool("ffprobe", [
        ...["-v", "error", ...input, "-show_streams", "-of", "json", path],
      ]),
    ),
  );
  const real = (streams as Row[]).filter((s) => !s.disposition?.attached_pic);
  const video = real.find((s) => s.codec_type === "video");
  need(video, "No video stream.");
  const audio = real.filter((s) => s.codec_type === "audio"),
    subtitles = real.filter((s) => s.codec_type === "subtitle");
  const dolby = video.side_data_list?.find((d: Row) => d.dv_profile);
  const profile = dolby?.dv_profile,
    compatible = dolby?.dv_bl_signal_compatibility_id;
  /** ffmpeg writes the header that describes a copied stream. */
  const header = async (s: Row, tag: string[] = []) => {
    try {
      return mp4.header(
        await tool("ffmpeg", [
          ...["-v", "error", "-nostdin", ...input, "-i", path],
          ...["-map", "0:" + s.index, "-c", "copy", "-frames", "4", ...tag],
          ...["-movflags", "empty_moov+delay_moov+default_base_moof"],
          ...["-f", "mp4", "pipe:1"],
        ]),
      );
    } catch {
      return; // Not a codec that MP4 can hold.
    }
  };
  const picture = await header(video, [
    ...(video.codec_name === "hevc" ? ["-tag:v", "hvc1"] : []),
    // Dolby Vision is announced, except the two-layer kind that only discs
    // use. Its base layer is plain HDR10.
    ...(dolby && profile !== 7 ? ["-strict", "unofficial"] : []),
    ...["-video_track_timescale", "90000"],
  ]);
  if (picture && profile === 5) mp4.nameDolby(picture);
  const codecs = picture ? mp4.codecString(picture) : null;
  const parts: Omit<Part, "track" | "phase">[] = [];
  const [num, den] = String(video.avg_frame_rate).split("/").map(Number);
  const fps = num && den ? num / den : 24;
  if (picture && codecs)
    parts.push({
      id: video.index,
      name: "video",
      header: picture.toString("base64"),
      scale: mp4.timescale(picture),
      frame: second / fps,
    });
  const sounds: Sound[] = [];
  for (const s of audio) {
    // Transport streams put a small header of their own on each AAC frame.
    const adts = facts.container === "mpegts" && s.codec_name === "aac";
    const made =
        s.codec_name in samples
          ? await header(s, adts ? ["-bsf:a", "aac_adtstoasc"] : [])
          : undefined,
      name = made ? mp4.codecString(made) : null;
    if (made && name) {
      const rate = mp4.timescale(made),
        wide = /^HE-AAC/.test(s.profile ?? "") ? 2 : 1;
      parts.push({
        id: s.index,
        name: "audio-" + s.index,
        adts,
        header: made.toString("base64"),
        scale: rate,
        frame: (samples[s.codec_name] * wide * second) / rate,
      });
    }
    const title = String(s.tags?.title ?? "");
    sounds.push({
      id: s.index,
      codec: s.codec_name ?? "unknown",
      codecs: name,
      channels: s.channels ?? 2,
      language: String(s.tags?.language ?? "und"),
      title,
      default: !!s.disposition?.default,
      comment: !!s.disposition?.comment || /comment/i.test(title),
    });
  }
  const range =
    profile === 5 || video.color_transfer === "smpte2084"
      ? "PQ"
      : video.color_transfer === "arib-std-b67"
        ? "HLG"
        : "SDR";
  const brand =
    profile === 8 && compatible === 1 && range === "PQ"
      ? "db1p"
      : profile === 8 && compatible === 4 && range === "HLG"
        ? "db4h"
        : "";
  const tag = String(video.codec_tag_string);
  const info: Info = {
    rewrap: false,
    video: {
      codec: video.codec_name,
      codecs,
      direct:
        codecs &&
        (["hev1", "dvhe"].includes(tag) ? tag + codecs.slice(4) : codecs),
    },
    audio: sounds,
    atmos: audio
      .filter((s) => s.codec_name === "eac3" && /atmos/i.test(s.profile ?? ""))
      .map((s) => s.index),
    text: [],
    ...(brand && {
      supplemental: `dvh1.08.${String(dolby.dv_level).padStart(2, "0")}/${brand}`,
    }),
    range,
    ...{ fps, width: video.width, height: video.height },
  };
  const kind = /matroska/.test(facts.container)
    ? "mkv"
    : facts.container === "mpegts"
      ? "ts"
      : undefined;
  if (!kind || !parts.length || parts[0].name !== "video") return { info };
  try {
    const layout =
      kind === "mkv"
        ? await layoutMkv(file, facts.size, { parts, video, audio, subtitles })
        : await layoutTs(file, facts.size, parts);
    layout.points = spaced(layout.points, layout.end);
    await setPhases(layout, file);
    info.rewrap = true;
    info.text = layout.texts.map(({ id }) => {
      const s = subtitles.find((s) => s.index === id)!;
      return {
        ...{ id, language: String(s.tags?.language ?? "und") },
        title: String(s.tags?.title ?? ""),
        default: !!s.disposition?.default,
        forced: !!s.disposition?.forced,
        sdh: !!s.disposition?.hearing_impaired,
      };
    });
    return { info, layout };
  } catch (e) {
    // It may still play as it is.
    if (e instanceof Problem) return { info };
    throw e;
  }
}
type Found = { parts: Omit<Part, "track" | "phase">[]; video: Row } & {
  audio: Row[];
  subtitles: Row[];
};
async function layoutMkv(file: FileHandle, size: number, found: Found) {
  const mkv = await openMkv(file);
  const at = (type: number, list: Row[], id: number) => {
    const same = mkv.tracks.filter((t) => t.type === type);
    need(same.length === list.length, unreadable);
    return same[list.findIndex((s) => s.index === id)];
  };
  const parts = found.parts
    .map((p): Part => {
      const track =
        p.name === "video"
          ? mkv.tracks.find((t) => t.type === 1)!
          : at(2, found.audio, p.id);
      // What the file says about its frames comes before what is usual.
      const units = Math.round((track.frame / second) * p.scale);
      const frame =
        p.name === "video" || !units
          ? track.frame || p.frame
          : (units * second) / p.scale;
      return { ...p, frame, phase: 0, track: { ...track, frame } };
    })
    .filter((p) => !p.track.locked && !p.track.zlib);
  need(parts[0]?.name === "video", unreadable);
  const texts_: Text[] = found.subtitles
    .filter((s) => texts.includes(s.codec_name))
    .map((s) => ({
      id: s.index,
      name: "text-" + s.index,
      ass: ["ass", "ssa"].includes(s.codec_name),
      track: at(17, found.subtitles, s.index),
    }))
    .filter((t) => !t.track.locked);
  const video = [parts[0].track];
  // The first picture that can start, and how far the last stretch goes.
  let origin = NaN,
    end = 0;
  const head = new FileSource(file, mkv.clusters, 1 << 16);
  for await (const f of frames(head, video, mkv.scale, true))
    if (f.key) {
      origin = f.time;
      break;
    }
  need(origin >= 0, unreadable);
  const points: Key[] = [
    [origin, mkv.clusters],
    ...mkv.keys.filter((k) => k[0] > origin + 5e6),
  ];
  const tail = new FileSource(file, points[points.length - 1][1], 1 << 14);
  for await (const f of frames(tail, video, mkv.scale, true))
    if (f.track) end = Math.max(end, f.time + parts[0].frame);
  return {
    ...{ size, kind: "mkv" as const, timescale: mkv.scale },
    ...{ origin, end, points, parts, texts: texts_ },
  };
}
async function layoutTs(
  file: FileHandle,
  size: number,
  found: Found["parts"],
): Promise<Layout> {
  // ffmpeg can't pass AAC on from these without a file to go back in.
  need(!found.some((p) => p.adts), unreadable);
  const ts = await indexTs(file, size, (target / second) * 90000);
  const ns = (ticks: number) => (ticks / 90000) * second;
  const parts = found.map((p, i) => ({
    ...{ ...p, phase: 0 },
    track: { number: i + 1, type: i ? 2 : 1, frame: p.frame },
  }));
  return {
    ...{ size, kind: "ts", timescale: 1e6, tables: ts.tables },
    origin: ns(ts.start),
    end: ns(ts.start + ts.last) + parts[0].frame,
    points: ts.keys.map(([t, pos]) => [ns(ts.start + t), pos]),
    ...{ parts, texts: [] },
  };
}
/** Keeps the keyframes that segments start at. */
function spaced(keys: Key[], end: number) {
  const points = [keys[0]];
  for (let i = 1; i < keys.length; i++) {
    const from = points[points.length - 1][0],
      after = keys[i + 1]?.[0] ?? end;
    if (after - from > target + 1e6 && keys[i][0] > from) points.push(keys[i]);
  }
  for (let i = 0; i < points.length; i++) {
    const [time, pos] = points[i],
      [until, stop] = points[i + 1] ?? [end, 0];
    need(
      until > time &&
        until - time < longest &&
        (!stop || (stop >= pos && stop - pos < largest)),
      unreadable,
    );
  }
  return points;
}
/**
 * Files give times in whole milliseconds. Sound frames all last the same, so
 * the first ones together tell where they really start.
 */
async function setPhases(layout: Layout, file: FileHandle) {
  const open = new Map(
    layout.parts
      .slice(1)
      .map((p) => [p.track.number, { part: p, first: 0, off: [] as number[] }]),
  );
  const stop = new AbortController();
  try {
    for await (const f of stretch(layout, file, 0, stop.signal)) {
      const t = open.get(f.track);
      if (t) {
        if (!t.off.length) t.first = f.time;
        const off = f.time - t.first - t.off.length * t.part.frame;
        if (Math.abs(off) < 2e6) t.off.push(off);
        else open.delete(f.track);
        t.part.phase =
          t.first + t.off.reduce((a, b) => a + b, 0) / t.off.length;
        if (t.off.length >= 48) open.delete(f.track);
      }
      if (!open.size || f.time > layout.origin + 5 * second) break;
    }
  } finally {
    stop.abort();
  }
}
/** Looks into a file once. What it finds is kept by content. */
async function prepare(opened: NonNullable<Opened>) {
  const { hash, path, file, facts } = opened;
  const known = one(
    "SELECT info,layout FROM streams WHERE hash=? AND version=?",
    ...[hash, version],
  );
  if (!known) {
    let busy = shared.preparing.get(hash);
    if (!busy) {
      busy = (async () => {
        const { info, layout } = await examine(path, file, facts);
        run(
          "INSERT OR REPLACE INTO streams VALUES(?,?,?,?)",
          ...[hash, version, JSON.stringify(info)],
          layout ? JSON.stringify(layout) : null,
        );
      })().finally(() => shared.preparing.delete(hash));
      shared.preparing.set(hash, busy);
    }
    try {
      await busy;
    } catch (e) {
      if (e instanceof Problem) throw e;
      throw new Problem(unplugged(e) ? gone : "This file can't be read.");
    }
  }
  const row =
    known ?? one("SELECT info,layout FROM streams WHERE hash=?", hash)!;
  return {
    info: JSON.parse(row.info) as Info,
    layout: row.layout ? (JSON.parse(row.layout) as Layout) : undefined,
  };
}
type Opened = Awaited<ReturnType<typeof openVersion>>;
/** What the browser needs to choose how to play a version. */
export async function streams(id: number): Promise<Streams> {
  const opened = await openVersion(id);
  need(opened, "Unknown version.");
  try {
    return browserInfo((await prepare(opened)).info);
  } finally {
    await opened.file.close();
  }
}
const browserInfo = ({ rewrap, video, audio }: Info): Streams => ({
  ...{ rewrap, video, audio },
});
/** The same for every file looked into so far, by content. */
export const known = () =>
  new Map(
    all("SELECT hash,info FROM streams WHERE version=?", version).map((r) => [
      String(r.hash),
      browserInfo(JSON.parse(r.info)),
    ]),
  );
/**
 * Looks into the rest of the library between films, so that Play starts at
 * once. Each file once, a few reads each. Never while something is playing.
 */
export function prepareLibrary() {
  if (shared.background) return;
  shared.background = true;
  void (async () => {
    try {
      for (;;) {
        const row = all(
          "SELECT MIN(rowid) AS id,hash FROM locations WHERE hash NOT IN (SELECT hash FROM streams WHERE version=?) GROUP BY hash",
          version,
        ).find((r) => !shared.failed.has(r.hash));
        if (!row) return;
        while (Date.now() - shared.served < 60000)
          await new Promise((go) => setTimeout(go, 10000).unref());
        await streams(row.id).catch(() => shared.failed.add(row.hash));
      }
    } catch {
      // It is done when someone presses Play instead.
    } finally {
      shared.background = false;
    }
  })();
}

/* Segments */
/** ffmpeg's output, as it comes. */
class Output extends Source {
  constructor(private chunks: AsyncIterator<Buffer>) {
    super();
  }
  protected async more() {
    const { value, done } = await this.chunks.next();
    return done ? null : (value as Buffer);
  }
}
/** The frames around one segment, in file order. */
async function* stretch(
  layout: Layout,
  file: FileHandle,
  n: number,
  signal: AbortSignal,
): AsyncGenerator<Frame> {
  const tracks = [...layout.parts, ...layout.texts].map((p) => p.track),
    from = layout.points[n][1];
  if (layout.kind === "mkv") {
    const src = new FileSource(file, from, 1 << 20, signal);
    return yield* frames(src, tracks, layout.timescale);
  }
  // Transport stream: ffmpeg gets only this stretch, never the file itself.
  const child = spawn(
    "ffmpeg",
    [
      ...["-v", "error", "-protocol_whitelist", "pipe", "-copyts"],
      ...["-f", "mpegts", "-i", "pipe:0"],
      ...layout.parts.flatMap((p) => ["-map", "0:" + p.id]),
      ...["-c", "copy", "-f", "matroska", "-cluster_time_limit", "500"],
      ...["-flush_packets", "1", "pipe:1"],
    ],
    { stdio: ["pipe", "pipe", "ignore"] },
  );
  const over = new Promise<void>((done) => {
    child.once("exit", () => done());
    child.once("error", () => done());
  });
  const kill = () => child.kill("SIGKILL");
  signal.addEventListener("abort", kill, { once: true });
  if (child.pid) shared.processes.add(child.pid);
  let problem: unknown;
  const lead = layout.tables!;
  async function* bytes() {
    yield Buffer.from(lead, "base64");
    // Sound can come a little before the picture it belongs to. Packets are
    // 188 or 192 bytes, and this is a whole number of both.
    const src = new FileSource(
      file,
      Math.max(layout.points[0][1], from - 9024 * 100),
      9024 * 100,
      signal,
    );
    try {
      while (await src.has(1)) {
        const part = (await src.take(9024 * 100)) ?? (await rest(src));
        yield part;
      }
    } catch (e) {
      problem = e;
      throw e;
    }
  }
  const feed = pipeline(
    Readable.from(bytes(), { highWaterMark: 1 }),
    child.stdin,
  ).catch(() => {});
  const wrap = (2 ** 33 / 90000) * second;
  try {
    const src = new Output(child.stdout[Symbol.asyncIterator]());
    for await (const f of frames(src, tracks, layout.timescale)) {
      const off = f.time - layout.origin;
      if (off < -wrap / 2) f.time += wrap;
      yield f;
    }
    if (problem) throw problem;
    signal.throwIfAborted();
  } finally {
    signal.removeEventListener("abort", kill);
    kill();
    child.stdout.destroy();
    child.stdin.destroy();
    await over;
    await feed;
    if (child.pid) shared.processes.delete(child.pid);
  }
}
async function rest(src: Source) {
  const parts: Buffer[] = [];
  for (let size = 1 << 19; size >= 1; size /= 2)
    for (let b; (b = await src.take(size));) parts.push(b);
  return Buffer.concat(parts);
}
type Made = Map<string, Buffer[] | string>;
export async function makeSegment(
  layout: Layout,
  file: FileHandle,
  n: number,
  signal: AbortSignal,
): Promise<Made> {
  const { points, parts, origin } = layout,
    start = points[n][0],
    last = n === points.length - 1,
    until = last ? Infinity : points[n + 1][0],
    near = 2e6;
  const [picture, ...sounds] = parts;
  const shots: Frame[] = [],
    heard = new Map(sounds.map((p) => [p.track.number, [] as Frame[]])),
    first = new Map<number, number>(),
    done = new Set<number>(),
    lines = new Map(layout.texts.map((t) => [t.track.number, [] as Frame[]]));
  let begun = false,
    ended = false,
    after = Infinity,
    size = 0;
  for await (const f of stretch(layout, file, n, signal)) {
    if (f.track === picture.track.number) {
      if (!begun) begun = f.key && Math.abs(f.time - start) < near;
      if (!begun || done.has(f.track)) continue;
      if (f.key && Math.abs(f.time - until) < near) ended = true;
      // Pictures shown before the next keyframe can come after it.
      if (ended) {
        after = Math.min(after, f.time);
        if (f.time > until + near) done.add(f.track);
      } else if (f.time >= origin) {
        shots.push(f);
        size += f.data.length;
        need(size < largest, unreadable);
      }
    } else if (heard.has(f.track)) {
      if (!first.has(f.track)) first.set(f.track, f.time);
      if (f.time >= until) done.add(f.track);
      else if (f.time >= start) heard.get(f.track)!.push(f);
    } else if (lines.has(f.track)) {
      if (f.time >= start && f.time < until) lines.get(f.track)!.push(f);
    } else if (f.time > until + 2 * second) {
      // Far enough: sound that has not come by now is not there.
      if (ended) break;
    }
    if (done.size === parts.length) break;
  }
  need(shots.length && (last || ended), unreadable);
  // In some files sound runs ahead of the picture, into the stretch before.
  const late = sounds.filter((p) => {
    const gap = (first.get(p.track.number) ?? Infinity) - start;
    return gap > 1.5 * p.frame + near && gap < 3 * second;
  });
  if (n && late.length && layout.kind === "mkv") {
    const src = new FileSource(
      file,
      points[n - 1][1],
      1 << 15,
      signal,
      points[n][1],
    );
    const tracks = late.map((p) => p.track),
      early = new Map(tracks.map((t) => [t.number, [] as Frame[]]));
    for await (const f of frames(src, tracks, layout.timescale))
      if (f.track && f.time >= start && f.time < until)
        early.get(f.track)!.push(f);
    for (const [track, found] of early) heard.get(track)!.unshift(...found);
  }
  const made: Made = new Map();
  {
    const tick = (t: number) =>
      Math.round(((t - origin) / second) * picture.scale);
    // Shown in order, each picture is decoded as the one before it ends.
    const order = shots.map((f) => tick(f.time)).sort((a, b) => a - b);
    const stop = tick(last ? layout.end : Math.min(after, until));
    made.set(
      "video.m4s",
      mp4.segment(
        n + 1,
        order[0],
        shots.map((f, i) => ({
          data: f.data,
          length: Math.max(0, (order[i + 1] ?? stop) - order[i]),
          key: f.key,
          offset: tick(f.time) - order[i],
        })),
      ),
    );
  }
  for (const p of sounds) {
    const found = joined(heard.get(p.track.number)!, p);
    const units = Math.round((p.frame / second) * p.scale);
    const ticks = found.map((f) => {
      const step = p.frame && Math.round((f.time - p.phase) / p.frame),
        even = p.phase + step * p.frame;
      const time = p.frame && Math.abs(even - f.time) < 1.1e6 ? even : f.time;
      return Math.max(0, Math.round(((time - origin) / second) * p.scale));
    });
    made.set(
      p.name + ".m4s",
      mp4.segment(
        n + 1,
        ticks[0] ?? Math.round(((start - origin) / second) * p.scale),
        found.map((f, i) => ({
          data: f.data,
          length: Math.max(
            0,
            (ticks[i + 1] ?? ticks[i] + (units || ticks[i] - ticks[i - 1])) -
              ticks[i],
          ),
          ...{ key: true, offset: 0 },
        })),
      ),
    );
  }
  for (const t of layout.texts)
    made.set(
      t.name + ".vtt",
      "WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:0,LOCAL:00:00:00.000\n\n" +
        lines
          .get(t.track.number)!
          .map((f) => cue(f, origin, t.ass))
          .join(""),
    );
  return made;
}
/** E-AC-3 above 5.1 can come in two pieces that belong in one frame. */
function joined(found: Frame[], p: Part) {
  const extra = (f: Frame) =>
    p.name !== "video" &&
    f.data.length > 5 &&
    f.data[0] === 0x0b &&
    f.data[1] === 0x77 &&
    f.data[5] >> 3 > 10 &&
    f.data[2] >> 6 === 1;
  const whole: Frame[] = [];
  for (const f of found)
    if (whole.length && extra(f)) {
      const main = whole[whole.length - 1];
      whole[whole.length - 1] = {
        ...main,
        data: Buffer.concat([main.data, f.data]),
      };
    } else whole.push(f);
  return whole;
}
function clock(ns: number) {
  const ms = Math.max(0, Math.round(ns / 1e6)),
    two = (n: number) => String(Math.floor(n)).padStart(2, "0");
  return `${two(ms / 3600000)}:${two((ms / 60000) % 60)}:${two((ms / 1000) % 60)}.${String(ms % 1000).padStart(3, "0")}`;
}
/** One line of SubRip or ASS as WebVTT. Only basic styles survive. */
export function cue(
  f: Pick<Frame, "time" | "span" | "data">,
  origin: number,
  ass: boolean,
) {
  let words = f.data.toString("utf8").replace(/\0/g, "");
  if (ass) {
    words = words.split(",").slice(8).join(",");
    if (/\{[^}]*\\p[1-9]/.test(words)) return ""; // A drawing.
    words = words.replace(/\\[Nn]/g, "\n").replace(/\\h/g, " ");
  }
  words = words
    .replace(/\{\\[^}]*\}/g, "")
    .replace(/&/g, "&amp;")
    .replace(/<(?!\/?[ibu]>)[^<>]*>/gi, "")
    .replace(/<(?!\/?[ibu]>)/gi, "&lt;")
    .replace(/\r/g, "")
    .replace(/\n\s*\n/g, "\n")
    .trim();
  const from = f.time - origin;
  return words && f.span
    ? `${clock(from)} --> ${clock(from + f.span)}\n${words}\n\n`
    : "";
}

/* Kept segments */
async function drop(name: string) {
  shared.kept.delete(name);
  await rm(join(folder, name), { recursive: true, force: true });
}
export async function tidy(now = Date.now()) {
  let size = [...shared.kept.values()].reduce((n, k) => n + k.size, 0);
  const oldest = [...shared.kept].sort((a, b) => a[1].used - b[1].used);
  for (const [i, [name, k]] of oldest.entries()) {
    const spare = size > limits.cache && i < oldest.length - 1;
    if (!spare && now - k.used < limits.idle) continue;
    size -= k.size;
    await drop(name);
  }
}
function ready() {
  // Left over from before a restart.
  return (shared.ready ??= rm(folder, { recursive: true, force: true }).then(
    () => void setInterval(() => void tidy().catch(() => {}), 60000).unref(),
  ));
}
/** Makes a segment unless it is there. Viewers of the same one share it. */
async function segmentFile(
  opened: NonNullable<Opened>,
  layout: Layout,
  n: number,
  name: string,
  viewer: string,
  signal: AbortSignal,
) {
  await ready();
  const unit = opened.hash + "-" + n;
  for (let tries = 0; tries < 2; tries++) {
    const kept = shared.kept.get(unit);
    if (kept) {
      kept.used = Date.now();
      const file = await open(join(folder, unit, name), "r").catch(() => null);
      if (file) return file;
      await drop(unit);
    }
    let job = shared.jobs.get(unit);
    if (!job) {
      const stop = new AbortController(),
        both = AbortSignal.any([stop.signal, AbortSignal.timeout(limits.wait)]);
      const done = turn(viewer, both, async () => {
        // Its own handle: whoever asked first may leave before it is done.
        const own = await open(opened.path, "r");
        try {
          const made = await makeSegment(layout, own, n, both);
          const size = [...made.values()]
            .flat()
            .reduce((sum, b) => sum + b.length, 0);
          await mkdir(join(folder, unit), { recursive: true, mode: 0o700 });
          for (const [file, data] of made)
            await writeFile(join(folder, unit, file), data, { signal: both });
          shared.kept.set(unit, { size, used: Date.now() });
          await tidy();
        } catch (e) {
          await rm(join(folder, unit), { recursive: true, force: true });
          throw e;
        } finally {
          await own.close();
        }
      }).finally(() => {
        if (shared.jobs.get(unit) === made) shared.jobs.delete(unit);
      });
      done.catch(() => {});
      const made: Job = { done, waiting: 0, stop };
      shared.jobs.set(unit, made);
      job = made;
    }
    await wait(job, unit, signal);
  }
  throw new Problem("Try again.");
}
async function wait(job: Job, unit: string, signal: AbortSignal) {
  job.waiting++;
  let leave = () => {};
  try {
    await Promise.race([
      job.done,
      new Promise((_, no) => {
        leave = () => no(signal.reason);
        if (signal.aborted) leave();
        signal.addEventListener("abort", leave, { once: true });
      }),
    ]);
  } finally {
    signal.removeEventListener("abort", leave);
    // Nobody is waiting for it any more.
    if (!--job.waiting && signal.aborted) {
      job.stop.abort();
      if (shared.jobs.get(unit) === job) shared.jobs.delete(unit);
    }
  }
}

/* Playlists */
const codes: Record<string, string> = {
  ...{ alb: "sq", arm: "hy", baq: "eu", bur: "my", chi: "zh", cze: "cs" },
  ...{ dut: "nl", fre: "fr", geo: "ka", ger: "de", gre: "el", ice: "is" },
  ...{ mac: "mk", mao: "mi", may: "ms", per: "fa", rum: "ro", slo: "sk" },
  ...{ tib: "bo", wel: "cy" },
};
function language(code: string) {
  try {
    return codes[code] ?? Intl.getCanonicalLocales(code)[0] ?? "und";
  } catch {
    return "und";
  }
}
function labels(list: { language: string; title: string }[]) {
  const names = new Intl.DisplayNames(["en"], { type: "language" }),
    used = new Set<string>();
  return list.map((t) => {
    const code = language(t.language);
    const spoken = code === "und" ? "" : (names.of(code) ?? code),
      title = t.title.replace(/["\r\n]/g, "").trim();
    const base =
      [spoken, title !== spoken && title].filter(Boolean).join(" · ") ||
      "Unknown";
    let name = base;
    for (let i = 2; used.has(name); i++) name = base + " " + i;
    used.add(name);
    return name;
  });
}
export function mainPlaylist(info: Info, layout: Layout, wanted: number[]) {
  const audio = wanted.map((id) => info.audio.find((a) => a.id === id)!);
  const lines = ["#EXTM3U", "#EXT-X-VERSION:7", "#EXT-X-INDEPENDENT-SEGMENTS"];
  const names = labels(audio);
  audio.forEach((a, i) => {
    const atmos = info.atmos.includes(a.id);
    lines.push(
      "#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=" +
        `"audio",NAME="${names[i]}",LANGUAGE="${language(a.language)}",` +
        // Only the chosen one starts by itself. The rest are in the menu.
        (i ? "DEFAULT=NO,AUTOSELECT=NO," : "DEFAULT=YES,AUTOSELECT=YES,") +
        `CHANNELS="${atmos ? "16/JOC" : a.channels}",URI="audio-${a.id}.m3u8"`,
    );
  });
  const written = labels(info.text);
  info.text.forEach((t, i) =>
    lines.push(
      "#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID=" +
        `"text",NAME="${written[i]}",LANGUAGE="${language(t.language)}",` +
        `DEFAULT=NO,AUTOSELECT=YES,FORCED=${t.forced ? "YES" : "NO"},` +
        (t.sdh
          ? 'CHARACTERISTICS="public.accessibility.transcribes-spoken-dialog,public.accessibility.describes-music-and-sound",'
          : "") +
        `URI="text-${t.id}.m3u8"`,
    ),
  );
  let peak = 0;
  layout.points.forEach(([time, pos], i) => {
    const [until, stop] = layout.points[i + 1] ?? [layout.end, layout.size];
    peak = Math.max(peak, ((stop - pos) * 8) / ((until - time) / second));
  });
  const average = (layout.size * 8) / ((layout.end - layout.origin) / second);
  const codecs = [
    info.video.codecs,
    ...new Set(audio.map((a) => a.codecs)),
  ].join(",");
  lines.push(
    `#EXT-X-STREAM-INF:BANDWIDTH=${Math.ceil(Math.max(peak, average))},` +
      `AVERAGE-BANDWIDTH=${Math.ceil(average)},CODECS="${codecs}",` +
      (info.supplemental ? `SUPPLEMENTAL-CODECS="${info.supplemental}",` : "") +
      `RESOLUTION=${info.width}x${info.height},` +
      `FRAME-RATE=${info.fps.toFixed(3)},VIDEO-RANGE=${info.range},` +
      (audio.length ? 'AUDIO="audio",' : "") +
      (info.text.length ? 'SUBTITLES="text",' : "") +
      "CLOSED-CAPTIONS=NONE",
    "video.m3u8",
  );
  return lines.join("\n") + "\n";
}
export function trackPlaylist(layout: Layout, name: string) {
  const { points, end } = layout;
  const lengths = points.map(
    ([time], i) => ((points[i + 1]?.[0] ?? end) - time) / second,
  );
  const text = name.startsWith("text");
  return [
    "#EXTM3U",
    "#EXT-X-VERSION:7",
    "#EXT-X-TARGETDURATION:" + Math.max(1, Math.round(Math.max(...lengths))),
    "#EXT-X-PLAYLIST-TYPE:VOD",
    "#EXT-X-INDEPENDENT-SEGMENTS",
    ...(text ? [] : [`#EXT-X-MAP:URI="${name}.mp4"`]),
    ...lengths.flatMap((length, i) => [
      `#EXTINF:${length.toFixed(6)},`,
      `${name}-${i}.${text ? "vtt" : "m4s"}`,
    ]),
    "#EXT-X-ENDLIST",
    "",
  ].join("\n");
}

/** Everything under /api/stream/<version>/. Nothing for an unknown name. */
export async function serve(
  id: number,
  name: string,
  wanted: string | null,
  viewer: string,
  signal: AbortSignal,
): Promise<{ type: string; body: string | Buffer | FileHandle } | undefined> {
  const asked =
    /^(?:main|(video|audio-\d+|text-\d+)(?:-(\d{1,6}))?)\.(m3u8|mp4|m4s|vtt)$/.exec(
      name,
    );
  if (!asked || !Number.isSafeInteger(id)) return;
  const [, track, piece, ending] = asked;
  const opened = await openVersion(id);
  if (!opened) return;
  shared.served = Date.now();
  try {
    const { info, layout } = await prepare(opened);
    need(layout, "This device can't open this file.");
    const playlist = "application/vnd.apple.mpegurl";
    if (!track) {
      if (ending !== "m3u8") return;
      const can = layout.parts.slice(1).map((p) => p.id);
      const ids = wanted
        ? [...new Set(wanted.split(",").map(Number))].filter((n) =>
            can.includes(n),
          )
        : can;
      return { type: playlist, body: mainPlaylist(info, layout, ids) };
    }
    const part = layout.parts.find((p) => p.name === track),
      text = layout.texts.find((t) => t.name === track);
    if (!part && !text) return;
    if (piece === undefined) {
      if (ending === "m3u8")
        return { type: playlist, body: trackPlaylist(layout, track) };
      if (ending !== "mp4" || !part) return;
      return {
        type: track === "video" ? "video/mp4" : "audio/mp4",
        body: Buffer.from(part.header, "base64"),
      };
    }
    const n = Number(piece);
    if (ending !== (text ? "vtt" : "m4s") || n >= layout.points.length) return;
    return {
      type: text
        ? "text/vtt"
        : track === "video"
          ? "video/iso.segment"
          : "audio/mp4",
      body: await segmentFile(
        ...([opened, layout, n, `${track}.${ending}`] as const),
        ...([viewer, signal] as const),
      ),
    };
  } catch (e) {
    if (unplugged(e)) throw new Problem(gone);
    throw e;
  } finally {
    await opened.file.close();
  }
}
