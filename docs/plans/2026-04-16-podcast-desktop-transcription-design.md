# Podcast Desktop Transcription Fix Design

## Goal

Fix the desktop-local podcast transcription flow so it is explicit about desktop-only generation, avoids renderer-side full-audio base64 transfer, keeps UI status consistent, and restores generated API contracts.

## Approach

Use the existing desktop-exported audio path as the handoff boundary. The web renderer resolves a validated local audio path, then submits that path to the local loopback transcription runtime. The backend accepts `local_file_path` only for loopback local-runtime requests and feeds that path into the existing transcription engine.

## Scope

- Add `local_file_path` support to `POST /api/transcribe/jobs` for local runtime requests.
- Keep remote API-key clients limited to existing `file` or `audio_url` inputs.
- Change podcast web transcription generation buttons to show a clear desktop-only message outside the desktop runtime.
- Change desktop transcription submission to avoid `readDesktopBinaryFile` and multipart file upload.
- Treat `retranscribing` as an active loading state in all podcast action buttons.
- Regenerate OpenAPI TypeScript schemas after route changes.

## Testing

- Backend unit tests should prove `local_file_path` is accepted for loopback requests and rejected for non-local/API-key requests.
- Frontend tests should prove desktop transcription posts `local_file_path` and does not read binary audio through the desktop bridge.
- Frontend status tests should prove `retranscribing` uses the loader action icon and button spinner condition.

## Out Of Scope

- Mobile podcast transcript generation remains unavailable.
- Cross-machine remote transcription by arbitrary local file path is not supported.
- A full task-state persistence rewrite is not included.
