# Local-First Source Library Design

## Context

`/sources?tab=library` currently presents active source subscriptions as the library. The backend already provisions built-in local sources for each user:

- `builtin:reading:local`
- `builtin:visual-reading:local`
- `builtin:audiobook:local`

Local content is scanned from `CONTENT_ROOT/library/books`, `CONTENT_ROOT/library/comics`, and `CONTENT_ROOT/library/audiobooks`. Older remote reading subscriptions and their completed EPUB downloads still live under the subscription/download model. Completed remote EPUB files are stored under `CONTENT_ROOT/downloads/reading/{item_id}` and are authorized through `download_records`, so hiding the old subscriptions in the UI would not be a real local-first migration.

## Goal

Make the Source Library local-first in both UI and data ownership:

- Library shows local source collections as the primary reading/comic/audiobook entry points.
- Completed remote reading downloads are imported into the local book library.
- Local book scanning and persistent content indexing become the source of truth for migrated EPUB content.
- Old remote reading subscriptions no longer appear in Library after migration.
- The migration is explicit, idempotent, and suitable for production data.

## Non-Goals

- Do not migrate podcast subscriptions; podcast already has separate library/search/download flows.
- Do not import remote items that were never downloaded.
- Do not run file-moving data migration from Alembic. Alembic remains schema-only for this change.
- Do not delete original downloaded EPUBs during the first migration pass.

## Approach

Add an operational migration script, for example `scripts/migrate_remote_downloads_to_local_library.py`, that supports dry-run and apply modes.

The script scans completed server filesystem download records for remote reading books:

- `DownloadRecord.status == "completed"`
- `DownloadRecord.storage_backend == "server_fs"`
- `SourceItem.item_type == "book"`
- `ContentSource.source_type == "reading"`
- `ContentSource.source_id != "builtin:reading:local"`

For each candidate, the script validates the source file path, derives a stable destination under `CONTENT_ROOT/library/books`, and copies the EPUB there. Destination naming should be deterministic and collision-safe, using source/item metadata plus a sanitized filename. If a destination already exists with the same size or checksum, the migration should skip it as already imported. If a destination conflicts, the script should create a suffixed filename rather than overwrite user content.

After copying files, run the existing content index rebuild for reading:

```powershell
uv run python scripts/rebuild_content_index.py --scope reading
```

This refreshes the built-in local reading source and writes `source_items` / `source_item_units` for the migrated local books.

Remote reading subscriptions should be disabled only after the import succeeds. This should be an explicit script option such as `--disable-remote-reading-subscriptions`, so production can run copy/index verification before changing subscription visibility.

## Frontend Behavior

`/sources?tab=library` should treat built-in local sources as the library source set. Non-built-in subscriptions should not be shown in the Library selector.

The empty-state copy should explain the local content directories and refresh/index action path, rather than saying there are no subscribed sources. Local sources may remain visible even when empty so users can discover where to put content.

## Production Migration Runbook

Production migration must protect both database state and persisted files.

1. Create a SQL backup with the production backup script.
2. Create a backup or snapshot of the persistent `app-data` volume, because `CONTENT_ROOT` is stored under `/var/lib/lumoralingo/content` in production Docker.
3. Deploy code containing the migration script and local-first UI changes, but do not immediately disable old remote reading subscriptions.
4. Run dry-run inside the app runtime:

```powershell
uv run python scripts/migrate_remote_downloads_to_local_library.py --dry-run
```

5. Review candidate counts, missing files, duplicate destinations, and conflicts.
6. Run apply mode:

```powershell
uv run python scripts/migrate_remote_downloads_to_local_library.py --apply
```

7. Rebuild the reading index:

```powershell
uv run python scripts/rebuild_content_index.py --scope reading
```

8. Verify API behavior:

- `GET /api/subscriptions`
- `GET /api/content/source-summary?collection=reading`
- `GET /api/content/catalog/epub`
- Opening a migrated book in Reading and Sentence Study.

9. Disable old remote reading subscriptions after verification:

```powershell
uv run python scripts/migrate_remote_downloads_to_local_library.py --apply --disable-remote-reading-subscriptions
```

The script should print a JSON summary and exit non-zero on hard failures. Missing source files should be reported as skipped unless a strict flag is supplied.

## Data Safety

- The script must be idempotent.
- It must not overwrite existing files in `library/books`.
- It must not delete files from `downloads/reading` in the initial version.
- Subscription disabling should happen only after successful import or by explicit separate run.
- File path validation must reject absolute/path-traversal destinations.
- The script should support user scoping for emergency partial migrations, while defaulting to all users.

## Testing

Backend tests should cover candidate selection, destination collision handling, dry-run behavior, idempotent re-run behavior, and explicit remote subscription disabling.

Frontend tests should cover local-only source visibility and the empty local library state.

Manual verification should include a local completed remote EPUB download migrated into `CONTENT_ROOT/library/books`, index rebuild, and opening the migrated book.
