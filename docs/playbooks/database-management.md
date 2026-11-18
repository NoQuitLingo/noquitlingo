---
name: Database Management
description: Guide for database operations including migrations and history using Alembic.
---

# Database Management

This skill covers common database maintenance tasks using Alembic.

## Migration Commands

```bash
# Initialize/migrate database to the latest version
uv run alembic upgrade head

# Create a new migration after modifying SQLAlchemy models
# The --autogenerate flag automatically detects schema changes
uv run alembic revision --autogenerate -m "description_of_changes"

# Downgrade the database by one version
uv run alembic downgrade -1

# View migration history (current and past revisions)
uv run alembic history
```

## Production Migration Continuity Gate

Treat a production upgrade as the complete interval from the observed production revision to the target revision, not as only the migration written for the current task.

Before applying any destructive migration or migration that reinterprets user data:

1. Record the observed production revision and enumerate every revision through the target; inspect all of them, including older unshipped commits already present on the release branch.
2. Define before/after invariants at the user-visible boundary, such as row counts and representative identities, API projections, ownership, progress, mastery exclusions, or downloadable assets. A migration matching its design document is not sufficient if the design breaks an existing workflow.
3. Create or select a verified current production backup, restore it into a disposable PostgreSQL database, and capture the pre-upgrade invariants.
4. Upgrade that restored database to the exact candidate revision, then compare the same invariants. Fresh-database tests, SQLite tests, schema checks, and upgrade/downgrade round trips prove mechanics but do not prove production-data continuity.
5. For state shared across clients, run the real writer-to-reader journey against the upgraded copy or a production-like environment—for example, Web/Mobile writes state, the backend migrates/projects it, and the browser extension refreshes it. Mock backends remain useful gates but cannot replace this check.
6. Require explicit owner approval for any intentional loss of user-visible state and prepare a tested recovery path before deployment. Never make the live database the first full-data migration test.
7. Remove disposable databases and temporary exports after recording sanitized evidence; retain the verified source backup according to the normal backup policy.

See [Post-Change Verification](post-change-verification.md#release-delta-and-cross-client-state) and [Single-host Deployment](self-host-release.md#build) for the release-level trigger.

## Imported Content Library Entries

The preparatory owner column from `e2b5c8d0f314` / Desktop revision 10 is
superseded by account-owned `library_entries`. Revision `a4d7e0f2b536` / Desktop
12 copies explicit owners and linked upload claims, retaining inactive items and
private history. `c6f9a2b4d758` / Desktop 14 then removes the singular owner column.
Unassigned operator rows receive no implicit grant. Source/unit identities and
learning timestamps are not rewritten. Runtime admission integration is tracked
in the [managed-storage plan](../plans/2026-09-27-s3-product-storage-implementation.md);
schema completion alone is not a deployable privacy rollout.

The dry-run-first `scripts/adopt_legacy_content_ownership.py` command now creates
Library Entries for explicitly approved operator inventory. It requires an active
account and reviewed inventory fingerprint, excludes managed uploads/plain text,
and refuses other-account conflicts. It never revives removed entries, copies
files, parses content, or changes content/learning timestamps. It requires the
entry schema and does not upgrade it. Use the normal backup rehearsal before
production changes. A structural downgrade cannot collapse multiple or removed
entries into one owner; recover coordinated data from the verified backup rather
than guessing an account.

### Upload domain identity and inclusion intent

`d7a0b3c5e869` / Desktop revision 15 replaces bare-hash upload uniqueness with
`(content_kind, format, sha256)`. Package identity is not byte-object identity.
Existing claims receive `inclusion_pending=false`; historical attribution cannot
silently revive a removed entry. The conversion preserves child claim/session
links, entries and content/history IDs. A downgrade refuses cross-domain equal
hashes rather than merging or deleting distinct content; use coordinated backup
recovery if the older schema cannot represent the data.

`e8b1c4d6f970` / Desktop revision 16 adds nullable, uniquely indexed
`content_upload_assets.processing_id` for operation-owned staging/components.
It does not infer a new intake or replay terminal failures: existing rows retain
NULL, with all claim/session/entry/history links unchanged. The direct managed
upload owner must supply and fence this identity; adding the column alone does
not change the old upload pipeline. A structural downgrade refuses populated
operation identities rather than losing the ownership of staged or published
work; recover coordinated data from the verified backup instead.

## Historical RSS Audiobook Schema

Revision `d1a4b7c9e203` was historically published with two different transcript
schemas. The revision stamp alone is insufficient: the earlier table has an
`audio_asset_id` foreign key and `media_revision`; the later table has
`source_revision`. The former is a downloaded-audio byte hash, whereas the latter
is publisher-source identity. Never rename or copy populated values between them.

The unreleased `0ac3d6e8b192` / Desktop revision 18 conversion recognizes the
known asset-backed shape and repairs it **only when the publication table is
empty**. PostgreSQL takes an exclusive table lock before proving emptiness;
SQLite uses its existing exclusive schema owner. The conversion removes obsolete
publication constraints, replaces the revision index, then creates the normalized
substrate. Retained audio-asset/source tables and their rows remain untouched.
A populated historical table or an unknown hybrid shape refuses before DDL and
requires separately reviewed history conversion. No file is read or deleted.

Normalized downgrade returns to the source-only schema, not the earlier
asset-backed runtime. Restoring that runtime requires the coordinated backup;
do not edit/stamp the deployed `d1a4b7c9e203` migration or infer compatibility from
a fresh database created by its current source file.

## Managed Avatar Link

`3df6a9b1e4c5` / Desktop revision 21 adds nullable
`users.avatar_object_id`, referencing `managed_objects.id` with `RESTRICT`, and
requires a non-null avatar key whenever that link exists. The schema conversion
preserves all existing keys, account fields, timestamps and child records; it
neither reads files nor infers ownership from a matching key or liveness record.
A fresh Desktop baseline needs no user-table replacement. Existing SQLite stores
use the exclusive schema transaction described below.

This is a prerequisite, not the legacy-byte conversion or authorization cutover.
A structural downgrade refuses populated object links; use coordinated backup
recovery rather than discard the domain link. Production still requires the
full-interval backup rehearsal above.

## Managed Generated Image Link

`5fb8c1d3a6e7` / Desktop revision 23 adds nullable
`generated_images.managed_object_id` with `RESTRICT` and requires exactly one of
that link or the retained inline bytes. Cache UUIDs, unique word/context identity,
metadata, timestamps and all historical byte sequences remain unchanged. The
frozen conversion performs no provider/byte publication or content validation.
Fresh Desktop baselines need no table replacement; existing stores use the
exclusive SQLite schema owner. Populated links block structural downgrade.
Runtime publication/read integration and explicit byte conversion are separate
from DDL; production still requires the complete backup rehearsal above.

## Managed Podcast Review Asset Link

`4ea7b0c2f5d6` / Desktop revision 22 adds nullable
`podcast_review_clip_assets.managed_object_id` with `RESTRICT` and requires
exactly one storage representation: the retained legacy path or a managed object
link. Owner strings (including Local-Only profiles), both owner-scoped hash
constraints, Asset/Clip identities, evidence, plans, sessions, scheduling and
history remain unchanged. Assets without a remaining Clip are retained too;
this schema conversion does not introduce a pruning policy.

The frozen conversion performs no byte IO or inferred liveness attachment.
Existing SQLite databases use the exclusive schema owner; a fresh baseline needs
no replacement. A downgrade refuses any populated managed link rather than guess
a former path. Runtime integration and explicit legacy-byte conversion are
separate gates, as is the production-backup rehearsal above.

## Common Issues

## Desktop Local-Only SQLite

The Python sidecar remains the sole owner of the Local-Only business database;
Electron/Mobile read caches are separate disposable databases. PostgreSQL engine
and Alembic behavior must not inherit the local SQLite policy.

### Local command receipts and PDF annotations

The additive Alembic chain is `60c9d2e4f708` → `71dad3e50918` →
`82ebe4f61029`: `71dad3e50918_local_command_receipts.py` has
`down_revision="60c9d2e4f708"`; `82ebe4f61029_local_pdf_annotations.py` has
`down_revision="71dad3e50918"`. Local-Only uses the separate ordered ledger in
`app/db/local_schema.py`: revision 25 (`local-command-receipts-v1`) adds exact
command receipts, and revision 26 (`local-pdf-annotations-v1`) invokes the same
frozen additive helper, `app/db/local_annotations_v1.py`, as Alembic.

Revision 26 adds nullable `content_annotations.client_id` (`VARCHAR(36)`) and
`deleted_at` (`AppDateTime`), plus the unique `(user_id, client_id)` index
`uq_content_annotations_user_client_id`. Historical numeric IDs, text, geometry,
document revisions (including NULL), timestamps and rows stay untouched; no UUID
or document revision is inferred for old rows. Historical reads must not inherit
new local-create size caps or truncate retained text/geometry. Exact-revision
replay does not make unversioned history eligible for a current PDF revision.

Annotation deletion retains the row, client UUID and `deleted_at` tombstone,
not a hard delete. Normal lists exclude tombstones; local snapshots include them
and restart at numeric ID zero to observe deletions of earlier IDs. Downgrade
refuses populated client identities/tombstones, and the receipt migration refuses
populated command receipts; use coordinated backup recovery rather than discard
replay protection.

Populated PostgreSQL migration rehearsal and an existing Local-Only store upgrade
through revision 26 are **UNEXECUTED**. Fresh SQLite source fixtures, including
synthetic historical annotation rows, are not qualification of either upgrade or
of the complete production revision interval. Apply the continuity gate above
before release; source inspection alone is not migration evidence.

### EPUB parse report extraction

Alembic `f04a812cd456` follows `e93f701bc345`; Local-Only ledger revision 32
(`content-parse-reports-v1`) runs the same frozen extraction helper in
`app/db/content_parse_reports_v1.py`. It creates `content_parse_reports` and moves
retained item, failed-candidate and repeated unit reports out of hot metadata.
Every distinct report is retained with its item, operation and known revision;
identical unit copies for the same item/revision share a record. Only small
summary/reference fields remain on the item/candidate. Other metadata, generated
columns, active pointers, IDs, learning records and original timestamps remain
unchanged. Native successful managed reports continue to use existing resources.

PostgreSQL locks the item/unit tables for the extraction transaction. Local
revision 32 commits data/schema/ledger together; recovery archive validation
continues to accept complete older ledger prefixes. Downgrade refuses a populated
report table because earlier code cannot represent the complete report history;
use coordinated backup recovery rather than deleting diagnostics to downgrade.
See [report reads](content-protocol-epub.md#parse-report-storage-and-diagnostic-reads).

### Stored EPUB catalog metadata

Alembic `a15b923de567` follows `f04a812cd456`; Local-Only ledger revision 33
(`source-item-catalog-v1`) uses `app/db/source_item_catalog_v1.py` to add the
STORED JSON column `source_items.catalog_metadata_json`. `detail_json` remains
the only write authority; the database generates the small directory/cover
projection for ORM, Core and raw SQL writes. Catalog reads select this column
without extracting keys from the large alias/diagnostic JSON.

PostgreSQL adds the column under an exclusive table lock and computes retained
rows. SQLite replaces the table inside the existing schema-owner transaction,
redeclaring its five earlier generated columns so Alembic copies only writable
values. Foreign-key validation precedes committing the schema and ledger.
Recovery accepts genuine revision-32 archives without the new column and
upgrades them through the normal owner after installation. Downgrade drops only
the derived catalog column; authoritative metadata and references are retained.

Alembic `b26ca34ef678` follows the already deployed extension authorization
revision `f1a7c8e90b24` (itself after `a15b923de567`); Local-Only revision 35
(`source-item-catalog-identities-v2`) runs `app/db/source_item_catalog_v2.py`.
It extends that same column with `book_id`, `indexed_pdf_item_id` and `text_hash`
so legacy identity predicates and ranking no longer parse large item metadata.
Fresh ORM schemas use V2. Both versions preserve the original JSON value types;
application writers still assign only `detail_json`.

This is a stored-expression replacement: PostgreSQL holds an exclusive item-table
lock while recomputing the column; SQLite uses the existing schema transaction
and redeclares every generated column during the table copy. Downgrade rebuilds
the V1 projection without removing authoritative identities. Rehearse upgrade,
downgrade and re-upgrade on the retained database; compare original item fields,
children, constraints and indexes. Existing revision-33 recovery archives remain
valid and advance through the ordinary schema owner.

Alembic `c37db45fa789` / Local-Only revision 36 adds the canonical text-ID
expression index for podcast activity joins. PostgreSQL includes `feed_id` and
runs `ANALYZE podcast_episodes` after creation; SQLite uses the same CAST key
without INCLUDE. This index-only migration preserves episode identities and
learning rows. Its downgrade removes only the new index. See the
[Podcast aggregation contract](podcast-system-runtime.md#performance-aggregation-contracts).

### Redundant automatically named indexes

Alembic `d48ec560b89a` / Local-Only revision 37 removes six `ix_` indexes
whose explicit `idx_` counterparts have the same keys and uniqueness:
`aui_inputs.session_id`, `context_explanation_cache.cache_key`,
`context_resources.word`, `podcast_episodes.guid`,
`sentence_collocation_cache.sentence_hash`, and `users.email`. The explicit
unique indexes remain the database authority for email and cache identities.
ORM columns must not declare `index=True` or redundant `unique=True` for these
keys, which would recreate the duplicates or add an unintended unique constraint.
The frozen downgrade recreates only the removed indexes; neither direction
rewrites tables or business rows. Verify index definitions and dependencies on
the actual retained database before deployment.

Snapshot artifact expiry creates index churn independently of duplicate indexes.
A dump/restore repacks indexes, so restored size does not prove the live server's
historical waste. Measure current relation sizes and row counts on the target,
then use an explicit maintenance operation only when the space benefit warrants
its work and temporary disk cost. `performance_snapshots_pkey` and child snapshot
primary keys enforce constraints and foreign-key dependencies; retain them.

Measure the event and feed artifacts separately: an empty event table can still
retain a large primary-key index, while rebuilding the feed index says nothing
about that event index. Neither child primary key is a duplicate to remove.

For a PostgreSQL maintenance window, the schema owner can measure both targets
and run the appropriate rebuild outside a transaction, after checking active work
and free space:

```sql
SELECT 'events' AS artifact,
       pg_relation_size('performance_snapshot_events_pkey') AS index_bytes,
       pg_relation_size('performance_snapshot_events') AS table_bytes,
       count(*) AS rows
FROM performance_snapshot_events
UNION ALL
SELECT 'feeds' AS artifact,
       pg_relation_size('performance_snapshot_feeds_pkey') AS index_bytes,
       pg_relation_size('performance_snapshot_feeds') AS table_bytes,
       count(*) AS rows
FROM performance_snapshot_feeds;

-- Choose each target independently from its measured space benefit.
REINDEX INDEX CONCURRENTLY public.performance_snapshot_events_pkey;
REINDEX INDEX CONCURRENTLY public.performance_snapshot_feeds_pkey;
```

A restored empty event index may already be only one page. Rebuilding that clone
can verify the command, ordered-page results and retained constraints, but cannot
reproduce the production index's historical allocation or prove a space saving.
Measure allocation again on the actual maintenance target after rebuilding.

Concurrent rebuild temporarily needs a second index and can wait for old
transactions. Use the migration/maintenance identity and its separate time
budgets; avoid a request-scoped runtime connection. Verify retained rows,
constraint definitions, the new index's validity and actual allocated bytes
before calling the maintenance complete. It does not compact the table heap
and must not run automatically at application startup.

### Wordbook lifetime identities (pre-release)

Revision `93fcf507213a` adds an immutable UUID `user_wordbooks.lifetime_id`,
backfills existing Wordbooks, and makes the column non-null and uniquely indexed.
It preserves Wordbook routing IDs and entries. The lifetime binds retained client
commands to one entity rather than a recyclable numeric ID; see
[Local data](local-data.md#lists-notes-vocabulary-and-preferences).

The pre-release structural downgrade removes the lifetime index and column only
when `user_wordbooks` is empty and no `local_command_receipts` row has
`domain='wordbooks'`. Other domains' receipts are preserved and do not block it.
PostgreSQL locks both tables before checking and changing the schema. Populated
Wordbooks or Wordbook receipts require coordinated backup recovery; do not delete
internal data to satisfy the release gate.

This empty-state path supports the disposable PostgreSQL release round-trip gate.
It does not prove that external clients have no pending commands. Reassess this
rollback policy before distributing lifetime-aware clients; an empty server alone
cannot establish that dropping identities is safe for released clients.

### Portable instant columns

Application ORM instant columns use `AppDateTime` from `app/db/types.py`, not
bare `TIMESTAMP(timezone=True)`. PostgreSQL still compiles to `TIMESTAMP WITH TIME
ZONE`; SQLite binds UTC-normalized naive values and restores UTC-aware datetimes.
Its public `timezone` metadata remains true; only the SQLite dialect's physical
codec reports false. Do not change aware-column guards to accept naive semantics.
Calendar `Date` columns and local-date strings are not instants and stay unchanged.
Python writes use the UTC-aware helpers in `app/core/datetime_utils.py`.
Server defaults and `onupdate=func.now()` remain database-owned; the result adapter
also normalizes their values. Filters must bind through the typed ORM column.
Test actual ORM insert/reopen/default/filter/API serialization, not only direct
calls to `TypeDecorator.process_bind_param`.

For a new migration of naive instants, classify each column's provenance and
timezone semantics explicitly before writing PostgreSQL `USING` conversion SQL:
historical `Asia/Shanghai` wall-clock data and UTC-semantic instants require
different treatment. Do not infer an imported dump's timezone without evidence.

This adapter change does not shift existing SQLite rows or run a data migration.
The supported Local-Only store was introduced in `49ecf073` (2026-07-03), after
the UTC writer contract; SQLite `CURRENT_TIMESTAMP`/`datetime('now')` itself uses
[UTC](https://www.sqlite.org/lang_datefunc.html#time_values). Existing timezone-less
local values therefore retain their UTC wall clock. Legacy PostgreSQL columns
classified as `Asia/Shanghai` in Alembic revision `1b6a8e4c2d11` were converted to
timestamptz by that historical migration; do not apply that list again to an
already-migrated PostgreSQL database or to SQLite defaults. An externally imported
pre-contract/naive wall-clock dump needs its own explicit provenance and conversion
plan. Offset information already discarded by an old SQLite writer cannot be
reconstructed by relabeling every historical value.

### JSON persistence

Persist Pydantic values into JSON/JSONB columns with `model_dump(mode="json")`
so datetimes and other typed values are JSON-compatible.

### Transactions and recovery

- File SQLite uses one pooled connection (no overflow, bounded checkout), explicit
  `BEGIN IMMEDIATE`, verified foreign keys, a 5-second busy timeout and
  `synchronous=FULL`. This intentionally serializes short local transactions,
  including read-modify-write paths where PostgreSQL row locks are omitted.
  Release the session before network, streaming, CPU work or acquiring another
  session. Do not replay arbitrary transactions after a busy error: the driver
  waits before acquiring the transaction, and business-owned idempotent commands
  may retry the entire unit with bounded backoff.
- `app/db/pragmas.py` owns transaction setup. Code needing an explicit writer must
  use its helper, not issue a second raw `BEGIN` after SQLAlchemy's begin event.
  In-memory SQLite retains explicit deferred transactions.
- `tests/test_sqlite_business_concurrency.py` exercises actual Podcast sequence
  ingestion, Sentence/Reading Review, vocabulary history and Practice ordering with competing
  independent sessions, both one business owner and two independent connections
  to the same file. Duplicate Podcast sequences accrue activity once, repeated
  Review answers create one transition, and distinct Practice steps retain all
  payloads with unique ordering. The fixture installs the production pool/BEGIN
  policy; the ordinary deferred rollback fixture is not this concurrency proof.
  Reading enrollment/session starts converge; duplicate Signals and completions
  create one Signal/Transition. Vocabulary lookups create one row and increment
  once per duplicate window. Keep concurrent observations distinct from retries.
  These tests do not replace the separate PostgreSQL row-lock/replay suites.
- WAL requires SQLite >= 3.51.3, or the fixed 3.50.x >= 3.50.7 / 3.44.x >= 3.44.6
  backport branches. Unsupported development interpreters use verified DELETE
  journaling, never unsafe WAL. Desktop release probes require a fixed runtime;
  changing a Python version string alone is not evidence of the bundled library.
  Never silently downgrade a busy existing WAL database: configuration failure
  prevents that connection from being used.
- Startup table-replacement migrations use `sqlite_schema_transaction`, not a
  business session. It holds the exclusive connection, disables foreign-key
  enforcement before BEGIN (SQLite DROP TABLE would otherwise cascade), validates
  all references before commit, and restores/verifies enforcement before returning
  the connection. Failure/cancellation rolls back; interrupted restoration is
  drained or the connection is invalidated. Never use this owner for application
  writes or issue a no-op `PRAGMA foreign_keys=OFF` inside a transaction.
- Local migrations have an ordered immutable ledger, distinct from the legacy
  human-readable schema marker. Baseline and legacy-review conversions commit
  with their ledger rows; failures roll back schema/data/version together. A
  future, missing-prefix or renamed revision fails closed. Add explicit migrations
  for altered columns; `create_all()` only creates missing tables. Keep the
  existing domain conversion fixtures and add failure/reopen/rerun checks.
- `app/db/sqlite_backup.py` is the privileged database-snapshot primitive: SQLite
  Online Backup API, bounded work/cancellation, quick/foreign-key checks, and
  no-overwrite atomic publication. Call it off the event loop and outside pooled
  transactions, using owner-resolved paths only. It does not by itself implement
  a complete device recovery archive: that must also preserve Electron's local
  identity and required content files. A read-only backup/inspector must not be
  used as the owner responsible for recovering an unclean WAL database.

`app/db/sqlite_maintenance.py` owns runtime maintenance for file-backed business
SQLite only. Every five minutes it proceeds only if the pool has no checked-out
connection, using the raw idle pooled connection without entering a business
`BEGIN` or making an external request. It runs
[PASSIVE checkpoint](https://www.sqlite.org/pragma.html#pragma_wal_checkpoint),
never FULL/TRUNCATE, temporarily sets `busy_timeout=0`, and restores the original
timeout. Startup/daily optimization uses `analysis_limit=1000` and
[`optimize=0x10002`](https://www.sqlite.org/pragma.html#pragma_optimize).
Each pass has a five-second native VM interruption deadline, using a progress
handler plus [SQLite interrupt](https://www.sqlite.org/c3ref/interrupt.html).
Cancellation shields and drains the operation's restore/cleanup sequence before
releasing ownership; interrupted operations and any cleanup failure invalidate
the physical connection instead of returning it to the business pool. Repeated
lifespan cancellation must not abandon that drain. The deadline is not a hard
upper bound on native OS/disk waits or driver close. WAL file stat runs in a worker
thread after releasing the connection, never on the event loop.
The structured `database.sqlite.maintenance` event reports bounded numeric
BUSY and LOCKED counters separately (including extended result codes), transaction,
WAL-size and checkpoint diagnostics without paths,
SQL text or account data. Transaction timing runs from successful `BEGIN` to
commit/rollback event dispatch; it excludes driver finalization. Existing pool
hold metrics measure the broader connection-ownership interval. PostgreSQL and
in-memory test databases do not acquire this maintenance owner. Behavioral
coverage lives in `tests/test_sqlite_maintenance.py`.

Startup connectivity/schema diagnostics must preserve the same privacy boundary.
SQLite targets report only the driver and `<file>` / `<memory>`, never the
database filename, home directory, URI query or local content root. Startup
exception summaries use the exception type only: database/driver messages can
contain private paths, SQL parameters or credentials. Retain actionable startup
guidance and the sanitized network-database target, not raw exception text.

See [SQLite WAL reset details](https://www.sqlite.org/wal.html#walreset_bug) and
[SQLAlchemy transaction control](https://docs.sqlalchemy.org/en/20/dialects/sqlite.html#enabling-non-legacy-sqlite-transactional-modes-with-the-sqlite3-or-aiosqlite-driver).

**Alembic `NotNullViolationError`**
If adding a non-nullable column to an existing table fails:

- **Fix**: Always add `server_default='...'` to `op.add_column` for non-nullable columns in the generated migration script.
