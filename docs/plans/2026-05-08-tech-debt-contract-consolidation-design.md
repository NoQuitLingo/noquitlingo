# Tech Debt Contract Consolidation Design

**Goal:** Reduce cross-platform maintainability risk found in the large-file audit by consolidating duplicated pure contracts without changing runtime behavior.

**Decision:** Phase 1 targets shared status/parsing helpers and web podcast local-type cleanup. It intentionally avoids state machines, media URL/auth behavior, playback, downloads, reading restore timing, realtime websocket loops, migrations, and large UI extraction.

---

## Audit Summary

Sub-Agent audits covered Web, Backend, Mobile, and cross-repo duplication.

Highest large-file risks:

- Web: `PodcastFeedDetailView.tsx`, `NavDashboard.tsx`, `UnifiedPlayerView.tsx`, `ReadingMode.tsx`, `SentenceStudy.tsx`, `PodcastDownloadsView.tsx`, and `PodcastContext.tsx` remain large orchestration hubs.
- Backend: `sentence_study_service.py`, `epub_provider.py`, `source_subscription_service.py`, `realtime_captions.py`, and `audiobook_provider.py` hold significant mixed concerns.
- Mobile: `reading/[id].tsx`, `player/[sourceType]/[contentId].tsx`, `AudioService.ts`, `PodcastHomeScreen.tsx`, and `stats.tsx` are the highest-maintenance files.

The audit also found lower-risk duplication that is safe to address now:

- Web and mobile duplicate transcript status normalization.
- Web podcast views duplicate error/duration helpers already available in `podcastFeedFormat.ts`.
- Web podcast views still define local context-shape casts even though `PodcastContext.tsx` exports the context types.
- Backend learning pipelines use ad-hoc source-type extraction despite the `source_id` boundary module.

## PM Decision

The PM Sub-Agent approved a bounded Phase 1: consolidate duplicated contracts and pure helpers across representative web, mobile, backend, and shared-package areas. The business value is safer future iteration on podcast/transcription and learning-content features; the engineering value is fewer local definitions in large files and better tests around shared rules.

This is not a line-count reduction exercise. Success is measured by contract consolidation, reduced drift, and behavior preservation.

## Architecture

### Transcript Status Core

Create a shared pure utility in `packages/shared/src/utils/podcastTranscriptStatus.ts` that owns:

- canonical transcript status parsing (`none`, `pending`, `processing`, `completed`, `failed`)
- web visual status derivation (`retranscribing` overlay state)
- active-status predicate

Web and mobile wrapper modules keep their existing import paths so application code does not churn. Web keeps Tailwind/UI metadata local. Mobile keeps a narrow `TranscriptVisualState` type alias to avoid widening existing callers.

### Web Podcast Cleanup

Reuse existing helper exports from `apps/web/src/views/podcast/podcastFeedFormat.ts` instead of duplicating `getErrorMessage` and `formatDuration` inside large podcast views.

Remove unnecessary local `PodcastContextValue` casts in large podcast views. Keep endpoint-specific episode/feed interfaces where they include API-only fields such as `rss_url`, `published_at`, `progress_percent`, `transcript_status`, or `chapters`.

### Backend Source-ID Boundary

Extend `app/services/core/source_id.py` with a tested helper for source-type extraction. Replace only obvious ad-hoc extraction in learning aggregation pipelines. Use `parse_source_id` in source title derivation only where it preserves existing output exactly.

## Deferred Work

These remain explicit follow-ups, not part of Phase 1:

- Shared media/content asset URL policy. It is high impact but touches token fallback, desktop backend overrides, and asset auth semantics.
- `PodcastContext`, `AudioService`, unified-player, download, and session state-machine refactors.
- Mobile reading restore/collocation timing extraction.
- Realtime caption websocket loop extraction.
- `SentenceStudyService` LLM/cache/streaming decomposition.
- Large presentational extractions from `NavDashboard`, `ReadingMode`, or player routes.
- Mobile NativeWind alpha style cleanup, which deserves separate visual validation.

## Validation

- Shared transcript tests verify status parsing, retranscribing overlay behavior, and active-state semantics.
- Backend source-id tests verify empty/malformed/default source-type behavior and existing parse behavior.
- Web/mobile typechecks verify wrappers preserve caller contracts.
- Targeted podcast/transcript and source-id tests verify behavior remains unchanged.
