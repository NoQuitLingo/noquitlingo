# Desktop Podcast Local Media Stream Design

## Goal

Make desktop Podcast Intensive Listening play large downloaded MP3 files from local disk without loading the whole file through IPC/base64.

## Current Problem

The web player resolves desktop downloads through `readDesktopBinaryFile`, which reads the whole MP3 in Electron main, base64-encodes it, sends it over IPC, and creates a renderer blob URL. `apps/desktop/src/main/fileSystemIpc.ts` also caps readable files at 100 MB. Large podcast files therefore fail local resolution and fall back to remote playback.

## Design

Add a desktop-only `lumoralingo-media://` protocol in Electron main. The trusted renderer asks main for a local media URL for an already-indexed download path. Main validates the path against the existing desktop file root guardrails, stores a random in-memory token for the file, and returns a tokenized protocol URL. The protocol handler serves the file with `Range` support so Chromium's audio stack can stream and seek normally.

## Scope

- Keep the existing download folder and desktop audio index behavior.
- Keep legacy blob/base64 fallback only if the new stream URL method is unavailable or fails.
- Do not change mobile, backend production API behavior, or podcast transcript generation.

## Security

- The IPC method remains restricted to the trusted app origin.
- The protocol URL contains an opaque token, not a file path.
- The handler re-validates that the resolved file path is still under an approved desktop root before serving.
- Only audio-like file extensions are eligible for local media URLs.

## Verification

- Web unit tests should prove desktop playback prefers the stream URL and no longer calls `readDesktopBinaryFile` when that URL is available.
- Desktop smoke/static tests should prove the local media protocol handler exists and supports `Range` responses.
