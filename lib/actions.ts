import { z } from "zod";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import { checkRateLimit } from "@kaperkunde/security";
import { type Context, register } from "./auth";
import {
  all,
  one,
  run,
  get,
  set,
  box,
  need,
  Problem,
  type Row,
} from "./core/db";
import {
  apply,
  preview,
  decide,
  retry,
  fixMatch,
  keepMatch,
  unsure,
  pending,
  safe,
  folders,
  enqueue,
  enqueueMatch,
  restore,
  choose,
  ignore,
  unignore,
  ignoredFolders,
  wake,
} from "./core/media";
import { details, upload, search as searchTmdb, Missing } from "./core/catalog";
import { known, streams } from "./core/stream";
import { parsePath, showKey } from "./core/names";
import {
  brief,
  find,
  finished,
  home,
  movies,
  nextEpisode,
  showId,
  shows,
} from "./core/shows";
import { choices as languageChoices } from "./core/languages";
import { existsSync, statSync } from "node:fs";
const id = z.number().int().positive(),
  text = z.string().trim().min(1).max(200),
  folder = z.string().max(800);
const metadata = {
  title: text,
  description: z.string().max(10000).default(""),
  year: z
    .string()
    .regex(/^(\d{4})?$/)
    .default(""),
  image: z.string().max(7000000).optional(),
};
export const tools = {
  library: z.object({ query: z.string().optional(), profile: id.optional() }),
  streams: z.object({ version: id }),
  home: z.object({ profile: id.optional() }),
  browse: z.object({ kind: z.enum(["movie", "tv"]), profile: id.optional() }),
  show: z.object({
    show: text,
    season: z.number().int().nonnegative().optional(),
    profile: id.optional(),
  }),
  search: z.object({ query: text, profile: id.optional() }),
  progress: z.object({
    title: id,
    seconds: z.number().nonnegative(),
    total: z.number().positive(),
    profile: id.optional(),
  }),
  list_profiles: z.object({}),
  set_languages: z.object({
    speak: z
      .array(z.enum(languageChoices as [string, ...string[]]))
      .min(1)
      .max(20),
    foreign: z.enum(["subs", "dubs"]).default("subs"),
    profile: id.optional(),
  }),
  play: z.object({
    profile: id,
    title: id,
    command: z.enum(["play", "pause"]),
  }),
  list_folders: z.object({ folder }),
  scan: z.object({ folder }),
  imports: z.object({}),
  search_tmdb: z.object({ query: text, tv: z.boolean() }),
  match: z.object({
    id: id.optional(),
    ids: z.array(id).min(1).max(2000).optional(),
    remote: id,
    kind: z.enum(["movie", "tv"]),
    season: z.number().int().nonnegative().optional(),
    episode: id.optional(),
  }),
  custom: z.object({ id, ...metadata }),
  retry: z.object({ id, keepBoth: z.boolean().optional() }),
  fix_match: z.object({
    id,
    remote: z.number().int().positive(),
    kind: z.enum(["movie", "tv"]),
    season: z.number().int().nonnegative().optional(),
    episode: z.number().int().positive().optional(),
  }),
  edit: z.object({ id, ...metadata }),
  refresh: z.object({ id }),
  skip: z.object({ id }),
  restore: z.object({ id }),
  keep_match: z.object({ id }),
  ignore_folder: z.object({ folder }),
  unignore_folder: z.object({ folder }),
  reorganize: z.object({ versions: z.array(id).min(1) }),
  approve: z.object({ plan: text }),
  settings: z.object({
    folder,
    key: z.string().max(2000).optional(),
    mode: z.enum(["move", "copy"]).optional(),
  }),
  add_profile: z.object({
    username: text,
    email: z.email().optional(),
    password: z.string().min(8).optional(),
  }),
  set_pin: z.object({ pin: z.string().regex(/^(\d{4,8})?$/) }),
};
export function profiles() {
  return all(
    "SELECT id,name,userId IS NOT NULL AS admin,languages FROM profiles",
  ).map((p): Row => ({ ...p, languages: JSON.parse(p.languages || "null") }));
}
export function library(profile: number, q = "") {
  const files = all(
    "SELECT l.rowid AS id,l.path,l.title,l.hash,a.facts FROM locations l JOIN assets a USING(hash)",
  );
  const groups = new Map<number, Row[]>();
  const captions = Map.groupBy(
    all("SELECT id,location,lang FROM captions"),
    (c) => Number(c.location),
  );
  const seen = known();
  for (const f of files) {
    const arr = groups.get(f.title) || [];
    arr.push({
      id: f.id,
      captions: captions.get(f.id) || [],
      ext: f.path.split(".").pop()?.toLowerCase(),
      ...JSON.parse(f.facts),
      streams: seen.get(f.hash),
    });
    groups.set(f.title, arr);
  }
  return all(
    "SELECT t.*,p.seconds,p.total,p.updated FROM titles t LEFT JOIN progress p ON p.title=t.id AND p.profile=? ORDER BY t.id DESC",
    profile,
  )
    .map((t): Row => {
      const watched = finished(t);
      const title = {
        ...JSON.parse(t.metadata),
        ...JSON.parse(t.edits),
        id: t.id,
        seconds: watched ? 0 : t.seconds,
        total: t.total,
        updated: t.updated,
        watched,
        versions: groups.get(t.id) || [],
      };
      return { ...title, show: showId(title) };
    })
    .filter((t) => t.title.toLowerCase().includes(q.toLowerCase()));
}
export async function action(c: Context, name: string, raw: Row) {
  if (name === "select") {
    const profile = id.parse(raw.id);
    need(
      one("SELECT id FROM profiles WHERE id=?", profile),
      "Choose a profile.",
    );
    run("INSERT OR REPLACE INTO active VALUES(?,?,0)", c.key, profile);
    return true;
  }
  if (name === "unlock") {
    need(c.profile === c.owner, "Choose your administrator profile.");
    need(
      checkRateLimit("pin:" + c.owner, { max: 8, windowMs: 60000 }).allowed,
      "Try again in a minute.",
    );
    const pin = one("SELECT pin FROM profiles WHERE id=?", c.owner)?.pin;
    need(
      !pin || (await verifyPassword({ hash: pin, password: String(raw.pin) })),
      "Incorrect PIN.",
    );
    run(
      "UPDATE active SET unlocked=? WHERE session=? AND profile=?",
      Date.now() + 30 * 60 * 1000,
      c.key,
      c.owner,
    );
    return true;
  }
  need(Object.hasOwn(tools, name), "Unknown action.");
  const a: Row = tools[name as keyof typeof tools].parse(raw);
  const profile = a.profile ?? c.profile;
  if (a.profile && profile !== c.profile)
    need(c.admin, "Administrator required.");
  if (name === "list_profiles") return profiles();
  need(profile, "Choose a profile.");
  if (name === "library") return library(profile, a.query);
  if (name === "streams") return streams(a.version);
  if (name === "home") {
    const { featured, rows } = home(library(profile));
    return {
      featured: featured && brief(featured),
      rows: rows.map((r) => ({ ...r, cards: r.cards.map(brief) })),
    };
  }
  if (name === "browse") {
    const items = library(profile);
    return (a.kind === "tv" ? shows(items) : movies(items)).map(brief);
  }
  if (name === "show") {
    const items = library(profile);
    const show = shows(items).find((s) => s.show === a.show);
    need(show, "Unknown show.");
    const seasons = show.seasons.filter(
      (s) => a.season === undefined || s.season === a.season,
    );
    need(seasons.length, "Unknown season.");
    return {
      ...brief(show),
      seasons: seasons.map((s) => ({
        season: s.season,
        play: s.play.id,
        episodes: s.episodes.map((e) => ({
          ...brief(e),
          next: nextEpisode(items, e)?.id,
        })),
      })),
    };
  }
  if (name === "search") {
    const found = find(library(profile), a.query);
    return {
      shows: found.shows.map(brief),
      movies: found.movies.map(brief),
      episodes: found.episodes.map(brief),
    };
  }
  if (name === "progress") {
    need(one("SELECT id FROM titles WHERE id=?", a.title), "Unknown title.");
    // The player saves 0 at the end. Without an earlier position it never began.
    if (
      !a.seconds &&
      !one(
        "SELECT title FROM progress WHERE profile=? AND title=?",
        profile,
        a.title,
      )
    )
      return true;
    run(
      "INSERT OR REPLACE INTO progress VALUES(?,?,?,?,?)",
      profile,
      a.title,
      a.seconds,
      a.total,
      Date.now(),
    );
    return true;
  }
  if (name === "set_languages") {
    const speak = [...new Set<string>(a.speak)];
    run(
      "UPDATE profiles SET languages=? WHERE id=?",
      JSON.stringify({ speak, foreign: a.foreign }),
      profile,
    );
    return true;
  }
  if (name === "poll") return null;
  need(c.admin, "Administrator required.");
  switch (name) {
    case "play":
      run(
        "INSERT OR REPLACE INTO commands VALUES(?,?)",
        profile,
        JSON.stringify({ ...a, at: Date.now() }),
      );
      return true;
    case "list_folders":
      return folders(a.folder);
    case "scan":
      enqueue(a.folder);
      return true;
    case "imports": {
      wake();
      const job = one(
        "SELECT id,folder,status,kind,updated,(SELECT errors FROM jobs WHERE kind='scan' ORDER BY id DESC LIMIT 1) AS errors FROM jobs ORDER BY id DESC LIMIT 1",
      );
      // A file still waiting for its lookup is not a question yet.
      const looking =
        !!get("key") &&
        !!one("SELECT id FROM jobs WHERE status IN ('queued','running')");
      return {
        files: pending()
          .filter(
            (f) =>
              !looking ||
              f.status !== "pending" ||
              f.looked ||
              f.match ||
              f.problem,
          )
          .map((f) => {
            const guess = parsePath(f.path);
            // Episodes that share this are one question.
            const show =
              guess.season === null ? undefined : showKey(f.path, guess);
            return { ...f, guess, show };
          }),
        ignored: ignoredFolders(),
        unsure: unsure(),
        aside: all(
          "SELECT id,path,status FROM files WHERE status IN ('extra','copy') ORDER BY path",
        ),
        waiting: all(
          "SELECT id,path,problem FROM files WHERE status='arriving' ORDER BY path",
        ),
        broken: all(
          "SELECT id,path,problem,hash FROM files WHERE status='broken' ORDER BY path",
        ),
        skipped: all(
          "SELECT id,path FROM files WHERE status='skipped' ORDER BY path",
        ),
        job,
        library: get("library"),
        mode: get("mode") || "move",
        hasKey: !!get("key"),
      };
    }
    case "search_tmdb":
      return searchTmdb(a.query, a.tv);
    case "skip":
      run(
        "UPDATE files SET status='skipped' WHERE id=? AND status IN ('pending','queued','arriving','broken')",
        a.id,
      );
      return true;
    case "keep_match":
      keepMatch(a.id);
      return true;
    case "restore":
      restore(a.id);
      return true;
    case "ignore_folder":
      ignore(a.folder);
      return true;
    case "unignore_folder":
      unignore(a.folder);
      return true;
    case "match": {
      const { id: one, ids, ...choice } = a;
      if (one) return choose(one, choice);
      need(ids, "Choose a file.");
      // Several episodes of one show: each keeps its own numbers.
      const { season, episode, ...show } = choice;
      let matched = 0;
      for (const file of ids)
        try {
          await choose(file, show);
          matched++;
        } catch (e) {
          if (!(e instanceof Missing)) throw e;
        }
      return { matched, unmatched: ids.length - matched };
    }
    case "custom":
    case "edit": {
      const m: Row = {
        title: a.title,
        description: a.description,
        year: a.year,
      };
      if (a.image) m.poster = await upload(Buffer.from(a.image, "base64"));
      if (name === "custom") {
        // An episode keeps its numbers, so that it joins the show of that name.
        const path = one("SELECT path FROM files WHERE id=?", a.id)?.path;
        const { season, episode } = parsePath(path || "");
        if (season !== null) Object.assign(m, { kind: "tv", season, episode });
        decide(a.id, m);
      } else
        run(
          "UPDATE titles SET edits=json_patch(edits,?) WHERE id=?",
          JSON.stringify(m),
          a.id,
        );
      return true;
    }
    case "refresh": {
      const t = one("SELECT metadata FROM titles WHERE id=?", a.id);
      need(t, "Unknown title.");
      const m = await details(JSON.parse(t.metadata), true);
      run("UPDATE titles SET metadata=? WHERE id=?", JSON.stringify(m), a.id);
      return true;
    }
    case "retry":
      await retry(a.id, a.keepBoth);
      return true;
    case "fix_match": {
      const { id: title, ...choice } = a;
      return fixMatch(title, choice);
    }
    case "reorganize":
      return preview(a.versions);
    case "approve":
      return apply(a.plan);
    case "settings":
      // The current folder may not exist yet. Only a new choice has to.
      need(
        a.folder === get("library") ||
          (existsSync(safe(a.folder)) &&
            statSync(safe(a.folder)).isDirectory()),
        "Choose a mounted directory.",
      );
      set("library", a.folder);
      if (a.mode) set("mode", a.mode);
      if (a.key) {
        set("key", box().seal(a.key));
        enqueueMatch();
      }
      return true;
    case "set_pin":
      run(
        "UPDATE profiles SET pin=? WHERE id=?",
        a.pin ? await hashPassword(a.pin) : null,
        c.owner,
      );
      run("UPDATE active SET unlocked=0 WHERE profile=?", c.owner);
      return true;
    case "add_profile":
      if (a.email) {
        need(a.password, "Set a password.");
        return register(a.username, a.email, a.password);
      }
      return Number(
        run("INSERT INTO profiles(name) VALUES(?)", a.username).lastInsertRowid,
      );
    default:
      throw new Problem("Unknown action.");
  }
}
