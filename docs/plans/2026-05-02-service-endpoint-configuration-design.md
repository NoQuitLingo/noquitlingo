# Service Endpoint Configuration Design

## Goal

Make realtime captions and transcription more versatile by allowing users to configure service endpoint URLs while keeping API keys out of browser storage.

## Current State

- Realtime podcast captions use the Voxtral realtime client with a default WebSocket URL in `apps/web/src/utils/voxtralRealtime.ts`.
- The realtime controller already accepts an optional `wsUrl`, but normal podcast playback does not expose a user-facing configuration path.
- Backend transcription already supports `remote_url` and `api_key` through `get_default_engine()` and remote transcription engines.
- Audiobook transcription accepts `remote_url` and `api_key` request fields.
- Podcast transcription service accepts remote transcription options internally, but normal UI configuration is not centralized.
- Settings are already persisted through `GlobalContext` and surfaced in `SettingsPage`.

## Decisions

- Store endpoint URLs in the existing Settings UI and `GlobalSettings`.
- Do not store API keys in frontend localStorage or desktop settings.
- Store service API keys in backend environment variables.
- Use `Authorization: Bearer <api_key>` for outbound calls to protected realtime/transcription services.
- Preserve existing remote transcription compatibility where practical.

## Settings

Add two URL settings:

- `realtimeCaptionWsUrl`: upstream realtime caption WebSocket URL. Empty means use the app default.
- `transcriptionRemoteUrl`: remote transcription HTTP endpoint URL. Empty means use backend/local default transcription behavior.

These belong in the existing Settings page near backend and podcast defaults. They are service endpoint settings, not replacements for `backendBaseUrl`.

## Backend Environment

Add backend settings:

- `REALTIME_CAPTION_API_KEY`: optional API key for protected realtime caption upstreams.
- `TRANSCRIPTION_REMOTE_API_KEY`: optional API key for protected remote transcription upstreams.

The backend formats both as:

```text
Authorization: Bearer <api_key>
```

## Realtime Captions Flow

The browser should not connect directly to key-protected realtime services because WebSocket constructors cannot set arbitrary `Authorization` headers.

Add an app-backend WebSocket proxy for realtime captions:

1. Frontend connects to the app backend proxy.
2. Frontend passes the configured upstream realtime URL as a safe parameter or initial message.
3. Backend validates the upstream URL.
4. Backend opens the upstream WebSocket.
5. Backend adds `Authorization: Bearer <REALTIME_CAPTION_API_KEY>` when configured.
6. Backend relays client audio/events upstream and upstream transcription events downstream.

If no upstream URL is configured, the backend proxy uses the default Voxtral realtime URL.

## Transcription Flow

For podcast and audiobook transcription:

1. Frontend reads `transcriptionRemoteUrl` from settings.
2. If set, frontend sends `remote_url` with the transcription request.
3. Frontend does not send API keys.
4. Backend uses `TRANSCRIPTION_REMOTE_API_KEY` when constructing the remote transcription engine.
5. Remote engine sends `Authorization: Bearer <TRANSCRIPTION_REMOTE_API_KEY>`.

The existing `/api/transcribe` worker endpoint should accept both legacy `x-api-key` and `Authorization: Bearer ...` so newer clients and older workers can interoperate.

## Error Handling

- Invalid realtime upstream URL: report a user-facing realtime server configuration error.
- Missing/failed realtime proxy connection: keep current live-caption error behavior.
- Missing transcription remote URL: use local/backend default behavior.
- Remote transcription 401/403: surface transcription failure and log that remote authentication failed without logging the key.
- Never log full API keys.

## Testing

- Unit-test settings defaults and persistence shape.
- Unit-test realtime URL resolution and backend proxy URL construction.
- Unit-test backend Authorization header construction for transcription remote calls.
- Unit-test `/api/transcribe` authentication with `Authorization: Bearer` and legacy `x-api-key`.
- Keep existing realtime caption controller and PlayerBar tests green.
- Run web typecheck/build and targeted backend tests for transcription auth/proxy behavior.

## Non-Goals

- No browser-stored service API keys.
- No named service profiles in this first version.
- No provider-specific UI beyond generic Realtime WS URL and Transcription Remote URL.
- No replacement of saved batch transcripts with realtime captions.
