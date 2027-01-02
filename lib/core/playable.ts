/**
 * What a device can play of a file, and how. Used in the browser, so nothing
 * here may touch the server side. The checks themselves are passed in.
 */
export type Sound = {
  /** The stream's number in the file. */
  id: number;
  codec: string;
  /** As browsers name it. Null if it cannot be handed to one. */
  codecs: string | null;
  channels: number;
  language: string;
  title: string;
  default: boolean;
  comment: boolean;
};
export type Streams = {
  /** Whether the server can put these streams in another container. */
  rewrap: boolean;
  video: { codec: string; codecs: string | null; direct: string | null };
  audio: Sound[];
};
export type Plan =
  | { mode: "direct" }
  | { mode: "rewrap"; audio: number[] }
  | { mode: "none"; reason: string };
/** Asks the device about a MIME type with its codecs. */
export type Ask = (type: string) => boolean | Promise<boolean>;

const containers: Record<string, string> = {
  mp4: "mp4",
  m4v: "mp4",
  webm: "webm",
  mov: "quicktime",
  mkv: "x-matroska",
  ogv: "ogg",
};
const names: Record<string, string> = {
  h264: "H.264",
  hevc: "HEVC",
  av1: "AV1",
  vp9: "VP9",
  vp8: "VP8",
  mpeg2video: "MPEG-2",
  mpeg4: "MPEG-4",
  vc1: "VC-1",
  aac: "AAC",
  ac3: "Dolby Digital",
  eac3: "Dolby Digital Plus",
  truehd: "Dolby TrueHD",
  dts: "DTS",
  mp3: "MP3",
  opus: "Opus",
  flac: "FLAC",
};
const named = (codec: string) => names[codec] ?? codec.toUpperCase();
export const hls = "application/vnd.apple.mpegurl";

/** The track a player would start with. */
const first = (audio: Sound[]) => audio.find((a) => a.default) ?? audio[0];
const plain: Record<string, string> = { vp8: "vp8", vorbis: "vorbis" };
/** Direct comes first, unless it was tried and did not work. */
export async function plan(
  s: Streams,
  ext: string,
  ask: Ask,
  direct = true,
): Promise<Plan> {
  const container = containers[ext],
    main = first(s.audio);
  // A codec without a name here is left for the player to try, except sound
  // that it would leave out without a word.
  const codecs = [
    s.video.direct ?? plain[s.video.codec],
    main && (main.codecs ?? plain[main.codec]),
  ].filter(Boolean);
  const type =
    `video/${container}` +
    (codecs.length ? `; codecs="${codecs.join(", ")}"` : "");
  if (
    direct &&
    container &&
    !["dts", "truehd"].includes(main?.codec) &&
    (await ask(type))
  )
    return { mode: "direct" };
  const no = (reason: string): Plan => ({ mode: "none", reason });
  if (!s.video.codecs || !(await ask(`video/mp4; codecs="${s.video.codecs}"`)))
    return no(`This device can't play ${named(s.video.codec)} video.`);
  const heard: Sound[] = [];
  for (const a of s.audio)
    if (a.codecs && (await ask(`audio/mp4; codecs="${a.codecs}"`)))
      heard.push(a);
  if (main && !heard.length) {
    const all = [...new Set(s.audio.map((a) => named(a.codec)))];
    return no(`This device can't play ${all.join(" or ")} sound.`);
  }
  if (!s.rewrap || !(await ask(hls)))
    return no(`This device can't open ${ext.toUpperCase()} files.`);
  // The usual track, or one in the same language, before anything else.
  const score = (a: Sound) =>
    (a.id === main.id ? 1000 : 0) +
    (a.language === main.language ? 400 : 0) +
    (a.comment === main.comment ? 200 : 0) +
    a.channels;
  heard.sort((a, b) => score(b) - score(a) || a.id - b.id);
  return { mode: "rewrap", audio: heard.map((a) => a.id) };
}
