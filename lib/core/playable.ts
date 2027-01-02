/**
 * What a device can play of a file, and how. Used in the browser, so nothing
 * here may touch the server side. The checks themselves are passed in.
 */
import {
  closest,
  first,
  resolve,
  type Languages,
  type Text,
} from "./languages";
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
  /** Subtitles that can be handed to a device. */
  text: Text[];
};
export type Plan =
  /** With a number when it is not the sound the file starts with. */
  | { mode: "direct"; audio?: number }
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

const plain: Record<string, string> = { vp8: "vp8", vorbis: "vorbis" };
const playable = async (audio: Sound[], ask: Ask) => {
  const heard: Sound[] = [];
  for (const a of audio)
    if (a.codecs && (await ask(`audio/mp4; codecs="${a.codecs}"`)))
      heard.push(a);
  return heard;
};
/**
 * Direct comes first, unless it was tried and did not work, or other sound is
 * wanted and the device can't switch to it (`switches`).
 */
export async function plan(
  s: Streams,
  ext: string,
  ask: Ask,
  direct = true,
  wanted?: number,
  switches = false,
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
  const opens =
    direct &&
    container &&
    !["dts", "truehd"].includes(main?.codec) &&
    (await ask(type));
  const other = wanted !== undefined && wanted !== main?.id;
  if (opens && !other) return { mode: "direct" };
  if (opens && switches) return { mode: "direct", audio: wanted };
  // Better the usual sound than none.
  const no = (reason: string): Plan =>
    opens ? { mode: "direct" } : { mode: "none", reason };
  if (!s.video.codecs || !(await ask(`video/mp4; codecs="${s.video.codecs}"`)))
    return no(`This device can't play ${named(s.video.codec)} video.`);
  const heard = await playable(s.audio, ask);
  if (main && !heard.length) {
    const all = [...new Set(s.audio.map((a) => named(a.codec)))];
    return no(`This device can't play ${all.join(" or ")} sound.`);
  }
  if (!s.rewrap || !(await ask(hls)))
    return no(`This device can't open ${ext.toUpperCase()} files.`);
  // The usual track, or one in the same language, before anything else.
  const ids = (main ? closest(main, heard) : []).map((a) => a.id);
  return {
    mode: "rewrap",
    audio: [
      ...ids.filter((id) => id === wanted),
      ...ids.filter((id) => id !== wanted),
    ],
  };
}
export type Arranged = Plan & {
  /** The one subtitle track to show. */
  text?: Text["id"];
  /** Sound that can be switched to, and what there is to read. */
  sounds: number[];
  texts: Text[];
};
/** How to play a version for someone: the container, the sound and the text. */
export async function arrange(
  s: Streams,
  ext: string,
  ask: Ask,
  who: Languages,
  original: string | undefined,
  /** Text files beside the video, which every browser can show. */
  beside: Text[],
  /** Whether the browser lists the tracks inside a video, as Safari does. */
  lists: boolean,
  direct = true,
): Promise<Arranged> {
  const main = first(s.audio);
  const heard = await playable(s.audio, ask);
  const given: Sound[] = [];
  const via = (wanted?: number) => plan(s, ext, ask, direct, wanted, lists);
  const starts = (p: Plan) =>
    p.mode === "rewrap"
      ? p.audio[0]
      : p.mode === "direct"
        ? (p.audio ?? main?.id)
        : undefined;
  for (const a of s.audio)
    if (
      // A file that opens directly may have sound without a name here.
      (a === main || heard.includes(a)) &&
      starts(await via(a.id)) === a.id
    )
      given.push(a);
  const texts = [...(lists ? s.text : []), ...beside];
  const { audio, text } = resolve(who, original, given, texts, main);
  const sounds = given.map((a) => a.id);
  return { ...(await via(audio)), text, sounds, texts };
}
