# Marrvelous design

The first design round for V1. Minimal and opinionated: closer to Apple than to the Arr apps.

## Principles

- **One job per screen.** One main button. If a screen needs explaining, remove something.
- **Decide for people.** Pick a good default. Ask only when Marrvelous can't know.
- **Details on request.** File paths, codecs and sizes sit one tap away.
- **Artwork brings the color.** The interface stays navy and white.
- **Be honest about quality.** Show encoded resolution and track details. A 4K file alone cannot establish native 4K detail.
- **Fewer taps is better.** Act as soon as the answer is known, ask only real questions, and let people correct later.
- **Nothing is lost.** Never delete or overwrite a file.

## Copy

Short. If a word can go, it goes.

- Lead with the answer: "8 ready", "4K UHD".
- Buttons are one to three words: "Import", "Play", "Name it".
- Ask questions the way a person would: "Which Nosferatu?"
- No intros, no help text under headings, no jargon on the first level.
- Sentence case. No exclamation marks.

| Instead of | Write |
| --- | --- |
| We scanned 2 folders and found 13 files. Check the plan below. | 8 ready |
| This file appears in two locations. | Metropolis is here twice. |
| Encoded resolution: 3840 × 2160 | 4K UHD |

## Color

Values are in [tokens.css](tokens.css).

| Token | Value | Use |
| --- | --- | --- |
| `--navy` | `#0B1B45` | Background |
| `--navy-raised` | `#162A5E` | Sheets, menus |
| `--navy-control` | `#24386F` | Secondary buttons, dividers |
| `--navy-selected` | `#2F4A90` | Selected segment |
| `--white` | `#FFFFFF` | Text, main button |
| `--text-muted` | `#AEBBDD` | Labels, inactive navigation |
| `--text-on-art` | `#C9D4F0` | Muted text over artwork |
| `--yellow` | `#FFBB2E` | Logo and focus ring only |

## Type

The system font on Apple devices, Inter elsewhere. Large bold titles, and few sizes: title, heading 24, lead 19, body 17, caption 15.

## Logo

Two r's that end in download arrows. The r keeps its full height; only the arrowhead drops below the line.

| File | Use |
| --- | --- |
| [wordmark.svg](logo/wordmark.svg) | On navy |
| [wordmark-on-white.svg](logo/wordmark-on-white.svg) | On white: navy letters, navy border on the r's |
| [mark.svg](logo/mark.svg) | App header, on navy |
| [mark-on-white.svg](logo/mark-on-white.svg) | On white |
| [app-icon.svg](logo/app-icon.svg) | App icon |

Don't go below 16 px high. The letters are outlines based on Outfit Bold, so no font is needed.

## Layout

- **Header:** mark, Library, Import, search. It sits over the artwork where there is any.
- **Browsing:** artwork to the edges, text bottom left, posters in rows. **See all** opens a grid.
- **Tasks:** one centered column, up to 1040 px.
- **Details:** a centered sheet over the dimmed page, up to 560 px.
- **Phones:** same order, stacked.

## Parts

- **Main button:** white pill, navy text, 50 px high. One per screen.
- **Secondary button:** navy pill, 44 px high. White when chosen.
- **Poster:** 2:3, 10 px corners, title below.
- **Question row:** the question on the left, two answers on the right.
- **List row:** a season or episode, its state on the right. The whole row is the link.
- **Path:** show › season, above the title of an episode.
- **Facts:** label left, value right, thin divider.
- **Menu:** a check mark shows the choice.

Every control is at least 44 px and shows a yellow focus ring.

## Profiles and setup

The wizard creates the first administrator, then asks for their own TMDB API key as a separate step that can be skipped. Administrators can create more administrators and viewers. An administrator signs in on each device. In playback mode, pick a profile. Administrators also have viewer profiles. Each profile has its own watch history and resume points. Everyone sees the full library. A PIN can protect administrative controls. Picking an administrator's viewing profile alone grants no administrative access.

## Folders

Decided:

- The sorted library goes in the media folder. People can change it in Settings.
- They can add any number of folders to import from.
- On first run, the wizard scans only the media folder: `Media` in the mounted folder (`/data` in Docker and Podman). A container can't see the host's folder name, so a mount with Movies or TV folders counts as the media folder and those are scanned. Otherwise nothing is scanned until someone picks a folder.

A container sees only the folders it was given when it started. The web page can't open the host's folder picker or add a folder later. **Proposed:**

- Give the container one broad media folder at start, such as the drive that holds everything.
- Show our own folder picker inside it, for the library and for import folders. Show host paths, not container paths.
- Ask for that one folder in a small install script on the host. It can use the desktop's folder picker where there is one, and it writes the Compose file for Docker or Podman.
- A folder outside it needs one more mount and a restart. Show the exact line to add.

One mount also keeps Move instant: Linux can't rename a file from one mount to another, even on the same disk.

## Browsing

- **Home:** the featured title, then Continue watching, TV shows, Movies and Recently added. Featured is what you were watching, otherwise the newest film or show, never a loose episode. A show appears once per row. Empty rows and rows that only repeat another are left out.
- **See all:** a poster grid in alphabetical order, ignoring "The", "A" and "An". Above 60 titles, letters jump through it.
- **Show › season › episode:** each is a page with its own address, and every mention of one links to it. A show lists its seasons, a season its episodes. A show with one season lists its episodes directly. Files that are missing are not listed.
- **Play** is one tap on a show, season or episode, and on each title in Continue watching. A show or season plays the episode in progress, then the next unwatched one, then the first. Specials come last and are never chosen for you, unless you were watching one or there is nothing else.
- **Watched** is the last 5%, so credits don't count as unfinished.
- **Search:** the show once, then films, then episodes that match by their own title.

Shows are put together from their episodes, by TMDB id, or by title and year for custom ones. Nothing extra is stored, and no view asks TMDB for anything.

## Import

After setup, administrators start imports manually. Choose a folder under the mounted data directory or rescan the whole directory. Show only unindexed files, including files added by other applications. V1 does not watch folders. **Ignore folder** drops a folder and its subfolders from this and later scans without touching files. Settings lists ignored folders.

1. A certain match is imported as soon as it is known and the file is whole and quiet for five minutes; until then it waits and is checked again. Before an automatic move its contents are sampled, and a file with gaps becomes a question. There is no batch, Import button or confirm screen.
2. The import screen lists only open questions, plus what is importing or failed, with the reason and a retry. One answer imports, and settles all unsure episodes of a show.
3. A skipped file stays skipped until someone brings it back in Settings, or different content takes its name. **Move** (default) renames the originals and sorts them into the library. **Copy** leaves the originals alone. It is one setting.
4. Files already in a TRaSH-style structure join the library where they are. Existing show and type folders are reused.
5. A different file with the same name, or an exact duplicate, stays put and becomes a question. Every move is recorded.
6. **Fix match** on a title corrects it later, and renames only files Marrvelous placed.

Folder, naming and quality rules: [TRaSH Guides rules](../docs/trash-guides/README.md).

## Matching and custom entries

Each library file keeps the evidence for its match and a fingerprint version. When an update improves matching, the library is rechecked from saved data, without moving anything; only matches now in doubt return to Import, and a person's choices never do. After an update, waiting files are matched again by themselves.\n\nAfter a scan, look up each new title once. Folder, file name, year (one off is fine), id, length and episode numbers are weighed together; part of a title is never enough. In a library folder the clearly best title is taken. Outside one a file moves only for the exact title, with a fitting length and the exact year, or without a year the only title of that name; anything else is one tap. A file inside a Movies or TV folder is never moved or renamed by an import. Failed lookups are retried later; a refused key waits for a new one. A show is settled once for all its episodes, and asked about in one row. Extras and files holding several episodes are never automatic, and the latter keep their names. Otherwise ask about the most likely one, with one tap to accept. For an uncertain match, show likely TMDB titles with years. Let the administrator search again, choose **Name it** or skip the file. Skipping leaves it untouched.

**Name it** opens a form with a title, optional description, other editable metadata and an optional artwork upload. Show a placeholder until artwork is available. Custom entries need no TMDB record. A file named as an episode keeps its season and episode numbers, so naming each one after the show keeps them together. Allow edits later from the title page. Keep user edits through rescans. Preview any resulting file changes separately before applying them.

## MCP

V1 includes a Model Context Protocol server. Every action available in the UI must also be available through MCP by default for the same role. This includes setup, profile management, browsing, playback, progress, settings and the complete import workflow. Playback commands target a selected connected player.

- Use OAuth with Better Auth and reuse the shared MCP and authentication packages from common where available. Bind each connection to the authorizing account. Check the role on every call. Switching viewing profiles cannot elevate privileges.
- Use the same application functions for both interfaces. Enforce permissions, mounted folder boundaries, validation and confirmation in those functions.
- Let an administrator start a scan, check progress, list unresolved files in batches, inspect file facts, search TMDB, assign or correct matches, and create or edit custom entries including artwork.
- Matching or naming a file imports it at once, as in the UI. Reorganizing files already in the library returns a plan that the assistant reviews and approves. If files or destinations change, it needs a fresh plan. Never overwrite or delete media.
- Browse with `home`, `browse`, `show` and `search`. They give the same answers as the pages, for viewers and administrators.
- Return per-file outcomes and outstanding questions so an assistant can continue a large import across calls.

Test each UI action through MCP as well. For example, an administrator can use an assistant to sort a mixed folder, resolve ambiguous matches, name a home video and have it imported without human intervention after authorization. A viewer cannot apply those changes.

## File analysis

Use SHA-256 to identify byte-identical copies and reuse analysis. Read container, duration, dimensions, codecs, channel counts and track metadata with ffprobe. Treat language tags and release names as claims. Rank compatible versions using file properties. Leave picture detail estimates, perceptual matching and a shared metadata database for later.

## Playback

Use responsive layouts for desktop and mobile browsers, following PCP and the shared `@kaperkunde` components. Play the file directly where the device can open it. Otherwise copy the same streams into HLS as it plays, without asking or saying so. Never transcode. If the usual sound track can't play, use another in the same language. Filter out incompatible versions before presenting choices.

Sound and subtitles just work, per profile, for every title. Settings asks two things: **Languages you know**, which starts with the browser's, and **Which is better?** Subs (default) or Dubs. Everyone has Settings; viewers see only these two.

- In a language you know: the original sound, no subtitles.
- In another language, with Subs: the original sound with subtitles you can read, otherwise sound you know, otherwise the original alone. With Dubs: sound you know first, then the same.
- Forced subtitles, for the parts in another language, show by themselves only in a language you know, and never beside others.
- The original language comes from TMDB at import or refresh. Without one, the file's own first sound is used.
- At most one subtitle track is on. The player's menu changes the sound or subtitles of this film only, not the profile.

- **One playable version** — Play immediately.
- **Several** — Show the choices with the highest playable quality selected. Start that version after a couple of seconds unless the viewer interacts. Languages do not affect which version is chosen.
- **None** — Name the reason: “This device can't play DTS sound.”
- **Drive missing** — “Can't find this file. Check that its drive is connected.”

## Screens

| Screen | What it does |
| --- | --- |
| [Import](screens/import.html) | Only the questions (the picture predates this) |
| [Confirm import](screens/confirm.html) | Earlier design, replaced by the Move or Copy setting |
| [Library](screens/library.html) | One featured title, rows of posters (the picture shows one row) |
| TV shows, Movies | Every title in a poster grid |
| Show | Play, then its seasons |
| Season | Play, then its episodes with progress |
| Search | Shows, films, then episodes |
| [Title](screens/title.html) | A film or episode: play, one sentence, audio, subtitles, quality |
| [Quality](screens/quality.html) | Encoded resolution and file details |
| [Player](screens/player.html) | Progress, pause, full screen, one menu |

The pages are static: links work, most buttons don't. The films are real. File details and language lists are sample data, and the pictures in `art/` are AI-generated placeholders, not official artwork.

![Import](screens/preview/import.jpg)
![Confirm import](screens/preview/confirm.jpg)
![Library](screens/preview/library.jpg)
![Title](screens/preview/title.jpg)
![Quality](screens/preview/quality.jpg)
![Player](screens/preview/player.jpg)

## Still open

- The install script and the folder picker.
- First setup.

## Metadata refresh

Library search, browsing and playback use local data and artwork. During import or explicit TMDB searches, reuse saved results across the UI and MCP. Administrators can choose **Refresh metadata** on a title or do the same via MCP. Keep custom edits and artwork. If TMDB is unavailable, keep the saved details. See the [engineering rules](../AGENTS.md).
