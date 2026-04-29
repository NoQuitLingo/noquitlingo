# Podcast Audio-Asset Transcript Design

**Date:** 2026-04-29

## Goal

Redesign Podcast intensive-listening transcripts so time-aligned subtitles are derived from a specific audio file, not from a Podcast episode globally.

The key product rule is:

```text
No audio identity, no exact transcript.
No playback with mismatched transcript.
No URL-based Podcast ASR unless playback also uses the exact same cached/downloaded bytes.
```

This design prioritizes avoiding false positives over maximizing transcript reuse:

```text
It is acceptable to block intensive mode or regenerate a transcript when hashes differ.
It is not acceptable to reuse a transcript unless it is known to match the current audio bytes.
```

## Background

Podcast hosts can insert dynamic ads into the same episode URL. Two users, or the same user on two devices, may fetch different MP3 bytes for the same `episode.audio_url`.

The current global episode-level transcript model is unsafe for this:

```text
PodcastEpisode
  transcript_status
  transcript_text
  transcript_segments
```

If user A generates subtitles from audio variant A, user B can later play audio variant B while receiving A's time-aligned transcript. This causes subtitle drift and corrupts intensive listening.

The current Electron desktop flow already moves in the correct direction: it downloads the MP3 locally, transcribes that local file, and prefers the same local file for playback. The missing piece is a durable backend model that binds the transcript to the exact audio hash instead of writing it back to global episode fields.

## MVP Hard Constraints

1. No `audio_sha256`, no Podcast exact-transcript intensive mode.
2. Legacy episode-level transcript fields must not participate in exact transcript lookup.
3. Podcast intensive transcription must not use URL-based ASR.
4. Exact transcript lookup must match both `audio_sha256` and visibility permissions.
5. `audio_sha256` and `byte_size` are required for audio asset registration.
6. `duration_ms` is optional in MVP and can be backfilled later.
7. Client-submitted transcript results default to `account` or `private`; they never automatically become `shared_exact_hash`.
8. Only a trusted worker that receives the actual audio bytes and computes the same hash may create `shared_exact_hash` transcripts.
9. Production Web/Mobile transcription jobs must be persisted in the database.
10. Uploaded Podcast audio bytes are temporary by default and must have a TTL.
11. Job and transcript deduplication scope must match transcript visibility scope.
12. UI must not use `episode.transcript_status === "completed"` as the criterion for entering Podcast intensive mode.

## Non-Goals

1. Do not implement audio-content fingerprinting in MVP.
2. Do not maximize transcript reuse across different episodes in MVP.
3. Do not provide approximate legacy transcript fallback in Podcast intensive mode.
4. Do not store Podcast MP3 bytes long-term by default.
5. Do not implement Web/Mobile upload-to-worker generation in Phase 1.
6. Do not introduce a new account/workspace model if the backend only has `user_id`; use the existing user/account scope available in the project.

## Data Model

### PodcastAudioAsset

New table: `podcast_audio_assets`

```text
id
episode_id
audio_sha256
byte_size
duration_ms nullable
duration_source nullable
mime_type nullable
source_url nullable
resolved_url nullable
etag nullable
acquisition_method
platform
created_by_user_id nullable
verification_status
storage_key nullable
first_seen_at
created_at
updated_at
```

MVP indexes and constraints:

```text
unique(episode_id, audio_sha256)
index(audio_sha256)
index(episode_id, audio_sha256)
```

Field rules:

```text
audio_sha256: required
byte_size: required
duration_ms: nullable
duration_source: nullable
```

`duration_ms` is not part of strong transcript matching. It is useful for UI, diagnostics, and suspicious mismatch detection, but asset registration must not fail only because duration is unavailable.

Possible duration sources:

```text
client_audio_metadata
worker_ffprobe
asr_decoder
audio_element_metadata
mobile_player_metadata
```

### PodcastEpisodeTranscript

New table: `podcast_episode_transcripts`

```text
id
episode_id
audio_asset_id nullable for legacy migration only
audio_sha256 nullable for legacy migration only
user_id nullable
visibility
status
full_text
segments
language nullable
asr_provider nullable
asr_model nullable
generated_by_platform nullable
generated_by_device_id nullable
created_by_user_id nullable
created_at
updated_at
completed_at nullable
```

Recommended visibility values:

```text
private
account
shared_exact_hash
canonical
legacy_unverified
```

MVP visibility rules:

```text
private: visible only to created_by_user_id.
account: visible only within the current account/user scope.
shared_exact_hash: visible to any user who can access the episode and has the exact same audio_sha256.
canonical: reserved for future official or reviewed transcripts.
legacy_unverified: does not participate in exact lookup.
```

If the current backend has no separate `account_id`, treat `account` as the current authenticated user's scope for MVP. Do not invent a new account model only for this feature.

### PodcastTranscriptionJob

New table for production Web/Mobile worker jobs: `podcast_transcription_jobs`

```text
id
episode_id
audio_asset_id
declared_audio_sha256
computed_audio_sha256 nullable
user_id
status
upload_status
worker_status
upload_object_key nullable
language nullable
asr_provider nullable
asr_model nullable
visibility_target
error_code nullable
error_message nullable
attempt_count
created_at
updated_at
completed_at nullable
expires_at nullable
```

Suggested status values:

```text
created
upload_pending
uploaded
verifying_hash
queued
running
completed
failed
expired
cancelled
```

Production worker rule:

```text
Worker must compute computed_audio_sha256 from the uploaded or cached audio bytes.
computed_audio_sha256 must equal declared_audio_sha256.
If the hashes differ, the job fails and no transcript is saved.
```

The existing in-memory `/api/transcribe/jobs` store remains acceptable only for Electron loopback/local-runtime tasks and development use. It must not be used for production Web/Mobile uploads.

## Transcript Visibility And Trust

### Client-Submitted Transcript Results

Desktop local ASR currently generates transcript results on the user's machine and uploads only the transcript payload.

Default visibility:

```text
account
```

Reason:

```text
The same account should be able to reuse the transcript across devices.
The backend cannot prove that the client actually transcribed the declared audio bytes.
Therefore client-submitted transcript results must not become shared_exact_hash automatically.
```

### Trusted Worker Results

Web/Mobile future worker flow uploads audio bytes, not just transcript text.

The trusted worker may create `shared_exact_hash` only if it:

1. Receives the actual audio bytes, or reads the exact backend-cached object the client will play.
2. Computes `computed_audio_sha256` itself.
3. Confirms `computed_audio_sha256 === declared_audio_sha256`.
4. Runs ASR or validates the transcript against those bytes.

Client signatures are not enough to upgrade trust. A signed desktop app does not prove runtime input/output correctness on a user's machine.

## API Design

### Register Audio Asset

```http
POST /api/podcast/episode/{episode_id}/audio-assets
```

Request:

```json
{
  "audio_sha256": "abc...",
  "byte_size": 12345678,
  "duration_ms": null,
  "duration_source": null,
  "mime_type": "audio/mpeg",
  "source_url": "https://...",
  "resolved_url": "https://...",
  "etag": null,
  "platform": "desktop",
  "acquisition_method": "desktop_download"
}
```

Response:

```json
{
  "audio_asset_id": 123,
  "episode_id": 456,
  "audio_sha256": "abc...",
  "matching_transcript": {
    "transcript_id": 789,
    "status": "completed",
    "visibility": "account"
  },
  "can_create_transcription_job": false
}
```

If no transcript exists:

```json
{
  "audio_asset_id": 123,
  "episode_id": 456,
  "audio_sha256": "abc...",
  "matching_transcript": null,
  "can_create_transcription_job": true
}
```

### Query Exact Transcript

```http
GET /api/podcast/episode/{episode_id}/transcripts?audio_sha256=abc...
```

Rules:

```text
Return only transcripts where episode_id matches.
Return only transcripts where audio_sha256 matches exactly.
Return only transcripts where status = completed.
Return only transcripts visible to the current user.
Never return legacy_unverified transcripts from this endpoint.
```

The backend query is conceptually:

```sql
WHERE episode_id = :episode_id
  AND audio_sha256 = :audio_sha256
  AND status = 'completed'
  AND (
    visibility = 'shared_exact_hash'
    OR visibility = 'canonical'
    OR (visibility = 'account' AND account_scope = :current_account_scope)
    OR (visibility = 'private' AND created_by_user_id = :current_user_id)
  )
```

The implementation must also verify that the current user can access the episode.

### Save Desktop Local Transcript Result

```http
POST /api/podcast/episode/{episode_id}/transcription-result
```

Request:

```json
{
  "audio_asset_id": 123,
  "audio_sha256": "abc...",
  "byte_size": 12345678,
  "duration_ms": null,
  "full_text": "...",
  "segments": [],
  "asr_provider": "local-runtime",
  "asr_model": "faster-whisper-large-v3",
  "generated_by_platform": "desktop"
}
```

Rules:

```text
Require audio_asset_id and audio_sha256.
Verify the asset belongs to the same episode.
Verify the asset hash equals request audio_sha256.
Save to podcast_episode_transcripts.
Default visibility to account, or private if product settings require it later.
Do not write PodcastEpisode.transcript_* fields.
```

### Create Production Worker Transcription Job

```http
POST /api/podcast/episode/{episode_id}/transcription-jobs
```

Request:

```json
{
  "audio_asset_id": 123,
  "audio_sha256": "abc...",
  "language": "auto",
  "asr_model": "faster-whisper-large-v3"
}
```

Response:

```json
{
  "job_id": "...",
  "status": "upload_pending",
  "upload_url": "...",
  "upload_headers": {},
  "expires_at": "2026-04-29T12:00:00Z"
}
```

MVP note: Web/Mobile upload generation is Phase 2. The job table and API may be designed now, but Phase 1 does not need to expose upload generation in the UI.

## Deduplication

Deduplication scope must match visibility scope.

Rules:

```text
If a completed transcript already exists in the requested visibility scope, return it.
If a queued or running job already exists in the requested visibility scope, return the existing job.
If the latest job failed, allow retry by creating a new attempt or incrementing attempt_count.
```

Suggested dedupe keys:

```text
shared_exact_hash: episode_id + audio_sha256 + language + asr_model
account: episode_id + audio_sha256 + language + asr_model + account_scope
private: episode_id + audio_sha256 + language + asr_model + user_id
```

For MVP:

```text
Desktop local result: account scope.
Future Web/Mobile trusted worker result: shared_exact_hash scope.
```

## Client Flows

### Electron Desktop Phase 1

Current desktop flow is close to the target behavior. The required change is to compute audio identity and save transcript results to the new transcript table.

Flow:

```text
1. Ensure episode audio is downloaded locally.
2. Resolve the same local_file_path used for playback.
3. Compute audio identity from local_file_path using streaming hash.
4. Register or fetch podcast_audio_asset.
5. Query exact transcript for episode_id + audio_sha256.
6. If transcript exists, enter intensive mode.
7. If transcript is missing, run local ASR against the same local_file_path.
8. Save transcript result with audio_asset_id and audio_sha256.
9. Enter intensive mode using the same local file and exact transcript.
```

Hash computation must not read the entire MP3 into the renderer or transfer it as base64.

Preferred implementation locations:

```text
Electron main process
Electron preload/IPC controlled interface
local loopback backend
local runtime service
```

The hash function should accept `local_file_path` and return:

```json
{
  "audio_sha256": "abc...",
  "byte_size": 12345678,
  "duration_ms": null,
  "duration_source": null
}
```

### Web Phase 1

Web Phase 1 does not generate transcripts. It only performs exact lookup when audio bytes are readable by the browser.

Flow:

```text
1. Resolve current audio source.
2. If the browser can read the audio bytes, compute sha256.
3. Register or fetch podcast_audio_asset.
4. Query exact transcript.
5. If a visible matching transcript exists, enter intensive mode.
6. If no transcript exists, show that this audio version has no transcript yet.
7. If audio bytes are not readable/hashable, block exact intensive mode.
```

Important Web boundary:

```text
An audio element being able to play a remote MP3 does not imply JavaScript can read the bytes.
If CORS or opaque responses prevent byte access, Web cannot compute audio_sha256 and cannot enter exact transcript intensive mode.
```

Web upload-to-worker generation is Phase 2.

### Mobile Phase 1

Mobile Phase 1 requires a local readable file for Podcast intensive mode.

Flow:

```text
1. Ordinary playback can continue using remote URL or local download.
2. Intensive mode requires a prepared local file.
3. Compute sha256 and byte_size from localPath using streaming hash.
4. Register or fetch podcast_audio_asset.
5. Query exact transcript.
6. If a visible matching transcript exists, enter intensive mode.
7. If missing, show that this audio version has no transcript yet.
```

Product copy may call this `Prepare audio for intensive mode` instead of `Download`, but implementation must produce a readable local file.

### Web/Mobile Phase 2 Worker Generation

Future flow:

```text
1. Client prepares readable audio bytes or local file.
2. Client computes audio_sha256 and byte_size.
3. Client registers audio_asset.
4. Client creates transcription job.
5. Client uploads the exact audio bytes.
6. Worker computes computed_audio_sha256.
7. Worker verifies computed_audio_sha256 equals declared_audio_sha256.
8. Worker runs ASR.
9. Backend saves transcript with shared_exact_hash visibility if allowed.
10. Uploaded audio object is deleted after completion or TTL expiry.
```

The worker must not fetch `episode.audio_url` for Podcast intensive transcription unless the client will also play the exact same backend-cached object.

## Server-Side Prepare Mode

Current risky path:

```text
source_subscription_service.prepare_mode_for_item(... PODCAST_INTENSIVE ...)
  -> queue_episode_transcription(...)
  -> download or transcribe episode.audio_url
```

This path must be disabled for Podcast intensive mode.

New rule:

```text
PODCAST_INTENSIVE prepare-mode must not trigger ASR.
It can only tell the client that a local/cache audio asset is required.
```

Suggested response semantics:

```json
{
  "mode": "podcast_intensive",
  "can_enter": false,
  "requires_audio_asset": true,
  "requires_verified_audio_hash": true,
  "transcript_lookup": "requires_audio_sha256",
  "next_action": "client_prepare_audio_asset"
}
```

The server cannot know whether a transcript exists for the current user audio until the client provides `audio_sha256`.

## Player Bundle Contract

Current player content endpoint must evolve from episode-level transcript lookup to audio-hash-specific transcript lookup.

Current unsafe behavior:

```text
GET /api/content/player/podcast/{episode_id}
uses PodcastEpisode.transcript_status and PodcastEpisode.transcript_segments
```

Target behavior:

```text
GET /api/content/player/podcast/{episode_id}?audio_sha256=abc...
```

Rules:

```text
audio_sha256 is required for Podcast exact transcript player content.
Return 400 or a typed not-ready response if missing.
Fetch only visible completed transcript matching episode_id + audio_sha256.
Do not fall back to legacy episode-level transcript fields.
```

The frontend should resolve audio identity before requesting player content.

## Legacy Migration

Existing fields:

```text
PodcastEpisode.transcript_text
PodcastEpisode.transcript_status
PodcastEpisode.transcript_segments
```

Migration approach:

```text
1. Stop writing these fields from new transcription flows.
2. Stop using these fields as intensive-mode readiness signals.
3. Optionally migrate old values into podcast_episode_transcripts.
4. Migrated rows must have audio_sha256 = null and visibility = legacy_unverified.
5. legacy_unverified rows must not be returned by exact transcript lookup.
```

Legacy transcript may later be shown as plain text in a separate feature, but it must not drive synchronized subtitle playback.

## Audio Byte Retention Policy

Default policy:

```text
Do not persist Podcast MP3 bytes long-term.
Uploaded audio objects are temporary worker inputs.
Temporary objects must have TTL.
Worker completion should delete the uploaded object.
Expired or failed jobs should be cleaned by a scheduled task.
```

Suggested settings:

```text
persist_audio_bytes = false
audio_upload_ttl_hours = 24
```

Long-term persisted data:

```text
audio_sha256
byte_size
duration_ms nullable
duration_source nullable
source_url / resolved_url nullable
etag nullable
registered_at
transcript full_text
transcript segments
job metadata
```

Not persisted by default:

```text
MP3 bytes
raw Podcast audio object
```

If future product work enables backend unified cached playback, the same cached object must be used for both playback and transcription. Otherwise caching does not solve dynamic-ad mismatch.

## Phased Implementation Plan

### Phase 1: Stop Unsafe Reuse And Complete Desktop Loop

1. Disable Podcast intensive `prepare-mode` URL-based ASR.
2. Stop using `episode.transcript_status === "completed"` as intensive-mode readiness.
3. Add `podcast_audio_assets` and `podcast_episode_transcripts`.
4. Add audio asset registration and exact transcript lookup APIs.
5. Add desktop streaming hash by `local_file_path`.
6. Update desktop local transcription result save to require `audio_asset_id` and `audio_sha256`.
7. Update Podcast player content to require `audio_sha256` and return only exact visible transcript.
8. Keep existing local loopback `/api/transcribe/jobs` only as a desktop runtime primitive.

### Phase 2: Web And Mobile Exact Lookup

1. Web computes hash only when audio bytes are readable.
2. Mobile computes hash from prepared local file.
3. Both register audio assets and query exact transcripts.
4. Both block Podcast intensive mode if no hash or no visible exact transcript.
5. No Web/Mobile transcript generation in this phase.

### Phase 3: Production Worker Upload Generation

1. Add persisted `podcast_transcription_jobs`.
2. Add upload URL/object storage or equivalent upload endpoint.
3. Add trusted worker hash verification.
4. Add worker-generated `shared_exact_hash` transcripts.
5. Add job dedupe and retry behavior.
6. Add TTL cleanup for uploaded audio objects.

### Phase 4: Legacy Field Deprecation

1. Migrate old episode-level transcript data as `legacy_unverified` if needed.
2. Remove UI dependencies on `PodcastEpisode.transcript_*`.
3. Eventually remove or keep fields only as legacy/debug data.

## Testing Strategy

Backend tests should cover:

1. Audio asset registration requires `audio_sha256` and `byte_size`.
2. `duration_ms` can be null.
3. Duplicate `episode_id + audio_sha256` returns or reuses the same asset.
4. Exact transcript lookup requires hash.
5. Exact transcript lookup filters by status and visibility.
6. Legacy transcripts are not returned by exact lookup.
7. `transcription-result` rejects missing or mismatched `audio_asset_id` / `audio_sha256`.
8. Podcast player content rejects missing `audio_sha256`.
9. Podcast player content does not read `PodcastEpisode.transcript_segments` as fallback.
10. `prepare-mode` no longer calls URL-based transcription for Podcast intensive.

Frontend tests should cover:

1. Desktop transcription flow computes or receives audio identity before saving result.
2. Desktop player requests content with `audio_sha256`.
3. Web blocks exact intensive mode when audio bytes are unreadable/hash unavailable.
4. Mobile blocks intensive mode without prepared local file/hash.
5. UI no longer treats episode-level `completed` as sufficient readiness.

Worker tests in Phase 3 should cover:

1. Worker computes `computed_audio_sha256` from uploaded bytes.
2. Hash mismatch fails the job.
3. Completed worker job saves transcript only after hash verification.
4. Existing running/completed job dedupe works within the right visibility scope.
5. Uploaded objects expire or are deleted after completion/failure.

## Open Implementation Detail

The project currently appears to authenticate users by `user_id` and supports multiple client-side account contexts. If there is no backend `account_id` or workspace model, MVP should treat `account` visibility as the authenticated user's scope. Do not add a broad account/workspace model as part of this transcript safety fix unless the product already has one available.
