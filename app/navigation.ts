import { useSyncExternalStore } from "react";

/** Where the browser is. Every view has its own address, as query parameters. */
export type Route = {
  page: string;
  title?: number;
  show?: string;
  season?: number;
  kind?: "tv" | "movie";
  query?: string;
};
const home: Route = { page: "library" };
const number = (v: string | null) => (v && /^\d+$/.test(v) ? Number(v) : NaN);

export function parse(path: string, search: string): Route {
  // The sign-in and consent pages have parameters of their own.
  if (path !== "/") return home;
  const q = new URLSearchParams(search);
  const title = number(q.get("title")),
    show = q.get("show"),
    season = number(q.get("season")),
    browse = q.get("browse"),
    page = q.get("page") || "";
  if (title) return { page: "title", title };
  if (show) return { page: "show", show, ...(season >= 0 ? { season } : {}) };
  if (browse === "tv" || browse === "movie")
    return { page: "browse", kind: browse };
  if (q.has("search")) return { page: "search", query: q.get("search")! };
  return ["import", "settings", "profiles"].includes(page) ? { page } : home;
}
export function href(r: Route) {
  const q = new URLSearchParams();
  if (r.page === "title") q.set("title", String(r.title));
  else if (r.page === "show") {
    q.set("show", r.show!);
    if (r.season !== undefined) q.set("season", String(r.season));
  } else if (r.page === "browse") q.set("browse", r.kind!);
  else if (r.page === "search") q.set("search", r.query || "");
  else if (r.page !== "library") q.set("page", r.page);
  return q.size ? "/?" + q : "/";
}

let current: Route | undefined;
let typed: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
// Scroll positions per history entry, so that going back returns to the spot.
const scrolled = new Map<string, number>();
let entry = "";
export const here = () => parse(location.pathname, location.search);
function show(route: Route) {
  current = route;
  listeners.forEach((f) => f());
}
function keep() {
  clearTimeout(typed);
  typed = undefined;
  history.replaceState({ ...history.state, entry }, "", href(current!));
}
export function open(route: Route, replace = false) {
  if (typed) keep();
  scrolled.set(entry, scrollY);
  const same = href(route) === location.pathname + location.search;
  if (!replace && !same)
    entry = crypto.getRandomValues(new Uint32Array(2)).join();
  scrolled.set(entry, 0);
  history[replace || same ? "replaceState" : "pushState"](
    { entry },
    "",
    href(route),
  );
  show(route);
  restore();
}
/** Keeps the search in the address once typing pauses. */
export function type(query: string) {
  clearTimeout(typed);
  typed = setTimeout(keep, 400);
  show({ page: "search", query });
}
export function restore() {
  window.scrollTo(0, scrolled.get(entry) || 0);
}
let leaving = () => {};
/** Called when Back or Forward is used, before the page changes. */
export function onLeave(f: () => void) {
  leaving = f;
}
function back() {
  leaving();
  clearTimeout(typed);
  typed = undefined;
  scrolled.set(entry, scrollY);
  entry = history.state?.entry || "";
  show(here());
}
function subscribe(f: () => void) {
  listeners.add(f);
  if (listeners.size === 1) {
    history.scrollRestoration = "manual";
    entry = history.state?.entry || "";
    addEventListener("popstate", back);
  }
  return () => {
    listeners.delete(f);
    if (!listeners.size) removeEventListener("popstate", back);
  };
}
export const useRoute = () =>
  useSyncExternalStore(
    subscribe,
    () => (current ??= here()),
    () => home,
  );
