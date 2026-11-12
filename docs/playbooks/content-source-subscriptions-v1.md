---
name: Content Source Library Runtime
description: Use when changing source-summary, local source library, shelf-item open/download flows, per-user content access control, or storage and caching contracts for source items.
---

# Content Source Library Runtime

> **When to use:** Changing source summaries, the local source library, shelf-item open/download APIs, or download and access-control policy.

## API Surface

- Discover source APIs under `/api/discover/sources*` have been removed. Source library surfaces are local-first.
- Source summary API: `GET /api/content/source-summary` returns nav-facing local-first source previews.
- Local source library API: `GET /api/content/local-source-library` returns local-first collection and item detail payloads.
- Local source library search uses `search_query`; matching is normalized, case-insensitive, multi-term AND across item metadata and folder paths, and runs before pagination. Use the `item_id` filter when resolving a persisted/deep-linked source card without walking every page. With `source_id=builtin:reading:local`, it also accepts stored EPUB book/filename aliases through the existing access-controlled identity resolver and returns the canonical shelf item; clients must retain that canonical identity rather than equating the requested alias with the returned `item_id`.
- Shelf item APIs: `GET /api/shelf/items/{item_db_id}/modes`, `POST /api/shelf/items/{item_db_id}/prepare-mode`, `POST /api/shelf/items/{item_db_id}/open`.
- Download APIs: `POST /api/shelf/items/{item_db_id}/download`, `GET /api/downloads`, `GET /api/downloads/{download_id}`, `POST /api/downloads/{download_id}/verify`, `DELETE /api/downloads/{download_id}`.
- Managed learning-content import APIs: Reading one-shot `POST /api/content/uploads`; audiobook session create/list/get/chunk/complete/cancel under `/api/content/uploads/sessions`; private claim history/get. Account-only removal uses `DELETE /api/content/library-entries/{kind}/{item_id}` (`reading|comic|audiobook`); there is no global upload-delete product route. See `docs/playbooks/content-upload.md`.
- RSS audiobook preview/subscription/refresh and the composed authenticated
  Audio library live under `/api/content/audiobook`. This is an
  audiobook-specific membership system, not a revival of the removed generic
  content-source subscription API. See `docs/playbooks/audiobook-system.md`.

## Service / Router Boundaries

- Source summary and local source library routes are in `app/api/routers/content_interfaces/source_subscriptions.py`.
- Generic content-source subscription persistence was removed; runtime
  indexed identity uses `content_sources`, `source_items`, and `source_item_units`;
  imported-content admission uses active `library_entries`. Device/download
  records are not permission grants. The domain-owned `audiobook_subscriptions` table is a
  narrow exception for user membership in shared RSS audiobook editions; it
  does not restore generic source subscriptions or attest device downloads.
- Shelf mode capability tri-state is `native|derivable|unsupported`.
- Upload lifecycle, deduplication, claims, filesystem publication, recovery, and removal belong to `app/services/content/upload/`; routers must not reproduce that orchestration.
- `/sources` and `/(tabs)/sources` are absent; there are no redirects or aliases.

## Books Library Entrance

- Library category navigation exposes Books, Audiobooks, and Comics, while Podcasts is a separate top-level destination immediately after Library. On Mobile, `/(tabs)/library` retains all three roots in the same native horizontal pager used by Podcast chrome; presses and swipes change the active pane without remounting its domain-owned read model. Route category parameters are entry commands, not in-hub selection state or conditional rendering. Inactive panes are non-interactive and hidden from accessibility. The Books shelf alone consumes `builtin:reading:local`; the local-source Audio and Comics shelves are not user-facing category libraries.
- Books uses short, reduced-motion-aware transitions without remounting the shelf for navigation or image readiness. Both Web and Mobile publish admitted titles/actions independently of cover loading, decoding, and display.
- Web keeps `AppTopNav`, `LibraryCategoryNav`, and structured Books skeletons through route-module and cold JSON waits. Once metadata is admitted, cards are visible and actionable: there is no whole-shelf cover cohort, inert wrapper, or reveal timer. Retain image-only fades and keyed lazy/cache admission; known artwork uses a neutral placeholder until settlement. An explicit Books page starts alongside directory/state reads; collection controls remain pending until directory metadata is known. See `client-read-cache.md`.
- Mobile keeps one visible Books `SourceShelfGrid` mounted through directory/page loading, empty results, and loaded rows. Keep search and compact Add/Refresh controls together in one row in that list, with counts only in collection chips; the visible category label comes from shared category navigation rather than a repeated hero title. Category navigation is separate from source data and remains visible on failure. Never replace navigation or search with loading skeletons or fabricate zero counts. Loading uses two-column skeleton rows in the same virtualized data layer, not a separate full-screen loader or a tall `ListEmptyComponent` replaced by rows. Books, Audiobooks, and Comics share the same cover-card skeleton geometry; a category switch must retain the mounted pane and its current loading/resolved presentation. Never hide the list behind focus, viewability, image-cohort readiness, or a timer. Preserve virtualization and scroll restoration; only actual account scope changes remount the shelf.
- Each mobile `SourceShelfItemCard` publishes admitted titles, status, and detail actions immediately, retaining a cover-only skeleton until native `onDisplay` or terminal settlement. Cold JSON still uses full-card skeleton rows with two reserved title lines. The image-ready fade is standard-duration and reduced-motion-aware; metadata arrival must not consume it. No directional slide, scale, or whole-card hiding. Terminal unavailability settles to a generated cover, never a provider-URL fallback. Key local display state by item/cover identity so recycled rows and late native callbacks cannot reveal another book's image; LegendList may reuse the outer card component.
- A Books collection switch must not project React Query placeholder pages from the previous infinite-query identity into the newly selected collection. Keep the mounted list and controls, but show the new page family's skeleton until its own admitted head is available. Stamp each row's source/collection identity into its data, and derive LegendList keys from that immutable row identity. `extraData` and new keys alone are not an atomic withdrawal: LegendList can commit the new header before publishing recycled row data in a layout effect. A selected-collection React context must reach already-mounted rows directly; mismatched rows render skeletons (no old images or actions) in the same commit as the header. Keep the list/header mounted. Test this with the real LegendList and inspect the header commit before settling recycler updates, in both directions and for warm as well as delayed pages. Do not layer a separate metadata-driven row entrance over image-ready card motion.
- Size the native image and cover-only overlay with `StyleSheet.absoluteFill`: the pinned React Native no longer exports `absoluteFillObject`, and an unsized image never displays even when its cached file is ready. Do not add a second Expo image fade beneath the card reveal.
- Mobile Books shelf covers mount with stable token-free URLs even while the separate token lookup is pending. `CachedCoverImage` owns authenticated cache reads; optional fresh headers may support direct fallback but must not gate a local-file restoration or change the image identity with token query parameters. Terminal denial settles the local placeholder without invoking provider-URL fallback callbacks.

## Known Source Contracts

- Podcast source id format: `podcast:rss:<base64url(rss_url)>`.
- Remote Economist/New Yorker/Atlantic/Wired known sources and their Discover JSON maintenance workflow have been removed. Source library surfaces are local-first.

## Download Record and Verify Contracts

- `download_records` is status source of truth.
- Native downloads use shared artifact record (`download_records.user_id="__lumoralingo_shared_download__"`) + shared local path per `(item_db_id, mode)`; each user still has personal status/history rows.
- `GET /api/downloads*` performs fast file presence/size checks and auto-flips missing files to `missing`.
- `POST /api/downloads/{download_id}/verify?strict=true` adds checksum verification (`sha256`) on top of fast checks.
- Derivable `podcast_intensive` preparation writes mode-scoped `download_records` statuses (`queued/downloading/completed/failed`).

## Persistent Content Index Contracts

- Rebuilding Reading EPUB/PDF, visual-reading, and Audiobook metadata belongs to the App-owned `ContentIndexService` and `ManagedRebuilds`, not `/nav` or bundle read paths. Startup, periodic work and internal maintenance select existing stale managed publications through SQL; none discovers files, imports operator folders or performs a shallow filesystem refresh.
- `source_items` is the item-level index for books, comics, audiobooks, and podcast-adjacent source shelves.
- `source_item_units` is the unit-level index for chapters/pages/tracks. Nav-facing continue, source-summary, catalog, units, and progress metadata paths should read this table instead of provider scans. RSS audiobook units retain an immutable per-book ordinal and opaque stable `track_id`; feed order is separate presentation metadata, and removed units are tombstoned rather than recycled.
- `content_index_states` retains internal per-scope generation/status/rerun diagnostics. One App-owned task per scope coalesces repeated triggers; shutdown rejects later work and drains SQL/native ownership. Item claims and activation fencing, not a process-local coordinator, prevent duplicate cross-instance rebuilds.
- Upload intake owns its initial publication and activation. Automatic rebuilds operate on already-active, included managed publications; they do not revive processing uploads, unknown historical policies or terminal failed attempts. A manual Refresh reason never forces failed-item retries.
- Books Refresh on Web/Mobile only revalidates the current account's library directory, state hint and selected page. It does not request index maintenance, mark the shelf as indexing, or start an index-status polling window. Actual pending/running book work retains its existing observation path.
- Authenticated `/api/content/index/status` uses an account-filtered SQL projection, never global coordinator statistics or stored diagnostics. Legacy `POST /api/content/index/refresh` requests retain their response shape and accepted scopes (including `pdf`), but acknowledge completion without scheduling or requesting another global run. `ContentIndexService.refresh` with an account ID is compatibility-only; only internal calls without an account ID may dispatch global maintenance. Missing or unrecovered App ownership returns a controlled 503.
- Manual rebuild command:
  ```powershell
  uv run python scripts/rebuild_content_index.py --scope all
  ```
- CLI rebuild scopes are `reading`, `pdf`, `visual-reading`, `audiobook`, and `all`. `--item-id <SourceItem database ID>` targets one existing item; `--retry-failed` requires that explicit ID. The script runs synchronously, prints only safe aggregate counts, and exits non-zero on failure. `--wait` is retired; filesystem import and orphan-prune flags are rejected. It constructs and closes a runtime without calling startup recovery alongside a live App.
- User-level aggregate responses (`/api/content/continue`, `/api/content/source-summary`) use in-memory stale-while-revalidate caching: fresh for 30 seconds, stale for 15 minutes, with refresh builders opening their own DB sessions.
- Source-summary cache identity includes the requesting user's committed podcast
  feed membership whenever the response includes podcasts. Read only sorted feed
  IDs and hash them; do not depend on a worker-local invalidation counter or hydrate
  episodes. Subscribe, unsubscribe and OPML changes must retire old summaries on
  every worker, including a same-count membership replacement. Reading-only and
  other non-podcast summaries skip this query.
- Local-source-library metadata requests (`items_limit=0`) must use narrow identity/folder projections and must not hydrate full `SourceItem` payloads. Ordinary shelf pages push collection filtering, status ordering, count, limit, and offset into SQL so only the requested page is hydrated. Full-shelf search preserves NFKC/casefold semantics with a narrow projection followed by page-ID hydration.
- Shelf visibility, format, folder matching and status ordering read the existing STORED `local_book_id`, `source_format`, `library_folder_key` and `index_status` columns. Preserve the existing trim/lower and nonempty semantics; do not extract these fields again from the large `detail_json`. Only the failed-book DRM rank still needs `index_error`. Check the actual prepared query on production-shaped data before adding another index; a small scan over stored fields can already be cheap.
- Local-source-library pending-classification reconciliation compares active item IDs with persisted collection membership. It may write when books are added or removed, but an unchanged GET must not rebuild AI metadata fingerprints or commit a no-op update.
- Automatic folder-collection initialization claims the unique generation-state row
  with a dialect-aware insert-or-ignore before locking it and rechecking the scheme.
  Concurrent Home/Books first visits must converge on one committed account/source
  result. Lock the generation state before collection rows; keep this transaction
  provider-free. SQLite uses the business engine's single-writer transaction fence.
  Do not recover this race by swallowing arbitrary integrity errors at commit.

### Local EPUB Read Materialization

- Read routes resolve filenames through an injected session factory: authorize
  and copy the item identity, close the read session, prepare files/covers in a
  worker, then recheck and publish in a short transaction.
- Concurrent first reads may publish identical successful derived metadata.
  Accept that exact already-published result without another version bump;
  do not treat it as a source replacement. Any other identity/detail change,
  deletion, or stale failure must still fail closed.
- The DB-accepting materialization adapter is reserved for the Reading indexer's
  existing commit/flush ownership. Do not call it from read routes.

## Storage Root and Path Contracts

- Public content storage config is `CONTENT_ROOT` (default `<USER_HOME>/content`).
- Backend derives library, download, cache, and staging paths from `app/services/content/core/resource_paths.py`.
- Canonical uploaded Reading books live under `CONTENT_ROOT/library/books/managed-uploads/<sha-prefix>/<sha>/`; uploaded audiobooks live under `CONTENT_ROOT/library/audiobooks/managed-uploads/<asset-prefix>/<asset-id>/`; owned session/partial/work/removal data lives under `CONTENT_ROOT/staging/content-uploads/`. Client filenames never participate in publication paths.
- Native reading downloads persist under `CONTENT_ROOT/downloads/reading/{item_id}`.
- Native podcast shared artifacts persist under `CONTENT_ROOT/downloads/podcasts/__lumoralingo_shared_download__/...`.
- EPUB provider catalogs downloaded reading plus converted local-book cache.
- Converted local EPUB cache lives under `CONTENT_ROOT/cache/converted-epub` and uses the `local-cache/` EPUB provider prefix.
- Desktop setting `desktopContentDownloadDir` is persisted in desktop snapshot and injected as backend `CONTENT_ROOT`; backend owns all child path layout.

## Private Library Entries

Learning state, including progress, notes, vocabulary mastery and review state,
remains private to its account even when canonical content bytes are shared.

`library_entries` retains active/removed account membership independently of shared
canonical bytes and learning history. The preparatory singular owner column has
been converted and retired. Operator adoption grants explicit entries; new
unassigned index rows, paths, hashes and old JSON owner hints grant nothing.
See [Database Management](database-management.md#imported-content-library-entries).

Use `content/core/library_entries.py` SQL predicates before metadata hydration,
counts and file resolution. Plain text keeps its existing account-owned domain;
RSS audiobook membership remains in its own subscription domain. These rules are
being integrated according to the [managed-storage implementation plan](../plans/2026-09-27-s3-product-storage-implementation.md);
partial development commits are not independently deployable privacy rollouts.

### Account-only removal in clients

Comic catalog history is filtered by exact indexed-unit identity and current
membership before hydration. An active entry with unavailable indexed content may
retain its missing-file card; a removed entry or orphaned progress record may not
recreate a library card. The historical progress itself is retained.

Web and Mobile Books details, Comic cards and eligible Audiobook actions use
`useLibraryEntryRemoval`. Its confirmation captures the exact domain catalog ID
and account/runtime admission; cancel sends no request. Pending controls are
locked, failure retains a safe retry action, and account changes/unmount retire
late callbacks. Successful API mutation invalidation owns shelf refresh; views
must not add an optimistic shared-asset delete or a second refresh/invalidation.

The confirmation names the selected book and retained notes, progress and review
history. Other accounts and device downloads are unaffected. Plain text keeps its
own deletion flow; RSS unsubscribe and device-download removal remain separate.
Merged Desktop Audiobook cards require a matching admitted backend membership,
not just a same-ID local recording, to expose this action.

Books details capture both the domain `item_id` and selected `item_db_id` before
confirmation. After success, clear only that same selected detail, even if the
catalog has already withdrawn its row; never close a newer selection. An explicit
same-content import may revive membership with the existing learning identity,
but must not reopen an old detail selection automatically.

## Access Control Rules (Critical)

- Indexed EPUB/PDF/Comic catalogs and units, Reading filename/cover resolution, shelf opens, indexed source labels and Sentence Review's surrounding book context require the current account's active Library Entry. Unknown identities must not trigger provider scans to guess a private file. Retained personal review text remains available without granting access to the surrounding book.
- Catalog/unit responses are `private, no-store`. Personalized unit status is a live SQL projection, not a process-local response-cache permission. Materialization rechecks admission and source identity under the item lock after file work; an entry withdrawn during that work must not publish or return content.
- `/api/content/asset` supports access-token header and refresh-token cookie fallback (`get_current_user_id_with_access_or_refresh`) so authenticated `<img>` loading still respects per-user checks.
- Shelf open guard: `/api/shelf/items/{item_db_id}/open` resolves an admitted active item before building a mode-specific route. A client download or a `local-cache/` path is not a server admission shortcut.
- Summary counts/previews, source inventory, full-shelf search, paginated metadata and AI collection inputs apply active-entry SQL admission before loading another account's metadata. Search/count shortcuts must use the same predicate as the final page. A collection match rule is not an access grant.
- Summary caches read `library_membership_cache_token` from the database on every request, including fresh/stale hits. This durable fingerprint retires another worker's old summary immediately after withdrawal, revival or item/source unavailability; local cache-version bumps alone cannot do that. Keep index-generation and personal-state versions separate. Never cache the membership check itself.
- Progress/notes resolution and replay use admitted indexed identities/aliases. An unknown identity cannot trigger a provider scan or background reindex. Oversized EPUB metadata work rechecks membership under the item lock before publication; retained notes/progress are not deleted when access is withdrawn.
- Comic bundle/image/cover and revision resolution require an active entry before provider/file work. Cover metadata lookup is DB-only; release the session before file-cache access. Comic HTTP assets are `private, no-store`, even if internal immutable caches are hot.
- Continue applies imported-entry admission before candidate limits and metadata hydration, including finished-to-next EPUB handoffs. Its fresh/stale cache keys check current imported entries and RSS/Podcast subscriptions on every request; another worker's withdrawal cannot serve the old projection. Saved progress is retained, not an access grant. A device-local audiobook cursor cannot hydrate a same-ID server book.
- Upload claims and original names are private to the claimant (or an admin inspecting a specific claim). Shared canonical content does not imply shared library visibility. Ready Reading/Audiobook activation consumes only current verified-intake inclusion intent; historical claims, failed attempts and completion replay cannot revive removed entries. Account-only removal retains learning and other inclusions, cancels only the caller's outstanding intake intent, and detaches managed byte references only after the last entry. The remaining storage/client conversion gates must complete the linked plan before deployment.
- Local Audiobook catalog/detail/tracks use the private SQL index, never request-time folder discovery. Operator folders and uploads both require an active Library Entry; uploaded items also require their linked ready asset. Unified player, media and transcription requests apply the same admission before file work. Audio/cover GET/HEAD/Range may use account/book/purpose/track-scoped media tokens, but every request still checks current entry/asset readiness. Tokens are not durable identity or a replacement for admission; exact managed publication binding remains part of the storage-read conversion.
- RSS audiobook library, feed commands, cover, media, transcript, and prepared-
  download routes are authenticated and membership-filtered. Shared feed and
  exact-transcript artifacts do not imply public user visibility. Device
  download manifests remain client-owned and are never projected as backend
  `download_records`.

## AI Intent Collections

- The organizer trigger uses the original `WandSparkles` icon on Web and Mobile, including Storybook. This action-specific exception does not lift the decorative sparkle-icon ban elsewhere.
- Natural-language collection classification supports `builtin:reading:local` (`book`, requiring the account's active Library Entry), `builtin:visual-reading:local` (`comic_book`), and `builtin:audiobook:local` (`audiobook_book`). Collections and pending state remain isolated by user/source; podcasts and processing uploads are excluded. Mobile and Web use the same organizer, with source-specific examples and neutral item counts; its presentation states belong in both Storybooks.
- `POST /api/content/library-collections/ai/preview` sends the user's instruction plus allowlisted indexed metadata through the shared `llm_service`. Comics use nested ComicInfo series/issue/volume, writers, genres, tags, language and summary; audiobooks use title, author, narrator and description. Never send raw metadata dictionaries, diagnostic summaries, absolute paths, resources, credentials, body text, page images or transcripts. Initial and pending previews copy plain context in injected short sessions and release the connection before AI work; LLM request-body logging must redact message content.
- Preview is non-destructive and stateless. Revised instructions may include the previous proposal's instruction, collection definitions/memberships and Unclassified item IDs as bounded reference context; this is not persisted conversation history or an authoritative assignment. Retain it only for the current organizer session, clear it on close/source/account changes, and reproject its IDs against the current visible inventory. The latest instruction takes precedence while compatible previous preferences remain relevant. Independent assignment verification must not receive the previous proposal.
- Preview first generates a useful taxonomy, then assigns books against it in bounded batches; never ask one model response to design the taxonomy and map the full shelf simultaneously. There is no arbitrary collection-count ceiling or silent first-N truncation in preview or apply. Honor explicit user count/granularity constraints and prioritize sensible coverage of the whole shelf, including less common topics and series. Avoid redundant broad-parent plus narrow-child groups unless requested. Inventory, serialized context, output-token and concurrency budgets still bound AI work; exceedance must be explicit rather than disguised as an empty successful classification.
- Honor the requested collection-title language even when source metadata or previous titles use another script; translate labels and transliterate proper names when English is requested. Criteria must describe the actual reusable subject or series, including useful one-item topics. Example titles are illustrative, not exhaustive allowlists or independent evidence that a topic is correct.
- Preview assignments run through an independent conservative AI pass. Only memberships accepted by both passes survive; disputed memberships fall back to Unclassified. Structurally incomplete, duplicate, or unknown assignment references are invalid. If primary assignment fails, all books remain Unclassified; if only verification is unavailable, the primary result remains previewable but is marked degraded for manual review.
- Primary and conservative assignment batches are independent once the taxonomy is fixed, so the service runs them through one bounded concurrent pipeline capped at six in-flight assignment requests per preview. Keep one shared limiter across both passes so batching cannot multiply provider pressure silently.
- Assignment calls use request-local compact aliases (`bN` books and `cN` collections) whenever supplied identifiers are long, and the tool returns compact `i`/`c` fields. Validate only supplied aliases before mapping back to stable item IDs and collection keys; aliases must never escape into preview responses, fingerprints, or persistence. This bounds output tokens and prevents long confirmed collection keys from truncating large pending batches.
- `LibraryCollectionAIPreviewResponse.quality` exposes `verified|degraded`, checked/fallback item counts, fallback item IDs, and warnings so clients can focus manual review. Taxonomy repair, verifier failure, and conservative disagreement fallback must never be silent.
- The preview response contains the normalized collections plus an inventory fingerprint; `POST /api/content/library-collections/ai/apply` sends those fields back, and the backend revalidates collection structure, per-user item visibility, and the current fingerprint before writing. A changed shelf returns `409` and requires a new preview. Empty confirmed collections are allowed so an explicit user taxonomy can classify future books even when conservative checking leaves all current candidates unmatched.
- Only confirmed intent and pending manual-work state persist, as one `library_collection_intents` row per user/source. Confirmed AI collections use stable `SourceItem.item_id` values in `match_rules.item_ids`; one book may belong to multiple collections.
- `All collections` remains the no-filter shelf view. `system:unclassified` is a persisted per-user collection containing books not assigned to any confirmed AI collection.
- Local-source-library GET is AI-free. Once a scheme is confirmed, it may deterministically detect unknown active item IDs, place them in Unclassified, and expose `classification_status=awaiting_manual`, but it must never invoke or schedule either intent classification or legacy folder-naming LLM work.
- New-book AI work is explicitly user-triggered through `POST /api/content/library-collections/ai/pending/preview`. It processes only `pending_item_ids`, preserves all existing memberships, and gives the LLM three outcomes: join confirmed collections, propose a reusable new collection when no confirmed criterion fits, or remain Unclassified. Existing collection count must not prevent a useful new proposal; the same context/output/work budgets apply.
- Pending preview uses the same strict assignment validation and independent conservative verifier as initial preview. `POST /api/content/library-collections/ai/pending/apply` is the only mutation step; it revalidates the inventory fingerprint, confirmed-collection fingerprint, exact pending set, collection keys, and item IDs before adding memberships or collections. A stale preview returns `409`.
- Local EPUB/PDF book identity is created before parsing: Calibre UUID/ID is preferred, with a relative-path hash fallback. Rebuilding parser units or artifacts therefore keeps collection membership when `SourceItem.item_id` stays stable. Cross-ID classification migration is not automatic; path/identity changes and plain-text title/body changes can still produce a new item ID and must remain pending for explicit review.
- Initial and pending previews are bounded to 300 visible items and a fixed metadata character budget; assignment batches are bounded independently. Increase those limits only with a context/cost design, real-provider quality checks, and matching tests.

## Built-in Local Sources

- Backend provisions built-in local sources:
  - `builtin:reading:local`
  - `builtin:visual-reading:local`
  - `builtin:audiobook:local`
- Domain ownership is format-specific:
  - local EPUB and PDF books belong to the Books library;
  - ZIP/CBZ/CBR/RAR comics and image-page EPUBs belong to the Comic library;
  - local and subscribed RSS audiobooks belong to the unified Audiobook library;
  - PDF Continue items keep their `/pdf/{item_id}` route and page progress, but use `source_collection_id="reading"`.
- Web and Mobile Books pages paginate `builtin:reading:local` through `/api/content/local-source-library` with bounded `items_limit`/`items_offset`. The Web and Mobile audiobook/comic hubs retain their own domain catalog read models, but may request the metadata-only local-source directory (`items_limit=0&include_collections=true`) to project account-scoped collection chips over those catalogs. They must not replace the domain catalog with source-library items. RSS audiobooks stay in the unified All/search view and outside `builtin:audiobook:local` collection membership. Callers that do not render AI collection metadata should pass `include_collections=false` so inventory reconciliation and collection construction are skipped.
- Storage split:
  - remote Reading downloads stay under `CONTENT_ROOT/downloads/reading`
  - podcast offline audio/cache stays under `CONTENT_ROOT/downloads/podcasts`
  - legacy operator Reading, Comic and Audiobook directories remain under `CONTENT_ROOT/library/books`, `CONTENT_ROOT/library/comics` and `CONTENT_ROOT/library/audiobooks`; these paths are not automatically discovered by startup, Refresh or the rebuild CLI
  - existing files need explicit managed import/migration and Library Entries before DB-targeted rebuilds can select them; a path or reserved `managed-uploads` subtree is not an admission or discovery mechanism
- Local reading format contract:
  - The managed upload API accepts validated EPUB, PDF, and DRM-free MOBI/AZW/AZW3. It matches the operator-managed scanner's local Reading-format allowlist.
  - Managed audiobook sessions accept direct MP3/M4A/M4B/PCM WAV plus ZIP or Web/Desktop folder packages under the stricter cross-platform codec and package contract in `docs/playbooks/content-upload.md`; existing operator-owned OGG audiobooks remain supported but cannot be uploaded.
  - EPUB is native when already readable by the EPUB provider; external local EPUBs can be copied into the managed cache on open.
  - MOBI/AZW/AZW3 are catalog-visible as derivable and materialize to EPUB through Calibre `ebook-convert` before Reading/Sentence Study opens.
  - Default production Docker images include `ebook-convert` plus the QtGui runtime libraries required by Calibre's MOBI reader (`libxkbcommon0` and `libgl1` on Debian). The image build must import `calibre.ebooks.mobi.reader.mobi6.MobiReader` after Calibre pruning; `ebook-convert --version` alone is not a sufficient smoke test.
  - Custom slim/manual runtimes must provide a working converter on `PATH` or configure `EBOOK_CONVERT_BINARY`. Missing or broken conversion tooling should leave convertible local books unsupported; do not count those items as directly usable Reading/Sentence Study content.
  - Failed local materializations are fingerprinted to avoid retrying a DRM/corrupt source every scan. The fingerprint includes `LOCAL_BOOK_MATERIALIZATION_VERSION`; bump that version whenever converter runtime or materialization behavior changes so source-identical infrastructure failures retry once after rollout.
  - PDF is visible in Books and opens the dedicated fixed-layout PDF reader; it does not gain EPUB Reading or Sentence Study modes.
  - Converted EPUBs use the `local-cache/` EPUB provider prefix and must not be written into user/Calibre source folders.
  - Successful local-book materialization prepares cover variants and updates `SourceItem` cover metadata in the same scan; a second source refresh must not be required. Cover preparation failure may leave a fallback card but must not make an otherwise readable EPUB materialization fail.

## Local-First Source Library Migration

- Home previews remain lightweight and domain hubs remain authoritative; do not turn `/api/content/local-source-library` into a cross-media Library aggregate.
- Completed remote Reading downloads can be imported into `CONTENT_ROOT/library/books` with:
  ```powershell
  uv run python scripts/migrate_remote_downloads_to_local_library.py --dry-run
  uv run python scripts/migrate_remote_downloads_to_local_library.py --apply
  ```
- Copying remote downloads into an operator folder alone no longer makes them rebuild candidates. Complete explicit managed import/migration and account inclusion first; `rebuild_content_index.py --scope reading` only rebuilds existing stale managed publications and never discovers those copied files.
- The migration script is operational data migration, not Alembic. It must remain idempotent and must not delete original files from `CONTENT_ROOT/downloads/reading`.
