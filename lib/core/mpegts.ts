import type { FileHandle } from "node:fs/promises";
import { need } from "./db";
import { FileSource, unreadable, type Key } from "./matroska";
/**
 * Transport streams have no index. Their keyframes are found by looking at a
 * short stretch every few seconds: about a twentieth of the file, once.
 */
const wrap = 2 ** 33;
/** Times start anywhere and wrap after 26 hours. Half of that is enough. */
export const since = (time: number, start: number) =>
  ((((time - start + wrap / 2) % wrap) + wrap) % wrap) - wrap / 2;

export async function openTs(file: FileHandle, signal?: AbortSignal) {
  const probe = Buffer.alloc(192 * 5);
  await file.read(probe, 0, probe.length, 0);
  const layout = [
    [188, 0],
    [192, 4],
  ].find(([size, lead]) =>
    [0, 1, 2, 3].every((i) => probe[i * size + lead] === 0x47),
  );
  need(layout, unreadable);
  const [size, lead] = layout;
  /** Whole packets from a position on, with what each one carries. */
  async function* packets(from: number, limit: number, chunk = 1 << 20) {
    const at = Math.floor(from / size) * size,
      src = new FileSource(file, at, chunk, signal, at + limit);
    for (;;) {
      const pos = src.pos,
        raw = await src.take(size);
      if (!raw) return;
      const p = raw.subarray(lead);
      if (p[0] !== 0x47) continue;
      const skip = p[3] & 0x20 ? 5 + p[4] : 4;
      yield {
        pos,
        raw,
        pid: ((p[1] & 31) << 8) | p[2],
        first: !!(p[1] & 64),
        data: p[3] & 16 ? p.subarray(skip, 188) : p.subarray(188),
      };
    }
  }
  /** The tables that say which stream is where, to put before any stretch. */
  const tables: Buffer[] = [];
  let map = -1,
    video = -1,
    hevc = false,
    table = Buffer.alloc(0);
  for await (const p of packets(0, 1 << 24)) {
    if (map < 0 && p.pid === 0 && p.first) {
      const s = p.data.subarray(1 + p.data[0]);
      for (let i = 8; i < 3 + (s.readUInt16BE(1) & 0xfff) - 4; i += 4)
        if (s.readUInt16BE(i) && map < 0) map = s.readUInt16BE(i + 2) & 0x1fff;
      tables.push(Buffer.from(p.raw));
    } else if (p.pid === map && (p.first || table.length)) {
      tables.push(Buffer.from(p.raw));
      table = Buffer.concat([
        table,
        p.first ? p.data.subarray(1 + p.data[0]) : p.data,
      ]);
      const end = 3 + (table.readUInt16BE(1) & 0xfff);
      if (table.length < end) continue;
      let i = 12 + (table.readUInt16BE(10) & 0xfff);
      for (; i < end - 4; i += 5 + (table.readUInt16BE(i + 3) & 0xfff))
        if (video < 0 && [0x1b, 0x24].includes(table[i])) {
          hevc = table[i] === 0x24;
          video = table.readUInt16BE(i + 1) & 0x1fff;
        }
      break;
    }
  }
  need(video >= 0, unreadable);
  /** When each picture in a stretch is shown, and whether one can start there. */
  async function* pictures(from: number, limit: number) {
    let pos = 0,
      parts: Buffer[] = [],
      open = false;
    const picture = () => {
      const b = Buffer.concat(parts);
      if (b.length < 14 || !(b[7] & 0x80)) return;
      const time =
        (b[9] & 14) * 2 ** 29 +
        (b.readUInt16BE(10) >> 1) * 2 ** 15 +
        (b.readUInt16BE(12) >> 1);
      return { pos, time, key: startsHere(b.subarray(9 + b[8]), hevc) };
    };
    for await (const p of packets(from, limit)) {
      if (p.pid !== video) continue;
      if (p.first) {
        const done = open && picture();
        if (done) yield done;
        [pos, parts, open] = [p.pos, [], true];
      }
      // The start of a picture tells enough.
      if (open && parts.length < 100) parts.push(Buffer.from(p.data));
    }
    const last = open && picture();
    if (last) yield last;
  }
  return { tables: Buffer.concat(tables), pictures };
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
/**
 * Keyframes a few seconds apart, and the time of the last picture. Times are
 * 90 kHz ticks since the first keyframe; start is that keyframe's own time.
 */
export async function indexTs(
  file: FileHandle,
  size: number,
  step: number,
  signal?: AbortSignal,
) {
  const { tables, pictures } = await openTs(file, signal);
  async function next(from: number) {
    for await (const p of pictures(from, 1 << 27)) if (p.key) return p;
  }
  const first = await next(0);
  need(first, unreadable);
  const start = first.time;
  let last = 0;
  for (let back = 1 << 23; !last && back <= 1 << 26; back *= 2)
    for await (const p of pictures(Math.max(0, size - back), back))
      last = Math.max(last, since(p.time, start));
  // A break in the clock cannot be put on one time line.
  need(last, unreadable);
  const keys: Key[] = [[0, first.pos]];
  let rate = (size - first.pos) / last;
  for (;;) {
    const [time, pos] = keys[keys.length - 1];
    let low = pos,
      high = size,
      guess = pos + step * rate,
      best: Key | undefined;
    while (high - low > 1 << 18) {
      if (guess <= low || guess >= high) guess = (low + high) / 2;
      const found = await next(guess);
      const t = found ? since(found.time, start) : Infinity;
      if (t <= time) low = guess;
      else {
        // Nothing starts between the guess and what it found.
        high = guess;
        if (found) best = [t, found.pos];
        if (t - time <= step * 1.5) break;
      }
      guess = (low + high) / 2;
    }
    if (!best) {
      const found = await next(pos + 192);
      if (!found) break;
      best = [since(found.time, start), found.pos];
    }
    need(best[0] > time && best[0] <= last, unreadable);
    rate = (best[1] - pos) / (best[0] - time) || rate;
    keys.push(best);
  }
  return { tables: tables.toString("base64"), start, last, keys };
}
