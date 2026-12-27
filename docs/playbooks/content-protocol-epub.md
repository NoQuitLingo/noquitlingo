---
name: Content Protocol EPUB
description: Use when modifying EPUB provider boundaries, source id parsing, content catalog or bundle APIs, asset serving, or content progress locator contracts.
---

# Content Protocol And EPUB Boundaries

Use this playbook when changing provider-facing content contracts, especially EPUB and unified content endpoints. For PDF indexing, PDF.js, document Range loading, page images, and thumbnails, use [PDF Runtime](pdf-runtime.md).

## Inventory and admission metadata

`SourceItem.detail_json` remains the metadata write surface. Its `source_format`,
`index_status`, `local_book_id`, `owner_user_id` and `library_folder_key` values
have stored generated text projections on `source_items`; the owner projection
is named `plain_text_owner_user_id`. PostgreSQL and Desktop SQLite calculate
these columns atomically for ORM, Core and raw SQL writes. Do not assign them
from application code or add per-writer synchronization.

Home's full inventory/count/sample pass and the live library-membership
fingerprint use the small columns, so they do not extract fields from each
book's potentially large diagnostics JSON. Only selected previews hydrate the
remaining cover/problem metadata. Preserve SQL admission, source/item liveness,
reading eligibility, deduplication and reservoir sampling. The live fingerprint
must still run on cache hits so withdrawal and availability changes are observed
across workers. The plain-text owner column grants access only in the existing
private plain-text branch; imported files still require active Library Entries.

The local shelf uses the stored text columns for visibility, collection filters,
format and index-status rank, preserving the existing trim/lower normalization.
Its historical JSON expression index is not the query contract; compare actual
plans before retaining or replacing an index.

### Parse report storage and diagnostic reads

Library metadata retains `epub_parse_quality_status` and
`epub_parse_warning_count`; full reports never belong in catalog responses or
unit metadata. EPUB catalog SQL reads `SourceItem.catalog_metadata_json`, a small
STORED generated projection of the required directory/cover fields, without
loading or parsing `SourceItem.detail_json` or its alias graph. PostgreSQL and
Desktop SQLite update that projection atomically on every metadata write;
`detail_json` remains the write authority. Do not assign the generated value from
application code. Preserve JSON types, live Library Entry admission and ordering.

The EPUB selector includes `article_count`, counted for all catalog books in one
grouped query over active indexed units. Reading and Study share that count; it
is not a count of only Study-capable chapters. A pending or oversized legacy book
without an active artifact returns null because Reading may use the provider
fallback. Clients omit an unknown count and fetch chapters only for the selected
book; opening a book picker must not fetch each book's chapters. The retained
selector resource has a new representation when this field is introduced.

Single-book directory, artifact and conversion lookups first match the canonical
`SourceItem.item_id` under live admission, then fall back to legacy identities.
EPUB/plain-text aliases retain newest-first, first-valid ordering; PDF resource
and revision-lock aliases reject ambiguity. Use the small stored catalog for
classification and identity, including the V2 `book_id`, `indexed_pdf_item_id`
and `text_hash` fields. Only target TOC, failure or format-specific resource
metadata is selected from the larger JSON. Reading's lightweight unit query
selects its actual response fields and sentence count, without hydrating rich
unit metadata. A conversion still obtains the complete immutable target snapshot,
and managed reads retain exact-unit ownership and their post-file live recheck.
The subscription owner's separate lookup preserves canonical/local-book/indexed
ID precedence, then equal-rank book/filename aliases in numeric item-ID order.
Its predicates and identity snapshot use the stored catalog. Its full-target ORM
caller streams candidates until the first valid match rather than materializing
all filename collisions. Neither lookup authorizes files solely from a filename.

Successful managed publications already own the full `parse_report` resource in
the canonical object. Use that resource rather than storing a second database
body. Canonical report bytes omit their own `artifact_key`; the publication and
requested `document_revision` bind that address. Legacy/nonmanaged reports and
failed candidates use `content_parse_reports`,
bound to the numeric source-item ID and an operation key, with an optional content
revision. Item/candidate/rebuild metadata stores only the report ID and summary.
Native jobs write their report into the admitted workspace, outside the
candidate directory; the parent reads it after worker drain, before SQL, and
retains it under the exact upload/rebuild fence before workspace cleanup.
Failures preserve the previous active publication and learning references.

`GET /api/content/diagnostics/epub-parse-report` requires administrator or Local-Only
access and a numeric `item_id`. Supply exactly one of `document_revision` (current
report) or `report_id` (retained history). Historical IDs are item-bound; current
managed resources additionally use normal live membership/revision admission.
The route closes SQL before reading managed bytes and returns a private response.
`scripts/validate_epub_parse_quality.py` reports stored summaries/references and
continues to compute full fresh reports explicitly when validating source files.

## EPUB Provider Boundary

- Provider facade: `app/services/content_providers/epub_provider.py`
- Canonical document parser: `app/services/content_providers/epub/document_parser.py`
- Whole-book artifact builder and codec: `app/services/content_providers/epub/{artifact,artifact_codec}.py`
- Managed physical packing and offline conversion: `app/services/content_providers/epub/artifact_pack.py` (importer/read integration is gated by the managed-storage plan).
- Artifact implementation seam: `app/services/content_providers/epub/artifact_builder.py`; `EpubProvider` delegates cache-miss builds through its one-method `EpubArtifactBuilder`, with the in-process Python builder as the authoritative default.
- Optional indexed-gzip access codec: `app/services/content_providers/epub/artifact_access.py`
- Persistent artifact store: `app/services/content_providers/epub/artifact_store.py`
- Deterministic logical-unit planning: `app/services/content_providers/epub/logical_units.py`

### Public methods for callers

- `list_books()`
- `resolve_filename(filename_or_id)`
- `get_articles(filename_or_id)`
- `get_articles_for_indexing(filename_or_id)` (index-candidate worker only)
- `get_block_sentence_count(article)`
- `split_sentences(text)`

### Private internals rule

Callers should not access private EPUB internals outside the provider:

- `_load_epub`
- `_extract_articles_with_report`
- `_plan_logical_articles`
- `_split_sentences_lenient`
- `_extract_structured_blocks`

### Logical-unit planning

- `plan_logical_units(...)` is the single planning entry. It returns completed `(units, parse_report)` values and does not own provider or cache state.
- The planner owns official TOC-range merging, TOC-fragment and heading segmentation, spine fallback, candidate scoring, visible-unit filtering, and parse-quality reporting.
- Heading and TOC-fragment strategies must use the same concrete segment builder so sentence ranges, anchors, profiles, image projections, and migration metadata cannot drift.
- Physical XHTML crosses `parse_epub_document(...)` once per artifact build. The planner consumes projected canonical blocks and must never reparse serialized HTML.
- The singular converter label `Content` alone is not proof of navigation. A generated-title exception requires one matching canonical document span, exact local paragraph-sentence extent, and an ordinary paragraph with at least three canonical sentences not overlapping `link` spans. Explicit TOC/path exclusions remain; relative `link` targets, navigation-like linked paragraphs and wholly linked labels (including headings) veto the exception. `footnote_reference` is a separate canonical kind, not a navigation link. Multi-document ranges cannot borrow prose from a later document, and `Content` merges must retain the first document's explicit TOC status. This is a conservative canonical-content heuristic, not comprehensive interpretation of unprojected publisher roles. Changing admission also changes the eligible coverage universe and may change the winning plan; do not confuse unchanged scoring formulas with unchanged ownership.
- Collapsed-heading navigation recovery may retain a complete old single-document heading partition instead of replacing its owners with a differently titled whole-document unit. Require exact canonical block tiling and complete sentence intervals; restore only a leading zero-sentence heading prefix through the shared segment builder. Require one containing owner per old slice plus the existing unique same-document/title and quality checks. Do not relax the shared repeated-path guard or infer coverage for partial/multi-document overlaps from sentence totals.
- A heuristic heading fallback must retain every eligible prose document and every meaningful opening prefix and short section before it can compete. Otherwise retain the complete continuous spine. Specialized heading-continuation or spaced-numbered recovery is conditional on an admitted heading candidate; it does not override this completeness guard merely to recover chapter structure.
- A selected fragment plan can lose converter continuations even when its quality is `ready` and every prose document has a selected chapter. Ordinary continuation recovery includes an unheaded prefix before the next file's first chapter, not just wholly omitted documents. The same seam also applies to a heading fallback with a complete ordered `CHAPTER 1..N` cohort; its weak TOC must not veto canonical chapter boundaries. Locate retained owners by unique canonical blocks, physical sentence bounds and digest; append only across adjacent linear spine entries after an owner that reaches its physical file end. Check each gap independently: an unresolved heading, TOC target, navigation/front-matter document or non-prose document refuses that gap, not unrelated recoverable seams. A zero-sentence part heading at the end of a prefix stays outside the preceding chapter. A genuine TOC-targeted heading with a short physical-file tail (including a heading-only zero-sentence tail) is provisionally retained until its next-file prose is joined; apply the normal three-sentence admission threshold to the completed chapter, not its file fragment. Preserve old owners and their complete spans, and verify each extension's exact canonical block stream. Do not absorb another chapter boundary or infer Reading selection from a physical parse. Leading content before the first admitted boundary remains separately reported. Paths must be unambiguous after URI/slash/case normalization. Match fragment boundaries like the existing splitter: accept a literal URI fragment or one decode, but never decode a source element ID again.
- A shared document can be incorrectly excluded when its first whole-document TOC alias is `Copyright`, even though the same file has other authored sections. Only after every ordinary candidate is rejected, a prose file with conflicting same-document TOC labels may be retained under the book's metadata title if another label is visibly present without links and later ordinary body text supplies at least three complete unlinked canonical sentences. Keep the entire original block stream and source spans, preserve the borrowed label as provenance, and report `shared_document_copyright_alias_recovered`. This is degraded whole-document recovery, not proof of resolved fragment/chapter boundaries; it does not relax exclusions on already usable plans.
- Mixed chapter/page heading fallbacks can recover a continuation locally without a whole-book `CHAPTER 1..N` sequence. Require a retained bare positive-integer owner at a physical file end and the immediately adjacent linear document's first selected owner to be its numeric successor or a strict named `CHAPTER n`. For a named chapter, also require the preceding numeric successor as a standalone short paragraph at the end of the gap; keep that already-unselected page label outside the recovered prose. Retain all ordinary source-location, canonical block-order, span, progress-unit and completed-chapter admission checks. This does not repartition page-number headings into a new chapter hierarchy or approve weak-TOC book fidelity.
- Internal-prefix recovery is a separate, final owner-local repair after the existing recoveries, not an exception to ordinary continuation guards. Require uniquely located single-span retained owners, unique migration-normalized paths, actual adjacent linear spine entries, and a previous owner ending at the last canonical block and physical sentence. Certify each physical spine member in the same OPF-relative reader path frame used by canonical documents; require unambiguous migration-normalized identities in both the ZIP-member and reader frames. The next document's first retained fragment must be the preceding owner's unique, immediately following first child in the complete resolved TOC. Duplicate, conflicting, unresolved or out-of-order targets, independently targeted document starts, and competing or closing boundaries refuse recovery. Only an entirely unowned prefix of ordinary unlinked paragraph/image blocks with substantive canonical prose may append to the previous owner; never prepend it to the child. Preserve every old block stream and full span dictionary, including physical totals and previous-model maps/pairs; translate only the appended span's logical offsets. Recompute the final candidate without relaxing scores, eligibility or migration guards. A recognized prefix whose proof fails remains unowned and reports `unresolved_internal_toc_prefix`; local recovery is not proof of complete book coverage or fidelity.

- Spaced-numbered section recovery is a separate final repair for a degraded heading fallback with both numeric-sequence and giant-unit warnings. Require a complete ordered numeric cohort, recurring immediate viewpoint labels, and an independent complete linked Chapter table; do not broaden ordinary numeric heading recognition. Bind reader provenance to unique actual linear spine members, resolve inline hrefs from their physical ZIP-member paths, validate URI components separately, and reject encoded separators, backslashes, decoding-introduced parent steps and ZIP-root escapes. Only bounded wholly linked navigation owners may be suppressed. Prove every retained owner, preserve unchanged owners, and verify exact canonical block conservation from the first real section through the full body suffix, including positive cross-document continuations. Newly constructed sections carry `split_strategy="spaced_numbered_sections"` into the index.

- A publisher catalogue labelled `Also by …` is not ordinary prose merely because separate book-title divs each produce a sentence span. Exclude such prose-profile units unless an ordinary non-list/non-preformatted paragraph supplies at least three unlinked canonical sentences. Preserve the complete physical source; a substantive narrative section under that label is not rejected solely for its title.

### Load and cache concurrency

- `EpubProvider` is used from thread-pool request paths. Never add provider-instance “current book” package, article, filename, or parse-report state.
- EPUB workers keep the 768 MiB RSS guard, but have no wall-clock deadline by default (`CONTENT_INDEX_EPUB_WORKER_TIMEOUT_SECONDS=0`). A positive value restores an operator-chosen deadline. Indexing and sidecar backfill share one cancellable worker slot per backend event loop; independent 768 MiB workers must not overlap on a 2 GiB host.
- Managed imports choose initial RAM storage only when declared uncompressed markup totals 25,740–2,276,778 bytes; other or unreadable metadata keeps the disk-backed path. `epub/import_memory.py` counts non-directory `.html`, `.htm`, `.xhtml` and `.xml` entries, not only the spine. This is the conservative fixed 512 MiB routing estimate, not an enforced memory bound or host-capacity check. Normal archive validation, current and independent historical parsing, the existing large-document disk promotion, and worker supervision remain authoritative. There is no failed-import retry or mid-import policy switch.
- Disk-backed index builds spill individual rich blocks, events, dispositions, projected blocks, text parts, and anchor maps to worker-private SQLite scratch storage. Whole-chapter JSON must never be the scratch record. Logical-unit slices stay lazy; pre-CSS visibility migration uses disk-backed sentence streams and indexed forward/backward alignment rather than whole-chapter dictionaries. Only final index metadata crosses IPC. Canonical hashing/publication streams these records and preserves the exact artifact identity and chapter boundaries.
- At 1 MiB, valid XHTML uses a disk-backed DOM with the same pinned BeautifulSoup/lxml parser callbacks and SoupSieve selectors. The complete DOM remains available to CSS (including future siblings/descendants); do not split markup into context-free chunks. Neutral-wrapper compaction and source evidence retain their invariants. HTML5 malformed-markup recovery remains unchanged and is not a bounded-DOM guarantee.
- XHTML now shares the existing 64 MiB expanded-entry ceiling. Archive entry count, total expanded size, compression-ratio, path, encryption, and worker RSS protections remain enforced. Scratch uses OS-managed temporary files reclaimed on worker exit/termination; ensure the system temporary directory has disk space and is not a RAM-backed tmpfs on small hosts. Private scratch pickle records are worker-generated only and must never be loaded from uploads or canonical cache files. Corruption, migration blockers, disk exhaustion, and genuine RSS overruns still fail safely; do not add unchanged-input retry loops or promise arbitrary malformed/adversarial books will complete.
- Full production index-candidate builds are CPU- and memory-heavy and must not run in an API-process thread. The Reading indexer runs each build in one fresh spawned child process, returns only `EpubIndexCandidate`, and recycles the child after that candidate so GIL stalls, provider caches, and parser working memory cannot accumulate in the API process. Database reads, migration, and activation remain in the parent process.
- Build a complete per-file `EpubLoadResult` in local variables and pass it through each operation. Publish it only after package reading, article extraction, and parse reporting complete.
- Failed parse-quality results may be returned to the current caller for diagnostics, but must not enter the load cache; a same-file retry must parse again.
- Module-level load, identity, cover, and catalog caches share one synchronization boundary. Slow misses use per-key single-flight locks rather than holding the global cache lock while parsing.
- Load-cache identity includes normalized resolved path, modification time, and file size. A filename alone is never a cache identity.
- Catalog signature and payload are one snapshot. Never publish them through separate cache assignments.
- Candidate caches use the source file version; active bundle caches use the artifact key. A filename alone never identifies an active parser generation.
- Bundle and asset request paths must resolve the exact active `SourceItemUnit.source_id` first, then other persisted local-book identities through the accessible `SourceItem`, before falling back to `EpubProvider.resolve_filename()`. Alias fallback includes `item_id`, `local_book_id`, `indexed_epub_book_id`, `book_id`, and stored EPUB filenames because current unit source ids use the indexed book id. A cold provider-id lookup computes byte-derived identities across the EPUB library and must not sit ahead of either indexed database path.

### Persisted artifact lifecycle

- `ParsedEpubArtifact` is the one whole-book parser result used by both index and bundle projections. Its key is the SHA-256 of canonical semantic JSON; filesystem paths and the key itself are excluded from that hash.
- Persisted gzip artifacts live under `content_paths.parsed_epub_artifacts` (`cache/epub-artifacts`) and are immutable. Publication uses a complete temporary file plus create-if-absent atomic publication so concurrent workers converge without exposing partial bytes.
- `source_items.active_epub_artifact_key` is the database-owned active pointer. Indexed EPUB unit details and bundle metadata must carry exactly that key.
- Build and persist a candidate before opening the index/reference-migration transaction. Unit replacement, strict reference migration, and pointer activation commit together; a failure leaves the previous pointer and units active.
- Bundle requests resolve the active key from the database and may only load that artifact. Missing bytes may be repaired from current source bytes only when the rebuilt content hash equals the expected active key. Mismatch or corruption returns a consistency failure and schedules reindexing; request paths never activate candidates.
- Before replacing an active pointer, refresh the previous artifact's retirement timestamp. Garbage collection must protect all database-active keys and retain unprotected keys for the configured in-flight grace period.
- Candidate failures must not make an existing active local-book artifact unreadable. Keep the active index status and record candidate diagnostics separately.
- An active-artifact candidate blocked by reference migration is terminal for the same source/schema fingerprint and migration-policy version. Persist a stable failure code, fingerprint, and policy version, and skip periodic rebuilds until one changes. An explicit manual index refresh may force one retry; ordinary startup, periodic, and metadata-miss scans must not repeatedly parse the same unchanged blocked EPUB.
- `app/services/content/reading/epub_index_builder.py` owns the canonical `EpubIndexCandidate` interface. It returns one artifact source-item identity, article count, immutable entries, parse-quality status, and parse report even when no entries are eligible. Runtime indexers and benchmark gates must consume this interface instead of reconstructing projection rules.
- Parsed articles with zero index entries are a failed candidate, not a missing-source-id condition. Record article count, quality, and `useful_unit_count`; preserve an active artifact/index when present, and mark a first-time candidate failed without activating an empty index.
- A per-book parser, candidate, child-process, or reference-migration failure is isolated. The scan continues, records `failed`, and reports `completed_with_failures`; it does not make backend startup unavailable.

### Managed member-packed representation

- `artifact_pack.py` implements `epub-gzip-members` physical format version 1:
  one complete concatenation of independent gzip members at compression level 6,
  plus a required immutable member map. It does not change the artifact key,
  envelope bytes, parser/unit schemas, rich documents or learning identity.
- The canonical codec announces exact UTF-8 fragment boundaries before overlapping
  output chunks are consumed. Packing splits by those offsets, not arbitrary
  generator chunk boundaries, and never flattens a disk-backed chapter. Chapter,
  package and report members preserve the existing fragment digests; intervening
  syntax/rich data stays in other members. There is no permanent per-chapter copy.
- Standard full gzip decoding reproduces the exact complete canonical envelope.
  The strict map covers compressed/decoded streams without gaps or overlaps and
  retains physical identity, semantic identity, fragment bounds and article order.
  It is publication data, not a disposable native seek index.
- `write_packed_artifact` writes new worker-owned paths in one bounded canonical
  pass; failed writes remove only their owned partial outputs. The caller must
  reserve scratch capacity and publish both objects before activation.
  `repack_canonical_artifact` verifies and streams exact old canonical bytes in
  bounded passes without reopening/reparsing the source EPUB. This is offline
  import/restore work, never request-time repair.
- `reading/epub_relocation.py` prepares the existing import-candidate format from
  an explicitly retained canonical gzip and its exact render EPUB. It repacks the
  original envelope, binds approved detached SQL entries to canonical unit IDs,
  and keeps old parser/build/unit identity, entry order and values. Package/TOC
  metadata comes from the canonical member, never today's source parser. Bounded
  package hydration and the existing metadata ceilings fail before publication;
  no chapter or rich document is hydrated. Fresh import and relocation share
  `prepare_epub_images`, including qualified ZIP extents and per-image fallback.
  Relocation alone may retain a safe, genuinely absent non-cover declaration as
  unavailable: the exact canonical declaration/blocks remain unchanged, but no
  byte mapping or delivery hint is invented. Existing image 404s stay 404s. This
  is allowed only when every surviving exact/OPF-relative/basename alias remains
  identical; removing an ambiguity or shadow is a refusal, not a new fallback.
  Missing selected covers, directories, unsafe names, CRC/header failures and
  other archive errors still refuse. Fresh import keeps its strict image policy.
  Input fingerprints are rechecked, output is create-only, and failure removes
  only the new candidate. This worker prerequisite does not choose an account,
  update an index, erase originals or implement operator resume/rollback. The
  caller still owns approved roots, workspace/RSS admission and fenced cutover.
- `scripts/migrate_retained_books.py` is the offline operator owner for explicitly
  inventoried retained EPUBs (including exact already-converted renders). It
  creates a private, locked, durable journal on dry-run. Apply/resume binds that
  journal's fingerprint to the explicit account, original/render/canonical bytes,
  current SQL rows and configured storage target. It never scans, reparses,
  reconverts, rewrites index/learning rows or removes original files. The same
  journal also accepts exact PDF inputs and reviewed Comic/Audiobook maps.
  An explicit Reading `cover` input preserves a selected standalone cover.
  See the procedure below.
- `reading/epub_import_builder.py` builds a targeted candidate from one accepted
  render input, not a provider/discovery cache. Current canonical content is built once;
  migration compatibility may sequentially replay the previous document policy;
  fresh-worker IPC returns only artifact identity/count. Chapter/rich bodies stay
  in the packed object. Bounded local metadata includes index entries, required
  map and `EpubDeliveryManifest` (lightweight navigation descriptors plus logical
  image mappings). New imports omit migration sentence bodies from parent IPC;
  an actual old-unit reference migration may request that evidence explicitly.
- `epub_import_publication.py` verifies metadata binding and publishes the exact
  source/render/packed/map/resource set through `ManagedFiles`. Original and
  converted representations remain separate when their bytes differ; an EPUB
  source/render alias shares one object. By default the original cover aliases
  its embedded image. An explicitly selected standalone JPEG/PNG/WebP instead
  publishes its exact bytes once, with `cover-source` provenance and `cover`
  display aliases; it never changes in-book image mappings. The selected input
  is fingerprint-bound, validated and capped at 16 MiB before publication.
  Receipt-only rebuilds preserve it without filesystem discovery.
  `content/core/cover_preparation.py` also prepares small `cover-thumb` and
  `cover-large` WebP variants in the admitted import worker. Their strict recipe,
  dimensions and digests live in the resource manifest; complete receipts precede
  activation of shelf metadata. Equal derivatives reuse the same physical bytes.
  Unsupported/over-budget cover pixels omit optional variants, not the book or
  original; disk/publication failures still fail the candidate.
  Component intent precedes PUT and every
  receipt must match its candidate identity. A caller-owned operation key is
  replayable, not a request to retry terminally failed uploads.
- `activate_managed_epub_index` targets only the locked item, compares expected
  source/artifact identity after lock waits, reuses existing reference-migration
  policy and never scans or performs file work. Commit its index changes, typed
  map activation and current intake inclusion in the same transaction. Failed
  replacement leaves the active publication and learning references intact.
  Publisher scope cleanup drains cancellation and releases preparation references;
  typed domain references retain successfully activated bytes.
- Reading intake now connects this pipeline to the App-owned runtime and a
  targeted atomic publication; it no longer writes a scanner-serving copy.
  `reading/managed_epub_read.py` connects managed publications to the existing
  bundle, Reading core/state and image routes. Every request resolves live SQL
  membership and exact maps before byte work, including warm/conditional reads.
  Ordinary chapters fetch only directory, package and selected member, never the
  source, whole canonical, parse report or native seek index. Raw immutable bytes
  share the App cache; decoded models are not retained in the old core cache.
- Small managed `/reading/core` demands may carry one-shot
  `navigation_from_source_id` / `navigation_from_revision` hints. The SQL-only
  `reading/epub_read_ahead.py` planner verifies an exact live predecessor and at
  most two gap-free following units in the same item/publication/object/revision.
  Qualification defaults cap a batch at three members, 128 KiB compressed span,
  1 MiB summed decoded bytes and 16 KiB total gaps. Every optional member uses the
  ordinary live admission owner; a stale/missing optional map shortens or declines
  the batch without rejecting the demand. Database failure/cancellation propagates.
  SQL closes before byte work. Only the selected chapter passes the proposal to
  shared range borrowing; package/directory, prepared-large, personal and
  conditional requests remain exact. A containing cache hit does not start another
  batch, and pressure refuses optional expansion before mandatory admission.
  Clients supply intent only on actual next navigation, never a settle timer.
  Physical range reuse is not a cached authorization grant or whole-book warming.
- Managed aliases resolve exact indexed units first, then the existing ranked
  SQL local-book identity lookup. Image aliases retain only a book snapshot, not
  an invented chapter zero. Chapter/core/state aliases reuse indexed-only progress
  metadata resolution and its persisted old-unit aliases; unversioned/older units
  must never be guessed by ordinal. The inner projection and personal overlays use
  the canonical unit ID, while core/state responses preserve the requested ID.
  A recognized managed book with missing unit, identity or publication fails
  closed rather than consulting legacy files. SQL and HTTP tests cover filename/
  book aliases, old-unit remapping, warm withdrawal and incomplete maps on both
  databases/storage adapters. Exact managed-unit and book-asset admission use
  scalar SQL snapshots, not whole item/unit JSON or title TEXT. Title-bearing
  learning-context lookups keep their existing separate projection. Ranked book
  alias collisions are read in bounded batches and their cursor closes on every
  exit. Chapter/core/state reads re-admit the exact canonical item, unit, revision
  and resource maps after file work, before core 200/304 or personal overlays;
  withdrawal or replacement cannot select a new alias or a broad shelf scan.
  The recheck SQL session closes before further non-SQL work. Legacy chapter-alias
  canonicalization still uses the progress owner's persisted-alias policy.
- Managed image blocks may carry sparse `metadata.image_delivery_urls`, keyed by
  their unchanged `image_path`. Hints bind the actual SourceItem ID, canonical
  image key and artifact revision; they advertise only bounded original
  JPEG/PNG/WebP transport. The prepared reader resolves aliases with a private
  disk-backed index and includes only referenced eligible paths. Unadvertised
  images keep the existing server asset path. Clients must use the shared scoped
  image transport and the same owned display lease for probes/previews, never
  put a negotiated endpoint directly into an image element. See
  [S3 delivery profiles](s3-storage-foundation.md#optional-ticket-delivery-images-chapter-cores-and-pdf-bytes).
- Managed projection reuses `EpubProvider.project_admitted_article` and the
  canonical codec. An explicit admitted identity prevents mutable-file fallback.
  `epub/core_projection.py` owns the pure bundle/anchor projection and
  `epub/toc_metadata.py` owns the existing pure navigation policy; the provider
  delegates while retaining legacy source discovery at the provider boundary.
  Personal overlays stay backend-owned. Exact source IDs, block/sentence anchors,
  TOC and decoded core are parity-tested against full canonical projection.
- Image publication freezes full-path, OPF-relative and unique-basename aliases
  against the same qualified extent/object, preserving existing resolution
  precedence without another byte copy. Managed image GET reads only the selected
  member/prepared original; HEAD/304 uses admitted metadata with no byte fetch.
  `epub_image_response` retains shared-byte caching for small images, but uses
  the common bounded member response when RAM admission refuses them or they
  exceed the small lane. One verified request-workspace file replaces output-sized
  memory for compressed originals; standalone originals stream without disk.
  Original local-book covers use this same path. No image pixels are decoded.
- `reading/managed_cover_read.py` serves the existing `local-book` cover aliases
  through live entry/publication admission. Prepared cover HEAD/304 is metadata
  only; GET streams the exact small object without decoding pixels, reopening an
  EPUB/PDF, or consulting mutable cover caches. Withdrawal applies even to
  conditional requests. The original EPUB cover keeps its original member map.
- Decoded byte/model/serialization reservations stay alive through response
  teardown via the request read stack. Capacity failure is a safe 503, not a new
  corrupt/unsupported-book category. Image transport now has a bounded alternate
  lane; native/client and live-provider qualification still gates acceptance.
  Chapter/shared-context projection still requires its incremental alternative
  before release; it must not reduce previously supported logical chapter sizes.
  Read-ahead client/live-provider qualification, file-only consumers and
  legacy-sidecar retirement also remain gates in the
  [implementation plan](../plans/2026-09-27-s3-product-storage-implementation.md).

### Optional bounded chapter delivery

`reading/epub_delivery_projection.py` prepares `epub-core-context-v1` from exact
verified directory/package bytes and projects a selected article through the
shared Python bundle owner. The context contains descriptors, already projected
TOC and resolved qualified image aliases, not raw package trees, chapters or user
state. Filename, requested alias, selected index and sentence variant remain
per-read inputs. Canonical grammar/depth/token preflight precedes hydration;
conservative input/context/output ceilings select this optional portable lane,
never redefine valid books. Legacy model coercions retain the ordinary server
reader. A profile refusal before the end does not validate the unread suffix.

`reading/epub_delivery_context.py` binds reusable bytes to deployment, publication,
item, revision and exact shared resource maps. It uses the App's single byte cache
and separate projection admission, retains no decoded model cache, reads no
chapter and drains worker failures/cancellation before retiring charges. Its
caller performs live admission and the exact post-work recheck on every hit or
miss. The versioned fixture under `tests/fixtures/content_delivery/` keeps ordinary
and independent span-backed JSON as projection oracles.

An eligible unconditional managed EPUB `/reading/core` GET may opt in with
`X-NoQuitLingo-Accept-Delivery: v2` (the sole supported edge opt-in). It returns
`application/vnd.noquitlingo.chapter-delivery+json` with a strict chapter selection,
output-control binding, capability read route and independently session-authorized
server route. Nonparticipants, Plain Text, conditional reads and valid large or
unqualified inputs retain the existing core owner. Plain Text headers remain
unchanged. Negotiation never returns personal learning state. Its signed opaque
ticket contains the short-lived exact S3 grant; it is not encrypted and must not
be logged, persisted, or used by clients as a direct provider fetch URL.

`content/core/content_delivery.py` owns chapter admission and ticket issuance.
It acquires the immutable byte-cache context, compresses it under bounded work
ownership and embeds it in the signed ticket, without reading the chapter. SQL
closes before byte/signing/projection work; account epoch, publication/maps and
output-varying controls are checked again before ticket output. There is no
separate context HTTP endpoint or Worker-to-backend callback. The deployment-neutral public `binding` is not an
ETag. Context/cache identities remain deployment-scoped, and completed-body hashes
alone determine HTTP validators.

`GET /api/content/delivery/chapter/{item_id}/{variant}` requires canonical and
requested source IDs, exact revision and binding. It runs a fresh file-backed
server read with the same post-work fence; it never splices or proxies Worker
bytes. An unconditional opt-in GET on this pinned route may renew the descriptor,
or returns normal core JSON when edge is disabled. This allows rollback without
requiring old edge settings or weakening revision/alias/control checks.

The sibling Worker uses private `CompletedChapter`, one shared four-fill owner,
bounded context/member JSON and pure core projection. It verifies the Ed25519
ticket locally before cache acquisition and rechecks expiry before output,
including HIT, HEAD and 304. A MISS verifies the embedded gzip context's exact
length/hash. Existing tickets last at most 300 seconds; withdrawal stops new
grants immediately but cannot revoke an unexpired ticket at the edge. TOC/image-alias resolution stays in Python; actual body bytes determine
its weak core ETag. Valid portable-profile refusal permits the independently
authorized server lane; corrupt or mismatched content does not. Local tests and
cache doubles do not establish live cloud/native/cross-client qualification.

### Incremental reader projection prerequisite

`epub/fragment_index.py` validates an already verified, workspace-owned canonical
fragment without assembling its strings, keys or containers. Its private SQLite
index records spans/child order and uses disk parent links for parser state. It
checks canonical UTF-8/escaping/numbers, sorted unique decoded keys, ignored
values and EOF. Low-level scalar scanning and bounded emission are shared with
Audiobook through `content/core/canonical_json_stream.py`; EPUB retains its
existing codec bytes, tree/schema policy and domain errors. Whole-token copies
remain bounded at 64 KiB. An explicit SQLite
page ceiling belongs to the caller's disk reservation; exhaustion is retryable
capacity, not unsupported content. Index creation is exclusive and cleanup never
removes a preexisting path. Keep the entire context in one blocking worker
operation; do not share its live handles across threads or return them over IPC.

This is not a complete large-unit reader or a new canonical format. The semantic
projection must still preserve the codec/ContentBlock contracts, exact TOC policy,
core versus bundle serialization and separate live account decorations. Small
content-only cores retain the in-process lane. All admitted managed personal
state/bundle responses use the file-backed owners below: chapter size cannot
predict account-history size or bypass its admission. Remaining account/wordbook/cache-hit
admission alternatives and client qualification gates still apply.
`epub/block_projection.py` now projects validated block spans into
bounded JSON block/paragraph-sentence arrays, retaining defaults, coercions,
range validation, stable anchors, page renumbering and empty sentence positions.
Giant text, individual sentences, inline attributes and array collections are
never assembled. Core output omits model-null fields; bundle output retains them.
`content/core/bundle_projection.py` owns the shared explicit block field set and
ordinary payload projection. `package_spans.py` and `manifest_spans.py` now
validate complete shared context without hydrating giant descriptors, manifest
collections or nested TOC nodes. Selected descriptor binding compares aligned
byte streams, independently of short-read boundaries. `toc_projection.py` keeps
path aliases and ancestor targets in the directory's private SQLite index;
`path_projection.py` normalizes arbitrary POSIX paths in caller-owned scratch.
First-wins/explicit-fragment precedence, OPF-relative aliases, inherited targets
and the authoritative nonempty-TOC policy match the provider. Lexical
`measure_fragment` sizing is only reservation planning, not structural admission;
reserve directory-index growth for package TOC rows as well as the package index,
path scratch and output. `article_projection.py` now composes complete
content-only core/bundle JSON, retaining giant title/full-text/metadata values as
spans and using the same provider capabilities/metadata fields. For legacy
articles without a declared sentence count or nonempty blocks, classification
uses the exact persisted index sentence count bound to the active artifact; the
wire block sentence count remains independent. Admission selects this small
number without hydrating unit JSON and rechecks it after file work.

`reading/epub_prepared_read.py` owns the three-resource spool, lexical sizing,
separate scratch/output admission and complete JSON preparation. Only the final
file survives preparation; raw inputs, indexes, intermediate JSON and projection
RAM are released first. Its caller must re-admit the read and retain the output
context through final send/304/disconnect. Local/fake-S3 and both SQL dialects
cover byte parity, exact reads, partial failure and repeatedly canceled workers.
`reading/epub_core_response.py` now connects oversized `/reading/core` requests
to this owner. It acquires lazily, prepares before headers, re-admits the same
unit/publication in a fresh short SQL phase, and retains the output through final
send, failed sends and disconnects. Conditional reads perform the same validation
and live recheck before 304. Identity encoding avoids event-loop compression of
giant output; the weak ETag describes decoded JSON. Small core requests keep the
existing immutable byte-cache lane. Requested aliases remain separate from the
canonical payload/anchor identity.

`inspect_article` / `prepare_epub_facts` reuse complete canonical, context,
selected-descriptor and nested-block validation without generating a discarded
chapter body or rendered TOC. They return only canonical identity, revision,
progress counts and collocation eligibility; all input/index/RAM owners exit
before the return. Exact page-anchor semantics remain separate from normalized
collocation eligibility. This is a prerequisite for state, not an authorization
snapshot or a byte bound on account data and SQL neighbor titles.

`epub/sentence_window.py` selects the existing optional collocation window from
validated paragraph spans, preserving stripped/nonblank bootstrap ordinals (not
unfiltered wire indexes) and anchor policy. At most 24 descriptors name UTF-8
extents in caller-owned output, so even a selected giant sentence need not become
a Python string. Sentence Study's chunked cache-key method preserves the exact
existing sorted compact JSON digest, including controls, Unicode and untrimmed
direct requests. This preparation primitive does not itself authorize a request,
load cached results or normalize collocations. `reading/epub_state_inputs.py`
retains only the three verified raw files across caller-owned SQL; an optional
window gets its own final workspace, with indexes/RAM released before yield.
No live SQLite index/file handle crosses threads or SQL phases.

`reading/epub_state_response.py` uses these facts for every admitted managed
`/reading/state` request, including small chapters. Account rows
are independently byte-admitted through `content/core/reader_sql_snapshot.py`:
measure serialized UTF-8, reserve shared RAM, and gate the actual SQL projection
with count/byte checks so concurrent growth cannot bypass admission. Study-history
transport also gates the largest row independently: unchanged count/total bytes
cannot hide bytes redistributed into a larger individual row. Its charge separates
complete raw driver results from one-row JSON/Unicode normalization, rather than
charging every historical record as a simultaneously expanded final model.
`reading/epub_study_projection.py` reduces detached rows into request-private
SQLite scratch with a page quota and fixed working admission. It reuses the
ordinary lexical normalization, lookup provenance/cap and unclear-event policy;
no mandatory records are silently omitted. The existing three selections keep
their filters/limits and short-session grouping on the ordinary transport path.
Scratch preparation drops raw input references and releases their charge before
mastery pages or output encoding. First-pass token/provenance rows also retain
second-pass canonical text/type in an indexed column pair; do not assume Unicode
normalization is idempotent. Exact candidate pages are byte-measured before
hydration, queried against only that account's matching mastery keys, then marked
in private scratch after the short SQL phase closes. No complete candidate set or
mastery-result list is retained. Marking never changes factual lookup counts.
The scratch database is request-private, not a persistent/shared account cache.

When complete raw transport refuses preflight admission, `epub_study_pages.py`
uses a demand-only alternative. A metadata-only SQL inventory freezes selected
IDs, order and byte ceilings: latest 3000 global click records, latest 3000
unit/alias lookups, and every canonical-unit unclear record. Guarded ID pages
re-admit the publication, adapt count only on untouched preflight refusal, and
close SQL before appending to a bounded private raw spool. That undecoded transport
explicitly defers JSON/normalization admission; it does not remove the SQL byte or
race guards. Missing/ineligible or grown pages fail retryably rather than omitting
state. Both reduction passes replay that one sealed spool; they do not read the
database twice. Page work
drains before releasing its input charge, and raw files/inventories retire before
final output admission.

Click normalization uses batches of at most 128 values/16 KiB of input text, with
one larger scalar kept intact rather than truncated or split across Unicode
normalization boundaries. Scratch primary keys deduplicate across batches and
records. The sealed-spool path first admits framing/one decoded JSON row, measures
the largest batch without normalizing, then separately admits its conservative
Unicode expansion. A large array of ordinary words therefore does not reserve all
normalized identities simultaneously. These are working-set bounds, not history
acceptance limits; no mandatory highlight is dropped or total RAM budget raised.
Individual raw rows and genuinely huge lexical scalars still require admission.

The fallback freezes membership, not values across pages: selected records may
contribute values observed by different short SQL phases; later inserts do not
extend the selection. It is not a cross-page transaction snapshot. The ordinary
history selection is unchanged. Mastery pages likewise observe live short-session
values, rechecking the admitted item before each query; they do not introduce a
cross-page snapshot promise. The identity inventory and largest individual values
still need RAM admission, and scratch/final files need disk admission. This is not
an arbitrary-field or SQLite-native-memory guarantee.
Study interaction SQL projects only `simplify_stage` events and their optional
`stage` value before the existing byte gate. Unused event diagnostics and unrelated
well-formed events never enter driver memory. Order, JSON scalar types, missing
versus null stage values, and malformed-event failure behavior remain unchanged;
this is not a size contract for consumed stages or click arrays.
JSON remains text until the session closes. Domain normalization, scratch filtering
and encoding run on the bounded worker. Unicode expansion belongs in per-row/page
admission. Empty candidates perform no mastery query; unrelated mastery data never
becomes reader working data. Each selected result still has its byte gate.
Mandatory highlight/unclear arrays are emitted directly from ordered scratch
cursors into private JSON files, not reconstructed as aggregate Python/Pydantic
lists. State validates each unclear row with `ReadingUnclearSentence` and omits
null fields; bundle retains its existing extensible/null semantics. Both preserve
sorting, deduplication, typed mastery exclusion, lookup provenance and unclear row
order. A complete validated file precedes headers; partial encoding is never retried
or emitted.
Study lookup equivalence selects the exact active indexed unit's accessible item;
its source-book ID is not the 64-character canonical artifact digest. Managed
state also pins the admitted item ID, so a colliding unit cannot supply another
item's alias history. `epub_alias_projection.py` projects only the existing
resolver's version, unmapped IDs, defaults and ordered segment controls inside
SQLite/PostgreSQL. Unused locator and diagnostic text never crosses the driver
or account byte gate. JSON types, multi-hop/proportional mapping, segment ties
and cycle behavior stay with the existing resolver. Detached alias controls use
`read_reader_control_rows`' 96x JSON/resolver charge, not the lexical 256x
NFKC/Pydantic profile. The resolver drains and drops the graph before study reads;
only separately admitted equivalent IDs survive as SQL parameters. Never use the
control profile for learning-text normalization or model/output expansion. Actual
consumed controls still require admission; this is not arbitrary-size alias/output
streaming.
The response bypasses the legacy overlay
cache, preserves indexed neighbor titles and exact resume totals, rechecks the
unit/publication again before headers, and retains only completed private output
and bounded send buffers through final send/cancellation. Account models and
reduction scratch retire before that final recheck. Insufficient admission is a retryable failure,
never empty successful state. A row/window count alone is not a byte bound.
Optional collocations reuse the same raw spool and the existing anchor policy.
`epub_collocation_read.py` reads only the selected durable cache rows, not the
legacy process cache, with guarded JSON admission and off-loop normalization.
Missing/cached-empty sentences need no text load or tokenization. Nonempty hits
use the existing Sentence Study normalizer under a separate charge for tokens,
possible occurrence expansion and repeated phrase output. It never returns raw
cached JSON as normalized collocations or starts generation. Temporary input and
reduction files are removed before headers; the completed private response file
and send-buffer reservations remain through final send.
Capacity can omit the optional snapshot under its existing fail-open contract,
not fabricate a cached empty result; integrity errors still fail the response.
Before ordinary sentence tokenization, refused RAM admission selects
`epub_collocation_spans.py`: count actual normalized candidates over immutable
UTF-8 sentence extents, admit their complete working/wire multiplicity, then
replay and run the existing nested-noise policy. The shared token scanner keeps
original word ordinals and complete raw Latin/CJK facts without buffering giant
words. Candidate-bounded comparison preserves whole-token lowercase, including
dotted-I expansion and contextual sigma across arbitrary ignorable runs; never
substitute independent chunk lowercase. Span resolution retains overlaps, exact
explicit offsets, nearest-start repairs and earlier ties, selecting before raw
English eligibility. Existing reasoning/key-word/difficulty/confidence and
low-value/nested filtering remain shared with the ordinary normalizer. Missing
extent tails/invalid UTF-8 still fail even after an early match or when all cached
items are rejected. Worker frames drain and retire before scanner RAM is released.
Cached JSON and retained results keep separate admission. If the measured
pre-nested candidate list cannot fit, the span reader reduces it in request-private
SQLite scratch instead: first occurrence wins for equal span/text keys, while all
candidate difficulties participate in contained-harder-phrase filtering. Only the
surviving result is RAM-admitted and decoded. Candidate count/bytes are checked
against the sizing pass; no partial result, live SQL session, retry after failed
work, or larger shared memory limit is introduced.

`reading/epub_bundle_response.py` composes every admitted managed decorated
`/bundle` response from the same three verified raw files and separately admitted live
account snapshots. `content/core/bundle_decorations.py` validates only personal
fields with the existing bundle model (including its null/unset semantics);
article composition appends only resume metadata and allowed decorations, never
replacing immutable identity/TOC fields or decorating content-only core.
`epub_bundle_decorations.py` encodes validated personal fields into a small fixed
set of request-private files while their account reservation remains live.
After that worker drains, models and SQL/normalization reservations retire before
the article's fixed projection RAM is admitted. Projection copies trusted JSON
with bounded buffers; it does not decode those fields again. This avoids rejecting
an otherwise admitted large account snapshot solely because it overlaps article
projection, without increasing the shared RAM limit or omitting required state.
Raw, decoration, index and scratch files close before headers; only the completed
private body and send buffers survive final send/disconnect. Recheck the exact
publication after all preparation. Pre-write or output admission may retire
optional collocations first and wordbook highlights second, at most once each;
started encoding/projection, integrity or provider failures are never retried.
Required state must not become an empty success under pressure. Bundle responses
remain private/no-store, identity-encoded and without shared validators.

Neither managed personal route consults the legacy overlay/model cache. Each
currently uses a transient workspace and three exact directory/package/chapter
streams, even when content-only core bytes are warm. Core alias GET/304 still
reuses its immutable cache without extra provider reads. This is bounded ownership,
not performance acceptance; compressed-spool reuse and forward-only batching
remain separate work. HTTP parity uses an independent ordinary domain projection;
wordbook highlights preserve values and duplicate multiplicity, not SQL row order
(the shared wordbook query deliberately has no ordering contract).

Requests with `book_code` use `reading/epub_wordbook_read.py` to select byte-admitted
wordbook rows under the existing exact word/mastery/inclusive-sequence policy,
then match the canonical `full_text` stream off-loop with no SQL session held.
`learning/wordbook_text.py` preserves `text.lower()` plus ASCII-word/Unicode-boundary
semantics across chunks, including lowercase expansion and final sigma. It retains
only candidate/result data and a token bounded by the longest eligible admitted
wordbook value, not all chapter tokens; duplicate SQL words remain duplicates.
Highlighting keeps its existing optional-failure policy and independent ownership.
If the complete inventory cannot be RAM-admitted before hydration,
`epub_wordbook_pages.py` builds a private disk token index from the same raw
full-text spans and uses independently byte-gated keyset SQL pages. Only that
preflight refusal may switch lanes or halve a page; changed snapshots, worker
failures and corruption never trigger a read retry. Fixed-width digest/offset
records and bounded exact token comparisons preserve duplicates and actual
membership even on hash collisions. Reserve provisional ASCII prefixes too,
since a later Unicode word character can invalidate them after they were written.
No native index/file handle spans a worker return or SQL phase on success.
Only selected hits retain RAM across pages and through response teardown; an
optional failure discards the complete result, never publishes a partial list.
The initial numeric ID high-water prevents concurrent inserts extending the
scan. Each short SQL phase applies current mastery/sequence predicates; this is
not a cross-session frozen wordbook snapshot or a durable mutation revision.
Individual unadmittable values/results still require their remaining alternative.

Alternative handling for unadmittable cached JSON/intermediate results,
account/neighbor/wordbook values, and native/client/provider qualification remain
open; these slices are not large-reader acceptance. Output/index capacity is workspace admission, not a new
valid-content limit. When SQL indexed navigation is supplied to reader
bootstrap, its owner skips whole-TOC flattening rather than hydrating unused
context.

### Import-qualified image members

`content/core/zip_members.py` is the shared import-time ZIP mapping owner. Given
an immutable worker input and domain limits, it checks archive paths, duplicate
names, encryption, symlinks, expansion limits, local/central header agreement,
ZIP64 local sizes and signed/unsigned data descriptors. A selected stored or
raw-deflate member is fully decoded with bounded output and its existing ZIP CRC
before its exact compressed extent can be persisted against the source receipt.
The delivery decoder enforces exact compressed/decoded lengths, EOF and CRC; it
does not hash the entire source or introduce another range-checksum scheme.

Qualified members leave no extracted original. Already-supported alternate ZIP
codecs use a bounded, newly owned prepared file instead; corrupt input never
falls back. The caller owns scratch reservation, image/domain validation and
managed publication. No archive name becomes a filesystem destination. These
primitives feed the targeted EPUB candidate owner and managed Reading image
routes. Import-managed originals never require a whole archive download to serve
one qualified image. Remaining legacy images retain snapshot checks. RAR
preparation stays with the existing Comic archive owner.

### Indexed-gzip access sidecars

- The canonical `<artifact-key>.json.gz` remains the sole content authority. Its bytes, key, envelope, schemas, active database pointer, logical units, locators, and learning references do not depend on random access.
- A fresh candidate build publishes one disposable sibling `<artifact-key>.access.zip` containing exactly `manifest.json` and `seek.gzidx`. Sidecar creation is best effort and must never block canonical publication or artifact activation.
- After content indexing and database cleanup are persisted, startup, periodic, and manual Reading scans automatically backfill missing or incompatible sidecars for database-active artifact keys. The bounded preflight checks current manifest/schema, artifact key, index digest and canonical size off the event loop; it is not a substitute for the reader's full canonical/fragment validation. Mere file existence must not keep an old access format permanently on the slow fallback path. This is a sidecar-only operation: it streams and verifies the existing canonical artifact incrementally within documents/articles (including gzip CRC, semantic digest, canonical JSON and envelope identity), retaining only access descriptors and fragment bounds rather than decoding whole chapters or rebuilding the rich tree, runs one key at a time in a bounded disposable process, never reparses source EPUBs, and never changes units, active pointers, or learning state. Missing canonicals, unavailable native support, worker limits, and publication failures are reported separately from content-index failures and retried by a later scan. An existing unusable sidecar remains until a verified replacement is atomically published.
- Access ZIPs are private backend cache files. Clients receive projected Content bundles through the authenticated API; they do not need or receive filesystem or HTTP access to sidecars.
- The versioned manifest binds the sidecar to the exact canonical gzip SHA-256 and size, exported seek-index SHA-256, build fingerprint, source identity, indexed-gzip version, envelope bounds, and SHA-256 of every independently readable package, report, and article fragment. Imported indexes disable full-stream CRC checking, so exact gzip/index binding and selected-fragment hashing are mandatory.
- `EpubProvider.fetch_sync()` may use the sidecar only for a concrete database-active `expected_artifact_key` and only when `ENABLE_EPUB_INDEXED_GZIP_READS=true`, which is the default. Candidate reads and requests without an active key keep the whole-artifact path; setting the flag to `false` is the immediate fallback-only rollback.
- Missing, corrupt, incompatible, oversized, or native-unavailable access data falls back to the existing whole-artifact loader. A missing sidecar alone does not schedule content reindexing or change database state, and the legacy path remains the current-serving fallback until the managed-storage conversion. Active-key request repair uses canonical-only save; only candidate builds or the post-index sidecar-backfill phase publish access data.
- Publication's sampled random-read validation also streams and hashes bounded fragment reads; it must not decode several large sample chapters just to compare descriptor identity fields.
- Descriptor caching is bounded by retained bytes and file version, keeps no native file handle, and uses one indexed-gzip reader per operation. Fast-path bundle projection must decode only the package plus selected article; lightweight descriptors may represent other articles for TOC and source-id construction.
- Canonical retention, deletion, and garbage collection own the sibling sidecar lifecycle. Protect active keys and grace-period pairs together, delete a sidecar with its canonical artifact, delete expired orphan sidecars regardless of byte-budget pressure, and sweep stale temporary ZIPs.
- `indexed-gzip` is pinned but optional at import time. Desktop PyInstaller builds must include `indexed_gzip.indexed_gzip`; release probes must exercise index build, import, and `pread`, not merely inspect package contents.
- Rollback is configuration-only: set `ENABLE_EPUB_INDEXED_GZIP_READS=false`. Canonical artifacts and active pointers remain untouched; inert access ZIPs may be retained or collected later.

## Offline retained-EPUB relocation

This command requires the current schema and a stopped App, including index,
upload and maintenance writers. It is **not** authorization for a production
migration. Rehearse the full schema/file move against a current coordinated
backup first; follow the [migration plan](../plans/2026-09-27-s3-product-storage-implementation.md#phase-9--migration-tooling-and-release-qualification).

Prepare an explicit JSON manifest; paths are relative to the approved source
root and may not traverse links. `item_id` is the existing numeric SourceItem
primary key, not an artifact key. `owner_id` must name an active account; it has
no default. EPUB requires the exact retained canonical and converted render.
The same inventory can include PDF entries with `kind`, `item_id`, and `original`;
see [PDF relocation](pdf-runtime.md#offline-retained-pdf-relocation). EPUB and PDF
may also specify `cover`, relative to the same approved root, to preserve the
selected standalone cover rather than substituting an embedded or rendered one.
Its exact original and optional derivatives join the same publication; missing
derivatives reuse the original aliases without duplicating bytes.
Do not add EPUB-only `render`/`canonical` inputs to PDF or Comic entries. Comic
requires its original and an explicit `page_map`; see
[retained Comic relocation](comic-content-protocol.md#offline-retained-comic-relocation).
Audiobook uses only a reviewed `audio_map`; see
[retained Audiobook relocation](audiobook-system.md#offline-retained-audiobook-relocation).

```json
{
  "version": 1,
  "owner_id": 1,
  "items": [
    {
      "kind": "epub",
      "item_id": 42,
      "original": "originals/book.mobi",
      "render": "renders/book.epub",
      "canonical": "artifacts/retained.json.gz"
    }
  ]
}
```

```bash
uv run python scripts/migrate_retained_books.py --manifest inventory.json --source-root /approved/books --journal /private/new-run
# Review private state.json and the public fingerprint, then keep the App stopped:
uv run python scripts/migrate_retained_books.py --apply --journal /private/new-run --expected-fingerprint SHA256 --acknowledge-offline
# The identical apply command resumes only this run's nonterminal work.
uv run python scripts/migrate_retained_books.py --rollback --journal /private/new-run --expected-fingerprint SHA256 --acknowledge-offline
```

The new journal directory is create-only, contains private paths/metadata/receipts,
and must be protected and retained with operator recovery material. Its ownership
marker binds the original local directory; copying/restoring it elsewhere is not
an automatic resume path. Output prints only counts/fingerprint or finite error codes. Target backend/location/bucket and
source identities are fingerprint-bound; changing the default does not approve a
new destination. No provider credentials are serialized. Existing component
operations recover only exact pending receipts; failed publication remains terminal.
Use a separately reviewed new journal after resolving a failure, not a journal edit
or automatic retry. No broad upload reconciliation or provider-prefix cleanup runs.
The journal's atomic file replacement alone has a bounded Windows retry for native
access/sharing/lock denials (five attempts, at most 340 ms of wait). The same OS lock
and worker remain owned; original destination, completed temporary and directory
identities must remain unchanged. Changed paths or persistent denial stop safely.
This does not retry imports, provider writes, SQL commits or directory durability.

Active items acquire complete typed publication references and only the approved
missing owner entry; removed entries are never revived. Inactive items retain a
complete **prepared** publication, keeping bytes live without reactivating units,
changing index metadata or granting access. Their eventual activation/retirement
requires a separate reviewed operation. All other existing entries, inactive rows,
aliases and learning timestamps remain intact.

Rollback restores only this run's physical mode and newly created grant under
exact item/unit/entry fences, retires its publication and retains receipts. It
never deletes learning, originals or objects and refuses intervening changes.
Interrupted commit/progress-write boundaries are resolved through the immutable
publication operation identity. This is not schema/runtime downgrade; complete
release rollback still requires the rehearsed database/runtime/files combination.

Preparation uses the existing shared workspace/RSS and metadata admission bounds.
Capacity refusal is not permission to reparse a different book or drop metadata.
Historical transcript conversion, arbitrary oversized metadata, production backup
rehearsal and live-provider acceptance remain separate gates.

## EPUB Contract

- EPUB parsing is spine-first through the OPF package model.
- Do not reintroduce catalog or unit ordering from loose archive item scans.
- EPUB resources should resolve by normalized manifest href.
- EPUB resources should be read lazily from the EPUB container.
- `/api/content/asset` must preserve the same EPUB access checks as bundle reads.
- Version-addressed EPUB images bind `document_revision` to the active parsed
  artifact. The provider reads the image from an immutable source snapshot whose
  SHA-256 matches that artifact, never by reopening an unchecked current ZIP.
  EPUB/PDF share `app/services/content/core/source_snapshot.py` for reference-
  counted, bounded, single-flight binary snapshots; no database connection spans
  snapshot creation or ZIP work. A changed artifact/source fails closed.
- EPUB list items remain learnable `paragraph` blocks and carry additive `list_kind`, `list_level`, and `list_index` presentation metadata. Parsers must preserve `<ol start>` and `<li value>` while clients keep sentence interactions and progress behavior unchanged.
- Every retained safe image semantic event must survive as a projected image block with matching document/source provenance, or carry an explicit unsupported/excluded disposition. Resource/event counts alone are not evidence that Reading can render or index the image.
- Image `alt` is accessibility metadata. It must not turn an image-only wrapper into prose, contribute to `document.text`, or create sentence anchors.
- XML/HTML comments, declarations, doctypes, and processing instructions are non-rendered metadata. Their payload must not contribute to document text, block text, sentence anchors, or source ranges.
- Strictly validated XML follows its BOM/declaration and XML's default UTF-8, not HTML encoding guesses. Malformed markup retains the existing HTML5 recovery policy.
- Sentence spans recognize `.?!。！？`, repeated terminal punctuation, and common closing punctuation. CJK terminals may end a sentence without following whitespace; English abbreviation, domain, and decimal protections remain stricter. Spans index the exact stored block text without renormalizing its coordinates; they must stay ordered, non-overlapping, and reconstructable.
- Visible inline runs left directly under body/container elements must survive at their actual DOM positions, without duplicating text already owned by a block or crossing a child block/image boundary.
- Resolve author CSS for each physical document/policy into the bounded canonical contract: emphasis, strong, underline, strikethrough, superscript, subscript, `display:none`, and inherited/restorable `visibility`. Standard linked, embedded (including HTML5 style-string nodes), and inline `text/css` participate; non-CSS stylesheet MIME types are reported but do not execute.
- Local CSS imports participate at their cascade position, bounded to eight nested levels, 64 local stylesheet loads and 16 MiB of imported bytes per document, in addition to the existing per-sheet/rule limits. Cyclic, unavailable, over-limit and advanced layer/supports imports remain explicitly deferred; no remote CSS is fetched. Explicitly linked safe ZIP-present `.css` members may be read even when omitted from the manifest. A literal parent step plus an escaped filename is valid; encoded traversal and archive-root escape remain forbidden.
- Project supported CSS as existing semantic spans and never pass arbitrary declarations to clients. Reader-owned presentation, deferred structural behavior, unsupported properties, non-screen rules, unmatched selectors, and invalid CSS remain explicit artifact/parse-report dispositions for later refinement.
- Native semantic elements remain semantic; literal source text such as `~~text~~` is plain text unless the EPUB itself supplies a supported semantic element or CSS declaration.

## EPUB Profile And Progress Contract

- EPUB units expose `content_profile` as `prose|image_pages|fixed_layout|mixed`.
- EPUB units expose `progress_unit` as `sentence|page|region`.
- EPUB units include capabilities metadata.
- Image-heavy and fixed-layout units remain valid for Reading.
- Image-heavy and fixed-layout units must not be offered as Sentence Study prose.
- EPUB bundles may expose stable anchors such as `block_id`, `anchor_id`, and per-block sentence coordinates.
- New Reading and Sentence Study progress writes should include typed `content_progress_cursors.locator` data while preserving legacy sentence progress fields.
- OCR may be advertised additively under `metadata.capabilities.ocr` for image-backed profiles only; it must not replace EPUB prose extraction, content assets, or progress locator semantics.

### EPUB Unit Identity And Migration

- The current logical-unit identity is v41 and must be generated through `build_epub_source_id`, producing `epub:{item_id}@u41:{unit_index}`. Unversioned ids and explicit lower-version ids are legacy. Parser schema v44 / unit model v41 keeps a literal leading numbered prefix with its following instruction, without protecting ordinary numeric sentence endings or changing authored text/inline coordinates. Rebuild derived artifacts through the existing reference-migration/activation gates; wire shapes and migration policy are unchanged. Parser schema v43 / unit model v40 adds bounded optional source first-line indent and text/heading alignment under rich-document v6; source prose, sentence/inline coordinates and U40 selection ownership are unchanged by those layout fields. Parser schema v42 / unit model v40 corrects internal TOC-prefix certification across nested OPF directories by sharing the canonical reader-path projection while retaining ZIP-member and reader-frame ambiguity refusals. This changes recovery eligibility and invalidates U39 derived ownership. Parser schema v41 / unit model v39 requires complete retained heading plans and keeps the full spine when a meaningful prefix, short section or prose document would otherwise be lost; optional structural recovery cannot override that safeguard. Parser schema v40 / unit model v38 preserves nested default/block-flow div paragraph boundaries instead of letting an outer fallback flatten them. Direct wrapper text stays in ordered orphan runs. Preserve explicit break-only div runs whose former fallback owner is being split, without broadening unrelated empty-paragraph admission or creating learning sentences. Authored non-block or unresolved div display overrides do not prove paragraph boundaries. Historical v8 extraction stays independent; wire shapes and migration policy are unchanged. Parser schema v39 / unit model v37 added the rejected-book shared-document Copyright-alias recovery above, without changing physical parsing or wire shapes. Parser schema v38 / unit model v36 added the narrowly local numeric file-boundary continuation recovery above. Parser schema v37 / unit model v35 extended ordinary continuation recovery to complete ordered named-chapter fallbacks; v36 / v34 retained genuine TOC-targeted short file tails until the completed chapter meets ordinary admission. These semantic changes invalidate derived parser/unit caches; artifact v4, rich-document v5 and index v6 shapes and migration policy remain unchanged. Parser schema v35 / unit model v33 added the narrowly gated spaced-numbered recovery described above and invalidates derived parser/unit caches. Artifact, rich-document and index shapes are unchanged. Parser schema v34 / unit model v32 added narrowly gated internal-prefix recovery without changing migration policy. Parser schema v27 / unit model v26 introduced owner-preserving ordinary TOC-continuation recovery. Parser schema v21 / unit model v21 restores canonical block complements in narrowly gated mixed-navigation recovery, preserves genuine fragment boundaries and old owner subspans, recovers complete non-navigation suffixes of generated Contents ranges, and retains authored NBSP and complete spaced-ellipsis terminals. Parser schema v20 / unit model v20 preserves Saint-name sentence boundaries after calendar dates and before possessive surnames, retains complete heading-partition owners during narrowly gated navigation recovery, and adds current-policy stylesheet namespaces and SVG font-weight presentation hints. Exact old anchors remain subject to the existing migration/activation gates. Parser schema v19 / unit model v19 adds conservative official-range recovery for collapsed heading plans after conflicting fragments are proved to be navigation. Preserve prior selected slices and unique migration ownership; separating a leading navigation page must retain every complete contiguous continuation document. This does not recover every unreferenced front-matter passage. Parser schema v18 / unit model v18 already constructs well-formed XHTML without HTML tree/character rewriting, preserves standard named character references without external-DTD expansion, decodes libxml's callback ampersand placeholder once in attributes (including link targets and fragment IDs), recovers malformed multiple-body documents without dropping later bodies, protects street-name sentence boundaries, and accepts safely resolved literal-parent hrefs with escaped filenames. The href change only admits previously refused packages and preserves outputs of already accepted packages; parser identity still changes to invalidate derived caches. Unit model v10 corrected author-CSS pseudo-class specificity and direct-text ordering around nested reading blocks. Ancestry, source characters, visibility and sentence boundaries can change; these repairs are not assumed to be presentation-only. Artifact, rich-document and index shapes are unchanged.
- Current CSS namespace bindings are immutable and stylesheet-local, including imports, matching and specificity caches. Namespace declarations obey top-level/pre-rule placement; invalid non-forgiving lists cannot hide otherwise visible prose, while namespace-invalid `:is()`/`:where()` arms are pruned from both matching and specificity. Bound new namespace work (64 bindings and 2,048 selector groups per rule); retain the existing selector-length, stylesheet/import and worker caps, deferring rather than evaluating a partial namespace environment. SVG font-weight attributes require the exact SVG element namespace and a safely validated value; they have zero specificity below every authored rule and never gain `!important`. Current corrections do not alter historical v8 CSS policy.
- Retain the independent v8 sentence replay introduced by v9, including its old encoding, extraction, CSS ingestion, selector-specificity and sentence policy, then retire that DOM before constructing the current tree. Preserve ordered anchor pairs; a positional identity map requires complete ordered sentence-text equality under the declared historical whitespace policy, not merely equal counts or hidden-tag sets. Current NBSP-bearing identity text alone is projected to the pre-v21 collapsible-space policy; actual body strings, sentence slices and inline coordinates keep the authored codepoints. Do not fold case, punctuation or Unicode composition. Report verbatim equality separately from this whitespace-qualified correspondence. `legacy_v8.py` is migration-only policy and must not generate current reading text. A current CSS correction must not silently change this historical replay.
- Current body normalization treats U+00A0 as non-collapsible content, including consecutive and edge spaces. Sentence slices retain complete NBSP-bearing separator runs. Native/Web node preparation must not trim those runs, and inline Web renderers must not add an ordinary separator after a sentence that already ends in whitespace. Metadata/title normalization remains independent.
- Mixed-navigation recovery applies only to a demonstrably collapsed heading plan, with unique physical/migration identities, explicit whole-document starts for fragment targets, positively proved navigation fragments, and genuine fragments retained as real boundaries. Locate old owners by complete canonical blocks and physical bounds, including zero-sentence headings/images, not repeated numeric titles. Short complements may join a contiguous neighbor only while retaining each old digest subspan; finished units still obey the existing catalog minimum. Missing linear targets and unresolved fragments refuse recovery; only explicitly wholly non-linear unresolved whole targets may be ignored.
- Migration policy v4 can preserve a complete digest/count span when same-document reading coverage grows, only if that content identity is unique on both sides, linear and bounded, and target ownership is nonoverlapping. This owner-local proof does not relax global repeated-path containment or permit ordinal-only migration. Adjacent same-document subspans retain distinct digests and logical offsets.
- Migration from v9/v10/v11/v12/v13/v14/v15/v16/v17/v18/v19/v20 to the current model uses unchanged physical coverage and sentence-anchor digests where available, plus the explicitly proved owner-local path above; it does not introduce a frozen v9, v10, v11, v12, v13, v14, v15, v16, v17, v18, v19 or v20 sentence replay. Changed or missing correspondence remains subject to the exact-first, uniquely matched-unit policy and transactional activation gates below. Do not describe proportional fallback as exact anchor preservation.
- The historical v7-to-v8 transition removes author-CSS-hidden text; v9 repairs retention, XML encoding, sentence coordinates and CSS ingestion. Retained aliases can chain across generations; the bounded hop budget must cover all current generations while still rejecting cycles. The direct v8 replay remains available to books that have not passed through v9.
- When Calibre or another converter splits one official TOC chapter across consecutive spine documents, expose one logical unit for the full TOC range. Preserve each source document's physical and merged logical sentence span in `document_spans` so legacy progress can migrate into the merged unit.
- A partial flow container (including a paragraph, table cell or list item) must emit its direct inline runs at their own DOM positions around nested reading blocks. Joining its prefix and suffix into one early block hoists later text across the nested content. Preserve inherited semantics and stable per-run provenance; keep the historical v8 extraction policy independent.
- Changing persisted unit ids, boundaries, order, or sentence-anchor semantics is a data migration, not merely a parser refactor. Increment `EPUB_UNIT_MODEL_VERSION` before a parser-driven identity change.
- Bump `EPUB_INDEX_SCHEMA_VERSION` when the persisted index projection contract changes. Parser/artifact/document schema bumps already invalidate parser-derived projections; do not bump the index schema solely for a parser implementation change when the index shape is unchanged. If sentence-anchor identity changes, bump `EPUB_UNIT_MODEL_VERSION` and retain migration evidence.
- Never resolve a legacy id to a current unit by ordinal alone. Snapshot old physical ranges and stable locators, persist `epub_unit_aliases`, and perform reindex mutation only through `migrate_epub_unit_references_or_raise` in the same transaction as unit replacement.
- Reference migration is exact-first. Use stable physical ranges and explicit previous-anchor pairs wherever available. The current policy may fill unmatched anchors proportionally only inside one uniquely matched logical unit; ambiguous unit correspondence remains unmapped and fails closed. Within the resolved target unit, a Sentence Review may prefer one unique normalized sentence-text match over its proportional position.
- Every persisted learning reference is an activation gate. Unmapped or conflicting Sentence Reviews, content-review rows, progress rows, or cursors abort activation without deleting the legacy units or references. Progress/cursor merges preserve the newer position, and completed/finished state is monotonic and maps to the end of the target unit.
- Migration policy v7 also recognizes a Reading Review evidence/signal key left on an older EPUB source by historical item-only migration. Accept it only when its canonical key still matches the stored index/query, it names the same book at a strictly older model, and exact aliases from both that source and the current Item resolve to the identical destination coordinate. Unfinished progress must agree under every accepted historical source too. Keep collision and signal-owner checks; never merge Evidence, change schedules, or rewrite completed-session history. Unknown, shifted or merely proportional historical identities remain blockers.
- `content_progress.last_activity_at` and `content_progress_cursors.last_activity_at` are the user-activity clocks used by Continue, catalog, and last-read projections. Real progress writes advance them; parser reindexing, unit-id migration, locator repair, and other technical maintenance must preserve them. `updated_at` remains a technical row timestamp and must not be used as a recency signal.
- A production repair of migration-polluted activity times must be generated from a pre-migration backup, mapped through the persisted `epub_unit_aliases`, restricted to the observed pollution window, and applied with optimistic checks for both timestamp and current position. Each repair also needs either matching progress/cursor transaction timestamps or an exact parser-migration timestamp confirmed from logs; pass confirmed standalone-row times as repeatable `--pollution-marker` values. Use `scripts/repair_epub_progress_activity.py`; never blanket-rewrite all EPUB timestamps.
- If a reviewed historical backup predates the retained aliases, the repair tool may use the explicit `--allow-created-at-state-fallback` exception only for source ids whose alias payload is completely absent. It requires an exact stable EPUB item id, `created_at`, position, and completion-state match; the identity must be unique on both backup and target sides, and no alias-mapped row may consume the same target. An alias payload that exists but cannot resolve remains a hard failure. Preserve the generated plan as evidence, inspect its `mapping_method`, and retain the normal pollution-window, corroboration, and optimistic-apply checks.
- Migration blockers carry `epub_reference_migration_policy_version`. A blocker from an older policy is eligible for one new indexing attempt; a blocker produced by the current policy is terminal until policy or data changes. When no active artifact exists, unit and bundle APIs return structured `422 epub_migration_blocked` for that terminal state instead of scheduling another reindex loop; recoverable missing-artifact states continue to return `409` and may schedule indexing.
- Reader clients must bound recoverable retries and must not retry a known terminal migration blocker. Collection surfaces keep blocked books discoverable, label them as a learning-migration problem, explain that learning data is preserved, and disable Reading and Sentence Study entry actions.
- Release tests for a unit-identity change must rehearse production-style persisted legacy units populated with Sentence Reviews, content-review rows, progress rows, and typed cursors. Parser-only migration fixtures do not cover activation safety.
- A same-version rebuild compares persisted identity fields before any unit upsert or stale-unit cleanup. Identity drift without a model-version bump aborts; presentation, parse-report, capability, artwork, word-count, and timestamp changes do not require a bump.
- Sentence cursor locators should carry the canonical source id plus available `document_path`, fragment fields, and `physical_sentence_index`, so later unit-model migrations can recover the same reading position.
- When the latest finished EPUB cursor has no other unfinished unit in its book and a later unstarted unit exists, `/api/content/continue` projects one atomic next-chapter item with `next_chapter_handoff` metadata. The item path and primary copy always belong to the next unit; clients may render the completed unit as a transient stacked-card layer but must never make it the click target. Do not project a handoff for the final unit or when another unit in the book is already in progress.
- Persist sentence-anchor digests on units and merged `document_spans`. Same-version rebuilds use them to reject semantic drift even when sentence counts stay unchanged; migrations leave changed physical documents unmapped instead of shifting anchors by ordinal.
- V6 entries persist ordered `[old_index, new_index]` `previous_sentence_anchor_pairs` for exact, unambiguous v5-to-v6 correspondence and retain `previous_sentence_anchor_map` as a compatibility projection. Pairs use whole-physical-document ordinals so split and merged logical-unit spans can filter them by physical range. If pair order, uniqueness, declared model, or span evidence is invalid, fail closed; never synthesize an ordinal fallback.
- V7 adds CJK sentence boundaries and corrected image projection. Image-page locators remain stable across v6-to-v7 migration. CJK sentence expansion may require the existing uniquely matched-unit proportional fallback; tests must characterize this approximation explicitly rather than claiming exact anchor equivalence.
- Runtime old-id resolution continues to use persisted aliases. A normal same-model reindex must not discard them.

### EPUB OCR Reservation

EPUB OCR is protocol-reserved but not implemented in Content OCR v1.

Allowed future targets:

- `image_pages` and `fixed_layout` units may expose page/image targets with `presentation_profile="image_overlay"`.
- `mixed` units may expose explicit image block targets only; prose blocks should not default to OCR.
- Target identity should use bundle/block ids or stable provider target ids, never raw manifest hrefs or EPUB container paths.

V1 exclusions:

- No EPUB OCR resolver in the first Comic-only implementation.
- No `manual_item_batch` for EPUB until safe target enumeration and durable jobs exist.
- No PDF or screenshot OCR through the EPUB provider.
- No OCR response should expose normalized manifest hrefs, raw archive paths, filesystem paths, or provider-private internals.

## Source ID Parsing

- Shared helpers live in `app/services/core/source_id.py`.
- Reuse `parse_source_id` and `parse_epub_source_id`.
- Do not reintroduce ad-hoc `{source_type}:{item_id}:{index}` parsing via `split(":")`.

## Unified Content Protocol

### Catalog

- `GET /api/content/catalog/{source_type}` returns provider items.
- For EPUB, catalog items include stable `id` and `filename`.
- EPUB catalog may include optional `thumbnail_url` from cover detection.

### Units

- `GET /api/content/units/{source_type}/{item_id}`
- `GET /api/content/units/{source_type}/{item_id}/with-status`

These return chapter or unit lists keyed by stable item id.

### Bundle

- `GET /api/content/bundle?source_id=...` is the unified read endpoint for reading and sentence-study overlays.
- `GET /api/content/reading/core` and `/reading/state` provide separate content-only and no-store user-state projections for persistent reader caches. Keep requested/canonical source identity and exact core revision paired; never apply a migrated cursor to another artifact's text. Their ownership and rollout status are documented in [Client Read Cache](client-read-cache.md).

### Asset

- `GET /api/content/asset?source_id=...&path=...` serves provider assets, including EPUB in-book images and cover images.

### Router split

- `app/api/routers/content_interfaces/content.py` is composition-only.
- Catalog, units, and status logic live in `app/api/routers/content_interfaces/content_catalog.py`.
- Bundle and asset logic live in `app/api/routers/content_interfaces/content_bundle.py`.

### Unified player

- `GET /api/content/player/{source_type}/{content_id}` is handled in `app/api/routers/content_interfaces/content_player.py`.
- This currently covers podcast and audiobook bundle assembly for the intensive player.

### Capabilities

- Providers expose `get_capabilities()`.
- Capability flags are included under `ContentBundle.metadata.capabilities`.
- OCR capability metadata, when present, should use `metadata.capabilities.ocr` with triggers such as `manual_current_target`; v1 product code may still reject EPUB OCR targets until an EPUB resolver is implemented.
