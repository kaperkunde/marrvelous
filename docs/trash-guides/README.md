# TRaSH Guides rules

Marrvelous follows the [TRaSH Guides](https://trash-guides.info) for naming and quality. Read this before designing or building import, renaming, matching or quality.

The rules themselves are in `data/`, copied unchanged from [TRaSH-Guides/Guides](https://github.com/TRaSH-Guides/Guides) at commit `64dbf10` (1 January 2027), [MIT licensed](data/LICENSE). Read values from there instead of retyping them. To update, copy the same folders from a newer commit and change the commit here.

## Folders

```text
Movies/The Movie Title (2010)/
TV Shows/The Series Title! (2010)/Season 01/
```

| What | Format |
| --- | --- |
| Movie folder | `{Movie CleanTitle} ({Release Year})` |
| Series folder | `{Series CleanTitleWithoutYear} {(Series Year)}` |
| Season folder | `Season {season:00}` |

`Movies` and `TV Shows` are Marrvelous's names for the top folders.

## File names

**Movie**

```text
{Movie CleanTitle} {(Release Year)} - {{Edition Tags}} {[MediaInfo 3D]}{[Custom Formats]}{[Quality Full]}{[Mediainfo AudioCodec}{ Mediainfo AudioChannels]}{[MediaInfo VideoDynamicRangeType]}{[Mediainfo VideoCodec]}{-Release Group}
The Movie Title (2010) - {Ultimate Extended Edition} [Bluray-2160p Proper][EAC3 Atmos 5.1][DV HDR10][x265]-RlsGrp
```

**Episode**

```text
{Series CleanTitleWithoutYear} {(Series Year)} - S{season:00}E{episode:00} - {Episode CleanTitle:90} {[Custom Formats]}{[Quality Full]}{[Mediainfo AudioCodec}{ Mediainfo AudioChannels]}{[MediaInfo VideoDynamicRangeType]}{[Mediainfo VideoCodec]}{-Release Group}
The Series Title! (2010) - S01E01 - Episode Title 1 [AMZN WEBDL-1080p Proper][DTS 5.1][DV HDR10][x264]-RlsGrp
```

**Daily show**

```text
{Series CleanTitleWithoutYear} {(Series Year)} - {Air-Date} - {Episode CleanTitle:90} {[Custom Formats]}{[Quality Full]}{[Mediainfo AudioCodec}{ Mediainfo AudioChannels]}{[MediaInfo VideoDynamicRangeType]}{[Mediainfo VideoCodec]}{-Release Group}
```

**Anime**

```text
{Series CleanTitleWithoutYear} {(Series Year)} - S{season:00}E{episode:00} - {absolute:000} - {Episode CleanTitle:90} {[Custom Formats]}{[Quality Full]}{[Mediainfo AudioCodec}{ Mediainfo AudioChannels]}{MediaInfo AudioLanguages}{[MediaInfo VideoDynamicRangeType]}[{Mediainfo VideoCodec }{MediaInfo VideoBitDepth}bit]{-Release Group}
```

- A part with no value is left out, brackets included.
- Several episodes in one file: `S01E01-E03`.
- Episode titles are cut at 90 characters.
- Variants with an IMDb, TMDB or TVDB ID, for Plex, Emby and Jellyfin, are in `data/*/naming`.

## What to keep from the old name

These can't be worked out from the file later, so read them from the old name before renaming:

- source: HDTV, WEB-DL, WEBRip, Bluray, Remux
- release group
- edition
- Proper or Repack

Resolution, codecs, channels and HDR come from FFprobe, not from the old name.

## Quality

Quality is source plus resolution, such as `Bluray-1080p`. It ranks first. Custom format scores only decide between files of the same quality.

**Movie profiles**

| Profile | Allowed, best first | Upgrade until |
| --- | --- | --- |
| HD Bluray + WEB | Bluray-1080p, WEB 1080p, Bluray-720p | Bluray-1080p |
| UHD Bluray + WEB | Bluray-2160p, WEB 2160p | Bluray-2160p |
| Remux + WEB 1080p | Remux-1080p, WEB 1080p | Remux-1080p |
| Remux + WEB 2160p | Remux-2160p, WEB 2160p | Remux-2160p |

**TV profiles**

| Profile | Allowed, best first | Upgrade until |
| --- | --- | --- |
| WEB-1080p | WEB 1080p | WEB 1080p |
| WEB-2160p | WEB 2160p | WEB 2160p |

Anime, German, French and other profiles are in `data/*/quality-profiles`.

**Smallest believable size, in MB per minute**

| Quality | Movies | TV |
| --- | --- | --- |
| HDTV-720p | 17.1 | 10 |
| WEBDL-720p | 12.5 | 10 |
| WEBRip-720p | 12.5 | 10 |
| Bluray-720p | 25.7 | 17.1 |
| HDTV-1080p | 33.8 | 15 |
| WEBDL-1080p | 12.5 | 15 |
| WEBRip-1080p | 12.5 | 15 |
| Bluray-1080p | 50.8 | 50.4 |
| Remux-1080p | 102 | 69.1 |
| HDTV-2160p | 85 | 25 |
| WEBDL-2160p | 34.5 | 25 |
| WEBRip-2160p | 34.5 | 25 |
| Bluray-2160p | 102 | 94.6 |
| Remux-2160p | 187.4 | 187.4 |

A file below its minimum is suspect. The guides set no real upper limit.

**Custom formats** (`data/*/cf`) match release names: audio, HDR, streaming service, release group, and releases to avoid. Scores are in each file under `trash_scores`. Profiles list the ones they use under `formatItems`; `cf-groups` holds the optional sets. Unwanted formats score -10000, so nothing can make up for them.

## How V1 uses this

V1 imports files people already have. It needs the naming rules, and the quality names and sizes. Profiles and custom formats are for choosing downloads, which comes later.

Two points where Marrvelous needs its own rule, both **proposed, not decided**:

- **Unknown source.** Old files often don't say where they came from. Write only the measured resolution, `[480p]`, and never guess a source.
- **Fake resolution.** The guides trust the label. Marrvelous also estimates what the picture looks like. Keep that estimate in the app, not in the file name.

## Moving files

- V1 assumes downloads and library are on one filesystem, mounted as one volume. Moves are then instant. Two mounts of the same disk don't count: a move between them is a copy. See [Folders](../../design/README.md#folders).
- Hardlinks work only within one filesystem. They matter once downloads are added, to keep seeding.
- Never overwrite an existing file.

Source pages: [movie naming](https://trash-guides.info/Radarr/Radarr-recommended-naming-scheme/), [TV naming](https://trash-guides.info/Sonarr/Sonarr-recommended-naming-scheme/), [movie profiles](https://trash-guides.info/Radarr/radarr-setup-quality-profiles/), [TV profiles](https://trash-guides.info/Sonarr/sonarr-setup-quality-profiles/), [folders and hardlinks](https://trash-guides.info/File-and-Folder-Structure/Hardlinks-and-Instant-Moves/).
