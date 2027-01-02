import { context, register, site } from "../../../lib/auth";
import { originProblem } from "../../../lib/core/site";
import { one, run, get, set, box, Problem, need } from "../../../lib/core/db";
import { action, profiles } from "../../../lib/actions";
import {
  mediaFolders,
  enqueue,
  enqueueMatch,
  wake,
} from "../../../lib/core/media";
import { prepareLibrary } from "../../../lib/core/stream";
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
        })
        .parse(a);
      need(
        run(
          "INSERT OR IGNORE INTO settings VALUES('creating',?)",
          String(Date.now()),
        ).changes,
        "Setup already in progress.",
      );
      try {
        await register(user.username, user.email, user.password);
        // The first scan waits for the key step, so that it can match.
        set("setup", "key");
        // Imports go to the media folder, made on the first one if needed.
        try {
          set("library", mediaFolders().library);
        } catch {
          set("library", "Media"); // The mount can be added later.
        }
        return Response.json(true);
      } finally {
        run("DELETE FROM settings WHERE k='creating'");
      }
    }
    const c = await context(req.headers);
    if (name === "status" && c) {
      wake();
      prepareLibrary();
    }
    if (name === "status")
      return Response.json({
        first,
        session: c
          ? { profile: c.profile, owner: c.owner, admin: c.admin, pin: c.pin }
          : null,
        profiles: c ? profiles() : [],
        ...(c && get("setup") === "key" ? { keyStep: true } : {}),
      });
    need(c, "Sign in again.");
    // Only administrators have a session. No profile is selected yet.
    if (name === "setup_key") {
      const { key } = z
        .object({ key: z.string().max(2000).optional() })
        .parse(a);
      if (get("setup") !== "key") {
        need(!key, "Add the key in Settings.");
        return Response.json(true);
      }
      if (key) {
        set("key", box().seal(key));
        enqueueMatch();
      }
      set("setup", "");
      try {
        mediaFolders().scan.forEach(enqueue);
      } catch {
        /* mount can be added later */
      }
      return Response.json(true);
    }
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
