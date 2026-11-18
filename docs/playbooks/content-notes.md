# Content Notes Backend

This playbook defines the backend contract for user-authored notes attached to reading content. The client UI is intentionally separate; Web and Electron can consume the same HTTP API later.

## Ownership And Boundaries

- `content_notes` is the source of truth for reading notes.
- PDF highlights remain in `content_annotations`; do not encode reading notes as fake PDF pages, rectangles, or colors.
- HTTP mapping lives in `app/api/routers/content_interfaces/content_notes.py`.
- Validation and persistence orchestration live in `app/services/content/core/content_note_service.py`.
- Request/response contracts live in `app/models/content/content_note_schemas.py`.
- EPUB reindex migration lives in `app/services/content/reading/content_note_locator_migration.py` and is invoked by `epub_unit_migration.py`.

## Supported Content

The initial contract supports sentence-based `epub` and user-owned `plain_text` units.

Every create/list request resolves the requested unit through `resolve_content_unit_progress_metadata`. This enforces source access, rejects non-sentence units, resolves retained EPUB aliases, checks sentence bounds, and stores the current canonical `source_id`.

A note stores both:

- `source_id`: the canonical unit/chapter identity used for unit-scoped queries and jumps.
- `item_id`: the stable parsed content-item identity used for whole-item note lists.

## Local replay

The shared local-data notes owner persists note content and a typed command in one
transaction. `/api/content/notes/local-command` keeps an exact operation receipt
with the existing UUID/expected-version mutation. Lost responses replay safely;
a version conflict preserves the local body and marks it for explicit resolution.
`GET /api/content/notes/sync` returns account-owned notes and explicit tombstones
in bounded UUID-keyset pages. The next cycle revisits earlier UUIDs, so concurrent
updates are eventually observed without treating missing offset rows as deletes.
Pending/conflicted local bodies remain protected from remote ingestion.
No client chooses the server's canonical locator. A pending new note keeps its
captured anchor separately until the server returns a canonical note. Backend-only
notes support does not imply a new Mobile editor in this migration.

## Note Identity And Versions

- IDs are client-supplied or server-generated UUIDs, stored as 36-character strings. A client-supplied UUID makes future offline creation and merge identity deterministic.
- A note starts at `version = 1`.
- `PATCH` and `DELETE` require the caller's `expected_version`.
- A stale write returns HTTP 409 with `content_note_version_conflict` and the current version.
- Delete creates a soft-delete tombstone by setting `deleted_at` and incrementing the version. Normal reads and lists exclude tombstones.
- Note bodies are trimmed, nonblank Unicode strings capped at 20,000 code points. The backend does not interpret the body as HTML or Markdown.

## Locator Contract

Locators are typed JSON with `version = 1` and one of three kinds:

- `chapter`: a note about the current unit without a sentence anchor.
- `sentence`: a note anchored to one sentence and its captured sentence text.
- `text_range`: a note anchored to one range inside one sentence.

The v1 text-range contract is deliberately single-sentence. Multi-sentence ranges need a future locator version because a reindex can split the range across canonical units.

Text-range offsets use `offset_unit = "unicode_code_point"`. Browser clients must convert DOM/JavaScript UTF-16 offsets to Unicode code-point offsets before sending the request. The server derives `exact`, `prefix`, and `suffix` from `sentence_text`; it does not trust caller-supplied quote-selector text.

The service derives authoritative locator context where the index has it:

- `document_path`, `href`, `toc_href`
- `start_fragment`, `end_fragment`
- `physical_sentence_index`

Optional `render_hint` values (`block_id`, `anchor_id`, `source_fragment`) are non-authoritative fast-path hints supplied by a renderer. A client must fall back to canonical `source_id + sentence_index` and quote matching when a hint drifts.

`quote` is the immutable captured text shown with the note. Locator sentence text and offsets can be updated during a safe EPUB reindex while the captured quote remains intact.

## HTTP API

All routes require the normal authenticated user dependency.

| Method   | Route                                        | Behavior                                                     |
| -------- | -------------------------------------------- | ------------------------------------------------------------ |
| `POST`   | `/api/content/notes`                         | Create a chapter, sentence, or text-range note; returns 201. |
| `GET`    | `/api/content/notes`                         | List active notes for a canonical unit or whole item.        |
| `GET`    | `/api/content/notes/{id}`                    | Read one active note owned by the caller.                    |
| `PATCH`  | `/api/content/notes/{id}`                    | Update the body with optimistic concurrency.                 |
| `DELETE` | `/api/content/notes/{id}?expected_version=N` | Create a versioned tombstone.                                |

List query parameters:

- `source_type=epub|plain_text`
- `source_id=<current or retained-alias unit ID>`
- `scope=unit|item` (default `unit`)
- `limit=1..200` (default 100)
- `offset>=0`

The list response returns `resolved_source_id`, `item_id`, `total`, `limit`, and `offset` so a client can detect canonicalization and paginate deterministically.

## EPUB Reindex Safety

`EPUB_REFERENCE_MIGRATION_POLICY_VERSION = 3` includes active content notes in the same nested transaction as progress and review reference migration.

- Sentence and text-range notes resolve through retained unit aliases with strict anchors.
- A unique captured sentence match can correct an approximate sentence position.
- A text-range migration must find the captured `exact` quote exactly once in the target sentence before recomputing offsets.
- Renderer hints are cleared during migration.
- Context from an approximate alias segment is cleared when exact-text recovery chooses another sentence, rather than persisting a wrong document coordinate.
- A chapter note can migrate only when every retained alias path converges on one terminal unit. A chapter split across multiple target units is a conflict.
- Unmapped notes or ambiguous/conflicted locators abort artifact activation. Existing units and notes remain unchanged.
- Soft-deleted tombstones do not block content reindexing.

Never silently drop, duplicate, or approximately relocate a user-authored note when its selected quote cannot be proven.

## Desktop Local-Only Behavior

Create, update, delete, and automatic locator migration append `versioned_user_authored_record` entries to the Desktop local mutation outbox when Local-Only SQLite is active. The note mutation and note row are flushed in the same database transaction.

The default Local-Only JSON backup normally strips source content bodies. It explicitly preserves `content_notes.body` and note-mutation `payload_json.body`, because those values are user-authored primary data. Source/media bodies and local paths remain excluded.

The outbox defines merge intent; do not promise cross-device/cloud synchronization until the merge/upload worker is implemented and verified end to end.

## Schema And Verification

PostgreSQL schema changes use Alembic revision `d4e9a1b7c602`. Desktop Local-Only SQLite uses the ordered migration ledger in `app/db/local_schema.py`; its baseline creates the table, followed by the one-time Sentence and Reading legacy migrations. The compatibility marker is `desktop-local-sqlite-v4`; it is not a substitute for the ledger. See [database management](database-management.md).

After changing Pydantic contracts, run:

```bash
pnpm turbo gen:types
```

Focused backend verification:

```bash
uv run pytest \
  tests/test_content_notes_router_unit.py \
  tests/test_epub_unit_migration.py \
  tests/test_desktop_local_backup_service.py \
  tests/test_local_sqlite_schema_unit.py -q
```
