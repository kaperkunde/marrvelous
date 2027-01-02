import type { FileHandle } from "node:fs/promises";
import { need } from "./db";
import { FileSource, unreadable, type Frame, type Key } from "./matroska";
/**
 * Transport streams have no index, and a keyframe can only be found by reading
 * up to it. So a look at a few places tells how far apart keyframes are, and
 * the real cuts are found one by one, as they are played.
 */
const wrap = 2 ** 33,
  second = 90000;
/** Times start anywhere and wrap after 26 hours. Half of that is enough. */
export const since = (time: number, start: number) =>
  ((((time - start + wrap / 2) % wrap) + wrap) % wrap) - wrap / 2;

export type Ts = {
  /** Packets of 188 bytes, or of 192 with 4 in front. */
  unit: number;
  video: number;
  hevc: boolean;
  /** PAT and PMT, to put before any stretch. */
  tables: string;
  /** The first keyframe: its position and its own clock. */
  first: number;
  start: number;
  /** The last picture, from there on, and the widest keyframe distance seen. */
  last: number;
  gap: number;
  /** How far apart cuts are. On keyframes, if those come evenly. */
  step: number;
};
type Pictures = Pick<Ts, "unit" | "video" | "hevc">;

/** One packet: which stream it is of, and what it carries. */
function read(raw: Buffer) {
  const p = raw.length === 192 ? raw.subarray(4) : raw;
  const skip = p[3] & 0x20 ? 5 + p[4] : 4;
  return {
    pid: ((p[1] & 31) << 8) | p[2],
    first: !!(p[1] & 64),
    data: p[3] & 16 ? p.subarray(skip) : p.subarray(188),
  };
}
async function* packets(
  file: FileHandle,
  unit: number,
  from: number,
  limit: number,
  signal?: AbortSignal,
  chunk = 1 << 18,
) {
  const lead = unit - 188,
    start = Math.floor(from / unit) * unit,
    end = Math.floor(from + limit),
    src = new FileSource(file, start, chunk, signal, end);
  for (;;) {
    const b = await src.peek(unit);
    if (b.length < unit) return;
    if (b[lead] !== 0x47) {
      // Damaged. Packets go on where several begin in step.
      const ahead = await src.peek(unit * 5);
      let i = 1;
      const good = () =>
        [0, 1, 2, 3].every((k) => ahead[i + lead + k * unit] === 0x47);
      while (i < unit && !good()) i++;
      await src.skip(i);
      continue;
    }
    const pos = src.pos;
    yield { pos, ...read((await src.take(unit))!) };
  }
}
/** The time in the header of a picture or sound packet, if it has one. */
function stamp(b: Buffer) {
  if (b.length < 14 || b[0] || b[1] || b[2] !== 1 || !(b[7] & 0x80)) return;
  return clock(b, 9);
}
const clock = (b: Buffer, at: number) =>
  (b[at] & 14) * 2 ** 29 +
  (b.readUInt16BE(at + 1) >> 1) * 2 ** 15 +
  (b.readUInt16BE(at + 3) >> 1);

/** When each picture in a stretch is shown, and whether one can start there. */
async function* pictures(
  file: FileHandle,
  ts: Pictures,
  from: number,
  limit: number,
  signal?: AbortSignal,
) {
  let pos = 0,
    parts: Buffer[] = [];
  const picture = () => {
    const b = Buffer.concat(parts),
      time = stamp(b);
    if (time === undefined) return;
    return { pos, time, key: startsHere(b.subarray(9 + b[8]), ts.hevc) };
  };
  for await (const p of packets(file, ts.unit, from, limit, signal)) {
    if (p.pid !== ts.video) continue;
    if (p.first) {
      const done = parts.length && picture();
      parts = [];
      if (done) yield done;
      pos = p.pos;
    }
    // The start of a picture tells enough.
    if ((p.first || parts.length) && parts.length < 100)
      parts.push(Buffer.from(p.data));
  }
  const last = parts.length && picture();
  if (last) yield last;
}
/** Whether decoding can start at this picture, as ffmpeg's parsers see it. */
function startsHere(b: Buffer, hevc: boolean) {
  for (let i = b.indexOf("\0\0\x01", 0, "latin1"); i >= 0;) {
    const at = i + 3;
    i = b.indexOf("\0\0\x01", at, "latin1");
    if (hevc) {
      const type = (b[at] >> 1) & 63;
      if (type < 32) return type >= 16 && type <= 21;
      continue;
    }
    const type = b[at] & 31;
    if (type === 1) return false;
    if (type === 5) return true;
    if (type !== 6) continue;
    // A recovery point starts an open group.
    const nal = b.subarray(at + 1, i < 0 ? undefined : i);
    for (let j = 0; j + 2 < nal.length;) {
      let kind = 0,
        size = 0;
      while (nal[j] === 255) kind += nal[j++];
      kind += nal[j++];
      while (nal[j] === 255) size += nal[j++];
      size += nal[j++];
      if (kind === 6) return true;
      j += size;
    }
  }
  return false;
}
async function streamsOf(file: FileHandle) {
  const probe = Buffer.alloc(192 * 5);
  await file.read(probe, 0, probe.length, 0);
  const unit = [188, 192].find((u) =>
    [0, 1, 2, 3].every((i) => probe[i * u + u - 188] === 0x47),
  );
  need(unit, unreadable);
  const tables: Buffer[] = [];
  let map = -1,
    table = Buffer.alloc(0);
  for await (const p of packets(file, unit, 0, 1 << 24)) {
    const keep = async () => {
      const raw = Buffer.alloc(unit);
      await file.read(raw, 0, unit, p.pos);
      tables.push(raw);
    };
    if (map < 0 && p.pid === 0 && p.first) {
      const s = p.data.subarray(1 + p.data[0]);
      const end = Math.min(3 + (s.readUInt16BE(1) & 0xfff) - 4, s.length - 3);
      for (let i = 8; i < end && map < 0; i += 4)
        if (s.readUInt16BE(i)) map = s.readUInt16BE(i + 2) & 0x1fff;
      await keep();
    } else if (p.pid === map && (p.first || table.length)) {
      await keep();
      table = Buffer.concat([
        table,
        p.first ? p.data.subarray(1 + p.data[0]) : p.data,
      ]);
      const end = 3 + (table.readUInt16BE(1) & 0xfff);
      if (table.length < end) continue;
      let i = 12 + (table.readUInt16BE(10) & 0xfff);
      for (; i < end - 4; i += 5 + (table.readUInt16BE(i + 3) & 0xfff))
        if (table[i] === 0x1b || table[i] === 0x24)
          return {
            unit,
            hevc: table[i] === 0x24,
            video: table.readUInt16BE(i + 1) & 0x1fff,
            tables: Buffer.concat(tables).toString("base64"),
          };
      break;
    }
  }
  need(false, unreadable);
}
/** What can be told from the start, the end and three places between. */
export async function indexTs(
  file: FileHandle,
  size: number,
  target: number,
): Promise<Ts> {
  const ts = await streamsOf(file);
  /** A keyframe, and how far it is to the next one. */
  async function pair(from: number) {
    let one: { pos: number; time: number } | undefined;
    for await (const p of pictures(file, ts, from, 1 << 27)) {
      if (!p.key) continue;
      if (one) return { one, gap: since(p.time, one.time) };
      one = p;
    }
    return one && { one, gap: 0 };
  }
  const head = await pair(0);
  need(head, unreadable);
  const start = head.one.time;
  let last = 0,
    gap = head.gap,
    even = true,
    before = 0;
  for (let back = 1 << 20; !last && back <= 1 << 27; back *= 4)
    for await (const p of pictures(file, ts, Math.max(0, size - back), back))
      last = Math.max(last, since(p.time, start));
  for (const part of [0.25, 0.5, 0.75]) {
    const found = await pair(head.one.pos + (size - head.one.pos) * part);
    if (!found) continue;
    // A break in the clock cannot be put on one time line.
    const time = since(found.one.time, start);
    need(time >= before && time <= last && found.gap >= 0, unreadable);
    before = time;
    if (found.gap) even &&= Math.abs(found.gap - head.gap) <= 2;
    gap = Math.max(gap, found.gap);
  }
  // One keyframe in all: everything is one piece.
  gap ||= last;
  need(last > 0 && gap > 0, unreadable);
  const step = even
    ? gap * Math.max(1, Math.floor((target + 2) / gap))
    : Math.max(target, gap * 3);
  return { ...ts, first: head.one.pos, start, last, gap, step };
}
/** A position a little before a time, in a few small reads. */
async function near(
  file: FileHandle,
  ts: Ts,
  size: number,
  goal: number,
  signal?: AbortSignal,
) {
  let low: Key = [0, ts.first],
    high: Key = [ts.last, size];
  for (let i = 0; i < 40 && high[1] - low[1] > 1 << 19; i++) {
    const share = (goal - low[0]) / Math.max(1, high[0] - low[0]) - 0.005;
    // By proportion, and by halves in case that closes in from one side only.
    const at = i % 3 === 2 ? 0.5 : Math.min(0.98, Math.max(0.02, share));
    const guess = low[1] + (high[1] - low[1]) * at;
    let time: number | undefined;
    const rest = high[1] - guess;
    for await (const p of packets(file, ts.unit, guess, rest, signal, 1 << 16))
      if (p.pid === ts.video && p.first) {
        time = stamp(p.data);
        if (time !== undefined) break;
      }
    const off = time === undefined ? Infinity : since(time, ts.start);
    if (off > goal) high = [Math.min(high[0], off), guess];
    else {
      low = [Math.max(low[0], off), guess];
      if (goal - off < second / 2) break;
    }
  }
  return low[1];
}
/** The last keyframe at or before a time since the start. */
export async function cutAt(
  file: FileHandle,
  ts: Ts,
  size: number,
  time: number,
  signal?: AbortSignal,
): Promise<Key> {
  for (let back = ts.gap * 1.2 + second / 4; ; back *= 2) {
    const goal = time - back,
      from = goal > 0 ? await near(file, ts, size, goal, signal) : ts.first;
    let best: Key | undefined;
    for await (const p of pictures(file, ts, from, 1 << 29, signal)) {
      const at = since(p.time, ts.start);
      if (p.key && at <= time + 1) best = [at, p.pos];
      if (at > time + 1 && (p.key || at > time + second)) break;
    }
    if (best) return best;
    if (goal <= 0) return [0, ts.first];
  }
}
/**
 * Moves every clock in whole packets so that they no longer wrap. The first
 * keyframe gets the given time.
 */
export function unwrapped(b: Buffer, ts: Ts, base: number) {
  const moved = (t: number) => since(t, ts.start) + base;
  for (let at = ts.unit - 188; at + 188 <= b.length; at += ts.unit) {
    const p = b.subarray(at, at + 188);
    if (p[0] !== 0x47) continue;
    if (p[3] & 0x20 && p[4] >= 7 && p[5] & 16) {
      const t = Math.max(0, moved(p.readUInt32BE(6) * 2 + (p[10] >> 7)));
      p.writeUInt32BE(Math.floor(t / 2), 6);
      p[10] = (p[10] & 127) | ((t % 2) << 7);
    }
    const { first, data } = read(p);
    if (!first || stamp(data) === undefined) continue;
    for (const i of data[7] & 64 ? [9, 14] : [9]) {
      if (i + 5 > data.length) continue;
      const t = Math.max(0, moved(clock(data, i)));
      data[i] = (data[i] & 0xf1) | (Math.floor(t / 2 ** 30) << 1);
      data.writeUInt16BE((Math.floor(t / 2 ** 15) % 2 ** 15) * 2 + 1, i + 1);
      data.writeUInt16BE((t % 2 ** 15) * 2 + 1, i + 3);
    }
  }
  return b;
}
/**
 * Takes AAC out of whole packets. ffmpeg can't pass it on from here, as it
 * would have to go back in its output.
 */
export class Aac {
  private rest: Buffer = Buffer.alloc(0);
  private mark?: { at: number; time: number };
  private time = NaN;
  constructor(
    private pid: number,
    private track: number,
    /** How long a frame lasts, and what a clock value means. */
    private frame: number,
    private at: (clock: number) => number,
  ) {}
  *push(b: Buffer, unit: number): Generator<Frame> {
    for (let at = 0; at + unit <= b.length; at += unit) {
      if (b[at + unit - 188] !== 0x47) continue;
      const p = read(b.subarray(at, at + unit));
      if (p.pid !== this.pid) continue;
      let data = p.data;
      if (p.first) {
        const time = stamp(data);
        if (time !== undefined)
          this.mark = { at: this.rest.length, time: this.at(time) };
        data = data.subarray(9 + (data[8] ?? 0));
      } else if (Number.isNaN(this.time) && !this.mark) continue;
      this.rest = Buffer.concat([this.rest, data]);
      yield* this.whole();
    }
  }
  private *whole(): Generator<Frame> {
    let i = 0;
    const b = this.rest;
    while (i + 7 <= b.length) {
      const size = ((b[i + 3] & 3) << 11) | (b[i + 4] << 3) | (b[i + 5] >> 5);
      if (b[i] !== 0xff || (b[i + 1] & 0xf6) !== 0xf0 || size < 8) {
        i++;
        continue;
      }
      if (i + size > b.length) break;
      if (this.mark && i >= this.mark.at) {
        this.time = this.mark.time;
        this.mark = undefined;
      }
      if (!Number.isNaN(this.time)) {
        yield {
          ...{ track: this.track, time: this.time, key: true, span: 0 },
          data: Buffer.from(b.subarray(i + (b[i + 1] & 1 ? 7 : 9), i + size)),
        };
        this.time += this.frame;
      }
      i += size;
    }
    if (this.mark) this.mark.at = Math.max(0, this.mark.at - i);
    this.rest = Buffer.from(b.subarray(i));
  }
}
