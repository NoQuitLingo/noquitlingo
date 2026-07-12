# Shared Wordbooks Reliability And Phrase Support Design

## Decision Status

Accepted through a focused design review on 2026-07-12. This document defines the implementation target for Shared Wordbooks across the backend, Web, Mobile, and Desktop Local runtime.

The implementation has not started. The existing create/import/activation flow remains the current behavior until this design is implemented as one coordinated change.

## Context

Shared Wordbooks are account-owned vocabulary collections reused by Reading, Sentence Study, and unified player experiences. The current implementation stores only normalized word tokens, imports a file through separate create/import/activate calls, returns the full active word set, and persists derived active data without strict account scoping on every client path.

The review found these concrete problems:

- uploads are read into memory without a byte limit;
- a failed import can leave an empty active Wordbook because creation commits first;
- quota and duplicate checks use query-then-write flows that are unsafe under concurrency;
- bulk active-set replacement can lose rapid Mobile updates;
- active entry caches can be reused across accounts;
- CSV parsing imports every cell, including headers and definitions;
- phrases are decomposed into words and cannot remain Wordbook Entries;
- business data and the Desktop Local outbox commit separately;
- the same parsing and orchestration rules are duplicated across the backend, Web, and Mobile.

## Goals

- Make file import one atomic backend operation.
- Support words and phrases as complete Wordbook Entries.
- Keep Shared Wordbook behavior consistent across Web and Mobile.
- Enforce bounded upload, per-Wordbook, and per-account resource usage.
- Prevent account data from leaking through local active-entry caches.
- Avoid replacing the whole active selection when one Wordbook is toggled.
- Keep Desktop Local Wordbook data and outbox records transactionally consistent.
- Preserve immediate content rendering while Shared Wordbook highlights refresh asynchronously.
- Keep the implementation focused on Shared Wordbooks and necessary highlight integration.

## Non-Goals

- Do not build Desktop-to-Cloud merge execution.
- Do not design last-write-wins conflict resolution, deletion tombstones, or conflict UI.
- Do not add a background import job system or progress polling.
- Do not refactor unrelated reading, study, or player behavior.
- Do not preserve the old create, split import, or bulk activation interfaces. The product is not yet customer-facing, so the backend, Web, Mobile, and Desktop migrate together in one release with no forwarding routes or deprecation period.
- Do not migrate historical Shared Wordbook records or client caches. All environment data will be cleared before deployment, and clients start from the final schema and cache format.
- Do not add encrypted storage specifically for Wordbook caches; ordinary application-private storage is sufficient.
- Do not add special overlap precedence between word and phrase highlights.
- Do not introduce a generic repository or adapter hierarchy; use one backend command module, one parser module, and one shared active-entry snapshot/matcher module.

## Domain Model

### Wordbook

A Wordbook belongs to one account and has:

- an internal database ID;
- a user-visible name;
- an active state;
- timestamps.

Wordbook names follow these rules:

- trim leading and trailing whitespace;
- preserve case;
- compare names case-insensitively;
- treat `Core` and `core` as the same name while preserving the first display spelling;
- treat ` Core ` as `Core`.

### Wordbook Entry

A Wordbook Entry is either a word or a phrase. The persisted representation must distinguish the two types and retain display text separately from the normalized comparison value.

An entry is a phrase when it contains internal whitespace after leading and trailing whitespace is removed. Otherwise it is a word.

Comparison and matching rules:

- trim leading and trailing whitespace;
- compare ASCII English letters case-insensitively and preserve other Unicode code points;
- preserve the first imported display text;
- collapse consecutive internal whitespace for comparison and matching;
- normalize straight and curly apostrophes for comparison and matching;
- do not normalize hyphen variants;
- do not apply stemming, lemmatization, or other word-form expansion;
- ignore entries shorter than two characters;
- ignore pure numeric entries;
- ignore entries longer than 200 characters.

`comparison_value` uses one deliberately English-focused algorithm implemented with shared test vectors in Python and TypeScript:

1. trim leading and trailing Unicode whitespace;
2. map U+2018 and U+2019 apostrophes to ASCII `'`;
3. collapse each run of Unicode whitespace to one ASCII space;
4. map ASCII `A` through `Z` to `a` through `z` without locale-sensitive casing;
5. leave all other code points unchanged.

The backend persists this canonical value. The shared TypeScript matcher applies the same algorithm to content tokens/spans; it does not use locale-sensitive case conversion.

Consequently, `Apple`, `apple`, and ` apple ` are duplicates. `take  care of` and `take care of` are duplicates, as are `don't` and `don’t`. Hyphen variants remain distinct because this design does not add linguistic hyphen expansion. Non-ASCII casing, such as `CAFÉ` versus `café`, remains distinct in this English-focused iteration.

### Active Entry Set

The Active Entry Set is the account-scoped union of entries from Active Wordbooks. It is returned as separate word and phrase collections so clients can route them through the existing word and phrase highlight paths.

Duplicate entries in different Wordbooks count separately toward storage quotas but appear once in the Active Entry Set.

Word and phrase entries remain independently addressable inputs. Existing sentence renderers already resolve overlapping phrase spans; Shared Wordbooks must use the same deterministic renderer overlap contract rather than add a second product-specific precedence system.

## Capacity And Resource Limits

All limits are configuration values with these defaults:

| Limit | Default |
| --- | ---: |
| Wordbooks per account | 10 |
| Entries per Wordbook | 30,000 |
| Entries across all account Wordbooks | 50,000 |
| Upload size | 10 MB |
| Entry length after trim | 200 characters |

The account total counts persisted Wordbook Entry records. If `apple` exists in three Wordbooks, it consumes three entries of account capacity.

Quota checks happen after parsing and within the same transaction as insertion. If either the per-Wordbook or account quota would be exceeded, the entire import fails and writes no entries. The UI only needs a concise limit message; it does not expose rollback terminology or partial-import controls.

The system is not customer-facing, and all existing Shared Wordbook data will be deleted before deployment, so this design does not add grandfathering behavior for pre-existing over-limit accounts.

## File Import Contract

### Supported Files

- Only `.txt` and `.csv` are accepted.
- The lower-cased filename extension selects the parser.
- MIME type is diagnostic metadata and does not reject an otherwise valid file.
- Common text encodings are detected, including UTF-8 with or without BOM, UTF-16, and GBK.
- Low-confidence or failed encoding detection rejects the import instead of silently decoding with a guessed encoding.

### TXT

Each non-empty line is one complete Wordbook Entry. A line containing `take care of` produces one phrase entry and is never tokenized into three words.

### CSV

The parser searches case-insensitively for a `word`, `term`, or `phrase` header and reads only that column. If no recognized header exists, it reads the first column as entries. Other cells, including definitions and pronunciations, are not imported.

### Invalid Entries

Empty, single-character, pure numeric, and over-200-character entries are skipped. A successful response reports imported, duplicate, skipped, and final counts. File-level parse failure and quota failure reject the entire import.

A file with zero usable entries is an unusable file and returns `422`; it never creates or activates a Wordbook. A file containing usable entries that are all duplicates may succeed and may activate an existing inactive Wordbook.

### Target Wordbook

The filename without its final extension, with leading and trailing whitespace removed, is the target Wordbook name. Matching is case-insensitive while preserving the first display spelling:

- an existing normalized name receives a merge import;
- no normalized match creates a new Wordbook in the same transaction;
- merging preserves existing entries and inserts only new normalized entries;
- a successful import activates the target Wordbook.

## Backend Interface

### Atomic Import

Replace client-side create/import/activate orchestration with one multipart endpoint:

```http
POST /api/settings/wordbooks/import
Content-Type: multipart/form-data

file=<txt-or-csv>
```

Representative response:

```json
{
  "item": {
    "id": 12,
    "name": "Core",
    "is_active": true,
    "word_count": 1200,
    "phrase_count": 50,
    "entry_count": 1250
  },
  "created": true,
  "imported_count": 1250,
  "duplicate_count": 20,
  "skipped_count": 4,
  "total_count": 1250
}
```

`duplicate_count` includes duplicates repeated within the uploaded file and entries already present in the target Wordbook. `total_count` is the final persisted entry count in the target Wordbook.

The backend operation performs, in order:

1. bounded file read;
2. extension and encoding validation;
3. parsing and entry classification outside the async event loop;
4. target Wordbook lookup or creation;
5. duplicate and quota checks;
6. bulk insertion;
7. target activation;
8. Desktop Local outbox append when an actual mutation occurred and outbox is enabled;
9. one transaction commit.

Any failure before commit leaves both business data and outbox unchanged. A newly created empty Wordbook is never retained after a failed import.

The coordinated release removes the old create, split import, and bulk activation routes. There are no compatibility aliases, forwarding handlers, legacy response shapes, or dual-write paths. Generated API types and every first-party client switch to the final interfaces in the same change.

The import remains a synchronous request. A maximum-size valid import should complete within 10 seconds under the supported production database configuration. The UI shows a busy state and a concise success or error message; no task ID or background job is introduced.

An import changes the active output when it creates a populated active Wordbook, adds entries to an already active Wordbook, or changes an existing target from inactive to active. A duplicate-only import into an already active Wordbook does not append an outbox mutation or generate a command ID. Because the ETag is derived from active content, it changes naturally only when the Active Entry Set changes.

The file body is read in bounded chunks, never with an unbounded `read()`. The server reads at most the configured limit plus one byte; `Content-Length` may reject early but is not trusted as the only limit.

Encoding selection is deterministic:

1. detect UTF-8 or UTF-16 BOM;
2. attempt strict UTF-8, including plain ASCII;
3. use a directly declared detector dependency for a GBK-compatible fallback with a fixed, tested confidence threshold;
4. strictly decode with the selected encoding or reject the file.

### Single-Wordbook Activation

Replace bulk active-set updates with:

```http
PATCH /api/settings/wordbooks/{book_id}/active
Content-Type: application/json

{
  "is_active": true
}
```

The endpoint verifies ownership, updates only the requested Wordbook, appends the outbox mutation when state changes, and commits atomically.

Clients optimistically update only the affected row, disable only that row while its request is pending, restore it on failure, and show an accessible inline error. Different rows remain independently interactive.

### Listing And Deletion

Listing continues to return account-owned Wordbooks with separate word, phrase, and total counts. Deletion verifies ownership, deletes the Wordbook and entries, appends the outbox mutation when enabled, and commits atomically.

### Active Entries

The active-entry interface returns separate canonical collections:

```json
{
  "words": ["apple"],
  "phrases": ["take care of"],
  "total": 2
}
```

`words` and `phrases` contain canonical comparison values, not display spellings. Display text remains part of Wordbook storage and future detail/inspection interfaces. Clients and the shared matcher do not re-normalize imported display text independently.

The endpoint sorts canonical words and phrases, serializes them with unambiguous type and item separators, and computes a SHA-256 content hash. It emits that semantic hash as a weak ETag because gzip changes the exact representation bytes. Clients send `If-None-Match`; the server computes the current active set and returns `304` with no body when the semantic hash matches, or `200` with the complete payload otherwise. A stored ETag is never sent unless the matching account snapshot is also present. No persisted revision row or counter is introduced.

Authenticated responses include:

```http
Cache-Control: private, no-cache
Vary: Authorization, Accept-Encoding
ETag: W/"wordbooks-{sha256-content-hash}"
```

The full response must be compressed with application-wide HTTP gzip in Cloud, Self-Hosted, and Desktop sidecar paths. Compression belongs to FastAPI/deployment infrastructure, not the Wordbook router or client adapter.

## Transaction And Concurrency Rules

The top-level Wordbook command owns the transaction. Lower-level methods may flush but must not commit independently. No account-state table is added.

Database constraints remain authoritative for ownership-scoped name and entry uniqueness. Import uses conflict-safe bulk insertion and converts expected uniqueness races into stable business outcomes instead of 500 responses.

PostgreSQL takes a transaction-scoped advisory lock derived deterministically from `user_id`, then performs all account and per-Wordbook quota checks and writes under the repository's normal transaction isolation. A hash collision may serialize unrelated users but cannot weaken correctness. The lock is released automatically with the transaction and requires no persisted lock row.

SQLite Desktop Local enters through a dedicated Wordbook command transaction runner. The runner obtains a fresh connection and starts `BEGIN IMMEDIATE` before any ORM query, autoflush, or request-scoped session use, then binds the command session to that transaction. On `SQLITE_BUSY`, it discards the whole transaction and retries the complete command with a fresh transaction up to three times using short bounded backoff; exhaustion returns `503` with a stable retryable error code. Retrying only the failed statement is forbidden. The route must not perform Wordbook queries before entering this runner.

Dialect-specific conflict-safe insertion remains inside the command implementation and is covered separately. No user-visible import queue or "import already running" state is added because concurrent imports are expected to be rare.

Desktop Local outbox writes use a no-commit append operation in the same database transaction as the corresponding Wordbook change. Each command receives an immutable command ID rather than deriving identity only from payload content, so two intentional equal state changes are not accidentally collapsed. The outbox payload records the affected Wordbook identity, operation, counts, and resulting content hash where relevant. This is sufficient for local mutation tracking; the future Cloud merge design owns snapshot transfer and conflict semantics.

No-op activation and duplicate-only import into an already active Wordbook do not append outbox records. Command IDs identify actual local mutations; request retry idempotency is intentionally not introduced in this iteration.

## Client Cache And Refresh

Active Entry Sets are derived server data, not ordinary global preferences. Cache identity is:

```text
backendOrigin + userId
```

Web and Mobile must never display one cache identity while another account is active. Login, logout, account switching, account removal, and backend-origin changes select or clear the cache before rendering Shared Wordbook highlights.

Each refresh captures the selected cache identity and a selection generation. It may persist a completed response into that identity's cache, but it may publish a matcher only if the same identity and generation remain selected. Selecting a new identity synchronously detaches the previous matcher; clearing or removing an identity invalidates its in-flight refreshes.

The cached snapshot contains ETag, words, and phrases in ordinary application-private storage. No Wordbook-specific encryption layer is added. The new snapshot uses a new cache namespace, such as `shared-wordbooks-active-v2`, and never reads or converts the legacy word-only cache. On first launch after the coordinated release, clients delete or ignore the legacy key and fetch a fresh account-scoped snapshot; no cache migration adapter or dual-format write is introduced.

Clients revalidate the active-entry ETag:

- at authenticated application startup;
- when the application returns to the foreground;
- when the selected account identity or backend origin changes;
- when entering the Shared Wordbooks Settings surface;
- immediately after a successful Wordbook mutation.

Checks within a short implementation-defined window should be deduplicated. `304` reuses the local snapshot; `200` replaces the full compressed snapshot.

Entering Shared Wordbooks Settings also refreshes the Wordbook list. The active-entry request uses the current identity's ETag: `304` keeps the existing snapshot and matcher, while `200` replaces the snapshot and rebuilds the matcher asynchronously.

Content renders immediately and does not wait for a network refresh. The current account's cached highlights may appear immediately; refreshed highlights appear asynchronously when the new index is ready.

## Highlight Integration

Shared Wordbook words and phrases must work in every experience that currently consumes Shared Wordbook words:

- Web Reading;
- Web Sentence Study;
- Web unified player;
- Mobile Reading;
- Mobile unified player.

The integration must preserve the repository contract of separate word and phrase sets. It must not combine them into one generic highlight set.

Shared Wordbook phrases retain the current Shared Wordbook visual treatment and tap/lookup meaning; they must not acquire study-phrase or collocation semantics merely because matching uses shared phrase infrastructure.

Only the necessary Shared Wordbook integration should change. Existing study, unfamiliar, CET/COCA, and collocation highlight semantics remain untouched.

Matching semantics and indexing live in one pure module under `packages/shared`. It builds a token trie from the selected snapshot once and matches each sentence in one pass instead of scanning every phrase for every sentence. Web and Mobile retain only platform scheduling and rendering adapters. The shared matcher must use the same case, whitespace, apostrophe, token-boundary, and overlap rules on both platforms.

Building an index for a locally cached 50,000-entry account must:

- complete within two seconds on a representative mid-range device;
- avoid any single main-thread task longer than approximately 100 ms;
- use background or chunked construction rather than one blocking pass.

These are implementation budgets for the Shared Wordbook path, not a new cross-platform release gate. This change does not introduce a broader reading or player performance-verification project.

Shared Wordbook word and phrase inputs remain separate. The shared matcher emits deterministic spans compatible with the existing sentence renderer overlap contract; it does not invent a second Wordbook-only visual precedence rule.

## Error Contract

Use stable status classes:

- `404` for a missing or non-owned Wordbook;
- `409` for a stable name or write conflict that cannot be treated idempotently;
- `413` for a file over the configured byte limit;
- `422` for unsupported extension, encoding failure, or an unusable file;
- `500` only for unexpected server failures.

Quota errors may use `422` with a machine-readable error code that distinguishes per-Wordbook and per-account limits. User-facing messages remain concise.

## User Journey And Feedback

The Settings surface stays compact but provides a lightweight import-format help affordance near the picker:

> TXT: one entry per line. CSV: word, term, phrase, or first column. Filename becomes Wordbook name.

Import results answer what happened without exposing transaction details. A representative message is:

> Added 42 entries to Travel: 38 words and 4 phrases. 7 duplicates and 2 invalid rows skipped.

When nothing is added, the message states whether all entries were duplicates or invalid. If an inactive existing Wordbook is imported, success feedback and row state make its automatic activation visible. Default rows use the label `entries`; separate word and phrase counts remain available in the response and accessibility/detail text but are not required as permanent visual columns.

Per cache identity, the client has three user-relevant states: no snapshot, cached snapshot, and refresh failed. Content always renders. No snapshot means no Shared Wordbook highlight until refresh succeeds. Cached snapshot remains usable after a failed refresh. Settings must show a restrained "Highlights may be out of date" message while a failed refresh leaves an older snapshot in use; Reading and player surfaces remain unobstructed. Infrastructure terms such as ETag, cache identity, transaction, rollback, and outbox never appear in product UI.

## Observability And Privacy

Record structured operational fields for import requests:

- request ID;
- anonymized or internal user identifier according to existing logging policy;
- extension and byte size;
- parsed, imported, duplicate, skipped, and final counts;
- parse and database durations;
- error category;
- up to three malformed entry samples, each truncated to 100 characters;
- source line or row number when available.

Do not log the complete filename, complete file body, complete Wordbook, or more than three entry samples.

## Data Migration

The product is not customer-facing. Before deploying this coordinated release, operators will manually delete all Shared Wordbook and Wordbook Entry records in development, test, and production. The migration treats empty Wordbook tables as a deployment precondition and fails with an actionable diagnostic if any records remain; it never silently deletes data.

With that precondition, the migration changes the empty tables directly to the final schema:

- add typed word-or-phrase entries with separate display and canonical comparison values;
- add `comparison_name` while retaining `name` for display;
- remove redundant `user_id` from entries and derive ownership through the parent Wordbook;
- enforce `UNIQUE(user_id, comparison_name)`;
- enforce `UNIQUE(book_id, comparison_value)` and a checked word/phrase kind;
- leave one intentional index for each query path and remove equivalent duplicate indexes.

There is no historical data backfill, entry classification, normalized-name collision merge, over-quota grandfathering, dual schema, or compatibility read path. Existing timestamp column types retain their already-migrated UTC-aware definitions; no historical timestamp values need conversion because the tables are empty.

## Verification

### Backend Behavior

- TXT keeps each non-empty line as one word or phrase entry.
- CSV reads a recognized entry column or the first column only.
- common encodings decode correctly; low-confidence content is rejected.
- invalid entries are skipped and counted.
- a file with zero usable entries returns `422` without creating or activating a Wordbook.
- a file over 10 MB is rejected without reading the unbounded body.
- a failed new-Wordbook import leaves no empty Wordbook.
- duplicate import merges without duplicate rows.
- a newly created populated active Wordbook changes the derived ETag and appends its mutation atomically.
- name matching trims and is case-insensitive while preserving display case.
- per-Wordbook 30,000 and account 50,000 limits are enforced atomically.
- account ownership protects list, import, activation, deletion, and active entries.
- single-Wordbook activation does not overwrite another Wordbook's state.
- business data and Desktop Local outbox succeed or fail together.
- the derived ETag changes if and only if canonical active-entry output changes.
- no-op import and activation do not append outbox records.
- active entries return deduplicated words and phrases separately.

### Client Behavior

- Web and Mobile call the atomic import interface once per user import.
- import success refreshes list and current-account active entries.
- account switch never renders the previous account's cached entries.
- a stale in-flight refresh cannot publish after cache identity selection changes.
- offline startup uses only the current cache identity.
- an unchanged ETag avoids downloading the full snapshot.
- entering Shared Wordbooks Settings refreshes the list and applies active-entry changes only when the ETag has changed.
- content renders before a slow refresh completes.
- words and phrases highlight on every listed Web and Mobile surface.
- Shared Wordbook phrases preserve Wordbook styling and lookup behavior rather than study/collocation semantics.
- shared matcher contract tests cover repeated whitespace, curly apostrophes, hyphens, punctuation, token boundaries, and overlaps on Web and Mobile.
- rapid activation of different Wordbooks does not lose either update.
- concise upload, format, and quota errors are visible and accessible.
- Settings indicates when a failed refresh leaves an older snapshot in use.
- the coordinated release ignores or deletes the legacy word-only cache and never publishes it through the new matcher.

### Non-Functional Checks

- maximum valid import completes within the 10-second target.
- targeted diagnostics should confirm that a 50,000-entry cached index is consistent with the two-second and approximately 100 ms budgets; this is not a formal cross-platform gate in this iteration.
- full active-entry responses are compressed.
- logs obey the three-sample and 100-character privacy limits.
- PostgreSQL integration coverage verifies locking, conflict-safe insertion, quotas, and transaction atomicity; SQLite coverage verifies Desktop Local behavior separately.
- SQLite coverage enters `BEGIN IMMEDIATE` before ORM use and retries the complete command on `SQLITE_BUSY`.
- migration coverage verifies the empty-table precondition and its actionable failure when records remain.
- migration coverage verifies the final columns, constraints, and index inventory without historical-data fixtures.
- route coverage verifies that obsolete create, split import, and bulk activation interfaces are absent.

## Implementation Order

1. Document and execute the pre-deployment Shared Wordbook data purge in every environment, then add the final typed entry schema, quotas, normalized names, and empty-table migration.
2. Implement bounded parsing, encoding detection, and the atomic import command.
3. Move Desktop Local outbox writes into Wordbook transactions.
4. Add single-Wordbook activation and revised active-entry interfaces.
5. Replace duplicate Web/Mobile request definitions with one generated-type-backed adapter in `packages/api`; keep only platform-specific multipart file construction local.
6. Add one account-scoped active-entry snapshot module with identity selection, current snapshot access, refresh, and clear operations.
7. Add the shared indexed matcher and connect word and phrase sets to all existing Shared Wordbook highlight surfaces.
8. Add focused backend, Web, Mobile, and Desktop Local behavior verification plus targeted Shared Wordbook diagnostics.
9. Remove obsolete backend routes, client parsers, split-flow orchestration, legacy cache reads, and old cache keys.
