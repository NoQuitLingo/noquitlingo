---
name: Content Source Subscriptions V1
description: Use when changing known-source subscription/shelf/download flows, per-user content access control, or storage and caching contracts for source subscriptions.
---

# Content Source Subscriptions v1

> **When to use**: 修改 `subscriptions/shelf/downloads` API、已知来源订阅流程、或下载与访问控制策略时。

## API Surface

- Source detail compatibility API: `GET /api/discover/sources/{source_id}` resolves a known `source_id` for subscription/library detail paths. There is no public browse/list Discover API.
- Subscription APIs: `POST /api/subscriptions`, `GET /api/subscriptions`, `DELETE /api/subscriptions/{subscription_id}`.
- Shelf APIs: `GET /api/subscriptions/{subscription_id}/shelf`, `POST /api/subscriptions/{subscription_id}/refresh`, `GET /api/shelf/items/{item_db_id}/modes`, `POST /api/shelf/items/{item_db_id}/prepare-mode`, `POST /api/shelf/items/{item_db_id}/open`.
- Download APIs: `POST /api/shelf/items/{item_db_id}/download`, `GET /api/downloads`, `GET /api/downloads/{download_id}`, `POST /api/downloads/{download_id}/verify`, `DELETE /api/downloads/{download_id}`.

## Service / Router Boundaries

- Source detail + subscription routes are in `app/api/routers/content_interfaces/source_subscriptions.py`.
- Subscription persistence uses `content_sources` + `user_source_subscriptions` through `app/services/content/source_subscription_service.py`.
- Shelf mode capability tri-state is `native|derivable|unsupported`.
- Web entry is `apps/web/src/views/SourceSubscriptionsView.tsx` (`/sources` orchestration).

## Known Source Contracts

- Known remote reading/audiobook source metadata resolves from `settings.DISCOVER_SOURCES_INDEX_URL` (default GitHub raw JSON) when creating subscriptions or loading source detail.
- Podcast source id format: `podcast:rss:<base64url(rss_url)>`.
- Built-in reading JSON source supports `items_url` with `items[]`; legacy `books[]` is tolerated and normalized.

## Download Record and Verify Contracts

- `download_records` is status source of truth.
- Native downloads use shared artifact record (`download_records.user_id="__lumoralingo_shared_download__"`) + shared local path per `(item_db_id, mode)`; each user still has personal status/history rows.
- `GET /api/downloads*` performs fast file presence/size checks and auto-flips missing files to `missing`.
- `POST /api/downloads/{download_id}/verify?strict=true` adds checksum verification (`sha256`) on top of fast checks.
- Derivable `podcast_intensive` preparation writes mode-scoped `download_records` statuses (`queued/downloading/completed/failed`).

## Persistent Content Index Contracts

- File parsing for Reading EPUB, visual-reading ZIP/CBZ, and Audiobook catalog/unit metadata belongs to background content indexers, not `/nav` request paths.
- `source_items` is the item-level index for books, comics, audiobooks, and podcast-adjacent source shelves.
- `source_item_units` is the unit-level index for chapters/pages/tracks. Nav-facing continue, source-summary, catalog, units, and progress metadata paths should read this table instead of provider scans.
- `content_index_states` stores per-scope generation/status/rerun state. Repeated scans are idempotent; stale cleanup only runs after successful scans and only for the latest generation.
- Manual rebuild command:
  ```powershell
  uv run python scripts/rebuild_content_index.py --scope all
  ```
- Supported rebuild scopes are `reading`, `visual-reading`, `audiobook`, and `all`. The script runs synchronously, prints JSON stats, and exits non-zero if any selected scope fails.
- User-level aggregate responses (`/api/content/continue`, `/api/content/source-summary`) use in-memory stale-while-revalidate caching: fresh for 30 seconds, stale for 15 minutes, with refresh builders opening their own DB sessions.

## Storage Root and Path Contracts

- Public content storage config is `CONTENT_ROOT` (default `<USER_HOME>/content`).
- Backend derives library, download, cache, and staging paths from `app/services/content/resource_paths.py`.
- Native reading downloads persist under `CONTENT_ROOT/downloads/reading/{item_id}`.
- Native podcast shared artifacts persist under `CONTENT_ROOT/downloads/podcasts/__lumoralingo_shared_download__/...`.
- EPUB provider catalogs downloaded reading plus converted local-book cache.
- Converted local EPUB cache lives under `CONTENT_ROOT/cache/converted-epub` and uses the `local-cache/` EPUB provider prefix.
- Desktop setting `desktopContentDownloadDir` is persisted in desktop snapshot and injected as backend `CONTENT_ROOT`; backend owns all child path layout.

## Access Control Rules (Critical)

- Reading catalog and bundle endpoints (`/api/content/catalog/epub`, `/api/content/units/epub/{item_id}`, `/api/content/units/epub/{item_id}/with-status`, `/api/content/bundle`, `/api/content/asset`) must enforce per-user EPUB access by completed user download records or managed `local-cache/` local-book materializations.
- `/api/content/asset` supports access-token header and refresh-token cookie fallback (`get_current_user_id_with_access_or_refresh`) so authenticated `<img>` loading still respects per-user checks.
- Shelf open guard: `/api/shelf/items/{item_db_id}/open` for `book` reading/sentence-study requires completed user-native download record.

## Built-in Local Sources

- Backend auto-provisions per-user built-in local subscriptions:
  - `builtin:reading:local`
  - `builtin:audiobook:local`
- Built-in local subscriptions are always active and cannot be unsubscribed (`DELETE /api/subscriptions/{id}` returns 400).
- Storage split:
  - remote Reading downloads stay under `CONTENT_ROOT/downloads/reading`
  - podcast offline audio/cache stays under `CONTENT_ROOT/downloads/podcasts`
  - built-in local Reading scans `CONTENT_ROOT/library/books` for Calibre-style book folders and simple local book files
  - comics scan `CONTENT_ROOT/library/comics`
  - built-in local audiobooks scan `CONTENT_ROOT/library/audiobooks`
- Local reading format contract:
  - EPUB is native when already readable by the EPUB provider; external local EPUBs can be copied into the managed cache on open.
  - MOBI/AZW/AZW3 are catalog-visible as derivable and materialize to EPUB through Calibre `ebook-convert` before Reading/Sentence Study opens.
  - Default production Docker images include `ebook-convert`; custom slim/manual runtimes must provide it on `PATH` or configure `EBOOK_CONVERT_BINARY`.
  - Missing `ebook-convert` should leave convertible local books unsupported until Calibre is installed or `EBOOK_CONVERT_BINARY` points to a working converter; do not count those items as directly usable Reading/Sentence Study content.
  - PDF remains catalog-visible but unsupported for Reading/Sentence Study until a separate PDF design exists.
  - Converted EPUBs use the `local-cache/` EPUB provider prefix and must not be written into user/Calibre source folders.

## Local-First Source Library Migration

- `/sources?tab=library` is local-first and should show built-in local sources, not arbitrary remote subscriptions.
- Completed remote Reading downloads can be imported into `CONTENT_ROOT/library/books` with:
  ```powershell
  uv run python scripts/migrate_remote_downloads_to_local_library.py --dry-run
  uv run python scripts/migrate_remote_downloads_to_local_library.py --apply
  ```
- Disable old remote Reading subscriptions only after reviewing dry-run/apply results:
  ```powershell
  uv run python scripts/migrate_remote_downloads_to_local_library.py --apply --disable-remote-reading-subscriptions
  ```
- After importing remote downloads, rebuild the Reading index:
  ```powershell
  uv run python scripts/rebuild_content_index.py --scope reading
  ```
- The migration script is operational data migration, not Alembic. It must remain idempotent and must not delete original files from `CONTENT_ROOT/downloads/reading`.

## Web UX Contracts for Podcast Source in Library

- In `/sources?tab=library`, when active source is subscribed `podcast`, detail panel should render podcast channel discovery/search (same source as `/podcast/search`) instead of shelf item cards.
- Reuse `apps/web/src/components/podcast/PodcastChannelDiscovery.tsx` for both `/podcast/search` and podcast-in-library mode to avoid behavior drift.

## Remote Fetch Reliability and GitHub Auth

- Remote source index and `items_url` fetchers attach `Authorization: Bearer <GITHUB_TOKEN>` for GitHub hosts (`raw.githubusercontent.com`, `api.github.com`, `github.com`) when `GITHUB_TOKEN` is configured.
- Remote source index fetches use in-memory TTL cache (`DISCOVER_REMOTE_CACHE_TTL_SECONDS`, default 300s) and may fall back to stale payload on transient failures.
- Stale-while-refresh behavior: stale cache can return immediately while backend refreshes in background with per-URL single-flight dedupe.
