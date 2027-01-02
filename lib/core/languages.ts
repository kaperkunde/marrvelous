/**
 * Which sound and subtitles go with a person. Used in the browser as well, so
 * nothing here may touch the server side.
 */
import type { Sound } from "./playable";
export type Languages = {
  /** Languages this person knows, the best first. */
  speak: string[];
  /** What is better for a film in any other language. */
  foreign: "subs" | "dubs";
};
export type Text = {
  /** The stream's number in the file, or a name for a file beside it. */
  id: number | string;
  language: string;
  title?: string;
  default?: boolean;
  forced?: boolean;
  sdh?: boolean;
};
const codes: Record<string, string> = {
  ...{ alb: "sq", arm: "hy", baq: "eu", bur: "my", chi: "zh", cze: "cs" },
  ...{ dut: "nl", fre: "fr", geo: "ka", ger: "de", gre: "el", ice: "is" },
  ...{ mac: "mk", mao: "mi", may: "ms", per: "fa", rum: "ro", slo: "sk" },
  ...{ tib: "bo", wel: "cy" },
  // TMDB's own code for Cantonese, and for a film without words.
  ...{ cn: "yue", xx: "und" },
};
/** A language tag as browsers write it, or "und". */
export function language(code: string) {
  try {
    return codes[code] ?? Intl.getCanonicalLocales(code)[0] ?? "und";
  } catch {
    return "und";
  }
}
const same: Record<string, string> = {
  ...{ cmn: "zh", yue: "zh", nb: "no", nn: "no", und: "", mul: "" },
  ...{ mis: "", zxx: "" },
};
/** The language alone, without its region. Empty if it is not known. */
export function spoken(code = "") {
  const plain = language(code.toLowerCase()).split("-")[0];
  return same[plain] ?? plain;
}
const names = new Intl.DisplayNames(["en"], { type: "language" });
export const languageName = (code: string) => names.of(language(code)) ?? code;
/** What can be picked in Settings, by name. */
export const choices =
  "af ar az be bg bn bs ca cs cy da de el en es et eu fa fi fil fr ga gl gu he hi hr hu hy id is it ja ka kk kn ko lt lv mk ml mn mr ms my ne nl no pa pl ps pt ro ru si sk sl sq sr sv sw ta te th tr uk ur uz vi zh zu".split(
    " ",
  );
/** Languages as a browser lists them, for someone who never chose any. */
export const usual = (tags: readonly string[]): Languages => {
  const speak = [...new Set(tags.map(spoken))].filter((code) =>
    choices.includes(code),
  );
  return { speak: speak.length ? speak : ["en"], foreign: "subs" };
};

/* Files often say these only in the title of a track. */
const partial = (t: Text) =>
  !!t.forced || /\b(forced|foreign parts|signs|songs)\b/i.test(t.title ?? "");
const described = (t: Text) =>
  !!t.sdh || /\b(sdh|cc|hearing)\b/i.test(t.title ?? "");
const comment = (t: Text) => /\bcomment/i.test(t.title ?? "");
/** One clear name for each track, never the same twice. */
export function labels(
  list: Pick<Text, "language" | "title" | "forced" | "sdh">[],
) {
  const used = new Set<string>();
  return list.map((t) => {
    const code = language(t.language);
    const spoken = code === "und" ? "" : languageName(code),
      title = (t.title ?? "").replace(/["\r\n]/g, "").trim();
    const parts = title.toLowerCase().includes(spoken.toLowerCase())
      ? [title || spoken]
      : [spoken, title];
    if (t.forced && !/\bforced\b/i.test(title)) parts.push("Forced");
    if (t.sdh && !/\b(sdh|cc)\b/i.test(title)) parts.push("SDH");
    const base = parts.filter(Boolean).join(" · ") || "Unknown";
    let name = base;
    for (let i = 2; used.has(name); i++) name = base + " " + i;
    used.add(name);
    return name;
  });
}

/** The track a player would start with. */
export const first = (audio: Sound[]) =>
  audio.find((a) => a.default) ?? audio[0];
/** Puts the track that is most like this one first. */
export const closest = (main: Sound, list: Sound[]) => {
  const score = (a: Sound) =>
    (a.id === main.id ? 1000 : 0) +
    (a.language === main.language ? 400 : 0) +
    (a.comment === main.comment ? 200 : 0) +
    a.channels;
  return [...list].sort((a, b) => score(b) - score(a) || a.id - b.id);
};
/**
 * The sound, and at most one subtitle track, for a person and a title. Only
 * tracks that this device can play and show should be given. `main` is the
 * file's own first choice, which may not be among them.
 */
export function resolve(
  who: Languages,
  original: string | undefined,
  audio: Sound[],
  text: Text[],
  main = first(audio),
): { audio?: number; text?: Text["id"] } {
  const inLanguage = (code: string) =>
    closest(
      { ...main, comment: false },
      audio.filter((a) => spoken(a.language) === code && !a.comment),
    )[0] as Sound | undefined;
  const known = <T>(find: (code: string) => T | undefined) => {
    for (const code of who.speak) {
      const found = find(spoken(code));
      if (found) return found;
    }
  };
  const full = known(
    (code) =>
      text
        .filter((t) => spoken(t.language) === code && !partial(t))
        .filter((t) => !comment(t))
        .sort(
          (a, b) =>
            Number(described(a)) - Number(described(b)) ||
            Number(!!b.default) - Number(!!a.default),
        )[0],
  );
  /** With forced lines, for the parts in another language, if there are any. */
  const alone = (a: Sound | undefined) => {
    const lines = (code: string) =>
      text.find((t) => spoken(t.language) === code && partial(t));
    const heard = spoken(a?.language);
    return {
      audio: a?.id,
      text: (who.speak.map(spoken).includes(heard)
        ? (lines(heard) ?? known(lines))
        : known(lines)
      )?.id,
    };
  };
  const speaks = (code: string) => who.speak.map(spoken).includes(code);
  const usual = audio.length ? closest(main, audio)[0] : undefined;
  const from = spoken(original);
  if (!from) {
    // Nobody knows what it was made in: the file decides about the sound.
    const heard = spoken(usual?.language);
    return heard && !speaks(heard) && full
      ? { audio: usual?.id, text: full.id }
      : alone(usual);
  }
  // Sound without a language is taken to be the original.
  const own = inLanguage(from) ?? inLanguage("");
  if (speaks(from) && own) return alone(own);
  const dub = known(inLanguage);
  const read = (a: Sound | undefined) =>
    full && { audio: a?.id, text: full.id };
  if (who.foreign === "dubs" && dub) return alone(dub);
  return (
    (own && read(own)) ??
    (dub ? alone(dub) : (read(usual) ?? alone(own ?? usual)))
  );
}

/**
 * Finds each track of a file among those a player lists, by name, by place if
 * all are there, or else by language. Gives their places, or -1.
 */
export function pair(
  known: { label: string; language: string }[],
  listed: { label: string; language: string }[],
) {
  const left = new Set(listed.keys());
  const take = (i: number | undefined) =>
    i !== undefined && left.delete(i) ? i : -1;
  const found = known.map((k) =>
    take([...left].find((i) => k.label && listed[i].label === k.label)),
  );
  const open = found.flatMap((at, i) => (at < 0 ? [i] : []));
  const rest = [...left];
  if (open.length === rest.length)
    open.forEach((i, n) => (found[i] = take(rest[n])));
  else
    for (const i of open)
      found[i] = take(
        [...left].find(
          (n) =>
            spoken(known[i].language) &&
            spoken(listed[n].language) === spoken(known[i].language),
        ),
      );
  return found;
}
