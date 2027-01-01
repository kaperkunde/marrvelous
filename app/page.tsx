"use client";
import {
  useEffect,
  useState,
  useRef,
  type FormEvent,
  type ReactNode,
} from "react";
import { Button } from "@kaperkunde/ui/button";
import { oauthRedirectFrom } from "@kaperkunde/auth/forms";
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
function caption(t: Item) {
  return [
    t.year,
    t.season != null ? "S" + t.season + " · E" + t.episode : null,
    t.subtitle,
  ]
    .filter(Boolean)
    .join("   ·   ");
}
function quality(v: Item) {
  return (
    (v.height >= 2160 ? "4K UHD" : v.height + "p") +
    " · " +
    v.codec.toUpperCase()
  );
}
function playable(v: Item) {
  const mime: Item = {
    mp4: "mp4",
    m4v: "mp4",
    webm: "webm",
    mov: "quicktime",
    mkv: "x-matroska",
    ogv: "ogg",
  };
  const codec: Item = {
    h264: "avc1.42E01E",
    hevc: "hvc1.1.6.L93.B0",
    av1: "av01.0.05M.08",
    vp9: "vp9",
    vp8: "vp8",
  };
  const audio: Item = {
    aac: "mp4a.40.2",
    ac3: "ac-3",
    eac3: "ec-3",
    opus: "opus",
    vorbis: "vorbis",
    mp3: "mp3",
  };
  const a = v.tracks.find((x: Item) => x.type === "audio");
  const list = [codec[v.codec], a && audio[a.codec]].filter(Boolean).join(", ");
  return (
    mime[v.ext] &&
    document
      .createElement("video")
      .canPlayType(
        "video/" + mime[v.ext] + (list ? '; codecs="' + list + '"' : ""),
      )
  );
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
  const [info, I] = useState<Item>(),
    [page, P] = useState("library"),
    [data, D] = useState<Item[]>([]),
    [title, T] = useState<Item>(),
    [panel, M] = useState(""),
    [error, E] = useState(""),
    [query, Q] = useState(""),
    [imp, U] = useState<Item>({ files: [] }),
    [file, F] = useState<Item>({}),
    [matches, H] = useState<Item[]>([]),
    [folder, L] = useState(""),
    [dirs, R] = useState<string[]>([]),
    [plan, A] = useState<Item>(),
    [selected, S] = useState<number[]>([]),
    [version, V] = useState<Item>(),
    [choices, C] = useState<Item[]>([]),
    [count, N] = useState(0),
    [outcomes, O] = useState<Item[]>([]);
  const video = useRef<HTMLVideoElement>(null),
    last = useRef(0);
  const c = info?.session;
  const requested = useRef("import");
  function fail(e: any) {
    if (e.message === "Administrator required.") refresh().catch(() => {});
    E(e.message || "Something went wrong.");
  }
  async function refresh() {
    const i = await api("status");
    I(i);
    if (i.session?.profile) {
      const rows = await api("library");
      D(rows);
      T((prev) => rows.find((x: Item) => x.id === prev?.id));
    }
  }
  async function imports() {
    U(await api("imports"));
  }
  function go(where: string) {
    M("");
    E("");
    P(where);
    Q("");
    N(0);
    V(undefined);
    T(undefined);
    if (["import", "settings"].includes(where)) imports().catch(fail);
    if (where === "library") refresh().catch(fail);
  }
  useEffect(() => {
    refresh().catch(fail);
  }, []);
  useEffect(() => {
    if (page !== "import" || !["queued", "running"].includes(imp.job?.status))
      return;
    const id = setInterval(() => imports().catch(fail), 1500);
    return () => clearInterval(id);
  }, [page, imp.job?.status]);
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
  }, [c?.profile, data]);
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
  function start(t: Item) {
    T(t);
    P("title");
    E("");
    const list = t.versions
      .filter(playable)
      .sort((a: Item, b: Item) => b.height - a.height || b.bitrate - a.bitrate);
    C(list);
    N(0);
    M("");
    if (!list.length) M("unsupported");
    else if (list.length === 1) V(list[0]);
    else {
      V(list[0]);
      M("choose");
      N(3);
    }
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
          {info.first && (
            <>
              <input
                name="key"
                type="password"
                placeholder="TMDB key (optional)"
              />
              <label>
                Library folder under /data
                <input
                  name="library"
                  placeholder="Media if present, otherwise /data"
                />
              </label>
              <a
                href="https://www.themoviedb.org/settings/api"
                target="_blank"
                rel="noreferrer"
              >
                Get a TMDB API key ↗
              </a>
            </>
          )}
          <Button type="submit">
            {info.first ? "Create administrator" : "Sign in"}
          </Button>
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
                  await refresh();
                  P("library");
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
  if (version && !panel && title)
    return (
      <main className="player">
        <video
          controls
          autoPlay
          playsInline
          key={version.id}
          ref={video}
          src={"/api/file?id=" + version.id}
          onLoadedMetadata={(e) => {
            if (title.seconds) e.currentTarget.currentTime = title.seconds;
          }}
          onTimeUpdate={(e) => {
            if (Date.now() - last.current > 10000) {
              save(e.currentTarget);
              last.current = Date.now();
            }
          }}
          onPause={(e) => save(e.currentTarget)}
          onEnded={(e) => save(e.currentTarget)}
          onError={() => {
            V(undefined);
            M("unsupported");
          }}
        >
          {version.captions?.map((t: Item) => (
            <track
              key={t.id}
              kind="subtitles"
              src={"/api/file?caption=" + t.id}
              srcLang={t.lang}
              label={t.lang}
            />
          ))}
        </video>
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
  const show = panel || (oauth && !c.admin);
  const filtered = data.filter((t) =>
    t.title.toLowerCase().includes(query.toLowerCase()),
  );
  const recent = filtered
    .filter((t) => t.seconds > 0)
    .sort((a, b) => b.updated - a.updated);
  const hero = title || recent[0] || filtered[0];
  const ready = imp.files.filter((f: Item) => f.match && !f.duplicates);
  function openTitle(t: Item) {
    P("title");
    T(t);
    Q("");
    window.scrollTo(0, 0);
  }
  function posters(rows: Item[], label: string) {
    return (
      rows.length > 0 && (
        <section>
          <h2>{label}</h2>
          <div className="posters">
            {rows.map((t) => (
              <button key={t.id} onClick={() => openTitle(t)}>
                <div
                  className="poster"
                  style={{
                    backgroundImage: t.poster
                      ? "url(" + art(t.poster) + ")"
                      : undefined,
                  }}
                >
                  {!t.poster && <b>{t.title}</b>}
                  {!!t.seconds && <progress value={t.seconds} max={t.total} />}
                </div>
                {t.title}
                <small>{caption(t)}</small>
              </button>
            ))}
          </div>
        </section>
      )
    );
  }
  async function pick(path: string) {
    R(await api("list_folders", { folder: path }));
    L(path);
    M("folders");
  }
  async function review(ids: number[], mode = "move") {
    S(ids);
    A(await api("preview", { ids, mode }));
    M("review");
  }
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
            <button
              aria-label="Settings"
              onClick={() => admin("settings").catch(fail)}
            >
              ⚙
            </button>
          </>
        )}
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
      {page === "search" && (
        <main>
          <input
            autoFocus
            type="search"
            value={query}
            onChange={(e) => Q(e.target.value)}
            placeholder="Search your library"
          />
          {posters(filtered, filtered.length ? "Results" : "")}
          {!filtered.length && <p>No results</p>}
        </main>
      )}
      {["library", "title"].includes(page) &&
        (hero ? (
          <>
            <div
              className="hero"
              style={{
                backgroundImage:
                  "linear-gradient(0deg,#0b1b45,transparent 58%),linear-gradient(90deg,rgba(5,15,45,.95),transparent),url(" +
                  art(hero.backdrop || hero.poster) +
                  ")",
              }}
            >
              <div>
                <small>{caption(hero)}</small>
                <h1>{hero.title}</h1>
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
                  <button className="primary" onClick={() => start(hero)}>
                    ▶　{hero.seconds ? "Resume" : "Play"}
                  </button>
                  {!title && (
                    <button onClick={() => openTitle(hero)}>Details</button>
                  )}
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
                  {title?.kind === "tv" &&
                    data
                      .filter(
                        (t) =>
                          t.kind === "tv" &&
                          t.remote === title.remote &&
                          (t.season > title.season ||
                            (t.season === title.season &&
                              t.episode > title.episode)),
                      )
                      .sort(
                        (a, b) => a.season - b.season || a.episode - b.episode,
                      )
                      .slice(0, 1)
                      .map((next) => (
                        <button key={next.id} onClick={() => openTitle(next)}>
                          Next episode
                        </button>
                      ))}
                  {title && c.admin && (
                    <button onClick={() => M("edit")}>Edit</button>
                  )}
                </div>
              </div>
            </div>
            {!title ? (
              <>
                {posters(recent, "Continue watching")}
                {posters(
                  data.filter(
                    (x, i) =>
                      x.kind !== "tv" ||
                      data.findIndex(
                        (y) => y.remote === x.remote && y.kind === "tv",
                      ) === i,
                  ),
                  "Recently added",
                )}
              </>
            ) : (
              title.kind === "tv" &&
              posters(
                data
                  .filter((x) => x.kind === "tv" && x.remote === title.remote)
                  .sort((a, b) => a.season - b.season || a.episode - b.episode),
                "Episodes",
              )
            )}
          </>
        ) : (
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
        ))}
      {page === "import" && (
        <main>
          <div className="row">
            <button onClick={() => pick("").catch(fail)}>Scan folder</button>
            <button onClick={() => go("settings")}>Settings</button>
          </div>
          <h1>{ready.length} ready</h1>
          {imp.job && (
            <p>
              {["running", "queued"].includes(imp.job.status)
                ? "Scanning…"
                : imp.job.status === "failed"
                  ? "Scan failed. Check your mount."
                  : "Scan complete"}
              {imp.job.errors ? " · " + imp.job.errors + " unreadable" : ""}
            </p>
          )}
          {!imp.hasKey && (
            <button onClick={() => go("settings")}>Add TMDB key</button>
          )}
          {!!ready.length && (
            <button
              className="primary"
              onClick={() => review(ready.map((f: Item) => f.id)).catch(fail)}
            >
              Import
            </button>
          )}
          {imp.files.map((f: Item) => (
            <div className="line" key={f.id}>
              <div>
                <strong>{f.match?.title || f.path.split("/").pop()}</strong>
                <small>
                  {f.path} · {quality(f.facts)}
                  {f.duplicates ? " · Duplicate" : ""}
                </small>
              </div>
              <div className="row">
                {f.match && (
                  <button onClick={() => review([f.id]).catch(fail)}>
                    Import
                  </button>
                )}
                <button
                  onClick={() => {
                    F(f);
                    H([]);
                    M("match");
                  }}
                >
                  {f.match ? "Change" : "Match"}
                </button>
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
              </div>
            </div>
          ))}
          {outcomes.map((o) => (
            <p key={o.path}>
              {o.ok ? "Imported" : o.error} · {o.path}
            </p>
          ))}
        </main>
      )}
      {page === "settings" && (
        <main>
          <h1>Settings</h1>
          <h2>Library</h2>
          <button onClick={() => pick("").catch(fail)}>Choose folder</button>
          <Form
            key={imp.library}
            submit={async (a) => {
              await api("settings", a);
              await imports();
              go("import");
            }}
          >
            <label>
              Folder under /data
              <input
                name="folder"
                defaultValue={imp.library}
                placeholder="Media"
              />
            </label>
            <input
              type="password"
              name="key"
              placeholder={imp.hasKey ? "Replace TMDB key" : "TMDB key"}
            />
            <button className="primary">Save</button>
          </Form>
          <p>
            This product uses the TMDB API but is not endorsed or certified by
            TMDB.
          </p>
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
              <h2>
                {plan.changes[0].existing ? "Reorganize" : "Import"}{" "}
                {plan.changes.length}?
              </h2>
              <div className="row">
                {!plan.changes[0].existing &&
                  ["move", "copy"].map((mode) => (
                    <button
                      key={mode}
                      className={plan.mode === mode ? "primary" : ""}
                      onClick={() => review(selected, mode).catch(fail)}
                    >
                      {mode === "move" ? "Move" : "Copy"}
                    </button>
                  ))}
              </div>
              <p>
                {plan.mode === "move"
                  ? "Rename and move originals."
                  : "Keep originals. Requires " +
                    (plan.bytes / 1e9).toFixed(3) +
                    " GB."}
              </p>
              {plan.changes.map((f: Item) => (
                <div key={f.id} className="change">
                  <small>{f.path}</small>→ {f.dest}
                </div>
              ))}
              <Form
                submit={async () => {
                  const results = await api("approve", { plan: plan.id });
                  O(results);
                  if (plan.changes[0].existing) {
                    const issue = results.find((r: Item) => r.error);
                    if (issue) throw Error(issue.error);
                  }
                  close();
                  await imports();
                  await refresh();
                }}
              >
                <button className="primary">
                  {plan.changes[0].existing ? "Confirm move" : "Confirm import"}
                </button>
              </Form>
            </>
          )}
          {panel === "match" && (
            <>
              <h2>Find a match</h2>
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
                <input
                  name="query"
                  required
                  defaultValue={file.path.split("/").pop().split(".")[0]}
                />
                <select name="kind">
                  <option value="movie">Movie</option>
                  <option value="tv">TV show</option>
                </select>
                <div className="row">
                  <label>
                    Season
                    <input name="season" type="number" defaultValue={1} />
                  </label>
                  <label>
                    Episode
                    <input name="episode" type="number" defaultValue={1} />
                  </label>
                </div>
                <button>Search TMDB</button>
              </Form>
              {matches.map((m) => (
                <p key={m.remote}>
                  <button
                    onClick={() =>
                      api("match", { ...m, id: file.id })
                        .then(() => {
                          close();
                          imports();
                        })
                        .catch(fail)
                    }
                  >
                    {m.title} ({m.year})
                  </button>
                </p>
              ))}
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
                  close();
                  await refresh();
                  await imports();
                }}
              >
                <input
                  required
                  name="title"
                  defaultValue={target?.title}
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
            </>
          )}
          {panel === "unsupported" && (
            <h2>You can’t watch this on this device.</h2>
          )}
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
                    disabled={!playable(v)}
                    onClick={() => {
                      N(0);
                      M("");
                      V(v);
                    }}
                  >
                    {playable(v) ? "Play this version" : "Unavailable"}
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
