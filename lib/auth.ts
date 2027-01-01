import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { mcpUrls } from "@kaperkunde/auth";
import { mcpAuthPreset } from "@kaperkunde/auth/preset";
import { db, get, one, run, need, Problem } from "./core/db";
export const site = process.env.SITE_URL || "http://localhost:3000";
export const urls = mcpUrls({ siteUrl: site });
async function init() {
  const config = {
    database: db(),
    secret: get("secret"),
    baseURL: site,
    emailAndPassword: { enabled: true },
    ...mcpAuthPreset({
      urls,
      scopes: ["library"],
      loginPage: "/login",
      consentPage: "/consent",
    }),
  };
  const migrations = await getMigrations(config);
  await migrations.runMigrations();
  return betterAuth(config);
}
let ready: ReturnType<typeof init> | undefined;
export function auth() {
  return (ready ??= init());
}
export async function register(name: string, email: string, password: string) {
  const { user } = await (
    await auth()
  ).api.signUpEmail({ body: { email, password, name } });
  return Number(
    run("INSERT INTO profiles(name,userId) VALUES(?,?)", name, user.id)
      .lastInsertRowid,
  );
}
export async function context(headers: Headers) {
  const session = await (await auth()).api.getSession({ headers });
  if (!session) return null;
  const admin = one(
    "SELECT id,pin FROM profiles WHERE userId=?",
    session.user.id,
  );
  if (!admin) return null;
  const key = session.session.id,
    active = one("SELECT * FROM active WHERE session=?", key);
  return {
    key,
    owner: admin.id,
    profile: active?.profile || 0,
    admin:
      !!active && active.unlocked > Date.now() && active.profile === admin.id,
    pin: !!admin.pin,
  };
}
export type Context = NonNullable<Awaited<ReturnType<typeof context>>>;
