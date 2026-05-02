# Service Endpoint Configuration Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add configurable realtime-caption and transcription service endpoints while keeping service API keys in backend environment variables.

**Architecture:** Web settings persist endpoint URLs only. Realtime captions connect through a backend WebSocket proxy so the backend can add `Authorization: Bearer <REALTIME_CAPTION_API_KEY>` to upstream connections. Remote transcription keeps using backend orchestration and receives `Authorization: Bearer <TRANSCRIPTION_REMOTE_API_KEY>` from backend code.

**Tech Stack:** React 19, Vite, Vitest, FastAPI WebSocket, httpx/websockets, pytest.

---

## Task 1: Add Web Settings Defaults

**Files:**

- Modify: `apps/web/src/context/GlobalContext.tsx`
- Modify: `apps/web/src/context/globalSettingsPodcast.test.ts`
- Modify: `apps/web/src/views/SettingsPage.tsx`

**Steps:**

1. Add failing assertions that `DEFAULT_SETTINGS.realtimeCaptionWsUrl` and `DEFAULT_SETTINGS.transcriptionRemoteUrl` default to empty strings.
2. Run `pnpm --filter @lumoralingo/web test -- src/context/globalSettingsPodcast.test.ts` and verify failure.
3. Add both keys to `GlobalSettings` and `DEFAULT_SETTINGS`.
4. Add URL inputs in Settings: one near backend/service routing, one under podcast/transcription defaults.
5. Re-run the settings test.

## Task 2: Route Realtime Captions Through Backend Proxy

**Files:**

- Create: `app/api/routers/content_interfaces/realtime_captions.py`
- Modify: `app/api/routers/content_interfaces/__init__.py`
- Modify: `app/config.py`
- Modify: `apps/web/src/context/PodcastContext.tsx`
- Modify: `apps/web/src/context/podcast/PodcastRealtimeCaptionController.test.ts`

**Steps:**

1. Add backend config fields `REALTIME_CAPTION_API_KEY` and `REALTIME_CAPTION_DEFAULT_WS_URL`.
2. Add helper tests for upstream Authorization header creation and safe URL resolution.
3. Implement `/api/realtime-captions/ws` WebSocket proxy.
4. Proxy accepts `upstream_url` query parameter, falls back to backend default, and relays binary/text messages bidirectionally.
5. Backend sends `Authorization: Bearer <REALTIME_CAPTION_API_KEY>` upstream when configured.
6. Update `PodcastContext` to build backend proxy URL with optional configured upstream URL from Settings and pass it into the controller.
7. Update controller tests to assert custom `wsUrl` is used.

## Task 3: Add Transcription Authorization Support

**Files:**

- Modify: `app/config.py`
- Modify: `app/services/transcription/remote.py`
- Modify: `app/api/routers/content_interfaces/transcription.py`
- Modify: `app/api/routers/content_interfaces/audiobook.py`
- Modify: `app/services/content/podcast_transcription_service.py`
- Modify: related tests under `tests/`

**Steps:**

1. Add failing tests that `RemoteTranscriptionEngine` sends `Authorization: Bearer <key>`.
2. Add failing tests that `/api/transcribe` accepts `Authorization: Bearer <key>` as well as legacy `x-api-key`.
3. Add `TRANSCRIPTION_REMOTE_API_KEY` to backend settings.
4. Update remote engine header construction to prefer Authorization while preserving `x-api-key` compatibility only where existing tests or call sites require it.
5. Update audiobook and podcast transcription paths to use `TRANSCRIPTION_REMOTE_API_KEY` when a `remote_url` is provided and the request did not include an explicit key.

## Task 4: Wire Frontend Transcription Remote URL

**Files:**

- Modify: `apps/web/src/views/player/UnifiedPlayerView.tsx` or the transcription trigger owner discovered during implementation
- Modify: `apps/web/src/views/audiobook/*` or shared audiobook API caller discovered during implementation
- Modify: `packages/api/src/endpoints/audiobook.ts` if request shape needs typed support

**Steps:**

1. Locate podcast intensive and audiobook transcription trigger call sites.
2. Add tests where practical for request body construction.
3. Send `remote_url` only when `settings.transcriptionRemoteUrl.trim()` is non-empty.
4. Do not send API keys from frontend.

## Task 5: Final Verification

**Commands:**

- `pnpm --filter @lumoralingo/web test -- src/context/globalSettingsPodcast.test.ts src/context/podcast/PodcastRealtimeCaptionController.test.ts`
- `pnpm --filter @lumoralingo/web typecheck`
- `uv run pytest tests/test_transcription_remote_unit.py tests/test_transcription_router.py tests/test_podcast_transcription_service_unit.py tests/test_audiobook_router_unit.py -v`
- `pnpm --filter @lumoralingo/web build`

Commit everything once verification passes.
