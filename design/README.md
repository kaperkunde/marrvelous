# Marrvelous design

The first design round for V1. Minimal and opinionated: closer to Apple than to the Arr apps.

## Principles

- **One job per screen.** One main button. If a screen needs explaining, remove something.
- **Decide for people.** Pick a good default. Ask only when Marrvelous can't know.
- **Details on request.** File paths, codecs and sizes sit one tap away.
- **Artwork brings the color.** The interface stays navy and white.
- **Be honest about quality.** Say what the file is and what it looks like. Mark estimates as estimates.
- **Nothing moves without approval.** Never delete a file.

## Copy

Short. If a word can go, it goes.

- Lead with the answer: "8 ready", "Not really 4K".
- Buttons are one to three words: "Import", "Play", "Name it".
- Ask questions the way a person would: "Which Nosferatu?"
- No intros, no help text under headings, no jargon on the first level.
- Sentence case. No exclamation marks.

| Instead of | Write |
| --- | --- |
| We scanned 2 folders and found 13 files. Check the plan below. | 8 ready |
| This file appears in two locations. | Metropolis is here twice. |
| Estimated effective resolution: 1080p | Looks like 1080p |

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

## Folders

Decided:

- People choose where the sorted library goes.
- They can add any number of folders to import from.
- On first run, the wizard looks in the expected data folder. If there's media in it, it starts an import. The usual review and confirmation still apply.

A container sees only the folders it was given when it started. The web page can't open the host's folder picker or add a folder later. **Proposed:**

- Give the container one broad media folder at start, such as the drive that holds everything.
- Show our own folder picker inside it, for the library and for import folders. Show host paths, not container paths.
- Ask for that one folder in a small install script on the host. It can use the desktop's folder picker where there is one, and it writes the Compose file for Docker or Podman.
- A folder outside it needs one more mount and a restart. Show the exact line to add.

One mount also keeps Move instant: Linux can't rename a file from one mount to another, even on the same disk.

## Import

1. Show what's ready and ask what's unclear.
2. Ask how to bring the files in, before anything starts:
   - **Move** (default) renames the originals and sorts them into the library. It needs no extra space, so a full disk is fine.
   - **Copy** puts renamed copies in the library and leaves the originals alone. Show the space it needs, and don't start if it won't fit.
3. Both use TRaSH-style folders and names. There is no delete step.

Folder, naming and quality rules: [TRaSH Guides rules](../docs/trash-guides/README.md).

## Screens

| Screen | What it does |
| --- | --- |
| [Import](screens/import.html) | What's ready, one button, then the questions |
| [Confirm import](screens/confirm.html) | Move or copy |
| [Library](screens/library.html) | One featured title, one row of posters |
| [Title](screens/title.html) | Play, one sentence, audio, subtitles, quality |
| [Quality](screens/quality.html) | A plain verdict, then the facts |
| [Player](screens/player.html) | Progress, pause, full screen, one menu |

The pages are static: links work, most buttons don't. The films are real. File details and language lists are sample data, and the pictures in `art/` are AI-generated placeholders, not official artwork.

![Import](screens/preview/import.jpg)
![Confirm import](screens/preview/confirm.jpg)
![Library](screens/preview/library.jpg)
![Title](screens/preview/title.jpg)
![Quality](screens/preview/quality.jpg)
![Player](screens/preview/player.jpg)

## Still open

- With several versions of a film, should Marrvelous play the best one the device supports without asking? The screens assume yes.
- What people see when no version can play directly. V1 has no transcoding.
- The install script and the folder picker.
- TV show pages, search, first setup and phone layouts.
