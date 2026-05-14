---
name: Content Source Subscriptions V1
description: Use when changing discover/subscription/shelf/download flows, per-user content access control, or storage and caching contracts for source subscriptions.
---

# Content Source Subscriptions v1

> **When to use**: 修改 `discover/subscriptions/shelf/downloads` API、来源订阅流程、或下载与访问控制策略时。

## API Surface

- Discover APIs: `GET /api/discover/sources`, `GET /api/discover/sources/{source_id}`.
- Subscription APIs: `POST /api/subscriptions`, `GET /api/subscriptions`, `DELETE /api/subscriptions/{subscription_id}`.
- Shelf APIs: `GET /api/subscriptions/{subscription_id}/shelf`, `POST /api/subscriptions/{subscription_id}/refresh`, `GET /api/shelf/items/{item_db_id}/modes`, `POST /api/shelf/items/{item_db_id}/prepare-mode`, `POST /api/shelf/items/{item_db_id}/open`.
- Download APIs: `POST /api/shelf/items/{item_db_id}/download`, `GET /api/downloads`, `GET /api/downloads/{download_id}`, `POST /api/downloads/{download_id}/verify`, `DELETE /api/downloads/{download_id}`.

## Service / Router Boundaries

- Discover + subscription routes are in `app/api/routers/content_interfaces/source_subscriptions.py`.
- Subscription persistence uses `content_sources` + `user_source_subscriptions` through `app/services/content/source_subscription_service.py`.
- Shelf mode capability tri-state is `native|derivable|unsupported`.
- Web entry is `apps/web/src/views/SourceSubscriptionsView.tsx` (`/sources` orchestration).

## Discover Source Contracts

- v1 prefers remote discover index from `settings.DISCOVER_SOURCES_INDEX_URL` (default GitHub raw JSON).
- Podcast discover fallback source id format: `podcast:rss:<base64url(rss_url)>`.
- Built-in reading JSON source supports `items_url` with `items[]`; legacy `books[]` is tolerated and normalized.

## Download Record and Verify Contracts

- `download_records` is status source of truth.
- Native downloads use shared artifact record (`download_records.user_id="__lumoralingo_shared_download__"`) + shared local path per `(item_db_id, mode)`; each user still has personal status/history rows.
- `GET /api/downloads*` performs fast file presence/size checks and auto-flips missing files to `missing`.
- `POST /api/downloads/{download_id}/verify?strict=true` adds checksum verification (`sha256`) on top of fast checks.
- Derivable `podcast_intensive` preparation writes mode-scoped `download_records` statuses (`queued/downloading/completed/failed`).

## Storage Root and Path Contracts

- Unified download root: `CONTENT_DOWNLOAD_DIR` (default `~/.lumoralingo/downloads`).
- Native reading path: `<CONTENT_DOWNLOAD_DIR>/epub/{item_id}`.
- Native podcast shared artifact path: `<CONTENT_DOWNLOAD_DIR>/podcasts/__lumoralingo_shared_download__/...`.
- EPUB provider catalog root defaults to `<CONTENT_DOWNLOAD_DIR>/epub` (or `EPUB_LIBRARY_DIR` override).
- Converted local EPUB cache defaults to `<CONTENT_DOWNLOAD_DIR>/.lumoralingo/converted-epub` (`LOCAL_CONVERTED_EPUB_DIR` override).
- Desktop setting `desktopContentDownloadDir` is persisted in desktop snapshot and injected as backend `CONTENT_DOWNLOAD_DIR`, `LOCAL_RESOURCES_DIR`, and `LOCAL_CONVERTED_EPUB_DIR` for managed runtime.

## Access Control Rules (Critical)

- Reading catalog and bundle endpoints (`/api/content/catalog/epub`, `/api/content/units/epub/{item_id}`, `/api/content/units/epub/{item_id}/with-status`, `/api/content/bundle`, `/api/content/asset`) must enforce per-user EPUB access by completed user download records (plus `local/*` built-in library files).
- `/api/content/asset` supports access-token header and refresh-token cookie fallback (`get_current_user_id_with_access_or_refresh`) so authenticated `<img>` loading still respects per-user checks.
- Shelf open guard: `/api/shelf/items/{item_db_id}/open` for `book` reading/sentence-study requires completed user-native download record.

## Built-in Local Sources

- Backend auto-provisions per-user built-in local subscriptions:
  - `builtin:reading:local`
  - `builtin:audiobook:local`
- Built-in local subscriptions are always active and cannot be unsubscribed (`DELETE /api/subscriptions/{id}` returns 400).
- Storage split:
  - remote downloads stay under `CONTENT_DOWNLOAD_DIR`
  - built-in local reading scans unified `LOCAL_RESOURCES_DIR` for Calibre-style book folders and simple local book files
  - built-in local audiobooks still scan `LOCAL_AUDIOBOOK_LIBRARY_DIR` (default `<LOCAL_RESOURCES_DIR>/audiobooks`)
- Local reading format contract:
  - EPUB is native when already readable by the EPUB provider; external local EPUBs can be copied into the managed cache on open.
  - MOBI/AZW/AZW3 are catalog-visible as derivable and materialize to EPUB through Calibre `ebook-convert` before Reading/Sentence Study opens.
  - PDF remains catalog-visible but unsupported for Reading/Sentence Study until a separate PDF design exists.
  - Converted EPUBs use the `local-cache/` EPUB provider prefix and must not be written into user/Calibre source folders.

## Web UX Contracts for Podcast Source in Library

- In `/sources?tab=library`, when active source is subscribed `podcast`, detail panel should render podcast channel discovery/search (same source as `/podcast/search`) instead of shelf item cards.
- Reuse `apps/web/src/components/podcast/PodcastChannelDiscovery.tsx` for both `/podcast/search` and podcast-in-library mode to avoid behavior drift.

## Remote Fetch Reliability and GitHub Auth

- Discover index and `items_url` fetchers attach `Authorization: Bearer <GITHUB_TOKEN>` for GitHub hosts (`raw.githubusercontent.com`, `api.github.com`, `github.com`) when `GITHUB_TOKEN` is configured.
- Remote discover/index fetches use in-memory TTL cache (`DISCOVER_REMOTE_CACHE_TTL_SECONDS`, default 300s) and may fall back to stale payload on transient failures.
- Stale-while-refresh behavior: stale cache can return immediately while backend refreshes in background with per-URL single-flight dedupe.
- Discover page load contract: `/sources?tab=discover` should avoid duplicate initial fetches; bootstrap fetches run in parallel (`subscriptions`, `downloads`, `discover`), and search-triggered fetch only on explicit submit.
