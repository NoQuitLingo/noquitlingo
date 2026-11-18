# Managed product storage and optional Cloudflare delivery

## Status and authority

**Confirmed target design; implementation in progress.** This document owns the feature decisions. The [implementation and migration plan](2026-09-27-s3-product-storage-implementation.md) owns sequencing and acceptance. Read these two documents to implement the feature; experiment reports and superseded checklists are not specifications or prerequisites for a fresh checkout.

The repository now includes the [synchronous S3 and managed-file lifecycle foundation](../playbooks/s3-storage-foundation.md), private Library Entry persistence, and typed immutable content-publication maps. The singular preparatory owner column has been converted and retired. Product uploads, readers, and indexers still use their existing storage/admission paths until their integration phases land. The foundation and experiments are not full product acceptance; production release/cutover and plan purchases remain separate decisions.

The product is pre-release. Prefer one clean replacement over permanent compatibility paths, but preserve existing content, identities, and learning records through a one-time migration. Production rollout and local-original reclamation require separate authorization. No dedicated legacy ownership playbook is needed. Domain terms live in [GLOSSARY.md](../../GLOSSARY.md).

**V1 combines two independent choices:** durable local/S3 storage for all managed file domains, and optional Cloudflare delivery for book chapters, managed images/comic pages, and PDF bytes. Managed audio remains server-delivered even when stored in S3. Cloudflare does not change the selected packed-book format, become a storage authority, or replace FastAPI/PostgreSQL permissions. The server delivery path remains complete and independently authorized.

## 1. Agreed product decisions

| Concern            | Decision                                                                                                                                                                               |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Scope              | All durable backend-owned product files, not every runtime or device file                                                                                                              |
| Configuration      | Independent deployment-level storage and delivery choices: local/S3 and server/Cloudflare; local plus server is the default; no per-user provider setup                                |
| Privacy            | Books, comics, and imported audiobooks are private per account in both storage modes; no user-to-user sharing feature                                                                  |
| Deduplication      | Globally deduplicate identical bytes within a deployment; private library entries and learning records remain separate                                                                 |
| Transcripts        | Store normalized, versioned timed text in the database; retain original imported subtitle files with the content assets                                                                |
| Transcript reuse   | Keep Podcast transcripts shared; allow compatible generated audiobook transcripts to be reused for verified identical audio and the requested language                                 |
| Intake             | Authenticated app uploads or explicit owner-selected bulk import, not ongoing automatic folder discovery                                                                               |
| Comics             | Add Web, Desktop, and Mobile uploads for supported ZIP/CBZ, CBR/RAR, and image-page EPUB content                                                                                       |
| Reader images      | Prepare reliable reader-image access during import and retain original containers; qualified ZIP member mappings can avoid standalone copies                                           |
| Book artifacts     | Approach 3 in both local and S3 modes: one complete member-packed canonical book file plus exact chapter mappings, without duplicate chapter objects                                   |
| Delivery           | Stable application resource identities; optional CF for eligible S3-backed chapters, images/comics and PDF, with independently authorized server fallback; no direct client-to-S3 URLs |
| Audio delivery     | Server streams managed local/S3 audio in V1; CF audio delivery/caching, HLS and transcoding are deferred; existing publisher-audio behavior remains unchanged                          |
| Edge cache         | Content-only cache behind an uncached gateway; authorize each content HTTP request; configurable 24-hour freshness, not guaranteed residence; browser responses are private/no-store   |
| PDF edge cache     | Exact Range streaming is the baseline; Worker-managed blocks are a separate disabled-by-default optimization pending qualification, not permanent split S3 objects                     |
| Read cache         | Reuse bounded immutable metadata/unit caches and identical in-flight reads; never require a whole-book cache copy                                                                      |
| Book read-ahead    | Add small adjacent batches only after consecutive foreground navigation; first opens, resumes, and jumps stay exact                                                                    |
| Removal            | Remove the user's library access, retaining notes, progress, and review history; identical reimport reconnects to retained learning identity                                           |
| Unreferenced files | Retain for 30 days before automatic physical deletion; another user's references prevent deletion                                                                                      |
| S3 upload failure  | Fail clearly and require a new upload; do not add a 24-hour retry queue or silently publish a permanent local fallback                                                                 |
| Parser upgrades    | Automatically rebuild only affected content in bounded background work; preserve the old working publication until safe replacement                                                    |
| Existing library   | Assign existing operator-imported content to the approved admin target (account ID 1, reconfirmed at cutover); preserve every account and its learning records                         |
| Rollout            | A planned period of app unavailability is acceptable; no zero-downtime or dual-write migration requirement                                                                             |

Keep the current single-App-process deployment contract. Do not add a distributed queue, multi-replica coordination product, per-user buckets, a generic CDN framework, direct S3 uploads, or a billing/quota product as incidental scope. The narrow optional CF adapter in Section 7 is the only new edge delivery scope. Existing upload size, rate, concurrency, format, and resource limits remain the starting constraints, not limits silently removed by S3.

### Approach 3 decision and deferred downsides

**Confirmed on 2026-09-27:** use Approach 3 for processed EPUB and converted-book canonical artifacts in **both local and S3 modes**. Independently compress canonical sections and place those gzip members consecutively in one book file, with a small exact-member map. There is no second outer compression layer. This replaces the old physical canonical representation; it does not add a permanent set of chapter copies. Preserve the complete decoded canonical content, semantic artifact key, and logical chapter/learning identities. Retain original inputs and exact converted EPUBs for their existing resource and repair roles.

This decision does not change PDF/audio Range delivery or the separate comic/EPUB-image member-mapping proposal. Implementation is authorized through the linked plan; deployment and removal of existing integrity boundaries are not implied by this format decision.

**Decision rationale:** independent members provide selective cold reads without retaining another set of chapter bodies or porting the native indexed-gzip reader to Workers. The conservative forward-navigation policy below reduces repeated sequential requests without eager-on-open warming. Keep the costs explicit:

- Independent compression can enlarge short/similar chapters, and exact reads can require more GETs than larger indexed-gzip reads during complete traversal.
- Read-ahead can fetch unused bytes and regress jump-heavy navigation. Numeric byte/cache limits require product qualification.
- Changed packed bytes require whole-object replacement and a matching immutable map; retain the old working publication until replacement activation.
- Large decoded chapters, shared-cache pressure, and provider/Worker resource limits still require bounded admission. Prototype success is not a concurrency, cost, or supported-user guarantee.

### Confirmed forward-navigation read-ahead policy

**Confirmed after the experiments:** keep one packed canonical book file, reuse bounded caches/shared reads, and add small read-ahead batches **only after actual consecutive foreground navigation**. This applies to EPUB and converted-book chapter delivery in both local and S3 modes, not new PDF/audio/comic prefetch rules.

1. First open, resume, backward move, or non-consecutive jump: serve the requested chapter from cache or fetch its exact member, plus shared metadata only if missing. Do not start nearby speculative reads merely because the book was opened.
2. When the user moves to the next logical chapter in the same active reading flow and revision, an uncached request may fetch that chapter and a few following members in one bounded range. Cache hits remain useful without forcing a new batch.
3. Decode/check the requested chapter before delivery. Keep extra members compressed in an optional bounded cache; validate exact revision/range and existing member integrity checks before their eventual use. No permanent chapter copies or whole-book warming.
4. Reuse one client-owned navigation/prefetch flow and shared in-flight work. Background prefetch is not foreground navigation and cannot trigger another batch. Jumps, focus/account/revision changes, cancellation, and pressure retire speculation; they must not cancel another active consumer's shared read.
5. Skip or shorten read-ahead when byte, decoded-size, gap, memory, or concurrency budgets do not allow it. Serve an oversized required chapter individually within its normal safety limits instead of rejecting it because it does not fit a speculative batch.

The measured **up to three members including the requested chapter / 128 KiB compressed range** is the starting qualification candidate, not an approved universal limit. Final cache/memory/concurrency budgets and navigation-intent wiring remain implementation details to verify. Keep gzip level 6 initially; gzip level 9 and compression regrouping are not part of this addition. Implementation is proceeding through the linked plan; production deployment remains a separate decision.

## 2. Storage inventory and exclusions

| Data                                                                  | Authority in S3 mode                                                                    | Local role                                                           |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Reading originals: EPUB/PDF/MOBI/AZW/AZW3                             | Immutable stored objects                                                                | Intake or leased materialization                                     |
| Converted EPUB used by an active book                                 | Immutable stored object                                                                 | Leased build/repair input, not a normal chapter-read prerequisite    |
| Canonical parsed EPUB artifact                                        | Immutable stored object addressed by its existing semantic artifact key                 | Bounded build/repair materialization, not whole-book read caching    |
| EPUB member map and delivery metadata                                 | Required immutable dependencies bound to the exact canonical artifact and logical units | Optional bounded unit/compressed-block cache; no required disk cache |
| Comic originals and required prepared pages                           | Immutable objects plus revision-bound member/object mappings                            | Bounded processing/cache                                             |
| Audiobook accepted audio, supplied covers/subtitles, package manifest | Immutable objects and package references                                                | Intake, media probing, or transcription input                        |
| Avatars, Podcast review audio, generated image bytes                  | Stored objects referenced by their domain records                                       | Normalization or bounded read cache                                  |
| Canonical normalized transcripts                                      | Domain-owned database publications                                                      | Optional temporary exports                                           |
| Library metadata, chapters/pages/tracks, access, learning             | Database                                                                                | Client-specific retained projections remain independent              |
| Optional local sidecars, thumbnails/optimized variants, snapshots     | Rebuildable acceleration unless explicitly published as a reader-required asset         | Bounded, leased, disposable storage                                  |
| Embedded/sidecar covers and prepared reader assets                    | Exact source-member mapping or standalone object with source provenance                 | Cache copies only                                                    |

An audiobook ZIP is an intake wrapper under the existing accepted-package contract: retain its accepted audio, cover, subtitle, and manifest information. This does not introduce a generic original-ZIP download/archive service. Comic archives and Reading source files themselves remain retained source objects.

The following do not move to S3 merely because S3 product storage is enabled:

- Plain-text imports, parsed wordbook entries, OPML subscription records, OCR results, Podcast transcript segments, notes, progress, and review records: keep their database authority.
- Publisher-owned Podcast/RSS audiobook audio: keep existing direct/proxy/subscription behavior; do not automatically mirror it into the bucket.
- Device downloads, playback caches, client read caches, and outboxes: retain their existing device/account ownership.
- Live captions/TTS streams, temporary ASR inputs, parser scratch files: remain transient. Desktop-local playback repairs stay with their device-owned audio.
- Dictionary SQLite artifacts, model weights, application/static files, logs, certificates, and backup archives: retain their separate runtime/operational contracts.

S3 is the durable home of managed file bytes, not an extra permanent mirror. Local mode uses the same domain workflow with a filesystem adapter. In S3 mode, removal of an idle local cache must not remove inventory or prevent later recovery from the database and retained objects.

## 3. Three independent identities

### Private Library Entry

The account-owned inclusion of a domain Library Item. It controls visibility/removal and can retain the learning linkage after removal. It is not the physical file or an upload attempt.

### Content and publication identity

A domain-owned book/comic/audiobook representation with stable item/unit identities, an accepted source/package revision, and an active parsed publication. Compatible content can serve multiple private entries; user overlays must never enter shared parser artifacts.

Keep `SourceItem` / `SourceItemUnit` identities where they already carry learning references. Do not derive new learning IDs from S3 keys, temporary filenames, upload attempt IDs, or cache locations. A global byte hash alone is not enough to merge distinct editions, chapter orders, supplied-subtitle choices, or historically distinct items.

### Stored object identity

An immutable byte sequence and its durable storage receipt. Physical deduplication uses server-verified bytes, not a client-provided hash as proof of ownership. A receipt contains the backend/location, size, checksum, media type, and exact S3 version/ETag where applicable; it is not an access grant or public API shape.

**Implementation proposal:** add a narrow account-to-content Library Entry relation and shared managed-object/reference persistence. Retain domain-specific content/index records rather than inventing one universal all-media model. Upload claims may remain private intake/history records, but must not become a competing authorization authority.

The preparatory `source_items.owner_user_id` cannot remain the admission rule for shared canonical content with multiple private entries. Convert recorded ownership into the entry relation and retire the obsolete policy path in the clean-cut schema/code change. Unassigned operator content must be explicitly adopted by the migration/import operation, never made visible by a null-owner fallback.

## 4. Module boundaries

Keep three deliberately different boundaries:

1. **Managed-file lifecycle:** immutable object publication, durable receipts, deduplication, local/S3 reads, local materialization leases, reference-safe retirement/deletion, and stable storage errors. It knows no HTTP user, library policy, or parser semantics. Build on `app/services/core/s3_storage.py`, not new SDK calls in each feature.
2. **Domain orchestration:** intake, account admission, format validation, content identity, parser candidates, index activation, and removal. `ContentUploadModule` remains the import owner; the Reading, Comic, Audiobook, avatar, generated-image, and review-audio domains retain their own semantics.
3. **Authorized delivery:** the backend resolves current domain permission plus a versioned content-only read descriptor. Server delivery and the optional CF adapter consume that contract; neither invents ownership, parses whole sources on a read, or publishes learning state. Workers implement only bounded projection/image/range delivery, not the full Python provider or another database.

Evolve `app/services/content/upload/store.py` instead of pretending its filesystem-shaped `PublishedUpload.file_path` and `storage_rel_path` already model durable cloud publication. Staging paths remain valid internal worker inputs, but product identity/readiness must use stored references and publication records. Do not recreate the old scanned directory tree as a permanent S3 mirror.

Retain synchronous boto3 operations behind bounded worker-thread calls. Parsing/conversion/archive work uses the existing bounded fresh-process mechanisms. Never hold a database session/transaction across provider waits, file hashing, worker admission, parsing, or response streaming. Cancellation must drain in-flight blocking work before releasing its file/client resources.

Use one configured S3 destination initially, with AWS/Backblaze/Tencent compatibility determined by endpoint, not provider-specific product branches. Keep `AWS_REGION`; do not add `AWS_DEFAULT_REGION` or a redundant provider flag.

The selected default controls new publication, not reinterpretation of old receipts. Mixed local/S3 references are valid during an explicit migration or default change. Keep credentials for referenced S3 objects available. Changing bucket/endpoint requires a controlled migration or a clear configuration failure, never silently treating old keys as belonging to the new bucket. A multi-provider credential registry is not part of this phase.

## 5. Intake, parsing, and publication

```text
Authenticated Upload / explicit owner-selected Bulk Import
  -> bounded local intake
  -> signature/structure/codec validation + server-verified fingerprint
  -> resolve existing compatible content or prepare a new candidate
  -> bounded parsing/conversion/resource extraction
  -> publish required immutable files and artifacts
  -> short transaction: activate index/publication + private Library Entry
  -> retire relevant caches, report Ready, release temporary work
```

1. Keep existing resumable audiobook reception separate from the S3 failure policy. Comic intake should reuse bounded resumable transfer where large archives require it, rather than introduce a second upload queue/protocol. Completion is idempotent: the server verifies committed bytes, atomically claims finalization and records its durable processing intent, and repeated calls return the canonical operation state. A database uniqueness/compare-and-set boundary permits at most one logical processing operation per intake; recovery may execute a step again without creating another publication. Reuse existing session/asset states rather than adding a parallel state machine. Persist component keys once per operation so ambiguous writes can be reconciled; this is not an exactly-once network guarantee or automatic retry of a terminally failed upload.
2. Declare the import destination/kind when formats overlap. A ZIP may be an audiobook package or a comic; an EPUB may be Reading or an image-page comic. Validate the declared domain against actual content. Do not guess ownership/domain from extension alone or change the existing accepted format set.
3. Verify supplied bytes even if a client claims a known digest. Cross-account deduplication must not offer a hash-only file-acquisition API, disclose uploader information, or return another user's upload/job state. A `reused` response must not disclose another account's private entry.
4. Globally deduplicate immutable bytes. Reuse parsed/indexed results only when domain/package identity, exact inputs, and relevant parser/converter/schema fingerprints are compatible. Do not collapse existing book identities just to maximize reuse.
5. Worker candidates contain content-only metadata, index entries, canonical artifacts, required delivery indexes/dependencies, and bounded resource mappings. Derive these from the canonical parser result and validated containers, not a second HTML parse. User progress/highlights/notes are composed later. Paths used by workers must not leak into canonical identities or public responses.
6. Publish required objects with recorded intent and verified receipts. Publish packed artifacts, maps, and any necessary prepared images in bounded work; do not require all expanded outputs or the entire library to coexist on disk. These candidate objects remain unexposed until publication succeeds.
7. `Ready` requires durable source/render inputs, canonical artifacts, qualified chapter delivery dependencies and reader-image mappings, valid index units, and an authorized private entry. A successful original-file PUT is insufficient. Exact member mappings are required publication data for the selected packed format, not optional cache entries. A native seek sidecar is not a normal read dependency for that format. Optional acceleration/thumbnail failures may retain existing safe fallbacks; required delivery dependencies cannot be silently omitted.
8. Activate units, strict learning-reference migration where needed, and the active publication pointer together. For replacements, retain the previous working publication if preparation/activation fails. Invalidate the appropriate account read models before completion becomes observable.

For new imports, parsing normally happens from the received local bytes before final publication. The storage layer may upload completed candidate components incrementally under a tracked operation; this is not public partial readiness or a dual-write product mode.

“Validate and hash during import” means checking the received file and recording its fingerprint while processing an upload or explicit bulk import, **before Ready**. It does not promise exactly one checksum pass. Normal reads trust the exact managed, immutable publication instead of hashing/copying the entire source again on a cold cache miss. Local mode must enforce the same no-in-place-overwrite boundary; external mutable folders are inputs, not serving authorities. Keep existing snapshot guarantees on paths that have not crossed that boundary. Restore/migration verifies bytes before activation. No new PDF block-checksum manifest or universal per-range hashing system is proposed.

## 6. Artifacts and normal reads

### EPUB and converted books

- Keep original input, any exact converted EPUB used by the active publication, and the complete canonical parser representation durably. Do not replace that richer representation with only public chapter text or keep a second full set of chapter bodies just for delivery.
- **Selected physical format — Approach 3:** one canonical gzip file made of independently compressed members at package/report/article fragment boundaries, plus a small exact-member map. Preserve every decoded canonical byte, including richer parser data and separators. Standard concatenated gzip still supports full canonical loading; normal chapter reads use direct member offsets and the existing article codec rather than remote native seek-index decompression.
- Bind the physical format version, object receipt, compressed offsets/lengths, decoded bounds, and existing fragment digests before publication. The authorized DB publication/unit lookup supplies the relevant member mapping, just as it supplies an object receipt; do not fetch every chapter or the whole map to discover one unit. Retain a compact durable map for publication/repair. Missing maps are not cache misses.
- Preserve semantic artifact keys separately from physical checksums/locators and delivery-format versions. Repacking changes gzip bytes/receipts but not logical-unit order, source IDs, sentence anchors, notes, progress, or review identity. Never overwrite an old physical object or reuse its native seek index against new gzip bytes.
- Preserve the low permanent object count: one complete packed canonical plus its small map, not one object per chapter alongside another canonical copy. Accept the independent-compression and per-request tradeoffs described above; do not build an automatic multi-format system.
- A cold chapter read fetches its exact compressed member and necessary shared package data, not the original/converted EPUB or a compulsory full canonical copy. Retain selected-fragment checks on needed bytes; no source existence/hash or full remote-gzip hash pass belongs here. A missing required mapping/object is a publication/repair failure, not permission for full-download fallback or repeated reparsing.
- Bound compressed/decoded units and global cache/stream admission. A very large existing logical chapter must not acquire different identities merely to fit a transport chunk. Verify the whole-unit response/decode boundary; packing data differently does not itself bound API memory. Use the confirmed forward-navigation-only batching policy; qualify its byte/request limits and client trigger integration without recursive prefetch.
- Native `.access.zip` remains relevant to existing local/build/repair paths until the clean-cut conversion; it is not a required remote read dependency of the selected format. Prepare required member maps before activation, not by restoring every canonical after cache eviction. Existing runtime contracts remain unchanged until implementation.
- Prepare validated reader-visible EPUB image/cover mappings during import: an exact bounded ZIP member where qualified, or a standalone object where necessary. Do not expose manifest hrefs as storage keys. Preserve document/resource revision checks and stable application asset URLs.

### Comics and images

Retain the source archive and an exact-source-revision manifest linking opaque `pages/{index}` identities to either a validated archive-member extent or a prepared image object. For qualified stored/deflated ZIP/CBZ and image-page EPUB, record the member's compressed offset/size, decoded bounds, codec, and existing integrity evidence during import. One bounded range GET can then retrieve that image without reading the central directory again or storing a duplicate original image. This worked on both providers in the synthetic experiment; it is not yet qualification of all supported/adversarial ZIP forms.

Preserve traversal, encryption, header consistency, ZIP64/data-descriptor, expansion, image-size, and worker limits. Member offsets come only from validated import metadata bound to the immutable source, never caller input. Decode compressed entries before delivery and preserve original fidelity/provenance for OCR. Unsupported direct-member forms that are already valid imports can use bounded prepared objects rather than silently lose format support. RAR/CBR retains import-time prepared pages; no remote solid-RAR reader is proposed. Optional smaller images/covers remain useful derived representations, not a justification for duplicating every original ZIP image.

Page/cover requests authorize the entry, then fetch the mapped member or standalone image/thumbnail—not a compulsory full archive download. A missing required map/object is a publication/repair error. Fetch a complete decodable image, not arbitrary image-file byte slices.

### PDF and audio

Serve `GET`/`HEAD`, whole-body and bounded-memory Range streaming from the exact stored object. Preserve `206`, `416`, lengths, validators, cancellation, and identity encoding. HEAD must not materialize the source. Current `S3ObjectStore.read_range` returns at most 8 MiB in memory; add a scoped streaming-body primitive rather than reading an entire PDF/audiobook into RAM or issuing an object GET per tiny response chunk. Keep a stream open for a contiguous range with backpressure and cleanup.

Let PDF.js and media players own their existing range/buffering policies. A PDF page can require several scattered ranges; an audio chapter/time is not generally a byte offset. Whole-body/open-ended requests may eventually transfer a complete track without creating a disk copy. Do not prefetch two entire tracks or introduce HLS/transcoding. Optional CF PDF block caching is separately gated in Section 7, not a prerequisite for diskless streaming. CF audio caching and a generalized server range-block cache are not part of V1.

Backend PDF text extraction, rasterization/OCR, conversion, and file-only transcription can still need a verified leased local input. Current reader text-window/thumbnail requests can invoke this work even after the first canvas. Therefore partial PDF document delivery is not proof that the complete reader session avoids full materialization. Keep these jobs separately admitted and measured; do not silently pre-render every PDF page or promise zero scratch space. Ordinary PDF byte delivery and audio playback must not wait for those jobs.

### Optional cache and adjacent look-ahead

For EPUB/converted-book chapters, the [confirmed policy](#confirmed-forward-navigation-read-ahead-policy) gates read-ahead on consecutive foreground navigation:

```mermaid
flowchart TD
    A["Authorize and resolve exact chapter"] --> B{"Chapter cached"}
    B -->|Yes| C["Decode and check if needed, then serve"]
    B -->|No| D{"Consecutive foreground navigation"}
    D -->|No| E["Fetch exact required member"]
    D -->|Yes| F{"Read ahead fits budgets"}
    F -->|No| E
    F -->|Yes| G["Fetch small adjacent batch"]
    E --> H["Decode and check requested member"]
    G --> H
    H --> C
    G -.-> I["Keep extra members compressed if admitted"]
```

- **The policy is selected; numeric defaults are not finalized.** Start qualification with the measured three-member/128 KiB candidate. Bound unit count, compressed/decoded bytes, gaps, in-flight memory, requests, and cache retention. A fixed count of huge chapters is not a sufficient limit.
- Reuse existing Web/Mobile content-only prefetch ownership and its account/focus/cancellation boundaries, but align its trigger with actual forward navigation. Do not infer a user's navigation from shared-cache state or the order of unrelated/background requests. First opens and jumps must not launch an independent warming chain; speculative reads never authorize more speculation.
- Foreground demand takes priority. Cache admission failure skips optional caching/prefetch; it does not fail a bounded read that can otherwise be served. Memory/provider concurrency remain bounded. File-only processing retains separate local-disk reservation requirements.
- Evict idle entries only; protect in-flight leases and abandon speculation under pressure. An open tab does not pin a whole book indefinitely. Cache clearing/loss changes neither content identity nor parser eligibility.
- Shared raw unit/page/range caches contain immutable content only, keyed by publication/object/representation and exact unit or offset/length. Authenticate and authorize before every hit; personal overlays and client caches remain account-scoped. Coalesce equal misses and do not cancel another foreground consumer when one speculative consumer retires.
- Bind reads to the exact immutable publication, range and length. Retain existing EPUB fragment/ZIP member checks and complete small-object checks on already-fetched bytes; do not add a whole-file rehash to every cache miss. An ETag is not necessarily an MD5, and a partial range cannot verify whole-object SHA-256. No new general per-block checksum system is proposed. Decoded-unit caches and any measured adjacent compressed-range coalescing share global admission limits; neither creates an unlimited per-book allocation.
- Measure consumed versus unused speculative bytes, request counts, cold/warm latency, memory/disk high-water marks, and cache hit rate on actual server-to-bucket paths. Optional caching does not eliminate provider-outage failures for uncached data or guarantee a user count from a 40 GiB cache budget.

### Authorization and cache boundaries

Check private entry/domain access before resolving receipts. Apply the same rule to catalogs, narrow counts/search, collections/AI inputs, direct IDs, units, bundles, original/derived assets, OCR, transcription, progress, Continue, and download/media capabilities. Knowing an item ID, old filename, checksum, or cached provider alias is not admission.

Remove public operator-media bypasses for imported libraries. Bind long-lived app media capabilities to the user, resource, and revision and recheck current access when a request starts; this avoids S3 URL-expiry renewal in native players. Protect avatars and private derived resources through their domain ownership instead of anonymous random-key URLs. Never forward application credentials to an object provider.

Keep token-free backend resource identity on clients. Audit private cache headers, URL helpers, avatar/account-switch presentation, explicit downloads, native background playback, and revocation boundaries. Preserve existing offline-admission rules; do not claim a server deletion can instantly erase copies on an offline device.

## 7. Optional Cloudflare delivery

### Deployment choice and V1 scope

Storage selection and delivery selection are independent. Local/server is the default and requires no CF account, hostname or secrets. An operator may enable CF for eligible S3-backed immutable content; mixed local receipts continue through the server. Turning CF off must restore ordinary server routing without moving/rebuilding objects. An explicitly enabled but invalid configuration fails clearly rather than silently changing storage.

**No CF-specific product surface.** Do not add a CF setting, provider picker, onboarding requirement, cache badge, billing panel or provider-specific error copy to any client. The backend owns routing; public APIs return provider-neutral content URLs/capabilities and stable resource identities, not a CF enablement flag, credentials or provider configuration. A delivered hostname may be visible to networking tools; this is product/configuration encapsulation, not a promise to hide the network destination.

**Easy operator enablement is a V1 requirement.** Keep one default-off delivery switch (`server` versus `edge`) in deployment configuration, separate from storage selection. Prepare a pinned Worker deployment with a validated public verification key, audience and edge hostname once, then enable or disable routing through that single backend setting using the normal configuration reload/recreate procedure. Do not require per-book settings, re-upload/repacking, database migration, client build/OTA or a code edit to switch an already-integrated deployment. Centralize selection in one backend delivery resolver and keep the client transport provider-neutral. Previously issued routes must have a bounded safe retirement/fallback path when the switch is disabled; no CF outage may prevent operator return to server delivery. Concrete environment names and setup commands must be documented with the implementation, not claimed to exist now.

| Resource                                                                                  | CF-enabled V1 path                                                                                   | Server responsibility                                                                          |
| ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| EPUB / converted-book chapter core                                                        | Exact packed-member reads, bounded decode/projection, cache completed content-only response          | Import, canonical publication, permission, versioned mapping/context and personalized overlays |
| Managed images, covers and comic pages                                                    | Validated ZIP member or prepared-image object, cache completed image                                 | Import-time extraction/mapping, image variants, ownership and OCR                              |
| PDF document bytes                                                                        | Exact HEAD/Range/whole-body streaming; optional block cache remains off pending its additional gates | Revision-bound manifest/load policy, permission, text/raster/OCR jobs and fallback             |
| Managed audiobook and review audio                                                        | **Not routed through CF in V1**                                                                      | Authorized local/S3 streaming, seeking, background playback and explicit downloads             |
| Catalogs, personal titles, notes, progress, review state, transcripts and DB-only content | Ordinary backend API, not a shared edge content cache                                                | Existing domain authority and account-scoped projections                                       |

Only already-managed, immutable and individually authorized image representations are eligible; this is not a new mirror/proxy for arbitrary external artwork. RAR/CBR remains an import-time prepared-page path. CF does not parse solid archives on demand or add new file formats. Initial CF provider qualification targets B2; S3 compatibility on AWS/Tencent alone does not qualify their edge delivery. Unqualified references/representations stay on the server.

```text
Upload -> server validation/processing -> private local/S3 publication -> Ready

App -> backend checks current access -> short-lived signed ticket
App + ticket -> uncached CF gateway -> local signature/scope/expiry verification
  -> private internal cache hit, or bounded exact S3 fetch and transformation
  -> client receives the same content representation (no backend callback)

CF disabled, unsupported content, or eligible transient edge failure
  -> server checks current access -> local/S3 read -> client

Managed audio -> server checks current access -> local/S3 stream -> client
```

### Easy enablement is a V1 requirement

An operator must not edit Worker source, rebuild clients, re-upload content or run a data migration to turn delivery on. Provide one maintained setup/deploy entrypoint using pinned Wrangler, followed by a short backend configuration recipe. The setup validates the selected CF account, Worker hostname/audience and public verification keys, provisions only explicitly approved resources, and emits redacted configuration guidance. The Worker does not need a reachable backend origin or Tunnel. A custom domain is optional; it must not require changing the main site or making the bucket public. No automatic paid-plan purchase or unrelated DNS edit.

The managed-file cutover is complete. The ticket replacement and its rollout gates are part of [implementation Phase 5](2026-09-27-s3-product-storage-implementation.md#approved-change-offline-verifiable-delivery-tickets); do not replay file migration to enable delivery:

```env
# Existing AWS_* configuration supplies the private S3 destination.
CONTENT_STORAGE_BACKEND=s3
# Default is server; edge uses Cloudflare in V1.
# Enable only after the Worker is configured and qualified.
CONTENT_DELIVERY_BACKEND=edge
CONTENT_DELIVERY_CLOUDFLARE_URL=https://<configured-worker-host>
CONTENT_DELIVERY_DEPLOYMENT_ID=<stable-deployment-slug>
# Export the backend-derived public Ed25519 key; never export SECRET_KEY.
```

The setup owns the matching Worker audience/public-key/cache configuration so operators do not maintain two hand-edited copies. Expose only necessary settings; keep safe cache/stream defaults internal and advanced tuning optional. Provide a redacted configuration preflight/doctor with actionable errors; it is not proof of live authenticated bytes or cache behavior. Normal application startup must not make a successful remote CF call a prerequisite for server availability.

Clients discover permitted delivery routing through their active backend at runtime—no `VITE_*`/`EXPO_PUBLIC_*` Worker address, separate app build or per-user CF setup. Routing/capability refresh remains account-scoped. Disabling is one switch back to `CONTENT_DELIVERY_BACKEND=server` and the normal backend configuration reload; newly resolved requests use the existing server path, with no content relocation or provider change. Define bounded refresh/fallback for already-open readers holding an old edge URL. Installed Self-host env changes use service recreation, not `docker restart`; local/sidecar installs retain their normal restart process. Keep CF URL/public-key configuration unnecessary when disabled. No legacy service-secret or callback adapter is retained.

### Authority and descriptor contract

- FastAPI/PostgreSQL remains the authority; no CF database or replicated permission table. The backend checks current permission when issuing/renewing a ticket and for every server read. Edge GET/HEAD/conditional/cache hits verify the signed grant locally. OPTIONS supplies only bounded CORS policy, not an access grant.
- Resolve the account's entry/domain ownership, logical resource, active publication and exact requested representation in a short database phase. Close it before storage, cache, signing/network or decode waits. A request is bound to that approved revision; a replacement must never mix old metadata with new bytes.
- Use a versioned, validated internal descriptor: opaque publication/resource identity, representation/projection version, exact source receipt/range or member mapping, expected lengths/validators and bounded decode limits. Reject arbitrary client offsets for archive members, arbitrary URLs, unknown variants and oversized envelopes. Embed bounded compressed Python-projected context in chapter tickets; keep the backend context cache keyed by immutable revision. Too-large tickets select ordinary server delivery.
- Use locally verified Ed25519 tickets bound to deployment/audience, account/epoch, resource/revision and exact source plan. Lifetime is at most 300 seconds and no longer than the access token/source grant. There are no Worker-to-backend permission/context calls. Keep account credentials on the normal backend path; never persist tickets or forward the ticket itself to S3.
- Keep provider signing credentials on the backend. Exact short-lived presigned reads travel inside signed, not encrypted, tickets. They are bearer grants—not direct client fetch URLs—and must never be logged or persisted. Pin audience/provider origins, exact receipts and member ranges; reject redirects and arbitrary destinations. Raw signed S3 reads bypass edge caching; completed content is cached separately.
- The same pure content projection must match server output, including sentence anchors, aliases, locale/variant inputs and representation version. Retain existing fragment/member checks on fetched bytes, not new whole-source checks. Personal overlays stay outside the cached response and are composed by their existing owners.

### Cache, revocation and fallback

- Explicitly disable caching of the public gateway and backend ticket responses. Only internal, non-public content handlers cache complete successful responses. Cache identity includes deployment isolation, immutable publication/physical format, resource/member/block and every output-varying representation parameter—not user credentials, renewed signatures or personal state.
- Start with configurable **24-hour freshness** for immutable internal content. It is not guaranteed retention, a global cache, a permission lease or a physical deletion deadline. Eviction/expiry is a safe miss. Use built-in request collapsing first; do not add a distributed lock merely to promise one fill worldwide.
- Browser-facing protected responses use **`private, no-store`**. Adapters must respect this, including existing rebuildable client caches; do not silently persist these responses. Explicit offline downloads keep their separate admission and retention contract. A server access removal cannot erase bytes already delivered or saved offline.
- Removal/server-mode rollback stops new tickets and server access immediately. Existing edge tickets remain usable until their at-most-300-second expiry, independent of content cache TTL. Retire the Worker key/deployment for emergency revocation. Already admitted streams may finish under their deadline; no new request may start with an expired grant. Backend outages do not prevent use of a still-valid edge ticket.
- The backend delivery resolver selects the route; one account-aware, provider-neutral client delivery owner executes it and handles fallback. Unsupported representation or an allowlisted transient edge failure permits at most one server attempt with fresh server authorization. Do not fallback on denial/withdrawal, invalid range, cancellation, or malformed/integrity-failed content. An expired capability follows bounded backend renewal, not a bypass. A failed shared provider can still affect both paths; server fallback is not a guarantee of availability.
- Preserve the exact revision, Range, validators and response shape through fallback. After partial body delivery, the responsible consumer must abort/restart or resume explicitly; never splice an unvalidated server response into an existing edge body. Do not create recursive CF/server retries or hide failures with permanent local publication.
- Keep the selected forward-navigation-only chapter batching rule on either path. Use one navigation/prefetch owner, never a second edge warming chain. Permission descriptors may carry bounded navigation intent, not trust it as authorization; first opens, resumes, jumps and speculative requests cannot trigger a new batch.

### PDF baseline and optional blocks

V1 PDF edge delivery begins with correct streaming, not compulsory caching of an entire PDF. Preserve content length, range/conditional semantics, exact revision validators, cancellation/backpressure and the real backend-attested PDF loading policy. HEAD must not fetch a body. A generic stream wrapper must not turn a known-length response into unknown-length delivery. Keep current canvas-first/native chunk behavior and separately admitted text/raster work.

Worker-managed blocks are an **optional optimization, disabled by default**. If qualified, retain one original PDF object and cache complete internal 200 blocks, then slice/combine the requested bytes into the external response. Do not create permanent block objects, use arbitrary unaligned cached 206 responses as complete blocks, or assume native CDN Origin Range Requests has been qualified. Oversized/full-file requests stream uncached within bounded memory rather than force a whole-file cache fill.

The prototype demonstrated useful warm reuse but also slower/overfetching cold fills, internal copying and continued fills after early exit. Before enabling blocks, define and test block size, total per-request fill bytes, in-flight memory and concurrency, shared-fill cancellation, and exact conditional/EOF behavior. A concurrency cap alone is not an after-disconnect byte cap. Resolve the retained PDF.js stream-finalization discrepancy rather than treating rendered canvases/full byte counts as proof every transport lifecycle passed. The experimental 1 MiB/four-read settings are **not production defaults**. Audio block caching is outside this V1 gate.

### Qualification and operating boundary

The probes support the architecture, not a production acceptance claim. Synthetic authority and component tests do not replace real permissions, Web/Mobile/Desktop routing, downloads, account retirement or native PDF journeys. Test cold/warm/resume/reopen separately, including oversized units, malformed archives, cache pressure and outage. Do not promise a user count from cache capacity or uniformly faster first-open latency.

For enabled deployments, budget for Workers Paid and confirm the applicable media/cache terms and provider egress eligibility before rollout. Free-plan success does not prove sustained CPU suitability or unlimited media delivery; a paid Worker alone is not a blanket exemption from CDN/media limits. The implementation must have explicit CPU/decode/stream/concurrency limits and a qualified server path. Do not freeze pricing or create a subscription/DNS route automatically. Deploy through owned versioned configuration with least-privilege secrets and rollback; no Tunnel or public backend authority route is needed.

Implementation references: [authenticated cache entrypoints](https://developers.cloudflare.com/workers/cache/examples/), [cache/range behavior](https://developers.cloudflare.com/workers/cache/configuration/), [known-length streams](https://developers.cloudflare.com/workers/runtime-apis/streams/transformstream/#fixedlengthstream), [Worker limits](https://developers.cloudflare.com/workers/platform/limits/), and [media-service terms](https://www.cloudflare.com/service-specific-terms-application-services/). Recheck these against the pinned runtime before implementation; successful prototypes do not override platform contracts.

## 8. Transcript authority

Normalized timed text, language, source evidence, and immutable transcript revisions belong in domain-owned database publications, separately from shelf/list metadata. Bound transcript size/read work and add chunked access if existing real inputs require it; do not hydrate whole transcripts in library queries. Generate SRT/VTT exports on demand rather than maintain a second generated-file authority.

Retain imported SRT/VTT/LRC files with their accepted package and normalize their content for the application. Keep imported subtitle selection separate from compatible AI-generated results.

- Podcast publications remain shared episode facts, with current revision semantics. Personal jobs, bookmarks, selections, and review state remain private.
- Imported-audiobook generated results may be reused only for server-verified identical audio, compatible track/range coverage, language, and generation/normalization semantics. URL, title, duration, or a client hash is not proof.
- A user's existing selected transcript revision must not silently change because another user forces regeneration. The shared result and the user's selected publication are separate concerns.
- RSS audiobook publications retain their authorized subscription/edition/chapter/source-revision rules. Publisher metadata is not an exact audio hash; do not merge RSS and uploaded-audio identities without evidence or start archiving RSS audio for convenience.

## 9. Scheduled work

The current startup/hourly index runs refresh filesystem inventory and perform version checks, parsing and access-sidecar backfill. Replace that inventory dependency in **both** local and S3 modes.

| Trigger                                | Target work                                                                                                                            |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Accepted import                        | Process the explicit content operation immediately                                                                                     |
| Startup                                | Reconcile tracked interrupted operations and identify relevant outdated publications; do not enumerate content folders/S3 as inventory |
| Maintenance interval                   | Narrow DB checks for eligible work, expired intake/cache data, and unreferenced-object deletion                                        |
| Parser/converter/index contract change | Schedule only affected known content by recorded build fingerprints                                                                    |
| Cache miss/eviction                    | Fetch bounded referenced objects/spans; no mandatory whole-book hydration or semantic reindex                                          |
| Manual rebuild                         | Explicitly process selected known content through the same candidate/activation boundary                                               |
| RSS/feed timer                         | Retain its existing domain-specific refresh behavior                                                                                   |

A normal maintenance pass over an unchanged library performs zero semantic parses and no bucket inventory listing. An upgrade may intentionally process many affected books, but one bounded heavy worker at a time must not eagerly materialize the entire library. Compatible shared content should not be rebuilt independently for every account.

Retain the old active artifact while building a replacement. Persist a failure fingerprint/reason so the same failed input/build does not loop every hour. An explicit retry or changed input/build/policy may allow another attempt. An empty local cache, changed cache path/mtime, or sidecar miss is never an input change.

Library Refresh means refreshing the admitted DB view, not a disguised folder import or forced whole-library rebuild. Provide explicit bulk import and explicit rebuild commands/actions for those different operations. No separate distributed scheduler is required.

## 10. Failure, concurrency, and deletion

### Minimal required publication bookkeeping

This is not an automatic upload-retry feature. Before external writes, persist the operation identity, intended immutable key, expected digest/size, and pending component/reference. Record verified receipts before visibility. A timeout after PUT is ambiguous; reconcile the exact intended object/version instead of blindly overwriting, claiming absence, or forgetting an orphan.

Serialize competing publication/reference changes in short database phases, with portable SQLite behavior and real PostgreSQL concurrency tests. A process-local hash lock alone is not durable evidence. Never delete an object another publisher or reader has acquired. Keep the store/client and local-file leases alive until their actual blocking work/streams close.

User-visible S3 upload failure is terminal for that attempt and offers a new upload. Cleanup/reconciliation may finish safe bookkeeping later; it must not quietly reactivate a failed user upload or introduce an indefinite retry queue. Existing resumable client intake and crash reconciliation are distinct from retrying an explicitly failed S3 publication.

### Removal and physical cleanup

Removal retires only the requesting user's entry. Preserve learning identity and records; content-dependent review/read entry points must handle unavailable source bytes honestly rather than deleting history or bypassing admission. Reimport of identical content revives the user's retained linkage, not a globally tombstoned upload ban.

Physical liveness includes every active domain reference, required artifact/image dependency, and in-flight lease—not just upload claims. Start the 30-day retirement clock when the last required reference is released. A reference acquired before deletion wins must cancel retirement; once deletion owns an object, a new publication must not attach to disappearing bytes.

Recheck authoritative references before deletion. A cached reference count is not sufficient authority. Persist deletion intent and the exact receipt, delete the recorded S3 version where present, and retain recoverable state until cleanup is confirmed. A provider outage may defer cleanup; never discard the only receipt or sweep an unrelated prefix/bucket. Local eviction is a separate operation and never removes the durable object record.

## 11. Migration and recovery constraints

Observe the actual release, schema interval, accounts, inventory, active publications, available scratch disk and recovery configuration before a separately authorized rollout. Dated production snapshots and benchmark cleanup records are local evidence, not durable migration preconditions. Do not assume empty upload/asset tables, sufficient free disk, or unchanged deployment state.

The agreed adoption target for existing operator content is account ID 1, subject to explicit operator confirmation at cutover. Preserve every account's learning records; do not preserve shared-library visibility as a compatibility bypass. Migration tests must also cover non-empty managed uploads, transcripts, generated images and retained/inactive items.

Migration must reuse existing book/unit IDs, converted EPUB bytes, canonical active artifacts, and learning linkage. Do not bundle a parser-identity upgrade into the storage move. Repack exact existing canonicals into the selected member format and prepare exact mappings, plus image-member maps or required prepared images from verified containers. Neither operation is permission to change chapter boundaries or run a new parser. Preserve historically distinct items even when their physical bytes deduplicate.

Use a dry-run inventory/mapping and a latest-backup PostgreSQL rehearsal before the authorized cutover. Upload/verify existing files in place and prepare dependencies in bounded batches. Keep original source and rollback evidence until the new read paths and restored-state invariants pass; local-byte reclamation must be explicit and narrowly scoped. Existing unrelated/unsupported sidecars are not permission for broad folder deletion.

The current SQL backup does not include product files. Recovery after this change needs both the DB snapshot and referenced objects/versions; S3 durability and the 30-day retirement policy are not independent backups. Coordinate backup retention, retained versions, and object-deletion policy. Protect recovery points through compatible retention or independent file backups; this does not require building a new backup-orchestration platform. Automatic provider lifecycle expiration of live/recoverable objects must not undermine application references.

Detailed sequencing, rollback boundaries, and required evidence are in the implementation plan. Enabling or disabling CF changes delivery only; it is not a data migration, a restore mechanism, or permission to reclaim sources.

## 12. Success criteria

- All supported product-file domains, including managed audio, work with both local and S3 adapters; empty local caches do not erase inventory.
- CF disabled needs no CF infrastructure. A maintained setup/preflight plus backend-only configuration enables it without source edits, client rebuild, re-upload or migration; disabling restores server routing. When enabled, eligible chapters/images/comics/PDF can use the Worker; local receipts, unsupported representations and all managed audio use the server. No client gets provider credentials or S3 bearer URLs. CF has no user-facing setting/provider UI; after operator setup, one delivery switch changes routing without content migration, code edits or client rebuilds.
- Both delivery paths enforce current access on new content requests, including hot-cache and HEAD/conditional requests. Retryable edge failure permits bounded independently authorized server fallback; denial never does. Authority outage fails closed.
- CF caches only immutable content behind the gateway, with revision/representation isolation and bounded fills. PDF Range streaming preserves real client behavior; its block cache remains off until its additional cold-fill, cancellation and stream-completion gates pass.
- Two-account tests prove private metadata, direct resources and capabilities, global byte reuse, independent removal, and safe last-reference cleanup.
- Opening a cold chapter uses its qualified unit mapping and bounded dependencies/spans, without original/converted EPUB access or mandatory full-artifact materialization. Read amplification is measured and bounded; fetching a complete tiny artifact within one block is allowed. Reads work without a disk cache; pressure abandons speculation before disrupting in-flight reads.
- Opening a cold comic page/EPUB image fetches the mapped member or prepared object, not a compulsory full source archive. Managed local PDF/comic serving also avoids cold full-source hash/copy checks without weakening remaining mutable-path protections. EPUB read-ahead starts only after consecutive foreground navigation, remains bounded and non-recursive, and shares equal in-flight misses; first opens and jumps fetch no speculative chapters. Library listing performs no provider scan; unchanged maintenance performs no parse.
- Parser upgrades replace only safe affected publications; failed work preserves the previous readable artifact and does not retry indefinitely.
- PostgreSQL and Desktop SQLite preserve identities and learning data through schema and ownership conversion.
- Actual Web/Desktop/Mobile journeys cover imports, comic rendering/OCR, Range playback, protected avatars/clip audio, transcript reuse, account switching, removal/reimport, and cold-cache recovery.
- Live provider tests are opt-in, use only owned synthetic objects, redact credentials/provider diagnostics, and verify cleanup. `.env.s3` may be consumed internally, never read/displayed as text.
- No successful provider probe or preparatory migration is represented as proof that full product S3 integration has shipped.
