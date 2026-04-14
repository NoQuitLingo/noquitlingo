# Podcast Retranscription Interaction Design

**Date:** 2026-04-14

## Goal

Allow users to manually re-trigger podcast AI transcription after a transcript has already completed, without adding extra always-visible action buttons and without diverging interaction patterns between mobile web, desktop web, and Electron.

## Current Context

- Backend already supports re-queueing transcription through `POST /api/podcast/episode/{episode_id}/transcribe` with `force=true`.
- The queueing service resets `transcript_status` to `pending` immediately and then advances to `processing` / `completed` / `failed` in `app/services/content/podcast_transcription_service.py`.
- The podcast player rejects non-completed transcript states in `app/api/routers/content_interfaces/content_player.py`, so once retranscription starts, intensive listening is temporarily unavailable until the new transcript completes.
- Web podcast surfaces currently expose one transcript action per episode in three places:
  - `apps/web/src/views/podcast/PodcastFeedDetailView.tsx`
  - `apps/web/src/views/podcast/PodcastFavoritesView.tsx`
  - `apps/web/src/views/podcast/PodcastDownloadsView.tsx`
- Current action mapping is:
  - `none` / `failed`: click starts transcription
  - `pending` / `processing`: click force-restarts transcription
  - `completed`: click enters intensive listening
- This means the backend capability exists, but there is no explicit user-facing way to re-run a completed transcript without sacrificing the primary click path.

## Constraints

- Do not add a new persistent action button to podcast episode cards.
- Keep mobile web swipe rails at their current action count.
- Keep desktop web and Electron aligned with the same primary interaction model.
- Preserve the fast path for the most common completed-state action: entering intensive listening.

## Design Decision

Adopt a single-button dual-action model:

- Single click / tap keeps the current primary action.
- Long press on the same transcript button opens a confirmation flow for retranscription-related actions.

This applies consistently across mobile web, desktop web, and Electron.

## Interaction Model

### Transcript button semantics by state

- `none`
  - click / tap: start transcription
  - long press: no alternate behavior needed
- `failed`
  - click / tap: retry transcription
  - long press: no alternate behavior needed
- `pending` / `processing`
  - click / tap: show non-destructive status feedback (`Transcription in progress`)
  - long press: open confirmation to force restart the stuck job
- `completed`
  - click / tap: enter intensive listening
  - long press: open confirmation to re-run transcription

### Confirmation flows

#### Completed -> retranscription

- Title: `Regenerate transcript?`
- Message: `This will start AI transcription again. Intensive listening will be unavailable until the new transcript finishes.`
- Confirm CTA: `Retranscribe`
- Severity: normal, not destructive styling

#### Pending/processing -> force restart

- Title: `Restart transcription task?`
- Message: `Use this only if the current transcription appears stuck.`
- Confirm CTA: `Force restart`
- Severity: normal, not destructive styling

## Discoverability

Long-press interaction must not be hidden. The design uses layered discoverability instead of adding buttons.

### Layer 1: completion toast copy

When polling detects transcription completion, update the success message from a generic completion notice to explicit action guidance:

- `Transcript ready. Tap to enter intensive listening, press and hold to retranscribe.`

This is the strongest contextual teaching moment because the user has just reached the state where retranscription matters.

### Layer 2: one-time inline hint / coachmark

When a user first encounters a completed transcript action button on web, show a one-time lightweight hint near that button:

- `Tap to open`
- `Press and hold to retranscribe`

Requirements:

- show only for `completed` state
- dismiss after first interaction or explicit close
- persist dismissal in `localStorage`
- work on both narrow and wide layouts

### Layer 3: desktop hover title

On desktop web and Electron, the button `title` should explicitly teach both actions:

- `Click to enter intensive listening. Press and hold to retranscribe.`

This preserves parity while giving pointer users an extra discovery channel.

## Platform Behavior

### Mobile web

- Keep the existing swipe action rail unchanged.
- Reuse the existing transcript/book action slot.
- Long press should work for both direct card button taps and swipe-rail action taps.
- Confirmation should use the existing podcast confirmation dialog pattern already present in `PodcastFeedDetailView.tsx`.

### Desktop web

- Keep the current single transcript button per episode.
- Single click still prioritizes immediate navigation to intensive listening for completed transcripts.
- Press-and-hold triggers the same confirmation flow as mobile web.

### Electron

- Match desktop web interaction exactly.
- Continue passing desktop `local_file_path` when triggering transcription so the existing local-audio optimization remains intact.
- Do not introduce Electron-only chrome, tray actions, or extra buttons for this feature.

## Shared Logic Guidance

- The three web podcast views should not keep drifting with copy-pasted transcript action state machines.
- Introduce one shared helper for transcript press semantics and one shared helper for discoverability copy / titles.
- Reuse existing `resolveTranscriptStatus` and transcript metadata helpers instead of inventing a new status enum.

## Data Flow

### Completed transcript retranscription

1. User long-presses the existing transcript button.
2. UI opens a confirmation dialog.
3. Confirm action calls existing `podcastApi.transcribeEpisode(..., force=true, ...)`.
4. Backend resets the episode to `pending` and schedules the background job.
5. Existing polling updates local episode state to `pending` / `processing` / `completed` / `failed`.
6. Once status returns to `completed`, the existing single-click path works again.

### Pending/processing force restart

1. User long-presses the existing transcript button while the job is running.
2. UI opens a force-restart confirmation.
3. Confirm action calls existing `podcastApi.transcribeEpisode(..., force=true, ...)`.
4. Existing polling and task indicators continue handling progress.

## Error Handling And UX Rules

- Clicking a `pending` / `processing` transcript button must no longer silently force-restart the job.
- Retranscription must always be confirmation-gated.
- If retranscription start fails, restore local transcript status to `failed` only when the trigger itself failed; otherwise rely on polling.
- Confirmation copy must state that intensive listening becomes temporarily unavailable during retranscription.
- Discoverability hint must not block list scrolling or consume permanent layout space.

## Affected Areas

### Web podcast views

- `apps/web/src/views/podcast/PodcastFeedDetailView.tsx`
- `apps/web/src/views/podcast/PodcastFavoritesView.tsx`
- `apps/web/src/views/podcast/PodcastDownloadsView.tsx`

### Shared podcast UI helpers

- `apps/web/src/components/podcast/transcriptStatus.ts`
- one new shared long-press / hint helper under `apps/web/src/components/podcast/`

### Existing confirmation UI

- reuse current dialog patterns already used by podcast views instead of introducing a new modal system

### Backend

- No backend API shape changes are required.
- Existing queueing behavior remains the source of truth.

## Testing Strategy

### Required behavior checks

- completed transcript button single click still enters intensive listening
- completed transcript button long press opens retranscription confirmation instead of navigating immediately
- pending / processing click shows status feedback and does not force restart
- pending / processing long press opens force-restart confirmation
- one-time hint appears for completed state and can be dismissed / persisted
- desktop tooltip text reflects click + press-and-hold semantics

### Suggested verification scope

- focused web component tests for the shared press-and-hold helper and discoverability state
- targeted tests for transcript action metadata text
- manual verification in:
  - narrow mobile web layout
  - desktop browser layout
  - Electron runtime with desktop local-audio path available

## Out Of Scope

- Changing backend transcript state semantics to keep old subtitles usable during retranscription
- Adding a transcript history/version model
- Adding native mobile app retranscription UX in Expo routes
- Reworking podcast task-center architecture beyond what already exists in downloads view

## Success Criteria

- Users can re-trigger transcription for completed podcast episodes without any new permanent action buttons.
- Mobile web, desktop web, and Electron use the same click vs long-press mental model.
- Discoverability is explicit enough that long press is learnable without documentation.
- The primary completed-state path remains one click into intensive listening.
