# Fun-ASR Realtime Captions Implementation Plan

> **For OpenCode:** Implement directly in the worktree. Do not use TDD. Do not use subagents. Do not commit unless the user explicitly asks.

**Goal:** Add Fun-ASR as a backend realtime caption provider and let web/mobile Live CC select it when enabled by backend config.

**Architecture:** Keep the existing app Live CC protocol between clients and `/api/realtime-captions/ws`. Add provider routing in the backend: Voxtral remains a pass-through upstream proxy, while Fun-ASR adapts app JSON/base64 PCM events to DashScope `run-task`/binary audio/`finish-task` protocol and maps DashScope results back to app caption events.

**Tech Stack:** FastAPI WebSocket routes, `websockets` v15, DashScope raw WebSocket protocol, React/Vite settings, Expo mobile Live CC controller, Vitest, pytest.

---

## Task 1: Add Backend Realtime Provider Settings

**Files:**

- Modify: `app/config.py`
- Modify: `tests/test_realtime_captions_router_unit.py`

**Implementation:**

Add settings near existing realtime caption settings:

- `REALTIME_CAPTION_PROVIDER: str = "voxtral"`
- `REALTIME_CAPTION_ENABLED_PROVIDERS: list[str] = ["voxtral"]`
- `FUN_ASR_REALTIME_MODEL: str = "fun-asr-realtime"`
- `FUN_ASR_REALTIME_SAMPLE_RATE: int = 16000`
- `FUN_ASR_REALTIME_FORMAT: str = "pcm"`

Add a Pydantic validator for `REALTIME_CAPTION_ENABLED_PROVIDERS` that accepts comma-separated strings and lists.

Add helper tests after implementation for:

- CSV enabled-provider parsing.
- Default provider fallback.
- Disabled provider rejection.

**Verification:**

Run:

```powershell
uv run pytest tests/test_realtime_captions_router_unit.py -q
```

Expected: pass.

---

## Task 2: Refactor `/api/realtime-captions/ws` For Provider Routing

**Files:**

- Modify: `app/api/routers/content_interfaces/realtime_captions.py`
- Modify: `tests/test_realtime_captions_router_unit.py`

**Implementation:**

Keep current Voxtral helpers and behavior intact, but split routing:

- Add `normalize_realtime_provider(provider: str | None) -> str`.
- Add `get_enabled_realtime_caption_providers() -> list[str]`.
- Add `get_realtime_caption_config() -> dict` for HTTP config output.
- Add `@router.get("/config")` returning enabled providers and default provider.
- Change WebSocket handler signature to accept `provider: str | None = Query(default=None)`.
- If provider resolves to `voxtral`, run the existing proxy logic.
- If provider resolves to `fun_asr`, call a new Fun-ASR adapter function.
- If provider is unknown/disabled, close with code `1008`.

Provider labels:

- `voxtral` -> `Voxtral Realtime`
- `fun_asr` -> `Fun-ASR Realtime`

Only expose `fun_asr` from `/config` when it is enabled and `DASHSCOPE_API_KEY` is configured.

**Verification:**

Run:

```powershell
uv run pytest tests/test_realtime_captions_router_unit.py -q
```

Expected: pass.

---

## Task 3: Implement Fun-ASR Protocol Adapter Helpers

**Files:**

- Modify: `app/api/routers/content_interfaces/realtime_captions.py`
- Modify: `tests/test_realtime_captions_router_unit.py`

**Implementation:**

Add constants and pure helpers:

- `FUN_ASR_REALTIME_WS_URL = "wss://dashscope.aliyuncs.com/api-ws/v1/inference"`
- `build_fun_asr_headers(api_key: str | None = None) -> dict[str, str]`
- `build_fun_asr_run_task_message(task_id: str) -> str`
- `build_fun_asr_finish_task_message(task_id: str) -> str`
- `parse_app_realtime_message(raw: str) -> dict | None`
- `decode_app_audio_payload(payload: dict) -> bytes | None`
- `build_app_caption_delta(delta: str) -> str`
- `build_app_caption_done(text: str | None = None) -> str`
- `build_app_caption_error(message: str, code: str | None = None) -> str`

The `run-task` payload must use:

```json
{
  "task_group": "audio",
  "task": "asr",
  "function": "recognition",
  "model": "fun-asr-realtime",
  "parameters": {
    "format": "pcm",
    "sample_rate": 16000
  },
  "input": {}
}
```

Use `Authorization: Bearer <DASHSCOPE_API_KEY>`.

**Verification:**

Run:

```powershell
uv run pytest tests/test_realtime_captions_router_unit.py -q
```

Expected: pass.

---

## Task 4: Implement Fun-ASR WebSocket Bridge

**Files:**

- Modify: `app/api/routers/content_interfaces/realtime_captions.py`
- Modify: `tests/test_realtime_captions_router_unit.py`

**Implementation:**

Add async bridge functions:

- `_fun_asr_client_to_upstream(client_ws, upstream_ws, task_id, task_started)`
- `_fun_asr_upstream_to_client(client_ws, upstream_ws, task_started)`
- `_fun_asr_realtime_caption_proxy(websocket)`

Flow:

1. Validate `DASHSCOPE_API_KEY` before upstream connect.
2. Connect to DashScope with Fun-ASR headers.
3. Send `run-task` immediately after connect.
4. Start concurrent client-to-upstream and upstream-to-client loops.
5. Wait for `task-started` before forwarding decoded audio bytes.
6. Forward `input_audio_buffer.append.audio` as binary bytes.
7. On `input_audio_buffer.commit` with `final=true`, send `finish-task`.
8. Ignore `session.update` and non-final commits.
9. On `task-failed`, send app error event and close.
10. On `task-finished`, send app `transcription.done` and close normally.

Important mapping detail:

Fun-ASR `result-generated` text is cumulative for the current sentence. The adapter must keep the previous sentence text and emit only the incremental suffix as `transcription.delta`. Do not map every `sentence_end=true` to `transcription.done`, because the web controller treats `done` as the end of the whole Live CC session.

**Verification:**

Run:

```powershell
uv run pytest tests/test_realtime_captions_router_unit.py -q
```

Expected: pass.

---

## Task 5: Add Web Provider Setting And URL Construction

**Files:**

- Modify: `apps/web/src/context/GlobalContext.tsx`
- Modify: `apps/web/src/context/globalSettingsPodcast.test.ts`
- Modify: `apps/web/src/utils/voxtralRealtime.ts`
- Modify: `apps/web/src/utils/voxtralRealtime.test.ts`
- Modify: `apps/web/src/context/PodcastContext.tsx`
- Modify: `apps/web/src/views/SettingsPage.tsx`

**Implementation:**

Add `realtimeCaptionProvider: string` to `GlobalSettings`, defaulting to empty string for backend default.

Add helper in `voxtralRealtime.ts`:

```ts
export function appendRealtimeCaptionProvider(
  proxyWsUrl: string,
  provider: string | null | undefined,
): string
```

The helper should add `provider=<trimmed>` only when non-empty.

Update `PodcastContext.startLiveCaptions` to build URL by applying provider first, then existing upstream URL helper.

Update Settings UI to add a simple Live CC Provider control near the realtime caption URL setting. Keep options minimal:

- Backend default: empty string
- Voxtral: `voxtral`
- Fun-ASR: `fun_asr`

If a config fetch is added in the same task, source options from `/api/realtime-captions/config`; otherwise keep the first implementation static and backend still rejects disabled providers.

**Verification:**

Run:

```powershell
pnpm --filter @lumoralingo/web test -- src/context/globalSettingsPodcast.test.ts src/utils/voxtralRealtime.test.ts src/context/podcast/PodcastRealtimeCaptionController.test.ts
```

Expected: pass.

---

## Task 6: Add Mobile Provider Propagation

**Files:**

- Modify: `apps/mobile/src/features/podcast/mobileLiveCaptionController.ts`
- Modify: `apps/mobile/src/features/podcast/mobileLiveCaptionController.test.ts`
- Modify: mobile settings store files found by searching `podcastSpeed` / `transcriptionRemote*`
- Modify: mobile podcast player code where `resolveMobileRealtimeCaptionWsUrl` is called

**Implementation:**

Add optional `provider?: string | null` to `resolveMobileRealtimeCaptionWsUrl`.

Add helper:

```ts
export function appendMobileRealtimeCaptionProvider(
  proxyWsUrl: string,
  provider: string | null | undefined,
): string
```

Use the selected mobile setting when building the Live CC WebSocket URL. Keep mobile behavior otherwise unchanged.

**Verification:**

Run:

```powershell
pnpm --filter @lumoralingo/mobile test -- src/features/podcast/mobileLiveCaptionController.test.ts
```

If the mobile package does not expose that exact test command, run the repository's existing mobile test command for this file.

Expected: pass.

---

## Task 7: Documentation And Manual Verification

**Files:**

- Modify: `docs/playbooks/podcast-system-runtime.md`
- Modify: `docs/playbooks/voice-integrations.md`
- Optionally modify: `.env.example`

**Implementation:**

Document:

- Fun-ASR Live CC uses `DASHSCOPE_API_KEY`.
- Enable with `REALTIME_CAPTION_ENABLED_PROVIDERS=voxtral,fun_asr`.
- Select default with `REALTIME_CAPTION_PROVIDER=fun_asr` if desired.
- Client can override provider per Live CC session.
- Fun-ASR Live CC is ephemeral and does not save podcast transcripts.

Manual verification:

1. Set `DASHSCOPE_API_KEY`.
2. Set `REALTIME_CAPTION_ENABLED_PROVIDERS=voxtral,fun_asr`.
3. Start backend and web/mobile client.
4. Download a podcast episode so Live CC can capture local audio.
5. Select Fun-ASR in settings.
6. Start Live CC and verify captions update.
7. Stop Live CC and verify backend logs contain no API key.

---

## Final Verification

Run targeted checks from the worktree:

```powershell
uv run pytest tests/test_realtime_captions_router_unit.py -q
pnpm --filter @lumoralingo/web test -- src/context/globalSettingsPodcast.test.ts src/utils/voxtralRealtime.test.ts src/context/podcast/PodcastRealtimeCaptionController.test.ts
pnpm --filter @lumoralingo/mobile test -- src/features/podcast/mobileLiveCaptionController.test.ts
```

If package scripts differ, inspect package scripts and run the closest targeted test command. Do not claim completion unless the commands run or the blocker is reported.
