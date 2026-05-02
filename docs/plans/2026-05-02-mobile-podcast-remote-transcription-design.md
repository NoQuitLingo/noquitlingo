# Mobile Podcast Remote Transcription Design

**Date:** 2026-05-02

## Goal

Align mobile podcast transcription with the web/desktop product flow while supporting the real deployment constraint: production may not have GPU transcription capability, and public transcription providers may only accept a public audio URL.

The product flow should remain:

`Download -> Transcribe -> Processing -> Transcript Ready -> Intensive Listening`

The execution path can differ by platform.

## Problem Summary

Current constraints:

1. Desktop/Electron can transcribe from a downloaded local audio file because it can access the local file path and may have GPU/local ASR.
2. Mobile can download the episode file, but cannot hand a local file path to the production backend or public transcription APIs.
3. Production may run on a simple server without GPU or local ASR dependencies.
4. Some public transcription APIs only accept an audio URL, not a multipart file upload.
5. Podcast source URLs can produce different audio across requests because of dynamic ads, redirects, or regional delivery.

The core issue is not transcription itself. It is audio identity and audio transport:

`How do we transcribe the same audio file the user actually downloaded and played when the compute engine needs a URL?`

## Product Decision

Mobile transcription should use a backend-orchestrated remote transcription job.

The mobile app should not call public transcription providers or GPU workers directly. The production backend remains the authority for user authentication, episode status, transcript persistence, and provider credentials.

Execution has two phases:

1. **V1 remote worker path:** production backend calls a configured GPU worker, which may be the developer machine exposed through a stable tunnel/domain.
2. **V2 mobile upload staging path:** mobile uploads the downloaded audio file to production; production exposes that exact uploaded file as a short-lived URL; the GPU worker or public provider transcribes that staged URL.

V1 solves production-without-GPU quickly. V2 solves dynamic-ad audio identity correctly.

## Architecture

### Production Backend

Responsible for:

1. Authenticating the mobile/web user.
2. Validating episode access.
3. Owning transcript status transitions: `pending -> processing -> completed/failed`.
4. Calling the configured transcription execution backend.
5. Persisting `transcript_text` and `transcript_segments`.
6. Keeping provider API keys and worker keys off clients.

Production does not need local ASR/GPU dependencies.

### GPU Worker

The GPU worker is another LumoraLingo backend instance reachable through a domain or tunnel.

Responsible for:

1. Accepting authenticated `/api/transcribe/jobs` requests from production.
2. Fetching `audio_url` inputs when requested.
3. Running local ASR with GPU/local dependencies.
4. Returning normalized transcription results.

The worker should be configured with `TRANSCRIPTION_SERVICE_API_KEYS` and should not share user auth state.

### Mobile App

Responsible for:

1. Showing the same product states as web.
2. Ensuring a downloaded file exists when exact-audio transcription is required.
3. Uploading that file to production in the V2 path.
4. Polling canonical episode/transcript state from production.
5. Navigating to `/player/podcast/{episodeId}` when transcript is ready.

The mobile app should not store transcription service API keys.

### Temporary Audio Staging Layer

V2 requires a staging layer that turns a mobile-local downloaded file into a temporary URL.

Recommended implementation:

1. Production receives the uploaded audio file.
2. Production stores it in object storage, such as S3, R2, or OSS.
3. Production generates a short-lived signed URL.
4. Production passes that URL to the transcription worker/provider.
5. Object storage lifecycle rules delete staged files automatically.

Fallback implementation:

1. Production stores the file on local disk.
2. Production exposes a token-protected temporary download endpoint.
3. The worker/provider fetches that endpoint.

Object storage is preferred because it avoids long-lived production-server file serving and scales better for large podcast audio.

## Execution Paths

### V1: Production Uses Remote GPU Worker With Original Episode URL

Use this first to prove the deployment model.

Flow:

1. Mobile or web user taps `Transcribe`.
2. Production marks episode `pending`.
3. Production queues a transcription job with `remote_url = https://gpu-worker.example.com/api/transcribe`.
4. Production sends the episode `audio_url` to the worker.
5. Worker fetches the podcast URL and runs ASR.
6. Worker returns normalized transcript result.
7. Production saves transcript and marks episode `completed`.
8. Client enters intensive listening.

Benefits:

1. Minimal new infrastructure.
2. Reuses existing `RemoteTranscriptionEngine` and `/api/transcribe/jobs` contract.
3. Keeps production lightweight.
4. Keeps keys on servers.

Known limitation:

1. Dynamic podcast ads can cause the worker to transcribe audio that differs from the user's downloaded playback file.

Use V1 for quick production enablement, but do not treat it as the final audio-identity solution.

### V2: Mobile Uploads Downloaded Audio, Production Stages URL

Use this to guarantee transcript timing matches mobile playback.

Flow:

1. Mobile user taps `Transcribe`.
2. App checks whether the episode is downloaded.
3. If missing, app downloads the episode first.
4. App uploads the downloaded audio file to production.
5. Production stores the upload as a temporary transcription artifact.
6. Production creates a short-lived signed URL for the artifact.
7. Production queues transcription using that signed URL.
8. GPU worker or URL-only public provider fetches the staged URL.
9. Production saves the returned transcript.
10. Mobile enters unified intensive player.

Benefits:

1. Transcribes the exact file used for mobile playback.
2. Works with URL-only public providers.
3. Works with remote GPU workers.
4. Keeps the product aligned with desktop's local-file-first principle.

## API Design

### V1 Start Endpoint

Add or expose a podcast-specific endpoint owned by production:

`POST /api/podcast/episode/{episode_id}/transcription-job`

Request body:

```json
{
  "force": false
}
```

Backend behavior:

1. Validate current user and episode access.
2. If transcript is already `processing`/`pending`, return current status unless `force=true`.
3. Set `transcript_status = "pending"`.
4. Queue `podcast_transcription_service.queue_episode_transcription(...)` with the configured remote worker URL/provider.
5. Return a stable status payload.

Response:

```json
{
  "status": "pending",
  "message": "Transcription queued."
}
```

### V2 Upload-And-Start Endpoint

Add a mobile-capable endpoint:

`POST /api/podcast/episode/{episode_id}/mobile-transcription-job`

Request:

`multipart/form-data`

Fields:

1. `file`: downloaded podcast audio file.
2. `force`: optional boolean.
3. `source_hash`: optional client-computed hash for deduplication.

Backend behavior:

1. Validate current user and episode access.
2. Validate file size and content type.
3. Store the upload as a temporary transcription artifact.
4. Generate a short-lived signed URL.
5. Queue transcription using the signed URL.
6. Store artifact metadata for cleanup and debugging.
7. Return queued status.

Response:

```json
{
  "status": "pending",
  "message": "Uploaded audio queued for transcription."
}
```

### Status Source

The client should continue reading canonical episode status from existing feed/detail responses:

1. `transcript_status = "pending"`
2. `transcript_status = "processing"`
3. `transcript_status = "completed"`
4. `transcript_status = "failed"`

Avoid introducing a separate user-visible transcription state unless progress reporting requires it later.

## Configuration

Production backend:

```env
TRANSCRIPTION_REMOTE_URL=https://gpu-worker.example.com/api/transcribe
TRANSCRIPTION_REMOTE_API_KEY=production-to-worker-secret
TRANSCRIPTION_STAGING_PUBLIC_BASE_URL=https://app.example.com
TRANSCRIPTION_STAGING_DIR=/var/lib/lumoralingo/transcription_uploads
TRANSCRIPTION_STAGING_TTL_SECONDS=21600
TRANSCRIPTION_MOBILE_UPLOAD_MAX_BYTES=536870912
```

The mobile exact-audio upload path must use an explicitly configured public staging base URL. It should not derive worker-fetchable URLs from request `Host` headers.

GPU worker:

```env
TRANSCRIPTION_SERVICE_API_KEYS=production-to-worker-secret
TRANSCRIPTION_LOCAL_ENGINE=faster_whisper
```

For URL-only public providers:

```env
TRANSCRIPTION_REMOTE_PROVIDER=aliyun_official
TRANSCRIPTION_REMOTE_API_KEY=provider-secret
```

Exact variable names should follow the current settings contract when implemented. The product UI should not expose provider credentials to mobile clients.

## Mobile User Experience

### Episode Detail

Use the same states as web:

1. `No Transcript`: show `Generate Transcript`.
2. `Pending/Processing`: show `Transcribing` and disable duplicate starts.
3. `Completed`: show `Transcript Ready` and enter intensive player on tap.
4. `Failed`: show retry action.

### Normal Podcast Player

Add a small `Transcript / Intensive` entry point that mirrors the episode detail state.

Do not add realtime live captions as the first native mobile solution. The mobile learning path should be transcript-first and unified-player-first.

### Intensive Player

Use `/player/podcast/{episodeId}` as the main native learning route when transcript is ready.

The older `/podcast/intensive` route should not remain a parallel primary path long term.

## Security

1. Mobile clients must not receive worker API keys or public provider API keys.
2. Upload endpoints must require normal user authentication.
3. Transcription artifact URLs must be short-lived.
4. Artifact URLs should be unguessable and scoped to one job.
5. File size limits are required.
6. MIME and extension checks are required, but not sufficient by themselves.
7. Rate limits or quota controls are required before public release.
8. Worker endpoints should only accept requests with configured service keys.

## Cleanup And Retention

Temporary uploaded audio should not become permanent user content.

Recommended policy:

1. Delete staged audio after successful transcription.
2. Delete staged audio after failed transcription unless explicitly retained for debugging.
3. Add object storage lifecycle cleanup as a backstop.
4. Store only minimal metadata: episode id, user id, artifact size, source hash, status, created time, expiry time.

## Implementation Phases

### Phase 1: Remote Worker Production Enablement

1. Add the podcast-specific transcription start endpoint if it is not already exposed.
2. Configure production to call the GPU worker through `RemoteTranscriptionEngine`.
3. Configure the GPU worker service key.
4. Update mobile UI to call the production start endpoint and poll transcript status.
5. Route completed episodes to `/player/podcast/{episodeId}`.

This phase may use the original episode `audio_url` and should be documented as not ad-stable.

### Phase 2: Mobile Exact-Audio Upload

1. Add mobile upload endpoint.
2. Add temporary artifact storage.
3. Generate signed URLs.
4. Queue transcription against the signed URL.
5. Add mobile upload progress and retry UI.
6. Mark transcript source as `mobile_uploaded_audio` for diagnostics.

### Phase 3: Robust Uploads

1. Add chunked or resumable upload.
2. Add file hash deduplication.
3. Add cancellation.
4. Add quota and billing/usage guardrails if needed.

## Open Questions

1. Which object storage provider should be used for production staging: S3, R2, OSS, or another provider?
2. What is the maximum podcast file size allowed for mobile upload?
3. Should V1 be enabled for all podcasts or only as an admin/developer feature until V2 lands?
4. Should transcript source metadata be added to the database now or deferred?
5. How long should staged audio signed URLs remain valid?

## Non-Goals

1. Native mobile realtime live captions.
2. Exposing transcription provider settings in mobile UI.
3. Keeping mobile-uploaded audio as permanent media library content.
4. Replacing desktop local-file transcription.
5. Solving every public provider callback protocol in the first version.

## Recommended Next Step

Implement Phase 1 first to validate production-to-GPU-worker transcription with the existing tunnel/domain.

Then implement Phase 2 before treating mobile transcription as fully timing-safe for podcasts with dynamic ads.
