import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { createSecretBox } from "@kaperkunde/security";

export const root = resolve(process.env.MEDIA_DIR || "/data");
export const state = resolve(process.env.STATE_DIR || ".state");
let connection: DatabaseSync;
export function db() {
  if (connection) return connection;
  mkdirSync(state + "/art", { recursive: true, mode: 0o700 });
  connection = new DatabaseSync(state + "/library.db");
  connection.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY,v TEXT);
 CREATE TABLE IF NOT EXISTS profiles(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT,userId TEXT UNIQUE,pin TEXT);
 CREATE TABLE IF NOT EXISTS active(session TEXT PRIMARY KEY,profile INTEGER,unlocked INTEGER);
 CREATE TABLE IF NOT EXISTS captions(id INTEGER PRIMARY KEY,location INTEGER,path TEXT,lang TEXT);
 CREATE TABLE IF NOT EXISTS progress(profile INTEGER,title INTEGER,seconds REAL,total REAL,updated INTEGER,PRIMARY KEY(profile,title));
 CREATE TABLE IF NOT EXISTS assets(hash TEXT PRIMARY KEY,facts TEXT);
 CREATE TABLE IF NOT EXISTS streams(hash TEXT PRIMARY KEY,version INTEGER,info TEXT,layout TEXT);
 CREATE TABLE IF NOT EXISTS titles(id INTEGER PRIMARY KEY,identity TEXT UNIQUE,metadata TEXT,edits TEXT);
 CREATE TABLE IF NOT EXISTS locations(path TEXT PRIMARY KEY,hash TEXT,title INTEGER,source TEXT);
 CREATE TABLE IF NOT EXISTS jobs(id INTEGER PRIMARY KEY,folder TEXT,status TEXT,updated INTEGER,errors INTEGER DEFAULT 0);
 CREATE TABLE IF NOT EXISTS files(id INTEGER PRIMARY KEY AUTOINCREMENT,path TEXT UNIQUE,stamp TEXT,hash TEXT,match TEXT,status TEXT);
 CREATE INDEX IF NOT EXISTS by_source ON locations(source);
 CREATE INDEX IF NOT EXISTS by_hash ON locations(hash);
 CREATE INDEX IF NOT EXISTS pending_hash ON files(hash,status);
 CREATE TABLE IF NOT EXISTS plans(id TEXT PRIMARY KEY,body TEXT,status TEXT);
 CREATE TABLE IF NOT EXISTS cache(k TEXT PRIMARY KEY,data TEXT,expires INTEGER);
 CREATE TABLE IF NOT EXISTS ignored(folder TEXT PRIMARY KEY);
 CREATE TABLE IF NOT EXISTS moves(id INTEGER PRIMARY KEY,file INTEGER,source TEXT,dest TEXT,mode TEXT,at INTEGER,done INTEGER);
 CREATE TABLE IF NOT EXISTS asks(path TEXT PRIMARY KEY);
 CREATE TABLE IF NOT EXISTS commands(profile INTEGER PRIMARY KEY,body TEXT);
 `);
  // Columns added since the first release.
  for (const [table, column, type] of [
    ["files", "looked", "INTEGER DEFAULT 0"],
    ["files", "candidates", "TEXT DEFAULT '[]'"],
    ["jobs", "kind", "TEXT DEFAULT 'scan'"],
    ["files", "problem", "TEXT"],
    ["files", "claimed", "INTEGER DEFAULT 0"],
    ["files", "keep_both", "INTEGER DEFAULT 0"],
    ["files", "auto", "INTEGER DEFAULT 0"],
    // The stamp of a file that a person said to use despite a failed check.
    ["files", "trusted", "TEXT"],
    // Everything indexed before files could stay in place was put there here.
    ["locations", "placed", "INTEGER DEFAULT 1"],
    // The fingerprint behind a match: its version, the evidence, who decided
    // ('matcher' or 'person'), and why it is in doubt after a recheck.
    ["locations", "version", "INTEGER DEFAULT 0"],
    ["locations", "evidence", "TEXT"],
    ["locations", "decider", "TEXT"],
    ["locations", "doubt", "TEXT"],
    ["locations", "suggestion", "TEXT"],
    // The languages someone knows, and subs or dubs. Empty until they choose.
    ["profiles", "languages", "TEXT"],
  ])
    if (
      !connection
        .prepare("PRAGMA table_info(" + table + ")")
        .all()
        .some((c) => c.name === column)
    )
      connection.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  // Titles from before this was kept: TMDB's saved answer already has it.
  connection.exec(`UPDATE titles SET metadata=json_set(metadata,'$.originalLanguage',json_extract(c.data,'$.original_language'))
 FROM cache c WHERE json_extract(metadata,'$.originalLanguage') IS NULL
 AND c.k='/'||json_extract(metadata,'$.kind')||'/'||json_extract(metadata,'$.remote')
 AND json_extract(c.data,'$.original_language') IS NOT NULL`);
  connection
    .prepare("INSERT OR IGNORE INTO settings VALUES(?,?)")
    .run("secret", randomBytes(32).toString("base64"));
  return connection;
}
type Param = string | number | null;
export type Row = Record<string, any>;
export function all(sql: string, ...args: Param[]): Row[] {
  return db()
    .prepare(sql)
    .all(...args);
}
export function one(sql: string, ...args: Param[]): Row | undefined {
  return all(sql, ...args)[0];
}
export function run(sql: string, ...args: Param[]) {
  return db()
    .prepare(sql)
    .run(...args);
}
export function get(k: string) {
  return String(one("SELECT v FROM settings WHERE k=?", k)?.v || "");
}
export function set(k: string, v: string) {
  run("INSERT OR REPLACE INTO settings VALUES(?,?)", k, v);
}
export function box() {
  return createSecretBox({
    keyVariable: "KEY",
    label: "marrvelous",
    env: { KEY: get("secret") },
  });
}
export class Problem extends Error {}
export function need(value: unknown, msg: string): asserts value {
  if (!value) throw new Problem(msg);
}
