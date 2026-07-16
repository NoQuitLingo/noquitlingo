# EPUB Unit Reference Migration Hardening And Recovery Cleanup Plan

**Status:** Implemented and verified  
**Date:** 2026-07-15  
**Scope:** Backend EPUB indexing, durable EPUB unit references, one-time production recovery cleanup

> This document is an execution artifact, not a long-term source of truth. After
> implementation, current policy must live only in
> `docs/playbooks/content-protocol-epub.md`, and executable behavior must live in
> the EPUB migration entry point. Do not link `AGENTS.md` or runtime code to this
> plan.

Implementation kept the historical-fact identity follow-up separate in
`docs/plans/2026-07-15-stable-historical-content-references-design.md`.

## Goal

Remove the one-time production Review recovery code while retaining the small
set of permanent safeguards required for future EPUB unit-model changes:

- Persist and resolve EPUB unit aliases.
- Migrate Sentence Review, Reading Review, progress, and progress cursors during
  a versioned EPUB unit-model change.
- Reject an automatic reindex when Review references cannot be migrated safely.
- Reject same-version reindexing when persisted unit identity has changed.
- Keep one migration mutation entry point and one normative playbook section.

The implementation must stay deliberately small. Do not introduce a policy
registry, ORM introspection, a new migration framework, an ADR, or a file-path
based CI rule.

## Incident Summary

Production Review data was not deleted. EPUB reindexing changed persisted unit
identities while durable Review rows still referenced older unit ids. Queue
queries use the active content index, so those rows became invisible and the
Review page appeared empty.

The production repair introduced two kinds of code:

1. Permanent online safeguards in commit `da026ebe` (`fix: migrate EPUB review
   references`).
2. One-time recovery and pristine-conflict merge behavior in commit `362533e2`
   (`fix: merge pristine EPUB review conflicts`).

Do not revert either commit wholesale. Generic alias/progress migration existed
before the incident and is also used by online old-id resolution.

## Design Decisions

### Keep

- Generic `@uN` parsing and `EPUB_UNIT_MODEL_VERSION`.
- `epub_unit_aliases` generation, merge, persistence, and runtime resolution.
- Physical sentence range and stable-locator matching.
- Strict Sentence Review anchors; never clamp a removed Review sentence.
- Automatic migration of these current-state references:
  - Sentence `ReviewItem`
  - Reading `ContentReviewItem`
  - `ContentProgress`
  - `ContentProgressCursor`
- Conflict/unmapped Review detection and transaction failure.
- Split, merge, reorder, delete, and no-ordinal-fallback contract tests.

### Remove

- Historical JSONL snapshot loading and v2/v3/v4 chain reconstruction.
- The production backfill CLI.
- Explicit pristine Reading Review conflict merging.
- Row locks and Review signal/session history checks used only by that merge.
- Recovery-only statistics and tests.
- Exact production recovery commands from long-term documentation.

### Preserve Existing Semantics In This Change

Unmapped progress and cursors remain preserved and reported. This plan does not
change them to hard failures. Only unsafe Review references currently abort an
automatic migration. Broadening that policy would be a separate product/data
decision and is outside this cleanup.

## One Source Of Truth

There are two non-overlapping authorities:

- **Executable authority:** the single public mutation entry point in
  `app/services/content/reading/epub_unit_migration.py`.
- **Normative explanation:** the `EPUB Unit Identity And Migration` section in
  `docs/playbooks/content-protocol-epub.md`.

The playbook explains invariants and the required workflow. It must not copy a
table inventory, SQL details, temporary commands, or merge algorithms. Those
details are visible in the implementation.

`AGENTS.md` already routes EPUB work to the playbook. Do not add a second copy
of the rules there. A code comment may link to the playbook but must not restate
it.

## Operational Boundary

- This implementation does not deploy and does not authorize production writes.
- Do not reuse incident commands that assume `deploy-app-1`, `/app/scripts`, or
  `/tmp/lumora-*`. The deployment flow is currently changing.
- Before any production read or later deployment, load the current
  `deploy-to-prd` runbook and discover the active release/container topology.
- Production validation is code/API/database based. Do not use a browser.
- A source-free production bundle may not contain repository scripts. Never
  assume a deleted or retained script is executable inside the running image.

## Implementation Sequence

### Task 1: Add The Same-Version Identity Guard Test

**Files:**

- Modify: `tests/test_reading_content_indexer_unit.py`
- Later modify: `app/services/content/reading/reading_content_indexer.py`

**Test seam:** `index_reading_content()` only. Do not directly test a new private
signature helper.

Add a failing test with an active v4 `SourceItemUnit` and newly built v4 entries
whose durable identity differs. The test must prove:

- `index_reading_content()` raises an error containing
  `EPUB unit identity changed without a model version bump`.
- Existing active units are not overwritten or inactivated.
- No new unit row is persisted.

Use a change in physical sentence boundaries or `document_spans`, not a title or
word-count-only change.

Run the test before implementation:

```powershell
uv run pytest tests/test_reading_content_indexer_unit.py -k "identity_changed_without" -q
```

Expected: fail because same-version identity drift is currently accepted.

### Task 2: Implement The Minimal Identity Guard

**File:**

- Modify: `app/services/content/reading/reading_content_indexer.py`

Before any unit upsert or stale-unit cleanup:

1. Snapshot active old EPUB units.
2. Parse old unit model versions from their `source_id` values.
3. If at least one old unit is from an older model, follow the existing alias and
   migration path.
4. If all old units use the current model, compare old and new durable identity
   signatures.
5. Raise before unit/reference mutation when those signatures differ.

The signature should contain only persisted identity/anchor fields:

- `source_id`
- `unit_index`
- `progress_unit`
- `progress_total`
- normalized `document_path`, `href`, and `toc_href`
- `start_fragment` and `end_fragment`
- `physical_sentence_start` and `physical_sentence_end`
- normalized `document_spans`

Exclude presentation and derived fields such as title, word count, parse report,
capabilities, artwork, and timestamps. Existing word-count-only rebuild tests
must continue to pass.

If the underlying book file is intentionally replaced under the same item id,
the safe remedy is a new item id/content revision. Do not bump the global parser
model version merely to force one replacement book through this guard.

Run:

```powershell
uv run pytest tests/test_reading_content_indexer_unit.py -k "identity_changed_without or word_count" -q
```

Expected: the new guard test and existing word-count rebuild tests pass.

### Task 3: Make Review Safety Part Of The Migration Entry Point

**Files:**

- Modify: `app/services/content/reading/epub_unit_migration.py`
- Modify: `app/services/content/reading/reading_content_indexer.py`
- Modify: `tests/test_epub_unit_migration.py`
- Modify: `tests/test_reading_content_indexer_unit.py`

Rename the public mutation function to:

```python
async def migrate_epub_unit_references_or_raise(
    db: AsyncSession,
    alias_payload: Mapping[str, Any],
) -> EpubUnitReferenceMigrationStats:
    ...
```

It must:

1. Migrate progress/cursors.
2. Migrate Sentence and Reading Review rows.
3. Validate Review conflict/unmapped counts internally.
4. Return statistics only when safe.
5. Raise `EpubReviewReferenceMigrationError` when unsafe.

Make the progress-only and review-only mutation functions private. Remove the
public `ensure_epub_reindex_review_references_safe()` call. The indexer must not
be able to migrate and forget validation.

Update tests to use the public mutation seam:

- Safe split/reorder returns migration statistics and keeps both Review queues
  visible.
- Canonical Review conflict raises and preserves both rows after transaction
  rollback.
- A removed Sentence Review anchor raises; it is never clamped.
- Progress/cursor split and merge tests call the public entry point.
- Unmapped progress remains preserved and reported without raising.

Run:

```powershell
uv run pytest tests/test_epub_unit_migration.py tests/test_reading_content_indexer_unit.py -q
```

Expected: all migration and indexer contract tests pass.

### Task 4: Delete The Review Recovery Island

**Delete:**

- `app/services/content/reading/epub_review_backfill.py`
- `scripts/backfill_epub_review_references.py`
- `tests/test_backfill_epub_review_references_script.py`

**Modify:**

- `app/services/content/reading/epub_unit_migration.py`
- `tests/test_epub_unit_migration.py`
- `tests/test_reading_content_indexer_unit.py`

Remove from the migration module:

- `ContentReviewSession` and `ContentReviewSignal` imports.
- `merge_pristine_content_review_conflicts`.
- `merged_content_review_items`.
- `FOR UPDATE` branches.
- history-id queries.
- canonical winner, earliest-due, and group-delete behavior.

Delete these recovery-only tests from `tests/test_epub_unit_migration.py`:

- `test_review_backfill_follows_history_and_requires_exact_unresolved_count`
- `test_load_epub_index_snapshot_uses_only_successful_book_rows`
- `test_review_backfill_merges_only_pristine_reading_conflicts`
- `test_review_backfill_keeps_canonical_row_when_legacy_due_is_earlier`
- `test_review_backfill_does_not_partially_merge_non_pristine_group`

Simplify `test_review_migration_preserves_canonical_conflicts` so it only proves
that automatic indexing refuses to merge conflicting learned state. It does not
need signal/session history setup after the explicit merge path is gone.

Update persisted migration-stat assertions to remove
`merged_content_review_items`.

Verify no recovery references remain:

```powershell
rg "epub_review_backfill|backfill_epub_review_references|merge_pristine_content_review_conflicts|merged_content_review_items" app scripts tests docs/playbooks
```

Expected: no matches.

### Task 5: Conditionally Remove The Older Destructive Cleanup Island

This task is gated by production evidence and may be implemented as a separate
commit. Do not guess or perform production writes as part of ordinary code
cleanup.

**Gate result:** satisfied on 2026-07-15. The deployed title-backfill dry-run
reported `rows_scanned=0`, a verified database backup was created, and the seven
known current-state EPUB orphans were removed in a separately authorized
transaction. Historical activity, vocabulary, and analytics facts were retained.

**Candidate files:**

- `app/services/learning/incompatible_learning_data_cleanup.py`
- `scripts/remove_incompatible_epub_learning_data.py`
- `tests/test_incompatible_learning_data_cleanup_unit.py`
- `app/services/learning/vocabulary_title_backfill_service.py`
- `scripts/backfill_vocabulary_title_snapshots.py`
- `tests/test_vocabulary_title_backfill_service_unit.py`

The first group is a second, conflicting policy source: it deletes learning rows
whose EPUB id is absent from the current index. That must not remain as a
permanent alternative to alias migration.

Before deletion:

1. Use the current production deployment topology, not the old incident
   container commands.
2. Run `backfill_vocabulary_title_snapshots.py` in dry-run mode against
   production using the currently deployed artifact or an explicitly staged
   compatible tool image.
3. Record `rows_scanned`, `rows_resolved`, and `rows_updated`.
4. If `rows_scanned == 0`, the title backfill is complete and this whole island
   can be deleted.
5. If rows remain, stop this task. Perform a separately authorized data
   operation, rerun dry-run, and require `rows_scanned == 0` before deletion.
6. If remaining rows cannot be resolved, obtain an explicit pre-launch product
   decision to delete or retain those rows. Do not revive the generic 14-table
   cleanup policy by default.

After deletion, run:

```powershell
rg "incompatible_learning_data_cleanup|remove_incompatible_epub_learning_data|vocabulary_title_backfill|backfill_vocabulary_title_snapshots" app scripts tests docs/playbooks
```

Expected: no matches. Old Alembic migrations, if any, are historical and must
not be edited.

### Task 6: Reduce The Playbook To The Permanent Contract

**File:**

- Modify: `docs/playbooks/content-protocol-epub.md`

Keep one concise `EPUB Unit Identity And Migration` section that states:

1. Changing persisted unit id, boundary, order, or sentence anchor semantics is
   a data migration, not merely a parser refactor.
2. Parser-driven identity changes require a new `EPUB_UNIT_MODEL_VERSION`.
3. Reindexing must use the single migration entry point.
4. Ambiguous Review migration aborts; it is never guessed or silently deleted.
5. Same-version identity drift aborts before replacing active units.

Remove:

- The production backfill CLI command.
- Snapshot-chain instructions.
- The pristine-conflict merge exception.
- Row-lock/history/canonical-winner details.
- Exact lists duplicated from code when the migration entry point is the better
  executable inventory.

Do not create a new playbook or ADR. Do not duplicate these rules in
`review-debugging.md`, deployment docs, or `AGENTS.md`.

### Task 7: Verification

Run the focused contract gate first:

```powershell
uv run pytest tests/test_epub_unit_migration.py tests/test_reading_content_indexer_unit.py tests/test_content_bundle_router_unit.py tests/test_content_progress_service_unit.py tests/test_source_id.py -q
```

Then run the backend fast gate:

```powershell
uv run pytest tests --ignore=tests/e2e -m "not external and not manual"
```

No browser verification is required because this is backend migration and
documentation work.

**Result:** the focused gate passed `144` tests; the backend fast gate passed
`1988` tests with `18` expected skips and `20` deselections. The authenticated
development health endpoint reported `healthy` with database connectivity.

Finally inspect:

```powershell
git diff --check
git status --short
git diff --stat
```

## Acceptance Criteria

- Review recovery scripts, snapshot code, merge flag, locks, and recovery-only
  tests are gone.
- The indexer imports one public EPUB reference mutation function whose name
  makes failure explicit.
- Review validation cannot be skipped by a caller.
- A same-version physical identity change fails before active unit replacement.
- Word-count-only and presentation-only rebuilds still work without a version
  bump.
- Versioned split/merge/reorder migration keeps Sentence Review, Reading Review,
  progress, and cursors reachable.
- Review conflict or a removed Sentence Review anchor aborts migration.
- Unmapped progress remains preserved and reported, matching current semantics.
- Runtime old-id alias resolution still works.
- The playbook contains only the permanent invariant and workflow.
- No current documentation contains the one-time production commands.
- The conditional destructive-cleanup island is removed only after its production
  gate is satisfied.
- Focused tests and the backend fast gate pass.

## Recommended Commit Boundaries

1. `test: guard same-version EPUB unit identity`
2. `refactor: make EPUB reference migration fail closed and remove recovery tooling`
3. After production verification:
   `chore: remove completed incompatible EPUB cleanup tooling`

Do not combine production data mutation with these code commits. Deployment is a
separate operation using the current production runbook.
