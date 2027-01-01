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
  pending,
  safe,
  folders,
  enqueue,
  wake,
} from "./core/media";
import { details, upload, search } from "./core/catalog";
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
  progress: z.object({
    title: id,
    seconds: z.number().nonnegative(),
    total: z.number().positive(),
    profile: id.optional(),
  }),
  list_profiles: z.object({}),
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
    id,
    remote: id,
    kind: z.enum(["movie", "tv"]),
    season: z.number().int().nonnegative().optional(),
    episode: id.optional(),
  }),
  custom: z.object({ id, ...metadata }),
  edit: z.object({ id, ...metadata }),
  refresh: z.object({ id }),
  skip: z.object({ id }),
  reorganize: z.object({ versions: z.array(id).min(1) }),
  preview: z.object({ ids: z.array(id), mode: z.enum(["move", "copy"]) }),
  approve: z.object({ plan: text }),
  settings: z.object({ folder, key: z.string().max(2000).optional() }),
  add_profile: z.object({
    username: text,
    email: z.email().optional(),
    password: z.string().min(8).optional(),
  }),
  set_pin: z.object({ pin: z.string().regex(/^(\d{4,8})?$/) }),
};
export function profiles() {
  return all("SELECT id,name,userId IS NOT NULL AS admin FROM profiles");
}
export function library(profile: number, q = "") {
  const files = all(
    "SELECT l.rowid AS id,l.path,l.title,a.facts FROM locations l JOIN assets a USING(hash)",
  );
  const groups = new Map<number, Row[]>();
  const captions = Map.groupBy(
    all("SELECT id,location,lang FROM captions"),
    (c) => Number(c.location),
  );
  for (const f of files) {
    const arr = groups.get(f.title) || [];
    arr.push({
      id: f.id,
      captions: captions.get(f.id) || [],
      ext: f.path.split(".").pop()?.toLowerCase(),
      ...JSON.parse(f.facts),
    });
    groups.set(f.title, arr);
  }
  return all(
    "SELECT t.*,p.seconds,p.total,p.updated FROM titles t LEFT JOIN progress p ON p.title=t.id AND p.profile=? ORDER BY t.id DESC",
    profile,
  )
    .map((t) => ({
      ...JSON.parse(t.metadata),
      ...JSON.parse(t.edits),
      id: t.id,
      seconds: t.seconds,
      total: t.total,
      updated: t.updated,
      versions: groups.get(t.id) || [],
    }))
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
  if (name === "progress") {
    need(one("SELECT id FROM titles WHERE id=?", a.title), "Unknown title.");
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
    case "imports":
      wake();
      return {
        files: pending(),
        job: one("SELECT * FROM jobs ORDER BY id DESC LIMIT 1"),
        library: get("library"),
        hasKey: !!get("key"),
      };
    case "search_tmdb":
      return search(a.query, a.tv);
    case "skip":
      run("UPDATE files SET status='skipped' WHERE id=?", a.id);
      return true;
    case "match": {
      const m = await details(a);
      run("UPDATE files SET match=? WHERE id=?", JSON.stringify(m), a.id);
      return m;
    }
    case "custom":
    case "edit": {
      const m: Row = {
        title: a.title,
        description: a.description,
        year: a.year,
      };
      if (a.image) m.poster = await upload(Buffer.from(a.image, "base64"));
      if (name === "custom")
        run("UPDATE files SET match=? WHERE id=?", JSON.stringify(m), a.id);
      else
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
    case "reorganize":
      return preview(a.versions, "move", true);
    case "preview":
      return preview(a.ids, a.mode);
    case "approve":
      return apply(a.plan);
    case "settings":
      need(
        existsSync(safe(a.folder)) && statSync(safe(a.folder)).isDirectory(),
        "Choose a mounted directory.",
      );
      set("library", a.folder);
      if (a.key) set("key", box().seal(a.key));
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
