# Marrvelous design

The first design round for V1. Minimal and opinionated: closer to Apple than to the Arr apps.

## Principles

- **One job per screen.** One main button. If a screen needs explaining, remove something.
- **Decide for people.** Pick a good default. Ask only when Marrvelous can't know.
- **Details on request.** File paths, codecs and sizes sit one tap away.
- **Artwork brings the color.** The interface stays navy and white.
- **Be honest about quality.** Show encoded resolution and track details. A 4K file alone cannot establish native 4K detail.
- **Nothing moves without approval.** Never delete a file.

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
- **Browsing:** artwork to the edges, text bottom left, posters in one row.
- **Tasks:** one centered column, up to 1040 px.
- **Details:** a centered sheet over the dimmed page, up to 560 px.
- **Phones:** same order, stacked.

## Parts

- **Main button:** white pill, navy text, 50 px high. One per screen.
- **Secondary button:** navy pill, 44 px high. White when chosen.
- **Poster:** 2:3, 10 px corners, title below.
- **Question row:** the question on the left, two answers on the right.
- **Facts:** label left, value right, thin divider.
- **Menu:** a check mark shows the choice.

Every control is at least 44 px and shows a yellow focus ring.

## Profiles and setup

The wizard creates the first administrator and helps them enter their own TMDB API key. Administrators can create more administrators and viewers. An administrator signs in on each device. In playback mode, pick a profile. Administrators also have viewer profiles. Each profile has its own watch history and resume points. Everyone sees the full library. A PIN can protect administrative controls. Picking an administrator's viewing profile alone grants no administrative access.

## Folders

Decided:

- People choose where the sorted library goes.
- They can add any number of folders to import from.
- On first run, the wizard looks in the TRaSH data folder (default `/data` in Docker and Podman). If there's media in it, it starts an import. The usual review and confirmation still apply.

A container sees only the folders it was given when it started. The web page can't open the host's folder picker or add a folder later. **Proposed:**

- Give the container one broad media folder at start, such as the drive that holds everything.
- Show our own folder picker inside it, for the library and for import folders. Show host paths, not container paths.
- Ask for that one folder in a small install script on the host. It can use the desktop's folder picker where there is one, and it writes the Compose file for Docker or Podman.
- A folder outside it needs one more mount and a restart. Show the exact line to add.

One mount also keeps Move instant: Linux can't rename a file from one mount to another, even on the same disk.

## Import

After setup, administrators start imports manually. Choose a folder under the mounted data directory or rescan the whole directory. Show only unindexed files, including files added by other applications. V1 does not watch folders.

1. Show what's ready and ask what's unclear.
2. Ask how to bring the files in, before anything starts:
   - **Move** (default) renames the originals and sorts them into the library. It needs no extra space, so a full disk is fine.
   - **Copy** puts renamed copies in the library and leaves the originals alone. Show the space it needs, and don't start if it won't fit.
3. Both use TRaSH-style folders and names. There is no delete step.

Folder, naming and quality rules: [TRaSH Guides rules](../docs/trash-guides/README.md).

## Matching and custom entries

For an uncertain match, show likely TMDB titles with years. Let the administrator search again, choose **Name it** or skip the file. Skipping leaves it untouched.

**Name it** opens a form with a title, optional description, other editable metadata and an optional artwork upload. Show a placeholder until artwork is available. Custom entries need no TMDB record. Allow edits later from the title page. Keep user edits through rescans. Preview any resulting file changes separately before applying them.

## MCP

V1 includes a Model Context Protocol server. Every action available in the UI must also be available through MCP by default for the same role. This includes setup, profile management, browsing, playback, progress, settings and the complete import workflow. Playback commands target a selected connected player.

- Use OAuth with Better Auth and reuse the shared MCP and authentication packages from common where available. Bind each connection to the authorizing account. Check the role on every call. Switching viewing profiles cannot elevate privileges.
- Use the same application functions for both interfaces. Enforce permissions, mounted folder boundaries, validation and confirmation in those functions.
- Let an administrator start a scan, check progress, list unresolved files in batches, inspect file facts, search TMDB, assign or correct matches, and create or edit custom entries including artwork.
- Return a reviewable plan with source and destination paths for renames, moves and copies. An assistant authorized by an administrator can review, approve and execute that exact plan on its own, without a separate human prompt. If files or destinations change, the assistant must review and approve a fresh plan. Never overwrite or delete media.
- Return per-file outcomes and outstanding questions so an assistant can continue a large import across calls.

Test each UI action through MCP as well. For example, an administrator can use an assistant to sort a mixed folder, resolve ambiguous matches, name a home video, review the changes and confirm the import without human intervention after authorization. A viewer cannot apply those changes.

## File analysis

Use SHA-256 to identify byte-identical copies and reuse analysis. Read container, duration, dimensions, codecs, channel counts and track metadata with ffprobe. Treat language tags and release names as claims. Rank compatible versions using file properties. Leave picture detail estimates, perceptual matching and a shared metadata database for later.

## Playback

Use responsive layouts for desktop and mobile browsers, following PCP and the shared `@kaperkunde` components. Direct play only. Filter out incompatible versions before presenting choices.

- **One playable version** — Play immediately.
- **Several** — Show the choices with the highest playable quality selected. Start that version after a couple of seconds unless the viewer interacts. Language preferences do not affect ranking in V1.
- **None** — “You can’t watch this on this device.”

## Screens

| Screen | What it does |
| --- | --- |
| [Import](screens/import.html) | What's ready, one button, then the questions |
| [Confirm import](screens/confirm.html) | Move or copy |
| [Library](screens/library.html) | One featured title, one row of posters |
| [Title](screens/title.html) | Play, one sentence, audio, subtitles, quality |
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
- TV show pages, search, first setup and phone layouts.

## Metadata refresh

Library search, browsing and playback use local data and artwork. During import or explicit TMDB searches, reuse saved results across the UI and MCP. Administrators can choose **Refresh metadata** on a title or do the same via MCP. Keep custom edits and artwork. If TMDB is unavailable, keep the saved details. See the [engineering rules](../AGENTS.md).
