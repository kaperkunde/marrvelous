import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  mkdir,
  open,
  readFile,
  rm,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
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
  pace,
  Source,
  unreadable,
  type Frame,
  type Key,
  type MkvTrack,
} from "./matroska";
import { safe } from "./media";
import { Aac, cutAt, indexTs, since, unwrapped, type Ts } from "./mpegts";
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
  /** Bytes a second that looking into files ahead may read. */
  ahead: 20 * 2 ** 20,
};
/** Raise when what is saved per file changes. */
const version = 2;
const second = 1e9,
  /** Segments end at the last keyframe within this time, as Apple advises. */
  target = 6 * second,
  /** Past these a segment is too much to keep. */
  longest = 120 * second,
  largest = 2 ** 29;

type Part = {
  /** The stream's number in the file, as ffprobe counts. */
  id: number;
  name: string;
  header: string;
  scale: number;
  frame: number;
  /** AAC in a transport stream: the packets it is in. */
  adts?: number;
  /** A frame of silence, for where the sound stops. Or else its first frame. */
  quiet?: string;
  silent?: boolean;
  /** When its first frame plays, which the others line up with. */
  phase: number;
  track: MkvTrack;
};
type Text = { id: number; name: string; ass: boolean; track: MkvTrack };
type Layout = {
  size: number;
  kind: "mkv" | "ts";
  timescale: number;
  /** For a transport stream, whose points are wishes: cutAt finds the real. */
  ts?: Ts;
  /** What its clock is moved by, in case that wraps. */
  base?: number;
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
  kept: Map<string, { dir: string; size: number; used: number }>;
  preparing: Map<string, { done: Promise<void>; urgent: boolean }>;
  cuts: Map<string, Key>;
  lines: Map<string, Promise<Frame[]>>;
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
  cuts: new Map(),
  lines: new Map(),
  failed: new Set(),
  processes: new Set(),
  served: 0,
  background: false,
});
const folder = join(state, "segments");
/** Something is being watched, so other reading waits. */
export const watching = () => void (shared.served = Date.now());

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
  await pace.getStore()?.(2 ** 23);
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
/**
 * One frame of silence like the frames of a track. Sound that ends before the
 * picture goes on with it, as players expect sound in every segment.
 */
async function silence(s: Row) {
  const raw = { ac3: "ac3", eac3: "eac3", aac: "adts" }[String(s.codec_name)];
  if (!raw || !s.channel_layout || /^HE/.test(s.profile ?? "")) return {};
  try {
    const made = await tool("ffmpeg", [
      ...["-v", "error", "-nostdin", "-f", "lavfi", "-i"],
      `anullsrc=r=${Number(s.sample_rate)}:cl=${s.channel_layout}`,
      ...["-c:a", s.codec_name, "-frames:a", "4"],
      ...(raw !== "adts" && s.bit_rate ? ["-b:a", String(s.bit_rate)] : []),
      ...["-f", raw, "pipe:1"],
    ]);
    const frames: Buffer[] = [];
    for (let at = 0; at + 7 < made.length;) {
      const size =
        raw === "adts"
          ? ((made[at + 3] & 3) << 11) |
            (made[at + 4] << 3) |
            (made[at + 5] >> 5)
          : made.length / 4;
      if (!Number.isInteger(size) || size < 8) return {};
      frames.push(made.subarray(at + (raw === "adts" ? 7 : 0), at + size));
      at += size;
    }
    const last = frames.at(-1);
    return last ? { quiet: last.toString("base64"), silent: true } : {};
  } catch {
    return {}; // More channels than the encoder knows.
  }
}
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
    const adts =
      facts.container === "mpegts" && s.codec_name === "aac"
        ? Number(s.id)
        : undefined;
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
        ...(await silence(s)),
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
    const layout: Layout =
      kind === "mkv"
        ? await layoutMkv(file, facts.size, { parts, video, audio, subtitles })
        : await layoutTs(file, facts.size, parts);
    if (!layout.ts)
      layout.points = spaced(layout.points, layout.end, layout.size);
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
  const head = new FileSource(
    ...([file, mkv.clusters, 1 << 16, undefined] as const),
    mkv.clusters + 2 ** 28,
  );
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
  need(size - points[points.length - 1][1] < largest, unreadable);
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
  const ts = await indexTs(file, size, (target / second) * 90000);
  const wraps = ts.start + ts.last + 20 * 90000 >= 2 ** 33,
    base = wraps ? 10 * 90000 : ts.start;
  let number = 0;
  const parts = found.map((p, i) => ({
    ...{ ...p, phase: 0 },
    // ffmpeg numbers what it passes on. AAC goes past it.
    track: {
      number: p.adts === undefined ? ++number : 1000 + i,
      ...{ type: i ? 2 : 1, frame: p.frame },
    },
  }));
  need(ts.gap * second < longest * 90000, unreadable);
  const points: Key[] = [];
  for (let t = 0; !t || t < ts.last - ts.step / 3; t += ts.step)
    points.push([clockTime(base + t), 0]);
  return {
    ...{ size, kind: "ts", timescale: 1e6, ts, base },
    origin: clockTime(base),
    end: clockTime(base + ts.last) + parts[0].frame,
    ...{ points, parts, texts: [] },
  };
}
const clockTime = (ticks: number) => (ticks / 90000) * second;
/** Where a segment starts. Looked up in a transport stream, and kept. */
async function startOf(
  layout: Layout,
  file: FileHandle,
  hash: string,
  n: number,
  signal: AbortSignal,
): Promise<Key> {
  const { ts, base = 0, points, size } = layout;
  if (!ts) return points[n];
  const key = hash + "-" + n,
    known = shared.cuts.get(key);
  if (known) return known;
  const [t, pos] = await cutAt(file, ts, size, n * ts.step, signal);
  const cut: Key = [clockTime(base + t), pos];
  shared.cuts.set(key, cut);
  trim(shared.cuts, 5000);
  return cut;
}
/** Keeps the newest entries. */
function trim(map: Map<string, unknown>, most: number) {
  for (const key of map.keys()) {
    if (map.size <= most) return;
    map.delete(key);
  }
}
/** Keeps the keyframes that segments start at. */
function spaced(keys: Key[], end: number, size: number) {
  const points = [keys[0]];
  for (let i = 1; i < keys.length; i++) {
    const from = points[points.length - 1][0],
      after = keys[i + 1]?.[0] ?? end;
    if (after - from > target + 1e6 && keys[i][0] > from) points.push(keys[i]);
  }
  for (let i = 0; i < points.length; i++) {
    const [time, pos] = points[i],
      [until, stop] = points[i + 1] ?? [end, size];
    need(
      until > time &&
        until - time < longest &&
        stop >= pos &&
        stop - pos < largest,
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
    const from = layout.ts?.first ?? layout.points[0][1];
    for await (const f of stretch(layout, file, from, stop.signal)) {
      const t = open.get(f.track);
      if (t) {
        t.part.quiet ??= f.data.toString("base64");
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
async function prepare(opened: NonNullable<Opened>, ahead = false) {
  const { hash, path, file, facts } = opened;
  const known = one(
    "SELECT info,layout FROM streams WHERE hash=? AND version=?",
    ...[hash, version],
  );
  if (!known) {
    let job = shared.preparing.get(hash);
    if (!job) {
      const made = { done: Promise.resolve(), urgent: !ahead };
      made.done = pace
        .run(slowly(made), async () => {
          const { info, layout } = await examine(path, file, facts);
          run(
            "INSERT OR REPLACE INTO streams VALUES(?,?,?,?)",
            ...[hash, version, JSON.stringify(info)],
            layout ? JSON.stringify(layout) : null,
          );
        })
        .finally(() => shared.preparing.delete(hash));
      shared.preparing.set(hash, (job = made));
    }
    // Someone is waiting for it now.
    if (!ahead) job.urgent = true;
    try {
      await job.done;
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
/** Waits while something plays, and reads at a walking pace. */
const slowly = (job: { urgent: boolean }) => async (bytes: number) => {
  const until = Date.now() + (bytes / limits.ahead) * 1000;
  while (
    !job.urgent &&
    (Date.now() < until || Date.now() - shared.served < 60000)
  )
    await new Promise((go) =>
      setTimeout(go, Math.min(500, Math.max(1, until - Date.now()))),
    );
};
type Opened = Awaited<ReturnType<typeof openVersion>>;
/** What the browser needs to choose how to play a version. */
export async function streams(id: number, ahead = false): Promise<Streams> {
  const opened = await openVersion(id);
  need(opened, "Unknown version.");
  try {
    return browserInfo((await prepare(opened, ahead)).info);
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
        await streams(row.id, true).catch(() => shared.failed.add(row.hash));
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
/** The frames from a position on, in file order. */
async function* stretch(
  layout: Layout,
  file: FileHandle,
  from: number,
  signal: AbortSignal,
): AsyncGenerator<Frame> {
  const { ts, parts, base = 0 } = layout;
  if (!ts) {
    const src = new FileSource(file, from, 1 << 20, signal),
      tracks = parts.map((p) => p.track);
    return yield* frames(src, tracks, layout.timescale);
  }
  // Transport stream: ffmpeg gets only this stretch, never the file itself.
  const passed = parts.filter((p) => p.adts === undefined);
  const child = spawn(
    "ffmpeg",
    [
      ...["-v", "error", "-protocol_whitelist", "pipe", "-copyts"],
      ...["-f", "mpegts", "-i", "pipe:0"],
      ...passed.flatMap((p) => ["-map", "0:" + p.id]),
      ...["-c", "copy", "-f", "matroska", "-cluster_time_limit", "500"],
      ...["-flush_packets", "1", "pipe:1"],
    ],
    { stdio: ["pipe", "pipe", "ignore"] },
  );
  const over = new Promise<boolean>((done) => {
    child.once("exit", (code) => done(code === 0));
    child.once("error", () => done(false));
  });
  const kill = () => child.kill("SIGKILL");
  signal.addEventListener("abort", kill, { once: true });
  if (child.pid) shared.processes.add(child.pid);
  let problem: unknown;
  const beside: Frame[] = [];
  const aac = parts
    .filter((p) => p.adts !== undefined)
    .map(
      (p) =>
        new Aac(p.adts!, p.track.number, p.frame, (clock) =>
          clockTime(since(clock, ts.start) + base),
        ),
    );
  // Sound can come a little before the picture it belongs to. Packets are 188
  // or 192 bytes, and this is a whole number of both.
  const piece = 9024 * 50;
  async function* bytes() {
    yield Buffer.from(ts!.tables, "base64");
    const src = new FileSource(
      file,
      Math.max(ts!.first, from - piece * 2),
      piece,
      signal,
    );
    try {
      while (await src.has(1)) {
        const left = (await src.peek(piece)).length;
        const part = (await src.take(Math.min(left, piece)))!;
        for (const a of aac) beside.push(...a.push(part, ts!.unit));
        yield base === ts!.start ? part : unwrapped(part, ts!, base);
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
  try {
    const src = new Output(child.stdout[Symbol.asyncIterator]());
    for await (const f of frames(
      ...([src, passed.map((p) => p.track), layout.timescale] as const),
    )) {
      yield* beside.splice(0);
      yield f;
    }
    await feed;
    yield* beside.splice(0);
    // What ffmpeg left half done must not pass for the end of the film.
    const whole = await over;
    if (problem) throw problem;
    signal.throwIfAborted();
    if (!whole) throw Error("ffmpeg stopped early.");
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
/** Writes in pieces, so that no more than one is in memory. */
class Spool {
  size = 0;
  private parts: Buffer[] = [];
  private held = 0;
  constructor(private file: FileHandle) {}
  async add(data: Buffer) {
    this.parts.push(data);
    this.held += data.length;
    this.size += data.length;
    if (this.held >= 1 << 20) await this.flush();
  }
  async flush() {
    const data = Buffer.concat(this.parts);
    this.parts = [];
    this.held = 0;
    if (data.length) await onDisk(this.file.appendFile(data));
  }
}
/** Trouble with our own folder is not trouble with the film's drive. */
async function onDisk<T>(work: Promise<T>) {
  try {
    return await work;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOSPC")
      throw new Problem("Marrvelous is out of space.");
    throw Error("Could not keep a segment.", { cause: e });
  }
}
/**
 * Writes the tracks of one segment to a folder, each as a head and a body, and
 * returns their size. Damage in the file costs frames, not the segment.
 */
export async function makeSegment(
  layout: Layout,
  file: FileHandle,
  hash: string,
  n: number,
  dir: string,
  signal: AbortSignal,
) {
  const { points, parts, origin } = layout,
    last = n === points.length - 1;
  const [start, from] = await startOf(layout, file, hash, n, signal);
  const [until] = last
    ? [Infinity]
    : await startOf(layout, file, hash, n + 1, signal);
  const [picture, ...sounds] = parts,
    near = Math.min(2e7, picture.frame / 2);
  type Shot = Pick<Frame, "time" | "key"> & { size: number };
  const shots: Shot[] = [],
    heard = new Map(sounds.map((p) => [p.track.number, [] as Frame[]])),
    first = new Map<number, number>(),
    done = new Set<number>();
  let begun = false,
    ended = false,
    after = Infinity,
    memory = 0;
  const tidied = mp4.withoutRepeats(Buffer.from(picture.header, "base64"));
  const body = await onDisk(open(join(dir, "video.body"), "wx", 0o600));
  try {
    const spool = new Spool(body);
    const shoot = async (f: Frame, time = f.time) => {
      const data = f.key && tidied ? tidied(f.data) : f.data;
      shots.push({ time, key: f.key, size: data.length });
      await spool.add(data);
      need(spool.size < largest, unreadable);
    };
    for await (const f of stretch(layout, file, from, signal)) {
      if (f.track === picture.track.number) {
        if (done.has(f.track)) continue;
        begun ||= f.time >= start - near;
        if (!begun) continue;
        ended ||= f.time >= until - near;
        if (!ended) {
          // Without the first keyframe these are all there is before it.
          if (f.time >= origin) await shoot(f);
          continue;
        }
        // Pictures shown before the next keyframe can come after it.
        after = Math.min(after, f.time);
        // Nothing of its own: the next keyframe stands in.
        if (!shots.length && f.key) await shoot(f, start);
        if (shots.length && f.time > until + near) done.add(f.track);
      } else if (heard.has(f.track)) {
        if (!first.has(f.track)) first.set(f.track, f.time);
        if (f.time >= until) done.add(f.track);
        else if (f.time >= start) {
          memory += f.data.length;
          need(memory < 2 ** 26, unreadable);
          // A copy, or it would hold on to all that was read with it.
          heard.get(f.track)!.push({ ...f, data: Buffer.from(f.data) });
        }
      } else if (f.time > until + 2 * second && shots.length) break;
      if (done.size === parts.length) break;
    }
    need(shots.length, unreadable);
    await spool.flush();
  } finally {
    await body.close();
  }
  // In some files sound runs ahead of the picture, into the stretch before.
  const late = sounds.filter((p) => {
    const gap = (first.get(p.track.number) ?? Infinity) - start;
    return gap > 1.5 * p.frame + 2e6 && gap < 3 * second;
  });
  if (n && late.length && !layout.ts) {
    const src = new FileSource(
      ...([file, points[n - 1][1], 1 << 15, signal, from] as const),
    );
    const tracks = late.map((p) => p.track),
      early = new Map(tracks.map((t) => [t.number, [] as Frame[]]));
    for await (const f of frames(src, tracks, layout.timescale))
      if (f.track && f.time >= start && f.time < until)
        early.get(f.track)!.push({ ...f, data: Buffer.from(f.data) });
    for (const [track, found] of early) heard.get(track)!.unshift(...found);
  }
  let size = 0;
  const write = async (name: string, head: Buffer, body?: Buffer) => {
    size += head.length + (body?.length ?? 0);
    const options = { signal, mode: 0o600 };
    await onDisk(writeFile(join(dir, name + ".head"), head, options));
    if (body) await onDisk(writeFile(join(dir, name + ".body"), body, options));
  };
  {
    const tick = (t: number) =>
      Math.round(((t - origin) / second) * picture.scale);
    // Shown in order, each picture is decoded as the one before it ends.
    const order = shots.map((f) => tick(f.time)).sort((a, b) => a - b);
    // Where the first ones are lost, the next has to fill in.
    order[0] = Math.min(order[0], tick(start));
    const stop = Math.max(
      tick(last ? layout.end : Math.min(after, until)),
      order[order.length - 1] + 1,
    );
    size += shots.reduce((sum, f) => sum + f.size, 0);
    await write(
      "video",
      mp4.segmentHead(
        n + 1,
        order[0],
        shots.map((f, i) => ({
          size: f.size,
          length: (order[i + 1] ?? stop) - order[i],
          key: f.key,
          offset: tick(f.time) - order[i],
        })),
      ),
    );
  }
  for (const p of sounds) {
    const { at, data } = filled(
      joined(heard.get(p.track.number)!, p),
      ...([p, origin, start, last ? layout.end : until, last] as const),
    );
    await write(
      p.name,
      mp4.segmentHead(
        n + 1,
        at[0],
        data.map((d, i) => ({
          size: d.length,
          length: Math.max(0, at[i + 1] - at[i]),
          ...{ key: true, offset: 0 },
        })),
      ),
      Buffer.concat(data),
    );
  }
  return size;
}
/**
 * The sound of one segment and when each frame starts, with one more time for
 * the end. Silence goes where there is none, so that no segment is empty.
 */
function filled(
  found: Frame[],
  p: Part,
  origin: number,
  start: number,
  until: number,
  last: boolean,
) {
  const tick = (t: number) =>
    Math.max(0, Math.round(((t - origin) / second) * p.scale));
  const units = Math.round((p.frame / second) * p.scale),
    quiet = Buffer.from(p.quiet ?? "", "base64");
  // Times in whole milliseconds are put back in step.
  const even = (t: number) => {
    const step = p.frame && Math.round((t - p.phase) / p.frame),
      near = p.phase + step * p.frame;
    return p.frame && Math.abs(near - t) < 1.1e6 ? near : t;
  };
  const at: number[] = [],
    data: Buffer[] = [];
  let next = tick(start);
  const fill = (to: number, slack = 1.5) => {
    // A few missing frames at the end are how most films end.
    if (!p.silent || !units || to - next < units * slack) return;
    for (; to - next >= units * 1.5; next += units) {
      at.push(next);
      data.push(quiet);
    }
  };
  for (const f of found) {
    const time = tick(even(f.time));
    fill(time);
    at.push(time);
    data.push(f.data);
    next = time + units;
  }
  fill(tick(until), last ? 3 : 1.5);
  if (!data.length) {
    at.push(next);
    data.push(quiet);
    next = Math.max(next + 1, tick(until));
  } else if (!units) next = at[at.length - 1] + 1;
  return { at: [...at, Math.max(next, at[at.length - 1])], data };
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

/** Lines last a few seconds. None is looked for from further back. */
const longestLine = 30 * second;
/** The lines that start within a segment, read without the picture. */
function linesOf(
  opened: NonNullable<Opened>,
  layout: Layout,
  n: number,
): Promise<Frame[]> {
  const key = opened.hash + "-" + n;
  let found = shared.lines.get(key);
  if (!found) {
    found = (async () => {
      const own = await open(opened.path, "r"),
        kept: Frame[] = [];
      try {
        const src = new FileSource(
          ...([own, layout.points[n][1], 1 << 14] as const),
          AbortSignal.timeout(limits.wait),
          layout.points[n + 1]?.[1] ?? layout.size,
        );
        const tracks = layout.texts.map((t) => t.track);
        let held = 0;
        for await (const f of frames(src, tracks, layout.timescale)) {
          if (!f.track || f.data.length > 1 << 16) continue;
          if ((held += f.data.length + 100) > 1 << 21) break;
          kept.push({ ...f, data: Buffer.from(f.data) });
        }
      } finally {
        await own.close();
      }
      return kept;
    })();
    found.catch(() => shared.lines.delete(key));
    shared.lines.set(key, found);
    trim(shared.lines, 200);
  }
  return found;
}
/** What is on screen during a segment, also if it came up before. */
async function textSegment(
  opened: NonNullable<Opened>,
  layout: Layout,
  text: Text,
  n: number,
) {
  const { points, origin } = layout,
    start = points[n][0],
    until = points[n + 1]?.[0] ?? Infinity;
  let out = "";
  let m = n;
  while (m > 0 && points[m][0] > start - longestLine) m--;
  for (; m <= n; m++)
    for (const f of await linesOf(opened, layout, m))
      if (
        f.track === text.track.number &&
        f.time < until &&
        f.time + f.span > start
      )
        out += cue(f, origin, text.ass);
  return "WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:0,LOCAL:00:00:00.000\n\n" + out;
}

/* Kept segments */
async function drop(name: string) {
  const dir = shared.kept.get(name)?.dir;
  shared.kept.delete(name);
  if (dir) await rm(dir, { recursive: true, force: true });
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
      try {
        const head = await readFile(join(kept.dir, name + ".head")),
          file = await open(join(kept.dir, name + ".body"), "r");
        return { head, file, size: head.length + (await file.stat()).size };
      } catch {
        if (shared.kept.get(unit) === kept) await drop(unit);
      }
    }
    let job = shared.jobs.get(unit);
    if (!job) {
      const stop = new AbortController(),
        both = AbortSignal.any([stop.signal, AbortSignal.timeout(limits.wait)]);
      const done = turn(viewer, both, async () => {
        // Its own handle: whoever asked first may leave before it is done. And
        // its own folder: one that was given up may still be clearing its own.
        const own = await open(opened.path, "r"),
          dir = join(folder, unit + "-" + randomUUID());
        try {
          await onDisk(mkdir(dir, { recursive: true, mode: 0o700 }));
          const size = await makeSegment(
            ...([layout, own, opened.hash, n, dir, both] as const),
          );
          both.throwIfAborted();
          shared.kept.set(unit, { dir, size, used: Date.now() });
        } catch (e) {
          await rm(dir, { recursive: true, force: true });
          throw e;
        } finally {
          await own.close();
        }
        await tidy();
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
  const average = (layout.size * 8) / ((layout.end - layout.origin) / second);
  // Not known for a transport stream, so taken high.
  let peak = layout.ts ? average * 2 : 0;
  if (!layout.ts)
    layout.points.forEach(([time, pos], i) => {
      const [until, stop] = layout.points[i + 1] ?? [layout.end, layout.size];
      peak = Math.max(peak, ((stop - pos) * 8) / ((until - time) / second));
    });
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
  // Cuts in a transport stream are at the keyframe before the time listed.
  const spare =
    layout.ts && layout.ts.step % layout.ts.gap ? layout.ts.gap / 90000 : 0;
  return [
    "#EXTM3U",
    "#EXT-X-VERSION:7",
    "#EXT-X-TARGETDURATION:" +
      Math.max(1, Math.round(Math.max(...lengths) + spare)),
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

/** A finished segment. Whoever takes it closes the file. */
export type Piece = { head: Buffer; file: FileHandle; size: number };
/** Everything under /api/stream/<version>/. Nothing for an unknown name. */
export async function serve(
  id: number,
  name: string,
  wanted: string | null,
  viewer: string,
  signal: AbortSignal,
): Promise<{ type: string; body: string | Buffer | Piece } | undefined> {
  const asked =
    /^(?:main|(video|audio-\d+|text-\d+)(?:-(\d{1,6}))?)\.(m3u8|mp4|m4s|vtt)$/.exec(
      name,
    );
  if (!asked || !Number.isSafeInteger(id)) return;
  const [, track, piece, ending] = asked;
  const opened = await openVersion(id);
  if (!opened) return;
  watching();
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
    if (text)
      return {
        type: "text/vtt",
        body: await textSegment(opened, layout, text, n),
      };
    return {
      type: track === "video" ? "video/iso.segment" : "audio/mp4",
      body: await segmentFile(
        ...([opened, layout, n, track, viewer, signal] as const),
      ),
    };
  } catch (e) {
    if (unplugged(e)) throw new Problem(gone);
    throw e;
  } finally {
    await opened.file.close();
  }
}
