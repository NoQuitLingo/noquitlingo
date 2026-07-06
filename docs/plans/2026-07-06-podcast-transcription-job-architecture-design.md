# Podcast Transcription Job Architecture Design

**Date:** 2026-07-06

## Goal

Fix Podcast transcription state so Web, Mobile, and Desktop show the same durable progress after navigation, refresh, or route changes.

This design intentionally separates two problems:

```text
Phase 1: Durable observable job state.
Future: Production-owned canonical audio and transcript matching.
```

Phase 1 does not try to solve every audio correctness problem. It solves the current user-visible failure: transcription can be running, but the UI forgets it because state lives inside one page or hook.

## First Principles

A Podcast transcript generation request is not a button state. It is a long-running operation with these properties:

1. It can outlive the screen that started it.
2. It may run on the backend, a remote worker, a mobile upload path, or desktop local runtime.
3. The user expects one episode to have one visible transcription state across Favorites, Downloads, Feed Detail, normal player, and Intensive Listening entry points.
4. A process restart should not leave the UI spinning forever.
5. The product can show useful progress without proving exact audio/transcript identity yet.

Therefore Phase 1 needs a persisted job record and shared client hydration. It does not need a full transcript storage redesign.

## Current State

Current backend transcript summary fields live on `PodcastEpisode`:

```text
transcript_status
transcript_text
transcript_segments
```

Current endpoints include:

```text
POST /api/podcast/episode/{episode_id}/transcription-job
POST /api/podcast/episode/{episode_id}/mobile-transcription-job
POST /api/podcast/episode/{episode_id}/transcription-result
GET  /api/podcast/transcription-artifacts/{token}
GET  /api/podcast/episode/{episode_id}/download
GET  /api/podcast/episode/{episode_id}/playback-token
POST /api/transcribe/jobs
GET  /api/transcribe/jobs/{job_id}
```

Current orchestration in `podcast_transcription_service.queue_episode_transcription`:

1. Locks the episode.
2. Rejects duplicate active work based on `PodcastEpisode.transcript_status`.
3. Sets `transcript_status = pending`.
4. Starts an in-process `asyncio.create_task`.
5. Later updates the episode to `processing`, `completed`, or `failed`.

This works only as coarse episode state. It does not provide a durable job identity, cross-page progress hydration, stale-job recovery, or stage/error detail.

## Non-Goals For Phase 1

Phase 1 must stay narrow.

Do not implement these in the first lost-progress fix:

1. `podcast_audio_assets`.
2. `podcast_episode_transcripts`.
3. Production canonical audio storage/playback.
4. WebSocket/SSE job updates.
5. True task cancellation.
6. Durable ASR-result staging for `retry-save`.
7. User-facing provider selection.
8. Long-term Podcast audio byte storage.

These remain important, but they belong to later phases after the durable job state exists.

## Product Contract

### User Journey

The intended user journey is:

```text
User taps Generate Transcript or Intensive Listening
-> app starts or reuses a transcription job
-> current screen shows progress
-> user may navigate away
-> any Podcast surface can rehydrate the same job state
-> completed job opens Intensive Listening
-> failed or interrupted job shows retry
```

The user should not need to understand whether transcription runs on local desktop, production backend, a remote GPU worker, or a provider.

### User-Facing States

Map backend job state to a small UI vocabulary:

| Backend status/stage | User label | Primary action | Notes |
| --- | --- | --- | --- |
| no job + no transcript | No transcript | Generate transcript | Existing entry behavior. |
| `queued` | Queued | Disabled/wait | Avoid duplicate starts. |
| `running/preparing_audio` | Preparing audio | Disabled/wait | Covers download/upload/staging setup. |
| `running/transcribing` | Transcribing | Disabled/wait | Main long-running state. |
| `running/saving_transcript` | Saving transcript | Disabled/wait | Usually brief. |
| `completed` or episode summary completed | Transcript ready | Open Intensive Listening | Phase 1 uses legacy/global readiness. |
| `failed` | Could not transcribe | Retry | Show stable error when available. |
| `interrupted` | Transcription interrupted | Retry | Used after process restart/stale detection. |

The same state mapping should be used by Favorites, Downloads, Feed Detail, normal player transcript entry, and mobile podcast list/detail surfaces.

`Transcript ready` in Phase 1 preserves today's legacy episode-level Intensive Listening behavior. It means a transcript exists for the episode summary; it does not yet guarantee exact subtitle/audio-byte matching.

Retry should use product language such as `Generate transcript` or `Retry transcription`. Do not expose job-system terms to users.

If a newer successful transcript exists, old failed or interrupted job history should not make the primary episode action look failed.

### Auto-Open Rule

Auto-open is local to the interaction that started the job. If the user stays in the flow and polling sees completion, the app may open Intensive Listening.

If the user navigates elsewhere, surfaces should show `Transcript ready` rather than surprising the user with route changes from the background.

## Phase 1 Data Model

Add `podcast_transcription_jobs`.

Minimal columns:

```text
id
episode_id
user_id nullable
status
stage
source
error_code nullable
error_message nullable
metadata JSON nullable
created_at
started_at nullable
updated_at
completed_at nullable
```

Recommended `status` values:

```text
queued
running
completed
failed
cancelled
interrupted
```

Recommended `stage` values:

```text
preparing_audio
uploading_audio
downloading_audio
transcribing
saving_transcript
done
```

Recommended `source` values:

```text
backend_episode_url
mobile_upload
desktop_local
remote_worker
official_provider
```

Indexes and constraints:

```text
index(episode_id, updated_at)
index(user_id, updated_at)
index(status, updated_at)
Phase 1 partial unique active job per episode where status in queued/running
```

The Phase 1 unique active job is intentionally episode-level because current transcripts are episode-level. Future exact-audio transcription must change dedupe to include audio identity and visibility scope.

### Fields Deliberately Not In Phase 1 Columns

Do not add these as first-class columns until a real implementation needs them:

```text
local_file_path
provider_job_id
remote_url
progress_percent
audio_asset_id
audio_sha256
visibility_target
```

Use `metadata` for diagnostic details that are useful but not query-critical.

`local_file_path` should not be stored in production job rows. It is machine-local, sensitive, and useless to other clients. Desktop may report `source = desktop_local` and stage updates without uploading the actual path.

## Backend Behavior

### Creating Or Reusing Jobs

When a transcription request starts:

1. Validate user access.
2. Check for an active job before doing expensive work.
3. If an active job exists and `force=false`, return that job.
4. If `force=true`, mark the old active job as `cancelled` or `interrupted` only if the executor path can actually stop or supersede it safely; otherwise return a conflict.
5. Create a new job with `queued/preparing_audio`.
6. Update `PodcastEpisode.transcript_status = pending` as compatibility summary.
7. Start existing execution path.

Mobile upload path must check for an active job before accepting and staging a large upload whenever possible.

The create/reuse operation must be transactional. The partial unique active-job constraint is the authority under concurrent taps or multiple clients. If insert hits a unique-constraint collision, re-select and return the active job instead of failing with a raw database error.

### Running Jobs

The existing `asyncio.create_task` runner can remain in Phase 1. It should update the job row at the same points where it currently updates episode state:

```text
queued/preparing_audio
running/downloading_audio or running/uploading_audio
running/transcribing
running/saving_transcript
completed/done
failed/<last_stage>
```

Persisting a job row makes progress observable. It does not make the ASR process itself durable.

Long transcription work must periodically refresh the job's `updated_at`, even if the stage does not change. The existing heartbeat-loop pattern can update the job row during `transcribing` so stale-job recovery does not interrupt a valid long ASR run.

### Stale Job Recovery

Because Phase 1 still uses in-process tasks, startup and job-query paths must guard against stuck jobs.

Rule:

```text
queued/running jobs older than a configured threshold without fresh update become interrupted.
```

Recommended threshold:

```text
TRANSCRIPTION_JOB_STALE_AFTER_SECONDS = 21600  # 6 hours
```

Clients show interrupted jobs as retryable. This is better than a permanent spinner after backend restart.

Stale recovery must use the heartbeat timestamp, not only stage transitions.

### Episode Summary Fields

`PodcastEpisode.transcript_status`, `transcript_text`, and `transcript_segments` remain compatibility fields in Phase 1.

Rules:

1. Job state is source of truth for active work.
2. Episode status is a list/player summary.
3. Job completion updates episode summary to `completed`.
4. Job failure updates episode summary to `failed` only when no newer active job exists.
5. Future exact-audio mode must stop using episode summary as readiness.

### Result Completion

Result saving should be tied to the job that produced the result.

Phase 1 may keep the existing episode-level result route as a compatibility wrapper, but the durable path should include `job_id` or equivalent job token:

```text
POST /api/podcast/transcription-jobs/{job_id}/result
```

Rules:

1. Validate the job belongs to the episode and current user/access scope.
2. Complete only that job.
3. Do not let an old desktop/mobile result complete or fail a newer active job.
4. Update `PodcastEpisode.transcript_*` summary only after the matching job completes successfully.

## API Design

Phase 1 should add only the API surface needed for durable progress.

### Create Or Reuse Job

Preferred new route:

```text
POST /api/podcast/episodes/{episode_id}/transcription-jobs
```

Request:

```json
{
  "force": false
}
```

Response:

```json
{
  "job_id": 123,
  "episode_id": 456,
  "status": "queued",
  "stage": "preparing_audio",
  "source": "backend_episode_url",
  "transcript_status": "pending",
  "message": "Transcription queued."
}
```

Existing routes can wrap this service behavior:

```text
POST /api/podcast/episode/{episode_id}/transcription-job
POST /api/podcast/episode/{episode_id}/mobile-transcription-job
POST /api/podcast/episode/{episode_id}/transcription-result
```

Do not expose `input_preference`, `execution_preference`, provider choice, cancel, or retry-save in Phase 1.

### Current Job For Episode

```text
GET /api/podcast/episodes/{episode_id}/transcription-jobs/current
```

Returns:

1. Active job if one exists.
2. Otherwise the most recent job.
3. Episode transcript summary.

### Batch Job Status

```text
GET /api/podcast/transcription-jobs?episode_ids=1,2,3
```

This endpoint is a core UX requirement. It lets list surfaces hydrate active status without keeping independent page-local polling state.

### Job Detail

```text
GET /api/podcast/transcription-jobs/{job_id}
```

Returns status, stage, source, timestamps, and error detail.

### Access Control

All job read and write endpoints must validate episode access. This includes current, batch, and detail reads.

Rules:

1. Do not leak unauthorized episode or job existence through status, timestamps, or errors.
2. Batch responses should omit unauthorized IDs or return a typed per-episode not-authorized result according to the existing API style.
3. Job detail must verify access through the linked episode, not only by job id.
4. Error messages returned to clients should be stable and non-sensitive; detailed provider diagnostics belong in server logs or admin diagnostics.

## Client Architecture

### Shared Status Rule

All clients should compute visual status from job plus episode summary:

```text
active job wins over episode transcript_status
completed episode summary wins only when no active job exists
failed/interrupted active job shows retry
```

### Web And Desktop

Current desktop flow:

```text
download local audio
-> submit local_file_path to loopback /api/transcribe/jobs
-> save result to active backend
```

Phase 1 target when connected to a remote backend:

```text
create/reuse production-visible job
-> report desktop_local stage updates
-> run local ASR through loopback runtime
-> save transcript result to active backend
-> mark job completed or failed
```

Important boundary:

```text
local_file_path is sent only to the local loopback runtime, not persisted in production.
```

Navigation away from the starting page should not lose visible progress. Closing the desktop app may interrupt local ASR unless a later durable local executor is built; the production job should then become retryable through stale-job recovery or explicit failure.

### Mobile

Current mobile flow is close to backend-owned orchestration:

```text
ensure downloaded audio
-> upload local file to /mobile-transcription-job
-> backend stages artifact
-> backend queues transcription
-> mobile polls episode transcript_status
```

Phase 1 target:

```text
check current job before upload
-> if active, reuse job and poll it
-> if missing, upload and create job
-> poll job status through shared action path
-> open Intensive Listening only from the initiating flow on completion
```

Mobile should no longer rely only on hook-local timers for long-running state.

## Future: Exact Audio And Transcript Matching

The original audio-identity problem remains real:

```text
No audio identity, no exact transcript.
No playback with mismatched transcript.
No URL-based Podcast ASR unless playback also uses the exact same cached/downloaded bytes.
```

However, the product decision is to avoid the full multi-client local-audio matching problem. LumoraLingo is not yet a public-facing product, and existing local desktop/mobile Podcast downloads do not need long-term compatibility.

Future Intensive Listening should use one production-owned canonical audio asset per episode attempt, not arbitrary client-local RSS downloads.

Target rule:

```text
Production backend owns the audio used for Podcast Intensive Listening.
Transcription is generated from that production audio.
Online playback uses that production audio.
Offline playback downloads that production audio plus its transcript.
```

This changes the future problem from:

```text
Match many client-local audio variants to many possible transcripts.
```

to:

```text
Create one canonical server audio asset and bind the transcript to it.
```

The stricter multi-client exact matching design remains useful background in `docs/plans/2026-04-29-podcast-audio-asset-transcripts-design.md`, but it is no longer the preferred product path unless local RSS downloads must become first-class Intensive Listening inputs again.

Future data model additions:

```text
podcast_episode_audio_assets
podcast_episode_transcripts
```

Recommended canonical audio asset fields:

```text
id
episode_id
status
storage_provider
storage_key
audio_sha256
byte_size
duration_seconds nullable
source_url
created_at
updated_at
```

Recommended transcript binding:

```text
episode_id + canonical_audio_asset_id + transcript segments
```

In this model, `audio_sha256` is still useful, but mostly as a server-side integrity and debugging field. Clients do not need to compute hashes for normal Intensive Listening.

Future flow:

```text
User requests download, transcription, or Intensive Listening
-> production backend ensures a canonical audio asset exists
-> production backend downloads the RSS audio once when needed
-> backend or remote worker transcribes the canonical audio asset
-> all clients stream that same production audio for online learning
-> offline clients download the production audio and matching transcript
```

Until this future phase ships, Phase 1 completed transcript readiness is legacy/global episode readiness. It improves UX consistency, but it does not guarantee timing correctness for podcasts whose URL can return different bytes due to dynamic ads or regional delivery.

## Migration Plan

### Step 1: Backend Durable Job Rows

1. Add `podcast_transcription_jobs` model and Alembic migration.
2. Add service helpers to create/reuse active jobs and update job state.
3. Wrap existing `queue_episode_transcription` so it creates and updates job rows.
4. Keep updating `PodcastEpisode.transcript_status` as compatibility summary.
5. Add stale-job recovery on startup or job query.
6. Add current, batch, and detail job endpoints.

### Step 2: Client Shared Job Store

1. Add shared web/mobile API client calls for job status.
2. Favorites, Downloads, Feed Detail, normal player entry, and mobile podcast surfaces read the same job state.
3. Replace page-local transcription status as the primary source for active work.
4. Keep existing UI labels but drive them from the shared state mapping.

### Step 3: Desktop Production Registration

1. When Desktop is connected to a remote backend, create/reuse a production-visible job before local ASR starts.
2. Report `desktop_local` stages without persisting local paths.
3. Save local ASR results through the job completion path.
4. Mark failed saves as job failures unless durable result staging is explicitly implemented later.

### Step 4: Future Canonical Server Audio

1. Add `podcast_episode_audio_assets` for production-owned canonical Podcast audio.
2. Make production download and store the canonical audio when transcription, online Intensive Listening, or offline sync needs it.
3. Make transcription jobs use the canonical audio asset, including when production delegates ASR to a local GPU worker through a tunnel.
4. Make Web, Mobile, and Desktop online playback prefer the canonical production audio for Intensive Listening.
5. Make offline sync download the canonical production audio and its transcript, instead of treating old client-local RSS downloads as canonical.
6. Bind transcripts to `canonical_audio_asset_id` and stop using episode summary alone as long-term Intensive readiness.

## Acceptance Criteria

Phase 1 is complete when:

1. Start transcription from Feed Detail, navigate to Favorites or Downloads, and the same episode shows the same active state.
2. Refresh the web app while a job is active, and status rehydrates from the backend.
3. Mobile can leave and return to a podcast screen without losing active transcription status.
4. Duplicate taps reuse an active job instead of starting duplicate work.
5. Mobile does not upload a large audio file when an active job already exists and `force=false`.
6. Completed jobs show `Transcript ready` and can open Intensive Listening.
7. Failed jobs show retry with a stable error message when available.
8. Stale jobs become `interrupted` instead of spinning forever.
9. Desktop connected to a remote backend can show local transcription progress on any Podcast surface.
10. Production job rows do not store desktop local file paths.
11. A job completed while the user is on another surface does not force background navigation.

## Testing Strategy

Backend tests:

1. Job creation validates episode access.
2. Active job reuse works when `force=false`.
3. Duplicate active jobs are prevented by constraint/service logic.
4. Status transitions persist through `queued -> running -> completed`.
5. Failure stores stable error code/message.
6. Stale `queued/running` jobs become `interrupted`.
7. Episode summary status follows job state without overwriting newer active jobs.
8. Mobile upload path checks active job before staging upload.
9. Desktop result save can complete a registered job.

Frontend/mobile tests:

1. Favorites and Downloads show the same active job spinner after navigation.
2. Active job status wins over stale episode transcript status.
3. Completed job opens Intensive Listening only from the initiating flow.
4. Failed/interrupted job shows retry.
5. Refresh/reload rehydrates active jobs from backend.

## Recommendation

Ship Phase 1 and Step 2 before building audio asset or transcript identity tables.

Reason:

```text
The immediate product defect is lost observable job state.
The minimal durable job table fixes that defect and creates the right foundation.
Exact audio/transcript correctness is important, but it is a separate product boundary.
```

This keeps the first implementation small enough to maintain while avoiding a dead-end architecture.
