# Podcast Local-File Transcription Design

**Date:** 2026-04-14

## Goal

Redesign podcast transcription around one product path for desktop users: transcription must use the same downloaded local audio file used for playback, then sync transcript results back to the current account backend.

## Product Decision

This redesign intentionally drops the current user-facing remote/provider configuration model.

Confirmed decisions:

1. Desktop podcast transcription is local-file-first.
2. When a user requests transcription, the app should ensure the episode MP3 is downloaded locally first.
3. Transcription should run against that local file, not the original podcast URL.
4. The main backend should persist transcript results, but should not be responsible for reading desktop-local podcast audio.
5. `Custom Server`, `Self-hosted Worker`, and current provider selection should not remain part of the user-facing product flow.
6. Historical compatibility is not required for this redesign because the feature has not shipped to real users yet.

## Problem Summary

The current architecture mixes multiple concerns into one product surface:

1. User-visible settings expose `Remote Transcription`, `Provider`, `Custom Server`, `Aliyun Official`, and `Faster Whisper`.
2. Podcast transcription requests are sent to the main backend, which then decides whether to use a local file path, a remote worker, a provider, or the original episode URL.
3. In Electron plus production-backend scenarios, playback can use a desktop-local MP3 while the backend cannot access that file path and silently falls back to URL-based transcription.
4. URL-based transcription can drift from playback timing because podcast source files may differ from locally downloaded audio due to ad insertion or other mutations.

This produces a product that is hard to explain and a runtime path that does not guarantee file consistency.

## Design Principle

Podcast transcription must be defined by audio identity first, not provider choice.

The canonical rule is:

`Transcript generation must use the exact local audio file used for playback.`

Everything else follows from that rule.

## User Experience

### Primary Flow

1. User clicks `Generate Transcript` on a podcast episode.
2. The client checks whether the episode audio is already downloaded locally.
3. If the file is missing, the client downloads it first.
4. The client runs transcription locally against the downloaded file.
5. The client uploads transcript results to the current account backend.
6. The backend saves the transcript and marks the episode as completed.
7. The user enters intensive listening with transcript timing aligned to playback.

### User-Facing States

The product should expose only user-meaningful states:

1. `Downloading audio for transcription...`
2. `Generating transcript from local audio...`
3. `Saving transcript...`
4. `Transcript ready.`
5. `Couldn't download audio for transcription.`
6. `Couldn't generate transcript from local audio.`
7. `Couldn't save transcript to your account.`

### Removed User Concepts

The following should be removed from normal product UI:

1. `Remote Transcription`
2. `Provider`
3. `Custom Server`
4. `Aliyun Official`
5. `Faster Whisper`
6. `Server URL`
7. `API Key`
8. `ASR Model`
9. `Check Connection`

These are implementation details and should not shape the product interaction.

## Architecture

### New Responsibility Split

#### Desktop client / local execution side

Responsible for:

1. Ensuring the episode MP3 exists locally.
2. Resolving the same local file path used by playback.
3. Running transcription against that file.
4. Producing transcript payloads (`full_text`, `segments`).
5. Uploading results to the current account backend.

#### Main backend

Responsible for:

1. Authenticating the current user.
2. Validating the target episode.
3. Persisting transcript status and transcript payloads.
4. Returning canonical episode state to clients.

The backend is not responsible for:

1. Reading desktop-local file paths.
2. Choosing between local file and source URL for desktop podcast transcription.
3. Calling self-hosted transcription workers for the desktop user-facing flow.
4. Exposing provider selection as a product-level concern.

## API Design

### New Podcast Result-Save Endpoint

Add a podcast-specific persistence endpoint:

`POST /api/podcast/episode/{episode_id}/transcription-result`

Request body:

```json
{
  "full_text": "full transcript text",
  "segments": [
    {
      "start": 0.0,
      "end": 1.5,
      "text": "Hello everyone"
    }
  ]
}
```

Response body:

```json
{
  "status": "completed",
  "message": "Transcript saved."
}
```

Backend behavior:

1. Verify episode exists and belongs to an accessible feed/user context.
2. Save `transcript_text` and `transcript_segments`.
3. Set `transcript_status = "completed"`.
4. Return a stable success payload.

### Optional Start/Clear Endpoints

These are optional and not required for the first iteration.

Possible future endpoints:

1. `POST /api/podcast/episode/{episode_id}/transcription-start`
2. `DELETE /api/podcast/episode/{episode_id}/transcription`

The first minimal version should avoid these unless UI state management truly needs them.

## Execution Path

### Recommended First Implementation Path

1. Client ensures local audio exists.
2. Client resolves the desktop playback-aligned local path.
3. Client submits that file to a local transcription runtime.
4. Client waits for the local transcription result.
5. Client sends the final result to `/api/podcast/episode/{id}/transcription-result`.
6. Client refreshes or polls canonical episode status from the main backend.

### Local Transcription Runtime

The current `/api/transcribe/jobs` flow can remain temporarily as a local execution primitive, but it should no longer be treated as a user-facing configurable server protocol.

That means:

1. It may still be used internally by desktop-local execution.
2. It should not remain exposed as `Custom Server` in product settings.
3. The main podcast product flow should no longer send a transcription request to the main backend and ask that backend to choose execution strategy.

## Current Code Implications

### Frontend

The current web and mobile settings stores expose a provider model:

1. `transcriptionRemoteEnabled`
2. `transcriptionRemoteProvider`
3. `transcriptionRemoteUrl`
4. `transcriptionRemoteApiKey`
5. `transcriptionRemoteAliyunApiKey`
6. `transcriptionRemoteModel`

These should be removed rather than migrated.

Relevant current files:

1. `apps/web/src/views/SettingsPage.tsx`
2. `apps/mobile/app/settings.tsx`
3. `packages/store/src/modules/settings/types.ts`
4. `packages/store/src/modules/settings/store.ts`

Podcast pages should stop constructing transcription provider payloads and instead call a shared local-file transcription flow helper.

Relevant current files:

1. `apps/web/src/views/podcast/PodcastFeedDetailView.tsx`
2. `apps/web/src/views/podcast/PodcastDownloadsView.tsx`
3. `apps/web/src/views/podcast/PodcastFavoritesView.tsx`
4. `apps/mobile/app/podcast/[id].tsx`
5. `apps/mobile/app/podcast/intensive.tsx`

### Backend

The current podcast transcription service mixes status management with execution-routing concerns.

Relevant current files:

1. `app/api/routers/content_interfaces/podcast_transcription_routes.py`
2. `app/services/content/podcast_transcription_service.py`
3. `app/models/content/podcast_schemas.py`

The redesign should move the podcast backend contract toward persistence-only responsibilities.

### Existing Useful Piece To Preserve

The desktop playback-aligned file resolution fix should remain part of the new flow:

1. `apps/web/src/views/podcast/resolveTranscriptLocalFilePath.ts`
2. `apps/web/src/views/player/podcastAudioSource.ts`
3. `apps/web/src/utils/desktopAudioLibrary.ts`

This ensures transcription continues to reuse the same path-resolution rules as playback, including directory re-index behavior.

## Failure Model

Desktop podcast transcription should fail only in these stages:

1. Local download failed.
2. Local file path resolution failed.
3. Local transcription failed.
4. Result upload failed.

It should not silently degrade to source-URL transcription in the user-facing flow.

## Why This Is Better

This design improves both product clarity and runtime correctness.

### Product clarity

Users no longer need to understand internal deployment topology.

The product promise becomes simple:

`Generate a transcript from the downloaded audio you are actually playing.`

### Runtime correctness

The same local MP3 drives playback and transcription.

This minimizes transcript timing drift caused by source-file mutations such as ad insertion.

### Cleaner future provider model

If providers are added later, they can be introduced as execution implementations behind the local-file-first workflow rather than as arbitrary URLs or worker contracts exposed to end users.

## Non-Goals For This Iteration

This redesign does not solve long-term provider expansion.

It deliberately avoids:

1. Reintroducing public provider selection in settings.
2. Supporting arbitrary user-specified transcription server URLs.
3. Preserving backward compatibility for unpublished settings or request shapes.
4. Solving remote provider timing offset issues in this iteration.

## Implementation Outline

1. Add a podcast transcript result-save endpoint on the main backend.
2. Introduce a shared client flow that ensures download, runs local transcription, then uploads results.
3. Switch podcast transcript triggers in web and mobile to that flow.
4. Remove transcription provider settings from user-facing UI and store.
5. Shrink podcast backend transcription code to persistence-oriented responsibilities.
6. Leave any local transcription worker/runtime as an internal implementation detail only.

## One-Sentence Contract

Podcast transcription always uses the same downloaded local audio file as playback, while the account backend only persists transcript results.
