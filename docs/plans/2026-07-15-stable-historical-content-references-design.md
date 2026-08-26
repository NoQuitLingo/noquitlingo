# Stable Historical EPUB References - Minimal Design

**Date:** 2026-07-15

**Status:** Implemented and verified locally; target-environment rollout pending

**Scope:** Preserve EPUB historical provenance and make the existing
current-book vocabulary query work across EPUB unit-model versions without
introducing a new persistence framework.

## Related Documents And Authority

- `docs/playbooks/content-protocol-epub.md` remains the authority for current
  EPUB unit identity, aliases, and current-state reference migration.
- `docs/playbooks/analytics-tracking.md` remains the authority for analytics
  event ingestion and query behavior.
- `docs/plans/2026-07-15-epub-unit-reference-migration-cleanup.md` records the
  completed one-time Review recovery cleanup. This design must not recreate
  that recovery island.

This document defines the implemented contract. It does not claim that rollout
or the target-environment audit is complete.

## Decision Summary

Keep three concepts separate:

1. **Recorded Content Reference:** the exact `source_id` or `content_id`
   supplied when a historical fact was created.
2. **Current Canonical Target:** the active unit resolved for a current
   operation such as access validation, progress, or resume.
3. **EPUB Artifact Identity:** the containing EPUB artifact identity embedded
   in a trustworthy unit id.

Implement only the current consumers:

- preserve the requested EPUB id in new Activity history;
- derive artifact identity on read for current-book vocabulary queries;
- include recorded source identity in vocabulary duplicate suppression;
- resolve retained aliases transitively because the pre-implementation audit
  found real inactive-target chains.

Do not add a persisted `content_item_key`, `content_scope`, historical locator,
new indexes, or a generic content-reference module in this phase.

## Problem

An EPUB unit source id such as `epub:{artifact_id}@u4:{unit_index}` identifies a
logical unit produced by one parser unit model. Split, merge, insert, delete,
and reorder changes can produce different unit ids in a later model.

The same identifier currently serves two lifecycle categories:

- current state, which must migrate to the active unit model;
- historical provenance, which should retain what was recorded at the time.

Current-state migration is already owned by
`migrate_epub_unit_references_or_raise`. This design addresses three concrete
historical defects outside that inventory.

### Activity Loses The Requested Reference

`record_content_activity` currently resolves the request to a canonical unit
and writes that canonical id into `content_activity_daily`. A delayed old-client
flush can therefore be attributed to a newer default alias target even when the
server cannot know which side of a split contained the activity.

### Current-Book Vocabulary Is Version-Specific

`vocabulary_usage_pipeline` currently compares source-id prefixes that include
the `@uN` unit-model marker. Rows for the same artifact under v2 and v4 do not
match. Both `VocabLearningLog` and `SentenceLearningRecord` participate in this
query.

### Vocabulary Duplicate Suppression Drops Provenance

The primary vocabulary writer suppresses a recent duplicate by user, word, and
sentence without including the recorded source. The same word and sentence in
two books can therefore collapse into one row. The query also assumes at most
one match without ordering and limiting the result.

## Domain Model

### Recorded Content Reference

The recorded reference is the exact identifier supplied by the fact-producing
command. Existing columns retain this role:

- `content_activity_daily.source_id`
- `vocab_learning_logs.source_id`
- `sentence_learning_records.source_id`
- `user_action_events.content_id`

Parser model upgrades never bulk-rewrite these historical values. This rule
applies to the reference, not to the entire row: Activity remains an aggregate,
Vocabulary supports explicit deletion, and Sentence Learning contains mutable
learning state.

### Current Canonical Target

Current operations continue to use their existing provider-specific resolvers.
Activity and progress use `resolve_content_unit_progress_metadata`, including
its access checks, canonical anchor, progress metadata, and strict failure
contract.

The canonical target is operation-local. It is not written over the recorded
reference merely because it is current.

### EPUB Artifact Identity

The current provider derives the EPUB artifact id from the EPUB file bytes. It
is stable across parser unit-model changes for the same artifact, but not across
repacking, reconversion, or file replacement.

The product treats a changed artifact id as a new content item. It does not
automatically combine history across artifacts, even when a human considers
them the same book. Logical work and edition identity are outside this design.

For query-time comparison, the namespaced derived key is:

```text
epub:{artifact_id}
```

This phase computes that value when needed. It does not persist a
`content_item_key` column.

## Why The Key Is Not Persisted Yet

For trustworthy EPUB unit ids, artifact identity is derivable from the recorded
reference:

```text
epub:abc123@u4:12 -> epub:abc123
```

Only the current-book vocabulary query needs that comparison today. Activity
queries currently aggregate total time, days, words, and distinct unit ids;
Analytics has no item-filtered or item-grouped query.

Persisting the same derived value in four tables would require an Alembic
migration, multiple writers, backfill policy, null semantics, indexes, and
mixed-version rollout behavior before there is a second consumer. The original
recorded references remain available, so deferring materialization loses no
trustworthy v2+ information.

Materialize a parent key only when at least one of these triggers occurs:

- a second independent artifact-level query needs it;
- measured query plans show that read-time derivation is too expensive;
- a future source-id format will no longer carry recoverable artifact identity.

The third trigger is a release gate: materialize the parent key before shipping
an id format that would otherwise discard that information.

## Strict Artifact Derivation

Keep artifact parsing at the existing `app/services/core/source_id.py` seam.
Add the smallest helper required by the current-book query; do not introduce a
new content-reference module or provider registry.

The helper must:

1. Require an exact source-id shape through `parse_strict_source_id`.
2. Require `source_type="epub"` and a non-negative unit index.
3. Accept explicit versioned forms only when they round-trip through
   `build_epub_source_id`, use `N >= 2`, and carry the current provider's exact
   lowercase `[0-9a-f]{16}` artifact hash.
4. Treat an unversioned v1 item id as an artifact candidate only when it matches
   the current provider's exact lowercase `[0-9a-f]{16}` hash shape. A
   current-book comparison also requires equality with the trusted target
   artifact id; hash shape alone is not sufficient for bulk attribution.
5. Reject extra segments, malformed marker-like ids, filename aliases, titles,
   ordinals, and non-unique context matches as identity evidence.

The v1 restriction matters because historical v1 ids may predate byte-derived
book ids and contain filenames. A blanket v1 backfill or grouping rule could
silently combine unrelated artifacts.

Legacy `source_type` metadata such as `reading` or `sentence_study` does not
prove provider identity. The namespaced recorded id is the evidence.

## Write Behavior

### Content Activity

For an Activity request, keep two values in memory:

```text
recorded_source_id = request.source_id
canonical_source_id = resolved metadata target
```

Use the recorded id for `content_activity_daily.source_id` and its existing
uniqueness key. Use the canonical id only for access validation, anchor
translation, unit word count, and `ContentProgress` updates.

Do not attempt to reconstruct older Activity rows that previous code already
canonicalized. Their original request id is no longer recoverable.

Because this changes the meaning of the existing Activity `source_id` column,
apply it in the pre-launch stop-write window after old backend instances are
drained. If this behavior is changed after external rolling deployment begins,
use a coordinated activation gate; otherwise old and new instances will write
different semantics into the same column.

Different unit models may create multiple Activity rows for the same artifact
and date. Time and word totals sum those rows. Code must not treat row count or
distinct recorded unit id as a count of books.

### Vocabulary Duplicate Suppression

Recent duplicate suppression remains best-effort and local to the existing
writer. Its lookup includes:

- user id;
- normalized word;
- normalized context sentence;
- recorded `source_type`;
- recorded `source_id`;
- the existing time window.

Order by newest first and limit to one row before calling
`scalar_one_or_none`. Do not introduce a new uniqueness constraint or merge the
two vocabulary endpoints in this phase; their surrounding product behavior is
different.

### Analytics And Sentence Learning

Analytics already preserves its supplied `content_id`. Sentence Learning
already preserves its supplied `source_id`. Neither writer needs a schema or
protocol change for this phase.

`content_scope` is deferred until a concrete analytics query needs to distinguish
item and unit events. A historical locator is deferred until a clickable
history feature has a real caller and a typed locator contract.

## Current-Book Vocabulary Query

Derive one trusted target artifact identity from the requested current EPUB id.
Apply it consistently to historical rows from:

- `VocabLearningLog`;
- `SentenceLearningRecord`.

Current-state `ReviewItem` rows continue to use their migrated current source
ids.

Artifact filtering must happen before the final per-source limit. SQL may use a
bounded candidate prefix for the trusted artifact id, but every candidate is
verified by the strict helper before it is returned. Escape SQL wildcard
characters even though current artifact hashes do not contain them.

Do not fetch an arbitrary recent page and filter it afterward: newer rows from
other artifacts could hide an older matching row before the limit is applied.

Rows with filename-style v1 ids, malformed ids, or unsupported references stay
unresolved. They remain valid history and may still appear in all-history views
through their sentence and title snapshots; they are not guessed into the
current artifact.

### Current-Unit Lookup Hydration

The Reading lookup panel requests trustworthy same-artifact EPUB lookup-log
candidates across unit-model versions, then intersects non-current source rows
with sentence snapshots that still exist in the active unit. Exact current-unit
rows retain their existing sentence-zero fallback, while historical rows that
cannot be placed in the current unit stay visible only in all-history views.
Sibling units from the active unit model are not reconciliation candidates even
when they contain identical headings or sentences.

This does not infer unit identity from ordinal or a default split target. The
artifact comparison only bounds candidates for a current-unit reconciliation;
it does not expose a second book-level grouping or history surface, so it does
not trigger parent-key materialization by itself. Non-EPUB Reading sources keep
exact-unit lookup filtering. EPUB ids without a strict hash-derived artifact key
also stay exact-unit rather than being guessed into a book scope.

## Existing Data And Pre-Launch Audit

This phase has no schema backfill. A read-only local development audit was
completed before implementation. Repeat it against each target environment
before rollout to count:

- explicit v2+ EPUB references by table;
- hash-shaped v1 references;
- filename-style or malformed v1 references;
- legacy `source_type` mismatches;
- persisted alias targets that are not active or not transitively reachable.

The 2026-07-18 local development audit found:

| Table                       | Explicit v2+ | Hash-shaped v1 | Other EPUB-shaped | Source-type mismatch |
| --------------------------- | -----------: | -------------: | ----------------: | -------------------: |
| `content_activity_daily`    |           87 |             82 |                 0 |                    0 |
| `vocab_learning_logs`       |           77 |            236 |                 0 |                    0 |
| `sentence_learning_records` |           19 |             69 |                 0 |                    0 |
| `user_action_events`        |          261 |          1,638 |               390 |                  759 |

Five indexed EPUB items retained 636 alias entries. Of those, 318 required a
second hop, the maximum chain depth was two, and no chain was cyclic, broken, or
transitively unreachable. After implementation, all 636 retained aliases
resolved to active units. These local counts are evidence for the implementation
decision, not a substitute for the target-environment audit.

Because the product is pre-launch, confirmed development-only malformed rows
may be removed in a separate, explicit cleanup. A reference is not dirty merely
because it is unresolved or absent from the active index.

Never rewrite historical ids from ordinal, title, filename, or context text.
Never delete historical facts solely because their id is not active.

## Alias Closure Gate

Persisted alias merge retains mappings. The pre-implementation audit found old
aliases that pointed to inactive aliases before reaching active v4 units, so
runtime resolution now follows the retained chain with:

- anchor translation at every hop;
- a visited-id set for cycle detection;
- a small maximum depth;
- split and merge contract tests.

Before any v5 unit-model release, repeat the audit and require all retained
aliases to reach the new active model safely. This is a release gate, not
optional cleanup.

## Deferred Capabilities

### Persisted Parent Key

When a materialization trigger is met, design the schema for the concrete query
owners rather than automatically changing every table. Preserve recorded ids;
the parent key is additive and never replaces them.

If external users and rolling deployment exist by then, use this order:

1. Add nullable columns.
2. Deploy new writers that preserve recorded ids and also write the derived key.
3. Wait for old writer instances to drain.
4. Run an idempotent, bounded backfill from stored recorded ids.
5. Switch reads only after verification.
6. Add only indexes justified by PostgreSQL query plans.

During pre-launch, the same change may use a stop-write maintenance window
instead of implementing a mixed-version rollout state machine.

### Typed Analytics Scope

Add `content_scope` only with the first item- or unit-filtered analytics
consumer. Presence of the field can opt an event into a typed contract while
legacy events remain accepted. Do not infer scope from `event_name` or build an
event-name policy registry.

### Historical Locator And UI

Add a typed historical locator only with the first clickable history feature.
Until then, stored sentence, title, and context snapshots remain the fallback
for unresolved references. Do not build an unattributed-history UI before real
user data demonstrates the need.

### Logical Book Identity

Repacked or reconverted EPUB files are different artifacts. Do not introduce a
work or edition identity unless the product later requires cross-artifact
grouping and has reliable identity evidence.

## V5 Release Behavior

EPUB unit-model activation is global for a shared active index; it is not a user
setting. Code may be canary-deployed while a global gate continues to serve v4.
After all capable instances are deployed and shadow validation passes, one
coordinated index run activates v5 and migrates current state.

The current model version is a compile-time constant used by source-id generation
and indexing. Before a v5 binary can be canary-deployed safely, add an explicit
active-version gate or ensure canary instances cannot generate EPUB ids or run
the indexer before global activation.

Historical recorded ids remain v2/v3/v4. New facts record v5 ids. No historical
id is overwritten. If a parent key has not been materialized, trustworthy
artifact identity continues to be derived on read.

True per-user dual active indexes require parallel versioned index storage and
user version binding; that is outside this design.

## Implementation Sequence

1. Add strict artifact-derivation tests covering explicit v2+, hash-shaped v1,
   filename-style v1, extra segments, malformed markers, and negative indexes.
2. Add an Activity contract test proving that the requested id is persisted
   while canonical metadata still drives word count and current progress.
3. Update Activity write behavior.
4. Add current-book vocabulary tests with v2/v4 rows in both vocabulary and
   sentence-learning history. Prove artifact filtering occurs before the SQL
   limit and covers similar prefixes and escaped wildcard characters, then
   update the query.
5. Add duplicate-suppression tests for identical context in different sources,
   then include source identity, ordering, and limit in the lookup.
6. Run the pre-launch reference and alias audit.
7. Implement transitive alias resolution because the audit found real retained
   chains, and retain the v5 release gate.
8. Run focused tests and the backend fast gate.

Focused tests include:

```powershell
uv run pytest tests/test_source_id.py tests/test_content_progress_service_unit.py tests/test_vocabulary_usage_pipeline_unit.py tests/test_vocabulary_router_unit.py -q
```

## Acceptance Criteria

- New Activity rows retain the requested recorded source id.
- Current Activity validation, word counting, and progress use canonical
  metadata exactly as before.
- Current-book vocabulary includes trustworthy rows for the same artifact
  across explicit unit-model versions.
- Filename-style or malformed v1 rows are never guessed into an artifact.
- Vocabulary duplicate suppression does not collapse the same context across
  different recorded sources.
- Reading lookup hydration retains prior-model EPUB records whose sentence is
  still present in the active unit without leaking records from other units.
- Historical recorded ids are not rewritten or deleted by parser upgrades.
- No historical fact is invalid merely because its id is absent from the active
  index.
- No Alembic migration, persisted parent key, analytics scope, historical
  locator, speculative index, or generic content-reference module is introduced
  in this phase.
- Existing aliases are audited. Any real inactive-target chain is resolved in
  this phase; if no chain exists, transitive resolution remains a mandatory
  gate before the next EPUB unit-model release.

## Non-Goals

- Do not materialize `content_item_key` without a concrete trigger.
- Do not add `content_scope` before an analytics item/unit consumer exists.
- Do not add historical locators or an unattributed-history UI without a real
  product caller.
- Do not merge repacked or reconverted EPUB artifacts.
- Do not infer artifact identity from filename, ordinal, title, or context text.
- Do not build a generic provider identity framework or adapter hierarchy.
- Do not implement per-user v4/v5 active indexes.
