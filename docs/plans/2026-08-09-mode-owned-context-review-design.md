# Mode-Owned Context Review Domain and Scheduling Design

Status: Implemented and verified against a production-backup clone as of 2026-08-11

Date: 2026-08-09

Last reviewed: 2026-08-11

Scope: Document the Review domain for Sentence Review and Reading Unit Review, including ownership, enrollment, evidence, formal review sessions, Rating mapping, the shared FSRS scheduling boundary, persistence roles, reliability, migration, and verification

Supersedes in part:

- the Sentence rating, first-due, SM-2, and schedule-ownership behavior in `docs/plans/2026-01-03-review-system-design.md`;
- the three-stage assisted-rating behavior in `docs/plans/2026-01-06-review-helper-design.md`;
- the Reading completion enrollment, shared Content Review stage ladder, and abandon-reschedule behavior in `docs/plans/2026-04-18-content-review-queues-design.md`;
- the clauses that preserve legacy Sentence and Reading scheduling behavior in `docs/plans/2026-06-12-review-workspace-design.md`.

The older documents remain historical evidence for the pre-cutover implementation. This document is the normative Review design. Repository memory and the content-review playbook were updated with the implementation cutover.

## 1. Outcome

LumoraLingo remains a context-first learning product rather than an Anki card clone. A review returns the learner to the original sentence or Reading Unit instead of copying a target into a detached question-and-answer card.

The central domain rule is:

> The active learning mode owns what is reviewed and how user behavior becomes a Rating. Scheduling owns how that Rating changes the next due time.

The target grains are:

| Review mode | Mode-owned Review Object                                   | Status             |
| ----------- | ---------------------------------------------------------- | ------------------ |
| Sentence    | One sentence at a stable source locator                    | Fully specified    |
| Reading     | One Reading Unit, normally one article or one EPUB chapter | Fully specified    |
| Podcast     | One episode is only a reserved candidate grain             | Semantics deferred |

Sentence and Reading objects may coexist for the same source material. A Reading Unit Review does not absorb, delete, or reschedule an explicitly enrolled Sentence Review. Reading queries never create Sentence Review items.

The design is considered decoupled only if all three changes remain local:

1. changing Reading difficulty rules changes Reading's Rating mapper, not FSRS;
2. replacing FSRS changes Scheduling plus an explicit history migration, not Sentence or Reading behavior;
3. adding a future review-enabled product requires a mode-owned Item and Rating mapper, not access to FSRS fields or a universal Review Object registry.

## 2. Design Goals

The target implementation must:

1. provide a complete Review domain that Web, Mobile, Desktop, and future first-party clients can enter through mode-specific commands;
2. keep Sentence and Reading identity, evidence, and user journeys independent;
3. keep exactly one shared writer for current scheduling state;
4. preserve factual Rating history so a future global algorithm can be adopted by migration;
5. support a clean cutover from the current internal-only runtime without legacy compatibility code;
6. remain small enough to understand without a generic plugin, event-sourcing, or per-user algorithm system.

The stable boundary is the flow `mode behavior -> semantic Rating -> current Schedule`. Database columns are allowed to change during a future clean-cut algorithm migration; a generic schema that can hold every imagined scheduler is not a goal.

## 3. Domain Language

### 3.1 Review Mode

The product experience in which the learner is working, such as Sentence Study or Reading. The mode owns the Review Object grain, enrollment rule, evidence, formal interaction, and Rating mapper.

### 3.2 Review Object and Item

A Review Object is the contextual unit with one scheduling identity. A mode-owned Item is its persisted record.

- Sentence: one canonical sentence locator;
- Reading: one canonical Reading Unit locator.

A difficult word, phrase, collocation, sentence position, or audio range is Evidence, not a separately scheduled object, unless a future product explicitly defines a new mode and grain.

### 3.3 Reading Unit

The stable content scope reopened during Reading Review:

- one web article is normally one Unit;
- one EPUB chapter is normally one Unit;
- an entire EPUB book is not one Unit.

Presentation or title changes must not create a second identity.

### 3.4 Context Evidence

A durable mode-owned fact explaining why an Item entered or remains in Review. Evidence retains the canonical source locator and enough short context to diagnose or migrate that locator. Evidence is not a Rating and does not advance an existing Schedule.

### 3.5 Qualifying Interaction

A deliberate user action that counts as difficulty Evidence. Reading v1 includes active dictionary, explanation, phrase, or collocation queries requested by the learner. Scrolling, navigation, playback, selection without an explanation request, passive AI output, finishing content, dwell time, and background analytics do not qualify.

### 3.6 Formal Review Session and Session Signal

A Formal Review Session is a due, mode-owned attempt that is allowed to produce a Rating. A Reading Session Signal is one qualifying interaction persisted during that formal session. Navigation progress and Session Signals are durable before Complete, but neither changes the Schedule by itself.

### 3.7 Explicit Mastery and Effective Evidence

Explicit Mastery is the account-level Mark Known override defined by `docs/plans/2026-08-08-lexical-mastery-clean-cut-design.md`. Raw Evidence remains factual. Effective Evidence is the projection remaining after mastery is applied.

### 3.8 Review Enrollment

The first transition in which a mode-owned Item enters the learner's review plan. Enrollment creates the Item and its Schedule atomically. It is separate from Rating history.

### 3.9 Rating

The normalized scheduling outcome `Again`, `Hard`, `Good`, or `Easy`. A mode maps product behavior to a Rating only at its explicit formal boundary. Mode-specific facts needed for audit or later mapper calibration remain in the owning mode; the mapper version remains distinguishable from the Rating.

### 3.10 Schedule

The single current scheduling state for one Item: whether it is active, when it is due, and the typed FSRS card state required to calculate the next due time.

### 3.11 Transition

One accepted formal Rating at a server-owned instant. Transition history is the small factual ledger used for audit, correction of the immediately previous answer, and future scheduler replay.

### 3.12 Queue

A read-time projection, not a table or second scheduling system. A mode Queue selects Items whose Schedule is active and due and whose source and mode-specific eligibility still allow them to be reviewed.

## 4. Ownership and Module Boundaries

| Logical module   | Owns                                                                                          | Must not own                                                     |
| ---------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| SentenceReview   | sentence identity, enrollment evidence, correctness/help flow, Sentence action-to-Rating map  | FSRS formulas, Reading sessions, Reading Evidence                |
| ReadingReview    | Unit identity, Evidence, progress, Sessions, Signals, Reading Rating mapper, mastery reaction | FSRS formulas, Sentence enrollment                               |
| Scheduling       | global FSRS adapter, current Schedule, Transition ledger, due checks, locks, server time      | content locators, query interpretation, help UX, mode enrollment |
| Queue            | mode-specific due and eligibility projections                                                 | persisted due state or schedule mutation                         |
| Review Workspace | due counts and navigation into mode experiences                                               | Review Object identity, Rating mapping, or schedule mutation     |
| Analytics        | factual behavior telemetry and diagnostics                                                    | transaction authority for Rating or due state                    |

Podcast remains on its existing path until its object, enrollment, completion, and Rating semantics receive a separate design. It must not be migrated into the new Scheduling boundary merely to make the architecture look generic.

### 4.1 Persistence Topology

The target uses separate mode-owned Items with two small shared scheduling tables:

| Persistence role                 | Responsibility                                                                             |
| -------------------------------- | ------------------------------------------------------------------------------------------ |
| `sentence_review_items`          | canonical sentence identity, source provenance, raw highlighted Evidence, enrollment facts |
| `reading_review_items`           | canonical Reading Unit identity and enrollment facts                                       |
| `reading_review_evidence`        | durable ordinary/formal Reading difficulty Evidence                                        |
| `reading_review_sessions`        | resumable formal Reading attempt, progress, completion result                              |
| `reading_review_session_signals` | deduplicated qualifying interactions within one Reading session                            |
| `review_schedules`               | one authoritative current FSRS schedule per mode-owned Item                                |
| `review_transitions`             | accepted semantic Ratings and their server times and versions                              |

Existing tables may be renamed or repurposed during the clean cut if the final ownership matches this topology. Old SM-2, Content stage, and second-authority fields must not remain as writable compatibility state.

Each Sentence or Reading Item owns one freshly created Schedule through a non-null foreign key and unique `schedule_id`. A Schedule contains no `owner_type`, article, sentence, query, or mode payload. There is no universal `review_items` root table. A mode service creates its Item and Schedule in one transaction and is responsible for explicit lifecycle operations on that pair.

The per-table unique constraints prevent two Sentence Items or two Reading Items from sharing one Schedule. Because the mode Items deliberately live in separate tables, exclusive ownership across both tables is a mode command-service invariant: a service must never attach an existing Schedule to another Item, and migration/integration checks must prove that every Schedule has exactly one owner across both Item tables. V1 does not add a universal owner column or cross-table constraint trigger solely for this invariant.

A Reading Item has at most one unfinished formal Session, enforced by a database uniqueness rule. A completed Session stores the Transition ID and completed response created by Complete. Transitions point to a Schedule. Raw Reading Signals remain in Reading tables and are not copied into a generic event payload.

### 4.2 Command and Transaction Ownership

The mode command service owns the outer database transaction because it must atomically combine mode facts with scheduling changes. Scheduling may flush and return results but must not call `commit()` internally.

Examples:

- first ordinary Reading query: Evidence + Reading Item + Schedule;
- Sentence formal action: due validation + Transition + Schedule;
- Reading Complete: Session completion + Rating + Transition + Schedule;
- Reading reactivation: new Evidence + active status + due reset.

Only Scheduling writes the scheduling fields. Mode services and clients may request a scheduling operation but may not directly calculate or assign FSRS state or `due_at`.

## 5. Global Scheduling Contract

### 5.1 One Runtime Policy

After the clean cut, every active Sentence and Reading Schedule uses the same global `fsrs-v1` policy:

- pinned `py-fsrs` 6.3.2;
- library default model parameters;
- `desired_retention = 0.90`;
- empty `learning_steps`;
- empty `relearning_steps`;
- fuzz enabled;
- library default maximum interval.

There is no user-facing algorithm choice, parameter editor, configuration table, scheduler registry, or long-lived dual-algorithm branch. Sentence has no Hard button in v1, while Reading may produce Hard; both Ratings are valid inputs to the same scheduler.

The internal algorithm adapter is deliberately narrow:

- initialize the pinned card state for an enrollment and its mode-provided first due;
- apply one Rating and `server_now` to the current typed state;
- replay an ordered Rating/time history from the enrollment fact.

It returns state values and a due instant; it does not read mode tables, interpret product signals, lock rows, or commit transactions. V1 has one concrete adapter, not a runtime registry of implementations.

### 5.2 Current Schedule Shape

`review_schedules` uses explicit typed fields for the current algorithm rather than a generic `algorithm_state` JSON document:

| Field             | Meaning                                                              |
| ----------------- | -------------------------------------------------------------------- |
| `id`              | Schedule identity and lock target                                    |
| `status`          | `active` or `paused`                                                 |
| `due_at`          | exact UTC instant at which the Item becomes due                      |
| `last_review_at`  | exact UTC instant of the latest accepted formal Rating, nullable     |
| `fsrs_state`      | current pinned-library card state                                    |
| `fsrs_step`       | nullable pinned-library step value; normally absent after graduation |
| `fsrs_stability`  | nullable current stability                                           |
| `fsrs_difficulty` | nullable current difficulty                                          |

Routine audit timestamps may be included. Algorithm-specific fields are intentionally explicit and validated. A future global scheduler replacement changes these fields through a migration instead of hiding multiple live algorithms inside a generic JSON box.

Enrollment initializes the pinned FSRS Card state but overrides the library's immediately-due default with the mode policy `enrolled_at + 24 hours`. Enrollment does not invent a Rating or Transition.

### 5.3 Transition Shape

`review_transitions` remains small:

| Field                   | Meaning                                                       |
| ----------------------- | ------------------------------------------------------------- |
| `id`                    | transition identity returned to the owning mode/client        |
| `schedule_id`           | affected Schedule                                             |
| `rating`                | `Again`, `Hard`, `Good`, or `Easy`                            |
| `answered_at`           | one server-provided UTC instant used by the whole transaction |
| `rating_mapper_version` | version of the mode rule that produced the Rating             |
| `scheduler_version`     | audit label such as `fsrs-v1`, not a runtime selector         |
| `corrected_at`          | server time of a permitted latest-answer correction, nullable |

The table does not store full before/after snapshots, copied article content, FSRS parameters, or a generic mode event. Mode-owned facts remain in their mode tables.

### 5.4 Mapper Changes and Algorithm Changes

These are separate changes:

- a mapper change affects new formal completions only; old Ratings and mapper versions are not silently reinterpreted;
- deliberately reinterpreting old behavior requires an explicit product migration using the mode-owned raw facts;
- a global algorithm change replays the accepted Rating/time history into the new scheduler and replaces the current Schedule state in one clean cut.

`scheduler_version` is an audit label. It must not become a per-row runtime switch.

### 5.5 Time Semantics

All formal times come from one injected `server_now` per transaction and are UTC-aware. Client clocks cannot set `answered_at` or `due_at`. Client duration may be retained as analytics but is not scheduling time.

For v1:

- one day means exactly 24 hours;
- an Item is due when `status = active` and `due_at <= server_now`;
- there is no local-date truncation, 4 a.m. rollover, Review Day, or daily budget.

Anki's Review Day behavior is useful but materially changes eligibility semantics. If LumoraLingo later adopts it, that requires an explicit design and migration; it is not a presentation-only Queue change.

### 5.6 Fuzz and Stored Results

The scheduler is called once for an accepted Rating, and the resulting state and fuzzed `due_at` are persisted atomically. Reads, refreshes, and duplicate requests return or observe the stored result and never draw a new random interval.

Offline data migrations replay in stable Schedule order with a recorded fixed random seed, pinned scheduler version, and pinned parameters. A repeated rehearsal against the same backup must reproduce the same migrated result. A correction recomputes only when the semantic Rating actually changes; resubmitting the same correction returns the stored state.

## 6. Cross-Mode Invariants

1. The active mode determines the Review Object grain.
2. A mode owns its identity, enrollment, Evidence, formal behavior, and Rating mapper.
3. Scheduling is the only writer of current due and FSRS state.
4. Context Evidence never silently creates an Item owned by another mode.
5. Evidence, Explicit Mastery, Enrollment, Rating, Schedule, and Queue are separate concepts.
6. Ordinary learning may enroll or add Evidence according to mode policy but cannot advance an existing Schedule.
7. Only an eligible formal due action or explicit formal Complete may produce a Transition.
8. Preview, random practice, ordinary Reading, analytics, and navigation never advance a Schedule.
9. Sentence and Reading Items may coexist and never reschedule one another.
10. Clients never read, submit, or calculate FSRS state, parameters, or intervals.
11. A Review Workspace composes navigation only; it is not a domain or scheduling authority.
12. No new mode enters shared Scheduling until its Review Object and Rating boundary are explicitly approved.

## 7. Sentence Review Contract

### 7.1 Identity and Enrollment

The Sentence Review Object is one sentence at a canonical source locator. Its difficult words, phrases, grammar issue, or meaning issue explain enrollment but do not become separate schedules.

Only Sentence mode may enroll Sentence Review. Qualifying Sentence-mode Evidence includes:

- explicitly marking the sentence unclear;
- a deliberate word or phrase query inside Sentence mode;
- requesting answer-revealing help inside Sentence mode;
- a future visible Sentence-owned Add to Review action.

The following must not enroll it:

- ordinary Reading or Reading Review queries;
- generic dictionary inspect outside Sentence mode;
- synthetic locators such as `sentence_index = -1` used to turn a word lookup into a sentence item.

Repeated enrollment for the same user and canonical sentence locator merges into one Item. Item, Schedule, and first Evidence commit atomically. The first due is exactly 24 hours after the first qualifying enrollment event.

### 7.2 Formal Actions and Rating Map

Sentence v1 exposes semantic product actions rather than numeric SM-2 quality:

| User action before answer-revealing help | Rating |
| ---------------------------------------- | ------ |
| Forgot                                   | Again  |
| Remembered                               | Good   |
| Easy                                     | Easy   |

There is no direct Hard action. The client submits the Item ID and semantic action; it does not submit `quality`, an interval, or FSRS state.

The server locks the Schedule, verifies that the Item is active, due, and in the formal Sentence Review path, maps the semantic action, and atomically writes one Transition and the new Schedule.

### 7.3 Forgot and Progressive Help

Forgot is the formal answer. Again is persisted before answer-revealing help begins, so an app exit during help cannot erase the failed recall.

The learner remains on the sentence and may progress through four monotonically stronger help levels:

1. minimal English hint or vocabulary simplification;
2. simpler structure and contextual clarification;
3. fuller simple-English structure and meaning analysis;
4. Chinese translation and deep explanation.

Later understanding closes remediation but never upgrades Again to Hard or Good. The UI says “I understand now” or “Continue,” not “Mark as Hard.”

Opening answer-revealing dictionary or AI help before Remembered/Easy also locks the formal Rating to Again. Audio playback, surrounding source context, and non-answer presentation controls do not lock it.

Help stage, understanding, and available timestamps may remain in Sentence-owned diagnostics or analytics. They are not scheduler inputs and do not require a shared event schema.

### 7.4 Mastery and Schedule Independence

Marking one lexical item Known changes lexical Evidence/highlighting. It does not pause, delete, or reschedule the whole Sentence Item. A future explicit Remove from Sentence Review action is a separate product command.

`SentenceLearningRecord.scheduled_review` and any other Sentence Study due field must cease to be a writable authority. Sentence Study may create or reactivate the canonical Sentence Item through SentenceReview, but only Scheduling owns its due.

### 7.5 Sentence History Migration Meaning

Historical `quality = 2` represented assisted failure in the current product and maps to Again, not FSRS Hard. The clean-cut mapping is:

| Legacy quality | Semantic Rating |
| -------------- | --------------- |
| 1 or 2         | Again           |
| 3              | Good            |
| 5              | Easy            |

Any other persisted value is reported during preflight and is not guessed silently.

## 8. Reading Unit Review Contract

### 8.1 Identity, Evidence, and Enrollment

The Reading Review Object is one canonical Reading Unit. The first qualifying query in ordinary Reading must atomically:

1. persist Reading Evidence with Unit and in-Unit locators;
2. create the user's unique Reading Item if absent;
3. create its Schedule if absent;
4. set first due to exactly 24 hours after that server-owned event.

Completing, opening, scrolling, selecting text without requesting help, or reaching the last sentence does not enroll the Unit.

A later qualifying ordinary query is persisted immediately but does not reset, postpone, or pull forward the due of an already active Item.

### 8.2 Evidence and Session Signals

Reading Evidence is long-lived and explains enrollment and mastery eligibility. A Session Signal says that a qualifying query happened inside one formal Reading Review attempt and is used for that attempt's Rating.

A qualifying formal query ensures the long-lived Evidence exists and also creates one Session Signal. An ordinary Reading query creates Evidence only.

Stable deduplication uses a versioned key derived from the canonical Unit, stable in-Unit/sentence locator, normalized query, and query type. The database enforces one `(session_id, signal_key)` pair, so repeated delivery of the same query does not inflate the Rating. Different contextual positions may remain distinct.

### 8.3 Formal Session and Interruption

Entering one due Reading Item creates or resumes its single unfinished formal Session. The Session durably stores Reading progress and Signals as they occur.

Back navigation, refresh, route interruption, network loss, or app termination:

- keeps the unfinished Session resumable;
- preserves progress and Signals;
- produces no Rating or Transition;
- leaves the existing Schedule unchanged.

There is no timeout or automatic completion. V1 needs only unfinished and completed scheduling semantics; UI-specific interruption labels do not create additional Schedule states.

### 8.4 Complete and Idempotency

Complete is the only Reading Rating boundary. It does not require reaching the end, minimum coverage, or minimum duration.

The client submits the Session ID, not a query count or Rating. In one transaction the server:

1. locks the Schedule and then the Session in the fixed lock order;
2. verifies the Item is active, due, and the Session is unfinished;
3. counts persisted, deduplicated Session Signals;
4. maps the facts to a Rating;
5. writes one Transition and updated Schedule;
6. stores the Transition ID and response on the completed Session.

A repeated Complete for the same Session returns the stored completed result and cannot schedule twice.

An explicit Abandon action is not required for v1. If a legacy route remains during cutover, it must behave like leaving the session for scheduling purposes: no Rating, no stage reset, and no reschedule.

### 8.5 Reading Rating Mapper v1

At Complete:

| Distinct qualifying queries | Rating |
| --------------------------- | ------ |
| 0                           | Good   |
| 1–2                         | Hard   |
| 3 or more                   | Again  |

Reading v1 does not automatically produce Easy. Unit length does not alter these thresholds. The completed Reading Session retains the raw distinct count, available Unit-size metadata, and `reading-rating-v1` mapper version. The shared Transition retains the resulting Rating and mapper version.

Changing thresholds later affects future completed Sessions only. Reinterpreting old Sessions requires an explicit migration using their persisted raw Signals and mapper versions.

### 8.6 Mastery, Pause, and Reactivation

Mark Known never deletes Reading Evidence, Sessions, Transition history, or FSRS state.

If at least one persisted Reading Evidence item exists and every one becomes ineffective:

- set the Schedule to `paused`;
- keep its due, history, and FSRS state;
- exclude it from Queue projections.

A migrated legacy Reading Item may validly have no Evidence because the old product enrolled Units on completion. Its legacy Item row is still an Enrollment fact and remains active; zero Evidence alone must not pause it or cause it to be discarded.

If a later qualifying query creates new effective Evidence:

- reactivate the existing Item and Schedule;
- preserve FSRS state and history;
- set due to exactly 24 hours after the new qualifying event.

Adding Evidence to an already active Item never changes its due.

## 9. Source Identity, Availability, and Locator Migration

### 9.1 Canonical Identity

Sentence identity is `user + canonical source + sentence locator`. Reading identity is `user + canonical Unit locator`. Titles and rendered text are migration evidence, not primary identity.

Sentence retains its sentence text as a fallback matching clue. Reading retains the Unit locator, title/size metadata, and Evidence-level short context needed for diagnosis. V1 does not copy a complete article or EPUB chapter into Review.

Full context snapshots are deferred until the product explicitly requires Review to remain usable after the source itself has been deleted.

### 9.2 Parse Changes and Missing Sources

Existing fail-closed EPUB locator migration is reused. A reparse must migrate the existing Item's locator rather than create a second Schedule.

If a source or locator cannot currently be resolved:

- preserve the Item, Schedule, Evidence, Sessions, and history unchanged;
- exclude it from the mode Queue at read time;
- do not create a replacement Item;
- allow the same Item to become eligible again after successful source recovery or locator migration.

Source availability is a content/Queue concern, not an FSRS state. It does not add `unavailable`, `archived`, or other speculative Schedule statuses.

### 9.3 Operational Logs

Locator migration and resolution failures emit structured logs containing at least:

- migration run ID;
- Review Item ID and source ID;
- old locator and, on success, new locator;
- concise failure reason;
- a short, privacy-safe text clue when needed.

The migration prints totals for succeeded, failed, and skipped Items and produces an unresolved-item report for manual repair. It must not log complete articles, complete user queries, or unnecessary private content. Detection should be deduplicated or rate-limited so an unavailable Item does not spam every Queue read.

## 10. Reliability, Concurrency, and Correction

### 10.1 Atomic Scheduling

Every accepted formal answer:

1. starts from the mode command's outer transaction;
2. locks exactly one `review_schedules` row with PostgreSQL `FOR UPDATE`;
3. rechecks ownership, `active` status, due eligibility, and the mode's formal gate;
4. uses the same injected `server_now` for mapping and scheduling;
5. inserts one Transition and updates the Schedule atomically.

Reading Complete additionally locks its Session after the Schedule. Code paths that need both use the same Schedule-then-Session order. Transactions stay short and perform no network, LLM, parsing, or source-file work while holding the lock.

This one-row lock does not create a practical global bottleneck. Consistent lock order and short transactions avoid the common deadlock pattern.

### 10.2 Duplicate Requests

Sentence v1 does not need a new client-generated answer ID. Concurrent duplicate actions serialize on the Schedule. The first request updates it; the second rechecks and sees that the Item is no longer due, so it cannot create a second scheduling result. Without a stable request ID the server need not reproduce the exact first HTTP body, but the business state remains single-applied.

Reading has stronger idempotency through its persisted Session ID: duplicate Complete returns the stored result.

### 10.3 Latest-Answer Correction, Not General Undo

V1 does not implement server-side general Undo, before/after snapshots, an Undo table, multi-device Undo, or arbitrary historical edits.

For a mode that exposes immediate rating buttons, v1 Sentence may offer lightweight correction:

1. after a successful answer, the client keeps the Item ID and returned Transition ID only in page memory;
2. before moving to the next Item or leaving the page, choosing another permitted Sentence action asks the server to correct that Transition;
3. the server locks the Schedule and verifies the Transition is still its latest history row;
4. it updates that row's semantic Rating and `corrected_at`, replays the Schedule's accepted history, and overwrites the current Schedule;
5. submitting the same corrected action again returns the stored result without another replay.

Answer-revealing help still enforces Again; correction cannot bypass a mode correctness gate. Entering the next Item, leaving the page, or any later scheduling mutation clears or invalidates correction eligibility.

Reading Complete derives its Rating from persisted Signals and does not expose an arbitrary Rating override.

## 11. API and Client Boundary

Public Review commands remain mode-specific.

Sentence clients need:

- due Sentence Item payloads without FSRS internals;
- a formal action command using `forgot`, `remembered`, or `easy`;
- the resulting next due summary and Transition ID;
- an optional latest-action correction command scoped by Item and Transition.

Reading clients need:

- due Reading Unit payloads and stable source locator;
- create/resume formal Session;
- incremental progress persistence;
- incremental qualifying Signal persistence;
- Complete by Session ID returning the stored completion result.

Clients never submit `stability`, `difficulty`, `fsrs_state`, desired retention, interval, client-computed due, or a numeric legacy quality.

The Review Workspace may request mode due counts and route to the mode experience. It is not a backend aggregate, universal item endpoint, mixed completion API, or scheduling module.

## 12. Clean-Cut Migration

LumoraLingo has no external customers and production currently has one user. The cutover may therefore replace the current model in one release. No legacy endpoint adapter, dual write, shadow scheduler, compatibility package, or old algorithm branch remains after a successful cutover.

This permits a clean architecture but not silent data loss.

### 12.1 Preflight

Before schema mutation, produce a read-only inventory of:

- Sentence Items and Review Logs by legacy quality;
- Sentence Study `scheduled_review` rows;
- Reading/Podcast Content Review rows separated by mode;
- recoverable Reading sessions, queries, progress, and completion facts;
- duplicate canonical identities;
- `sentence_index = -1` and other synthetic locators;
- unresolved source/Unit locators;
- paused/mastered Evidence projections;
- every legacy timestamp column classified as UTC-semantic or historical `Asia/Shanghai` wall-clock data.

The report records exact, reconstructable, and unresolved counts. Existing source files, EPUB resources, stored sentence text, Reading progress, queries, analytics facts, and current Review rows may all be used as evidence. Missing formal Ratings must not be invented from analytics or a stage number.

### 12.2 Fact Migration

Preserve factual data before derived state:

- Sentence `quality 1/2 -> Again`, `3 -> Good`, `5 -> Easy` with original accepted answer times;
- preserve Sentence `highlighted_items` as raw mode-owned Evidence; an empty list does not invalidate an already legacy-enrolled Sentence Item;
- Sentence Study `scheduled_review` is evidence of an old secondary authority, not a formal Transition;
- an existing active Reading Content Review row is a trustworthy legacy Enrollment even when it has no Evidence; it migrates to an active Reading Item rather than receiving invented query Evidence;
- completed Reading attempts become Ratings only when persisted session facts are sufficient to apply the documented mapper;
- active, interrupted, or abandoned Reading attempts become unfinished resumable Sessions, retain factual progress/signals, and produce no Rating; legacy JSON `null` progress normalizes to SQL `NULL`;
- legacy Content stage and interval/ease fields are old derived results, not new algorithm history;
- Podcast rows remain outside this migration;
- Explicit Mastery, Evidence, Enrollment, Rating, and current Schedule remain separate facts.

Synthetic Sentence locators are resolved only when source plus stored sentence text yields one canonical match. Zero or multiple matches stay unresolved and out of Queue rather than being guessed or deleted.

### 12.3 Unified Schedule Recalculation

The migration does not preserve old SM-2 or Content-stage due dates as authoritative:

1. replay every valid semantic Rating/time history into `fsrs-v1` in chronological order;
2. persist the resulting explicit FSRS state and recomputed due;
3. for an enrolled Item with no valid Rating history, initialize FSRS and set due to `enrolled_at + 24 hours`; for the production rows verified in the 2026-08-10 rehearsal, legacy `review_items.created_at` and Reading `content_review_items.created_at` are the enrollment instants;
4. retain `paused` for Reading Items paused by Effective Evidence;
5. leave a recomputed past due in the past so the Item remains due;
6. report Items without a trustworthy enrollment instant instead of fabricating one.

Replay runs in stable order with the recorded fuzz seed, code version, mapper assumptions, and `fsrs-v1` parameters.

### 12.4 Cutover and Rollback

The production procedure is:

1. take the normal latest production backup;
2. rehearse against an isolated local PostgreSQL clone;
3. stop Review writes for the production migration;
4. run preflight and require unresolved-count acknowledgement;
5. apply schema and data migration;
6. validate invariants and first-party workflows;
7. deploy all first-party clients and backend in the same compatibility window;
8. remove old writable fields and code paths.

The exact data-semantic rollback is restoration of the pre-upgrade backup. Alembic downgrade must remain structurally valid and is rehearsed, but it must not pretend that new FSRS state can be perfectly inverted into the old SM-2/stage state. No compatibility runtime is retained merely to make rollback appear automatic.

## 13. Verification Strategy

### 13.1 Focused Tests

Required unit tests cover:

- Sentence action-to-Rating rules and help gates;
- Reading 0/1–2/3+ mapper and stable Signal deduplication;
- FSRS adapter fields, empty steps, UTC time, first `+24h`, and fuzz persistence;
- mapper-version changes affecting only new completions;
- source-locator identity and fail-closed resolution.

### 13.2 PostgreSQL Integration

SQLite is not evidence for locking behavior. Real PostgreSQL integration tests must cover:

- two concurrent Sentence answers create one Transition;
- duplicate Reading Complete returns the stored result;
- first Reading query atomically creates Evidence, Item, and Schedule;
- interruption preserves Session facts and leaves Schedule unchanged;
- active Evidence additions preserve due;
- mastery pause and new-Evidence reactivation;
- latest Sentence correction, stale correction rejection, and repeated correction idempotency;
- Schedule-then-Session lock ordering;
- unavailable source filtering without deletion.

The local backend may be started for these tests.

### 13.3 Latest-Backup Rehearsal

Restore the latest production backup into an isolated local PostgreSQL database. Point a local backend only at that clone, record baseline counts, apply the upgrade, run representative Sentence and Reading flows using the cloned data, verify invariants, rehearse downgrade/restore, and discard the clone.

At minimum compare before/after:

- unique mode-owned Item counts;
- valid and unresolved locator counts;
- formal Rating history counts and mapping totals;
- Reading Evidence, Session, and Signal counts;
- active/paused/due counts;
- orphan Schedule and Transition counts;
- Schedule ownership counts proving exactly one Sentence or Reading owner across both Item tables;
- duplicate canonical identity counts.

Web and Mobile each require a small end-to-end formal flow. Desktop uses the Web contract and requires its relevant smoke path. No test may mutate the production database.

## 14. Implementation and Verification Status

The clean cut is implemented in three independently reviewable commits and schema revisions:

| Concern                        | Commit     | Alembic revision |
| ------------------------------ | ---------- | ---------------- |
| Shared Schedule and Transition | `7445d01e` | `c8d4f2a1e6b9`   |
| Sentence Review FSRS cutover   | `a0daf357` | `d2f7a9c4e1b6`   |
| Reading Review domain cutover  | `330965ab` | `e4b8c2d7f1a9`   |

The implementation removes the old Sentence SM-2 writer, secondary Sentence due authority, automatic Reading-to-Sentence enrollment, and legacy Reading scheduling path. Podcast deliberately remains on its existing Content Review substrate. Web and Mobile use the mode-specific APIs, while Desktop inherits the Web contract.

The formal Alembic chain was exercised on an isolated PostgreSQL 16 clone restored from a verified production backup at revision `b7e4c2d9f1a3`. Upgrade, downgrade, and repeated upgrade preserved 153 Sentence Items and 59 Reading Items, recovered the one unfinished Reading Session, created exactly one Schedule per Item, and produced no orphan, duplicate-owner, or cross-mode-owned Schedules. The migrated backend then passed authenticated Sentence and Reading API workflows against that clone.

The final verification gates passed 2,351 backend tests, the full Web and Mobile CI suites, generated-schema freshness checks, type checks, formatting checks, and the critical Playwright learning-review flow. Production deployment must remain coordinated across the backend and first-party clients because the clean cut intentionally retains no old-client compatibility layer.

## 15. Explicit Non-Goals and Deferred Work

V1 deliberately excludes:

- per-user or per-Item scheduler selection;
- user-editable FSRS parameters;
- a scheduler registry or multiple live algorithms;
- automatic FSRS parameter optimization;
- a universal Review Item table, endpoint, command, or event payload;
- a mixed cross-mode Queue, daily budget, backlog policy, or Review Day;
- event sourcing, full state snapshots, and server-side/multi-device Undo;
- offline Review outbox and conflict UX;
- Podcast enrollment, session, Rating, or scheduler migration;
- a direct Sentence Hard button;
- minute-level Learning/Relearning;
- full article/chapter snapshots;
- a long-lived legacy compatibility or dual-write layer.

A deferred feature must receive its own product semantics before being connected to Scheduling.

## 16. Acceptance Contract

The design is implemented only when all of the following are true:

1. Sentence and Reading retain separate Items, evidence, sessions, APIs, and Rating rules.
2. Every Sentence and Reading Item has exactly one current Schedule and all current due writes pass through Scheduling.
3. Both modes use the one global `fsrs-v1` runtime with no SM-2 or Content-stage writable fallback.
4. Ordinary/practice behavior cannot advance a Schedule.
5. Sentence Forgot persists Again before help; help cannot upgrade it.
6. The first qualifying Reading query enrolls one Unit due in 24 hours; later active Evidence preserves due.
7. Reading progress and Signals survive interruption; only idempotent Complete produces a Rating.
8. Reading mastery pause preserves state and new Evidence reactivates the same Item in 24 hours.
9. duplicate and concurrent requests cannot schedule twice.
10. immediate Sentence correction is client-memory-scoped and edits only the latest Transition; no general Undo state exists.
11. source parse failure preserves data, hides the Item from Queue, and emits actionable structured logs.
12. a global algorithm replacement can be performed from Rating/time history by an explicit clean-cut migration.
13. the latest production backup rehearsal passes PostgreSQL invariants and first-party workflows.
14. old writable scheduling fields, compatibility paths, and conflicting repository guidance are removed or updated in the implementation cutover.

## 17. References

- `docs/playbooks/content-review-queues.md`;
- `app/services/learning/review_scheduling_service.py`;
- `app/services/learning/review_command_service.py`;
- `app/services/learning/reading_review_service.py`;
- `alembic/versions/c8d4f2a1e6b9_add_review_scheduling_foundation.py`;
- `alembic/versions/d2f7a9c4e1b6_cut_over_sentence_review_to_fsrs.py`;
- `alembic/versions/e4b8c2d7f1a9_cut_over_reading_review_to_fsrs.py`;
- `docs/plans/2026-08-08-lexical-mastery-clean-cut-design.md`;
- `docs/plans/2026-01-03-review-system-design.md`;
- `docs/plans/2026-01-06-review-helper-design.md`;
- `docs/plans/2026-04-18-content-review-queues-design.md`;
- `docs/plans/2026-06-12-review-workspace-design.md`;
- Anki official source/manual snapshot `7cf1d298960dde8bb457d1649e0ef9832fb48116`;
- `py-fsrs` 6.3.2, MIT license.
