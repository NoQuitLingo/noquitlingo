---
name: Content Review Queues
description: Use when modifying Reading or Podcast review enrollment, queues, sessions, progress, or scheduling.
---

# Content Review Queues

> **When to use**: when adjusting Reading/Podcast review enrollment, queue, session, resume, or scheduling logic.

## Overview

Reading Review has one contextual target owner for words, phrases and whole sentences. Each target owns its own Schedule; original Sentence and aggregate Reading rows remain historical, not parallel active grading owners. Reading targets and Podcast Clip Review share the existing FSRS scheduling boundary. Podcast episode Review remains on the older Content Review substrate. Keep these two Podcast paths distinct; local retention and evidence replay must not change either scheduling model or add a mixed cross-mode queue.

- Shared scheduling: `review_schedules`, `review_transitions`, and `app/services/learning/review_scheduling_service.py`
- Reading targets: `app/models/learning/reading_target_review_orm.py`, `app/services/learning/reading_target_review_service.py`, and `packages/shared/src/hooks/useReadingTargetReview.ts`; preparation/evidence uses the existing `/api/learning/local/*` boundary.
- Podcast episodes: `content_review_items`, `content_review_signals`, `content_review_sessions`, and `app/services/learning/content_review_service.py`
- Podcast clips: `podcast_review_*` clips/items/sessions/answers and `app/services/learning/podcast_review_service.py`; `/api/podcast-review/*` keeps FSRS rating and due-date ownership on the server.

## Entry Points

- `/review` presents **Reading** and **Podcasts**. Reading groups contextual word, phrase and sentence targets by their real book and canonical Unit. Desktop inherits Web. Mobile's `/review` route forwards to the native Review tab.
- Legacy tab values resolve to these categories, not separate grading flows. `/review/sentences` and `/review-queue` are removed, not compatibility routes. Reading target review opens the canonical reader; ordinary Reading and whole-episode Podcast entry points keep their own purposes.
- Reading tasks use kind `reading_target`, UUID `item_id`, and key `reading_target:<UUID>`. Podcast Clip task IDs remain positive integers (`podcast_clip:<id>`); never coerce a Reading UUID or reinterpret an old numeric Sentence/Reading task as a target.
- Full browsing uses `/api/review-workspace/{sources,units,entries,tasks}` and the shared `reviewWorkspace` local resource. Lightweight preview queues are not a complete directory or task authorization. Sources come from actual SourceItem/feed IDs, not display names. The source directory and A–Z/# buckets ignore the content query; `source_query` searches the directory independently.
- Entry counts describe visible content; eligible task counts deduplicate domain task IDs and exclude not-yet-due tasks. Cursor versions bind to the complete scope and eligible owners' transition watermarks. Changed membership restarts pagination; no-store pages remain in memory only.
- Count reconciliation probes only locally prepared/answered task keys, in batches of at most 100. Each `contributions` result confirms whether that owner participates in the response's full filtered count, including owners outside the loaded page. Merge proofs only within one version; subtract each locally blocked owner once. Unknown proof coverage keeps the Review action unavailable until reconciliation, without claiming that the scope is complete.
- Accepted domain receipts preserve a separate transition watermark. An older browse cycle stays suppressed after acknowledgement or a new preparation; a later due cycle can become eligible again. Fresh server counts that already exclude an answer are not decremented again. These records interpret browse projections only and never authorize answers or replace the original operation chain.
- Chapter entry freezes a Unit and query; the toolbar Review entry freezes the broader category/source/query scope. `reviewWorkspaceNavigation` serializes these scopes. Selection/checkpoint state contains navigation only; the domain owner validates material, basis, membership, revision, and every write. Fence asynchronous work with account/admission and task/selection generations.

## Chapter Workspace

- `useReviewChapterSession` owns agenda/selection and advancement; `useReadingTargetReview` owns the admitted target attempt. Same-chapter target changes retain one full canonical reader, its surrounding text and scroll continuity. Preparation may block the next target's actions, not replace the reader with a loading screen.
- **Continue** durably completes only the current target, then advances to the next eligible target. It is not a self-rating. There are no flashcards, fixed-size review rounds, manual rating buttons, lookup-count quotas or bulk grades for skipped/unseen targets.
- Arrow navigation, drawer selection, scrolling and Back never grade. Skipped targets remain pending; leaving preserves accepted completions and unfinished evidence. Not-due targets stay readable without completion controls and are not presented as a finished review.
- Advancement uses already loaded same-chapter entries before remote task pagination. A cached entry is navigation, not write authority: the next target still requires preparation and exact material validation. An incomplete cached page cannot prove the selected scope is finished.
- Chapter entry stays in its frozen Unit/query; toolbar Review retains the broader source/query scope. Search narrows the agenda, not the canonical text. At the end of that scope the content remains readable with a Return action.
- A successful completion followed by a failed next-target read keeps the accepted result. Retry advances without submitting that completion again.
- Before completion or target-specific help, prove source, revision, sentence index and exact sentence text against the loaded canonical content and prepared target. Use an explicit validated index or a unique exact match, never the first matching duplicate or a default index of zero. Unresolved locations remain recoverable and pending.
- Explicit entry selection overrides restoration for that visit. Ordinary Reading retains its own progress restoration; selecting a word/history entry clears explicit whole-sentence help selection. Help selection remains distinct from target selection.

## Target Review Presentation

- Keep the existing titlebar/safe-area-aware reader, source tools, chapter drawer and a stable Continue action outside the growing scroll region. Mobile ordinary Reading and chapter Review share `ReadingSideEntry` and `ReadingDrawer`. Keep Back in the header and navigation visibly distinct from completion.
- Use semantic surfaces and neutral assistance controls. Long text and streamed help remain readable from the scroll origin; streaming must not reset scroll position or push actions offscreen. Do not add persistent captions that repeat readiness/completion already conveyed by the controls. Real save/advance failures retain an actionable error.
- The route owns the bottom safe area. Keep navigation availability distinct from temporary busy state and keep the dock geometry stable while saving. NativeWind's current RN interop can drop function-valued `Pressable` styles on device; use static themed style arrays for critical geometry and disabled opacity, and verify actual 44dp toolbar targets on device.

## Target Assistance

- Dictionary meaning, cached explanations, streamed sentence help and follow-ups all use the same target disclosure boundary. Persist `target.help` durably **before the first non-whitespace assistance content becomes visible**, once per logical response rather than once per chunk. Native-hosted dictionary content loads hidden and remains non-interactive/inaccessible until admission succeeds.
- A request, empty panel or failure before content is available is not a reveal. Failed evidence admission exposes no content and blocks completion until resolved. Cancellation after admission does not erase assistance. Retry preserves the event identity; a distinct response has distinct evidence.
- Help attribution binds account/admission, target, cycle, attempt, source, revision and current reader selection. Related-term lookup uses its frozen contextual sentence index, not a mutable viewport index. Unrelated help is scheduling-neutral only after validating that it belongs to the current reader selection; stale, missing or cross-source context is not a neutral admission shortcut.
- Severity is relative to the active target: a vocabulary hint for a sentence is not the same as revealing the tested word's definition. Whole-sentence assistance in the active lexical target's exact context is not neutral: vocabulary explanations are answer-bearing for that word/phrase, structure remains a limited hint, and paraphrase/meaning is full-answer help. Other canonical contexts remain neutral. Only the actual admitted target receives evidence; overlapping targets do not automatically share a result.
- The active target's help panel offers an explicit Still unclear action. Admit that bounded fact before showing it as selected; it neither completes the target nor starts an automatic provider request. Unlike an empty generation request, the explicit learner statement is itself evidence. Continue remains the only completion action.
- `useReviewSentenceHelp` supplies the existing staged explanations and ephemeral follow-up conversation; its stages are assistance, not separate answers or a Forgot/correction workflow. See [Contextual Lookup](contextual-lookup.md#review-whole-sentence-help). Ordinary Reading remains free-query, and ordinary Sentence Study keeps its own observation and explanation semantics.

## Reading Enrollment And Queue

- A target has a stable UUID and identity `(account, canonical Unit, sentence index, kind, lexical key)`. Kinds are `word`, `phrase`, and `sentence`; words/phrases use existing lexical normalization, while a whole sentence has an empty lexical key. Equal lexical occurrences in one sentence share a target; a word, its containing phrase and the whole sentence remain distinct.
- Only effective ordinary Reading queries or applicable ordinary Sentence Study enrollment create targets. First due is the server-owned enrollment event time plus 24 hours. Duplicate enrollment does not move an active due date. Merely opening, scrolling through or completing ordinary reading neither enrolls nor grades targets.
- Every target owns one Schedule independently. New ordinary activity uses this owner and cannot recreate aggregate Sentence/Reading schedules. Review attempts and help are not ordinary enrollment evidence.
- The workspace projects source-eligible targets and separately identifies those due for review. Missing/withdrawn sources suppress admission without deleting history. Revision is a material fence, not a new target identity; proven canonical locator migration preserves the UUID and Schedule, while ambiguous reparsing fails closed.
- Mark Known pauses the relevant lexical targets, not every target in their chapter. A later effective ordinary query may reactivate a paused target at query time plus 24 hours while retaining FSRS history. Review results do not mark vocabulary Known automatically, and migration itself never revives pauses.

## Reading Target Lifecycle

`useReadingTargetReview` uses `features/learning.ts` and the existing
`GET /api/learning/local/prepare/reading-target/{UUID}` / `POST /api/learning/local/evidence`
boundary. The `reading-target` domain uses protocol 2, not the retired numeric
Sentence/Reading commands. See [Local Data](local-data.md#learning-evidence).

- Preparation freezes account, target, cycle, source/content revision, schedule basis and mapper version. It is not an answer; browse rows/counts do not authorize writes. `target.start` creates or restores one UUID attempt for the admitted target/cycle.
- `target.help` carries that attempt UUID, an event UUID and a bounded help kind. It appends deduplicated evidence and advances the durable `evidence_count` watermark. Store no question, answer, prompt or provider-error text in this evidence.
- `target.complete` carries the attempt UUID and exact accepted `evidence_count`. Serialize it after all help writes; pending/failed admission cannot become an unsupported Good. The server validates the contiguous evidence, account, target/cycle, source/revision and receipt chain before accepting one result.
- `reading-target-help-v1` maps the strongest admitted help: no help → **Good**; `hint` or `follow_up` → **Hard**; `full_meaning` or `still_unclear` → **Again**. There is no automatic Easy and no count-based threshold. Later understanding or closing a panel does not erase stronger evidence.
- The existing server FSRS owner computes the Transition and next due date. A durable local completion may advance the reader, but is not a client-authored grade/date or a claim of confirmed synchronization. Desktop Local-Only uses the same authoritative Python/SQLite scheduler.
- Accepted completion is immutable. Exact operation UUID/payload retries return the stored receipt and cannot create another Transition; changed payloads, stale material or a competing cycle cannot be silently rebased. Later browsing/help does not modify that result; a later due cycle requires a new admitted attempt.
- Restore active/pending attempts before refreshed queue projections. Account/admission, target/cycle, attempt and material fences retire stale asynchronous callbacks. Replay conflicts preserve the original evidence and block dependent writes.

## Historical Data And Migration

- Alembic `c752d9e3ba14` and Desktop SQLite revision 40 share the frozen `app/db/reading_target_review_v1.py` conversion. A populated conversion requires an exact fingerprint-bound approval and independently checked SHA-256 hashes of every admitted canonical UTF-8 sentence. An explicitly reviewed historical-context projection additionally binds the original snapshot, exact lexical occurrence, current destination and provenance proof; it never rewrites the original context. Preview text, normalization or an index guessed from duplicates is not material proof.
- A historical lexical identity without a proved canonical occurrence must be explicitly accounted for as `material_status=unresolved`, not silently omitted, hashed as if canonical or replaced by a sentence target. Retain its original identity/context, approved schedule state and immutable origins. Show it as non-reviewable historical evidence independently of current Unit availability or Known/paused state; title, preview and entry links must not launch a reader. Preparation and all target writes refuse it, and ordinary queries/Known cannot resolve or mutate its retained schedule.
- Bind historical evidence to its verified SourceItem lineage, not a mutable Unit row. Future EPUB reparsing leaves explicitly unresolved records untouched while preserving strict relocation and collision checks for canonical targets. Losing current source access suppresses source metadata, not the account-owned historical evidence or its visible resolution obligation.
- Rehearse on an isolated restored backup, stop old writers, and account for pending client/Local-Only work before an authorized migration. Follow the [Production Migration Continuity Gate](database-management.md#production-migration-continuity-gate); this contract is not deployment authorization.
- Preserve original Sentence/Reading rows, evidence, sessions/progress, schedules and transitions, plus immutable target-origin provenance and schedule snapshots. Only identity is deduplicated. Proven one-to-one state may initialize a target Schedule; unsupported aggregate histories or conflicting independent histories require an explicit owner-reviewed disposition, not copied grades or a blanket FSRS reset.
- The conservative reported initialization retains due deferrals and pause/Known barriers without claiming reconstructed per-target learning. It creates **zero synthetic grades, attempts or help events**. Original unfinished sessions/signals remain historical; they cannot prove target admission or assistance disclosure. Migration never revives a paused target or treats untouched targets as remembered.
- Old Sentence grading/correction routes, aggregate Reading session mutations and their active client writers are removed. Historical rows/receipts are not an executable compatibility protocol. Retained numeric `sentence`/`reading` pending commands stay conflicts with their original payloads; never reinterpret them as UUID target commands or silently discard/rebase them.

## Podcast Episode Review

- Manual enrollment remains `POST /api/content-review/podcast/{episode_id}/enqueue`.
- The generic `POST /api/content-review/items/{item_id}/sessions` path is Podcast-only and resume-first.
- `content_review_sessions.progress_state` and `progress_updated_at` own in-progress Podcast resume state; `result_summary` is final-outcome data only.
- Podcast resume is keyed by `signal_key` and autosaves through `PUT /api/content-review/items/{item_id}/sessions/{session_id}/progress`.
- Podcast completion and abandon remain idempotent under the legacy stage scheduler. Interrupted sessions do not change schedule; explicit abandon resets the legacy stage.

## Podcast Clip Local Review

- `GET /api/podcast-review/local/prepare/{new|due}` freezes a bounded selection and each Clip's content/schedule basis without creating a session. A cached inventory is an as-of projection, not fresh due authority.
- `clip.start` records the exact ordered selection, including an expected existing session when resuming. Offline/global starts require verified retained audio. Online episode starts may freeze the bounded metadata selection and acquire verified audio on demand; playback still requires a valid local audio lease. Resuming a server session preserves every pending Clip and its original order.
- Session identity is `(user, queue_kind, scope_key)`, with `global` or `episode:<id>` scopes. PostgreSQL migration `b641c8f2a903` and Desktop SQLite schema 39 preserve old sessions as global. A pending Clip cannot be occupied by two active selections. Answered history in an unfinished session does not occupy a later due cycle; both candidate filtering and conflict-owner lookup use pending membership. Episode entry first restores local active/unconfirmed evidence, including legacy global membership, and limits presentation/automatic advancement to the requested episode.
- Preparation/start accept `episode_id` and `preferred_clip_id`; new episode batches sort by start/end/Clip ID and include a legal preferred Clip before freezing. Any pending member may be answered explicitly. Selection for playback is independent; completed Clips remain available for replay without another answer. Due and new still have separate owners.
- Scope conflicts report the actual session ID, queue and scope in `podcast_review.scope_conflict` parameters. Persist that owner with the quarantined local session. If only its start was rejected and no answer has been saved, an explicit Retry may confirm the owner through fresh preparation and create a distinct start operation for that owner. Preserve the rejected operation/payload and link its local session to the recovered session. Saved offline answers never move to another owner; explain that they are retained and offer Return. Audio protection enumerates legacy/scoped pointers and sessions with unconfirmed heads.
- Direct episode links stay within that episode. Toolbar Review carries an explicit `review_scope=selection` plus the source/query scope; after an episode completes, Continue resolves the next eligible episode in that scope. This is an explicit navigation action, never an answer. Old new-session answers do not mark a pending due-cycle Clip answered.
- `clip.answer` records comprehension and assistance against that selection and start operation. The server rechecks the basis and delegates to the existing answer owner; clients never create Ratings, Transitions or due dates.
- Exact UUID/payload receipts commit with the domain effects and Desktop mutation. Conflicting or restricted sessions retain their evidence and block dependent replay. Late acknowledgments cannot replace newer local answers.
- Restore an active or still-unacknowledged local session before consulting refreshed queue counts. An empty or unavailable preparation window cannot erase that session. Inventory overlays its pending Clips without treating saved counts as fresh scheduling authority.
- Preparation denial withdraws local admission but preserves evidence. An explicit Retry may revalidate that queue; only a successful preparation removes the restriction. Replay conflicts/restrictions remain preserved and must not be silently rebased or unquarantined.
- Local observers re-read committed state after an action settles and after subscribing. Transient inventory/storage reads retain an already admitted session; confirmed session restriction/conflict withdraws its actions. Account changes retire pending reads, answers and media before restoring the new account.
- Completed upload tasks are not a retained playback store. Clip audio has a separate account-scoped owner bound to Asset ID, canonical SHA-256 and retention headers. Missing/corrupt bytes require preparation; an integrity or admission failure must not fall through to a raw media URL. Playback leases follow session/item/asset identity, not freshly allocated projection objects; metadata notifications must not restart playback. Detach the physical player before releasing its lease.
