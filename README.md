# Marrvelous

Marrvelous is an in-development, opinionated prototype for a vertically integrated alternative to the fragmented Arr stack. The long-term goal is one cohesive application for managing, discovering, acquiring, verifying and playing personal media.

## Initial scope

- Import existing movie and television libraries from mounted folders, with preview and approval before reorganizing files.
- Match titles with TMDB or create custom entries with editable metadata and artwork uploads.
- Expose every UI action through an authenticated [MCP server](design/README.md#mcp), including administrator actions, with the same permissions and confirmations.
- Follow the [TRaSH Guides](docs/trash-guides/README.md) for folders, file names and quality.
- Normalize library organization and independently inspect media files for codecs, encoded resolution, audio and subtitle tracks, and declared language tags using ffprobe.
- Keep copy-specific analysis separate from title metadata and file locations, using content hashes for identity.
- Provide a modern browsing and direct-play experience. Transcoding is explicitly outside V1.
- Target a single Docker container, with TypeScript, Next.js, SQLite and native media-analysis tools such as FFmpeg.

## Longer-term research

Defer effective resolution estimates, upscale detection, perceptual fingerprinting and a shared metadata database to future versions. Explore integrated discovery and acquisition, including early verification of candidate media using selectively retrieved samples rather than relying solely on release names or uploader claims. Investigate community-maintained fingerprints and reference scenes, portable media metadata, and offline library optimization. These are research directions, not implemented features or commitments to a new container format.

Marrvelous is intended for media that users are authorized to access. This repository is an early prototype, not a production-ready replacement for existing tools.

## Design

Look, copy rules, logo and screens are in [design/](design/README.md).
The [shared package review](docs/common.md) maps Kaperkunde libraries to V1.

## License

[MIT](LICENSE).
