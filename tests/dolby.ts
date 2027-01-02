/** Adds a Dolby Vision record to the video track of a Matroska file. */
export function withDolby(mkv: Buffer, profile: number, compatible: number) {
  const size = (n: number) => {
    const b = Buffer.alloc(8);
    b.writeBigUInt64BE(BigInt(n) | (1n << 56n));
    return b;
  };
  const el = (id: string, data: Buffer) =>
    Buffer.concat([Buffer.from(id, "hex"), size(data.length), data]);
  const record = Buffer.alloc(24),
    level = 6;
  record[0] = 1;
  record[2] = (profile << 1) | (level >> 5);
  record[3] = ((level & 31) << 3) | (profile === 7 ? 7 : 5);
  record[4] = compatible << 4;
  const name = profile < 8 ? "dvcC" : "dvvC";
  const mapping = el(
    "41e4",
    Buffer.concat([el("41e7", Buffer.from(name)), el("41ed", record)]),
  );
  // Walks the top level; the offsets in the index no longer matter.
  const read = (at: number) => {
    const width = Math.clz32(mkv[at]) - 23,
      long = Math.clz32(mkv[at + width]) - 23;
    let length = mkv[at + width] & (0xff >> long);
    for (let i = 1; i < long; i++) length = length * 256 + mkv[at + width + i];
    return {
      id: mkv.toString("hex", at, at + width),
      start: at + width + long,
      end: at + width + long + length,
    };
  };
  const first = read(0),
    segment = read(first.end);
  const out = [
    mkv.subarray(0, first.end),
    Buffer.from("18538067" + "01ffffffffffffff", "hex"),
  ];
  for (let at = segment.start; at < mkv.length;) {
    const e = read(at);
    if (e.id === "1654ae6b") {
      const tracks: Buffer[] = [];
      for (let t = e.start; t < e.end;) {
        const x = read(t),
          body = mkv.subarray(x.start, x.end);
        tracks.push(
          x.id === "ae" && body.includes("V_MPEGH")
            ? el("ae", Buffer.concat([body, mapping]))
            : mkv.subarray(t, x.end),
        );
        t = x.end;
      }
      out.push(el("1654ae6b", Buffer.concat(tracks)));
    } else if (e.id !== "114d9b74") out.push(mkv.subarray(at, e.end));
    at = e.end;
  }
  return Buffer.concat(out);
}
export const hex = (s: string) => Buffer.from(s, "hex");
/** A Matroska element with a size of eight bytes. */
export function element(id: string, data: Buffer) {
  const size = Buffer.alloc(8);
  size.writeBigUInt64BE(BigInt(data.length) | (1n << 56n));
  return Buffer.concat([hex(id), size, data]);
}
export function number(n: number) {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(n));
  return b;
}
