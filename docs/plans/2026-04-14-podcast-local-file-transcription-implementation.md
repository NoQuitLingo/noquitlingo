# Podcast Local-File Transcription Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Replace the current podcast provider/server-based transcription flow with a desktop local-file-first flow that transcribes the same downloaded audio used for playback and only uploads transcript results to the account backend.

**Architecture:** Desktop clients become responsible for ensuring the podcast MP3 is downloaded, running transcription against that local file, and uploading completed transcript payloads. The main backend stops orchestrating podcast transcription execution and instead exposes a persistence-oriented endpoint that saves transcript text and segments for the target episode.

**Tech Stack:** FastAPI, Pydantic, SQLAlchemy async, React, TypeScript, Zustand, Electron desktop bridge, existing local `/api/transcribe/jobs` runtime.

---

### Task 1: Add backend transcript-result contract

**Files:**

- Modify: `app/models/content/podcast_schemas.py`
- Modify: `app/api/routers/content_interfaces/podcast_transcription_routes.py`
- Test: `tests/test_podcast_transcription_routes_unit.py`

**Step 1: Write the failing test**

Add a unit test that posts a completed transcript payload to a new endpoint and asserts:

1. The route accepts `full_text` and `segments`.
2. The route calls a persistence service function with `episode_id` and payload.
3. The route returns `{"status": "completed", "message": "Transcript saved."}`.

Suggested test target:

```python
async def test_save_transcription_result_returns_completed(...):
    ...
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_podcast_transcription_routes_unit.py -v`

Expected: FAIL because the new request schema or route does not exist yet.

**Step 3: Write minimal implementation**

In `app/models/content/podcast_schemas.py` add a dedicated request model for result persistence, for example:

```python
class SaveTranscriptionResultRequest(BaseModel):
    full_text: str
    segments: List[Dict[str, Any]]
```

In `app/api/routers/content_interfaces/podcast_transcription_routes.py` add:

```python
@router.post("/episode/{episode_id}/transcription-result", response_model=TranscribeResponse)
async def save_transcription_result(...):
    ...
```

Route behavior should be thin: validate input, call the service, map known errors to HTTP status codes, return a stable success payload.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_podcast_transcription_routes_unit.py -v`

Expected: PASS for the new route test.

**Step 5: Commit**

```bash
git add app/models/content/podcast_schemas.py app/api/routers/content_interfaces/podcast_transcription_routes.py tests/test_podcast_transcription_routes_unit.py
git commit -m "feat: add podcast transcription result endpoint"
```

### Task 2: Move backend podcast transcription service to persistence-only behavior

**Files:**

- Modify: `app/services/content/podcast_transcription_service.py`
- Modify: `app/api/routers/content_interfaces/podcast_transcription_routes.py`
- Test: `tests/test_podcast_transcription_service.py` or create one if missing

**Step 1: Write the failing test**

Add a service test for a new persistence function, for example `save_episode_transcription_result(...)`, that asserts:

1. Existing episode is updated.
2. `transcript_status` becomes `completed`.
3. `transcript_text` and `transcript_segments` are saved.
4. Unknown episode raises the service-level not-found error.

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_podcast_transcription_service.py -v`

Expected: FAIL because the new service function does not exist.

**Step 3: Write minimal implementation**

Add a small persistence function to `app/services/content/podcast_transcription_service.py`, for example:

```python
async def save_episode_transcription_result(*, db, episode_id, full_text, segments) -> None:
    ...
```

This function should:

1. Load the target `PodcastEpisode`.
2. Raise `EpisodeNotFoundError` if absent.
3. Set `transcript_status = "completed"`.
4. Save `transcript_text` and `transcript_segments`.
5. Commit once.

Do not carry over provider, remote URL, local path, background task, or audio download logic into this function.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_podcast_transcription_service.py -v`

Expected: PASS.

**Step 5: Commit**

```bash
git add app/services/content/podcast_transcription_service.py app/api/routers/content_interfaces/podcast_transcription_routes.py tests/test_podcast_transcription_service.py
git commit -m "refactor: persist podcast transcript results directly"
```

### Task 3: Add a web local transcription flow helper

**Files:**

- Create: `apps/web/src/views/podcast/runPodcastLocalTranscriptionFlow.ts`
- Modify: `apps/web/src/api/podcast.ts`
- Test: `apps/web/src/views/podcast/runPodcastLocalTranscriptionFlow.test.ts`

**Step 1: Write the failing test**

Add a focused test that asserts the helper performs this sequence:

1. Ensure download if needed.
2. Resolve local playback-aligned file path.
3. Run local transcription.
4. Save results through the new backend endpoint.

Test should also assert that the helper never constructs provider payloads.

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test -- runPodcastLocalTranscriptionFlow`

Expected: FAIL because helper does not exist.

**Step 3: Write minimal implementation**

Create `apps/web/src/views/podcast/runPodcastLocalTranscriptionFlow.ts` with one exported function, for example:

```ts
export async function runPodcastLocalTranscriptionFlow(...) {
  ...
}
```

Keep it small. It should orchestrate existing utilities rather than introducing new abstraction layers.

It should:

1. Reuse current download trigger capability.
2. Reuse `resolveTranscriptLocalFilePath(...)`.
3. Call a local transcription runtime helper.
4. Call a new `saveTranscriptionResult(...)` API helper.

In `apps/web/src/api/podcast.ts` add a dedicated client method for the new endpoint, for example:

```ts
export async function saveTranscriptionResult(...) {
  ...
}
```

**Step 4: Run test to verify it passes**

Run: `pnpm --filter @lumoralingo/web test -- runPodcastLocalTranscriptionFlow`

Expected: PASS.

**Step 5: Commit**

```bash
git add apps/web/src/views/podcast/runPodcastLocalTranscriptionFlow.ts apps/web/src/views/podcast/runPodcastLocalTranscriptionFlow.test.ts apps/web/src/api/podcast.ts
git commit -m "feat: add web local podcast transcription flow"
```

### Task 4: Switch web podcast entry points to the shared local flow

**Files:**

- Modify: `apps/web/src/views/podcast/PodcastFeedDetailView.tsx`
- Modify: `apps/web/src/views/podcast/PodcastDownloadsView.tsx`
- Modify: `apps/web/src/views/podcast/PodcastFavoritesView.tsx`
- Test: update relevant existing view tests if present

**Step 1: Write the failing test**

For at least one podcast entry view, add or update a test asserting the transcript action:

1. Triggers the shared local transcription flow helper.
2. Does not pass provider/server/api-key state.
3. Shows download/transcription/save messaging via existing toast mechanism.

**Step 2: Run test to verify it fails**

Run the relevant web test command for the touched view file(s).

Expected: FAIL because the view still builds old provider payloads.

**Step 3: Write minimal implementation**

In each of the three files:

1. Replace inline provider-selection logic.
2. Call `runPodcastLocalTranscriptionFlow(...)`.
3. Keep view responsibilities limited to status, toast, and follow-up refresh/polling.

Do not leave dead provider branches in place.

**Step 4: Run test to verify it passes**

Run the same relevant web test command.

Expected: PASS.

**Step 5: Commit**

```bash
git add apps/web/src/views/podcast/PodcastFeedDetailView.tsx apps/web/src/views/podcast/PodcastDownloadsView.tsx apps/web/src/views/podcast/PodcastFavoritesView.tsx
git commit -m "refactor: use local podcast transcription flow in web views"
```

### Task 5: Remove web transcription provider settings UI and state usage

**Files:**

- Modify: `apps/web/src/views/SettingsPage.tsx`
- Modify: `packages/store/src/modules/settings/types.ts`
- Modify: `packages/store/src/modules/settings/store.ts`
- Modify: any web code reading `transcriptionRemote*`
- Test: relevant store or settings tests if present

**Step 1: Write the failing test**

If settings/store tests exist, update them to assert the transcription provider keys are gone.

If no tests exist, write a small store-level test that checks the removed keys are no longer part of the settings contract.

**Step 2: Run test to verify it fails**

Run the relevant store/web test command.

Expected: FAIL because the old keys still exist.

**Step 3: Write minimal implementation**

Remove from the shared settings contract:

1. `transcriptionRemoteEnabled`
2. `transcriptionRemoteProvider`
3. `transcriptionRemoteUrl`
4. `transcriptionRemoteApiKey`
5. `transcriptionRemoteAliyunApiKey`
6. `transcriptionRemoteModel`

Remove the `Transcription Service` section from `apps/web/src/views/SettingsPage.tsx`.

Also remove any remaining web references to these settings.

Do not add compatibility adapters or legacy fallbacks.

**Step 4: Run test to verify it passes**

Run the same store/web test command.

Expected: PASS.

**Step 5: Commit**

```bash
git add apps/web/src/views/SettingsPage.tsx packages/store/src/modules/settings/types.ts packages/store/src/modules/settings/store.ts
git commit -m "refactor: remove web transcription provider settings"
```

### Task 6: Remove mobile transcription provider settings UI and call-site branching

**Files:**

- Modify: `apps/mobile/app/settings.tsx`
- Modify: `apps/mobile/app/podcast/[id].tsx`
- Modify: `apps/mobile/app/podcast/intensive.tsx`
- Test: relevant mobile tests if present

**Step 1: Write the failing test**

If mobile tests exist, add one assertion that podcast transcript triggers no longer read provider/server settings.

If no test harness exists here, document the absence and add a targeted unit test where feasible.

**Step 2: Run test to verify it fails**

Run the relevant mobile test command.

Expected: FAIL because mobile still references `transcriptionRemote*` state.

**Step 3: Write minimal implementation**

In mobile settings:

1. Remove the `Podcast & Transcription` provider configuration controls.

In mobile podcast screens:

1. Remove provider/server/api-key branching.
2. Switch to the same product rule as web: local file first, local transcription runtime, result save.

If mobile cannot yet support the full local file flow, explicitly disable the transcript trigger there for now instead of preserving old provider semantics.

**Step 4: Run test to verify it passes**

Run the same mobile test command.

Expected: PASS.

**Step 5: Commit**

```bash
git add apps/mobile/app/settings.tsx apps/mobile/app/podcast/[id].tsx apps/mobile/app/podcast/intensive.tsx
git commit -m "refactor: remove mobile transcription provider flow"
```

### Task 7: Remove obsolete podcast backend execution-routing inputs

**Files:**

- Modify: `app/models/content/podcast_schemas.py`
- Modify: `app/api/routers/content_interfaces/podcast_transcription_routes.py`
- Modify: `app/services/content/podcast_transcription_service.py`
- Modify: `tests/test_podcast_transcription_routes_unit.py`
- Modify: `tests/test_podcast_transcription_service.py`

**Step 1: Write the failing test**

Update backend tests so the podcast API contract no longer expects:

1. `remote_url`
2. `api_key`
3. `local_file_path`
4. `remote_provider`
5. `remote_model`

Expected contract should be persistence-oriented only.

**Step 2: Run test to verify it fails**

Run:

`uv run pytest tests/test_podcast_transcription_routes_unit.py tests/test_podcast_transcription_service.py -v`

Expected: FAIL because old request models and route behavior still exist.

**Step 3: Write minimal implementation**

Remove obsolete podcast execution-routing request fields and dead code paths from the podcast backend flow.

The only podcast-specific backend transcription behavior should be:

1. Persisting completed transcript results.
2. Optionally clearing or replacing old transcript data for retranscription.

Leave generic `/api/transcribe/jobs` alone if still needed as a local runtime primitive, but stop threading it through podcast backend product APIs.

**Step 4: Run test to verify it passes**

Run the same backend test command.

Expected: PASS.

**Step 5: Commit**

```bash
git add app/models/content/podcast_schemas.py app/api/routers/content_interfaces/podcast_transcription_routes.py app/services/content/podcast_transcription_service.py tests/test_podcast_transcription_routes_unit.py tests/test_podcast_transcription_service.py
git commit -m "refactor: simplify podcast transcription backend contract"
```

### Task 8: Verify the new end-to-end flow

**Files:**

- Reference: `apps/web/src/views/player/podcastAudioSource.ts`
- Reference: `apps/web/src/views/podcast/resolveTranscriptLocalFilePath.ts`
- Reference: `apps/web/src/utils/desktopAudioLibrary.ts`
- Reference: `docs/plans/2026-04-14-podcast-local-file-transcription-design.md`

**Step 1: Run focused backend tests**

Run:

`uv run pytest tests/test_podcast_transcription_routes_unit.py tests/test_podcast_transcription_service.py -v`

Expected: PASS.

**Step 2: Run focused web tests**

Run the relevant web tests for:

1. local transcription flow helper
2. touched podcast views

Expected: PASS.

**Step 3: Run targeted manual desktop verification**

Verify this exact product path:

1. Sign in with a production-backed account in Electron.
2. Pick a podcast episode without a completed transcript.
3. Trigger transcript generation.
4. Confirm the app downloads audio if missing.
5. Confirm transcription runs from the downloaded local file.
6. Confirm the backend only receives transcript result persistence.
7. Confirm intensive playback uses the same local file and aligned transcript.

**Step 4: Document verification result**

Add a short note to the PR description or implementation notes with:

1. Commands run
2. Manual flow verified
3. Any remaining limitation

**Step 5: Commit final verification-only adjustments if needed**

```bash
git add <only any changed files>
git commit -m "test: verify local-file podcast transcription flow"
```
