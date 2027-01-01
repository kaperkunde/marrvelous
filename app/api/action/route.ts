import { context, register, site } from "../../../lib/auth";
import { originProblem } from "../../../lib/core/site";
import { one, run, get, set, box, Problem, need } from "../../../lib/core/db";
import { action, profiles } from "../../../lib/actions";
import { safe, folders, enqueue, wake } from "../../../lib/core/media";
import { statSync } from "node:fs";
import { z } from "zod";
export async function POST(req: Request) {
  try {
    const problem = originProblem(site, req.headers.get("origin"));
    need(!problem, problem!);
    need(req.headers.get("content-type") === "application/json", "Send JSON.");
    const { name, ...a } = await req.json();
    const first = !one("SELECT id FROM profiles LIMIT 1");
    if (first && name === "setup") {
      run(
        "DELETE FROM settings WHERE k='creating' AND CAST(v AS INTEGER)<?",
        Date.now() - 300000,
      );
      const user = z
        .object({
          email: z.email(),
          password: z.string().min(8),
          username: z.string().trim().min(1).max(100),
          library: z.string().max(800).optional(),
          key: z.string().optional(),
        })
        .parse(a);
      if (user.library?.trim())
        need(
          statSync(safe(user.library.trim()), {
            throwIfNoEntry: false,
          })?.isDirectory(),
          "Choose an existing folder under /data.",
        );

      need(
        run(
          "INSERT OR IGNORE INTO settings VALUES('creating',?)",
          String(Date.now()),
        ).changes,
        "Setup already in progress.",
      );
      try {
        await register(user.username, user.email, user.password);
        if (user.key) set("key", box().seal(user.key));
        try {
          const choices = await folders("");
          const library =
            user.library?.trim() ||
            choices.find((n) => n.toLowerCase() === "media") ||
            "";
          set("library", library);
          enqueue("");
        } catch {
          /* mount can be added later */
        }
        return Response.json(true);
      } finally {
        run("DELETE FROM settings WHERE k='creating'");
      }
    }
    const c = await context(req.headers);
    if (name === "status" && c) wake();
    if (name === "status")
      return Response.json({
        first,
        session: c
          ? { profile: c.profile, owner: c.owner, admin: c.admin, pin: c.pin }
          : null,
        profiles: c ? profiles() : [],
      });
    need(c, "Sign in again.");
    if (name === "poll") {
      const cmd = one(
        "DELETE FROM commands WHERE profile=? RETURNING body",
        c.profile,
      );
      return Response.json(cmd ? JSON.parse(cmd.body) : null);
    }
    return Response.json(await action(c, name, a));
  } catch (e) {
    return Response.json(
      {
        error:
          e instanceof Problem
            ? e.message
            : e instanceof z.ZodError
              ? e.issues[0].message
              : "Could not complete that action. Check the details and try again.",
      },
      { status: 400 },
    );
  }
}
