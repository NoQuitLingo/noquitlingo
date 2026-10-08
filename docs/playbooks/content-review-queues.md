---
name: Content Review Queues
description: Use when modifying Reading or Podcast review enrollment, queues, sessions, progress, or scheduling.
---

# Content Review Queues

> **When to use**: when adjusting Reading/Podcast review enrollment, queue, session, resume, or scheduling logic.

## Overview

Sentence, Reading and Podcast Clip Review own separate domain data and share the existing FSRS scheduling boundary. Podcast episode Review remains on the older Content Review substrate. Keep these two Podcast paths distinct; local retention and evidence replay must not change either scheduling model or add a mixed cross-mode queue.

- Shared scheduling: `review_schedules`, `review_transitions`, and `app/services/learning/review_scheduling_service.py`
- Reading: `app/models/learning/reading_review_orm.py`, `app/services/learning/reading_review_service.py`, and `/api/reading-review/*`
- Podcast episodes: `content_review_items`, `content_review_signals`, `content_review_sessions`, and `app/services/learning/content_review_service.py`
- Podcast clips: `podcast_review_*` clips/items/sessions/answers and `app/services/learning/podcast_review_service.py`; `/api/podcast-review/*` keeps FSRS rating and due-date ownership on the server.

## Entry Points

- `/review` is the segmented landing page for `Sentence`, `Reading`, and `Podcast`.
- Sentence Review remains the dedicated in-session route at `/review/sentences`.
- Keep the numbered Sentence/Reading/Podcast mode navigator on the Review landing page only. In-session Sentence and Podcast views retain their back controls and session progress, but must not mount a second mode navigator or load cross-mode queues just for that header. Desktop shares the Web views; Mobile sessions follow the same compact boundary.
- The workspace reads each mode's queue independently; it does not own identity, Rating mapping, or scheduling writes.
- ReviewHub Continue selects Reading through the bound normalized Learning `reading.queue` owner and Podcast Clips through the bound local inventory, never through a cached display preview. Without a binding it fetches the real online preview. Fence awaited reads with the captured cache admission/epoch (including A-B-A), cancellation and denial; destination owners still validate material/audio, prepared selection and sessions, and the server retains Rating/due-date authority.

## Sentence Session Presentation

- Ordinary and assisted review share a quiet, titlebar/safe-area-aware session shell: readable Sentence Review heading and position beside Back, source/tools above one growing scroll region, and answer actions anchored outside it. Use semantic canvas/card surfaces and subtle borders; avoid ambient gradients, oversized shadows, nested rating trays, uppercase microcopy, and red/green/yellow rating palettes. Forgot is a learning response, not a destructive action. All three ratings start neutral. Keep labels visible and controls disabled while saving. Easy and Remembered use the shared hook's `handleAnswer`: persist once, then advance automatically on success, with no confirmation/Next step. A failed save stays on the same card for retry. If loading the next batch fails after saving, offer Try again through `handleNext` without resubmitting the answer. Forgot and answer-revealing lookup still persist Forgot and stay on the card for assistance; only that lookup-held state needs a manual Next outside the assistance flow.
- Center short sentence content without fixed sentence minimum heights or overflow measurement loops. Long sentences, surrounding context, and streamed help must remain readable from the scroll origin. Show the current sentence once, with optional previous/next context around it. Reset scrolling on item/context/stage navigation, not on every streamed chunk. Pending counts include the current card and exclude cards already advanced past. Mobile uses theme-aware RN styles and wrapping labels, with the bottom safe area owned by the route.

- NativeWind's current RN interop can drop `Pressable` function-valued `style` props on device even when Jest/RNTL passes. Keep critical review-button geometry, selected fills, and disabled opacity in static themed style arrays; use native ripple feedback rather than putting the whole style behind a pressed-state callback. Verify actual 44dp toolbar targets and full-width rating controls on device, not only flattened Jest styles.

## Sentence Assistance Presentation

- Web/Desktop and Mobile use a neutral four-segment assistance dock, not per-stage accent palettes. Keep the sentence/context and streamed explanation in one flexible scroll region with the assistance actions outside it; long help must not push actions offscreen. The outer assistance layout fills the available session height: source/tools stay at the top, short sentence/help content centers vertically as one compact group, and actions stay anchored at the bottom for every stage, including loading/streaming. Long content must grow from the scroll origin, not clip above it. Distribute spare height around the sentence/help group, never between the sentence and help dock. On Mobile, use a flexing ScrollView with a growing (not fixed-height) content container and a growing, centered sentence/help group. The analysis label is secondary caption text, and the sentence toolbar uses borderless, transparent icon-only buttons with 44px hit targets in both ordinary and assistance modes. Preserve accessible names, context activation feedback, and keyboard focus indicators without adding permanent button outlines. Card position and pending count belong beside Back in the session header, never duplicated in the sentence body.
- Keep `Still Unclear`, `I Understand Now`, and `Skip for now` wired to the shared review hook. Stage 4's unclear action advances rather than becoming a disabled maximum-level button. Showing help must not change Rating or correction semantics.
- Web Review owns `components/review/SentenceReviewAssistance.tsx`; the ordinary Sentence Study `ExplanationCard` is a different surface. Preserve highlighted-only lookup, separate support-language direction, and the Desktop titlebar-safe viewport.

## Reading Enrollment And Queue

- The first qualifying ordinary Reading query atomically creates long-lived Evidence, one Reading Item, and one Schedule. First due is the server event time plus 24 hours.
- Later ordinary queries add or update Evidence but do not move an active due date. Completion, scrolling, or merely opening a Unit never enrolls it.
- Each Reading Item owns its Schedule independently, even when another mode references the same source Unit.
- `GET /api/reading-review/queue` projects active, due, source-eligible Items. Missing sources are filtered without deleting Review state.
- EPUB reparsing migrates the existing `unit_source_id` fail-closed; it must not create a replacement Item or Schedule.
- Mark Known pauses a Schedule only when at least one Evidence row exists and all retained Evidence is mastered. A later effective ordinary query reactivates it at query time plus 24 hours while retaining FSRS history.

## Reading Session Lifecycle

Clients use `/api/reading-review/*` to submit progress and qualifying Session
Signals; they never submit Ratings or due dates. Rating mapping and scheduling
remain owned by `app/services/learning/reading_review_service.py`.

- `POST /api/reading-review/items/{item_id}/sessions` creates or resumes the Item's single unfinished Session.
- Progress and qualifying Session Signals persist immediately. Back, refresh, or app termination leaves the Session resumable and does not change the Schedule.
- Session start returns the unmastered Evidence as `review_targets`. Web and Mobile present these targets as the review agenda and let each row jump to its evidence sentence. Session Signals remain durable Rating evidence but do not become extra agenda rows; a matching target may show the factual `Looked up again` status and the panel may show the total saved lookup count.
- Reading Review lookup is reinforcement-scoped: stored study/review highlights and collocations that survive the current display-level filter are queryable, while ordinary sentence text is not. Targets render independently of collocation detection. Ordinary Reading remains free-query.
- Mobile Article Review may render a sentence with no visible lookup highlight through the inline plain-text path to avoid a word/space/punctuation host tree. A target or filtered collocation hydrates that sentence to the stable per-token renderer; highlighted phrases retain word boundaries and ordinary Reading is unchanged.
- `POST /api/reading-review/sessions/{session_id}/complete` is the only Rating boundary. The server counts distinct persisted Signals and maps `0 -> Good`, `1-2 -> Hard`, and `3+ -> Again` using `reading-rating-v1`.
- Repeating Complete returns the Session's stored response and cannot create a second Transition. Reading has no server-side abandon, clear-signals, or undo command.

## Podcast Episode Review

- Manual enrollment remains `POST /api/content-review/podcast/{episode_id}/enqueue`.
- The generic `POST /api/content-review/items/{item_id}/sessions` path is Podcast-only and resume-first.
- `content_review_sessions.progress_state` and `progress_updated_at` own in-progress Podcast resume state; `result_summary` is final-outcome data only.
- Podcast resume is keyed by `signal_key` and autosaves through `PUT /api/content-review/items/{item_id}/sessions/{session_id}/progress`.
- Podcast completion and abandon remain idempotent under the legacy stage scheduler. Interrupted sessions do not change schedule; explicit abandon resets the legacy stage.

## Podcast Clip Local Review

- `GET /api/podcast-review/local/prepare/{new|due}` freezes a bounded selection and each Clip's content/schedule basis without creating a session. A cached inventory is an as-of projection, not fresh due authority.
- `clip.start` records the exact ordered selection, including an expected existing session when resuming. Retained audio must be verified before local session creation; resuming a server session preserves every pending Clip and its original order.
- `clip.answer` records comprehension and assistance against that selection and start operation. The server rechecks the basis and delegates to the existing answer owner; clients never create Ratings, Transitions or due dates.
- Exact UUID/payload receipts commit with the domain effects and Desktop mutation. Conflicting or restricted sessions retain their evidence and block dependent replay. Late acknowledgments cannot replace newer local answers.
- Restore an active or still-unacknowledged local session before consulting refreshed queue counts. An empty or unavailable preparation window cannot erase that session. Inventory overlays its pending Clips without treating saved counts as fresh scheduling authority.
- Preparation denial withdraws local admission but preserves evidence. An explicit Retry may revalidate that queue; only a successful preparation removes the restriction. Replay conflicts/restrictions remain preserved and must not be silently rebased or unquarantined.
- Local observers re-read committed state after an action settles and after subscribing. Transient inventory/storage reads retain an already admitted session; confirmed session restriction/conflict withdraws its actions. Account changes retire pending reads, answers and media before restoring the new account.
- Completed upload tasks are not a retained playback store. Clip audio has a separate account-scoped owner bound to Asset ID, canonical SHA-256 and retention headers. Missing/corrupt bytes require preparation; an integrity or admission failure must not fall through to a raw media URL. Playback leases follow session/item/asset identity, not freshly allocated projection objects; metadata notifications must not restart playback. Detach the physical player before releasing its lease.
