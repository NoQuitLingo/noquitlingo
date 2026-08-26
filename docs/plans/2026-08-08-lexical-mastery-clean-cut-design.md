# Lexical Mastery Clean-Cut Design

Status: Implemented in code on 2026-08-09; environment migration and full release acceptance are not recorded here

Date: 2026-08-08

Scope: Remove legacy Vocabulary Proficiency and Reading Sweep; establish context-first lexical item mastery boundaries

Supersedes: The Proficiency, Sweep, band inference, and Proficiency Lab directions in `docs/plans/2025-12-31-proficiency-architecture.md`

## Implementation Record

The code-level clean cut landed after this design was approved:

- Main repository cutover after rebase: `f6f2cd73fa0f79344256cf3702383b582e19ebf0` (`feat: cut over to lexical mastery`);
- Main repository projection follow-up after rebase: `23cb5ece0503498e3c2826571158c8063b9a00d4` (`fix: project wordbook highlights through mastery`);
- Main repository legacy-mastered projection fix: `2bc10d959f77c144300c0099bdd1f40909697e6e` (`fix: preserve legacy mastered highlights`);
- Sibling browser extension cutover: `d655c8778a6348823decd7c5d5009c0aa2ec3a51` (`feat: cut over to lexical mastery`).

Focused revalidation on 2026-08-09 passed 23 backend tests, 74 `@lumoralingo/api` tests, and 26 extension API tests. This is evidence for the implemented contracts, not a substitute for the full PostgreSQL migration smoke, `pnpm test:ci`, Desktop smoke, extension E2E/release checks, or per-environment migration and cache-clear records required by Sections 12 and 13.

The imperative language below remains the normative design and regression contract. Sections describing the old system are explicitly labeled as pre-cutover history.

## 1. Summary

LumoraLingo has no external users yet, so this change does not preserve compatibility semantics for the legacy Vocabulary Proficiency, nor does it build dual-writes, shadow modes, legacy client adapters, or historical data backfills.

This is a one-time clean cut:

1. Delete `WordProficiency`, `ProficiencyService`, and `/api/proficiency/*`;
2. Delete the Sweep button in Reading that bulk-marks remaining highlighted words as mastered, along with all related frontend and backend logic;
3. Stop persisting or inferring the `new/learning/unseen/mastered` vocabulary lifecycle;
4. Keep only the "Mark Known" facts that users explicitly perform one by one;
5. Word lookups, difficult-word clicks, etc., continue to serve as sourced context learning evidence;
6. This change does not refactor Add to Review or unify the Review domain; already-wired legacy `learning` actions are temporarily mapped to clearing the mastery override, and unwired or no-op entry points are not completed in this change;
7. Mark Known no longer physically deletes sentence review records from the vocabulary module; target filtering and queue membership are decided by Sentence Review's own projection rules;
8. Web, Mobile, Desktop, and the browser extension perform the clean cut in the same switch window without legacy client compatibility.

The goal is not to rename the old tables, but to fully remove the distorted domain concept of "automatic vocabulary proficiency".

## 2. Confirmed Product Decisions

| Decision                                                   | Conclusion                                                                                                               |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Keep automatic proficiency inference?                      | No                                                                                                                       |
| Keep `difficulty_score`, HUH/CONTINUE counts?              | No                                                                                                                       |
| Keep global `learning/new/unseen` state?                   | No                                                                                                                       |
| Keep global Mark Known?                                    | Yes, and it represents only explicit user mastery                                                                        |
| Who decides item type?                                     | Server derives it automatically after canonicalization; clients do not submit `item_type`                                |
| Keep Reading Sweep?                                        | No; the client button and the backend capability are deleted together                                                    |
| Keep band-based mastery recommendations?                   | No                                                                                                                       |
| Keep Proficiency Lab?                                      | No                                                                                                                       |
| How does Sentence Review record enrollment source?         | Mergeable `enrollment_reasons`; no single-value trigger                                                                  |
| Refactor Add to Review / Review Enrollment in this change? | No; keep the current product surface; already-wired legacy `learning` actions are temporarily mapped to `mastered=false` |
| How does the browser extension switch?                     | Upgrade mastery, highlight v2, cache, and tests in the same window as the backend and other clients; no v1 compatibility |
| Compatible with `/api/proficiency/*`?                      | No; all first-party clients and the extension switch at the same time                                                    |
| Backfill `word_proficiency` data?                          | Yes for rows the old product exposed as `mastered`; canonicalize and preserve them as explicit exclusions                |
| Strict last-write-wins for concurrent mark/unmark?         | Not defined or accepted in this change; only ordinary request idempotency and unique constraints are required            |
| Event sourcing?                                            | Not introduced                                                                                                           |

"One-time" here means one product switch and one release, not cramming every change into a single unreviewable commit. The implementation was split into domain-focused commits; the remaining environment switch and release gates must still pass wherever this migration is applied.

## 3. Unified Terminology

### 3.1 Lexical Item

A word or phrase that has been uniformly canonicalized server-side:

- `word`: a single token in the canonical text with no spaces;
- `phrase`: a phrase, collocation, or multi-word expression in the canonical text containing spaces.

`item_type` is an identity component derived by the server from the canonical text, not an independently selectable state on the client.

### 3.2 Context Evidence

A fact showing that a user needs to keep studying a lexical item in original content, for example:

- Word lookups in Reading, PDF, and Comic;
- Difficult word or phrase clicks in Sentence Study;
- Word lookups with time positions in Podcast and Audiobook;
- unknown-word actions with page context in the extension;
- active targets in review objects.

Evidence must preserve `source_type`, `source_id`, sentence index, and chapter or audio locator wherever possible. Evidence is not scheduling state.

### 3.3 Explicit Mastery

An account-level override rule formed when the user actively performs Mark Known:

> The lexical item no longer appears in global learning highlights or unfamiliar outputs.

It is not an ability level inferred from behavior by the system.

### 3.4 Review Enrollment

A sentence, article, or audio context truly entering a review plan. Each domain stores its own locator, due, and status; it is not replaced by a lexical mastery table.

This clean cut did not redesign or complete Review Enrollment. Sentence, Reading, and Podcast intentionally kept their own domain logic during the lexical cutover. The later product and scheduling contract is defined in `docs/plans/2026-08-09-mode-owned-context-review-design.md`; its Sentence and Reading implementation has since landed, while Podcast remains on the legacy substrate pending a separate domain design. Background:

- `docs/plans/2026-01-03-review-system-design.md`;
- `docs/plans/2026-04-18-content-review-queues-design.md`;
- `docs/plans/2026-06-12-review-workspace-design.md`;
- `docs/plans/2026-08-09-mode-owned-context-review-design.md`.

This change's implemented Sentence Review modifications remain limited to recording mergeable enrollment reasons, computing effective targets from Explicit Mastery, and stopping vocabulary commands from deleting Review data. The lexical cutover itself did not modify SM-2 math, due progression, complete/undo semantics, Reading/Podcast Content Review contracts, or Review Workspace navigation. Sentence and Reading were subsequently migrated by the mode-owned Review work; Podcast remains unchanged.

## 4. Target Domain Boundaries

```text
Lookup / difficult-word click / extension unknown
  -> Context Evidence
  -> unfamiliar aggregation and Weak Points
  -> cross-material learning highlights

Mark Known
  -> Explicit Mastery
  -> excluded from unfamiliar and Wordbook highlight projections

Currently wired Add to Review / Mark Learning
  -> temporarily executes mastered=false
  -> only clears the Explicit Mastery override
  -> does not claim to create Review Enrollment

Future unified Review refactor
  -> real Review Enrollment for Sentence / Article / Podcast and other domains
  -> stores original context locators, targets/signals, and due
```

Target aggregation relationships:

```text
unfamiliar candidates
  = vocabulary lookup evidence
  + sentence-study evidence
  + active review targets

visible unfamiliar
  = unfamiliar candidates - explicit mastery

visible wordbook highlights
  = active wordbook candidates - explicit mastery - visible unfamiliar
```

`Explicit Mastery` only overrides display and candidate eligibility; it does not delete historical context evidence.

## 5. Data Model

### 5.1 New Table

New table `user_mastered_lexical_items`:

| Column           | Meaning                                     |
| ---------------- | ------------------------------------------- |
| `id`             | Primary key                                 |
| `user_id`        | Account identity                            |
| `item_type`      | `word` or `phrase`                          |
| `canonical_text` | The canonicalized item text                 |
| `created_at`     | First explicit mastery time, UTC-aware      |
| `updated_at`     | Most recent re-confirmation time, UTC-aware |

Constraints:

```text
UNIQUE (user_id, item_type, canonical_text)
CHECK item_type IN ('word', 'phrase')
```

Canonicalization is handled uniformly by a shared backend lexical-item module, suggested at `app/services/learning/lexical_item.py`. The fixed rules are:

1. Unicode NFKC;
2. Normalize curly quotes `‘` and `’` to ASCII `'`;
3. Trim leading/trailing whitespace and collapse consecutive Unicode whitespace into one ASCII space;
4. Unify case using Unicode `casefold()`;
5. Derive `phrase` when the canonical text contains spaces, otherwise `word`;
6. Reject empty canonical text with HTTP 422; never create an empty identity.

Mastery writes, context evidence aggregation, review target filtering, and Wordbook and various highlight projections must all call the same module. Clients may perform optimistic canonicalization for immediate UI only, but the `canonical_text` and `item_type` in server responses are authoritative.

### 5.2 Fields That Do Not Enter the New Table

All of the following fields are deleted without migration:

- `exposure_count`;
- `huh_count`;
- `continue_count`;
- `difficulty_score`;
- `status`;
- `first_seen_at`;
- `last_seen_at`.

First/last context occurrence times come from factual evidence tables and are no longer mixed into the mastery override.

### 5.3 ORM Ownership

The new model belongs to the learning/vocabulary domain and no longer lives in `app/models/voice/voice_orm.py`.

Implemented location:

```text
app/models/learning/lexical_mastery_orm.py
app/models/learning/lexical_mastery_schemas.py
```

## 6. API Contract

### 6.1 Single-Item Set

```http
PUT /api/vocabulary/mastery
```

Request:

```json
{
  "text": "figure out",
  "mastered": true
}
```

Semantics:

- `mastered=true`: idempotent upsert using the unique constraint;
- `mastered=false`: idempotent deletion of the mastery override;
- the server performs canonicalization and derives `item_type` automatically from the canonical text;
- clients must not submit or persist their own `item_type` judgment;
- repeated requests from the same user must not produce duplicate records;
- writes use a request-scoped `AsyncSession`;
- after commit, vocab, review, content, and highlight cache versions are invalidated uniformly.

Response:

```json
{
  "canonical_text": "figure out",
  "item_type": "phrase",
  "mastered": true
}
```

### 6.2 Explicitly No Batch Endpoints

This change does not provide:

- `/api/proficiency/sweep`;
- a mastery batch endpoint;
- band inference;
- "ignored means mastered" inference;
- one-click marking of all remaining words in the current article as mastered.

Users can only perform Mark Known explicitly, one item at a time.

### 6.3 Temporary Handling of Add to Review / Mark Learning in This Phase

This change does not expand the lexical mastery clean cut into a unified Review refactor. The handling rules are:

- Add to Review, Mark Learning, or Keep Learning paths that actually called the old `status=learning` action switch to calling the typed mastery client's `mastered=false`;
- that action only clears the account-level mastery override; it does not create or update `ReviewItem`, Content Review item/session/signal, or any new global `learning` state;
- it relies on pre-existing lookup, Sentence Study, Wordbook, or review-target evidence to put the item back into the corresponding projection; without existing evidence, executing `mastered=false` alone does not conjure an unfamiliar candidate;
- entry points that currently have no handler, pass an empty function, or are not wired up do not gain Review behavior in this change;
- existing real Sentence, Article, and Podcast Review paths keep their domain semantics and scheduling behavior; Sentence create only adds the reason metadata described in 6.4;
- the extension's `OWH_ADD_UNKNOWN_WORD` continues to persist web-context evidence; the extension's existing Mark Learning is temporarily mapped to `mastered=false`.

This is deliberately accepted temporary product debt. Unifying UI copy with real Review Enrollment is handled by the later Review refactor; neither this design nor its tests may claim that this temporary action has "joined the review queue".

### 6.4 Minimal Reason Contract Change for Sentence Review

To make different enrollment sources for the same sentence mergeable, the existing `POST /api/review/create` request gains a required field:

```json
{
  "source_id": "epub:book.epub:3",
  "sentence_index": 12,
  "sentence_text": "I finally figured it out.",
  "highlighted_items": ["figure out"],
  "difficulty_type": "vocabulary",
  "enrollment_reason": "lookup"
}
```

The public route accepts `lookup | explicit_sentence`. Automatic lookup-based enrollment from Reading/Mobile must send `lookup`; existing entry points that explicitly invoke sentence-level Review commands send `explicit_sentence`. `sentence_unclear` is produced internally by the Sentence Study service from recorded commands, and `legacy` is only used for migration.

This field has no compatible default; all first-party callers, test fixtures, and Desktop local mutation contracts must be updated in the same window. The server must not guess the reason from `difficulty_type`, the presence of `highlighted_items`, or source type. This change only adds enrollment source metadata; it does not change the existing scheduling algorithm.

## 7. New Boundary Between Mark Known and Review

### 7.1 Pre-Cutover Couplings Removed

Before the cutover, `/api/proficiency/word` scanned `ReviewItem.highlighted_items`, deleted mastered tokens, and physically deleted the entire `ReviewItem` when the list became empty.

That behavior let the vocabulary module overreach and change sentence scheduling and history, which violated the context-first boundary. The current runtime uses the projection rules below instead.

### 7.2 New Rules

Mark Known only modifies `user_mastered_lexical_items`. It does not directly update or delete `ReviewItem`, `ReviewLog`, Content Review sessions, or historical lookup evidence.

The Sentence Review domain computes everything itself using the shared lexical-item identity:

```text
mastered_lexical_item_keys
  = {(item_type, canonical_text), ...}

effective_targets
  = canonical(stored highlighted_items)
  - mastered_lexical_item_keys

persistent_reasons
  = {sentence_unclear, explicit_sentence, legacy}

queue_eligible
  = effective_targets is non-empty
  OR enrollment_reasons intersects persistent_reasons
```

Projection rules:

- automatic enrollments with only a `lookup` reason and empty `effective_targets` are hidden from the user-visible Review projection, but not physically deleted;
- as long as a `sentence_unclear`, `explicit_sentence`, or `legacy` reason exists, keep reviewing the original sentence even if all of its items are mastered;
- grammar, meaning, and other difficulty types remain stored in `difficulty_type`, and their persistent-keeping rationale is expressed via `sentence_unclear`;
- `/api/review/queue`, `/random`, user-visible due/total statistics, and Review Workspace counts must apply `queue_eligible` before limit/count; they must not truncate first and filter afterwards;
- client-facing `ReviewQueueItem.highlighted_items` uses `effective_targets`; stored targets in the ORM and historical/debug data keep their original values;
- active review targets in unfamiliar aggregation also use only `effective_targets`, preventing mastered targets from re-entering unfamiliar via Review;
- after un-mastering, items that still have stored targets can re-enter highlights and the corresponding queue projection;
- `ReviewLog` is never deleted because of Mark Known.

To avoid losing reasons when the same sentence is enrolled multiple times from different sources, `ReviewItem` gains a non-null `enrollment_reasons` JSON array instead of a single `enrollment_trigger`. The first allowed values:

```text
lookup
sentence_unclear
explicit_sentence
legacy
```

Merging is set union; no new enrollment may overwrite existing reasons. On persistence, write the new list back in the fixed order above to avoid unstable JSON ordering and cache/revision churn. Current write mappings:

- `POST /api/review/create`: merge the explicitly provided `lookup` or `explicit_sentence`;
- Sentence Study `initial_response=unclear`: merge `sentence_unclear`; if there are also word/phrase clicks, also merge `lookup`;
- Sentence Study `initial_response=clear` with word/phrase clicks: merge `lookup`;
- legacy rows whose source cannot be reliably determined before migration: `legacy`.

Even if an existing ReviewItem gains no new targets, the new reason must still be merged, committed, and trigger review/vocab cache invalidation. The extension does not create new ReviewItems in this change, so it produces no `plugin_context` reason. If the future unified Review refactor needs new reasons, it must add them in its own design rather than reserving values with no production semantics.

`docs/playbooks/unified-unfamiliar-highlights.md` was updated before the code cutover. Its current contract requires in-domain filtering/hiding rather than cross-domain physical deletion; future changes must not restore the superseded cleanup behavior.

## 8. Weak Points and Difficulty Cleanup

`difficulty_score` came from the legacy HUH/CONTINUE ratio; the database column is Integer while the code uses it as a decimal. It is no longer a trustworthy product metric.

This change deletes in one pass:

- `UnfamiliarItem.difficulty_score`;
- `UnfamiliarItem.proficiency_status`;
- `UnfamiliarItem.exposure_count`;
- `UnfamiliarItem.huh_count`;
- Weak Points' `difficulty` sorting;
- the difficulty display in Web/Mobile Weak Points;
- the `words_to_review` in the Sentence Study profile based on `WordProficiency`;
- the profile recommendation branch generated from difficult-word counts.

Weak Points v1 keeps only factual sorting:

- recent;
- encounter count.

If a weakness score is needed in the future, it should be designed separately on explicit, explainable context behavior and must not resurrect the legacy proficiency ratios.

## 9. Full Sweep Removal Scope

Pre-cutover behavior: Sweep was the "Mark Remaining as Known" button in the Web Reading desktop toolbar. It computed "all highlighted words in the current article minus the words already looked up in this session", marked the rest as mastered in one pass through `/api/proficiency/sweep`, and could then show unfinished band-based mastery recommendations. No Mobile or extension product entry point existed.

The cutover removed that interaction and provides no alternative bulk-mastery entry point.

### 9.1 Backend

Delete:

- `SweepPayload`;
- `/api/proficiency/sweep`;
- `ProficiencyService.process_sweep()`;
- `_process_sweep_batch()`;
- `analyze_bands()`;
- `tests/test_sweep_inference.py`;
- the sweep cases in proficiency router tests.

### 9.2 Web Reading

From `apps/web/src/components/reading/ReadingMode.tsx` delete:

- `executeSweep`;
- `handleSweep`;
- inspected/swept word set state that exists only to serve Sweep;
- the Sweep confirmation dialog;
- the Expert Detected / Master Bands unfinished dialogs;
- the `onSweep` prop passed to `ReaderView`.

From `apps/web/src/components/reading/ReaderView.tsx` delete:

- the `onSweep` prop;
- the "Mark Remaining as Known"/"Sweep" button;
- icon imports used only by that button.

Also delete:

- the special invalidation logic for `/api/proficiency/sweep` in `apps/web/src/api/client.ts`;
- the corresponding API client tests;
- the generated OpenAPI type declarations produced by the removed endpoints.

### 9.3 Shared Packages

Delete:

- `proficiencyApi.sweep()`;
- `useLearningIntegration.sweepAsKnown`;
- if `useLearningIntegration` still has no production callers and keeps referencing a non-existent API, delete the whole hook and its export instead of leaving a shell.

### 9.4 Mobile, Desktop, and Extension

No Sweep product entry points were found in Mobile, Desktop, or the extension; no replacement entry points are added.

Desktop reuses Web, so it synchronizes naturally once the Web button is deleted. The extension keeps per-word Mark Known and does not gain bulk mastery.

## 10. Full Legacy Proficiency Retirement Scope

### 10.1 Backend Components Deleted

- `app/api/routers/learning/proficiency.py`;
- `app/services/learning/proficiency_service.py`;
- the `WordProficiency` ORM and its re-export in `app/models/orm/__init__.py`;
- proficiency router/service/sweep tests;
- the deprecated `/api/voice-practice/difficult-words`;
- `record_interaction()` calls in Voice Practice;
- per-word `WordProficiency` writes in Sentence Study diagnosis;
- `WordProficiency` queries in the Sentence Study profile.

If Voice HUH/CONTINUE still needs analysis, it may only be written to `user_action_events` or dedicated factual logs; it must not change mastery.

### 10.2 Backend Reads Replaced

The following reads switch from `WordProficiency.status == 'mastered'` to querying `user_mastered_lexical_items`:

- `app/services/learning/highlight_state_service.py`;
- `app/services/learning/unfamiliar_items_pipeline.py`;
- `app/services/content/core/content_bundle_overlay_service.py`;
- `app/services/learning/review_command_service.py`;
- `app/services/learning/word_list_service.py`;
- `app/api/routers/learning/vocabulary.py`.

`WordProficiency` is no longer an unfamiliar candidate source. Only context evidence and review targets can put an item into the unfamiliar pool.

### 10.3 Client Replacements

A typed mastery client is provided uniformly in `@lumoralingo/api`; no client may continue to hand-build `/api/proficiency/word` calls.

Main surfaces to replace:

- Web Reading, Sentence Study, Podcast, Audiobook, PDF, Comic;
- Mobile Reading, Sentence Study, Podcast, Audiobook, Visual Reading;
- the browser extension's Mark Known / Mark Learning controller;
- the Web learning-state adapter and the sentence-study API wrapper.

Legacy actions are replaced per the temporary contract confirmed in this design:

- Mark Known: call `mastered=true`;
- Unmark Known: call `mastered=false`, which only clears the global mastery override;
- wired Mark Learning / Keep Learning / Add to Review: temporarily call `mastered=false`; they create no new evidence and do not claim Review Enrollment;
- Add to Review surfaces that are currently unwired or pass empty handlers: keep as-is; no Review behavior is added in this change;
- existing real Sentence, Article, and Podcast Review commands: keep their business semantics; Sentence create callers only add the required reason metadata.

The extension continues to persist web-context evidence via `OWH_ADD_UNKNOWN_WORD`; the extension's existing Mark Learning message switches to calling the new mastery endpoint with `mastered=false`. No new global `learning` state may remain, and the temporary mapping must not be described as already entering the review queue.

## 11. Database and Switch Strategy

### 11.1 Alembic

Add one destructive Alembic migration:

1. Create `user_mastered_lexical_items`;
2. Create the unique constraint and user-query index;
3. Add a non-null `enrollment_reasons` JSON column to `review_items`, writing `["legacy"]` for pre-migration rows;
4. Canonicalize and copy product-visible `word_proficiency.status = 'mastered'` rows into `user_mastered_lexical_items`;
5. Drop `word_proficiency`;
6. Do not modify migrations older than this clean-cut revision.

New UTC instant columns use `TIMESTAMP(timezone=True)` and the project's datetime helpers. New non-null columns follow existing migration rules: provide a safe server default during the migration phase, then remove the now-unneeded temporary default after legacy rows are updated.

### 11.2 Preserve Product-visible Legacy Mastery

Canonicalize and migrate every legacy `word_proficiency` row whose final status is `mastered`. The old source did not distinguish explicit Mark Known, Sweep, and automatic inference reliably, but users and all clients already observed the final `mastered` projection as a highlight exclusion. Preserving that visible invariant is safer than silently reclassifying known terms as unfamiliar after the first v2 refresh.

Deduplicate by `(user_id, item_type, canonical_text)`, preserve the available first/last timestamps, and ignore `new` or `learning` rows. Before production rollout, rehearse the complete migration on a recent production backup and compare mastered/unfamiliar counts plus representative identities through `GET /api/learning/highlight-state`. Existing environments that applied the original no-backfill form require an explicit, backup-based recovery before verification.

### 11.3 Review Data

Legacy Mark Known may have already physically deleted some `ReviewItem`s; they cannot be reliably reconstructed. This change does not fabricate recovery data.

ReviewItems that survive migration get the `legacy` reason and are handled by the "keep even without targets" rule so local legacy data is not accidentally hidden. Since the product has no external users, shared test/pre-release environments should still reset existing sentence review items/logs after backing up diagnostic data to obtain a clean baseline; that reset is an explicit environment operation and is not written into an Alembic migration executed unconditionally in every environment.

### 11.4 Highlight Schema v2 and Client Cache

v2 keeps the wire shape of entries but switches the mastery authority and canonical identity:

```json
{
  "schema_version": 2,
  "revision": "v2:...",
  "generated_at": "2026-08-08T00:00:00Z",
  "wordbook": { "words": [], "phrases": [] },
  "unfamiliar": { "words": [], "phrases": [] },
  "mastered": { "words": [], "phrases": [] }
}
```

Here `mastered` comes only from `user_mastered_lexical_items`, and all three entry groups use the shared server-side canonicalization. `revision`/ETag must carry a v2 namespace so a stale ETag cannot return 304 and keep reusing a v1 snapshot.

Cache switch requirements:

- Web local keys move from `highlight-state-v1:*` to v2; the in-memory cache and the local-wordbook fallback also use `schema_version=2`;
- Mobile scoped keys move from `highlight-state-v1` to v2, and the no-cache fallback is updated;
- the extension parser accepts only v2, switches `lumoraHighlightCache` to a new v2 storage key, and explicitly deletes or ignores the old key; v1 snapshots must not serve as stale fallbacks;
- for `mastered=false`, the extension may only optimistically remove the mastered override; it must not artificially insert unfamiliar entries into the persisted highlight cache; the refreshed server-side v2 snapshot is the final authority;
- Web/Mobile/extension mock backends, contract fixtures, unit tests, and E2E fixtures return v2 in sync.

All clients, backend, and the extension update in the same switch window; new-client-with-old-backend and old-client-with-new-backend combinations are not supported, and v1 parser compatibility is not kept.

## 12. Implementation Order

Phases A through C below record the completed source-level cutover represented by the implementation commits above. Phase D remains an environment-specific release checklist: source history alone does not prove that every database was migrated, every v1 cache was cleared, or every full cross-client gate ran.

### Phase A: Contracts First

1. Update `docs/playbooks/unified-unfamiliar-highlights.md`;
2. Mark the legacy proficiency architecture as superseded;
3. Update the Vocabulary proficiency wording in the Anki/review comparison report and note that the Add to Review unified refactor is deferred;
4. Fix the new terminology: Context Evidence, Explicit Mastery, Review Enrollment;
5. Fix the shared lexical-item canonicalization and server-side type derivation rules.

### Phase B: Database and Backend

1. Add the lexical-item canonicalization module, plus the mastery ORM, schema, service, router, and migration;
2. Add sequential idempotent mark/unmark, type derivation, and canonicalization tests; no concurrent winner semantics in this change;
3. Replace highlight, unfamiliar, overlay, review, word-list, and vocabulary reads;
4. Add the required `enrollment_reason` to `POST /api/review/create`, and update Sentence Study reason generation, the merge service, and all user-facing Review projections;
5. Delete legacy proficiency, Sweep, difficulty, and Voice/Sentence Study proficiency writes;
6. Move highlight response, revision/ETag namespace, and fallbacks to v2;
7. Regenerate the OpenAPI schema.

### Phase C: First-Party Clients and Extension

1. Provide a typed mastery client in `@lumoralingo/api` that accepts only `{ text, mastered }`, and update `reviewApi.create`'s required reason type;
2. Update Web Mark Known/Unmark Known and the currently wired legacy learning actions; explicitly choose a reason for every existing `/api/review/create` call; do not add behavior to inert/no-op Add to Review buttons;
3. Fully delete the Reading Sweep UI and logic;
4. Update Mobile's corresponding wired paths, Review create reasons, and Weak Points; do not add Review behavior to current empty handlers;
5. Update Desktop's shared Web contracts and local mutation fixtures;
6. In `../lumoralingo-chrome-extension`, replace in sync the proficiency client, the Mark Known/Mark Learning controller, the highlight schema v2 parser/storage, the mock backend, and tests, and remove the persistent optimistic unfamiliar injection from Mark Learning;
7. Delete unused shared hooks, legacy adapters, and legacy endpoint special invalidation logic.

### Phase D: Switch and Cleanup

1. Stop the legacy dev/pre-release backend;
2. Back up diagnostic data worth keeping;
3. Run the Alembic migration;
4. Decide per environment whether to reset sentence review data;
5. Deploy all new clients and the extension;
6. Clear v1 highlight cache in Web, Mobile, and the extension;
7. Perform cross-client acceptance;
8. Confirm production code has no residual legacy symbols/endpoints.

## 13. Test and Acceptance Matrix

### 13.1 Mastery

1. Repeated Mark Known from the same user produces exactly one record;
2. Two users marking the same item do not affect each other;
3. The server derives `word` for single words and `phrase` for multi-word expressions containing spaces;
4. Unicode NFKC, curly quotes, case, and whitespace variants land on the same canonical item;
5. Whitespace-only input is rejected with 422 after canonicalization;
6. Retrying `mastered=false` stays idempotent;
7. Client requests do not include `item_type`, and responses return the server-derived result;
8. After a write, highlight/vocab/review/content caches are all invalidated.

This change does not define winner semantics for concurrent mark/unmark, and strict last-write-wins is not an acceptance item.

### 13.2 Highlights and Weak Points

1. After a lookup in any material, other materials can show the global unfamiliar highlight;
2. After Mark Known, the item no longer appears in Web, Mobile, Podcast, Audiobook, PDF, Comic, or extension snapshots;
3. After un-marking, items with context evidence or Wordbook provenance reappear;
4. Mastered items do not appear in `/api/vocabulary/unfamiliar-items`;
5. Weak Points only support recent/count and no longer return or display proficiency difficulty;
6. Source provenance and context locators are not lost due to mastery filtering.

### 13.3 Review Boundaries and Temporary Learning Mapping

1. `POST /api/review/create` returns 422 when `enrollment_reason` is missing or invalid; all existing callers explicitly send the correct reason;
2. Mark Known only writes mastery and does not physically modify or delete `ReviewItem` or `ReviewLog`;
3. Mastered targets are not re-inserted by new enrollments;
4. Items with only a `lookup` reason do not enter queue, random, or user-visible stats/workspace projections when all targets are mastered;
5. Items containing a `sentence_unclear`, `explicit_sentence`, or `legacy` reason are not hidden or deleted because targets are mastered;
6. When the same sentence is enrolled from multiple entry points, `enrollment_reasons` merges as a set union, persists in fixed order, and is independent of call order; a new reason is saved even when there are no new targets;
7. Sentence Study unclear plus clicks records both `sentence_unclear` and `lookup`; clear plus clicks records only `lookup`;
8. Review API `highlighted_items` and unfamiliar active-review aggregation expose only `effective_targets`; stored values stay unchanged; limit/count is computed after projection filtering;
9. After un-mastering, items that still have stored targets can re-enter projections;
10. Wired legacy Add to Review / Mark Learning actions call `mastered=false` and write no global `learning` state;
11. That temporary action creates no Review objects; tests, logs, and docs must not claim Review Enrollment is complete;
12. Current inert/no-op Add to Review surfaces do not gain new behavior from this change; existing Sentence, Article, and Podcast Review scheduling, complete, and undo semantics do not regress.

### 13.4 Sweep Removal

1. Web Reading no longer shows Sweep/"Mark Remaining as Known";
2. No Sweep confirmation dialog or Expert Detected copy exists;
3. OpenAPI no longer exposes `/api/proficiency/sweep`;
4. `@lumoralingo/api` and shared hooks no longer expose sweep;
5. Mobile, Desktop, and the extension have no bulk-mastery replacement entry points.

### 13.5 Extension Same-Window Switch

1. Extension Mark Known calls the new mastery endpoint with `mastered=true`;
2. Extension Mark Learning temporarily calls `mastered=false`;
3. `OWH_ADD_UNKNOWN_WORD` continues to persist web-context evidence;
4. Mark Learning no longer fakes unfamiliar entries into the persisted cache or responses; the server snapshot after a successful refresh decides final highlights;
5. The extension parser accepts only highlight schema v2, uses the v2 storage key, and legacy v1 cache/ETags do not serve as stale fallbacks;
6. The mock backend, contract fixtures, unit/E2E tests, and the real backend agree on the new contract.

### 13.6 Static Cleanup Gate

The following must no longer appear in production code:

```text
WordProficiency
ProficiencyService
/api/proficiency
process_sweep
analyze_bands
sweepAsKnown
onSweep
difficulty_score (only in the legacy proficiency sense)
```

Historical Alembic migrations and documents marked superseded may keep the old terms to explain history.

### 13.7 Run Gate

At minimum, run:

- backend focused unit tests;
- PostgreSQL migration smoke plus unique-constraint/upsert verification;
- the backend fast gate;
- `@lumoralingo/api` tests and typecheck;
- Web/Mobile focused behavior tests;
- `pnpm test:ci`;
- Desktop smoke (the shared Web API changed);
- extension repository unit, provider, E2E, and release checks matching this contract.

## 14. Risks and Controls

| Risk                                                           | Control                                                                                                                                                |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Legacy mastered data loss                                      | No external users; explicit decision not to backfill; diagnostic export only before the switch                                                         |
| Legacy clients keep calling deleted endpoints                  | All first-party clients and the extension switch in the same window; no compatibility provided                                                         |
| v1 local cache keeps hiding items                              | Web, Mobile, and the extension uniformly upgrade schema/cache namespace to v2                                                                          |
| Canonicalization drift across sources                          | The shared server-side lexical-item module is the only identity rule; client `item_type` never enters requests                                         |
| Review callers mislabel enrollment source                      | `enrollment_reason` is required and enum-constrained; per-caller behavior tests cover lookup and explicit paths                                        |
| Mark Known changes Review behavior                             | The playbook was updated before cutover; preserve `enrollment_reasons`, effective targets, and domain-level tests                                      |
| SQLite masks PostgreSQL constraint problems                    | Migration, unique constraints, and upsert get at least focused smoke tests on PostgreSQL; no concurrent winner semantics accepted in this change       |
| Add to Review copy temporarily inconsistent with real behavior | Explicitly recorded as temporary debt until the unified Review refactor; only wired legacy actions are migrated, no new behavior, no enrollment claims |
| Weak Points lose information after difficulty removal          | v1 keeps only factual recent/count; explainable metrics are designed separately later                                                                  |
| Changes span the main repo and the extension repo              | Use the same contract fixtures; run both repos' gates in the same switch window; no v1 compatibility                                                   |

## 15. Non-Goals

This change does not:

- unify/refactor Sentence, Article, and Podcast Review;
- create new Review Enrollment for Audiobook, PDF, Comic, or the extension;
- fix or redesign all Add to Review UI/copy;
- strict concurrent last-write-wins;
- Anki-like Learning/Relearning state machines;
- FSRS;
- a generic Learning Command API;
- vocabulary ability levels or CEFR inference;
- a new weakness score algorithm;
- bulk Mark Known;
- Proficiency Lab;
- event sourcing;
- user-configurable global highlight toggles.

## 16. Definition of Done

The current source satisfies the structural code-level conditions below. Full release acceptance remains pending until the Section 12 Phase D operations and the complete Section 13.7 run gate are recorded for the target environment:

- `word_proficiency` is removed from the current schema;
- `user_mastered_lexical_items` is the sole mastery authority;
- server-side canonicalization and `item_type` derivation are the shared rules for all mastery/filter projections;
- all Mark Known/Unmark Known surfaces use the same typed API;
- every existing `POST /api/review/create` call explicitly sends the correct `enrollment_reason`, and reasons for the same sentence are mergeable;
- wired legacy Add to Review / Mark Learning paths no longer write `learning` state but temporarily call `mastered=false`;
- current inert/no-op Add to Review surfaces were not mistakenly extended into pseudo-Review;
- the Reading Sweep frontend, backend, and UI are fully deleted;
- legacy Voice/Sentence Study inference no longer writes mastery;
- unfamiliar and highlights are projected only from context evidence, Wordbook, review targets, and explicit mastery;
- `ReviewItem.enrollment_reasons` is mergeable, and Mark Known no longer physically deletes cross-domain history;
- Sentence Review's queue/random/stats/workspace and unfamiliar active targets use the same effective-target projection, while SM-2, complete/undo, and Content Review logic were not refactored;
- Weak Points no longer depend on legacy proficiency difficulty;
- Web, Mobile, Desktop, and the extension use highlight schema/cache v2; focused verification has passed, while the full release gate remains external evidence;
- the playbook, the legacy design status, and the review comparison report agree with the new boundaries.
