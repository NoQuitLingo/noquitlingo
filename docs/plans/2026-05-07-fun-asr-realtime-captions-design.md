# Fun-ASR Realtime Captions Design

## Goal

Add Fun-ASR realtime speech recognition as a reusable backend capability, initially consumed only by Podcast Live CC. Users should be able to switch Live CC providers from the client after the backend enables/configures providers.

## Decisions

- Use the existing `/api/realtime-captions/ws` backend WebSocket boundary.
- Add provider routing behind that endpoint instead of exposing DashScope directly to web or mobile.
- Keep API keys server-side and reuse `DASHSCOPE_API_KEY` for Fun-ASR.
- Do not add a configurable Fun-ASR WebSocket URL. The provider uses DashScope's official realtime endpoint internally.
- Keep Voxtral support as an existing provider.
- Do not persist Live CC output as canonical podcast transcript data.
- Development should happen in a git worktree.
- Do not use TDD or subagents for this implementation.

## Current State

Web and mobile Live CC controllers already send a Voxtral-style app protocol to the backend:

- `session.update` sets the model.
- `input_audio_buffer.append` carries base64 PCM16 audio.
- `input_audio_buffer.commit` marks buffer boundaries or final stop.

The backend currently proxies `/api/realtime-captions/ws` to a configured upstream WebSocket and forwards messages unchanged. This fits Voxtral/vLLM, but Fun-ASR requires a different protocol: connect with DashScope auth, send `run-task`, wait for `task-started`, send binary audio frames, send `finish-task`, and map `result-generated` events back to the app protocol.

## Backend Design

`/api/realtime-captions/ws` will accept a `provider` query parameter. If absent, the backend uses `REALTIME_CAPTION_PROVIDER`.

Supported provider ids:

- `voxtral`: existing pass-through proxy behavior.
- `fun_asr`: DashScope Fun-ASR realtime adapter.

New backend settings:

- `REALTIME_CAPTION_PROVIDER`: default provider, initially `voxtral`.
- `REALTIME_CAPTION_ENABLED_PROVIDERS`: comma-separated allowlist, initially `voxtral`.
- `FUN_ASR_REALTIME_MODEL`: default `fun-asr-realtime`.
- `FUN_ASR_REALTIME_SAMPLE_RATE`: default `16000`.
- `FUN_ASR_REALTIME_FORMAT`: default `pcm`.
- Optional advanced fields can be added only if needed: language hints, VAD silence threshold, semantic punctuation, heartbeat.

The Fun-ASR adapter will:

- Connect to `wss://dashscope.aliyuncs.com/api-ws/v1/inference` with `Authorization: Bearer <DASHSCOPE_API_KEY>`.
- Generate a unique task id per Live CC session.
- Send `run-task` using `task_group=audio`, `task=asr`, `function=recognition`, `streaming=duplex`, configured model/sample rate/format.
- Decode `input_audio_buffer.append.audio` base64 payloads and forward raw PCM bytes as binary messages after `task-started`.
- Treat `input_audio_buffer.commit` with `final=true` as `finish-task`.
- Ignore non-final boundary commits except for local state reset if needed.
- Convert `result-generated` events to app protocol events.
- Convert `task-failed` to `{ type: "error", message, code }` and close the client socket.

## Client Design

Add a client Live CC provider setting while preserving the existing Live CC controllers.

Web settings:

- Add `realtimeCaptionProvider` to `GlobalSettings` with an empty/default value meaning backend default.
- Settings UI exposes provider choices returned by backend config, not hardcoded secrets.

Mobile settings:

- Keep parity with web settings for the provider key.
- Mobile passes the selected provider to `resolveMobileRealtimeCaptionWsUrl`.

Live CC startup will build:

```text
/api/realtime-captions/ws?provider=<selected-provider>&upstream_url=<optional-voxtral-url>
```

For Fun-ASR, `upstream_url` is ignored or rejected to avoid implying arbitrary DashScope endpoint configuration.

## Provider Config API

Add a small authenticated HTTP endpoint for client configuration, for example `GET /api/realtime-captions/config`:

```json
{
  "default_provider": "voxtral",
  "providers": [
    { "id": "voxtral", "label": "Voxtral Realtime" },
    { "id": "fun_asr", "label": "Fun-ASR Realtime" }
  ]
}
```

Only providers enabled by backend config are returned. If Fun-ASR is enabled but `DASHSCOPE_API_KEY` is missing, the endpoint should either omit it or return it as unavailable with a non-secret reason. The first implementation should prefer omission to keep UI simple.

## Error Handling

- Unknown or disabled provider: close WebSocket with policy violation and a concise reason.
- Missing `DASHSCOPE_API_KEY` for Fun-ASR: send an app error event and close.
- Fun-ASR `task-failed`: forward redacted error code/message to the client.
- Non-JSON client message for Fun-ASR: ignore or return an app error; do not crash the proxy.
- Audio before `task-started`: buffer briefly or wait on an event before sending; avoid dropping first chunks during startup.
- Never log API keys or full authorization headers.

## Testing And Verification

No TDD workflow will be used. Implementation should still include focused tests after code changes:

- Backend unit tests for provider parsing, enabled-provider config, and Fun-ASR event mapping.
- Backend unit tests for DashScope auth header construction using `DASHSCOPE_API_KEY`.
- Web tests for provider setting defaults and URL query construction.
- Mobile tests for provider query propagation.
- Manual verification with `DASHSCOPE_API_KEY` configured and Fun-ASR enabled.

## Non-Goals

- No browser/mobile direct DashScope connection.
- No client-stored DashScope key.
- No Fun-ASR batch transcript persistence in this phase.
- No SDK-based Python `Recognition` integration; use the raw WebSocket protocol for backend adapter control.
- No git subagents.
