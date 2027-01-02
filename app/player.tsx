"use client";
import { useEffect, useRef, useState, type RefObject } from "react";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuNote,
  MenuTrigger,
} from "@kaperkunde/ui/menu";
import { pair } from "../lib/core/languages";
type Track = { id: number | string; label: string; language: string };
type Sound = { enabled: boolean; label: string; language: string };
/** Safari lists the sound inside a video too. */
type Listing = HTMLVideoElement & {
  audioTracks?: ArrayLike<Sound> & EventTarget;
};
const words = ["subtitles", "captions", "forced"];
/** Browsers pick tracks of their own just after they find them. */
const settling = 1000;
/**
 * Audio and subtitles of what is playing. The video's own track list decides
 * what shows, also in full screen, so this keeps at most one of it on and
 * follows a choice made in the browser's own menu. Nothing here is saved.
 */
export function Tracks({
  video,
  texts,
  text,
  sounds,
  sound,
  reload,
}: {
  video: RefObject<HTMLVideoElement | null>;
  texts: Track[];
  text?: Track["id"];
  sounds: Track[];
  sound?: number;
  /** Plays on from here with other sound. */
  reload: (sound: number) => void;
}) {
  const chosen = useRef(text),
    heard = useRef<Track["id"] | undefined>(sound),
    found = useRef<(Track & { track: TextTrack })[]>([]),
    until = useRef(0);
  const [, draw] = useState(0);
  const live = () => {
    const list = Array.from((video.current as Listing)?.audioTracks ?? []);
    const at = pair(sounds, list);
    return sounds.map((s, i) => ({ ...s, track: list[at[i]] }));
  };
  function look() {
    const list = [...(video.current?.textTracks ?? [])].filter((t) =>
      words.includes(t.kind),
    );
    const at = pair(texts, list);
    found.current = [
      ...texts.flatMap((t, i) =>
        at[i] < 0 ? [] : [{ ...t, track: list[at[i]] }],
      ),
      // Not known beforehand, such as captions inside the picture's stream.
      ...list.flatMap((track, i) =>
        at.includes(i)
          ? []
          : [
              {
                id: "own-" + i,
                label: track.label || track.language || "Unknown",
                ...{ language: track.language, track },
              },
            ],
      ),
    ];
  }
  function apply() {
    for (const t of found.current) {
      const mode = t.id === chosen.current ? "showing" : "disabled";
      if (t.track.mode !== mode) t.track.mode = mode;
    }
    draw((n) => n + 1);
  }
  useEffect(() => {
    const player = video.current as Listing | null;
    if (!player) return;
    const added = () => {
      until.current = Date.now() + settling;
      look();
      apply();
    };
    const changed = () => {
      look();
      const on = found.current.filter((t) => t.track.mode === "showing");
      // A person picks one. Several at once is not a choice.
      const other =
        on.length === 1 && on[0].id !== chosen.current ? on[0] : undefined;
      // A track that never came can't have been turned off.
      const off =
        !on.length && found.current.some((t) => t.id === chosen.current);
      if ((other || off) && Date.now() > until.current)
        chosen.current = other?.id;
      apply();
    };
    /** The sound that was asked for, when the file starts with another. */
    const listen = () => {
      const list = live();
      const wanted = list.find((s) => s.id === heard.current);
      if (wanted?.track && !wanted.track.enabled)
        for (const s of list)
          if (s.track) s.track.enabled = s.id === heard.current;
    };
    const switched = () => {
      const now = live().find((s) => s.track?.enabled);
      if (!now || Date.now() < until.current) return listen();
      heard.current = now.id;
      draw((n) => n + 1);
    };
    const loaded = () => {
      added();
      listen();
    };
    const lists = player.textTracks,
      audio = player.audioTracks;
    lists.addEventListener("addtrack", added);
    lists.addEventListener("removetrack", added);
    lists.addEventListener("change", changed);
    audio?.addEventListener("addtrack", loaded);
    audio?.addEventListener("change", switched);
    player.addEventListener("loadedmetadata", loaded);
    loaded();
    return () => {
      lists.removeEventListener("addtrack", added);
      lists.removeEventListener("removetrack", added);
      lists.removeEventListener("change", changed);
      audio?.removeEventListener("addtrack", loaded);
      audio?.removeEventListener("change", switched);
      player.removeEventListener("loadedmetadata", loaded);
    };
  }, []);
  function read(id?: Track["id"]) {
    chosen.current = id;
    apply();
  }
  function hear(id: Track["id"]) {
    if (id === heard.current) return;
    heard.current = id;
    const list = live();
    if (list.find((s) => s.id === id)?.track)
      for (const s of list) {
        if (s.track) s.track.enabled = s.id === id;
      }
    else reload(Number(id));
    draw((n) => n + 1);
  }
  const choice = (
    label: string,
    on: boolean,
    pick: () => void,
    key: string,
  ) => (
    <MenuItem key={key} role="menuitemradio" aria-checked={on} onClick={pick}>
      {label}
      {on && <span aria-hidden="true">✓</span>}
    </MenuItem>
  );
  const shown = found.current,
    several = sounds.length > 1;
  if (!shown.length && !several) return null;
  return (
    <Menu>
      <MenuTrigger className="tracks" aria-label="Audio and subtitles">
        <svg
          aria-hidden="true"
          width="26"
          height="26"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M4 5h16v11h-9l-4 4v-4H4z" />
          <path d="M8 10.5h8" />
        </svg>
      </MenuTrigger>
      <MenuContent className="menu">
        {several && (
          <div role="group" aria-label="Audio">
            <MenuNote>Audio</MenuNote>
            {sounds.map((s) =>
              choice(
                s.label,
                s.id === heard.current,
                () => hear(s.id),
                "a" + s.id,
              ),
            )}
          </div>
        )}
        {!!shown.length && (
          <div role="group" aria-label="Subtitles">
            <MenuNote>Subtitles</MenuNote>
            {choice(
              "Off",
              !shown.some((t) => t.id === chosen.current),
              () => read(),
              "off",
            )}
            {shown.map((t) =>
              choice(
                t.label,
                t.id === chosen.current,
                () => read(t.id),
                "t" + t.id,
              ),
            )}
          </div>
        )}
      </MenuContent>
    </Menu>
  );
}
