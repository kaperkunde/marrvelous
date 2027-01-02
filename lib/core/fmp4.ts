/** Just enough MP4 to put copied frames into HLS segments. */
export function box(name: string, ...parts: Buffer[]) {
  const size = parts.reduce((n, p) => n + p.length, 8),
    head = Buffer.alloc(8);
  head.writeUInt32BE(size);
  head.write(name, 4, "latin1");
  return Buffer.concat([head, ...parts], size);
}
function* boxes(b: Buffer, at = 0) {
  while (at + 8 <= b.length) {
    const size = b.readUInt32BE(at);
    if (size < 8 || at + size > b.length) return;
    yield {
      name: b.toString("latin1", at + 4, at + 8),
      data: b.subarray(at + 8, at + size),
      whole: b.subarray(at, at + size),
    };
    at += size;
  }
}
function find(b: Buffer, ...path: string[]): Buffer | undefined {
  for (const x of boxes(b))
    if (x.name === path[0])
      return path.length > 1 ? find(x.data, ...path.slice(1)) : x.data;
}
/**
 * The header that goes with every segment of a track. The frames carry their
 * own times from zero, so the edit list goes.
 */
export function header(mp4: Buffer) {
  const keep = (b: Buffer, name: string): Buffer =>
    box(
      name,
      ...[...boxes(b)]
        .filter((x) => !["edts", "udta"].includes(x.name))
        .map((x) => (x.name === "trak" ? keep(x.data, "trak") : x.whole)),
    );
  const type = find(mp4, "ftyp"),
    movie = find(mp4, "moov");
  if (!type || !movie || !sampleEntry(mp4)) return;
  const made = Buffer.concat([box("ftyp", type), keep(movie, "moov")]);
  // hvc1 says that every parameter set is here and none between the frames.
  for (const { at, type } of parameterArrays(made))
    if (type >= 32 && type <= 34) made[at] |= 0x80;
  return made;
}
const hevcConfig = (mp4: Buffer) => {
  for (const x of boxes(sampleEntry(mp4)?.data ?? Buffer.alloc(0), 78))
    if (x.name === "hvcC") return x.data;
};
function* parameterArrays(mp4: Buffer) {
  const c = hevcConfig(mp4);
  if (!c) return;
  const base = c.byteOffset - mp4.byteOffset;
  let i = 23;
  for (let left = c[22]; left > 0 && i + 3 <= c.length; left--) {
    const at = base + i,
      type = c[i] & 63,
      units: Buffer[] = [];
    let count = c.readUInt16BE(i + 1);
    for (i += 3; count > 0 && i + 2 <= c.length; count--) {
      const size = c.readUInt16BE(i);
      units.push(c.subarray(i + 2, i + 2 + size));
      i += 2 + size;
    }
    yield { at, type, units };
  }
}
/**
 * Takes out of a keyframe the parameter sets that the header already has, as
 * hvc1 asks. Any that differ stay. Nothing for other codecs.
 */
export function withoutRepeats(mp4: Buffer) {
  const c = hevcConfig(mp4);
  if (!c) return;
  const width = (c[21] & 3) + 1,
    known = new Set(
      [...parameterArrays(mp4)].flatMap((a) =>
        a.units.map((u) => u.toString("latin1")),
      ),
    );
  return (data: Buffer) => {
    const keep: Buffer[] = [];
    for (let at = 0; at < data.length;) {
      const size = at + width <= data.length ? data.readUIntBE(at, width) : -1,
        end = at + width + size;
      if (size < 0 || end > data.length) return data; // Damaged.
      const type = (data[at + width] >> 1) & 63;
      if (
        type < 32 ||
        type > 34 ||
        !known.has(data.toString("latin1", at + width, end))
      )
        keep.push(data.subarray(at, end));
      at = end;
    }
    return keep.length ? Buffer.concat(keep) : data;
  };
}
export function timescale(mp4: Buffer) {
  const b = find(mp4, "moov", "trak", "mdia", "mdhd")!;
  return b.readUInt32BE(b[0] ? 20 : 12);
}
function sampleEntry(mp4: Buffer) {
  const list = find(mp4, "moov", "trak", "mdia", "minf", "stbl", "stsd");
  return list && [...boxes(list, 8)][0];
}
/** Dolby Vision without a plain base layer has a name of its own. */
export function nameDolby(mp4: Buffer) {
  sampleEntry(mp4)?.whole.write("dvh1", 4, "latin1");
}
/** The codec as browsers and HLS name it (RFC 6381), from the real header. */
export function codecString(mp4: Buffer): string | null {
  const entry = sampleEntry(mp4);
  if (!entry) return null;
  const { name, data } = entry;
  const hex = (n: number) => n.toString(16).toUpperCase();
  const two = (n: number) => String(n).padStart(2, "0");
  // Fixed fields come before the boxes: 78 bytes for video, 28 for audio.
  const config = (box: string, skip: number) => {
    for (const x of boxes(data, skip)) if (x.name === box) return x.data;
  };
  if (name === "avc1") {
    const c = config("avcC", 78);
    return c ? "avc1." + c.toString("hex", 1, 4) : null;
  }
  if (name === "dvh1") {
    const c = config("dvcC", 78);
    return c
      ? `dvh1.${two(c[2] >> 1)}.${two(((c[2] & 1) << 5) | (c[3] >> 3))}`
      : null;
  }
  if (name === "hvc1") {
    const c = config("hvcC", 78);
    if (!c) return null;
    let flags = 0;
    for (let i = 0, v = c.readUInt32BE(2); i < 32; i++, v >>>= 1)
      flags = ((flags << 1) | (v & 1)) >>> 0;
    const limits = [...c.subarray(6, 12)];
    while (limits.length && !limits[limits.length - 1]) limits.pop();
    return [
      "hvc1",
      ["", "A", "B", "C"][c[1] >> 6] + (c[1] & 31),
      hex(flags),
      (c[1] & 32 ? "H" : "L") + c[12],
      ...limits.map(hex),
    ].join(".");
  }
  if (name === "av01") {
    const c = config("av1C", 78);
    if (!c) return null;
    const depth = c[2] & 64 ? (c[2] & 32 ? 12 : 10) : 8;
    return `av01.${c[1] >> 5}.${two(c[1] & 31)}${c[2] & 128 ? "H" : "M"}.${two(depth)}`;
  }
  if (name === "vp09") {
    const c = config("vpcC", 78);
    return c ? `vp09.${two(c[4])}.${two(c[5])}.${two(c[6] >> 4)}` : null;
  }
  if (name === "mp4a") {
    const c = config("esds", 28);
    if (!c) return null;
    // Nested descriptors, each with a tag and a size of up to four bytes.
    let at = 4,
      type = 0;
    while (at < c.length) {
      const tag = c[at++];
      while (c[at++] & 128);
      if (tag === 3) at += 3;
      else if (tag === 4) {
        type = c[at];
        at += 13;
      } else if (tag === 5 && type === 0x40) return "mp4a.40." + (c[at] >> 3);
      else break;
    }
    return type === 0x6b || type === 0x69 ? "mp4a.40.34" : null;
  }
  return (
    ({ "ac-3": "ac-3", "ec-3": "ec-3", fLaC: "fLaC", Opus: "opus" } as const)[
      name as "ac-3"
    ] ?? null
  );
}
export type Sample = {
  size: number;
  length: number;
  key: boolean;
  /** When to show it, against when to decode it. */
  offset: number;
};
/** What goes before the samples' bytes in one segment of one track. */
export function segmentHead(number: number, start: number, samples: Sample[]) {
  const size = samples.reduce((n, s) => n + s.size, 0);
  const run = Buffer.alloc(12 + samples.length * 16);
  run.writeUInt32BE(0x01000f01);
  run.writeUInt32BE(samples.length, 4);
  samples.forEach((s, i) => {
    run.writeUInt32BE(s.length, 12 + i * 16);
    run.writeUInt32BE(s.size, 16 + i * 16);
    run.writeUInt32BE(s.key ? 0x02000000 : 0x01010000, 20 + i * 16);
    run.writeInt32BE(s.offset, 24 + i * 16);
  });
  const sequence = Buffer.alloc(8),
    track = Buffer.from([0, 2, 0, 0, 0, 0, 0, 1]),
    time = Buffer.alloc(12);
  sequence.writeUInt32BE(number, 4);
  time[0] = 1;
  time.writeBigUInt64BE(BigInt(start), 4);
  const fragment = () =>
    box(
      "moof",
      box("mfhd", sequence),
      box("traf", box("tfhd", track), box("tfdt", time), box("trun", run)),
    );
  run.writeInt32BE(fragment().length + 8, 8);
  const data = Buffer.alloc(8);
  data.writeUInt32BE(size + 8);
  data.write("mdat", 4, "latin1");
  return Buffer.concat([
    box("styp", Buffer.from("msdh\0\0\0\0msdhcmfs", "latin1")),
    fragment(),
    data,
  ]);
}
