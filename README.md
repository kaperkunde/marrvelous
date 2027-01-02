# Marrvelous

Marrvelous is an in-development, opinionated prototype for a vertically integrated alternative to the fragmented Arr stack. The long-term goal is one cohesive application for managing, discovering, acquiring, verifying and playing personal media.

## Run the prototype

Use a disposable folder containing copies of authorized media for the first run. The web server binds to loopback in Compose. Replace the sample path with an existing directory accessible to the container user.

```sh
MEDIA_DIR=/path/to/test-media docker compose up --build
```

Open [Marrvelous](http://localhost:3000), create the first administrator, add a TMDB key or skip that step, and select a profile. Setup then scans the Media folder in the mounted folder, or its Movies and TV folders if the mount is the media folder itself. Otherwise nothing is scanned until you choose a folder in Import.

Files already inside a Movies or TV folder are never moved or renamed by an import. A clear match is imported at once, once the file is whole and has been left alone for five minutes. Outside a sorted library its length must also agree with TMDB. Before it moves a file by itself, Marrvelous also samples its contents; one with gaps becomes a question. Trailers, samples and other extras are never matched by themselves. Files already in a TRaSH-style structure (`TV/Show (Year)/Season 01/…`, `Movies/Title (Year)/…`) join the library where they are. Others are moved into the media folder without a review step. **Settings** can copy instead; use that for files managed by other applications. Import lists only what needs an answer, and what is importing or failed. **Ignore folder** leaves a folder out of scans. A wrong title can be put right with **Edit**, then **Fix match**. Nothing is overwritten, and a conflict or exact duplicate stays where it is.

A personal [TMDB key](https://www.themoviedb.org/settings/api) enables matching. Matching sends parsed titles to TMDB after each scan. Add it during setup or later in **Settings**, which also matches the files already waiting. Skip it for a local-only test and choose **Name it**. This product uses the TMDB API but is not endorsed or certified by TMDB.

The library opens on what you were watching. **See all** lists every TV show or movie, a show lists its seasons, and a season its episodes. Each has its own address, so links, reload and the browser's Back button work.

Use **Settings** to add viewers or administrators and set a PIN. Open the profile switcher to lock administrative controls. Connect an OAuth-capable MCP client at `/mcp`. Only authorize trusted clients. Consent grants full administrator access, including independently approving and executing file changes. The first-run owner must exist before OAuth authorization.

Keep `/state` persistent and private. It holds accounts, the SQLite library, credentials, the encryption key and artwork. Back up this volume separately from the media. Finish setup privately before granting wider network access: whoever opens it first creates the administrator.

### Address

Set `SITE_URL` to the exact address people open in the browser, including the port. Other addresses are refused, and the page says which one to set.

- **HTTPS or localhost.** Everything works, including OAuth for MCP clients.
- **Plain HTTP on a trusted local network**, for example `http://192.168.1.10:3000`. Browsers sign in as usual, but passwords and sessions cross the network unencrypted. OAuth needs HTTPS, so it is off and MCP clients use `MCP_TOKEN`. Public IP addresses are refused over HTTP. Compose listens on loopback unless you also set `BIND_ADDRESS`:

```sh
MEDIA_DIR=/path/to/test-media BIND_ADDRESS=192.168.1.10 SITE_URL=http://192.168.1.10:3000 docker compose up --build
```

### MCP token

`MCP_TOKEN` is optional and works at any address, beside OAuth. Set it to a random value of at least 32 characters (`openssl rand -hex 32`) and send it as `Authorization: Bearer …` to `/mcp`. It acts as the first administrator with full access, so treat it like their password. Shorter values are ignored. Change or remove it and restart to revoke it. PCP generates and sends its own.

## Development

Use Node 24, pnpm 11.25.0, FFmpeg and ffprobe. Set `MEDIA_DIR` to an absolute test directory and optionally `STATE_DIR` to a separate private folder (default `.state`).

```sh
pnpm install --frozen-lockfile
pnpm test
pnpm typecheck
pnpm lint
pnpm dev
```

Tests generate disposable video and simulate TMDB. The [deployment notes](docs/deployment.md) describe image publishing, PCP registration and host mount constraints.

## Prototype limits

- Video and sound are never converted. When a device can play the streams of an MKV or MPEG-TS file but can't open the file, they are copied unchanged into HLS segments while it plays. That needs a browser that plays HLS itself, such as Safari or a recent Chrome. Other containers, and MPEG-TS files with AAC sound, only play directly. A device that can't play the video, or any of the sound tracks, is told which.
- Segments stay in `/state/segments`, up to 512 MB, and go after ten idle minutes. The first play of a file reads its index, and on a `.m2ts` or `.ts` file, which has none, about a twentieth of it. Marrvelous does this ahead when it can.
- SubRip and ASS subtitles inside an MKV appear as plain text when it is repackaged this way. Image subtitles (PGS) and subtitles in MPEG-TS files are left out. Dolby Vision from discs (profile 7) plays as HDR10.
- Media inspection uses SHA-256 and ffprobe. No conversion, upscaling detection, continuous folder monitoring or acquisition.
- Browser support determines available codecs. Only Safari can show subtitles that are inside a video, or switch the sound of an MP4. Other browsers show subtitle files beside it, and switch the sound of an MKV or MPEG-TS file where they play HLS. Subtitles that are part of the picture can't be turned off. External WebVTT tracks named like `Film.en.vtt` stay at the original location. Moving a video does not move its sidecars.
- Naming follows the Movies and TV Shows layout with a subset of the TRaSH file tags. Some releases, specials and multi-episode files need manual review.
- Scans use SQLite jobs. A failed or interrupted file operation can leave both paths present. Review the filesystem before retrying. Do not run competing organizers on the same files.
- Each device selects a profile. A remote playback command goes to the first polling browser for that profile. Browser autoplay rules still apply.

## V1 goals

- Import existing movie and television libraries from mounted folders, acting on certain matches and asking about the rest.
- Match titles with TMDB or create custom entries with editable metadata and artwork uploads.
- Expose every UI action through an authenticated [MCP server](design/README.md#mcp), including administrator actions, with the same permissions and confirmations.
- Follow the [TRaSH Guides](docs/trash-guides/README.md) for folders, file names and quality.
- Normalize library organization and independently inspect media files for codecs, encoded resolution, audio and subtitle tracks, and declared language tags using ffprobe.
- Keep copy-specific analysis separate from title metadata and file locations, using content hashes for identity.
- Provide a modern browsing and playback experience: directly where possible, otherwise with the same streams in another container. Transcoding is explicitly outside V1.
- Target a single Docker container, with TypeScript, Next.js, SQLite and native media-analysis tools such as FFmpeg.

## Longer-term research

Defer effective resolution estimates, upscale detection, perceptual fingerprinting and a shared metadata database to future versions. Explore integrated discovery and acquisition, including early verification of candidate media using selectively retrieved samples rather than relying solely on release names or uploader claims. Investigate community-maintained fingerprints and reference scenes, portable media metadata, and offline library optimization. These are research directions, not implemented features or commitments to a new container format.

Marrvelous is intended for media that users are authorized to access. This repository is an early prototype, not a production-ready replacement for existing tools.

## Design

Look, copy rules, logo and screens are in [design/](design/README.md).
The [shared package review](docs/common.md) maps Kaperkunde libraries to V1.

## License

[MIT](LICENSE).
