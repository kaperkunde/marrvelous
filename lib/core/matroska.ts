import type { FileHandle } from "node:fs/promises";
import { inflateSync } from "node:zlib";
import { need, Problem } from "./db";
/**
 * Reads only what playback needs from a Matroska file: the tracks, the seek
 * index (Cues) and the blocks of one stretch. Times are nanoseconds.
 */
export const unreadable = "This file's index can't be read.";

/** Bytes in order, from a file or from a running ffmpeg. */
export abstract class Source {
  protected buffer: Buffer = Buffer.alloc(0);
  pos = 0;
  protected abstract more(wanted: number): Promise<Buffer | null>;
  /** Whether at least this many bytes are there. */
  async has(size: number) {
    if (this.buffer.length >= size) return true;
    const parts = [this.buffer];
    let total = this.buffer.length;
    while (total < size) {
      const part = await this.more(size - total);
      if (!part?.length) break;
      parts.push(part);
      total += part.length;
    }
    this.buffer = Buffer.concat(parts);
    return total >= size;
  }
  async take(size: number) {
    if (!(await this.has(size))) return null;
    const data = this.buffer.subarray(0, size);
    this.buffer = this.buffer.subarray(size);
    this.pos += size;
    return data;
  }
  async skip(size: number) {
    let left = size;
    while (left > this.buffer.length) {
      left -= this.buffer.length;
      this.pos += this.buffer.length;
      const part = await this.more(1);
      this.buffer = part ?? Buffer.alloc(0);
      if (!part?.length) return;
    }
    this.buffer = this.buffer.subarray(left);
    this.pos += left;
  }
  /** The next element, without its contents. An unknown size is -1. */
  async element() {
    await this.has(12);
    const b = this.buffer;
    if (b.length < 2) return null;
    const idSize = Math.clz32(b[0]) - 23;
    if (idSize > 4 || b.length <= idSize) return null;
    const length = vint(b, idSize);
    if (!length) return null;
    const id = b.readUIntBE(0, idSize);
    await this.skip(idSize + length.bytes);
    return { id, size: length.value };
  }
}
export class FileSource extends Source {
  private read: number;
  constructor(
    private file: FileHandle,
    pos: number,
    private chunk = 1 << 20,
    private signal?: AbortSignal,
    private end = Infinity,
  ) {
    super();
    this.pos = this.read = pos;
  }
  protected async more(wanted: number) {
    this.signal?.throwIfAborted();
    const size = Math.min(Math.max(wanted, this.chunk), this.end - this.read);
    if (size <= 0) return null;
    const { bytesRead, buffer } = await this.file.read(
      Buffer.allocUnsafe(size),
      0,
      size,
      this.read,
    );
    this.read += bytesRead;
    return buffer.subarray(0, bytesRead);
  }
  async skip(size: number) {
    if (size <= this.buffer.length) return super.skip(size);
    this.pos += size;
    this.read = this.pos;
    this.buffer = Buffer.alloc(0);
  }
}
/** A variable-size number. All ones means unknown, given as -1. */
function vint(b: Buffer, at: number) {
  const bytes = Math.clz32(b[at]) - 23;
  if (bytes > 8 || at + bytes > b.length) return null;
  let value = b[at] & (0xff >> bytes),
    ones = value === 0xff >> bytes;
  for (let i = 1; i < bytes; i++) {
    value = value * 256 + b[at + i];
    ones &&= b[at + i] === 0xff;
  }
  return { bytes, value: ones ? -1 : value };
}
function* children(b: Buffer) {
  let at = 0;
  while (at < b.length) {
    const idSize = Math.clz32(b[at]) - 23;
    if (idSize > 4 || at + idSize >= b.length) return;
    const length = vint(b, at + idSize);
    if (!length || length.value < 0) return;
    const start = at + idSize + length.bytes;
    at = start + length.value;
    yield {
      id: b.readUIntBE(start - idSize - length.bytes, idSize),
      data: b.subarray(start, at),
    };
  }
}
const number = (b: Buffer) => b.reduce((n, x) => n * 256 + x, 0);
const child = (b: Buffer, id: number) => {
  for (const c of children(b)) if (c.id === id) return c.data;
};

export type MkvTrack = {
  number: number;
  /** 1 video, 2 audio, 17 subtitles. */
  type: number;
  /** Length of one frame, or 0 if the file does not say. */
  frame: number;
  /** How much later than it plays each frame is stamped. */
  delay?: number;
  /** Bytes that the file leaves off the start of every frame. */
  strip?: string;
  zlib?: boolean;
  locked?: boolean;
};
const Ids = {
  ebml: 0x1a45dfa3,
  segment: 0x18538067,
  seekHead: 0x114d9b74,
  info: 0x1549a966,
  tracks: 0x1654ae6b,
  cues: 0x1c53bb6b,
  cluster: 0x1f43b675,
};
function track(b: Buffer): MkvTrack {
  const t: MkvTrack = {
    number: number(child(b, 0xd7) ?? Buffer.alloc(0)),
    type: number(child(b, 0x83) ?? Buffer.alloc(0)),
    frame: number(child(b, 0x23e383) ?? Buffer.alloc(0)),
    delay: number(child(b, 0x56aa) ?? Buffer.alloc(0)),
  };
  for (const { id, data } of children(child(b, 0x6d80) ?? Buffer.alloc(0))) {
    if (id !== 0x6240) continue;
    const scope = child(data, 0x5032);
    if (scope && !(number(scope) & 1)) continue;
    const packed = child(data, 0x5034);
    const how = packed && number(child(packed, 0x4254) ?? Buffer.alloc(0));
    if (how === 3) t.strip = child(packed!, 0x4255)?.toString("base64");
    else if (how === 0) t.zlib = true;
    else t.locked = true;
  }
  return t;
}
export type Key = [time: number, position: number];
/** The tracks, time scale, first cluster and keyframes, from a few reads. */
export async function openMkv(file: FileHandle, signal?: AbortSignal) {
  const src = new FileSource(file, 0, 1 << 16, signal);
  const ebml = await src.element();
  need(ebml?.id === Ids.ebml && ebml.size >= 0, unreadable);
  await src.skip(ebml.size);
  const segment = await src.element();
  need(segment?.id === Ids.segment, unreadable);
  const base = src.pos;
  const found = new Map<number, Buffer>(),
    places = new Map<number, number>();
  let clusters = 0;
  async function keep(from: Source, id: number, size: number) {
    need(size >= 0 && size < 1 << 28, unreadable);
    const data = Buffer.from((await from.take(size)) ?? Buffer.alloc(0));
    need(data.length === size, unreadable);
    if (id !== Ids.seekHead) return void found.set(id, data);
    for (const s of children(data)) {
      const what = child(s.data, 0x53ab),
        where = child(s.data, 0x53ac);
      if (what && where) places.set(number(what), base + number(where));
    }
  }
  const wanted = [Ids.seekHead, Ids.info, Ids.tracks, Ids.cues];
  for (;;) {
    const at = src.pos,
      e = await src.element();
    if (!e) break;
    if (e.id === Ids.cluster) {
      clusters = at;
      break;
    }
    if (wanted.includes(e.id)) await keep(src, e.id, e.size);
    else await src.skip(e.size);
  }
  // Some writers put a second seek head, and the index, at the end.
  for (const id of wanted) {
    const at = places.get(id);
    if (!at || found.has(id)) continue;
    const there = new FileSource(file, at, 1 << 16, signal),
      e = await there.element();
    if (e?.id === id) await keep(there, id, e.size);
  }
  const info = found.get(Ids.info),
    list = found.get(Ids.tracks);
  need(clusters && info && list, unreadable);
  const tracks = [...children(list)]
    .filter((c) => c.id === 0xae)
    .map((c) => track(c.data));
  const scale = number(child(info, 0x2ad7b1) ?? Buffer.alloc(0)) || 1e6;
  const video = tracks.find((t) => t.type === 1);
  need(video, unreadable);
  const keys: Key[] = [];
  for (const point of children(found.get(Ids.cues) ?? Buffer.alloc(0))) {
    if (point.id !== 0xbb) continue;
    const time = number(child(point.data, 0xb3) ?? Buffer.alloc(0)) * scale;
    for (const p of children(point.data))
      if (
        p.id === 0xb7 &&
        number(child(p.data, 0xf7) ?? Buffer.alloc(0)) === video.number
      )
        keys.push([time, base + number(child(p.data, 0xf1)!)]);
  }
  keys.sort((a, b) => a[0] - b[0]);
  return {
    tracks,
    scale,
    clusters,
    keys: keys.length
      ? keys
      : await walkClusters(file, clusters, video.number, scale, signal),
  };
}
/** Without an index: the start of each cluster, never the whole file. */
async function walkClusters(
  file: FileHandle,
  from: number,
  video: number,
  scale: number,
  signal?: AbortSignal,
) {
  const keys: Key[] = [],
    src = new FileSource(file, from, 1 << 13, signal);
  for (;;) {
    const at = src.pos,
      e = await src.element();
    if (!e) return keys;
    need(e.size >= 0, unreadable);
    const end = src.pos + e.size;
    if (e.id === Ids.cluster) {
      let time = 0;
      while (src.pos < end) {
        const c = await src.element();
        if (!c) return keys;
        if (c.id === 0xe7) time = number((await src.take(c.size))!);
        else if (c.id === 0xa3 || c.id === 0xa0) {
          // A group says it depends on other frames after its block.
          const b =
            c.id === 0xa3
              ? { head: await src.take(Math.min(12, c.size)), key: false }
              : group((await src.take(c.size))!);
          if (!b.head) return keys;
          const n = vint(b.head, 0)!;
          if (n.value === video) {
            const key = c.id === 0xa3 ? !!(b.head[n.bytes + 2] & 0x80) : b.key;
            if (key)
              keys.push([(time + b.head.readInt16BE(n.bytes)) * scale, at]);
            break;
          }
          if (c.id === 0xa3) await src.skip(c.size - b.head.length);
        } else await src.skip(c.size);
      }
    }
    if (src.pos < end) await src.skip(end - src.pos);
  }
}
const group = (b: Buffer) => ({
  head: child(b, 0xa1),
  key: !child(b, 0xfb),
  span: child(b, 0x9b),
});
export type Frame = {
  track: number;
  time: number;
  key: boolean;
  /** Empty when only the times were asked for. */
  data: Buffer;
  /** How long it stays, for subtitles. */
  span: number;
};
/**
 * The frames of the given tracks in file order. Each new cluster gives a frame
 * for track 0, which tells how far reading has come.
 */
export async function* frames(
  src: Source,
  tracks: MkvTrack[],
  scale = 1e6,
  timesOnly = false,
): AsyncGenerator<Frame> {
  const byNumber = new Map(tracks.map((t) => [t.number, t]));
  let cluster = 0;
  for (;;) {
    const e = await src.element();
    if (!e) return;
    if (e.id === Ids.segment || e.id === Ids.cluster) continue;
    if (e.id === 0xe7) {
      const time = await src.take(e.size);
      if (!time) return;
      cluster = number(time);
      yield none(cluster * scale);
      continue;
    }
    if (e.id !== 0xa3 && e.id !== 0xa0) {
      if (e.size < 0) throw new Problem(unreadable);
      await src.skip(e.size);
      continue;
    }
    let block: Buffer,
      key = false,
      span = 0;
    if (e.id === 0xa0) {
      const whole = await src.take(e.size);
      const g = whole && group(whole);
      if (!g?.head) return;
      block = g.head;
      key = g.key;
      span = g.span ? number(g.span) * scale : 0;
    } else {
      if (!(await src.has(Math.min(12, e.size)))) return;
      const head = (await src.take(Math.min(12, e.size)))!;
      const t = byNumber.get(vint(head, 0)?.value ?? 0);
      if (!t || timesOnly) {
        await src.skip(e.size - head.length);
        block = head;
      } else {
        const rest = await src.take(e.size - head.length);
        if (!rest) return;
        block = Buffer.concat([head, rest]);
      }
    }
    const n = vint(block, 0),
      t = n && byNumber.get(n.value);
    if (!t) continue;
    const flags = block[n.bytes + 2];
    if (e.id === 0xa3) key = !!(flags & 0x80);
    const time =
      (cluster + block.readInt16BE(n.bytes)) * scale - (t.delay ?? 0);
    if (timesOnly) {
      yield { track: t.number, time, key, data: Buffer.alloc(0), span };
      continue;
    }
    let i = 0;
    for (const part of laced(block.subarray(n.bytes + 3), (flags >> 1) & 3))
      yield {
        track: t.number,
        time: time + i++ * t.frame,
        key,
        data: t.strip
          ? Buffer.concat([Buffer.from(t.strip, "base64"), part])
          : t.zlib
            ? inflateSync(part)
            : part,
        span,
      };
  }
}
const none = (time: number): Frame => ({
  ...{ track: 0, time, key: false },
  ...{ data: Buffer.alloc(0), span: 0 },
});
/** Several small frames can share a block, in one of three ways. */
function laced(b: Buffer, how: number) {
  if (!how) return [b];
  const count = b[0] + 1,
    sizes: number[] = [];
  let at = 1;
  if (how === 2) sizes.push(...Array(count - 1).fill((b.length - 1) / count));
  else if (how === 1)
    while (sizes.length < count - 1) {
      let size = 0;
      while (b[at] === 255) size += b[at++];
      sizes.push(size + b[at++]);
    }
  else
    while (sizes.length < count - 1) {
      const v = vint(b, at);
      if (!v) throw new Problem(unreadable);
      at += v.bytes;
      sizes.push(
        sizes.length
          ? sizes[sizes.length - 1] + v.value - (2 ** (7 * v.bytes - 1) - 1)
          : v.value,
      );
    }
  const parts = sizes.map((size) => b.subarray(at, (at += size)));
  return [...parts, b.subarray(at)];
}
