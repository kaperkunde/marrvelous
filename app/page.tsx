"use client";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useRef,
  type FormEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { Button } from "@kaperkunde/ui/button";
import { oauthRedirectFrom } from "@kaperkunde/auth/forms";
import {
  arrange,
  hls,
  plan as choose,
  type Arranged,
} from "../lib/core/playable";
import {
  choices as languages,
  first,
  labels,
  languageName,
  usual,
  type Languages,
} from "../lib/core/languages";
import { nextEpisode } from "../lib/core/shows";
import {
  Gone,
  Grid,
  Home,
  Link,
  Search,
  ShowPage,
  TitleHeading,
} from "./browse";
import { here, onLeave, open, restore, useRoute } from "./navigation";
import { Tracks } from "./player";
type Item = Record<string, any>;
async function post(path: string, body: Item) {
  const r = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await r.json();
  if (!r.ok) throw Error(data.error || data.message || "Try again.");
  return data;
}
function api(name: string, a: Item = {}) {
  return post("/api/action", { name, ...a });
}
function art(id: string) {
  return id ? "/api/file?art=" + id : "";
}
function parent(path: string) {
  return path.split("/").slice(0, -1).join("/");
}
function named(m: Item) {
  return [
    m.title + (m.year ? " (" + m.year + ")" : ""),
    m.season != null ? "S" + m.season + " · E" + m.episode : null,
  ]
    .filter(Boolean)
    .join("   ·   ");
}
/** Episodes of one show share a row, so one answer settles them. */
function grouped(files: Item[]) {
  const groups = new Map<string, Item[]>();
  for (const f of files) {
    const key = f.show ? "show " + f.show + (f.problem || "") : "file " + f.id;
    groups.set(key, [...(groups.get(key) || []), f]);
  }
  return [...groups.values()];
}
function seasons(files: Item[]) {
  const all = [...new Set<number>(files.map((f) => f.guess.season))].sort(
    (a, b) => a - b,
  );
  const last = all.pop();
  return "Season " + (all.length ? all.join(", ") + " and " : "") + last;
}
function common(files: Item[]) {
  let folder = parent(files[0].path);
  while (folder && !files.every((f) => f.path.startsWith(folder + "/")))
    folder = parent(folder);
  return folder;
}
function quality(v: Item) {
  return (
    (v.height >= 2160 ? "4K UHD" : v.height + "p") +
    " · " +
    v.codec.toUpperCase()
  );
}
/** What this device says about a type. A wrong no is worse than a try. */
const answers = new Map<string, Promise<boolean>>();
function ask(type: string) {
  const known = answers.get(type);
  if (known) return known;
  const answer = (async () => {
    if (document.createElement("video").canPlayType(type)) return true;
    const kind = type.startsWith("audio/") ? "audio" : "video";
    if (type === hls || !navigator.mediaCapabilities) return false;
    const { supported } = await navigator.mediaCapabilities.decodingInfo({
      type: "file",
      [kind]:
        kind === "audio"
          ? { contentType: type }
          : {
              contentType: type,
              ...{ width: 1920, height: 1080 },
              ...{ bitrate: 8000000, framerate: 24 },
            },
    });
    return supported;
  })().catch(() => false);
  answers.set(type, answer);
  return answer;
}
/** Safari lists the sound and subtitles inside a video, and can switch them. */
const lists = () => "audioTracks" in HTMLMediaElement.prototype;
function suited(
  t: Item,
  v: Item,
  streams: Item,
  who: Languages,
  direct = true,
) {
  const beside = (v.captions ?? []).map((c: Item) => ({
    id: "file-" + c.id,
    language: c.lang,
  }));
  return arrange(
    ...([streams as any, v.ext, ask, who, t.originalLanguage] as const),
    ...([beside, lists(), direct] as const),
  );
}
function source(v: Item) {
  if (v.plan?.mode === "direct") return "/api/file?id=" + v.id;
  if (v.plan?.mode === "rewrap")
    return "/api/stream/" + v.id + "/main.m3u8?audio=" + v.plan.audio.join();
}
function Sheet({
  children,
  close,
}: {
  children: ReactNode;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog ref={ref} onCancel={close}>
      <button className="close" aria-label="Close" onClick={close}>
        ×
      </button>
      {children}
    </dialog>
  );
}
function Form({
  children,
  submit,
}: {
  children: ReactNode;
  submit: (v: Item) => Promise<any>;
}) {
  const [busy, B] = useState(false),
    [error, E] = useState("");
  async function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    B(true);
    E("");
    try {
      const fields: Item = Object.fromEntries(new FormData(e.currentTarget));
      if (fields.image instanceof File) {
        const f = fields.image;
        delete fields.image;
        if (f.size > 5000000) throw Error("Choose an image under 5 MB.");
        if (f.size)
          fields.image = await new Promise((ok, no) => {
            const reader = new FileReader();
            reader.onload = () => ok(String(reader.result).split(",")[1]);
            reader.onerror = no;
            reader.readAsDataURL(f);
          });
      }
      await submit(fields);
    } catch (e) {
      E((e as Error).message);
    } finally {
      B(false);
    }
  }
  return (
    <form onSubmit={send}>
      <fieldset disabled={busy}>{children}</fieldset>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
export default function App() {
  const route = useRoute(),
    page = route.page;
  const [info, I] = useState<Item>(),
    [data, D] = useState<Item[]>([]),
    [panel, M] = useState(""),
    [error, E] = useState(""),
    [imp, U] = useState<Item>({ files: [] }),
    [file, F] = useState<Item>({}),
    [kind, K] = useState("movie"),
    [matches, H] = useState<Item[]>([]),
    [folder, L] = useState(""),
    [dirs, R] = useState<string[]>([]),
    [plan, A] = useState<Item>(),
    [version, V] = useState<Item>(),
    [choices, C] = useState<Item[]>([]),
    [count, N] = useState(0),
    [plans, W] = useState(new Map<number, Arranged>()),
    [reason, Y] = useState("");
  const title =
    page === "title" ? data.find((x) => x.id === route.title) : undefined;
  const video = useRef<HTMLVideoElement>(null),
    last = useRef(0);
  const c = info?.session;
  const requested = useRef("import");
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const mine = info?.profiles.find((p: Item) => p.id === c?.profile)?.languages;
  const who = useMemo<Languages>(
    () =>
      mine ?? usual(typeof navigator === "object" ? navigator.languages : []),
    [JSON.stringify(mine)],
  );
  function fail(e: any) {
    if (e.message === "Administrator required.") refresh().catch(() => {});
    E(e.message || "Something went wrong.");
  }
  async function refresh() {
    const i = await api("status");
    // Together, so that an address is never judged by an empty library.
    if (i.session?.profile) D(await api("library"));
    I(i);
    return i;
  }
  async function imports() {
    U(await api("imports"));
  }
  function go(where: string) {
    M("");
    E("");
    open({ page: where });
    N(0);
    V(undefined);
    if (where === "import" || (where === "settings" && c?.owner === c?.profile))
      imports().catch(fail);
    if (where === "library") refresh().catch(fail);
  }
  /** A page opened by its address, or with the browser's buttons. */
  function arrive(admin: boolean) {
    if (!["import", "settings"].includes(here().page)) return;
    if (admin) imports().catch(fail);
    // Everyone has languages to set.
    else if (here().page === "import") open({ page: "library" }, true);
  }
  useEffect(() => {
    refresh()
      .then((i) => i.session?.profile && arrive(i.session.admin))
      .catch(fail);
  }, []);
  useEffect(() => {
    onLeave(() => {
      if (video.current) save(video.current);
      close();
      E("");
      refresh()
        .then((i) => arrive(i.session?.admin))
        .catch(fail);
    });
  });
  const ready = !!info;
  useLayoutEffect(() => {
    if (!ready) return;
    restore();
    const heading = document.querySelector("h1");
    if (page !== "search") {
      heading?.setAttribute("tabindex", "-1");
      heading?.focus({ preventScroll: true });
    }
    document.title =
      page !== "library" && heading
        ? heading.textContent + " · Marrvelous"
        : "Marrvelous";
  }, [ready, page, route.title, route.show, route.season, route.kind]);
  const working =
    ["queued", "running"].includes(imp.job?.status) ||
    imp.files.some((f: Item) => f.status !== "pending") ||
    !!imp.waiting?.length;
  useEffect(() => {
    if (page !== "import" || !working) return;
    const id = setInterval(() => imports().catch(fail), 1500);
    return () => clearInterval(id);
  }, [page, working]);
  useEffect(() => {
    if (!c?.profile) return;
    const id = setInterval(
      () =>
        api("poll")
          .then((cmd) => {
            if (!cmd || Date.now() - cmd.at > 30000) return;
            if (cmd.command === "pause") video.current?.pause();
            else {
              const t = data.find((x) => x.id === cmd.title);
              if (t) start(t);
            }
          })
          .catch(() => {}),
      5000,
    );
    return () => clearInterval(id);
  }, [c?.profile, data, plans, page, route.title]);
  // Worked out ahead, so that Play can act at once.
  useEffect(() => {
    let stale = false;
    const list = data.flatMap((t) =>
      t.versions
        .filter((v: Item) => v.streams)
        .map(async (v: Item) => [v.id, await suited(t, v, v.streams, who)]),
    );
    void Promise.all(list).then((found) => {
      if (!stale) W(new Map(found as [number, Arranged][]));
    });
    return () => {
      stale = true;
    };
  }, [data, who]);
  useEffect(() => {
    if (!count) return;
    const timer = setTimeout(() => {
      if (count === 1) {
        M("");
        V(choices[0]);
        N(0);
      } else N(count - 1);
    }, 1000);
    return () => clearTimeout(timer);
  }, [count, choices]);
  function openTitle(t: Item) {
    open({ page: "title", title: t.id });
  }
  const turn = useRef(0);
  async function start(t: Item, only?: Item) {
    const mine = ++turn.current;
    // Another title may still be playing, when started from elsewhere.
    if (video.current) save(video.current);
    openTitle(t);
    E("");
    N(0);
    M("");
    const found = new Map(plans),
      versions: Item[] = only ? [only] : t.versions;
    const unread = versions.filter((v: Item) => !found.has(v.id));
    if (unread.length) {
      // Safari only lets a player start that was touched during the tap.
      flushSync(() => V({ id: 0 }));
      video.current?.play().catch(() => {});
      let problem = "";
      await Promise.all(
        unread.map(async (v: Item) => {
          try {
            const streams = await api("streams", { version: v.id });
            v.streams = streams;
            found.set(v.id, await suited(t, v, streams, who));
          } catch (e) {
            problem = (e as Error).message;
          }
        }),
      );
      if (mine !== turn.current) return;
      W((old) => new Map([...old, ...found]));
      if (problem && !versions.some((v: Item) => found.has(v.id)))
        return stuck(problem);
    }
    const list = versions
      .map((v: Item) => ({ ...v, plan: found.get(v.id) }))
      .filter((v: Item) => v.plan && v.plan.mode !== "none")
      .sort((a: Item, b: Item) => b.height - a.height || b.bitrate - a.bitrate);
    C(list);
    if (!list.length) {
      const no = versions.map((v: Item) => found.get(v.id)).find(Boolean);
      stuck(no?.mode === "none" ? no.reason : undefined);
    } else if (list.length === 1) V(list[0]);
    else {
      V(list[0]);
      M("choose");
      N(3);
    }
  }
  function stuck(why = "You can’t watch this on this device.") {
    V(undefined);
    Y(why);
    M("unsupported");
  }
  /** The device said yes, but it did not work. */
  async function broke(v: Item) {
    const mine = turn.current;
    try {
      // Fails with the reason if the file is out of reach.
      const streams = await api("streams", { version: v.id });
      if (mine !== turn.current) return;
      if (v.plan?.mode === "direct") {
        const plan = await suited(title!, v, streams, who, false);
        if (plan.mode === "rewrap") return V({ ...v, streams, plan });
        if (plan.mode === "none") return stuck(plan.reason);
      }
      stuck();
    } catch (e) {
      if (mine === turn.current) stuck((e as Error).message);
    }
  }
  /** Other sound for this once. It plays on from the same place. */
  async function hear(v: Item, sound: number) {
    const at = video.current?.currentTime;
    const direct = v.plan.mode === "direct";
    const plan = await choose(v.streams, v.ext, ask, direct, sound, lists());
    if (plan.mode === "none") return;
    V((now) =>
      now && now.id === v.id
        ? { ...now, at, plan: { ...now.plan, ...plan } }
        : now,
    );
  }
  function save(v: HTMLVideoElement) {
    if (title && isFinite(v.duration) && v.duration > 0)
      api("progress", {
        title: title.id,
        seconds: v.ended ? 0 : v.currentTime,
        total: v.duration,
      }).catch(fail);
  }
  function close() {
    turn.current++;
    M("");
    N(0);
    V(undefined);
  }
  const toast = error && (
    <button className="toast" onClick={() => E("")}>
      {error} ×
    </button>
  );
  const logo = (
    <img className="word" src="/logo/wordmark.svg" alt="Marrvelous" />
  );
  if (!info)
    return (
      <main className="center">
        {logo}
        {error && (
          <>
            <p role="alert">{error}</p>
            <button
              onClick={() => {
                E("");
                refresh().catch(fail);
              }}
            >
              Try again
            </button>
          </>
        )}
      </main>
    );
  const oauth =
    location.pathname === "/consent" || location.pathname === "/login";
  if (!c || info.first || location.pathname === "/login")
    return (
      <main className="center">
        {logo}
        <h1>{info.first ? "Welcome" : "Sign in"}</h1>
        <Form
          submit={async (a) => {
            if (info.first) await api("setup", a);
            const res = await post("/api/auth/sign-in/email", {
              email: a.email,
              password: a.password,
              ...(oauth ? { oauth_query: location.search.slice(1) } : {}),
            });
            const redirect = oauthRedirectFrom(res);
            if (redirect) location.assign(redirect);
            else if (oauth)
              location.assign("/api/auth/oauth2/authorize" + location.search);
            else await refresh();
          }}
        >
          {info.first && (
            <input name="username" required placeholder="Your name" />
          )}
          <input
            name="email"
            type="email"
            required
            placeholder="Administrator email"
          />
          <input
            name="password"
            type="password"
            minLength={8}
            required
            placeholder="Password · 8 characters or more"
          />
          <Button type="submit">
            {info.first ? "Create administrator" : "Sign in"}
          </Button>
        </Form>
        {toast}
      </main>
    );
  if (info.keyStep && !oauth)
    return (
      // A new key, so that no typed value carries over from the account form.
      <main className="center" key="key-step">
        {logo}
        <h1>TMDB key</h1>
        <Form
          submit={async (a) => {
            await api("setup_key", a);
            await refresh();
          }}
        >
          <input
            name="key"
            type="password"
            required
            autoComplete="off"
            aria-label="TMDB key"
            placeholder="Paste your key"
          />
          <a
            href="https://www.themoviedb.org/settings/api"
            target="_blank"
            rel="noopener noreferrer"
          >
            Get a key ↗
          </a>
          <Button type="submit">Save key</Button>
          <button
            type="button"
            onClick={() => api("setup_key").then(refresh).catch(fail)}
          >
            Skip
          </button>
          <small>You can add it later in Settings.</small>
        </Form>
        {toast}
      </main>
    );
  if (oauth && c.admin)
    return (
      <main className="center">
        {logo}
        <h1>Connect to Marrvelous?</h1>
        <p>
          {new URLSearchParams(location.search).get("client_id")} will have full
          administrator access, including moving files without further
          confirmation.
        </p>
        {[true, false].map((accept) => (
          <button
            key={String(accept)}
            onClick={() =>
              post("/api/auth/oauth2/consent", {
                accept,
                oauth_query: location.search.slice(1),
              })
                .then((r) => location.assign(oauthRedirectFrom(r) || "/"))
                .catch(fail)
            }
          >
            {accept ? "Allow" : "Deny"}
          </button>
        ))}
        {toast}
      </main>
    );
  if (!c.profile || page === "profiles")
    return (
      <main className="center">
        {logo}
        <h1>Who's watching?</h1>
        <div className="row">
          {info.profiles.map((p: Item) => (
            <button
              className="profile"
              key={p.id}
              onClick={async () => {
                try {
                  await api("select", { id: p.id });
                  const i = await refresh();
                  // Otherwise the address that was asked for.
                  if (page === "profiles") open({ page: "library" }, true);
                  else arrive(i.session.admin);
                } catch (e) {
                  fail(e);
                }
              }}
            >
              <b>{p.name[0]}</b>
              {p.name}
            </button>
          ))}
        </div>
        <button
          onClick={() =>
            post("/api/auth/sign-out", {})
              .then(() => location.assign("/"))
              .catch(fail)
          }
        >
          Sign out
        </button>
        {toast}
      </main>
    );
  if (version && !panel && title) {
    const named = (list: Item[]) => {
      const names = labels(list as any);
      return list.map((t, i) => ({ ...t, label: names[i] }) as any);
    };
    const texts: Item[] = named(version.plan?.texts ?? []),
      audio: Item[] = version.streams?.audio ?? [];
    return (
      <main className="player">
        <video
          controls
          autoPlay
          playsInline
          key={title.id}
          ref={video}
          src={source(version)}
          onLoadedMetadata={(e) => {
            const from = version.at ?? title.seconds;
            if (from) e.currentTarget.currentTime = from;
          }}
          onTimeUpdate={(e) => {
            if (Date.now() - last.current > 10000) {
              save(e.currentTarget);
              last.current = Date.now();
            }
          }}
          onPause={(e) => save(e.currentTarget)}
          onEnded={(e) => save(e.currentTarget)}
          onError={() => void broke(version)}
        >
          {version.captions?.map((t: Item) => (
            <track
              key={t.id}
              kind="subtitles"
              src={"/api/file?caption=" + t.id}
              srcLang={t.lang}
              label={texts.find((x) => x.id === "file-" + t.id)?.label}
            />
          ))}
        </video>
        {version.plan && (
          <Tracks
            key={"tracks " + version.id}
            video={video}
            texts={texts as any}
            text={version.plan.text}
            sounds={named(
              audio.filter((a) => version.plan.sounds.includes(a.id)),
            )}
            sound={
              version.plan.mode === "rewrap"
                ? version.plan.audio[0]
                : (version.plan.audio ?? first(audio as any)?.id)
            }
            reload={(sound) => void hear(version, sound).catch(fail)}
          />
        )}
        <button
          onClick={() => {
            if (video.current) save(video.current);
            close();
            refresh().catch(fail);
          }}
        >
          ‹ {title.title}
        </button>
      </main>
    );
  }
  const admin = async (where: string) => {
    if (!c.admin) {
      if (c.pin) {
        requested.current = where;
        M("unlock");
        return;
      }
      await api("unlock");
      await refresh();
    }
    go(where);
  };
  const next = title && nextEpisode(data, title);
  const show = panel || (oauth && !c.admin);
  const questions = grouped(
    imp.files.filter((f: Item) => f.status === "pending"),
  );
  const busy = imp.files.filter((f: Item) => f.status !== "pending");
  const doubted = grouped(
    (imp.unsure || []).map((f: Item) => ({ ...f, status: "pending" })),
  );
  const asked = questions.length + doubted.length + (imp.broken?.length || 0);
  const unscanned =
    imp.library != null &&
    !imp.job &&
    !imp.files.length &&
    !imp.waiting?.length &&
    !imp.broken?.length &&
    !imp.unsure?.length;
  async function pick(path: string) {
    R(await api("list_folders", { folder: path }));
    L(path);
    M("folders");
  }
  function done() {
    close();
    return imports().then(refresh);
  }
  function match(m: Item, which: Item) {
    const { remote, kind, season, episode } = m;
    if (which.fix)
      return (async () => {
        let kept = 0;
        // Several episodes of a show keep their own numbers.
        for (const x of which.fix) {
          const own = which.fix.length > 1 ? x : { season, episode };
          const fixed = await api("fix_match", {
            id: x.id,
            remote,
            kind,
            season: own.season ?? undefined,
            episode: own.episode ?? undefined,
          });
          kept += fixed.kept;
          // It may have joined a title that was already there.
          if (page === "title") open({ page, title: fixed.title }, true);
        }
        await done();
        if (kept) E("Match fixed. A file kept its old name.");
      })().catch(fail);
    return api("match", {
      remote,
      kind,
      ...(which.ids ? {} : { season, episode }),
      ...which,
    })
      .then(done)
      .catch(fail);
  }
  function fix(t: Item) {
    F({
      fix: [{ id: t.id }],
      match: t,
      guess: { title: t.title, season: t.season, episode: t.episode },
    });
    H([]);
    K(t.kind || "movie");
    M("match");
  }
  /** Changes apply at once. */
  function speak(change: Partial<Languages>) {
    const languages = { ...who, ...change };
    I((i) => ({
      ...i,
      profiles: i!.profiles.map((p: Item) =>
        p.id === c.profile ? { ...p, languages } : p,
      ),
    }));
    // One after the other, so that the last tap is what is kept.
    saving.current = saving.current
      .then(() => api("set_languages", languages))
      .catch((e) => {
        fail(e);
        return refresh();
      })
      .catch(() => {});
  }
  const administration = () => (
    <>
      <h2>Library</h2>
      <button onClick={() => pick("").catch(fail)}>Choose folder</button>
      <Form
        key={imp.library + imp.mode}
        submit={async (a) => {
          await api("settings", a);
          await imports();
          go("import");
        }}
      >
        <label>
          Folder under /data
          <input name="folder" defaultValue={imp.library} placeholder="Media" />
        </label>
        <label>
          Importing
          <select name="mode" defaultValue={imp.mode}>
            <option value="move">Move files</option>
            <option value="copy">Copy files</option>
          </select>
        </label>
        <input
          type="password"
          name="key"
          placeholder={imp.hasKey ? "Replace TMDB key" : "TMDB key"}
        />
        <button className="primary">Save</button>
      </Form>
      <p>
        This product uses the TMDB API but is not endorsed or certified by TMDB.
      </p>
      {!!imp.ignored?.length && (
        <>
          <h2>Ignored folders</h2>
          {imp.ignored.map((path: string) => (
            <div className="line" key={path}>
              /data/{path}
              <button
                onClick={() =>
                  api("unignore_folder", { folder: path })
                    .then(imports)
                    .catch(fail)
                }
              >
                Stop ignoring
              </button>
            </div>
          ))}
        </>
      )}
      {!!imp.skipped?.length && (
        <>
          <h2>Skipped files</h2>
          {imp.skipped.map((f: Item) => (
            <div className="line" key={f.id}>
              /data/{f.path}
              <button
                onClick={() =>
                  api("restore", { id: f.id }).then(imports).catch(fail)
                }
              >
                Bring back
              </button>
            </div>
          ))}
        </>
      )}
      {!!imp.aside?.length && (
        <>
          <h2>Left alone</h2>
          {imp.aside.map((f: Item) => (
            <div className="line" key={f.id}>
              <div className="what">
                /data/{f.path}
                <small>{f.status === "copy" ? "Copy" : "Extra"}</small>
              </div>
              {f.status === "extra" && (
                <button
                  onClick={() =>
                    api("restore", { id: f.id }).then(imports).catch(fail)
                  }
                >
                  Bring back
                </button>
              )}
            </div>
          ))}
        </>
      )}
      <h2>Profiles</h2>
      {info.profiles.map((p: Item) => (
        <p key={p.id}>
          {p.name} · {p.admin ? "Administrator" : "Viewer"}
        </p>
      ))}
      <Form
        submit={async (a) => {
          await api("add_profile", {
            username: a.username,
            ...(a.email ? { email: a.email, password: a.password } : {}),
          });
          await refresh();
          go("profiles");
        }}
      >
        <input name="username" required placeholder="Name" />
        <label>
          Administrators only
          <input name="email" placeholder="Email" type="email" />
          <input name="password" type="password" placeholder="Password" />
        </label>
        <button>Add profile</button>
      </Form>
      <h2>Administrator PIN</h2>
      <Form
        submit={async (a) => {
          await api("set_pin", a);
          await refresh();
          go("library");
        }}
      >
        <input
          name="pin"
          type="password"
          inputMode="numeric"
          placeholder="4–8 digits or blank to remove"
        />
        <button>Save PIN</button>
      </Form>
    </>
  );
  const canPlay = (v: Item) => plans.get(v.id)?.mode !== "none";
  const target = panel === "edit" ? title : file.match;
  return (
    <>
      {toast}
      <header>
        <button aria-label="Home" onClick={() => go("library")}>
          <img width={44} src="/logo/mark.svg" alt="" />
        </button>
        <button onClick={() => go("library")}>Library</button>
        {c.owner === c.profile && (
          <>
            <button onClick={() => admin("import").catch(fail)}>Import</button>
          </>
        )}
        <button
          aria-label="Settings"
          onClick={() =>
            c.owner === c.profile
              ? admin("settings").catch(fail)
              : go("settings")
          }
        >
          ⚙
        </button>
        <button aria-label="Search" onClick={() => go("search")}>
          ⌕
        </button>
        <button
          className="avatar"
          aria-label="Switch profiles"
          onClick={() =>
            api("select", { id: c.profile })
              .then(() => {
                go("profiles");
                refresh();
              })
              .catch(fail)
          }
        >
          {info.profiles.find((p: Item) => p.id === c.profile)?.name[0]}
        </button>
      </header>
      {page === "search" && <Search items={data} query={route.query || ""} />}
      {page === "browse" && <Grid items={data} kind={route.kind!} />}
      {page === "show" && (
        <ShowPage
          items={data}
          id={route.show!}
          season={route.season}
          start={start}
        />
      )}
      {page === "library" && (
        <Home
          items={data}
          start={start}
          empty={
            <main className="center">
              {logo}
              <h1>Your library</h1>
              {c.owner === c.profile ? (
                <button
                  className="primary"
                  onClick={() => admin("import").catch(fail)}
                >
                  Import
                </button>
              ) : (
                <p>No titles yet</p>
              )}
            </main>
          }
        />
      )}
      {page === "title" &&
        (title ? (
          <>
            <div
              className="hero"
              style={{
                backgroundImage:
                  "linear-gradient(0deg,#0b1b45,transparent 58%),linear-gradient(90deg,rgba(5,15,45,.95),transparent),url(" +
                  art(title.backdrop || title.poster) +
                  ")",
              }}
            >
              <div>
                <TitleHeading item={title} items={data} />
                {title && (
                  <>
                    <p>{title.description}</p>
                    <small>
                      {Array.from(
                        new Set<string>(
                          title.versions.flatMap((v: Item) =>
                            v.tracks.map(
                              (a: Item) =>
                                (a.type === "audio" ? "Audio" : "Subtitles") +
                                " · " +
                                a.language,
                            ),
                          ),
                        ),
                      ).join("　")}
                    </small>
                  </>
                )}
                <div className="row">
                  <button className="primary" onClick={() => start(title)}>
                    ▶　{title.seconds ? "Resume" : "Play"}
                  </button>
                  {title && (
                    <button
                      onClick={() => {
                        C(title.versions);
                        M("quality");
                      }}
                    >
                      Quality
                    </button>
                  )}
                  {next && (
                    <Link
                      className="button"
                      to={{ page: "title", title: next.id }}
                    >
                      Next episode
                    </Link>
                  )}
                  {title && c.admin && (
                    <button onClick={() => M("edit")}>Edit</button>
                  )}
                </div>
              </div>
            </div>
          </>
        ) : (
          <Gone />
        ))}
      {page === "import" && (
        <main>
          <div className="row">
            {!unscanned && (
              <button onClick={() => pick("").catch(fail)}>Scan folder</button>
            )}
            <button onClick={() => go("settings")}>Settings</button>
          </div>
          <h1>
            {unscanned
              ? "Nothing scanned yet"
              : asked
                ? asked + (asked > 1 ? " questions" : " question")
                : busy.length
                  ? "Importing…"
                  : imp.waiting?.length
                    ? "Waiting"
                    : "All done"}
          </h1>
          {unscanned && (
            <button className="primary" onClick={() => pick("").catch(fail)}>
              Choose folder
            </button>
          )}
          {imp.job && (
            <p>
              {["running", "queued"].includes(imp.job.status)
                ? imp.job.kind === "scan"
                  ? "Scanning…"
                  : "Matching…"
                : imp.job.status === "failed"
                  ? imp.job.kind !== "scan"
                    ? "Matching failed. Check your TMDB key."
                    : "Scan failed. Check your mount."
                  : imp.job.kind === "scan"
                    ? "Scan complete"
                    : "Matching complete"}
              {imp.job.errors ? " · " + imp.job.errors + " unreadable" : ""}
            </p>
          )}
          {!imp.hasKey && !unscanned && (
            <button onClick={() => go("settings")}>Add TMDB key</button>
          )}
          {doubted.map((group) => {
            const f = group[0],
              many = group.length > 1;
            const other =
              f.suggestion && f.suggestion.remote !== f.current.remote;
            const fixes = group.map((x) => ({
              id: x.id,
              season: x.guess.season,
              episode: x.guess.episode,
            }));
            return (
              <div className="line" key={"unsure " + f.id}>
                <div className="what">
                  <strong>
                    {named({
                      ...f.current,
                      ...(many ? { season: undefined } : {}),
                    })}
                  </strong>
                  <p role="alert">
                    {f.problem}
                    {other &&
                      " Is it " +
                        named({ ...f.suggestion, season: undefined }) +
                        "?"}
                  </p>
                  <small>
                    {many
                      ? group.length + " episodes · " + seasons(group)
                      : f.path}
                  </small>
                </div>
                <div className="row">
                  {other && (
                    <button
                      className="primary"
                      onClick={() =>
                        match(
                          {
                            ...f.suggestion,
                            season: f.guess.season ?? undefined,
                            episode: f.guess.episode ?? undefined,
                          },
                          { fix: fixes },
                        )
                      }
                    >
                      Yes
                    </button>
                  )}
                  <button
                    onClick={async () => {
                      try {
                        for (const x of group)
                          await api("keep_match", { id: x.id });
                        await imports();
                      } catch (e) {
                        fail(e);
                      }
                    }}
                  >
                    Keep
                  </button>
                  <button
                    onClick={() => {
                      F({ fix: fixes, guess: f.guess });
                      H(f.suggestion ? [f.suggestion] : []);
                      K(f.current.kind || "movie");
                      M("match");
                    }}
                  >
                    Change
                  </button>
                </div>
              </div>
            );
          })}
          {imp.broken?.map((f: Item) => (
            <div className="line" key={f.id}>
              <div className="what">
                <strong>{f.path.split("/").pop()}</strong>
                <p role="alert">{f.problem}</p>
                <small>{f.path}</small>
              </div>
              <div className="row">
                {f.hash && (
                  <button
                    onClick={() =>
                      api("restore", { id: f.id }).then(imports).catch(fail)
                    }
                  >
                    Use anyway
                  </button>
                )}
                <button
                  onClick={() =>
                    api("skip", { id: f.id }).then(imports).catch(fail)
                  }
                >
                  Skip
                </button>
                <button
                  onClick={() => {
                    F(f);
                    M("ignore");
                  }}
                >
                  Ignore folder
                </button>
              </div>
            </div>
          ))}
          {imp.waiting?.map((f: Item) => (
            <div className="line" key={f.id}>
              <div className="what">
                <strong>{f.path.split("/").pop()}</strong>
                <small>{f.problem}</small>
              </div>
              <div className="row">
                <button
                  onClick={() =>
                    api("skip", { id: f.id }).then(imports).catch(fail)
                  }
                >
                  Skip
                </button>
                <button
                  onClick={() => {
                    F(f);
                    M("ignore");
                  }}
                >
                  Ignore folder
                </button>
              </div>
            </div>
          ))}
          {busy.map((f: Item) => (
            <div className="line" key={f.id}>
              <div className="what">
                <strong>{named(f.match)}</strong>
                <small>Importing…</small>
              </div>
            </div>
          ))}
          {questions.map((group) => {
            const f = group[0],
              many = group.length > 1,
              ids = group.map((x) => x.id),
              known = group.find((x) => x.match || x.candidates[0]) || f,
              best = known.match || known.candidates[0];
            return (
              <div className="line" key={f.id}>
                {f.match?.poster && (
                  <img className="thumb" src={art(f.match.poster)} alt="" />
                )}
                <div className="what">
                  <strong>
                    {best
                      ? named({
                          ...best,
                          ...(many ? { season: undefined } : {}),
                        }) + (f.problem ? "" : "?")
                      : many
                        ? f.guess.title
                        : f.path.split("/").pop()}
                  </strong>
                  {f.problem && <p role="alert">{f.problem}</p>}
                  <small>
                    {many
                      ? group.length + " episodes · " + seasons(group)
                      : f.path + " · " + quality(f.facts)}
                    {f.guess.several ? " · Several episodes" : ""}
                  </small>
                </div>
                <div className="row">
                  {best && (
                    <button
                      className="primary"
                      onClick={() =>
                        f.match && !many
                          ? api("retry", {
                              id: f.id,
                              keepBoth: f.problem?.startsWith("A different"),
                            })
                              .then(done)
                              .catch(fail)
                          : match(best, many ? { ids } : { id: f.id })
                      }
                    >
                      {!f.problem
                        ? "Yes"
                        : f.problem.startsWith("A different")
                          ? "Keep both"
                          : "Retry"}
                    </button>
                  )}
                  <button
                    onClick={() => {
                      F({ ...f, ids: many ? ids : undefined });
                      H(known.candidates);
                      K(
                        f.match?.kind ||
                          (f.guess.season != null ? "tv" : "movie"),
                      );
                      M("match");
                    }}
                  >
                    {best ? "Change" : "Match"}
                  </button>
                  {!many && (
                    <>
                      <button
                        onClick={() => {
                          F(f);
                          M("custom");
                        }}
                      >
                        Name it
                      </button>
                      <button
                        onClick={() =>
                          api("skip", { id: f.id }).then(imports).catch(fail)
                        }
                      >
                        Skip
                      </button>
                    </>
                  )}
                  <button
                    onClick={() => {
                      F({ path: many ? common(group) + "/" : f.path });
                      M("ignore");
                    }}
                  >
                    Ignore folder
                  </button>
                </div>
              </div>
            );
          })}
        </main>
      )}
      {page === "settings" && (
        <main>
          <h1>Settings</h1>
          <h2>Languages you know</h2>
          {who.speak.map((code) => (
            <div className="line" key={code}>
              {languageName(code)}
              {who.speak.length > 1 && (
                <button
                  aria-label={"Remove " + languageName(code)}
                  onClick={() =>
                    speak({ speak: who.speak.filter((x) => x !== code) })
                  }
                >
                  ×
                </button>
              )}
            </div>
          ))}
          <p>
            <select
              aria-label="Add a language"
              value=""
              onChange={(e) => speak({ speak: [...who.speak, e.target.value] })}
            >
              <option value="" disabled>
                Add a language
              </option>
              {languages
                .filter((code) => !who.speak.includes(code))
                .map((code) => [languageName(code), code])
                .sort()
                .map(([name, code]) => (
                  <option key={code} value={code}>
                    {name}
                  </option>
                ))}
            </select>
          </p>
          <h2>Which is better?</h2>
          <div className="row" role="group" aria-label="Which is better?">
            {(["subs", "dubs"] as const).map((foreign) => (
              <button
                key={foreign}
                className={who.foreign === foreign ? "chosen" : ""}
                aria-pressed={who.foreign === foreign}
                onClick={() => speak({ foreign })}
              >
                {foreign === "subs" ? "Subs" : "Dubs"}
              </button>
            ))}
          </div>
          {c.admin && administration()}
        </main>
      )}
      {show && (
        <Sheet close={() => (oauth ? location.assign("/") : close())}>
          {(panel === "unlock" || oauth) && (
            <Form
              submit={async (a) => {
                await api("unlock", a);
                await refresh();
                close();
                if (!oauth) go(requested.current);
              }}
            >
              <h2>Administrator access</h2>
              {c.pin && (
                <input name="pin" type="password" placeholder="PIN" required />
              )}
              <button>Unlock</button>
            </Form>
          )}
          {panel === "folders" && (
            <>
              <h2>/data/{folder}</h2>
              <button
                className="primary"
                onClick={() =>
                  (page === "settings"
                    ? api("settings", { folder })
                    : api("scan", { folder })
                  )
                    .then(() => {
                      close();
                      imports();
                    })
                    .catch(fail)
                }
              >
                {page === "settings" ? "Use this folder" : "Scan here"}
              </button>
              {folder && (
                <button
                  onClick={() =>
                    pick(folder.split("/").slice(0, -1).join("/")).catch(fail)
                  }
                >
                  Back
                </button>
              )}
              {dirs.map((d) => (
                <div key={d}>
                  <button onClick={() => pick(d).catch(fail)}>
                    {d.split("/").pop()} ›
                  </button>
                </div>
              ))}
            </>
          )}
          {panel === "review" && plan && (
            <>
              <h2>Reorganize {plan.changes.length}?</h2>
              {plan.changes.map((f: Item) => (
                <div key={f.id} className="change">
                  <small>{f.path}</small>→ {f.dest}
                </div>
              ))}
              <Form
                submit={async () => {
                  const results = await api("approve", { plan: plan.id });
                  const issue = results.find((r: Item) => r.error);
                  if (issue) throw Error(issue.error);
                  close();
                  await refresh();
                }}
              >
                <button className="primary">Confirm move</button>
              </Form>
            </>
          )}
          {panel === "ignore" && (
            <>
              <h2>
                {parent(file.path)
                  ? "Ignore this folder?"
                  : "Ignore everything?"}
              </h2>
              <p>/data/{parent(file.path)}</p>
              <button
                className="primary"
                onClick={() =>
                  api("ignore_folder", { folder: parent(file.path) })
                    .then(() => {
                      close();
                      return imports();
                    })
                    .catch(fail)
                }
              >
                Ignore
              </button>
            </>
          )}
          {panel === "match" && (
            <>
              <h2>{file.fix ? "Fix match" : "Find a match"}</h2>
              {matches.map((m) => (
                <p key={m.remote}>
                  <button
                    onClick={() =>
                      match(
                        m,
                        file.fix
                          ? { fix: file.fix }
                          : file.ids
                            ? { ids: file.ids }
                            : { id: file.id },
                      )
                    }
                  >
                    {m.title} ({m.year})
                  </button>
                </p>
              ))}
              <Form
                submit={async (a) => {
                  const rows = await api("search_tmdb", {
                    query: a.query,
                    tv: a.kind === "tv",
                  });
                  H(
                    rows.map((m: Item) => ({
                      ...m,
                      ...(m.kind === "tv"
                        ? {
                            season: Number(a.season),
                            episode: Number(a.episode),
                          }
                        : {}),
                    })),
                  );
                  if (!rows.length) throw Error("No matches.");
                }}
              >
                <input name="query" required defaultValue={file.guess.title} />
                <select
                  name="kind"
                  aria-label="Type"
                  value={kind}
                  onChange={(e) => K(e.target.value)}
                >
                  <option value="movie">Movie</option>
                  <option value="tv">TV show</option>
                </select>
                {kind === "tv" && (
                  <div className="row">
                    <label>
                      Season
                      <input
                        name="season"
                        type="number"
                        defaultValue={
                          file.match?.season ?? file.guess.season ?? 1
                        }
                      />
                    </label>
                    <label>
                      Episode
                      <input
                        name="episode"
                        type="number"
                        defaultValue={
                          file.match?.episode ?? file.guess.episode ?? 1
                        }
                      />
                    </label>
                  </div>
                )}
                <button>Search TMDB</button>
              </Form>
            </>
          )}
          {["custom", "edit"].includes(panel) && (
            <>
              <h2>{panel === "custom" ? "Name it" : "Edit details"}</h2>
              <Form
                submit={async (a) => {
                  await api(panel, {
                    id: panel === "edit" ? title!.id : file.id,
                    ...a,
                  });
                  await done();
                }}
              >
                <input
                  required
                  name="title"
                  defaultValue={
                    target?.title ??
                    (file.guess?.season != null ? file.guess.title : undefined)
                  }
                  placeholder="Title"
                />
                <input
                  name="year"
                  defaultValue={target?.year}
                  placeholder="Year"
                />
                <textarea
                  name="description"
                  defaultValue={target?.description}
                  placeholder="Description"
                />
                <label>
                  Artwork
                  <input name="image" type="file" accept="image/*" />
                </label>
                <button className="primary">Save</button>
              </Form>
              <div className="row">
                {panel === "edit" && title && (
                  <button onClick={() => fix(title)}>Fix match</button>
                )}
                {panel === "edit" && title && (
                  <button
                    onClick={() =>
                      api("reorganize", {
                        versions: title.versions.map((v: Item) => v.id),
                      })
                        .then((plan) => {
                          A(plan);
                          M("review");
                        })
                        .catch(fail)
                    }
                  >
                    Reorganize files
                  </button>
                )}
                {panel === "edit" && title?.remote && (
                  <button
                    onClick={() =>
                      api("refresh", { id: title.id })
                        .then(() => {
                          close();
                          refresh();
                        })
                        .catch(fail)
                    }
                  >
                    Refresh metadata
                  </button>
                )}
              </div>
            </>
          )}
          {panel === "unsupported" && <h2>{reason}</h2>}
          {["quality", "choose"].includes(panel) && (
            <div onPointerDown={() => N(0)} onKeyDown={() => N(0)}>
              <h2>
                {panel === "quality"
                  ? "Quality"
                  : count
                    ? "Playing in " + count
                    : "Choose a version"}
              </h2>
              {choices.map((v, i) => (
                <div key={v.id} className="change">
                  <h3>
                    {quality(v)}{" "}
                    {panel === "choose" && !i ? " · Recommended" : ""}
                  </h3>
                  <p>
                    {v.width} × {v.height} · {(v.size / 1e9).toFixed(2)} GB
                  </p>
                  {v.tracks.map((a: Item, j: number) => (
                    <small key={j}>
                      {a.type} · {a.language} · {a.codec}{" "}
                      {a.channels && a.channels + " channels"}
                    </small>
                  ))}
                  <button
                    className={!i ? "primary" : ""}
                    disabled={!canPlay(v)}
                    onClick={() => title && start(title, v)}
                  >
                    {canPlay(v) ? "Play this version" : "Unavailable"}
                  </button>
                </div>
              ))}
            </div>
          )}
          {error && <p role="alert">{error}</p>}
        </Sheet>
      )}
    </>
  );
}
