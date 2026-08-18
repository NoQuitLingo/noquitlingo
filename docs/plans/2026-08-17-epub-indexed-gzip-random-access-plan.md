# EPUB Indexed-Gzip Random-Access Read Plan

**Status:** Implemented and locally verified; production rollout pending

**Date:** 2026-08-17

**Scope:** Backend EPUB artifact persistence, chapter bundle reads, artifact cache lifecycle, native dependency packaging, production rollout

**Baseline commit:** `fb4f5a8f73bd61d9e6d126c0ba67d24e004c5e79`

> This document is an execution artifact, not a long-term source of truth. After
> implementation, the permanent artifact-read and fallback contract must be
> summarized in `docs/playbooks/content-protocol-epub.md`. Do not copy this full
> plan into `AGENTS.md`.

## Implementation Evidence

- The canonical artifact remains schema `3` with parser/document/index schemas
  `4/4/5` and unit model `7`; byte-compatibility tests and the complete Calibre
  corpus comparison reported no new compatibility-component changes.
- Full corpus run `20260818T104529Z-30a75f6a8f9a` covered `205` unique source
  checksums: `202` unchanged, the same three historical exceptions, and zero
  regressions against the frozen baseline.
- A stricter fresh-process access run covered all `15,955` article descriptors
  in `204` valid books plus one expected invalid ZIP. Every indexed bundle hash
  matched the canonical whole-reader bundle hash, and no indexed hit called
  `_load_epub()`.
- Final pathological run `20260818T104130Z-67744101067e` retained the exact
  artifact key and bytes with zero regression. Build RSS was `189,259,776`
  bytes versus `316,780,544`; build time was `36.94 s` versus `38.54 s`; the
  access ZIP was `60,700` bytes, or `1.70%` of the canonical gzip.
- Pathological first/middle/final reads were `69-81 ms` at `100-102 MB` peak RSS
  versus `2.55-2.85 s` at `258-260 MB` through the legacy reader. The incident
  book reads were `176-191 ms` at `105-109 MB` and reproduced all frozen bundle
  hashes.
- Across the corpus, access ZIPs totaled `2.09%` of canonical gzip bytes. All 67
  canonical gzips at least 1 MiB stayed below `7.48%`; only tiny fixtures no
  larger than `76,331` bytes exceeded the fixed-metadata-sensitive 15% ratio.
- The Windows PyInstaller executable and Debian native environment both built,
  imported, and exercised the pinned index implementation, including index
  import and positional `pread`.
- Final focused EPUB/index verification passed `384` tests with one
  fixture-dependent skip. The complete backend gate passed `2,604` tests and
  reproduced only two known, unrelated baseline failures in SQLite timestamp
  serialization and Maestro route-wrapper ownership.
- Release `v0.5.17` deployed the writer and native dependency with reads disabled.
  Its startup Reading scan correctly skipped all current projections, which exposed
  that rollout tooling still required an explicit sidecar backfill.
- The pre-release follow-up adds an automatic post-index sidecar-only phase for
  database-active keys. It uses one bounded disposable process per missing
  sidecar, preserves canonical bytes and database state, and reports optional
  failures separately. Focused upgrade/fresh-index verification passes, including
  a real spawned-process backfill. Indexed reads now default on for release builds;
  `ENABLE_EPUB_INDEXED_GZIP_READS=false` remains the immediate rollback.

## Decision

Retain the current canonical EPUB `.json.gz` artifact unchanged and add one
small, disposable random-access index per artifact using
[`indexed_gzip`](https://github.com/pauldmccarthy/indexed_gzip/tree/v1.10.3).

The implementation will:

- Keep artifact schema `3`, parser schema `4`, document schema `4`, unit model
  `7`, and index schema `5` unchanged unless implementation evidence discovers a
  semantic change.
- Keep `source_items.active_epub_artifact_key` as the only database-owned active
  pointer.
- Keep the artifact key as the SHA-256 of the existing canonical semantic JSON.
- Preserve the existing `.json.gz` bytes and whole-artifact reader as the
  authoritative compatibility path.
- Add `<artifact-key>.access.zip`, containing an exported gzip seek index and a
  compact manifest of canonical JSON fragment offsets.
- Load only the requested logical article on the normal bundle request path.
- Fall back to the existing whole-book loader on every missing, incompatible,
  corrupt, unsupported, or unavailable access index.
- Never make access-index generation a condition for activating an otherwise
  valid canonical artifact.

This is a read-path projection, not a second artifact authority. It may be
removed and rebuilt without changing user data or durable references.

## Pre-release Production-Data Constraints

LumoraLingo is not yet publicly released, but its persistent internal production
environment has one user. Pre-release status narrows rollout scope but does not
make production state disposable.

The implementation must preserve:

- Reading progress and cursors.
- Sentence and Reading Review state.
- Notes and typed locators.
- Source item and source unit IDs.
- Unit order, boundaries, document spans, fragments, and sentence anchors.
- Active canonical artifact keys.
- Existing artifacts throughout rollout and rollback.

No request, startup task, or cache repair may activate a different artifact
key. Access-index failure must never make a valid active book unreadable.

## Problem

A cold bundle request currently loads the complete canonical artifact before it
selects one chapter:

1. Read the complete gzip file.
2. Decompress the complete canonical envelope.
3. Decode and parse the complete JSON object.
4. Reconstruct all rich documents.
5. Reconstruct all logical articles and their `ContentBlock` objects.
6. Recompute the complete semantic artifact hash.
7. Deep-copy all projected articles.
8. Select the requested chapter.

The provider cache masks this work for at most five books and five minutes.
After expiry or eviction, the next request repeats the whole-book load.

### Current read path

```mermaid
flowchart LR
    A[Open chapter 500] --> B[Read artifact.json.gz]
    B --> C[Decompress full envelope]
    C --> D[Parse full JSON]
    D --> E[Reconstruct all documents]
    E --> F[Reconstruct all units]
    F --> G[Deep-copy all units]
    G --> H[Select chapter 500]
    H --> I[Return ContentBundle]
```

### Measured baseline

Exact incident artifact:

- Source item: `775f7a7e55017270`
- Artifact key:
  `8e8630003a0781b3a2b3ee67150071cbf2d6d0a240edcbd0db4e4345e555bbba`
- Canonical gzip: `6,603,215` bytes
- Canonical envelope: `73,824,128` bytes
- Documents: `1,822`
- Logical articles/index entries: `1,822`

Fresh-process cold load after `fb4f5a8f`:

| Phase                | Seconds |
| -------------------- | ------: |
| Source checksum      |    0.02 |
| Artifact load        |   16.20 |
| Project all articles |    1.11 |
| Backend cold total   |   17.33 |

Inside artifact load:

| Phase                                      | Seconds |
| ------------------------------------------ | ------: |
| Read gzip                                  |   0.003 |
| Decompress                                 |   0.162 |
| UTF-8 decode                               |   0.069 |
| JSON parse                                 |   0.686 |
| Reconstruct and validate complete artifact |  15.514 |

The bottleneck is not disk I/O or Deflate. It is reconstructing and validating
all book objects for a one-unit request.

## Why `indexed_gzip`

The standard `gzip.GzipFile.seek()` must decompress from the beginning to the
requested uncompressed position. `indexed_gzip` adds seek points that map
compressed and uncompressed offsets. Each seek point carries a 32 KiB window
needed to resume Deflate decoding.

`indexed_gzip` does not identify JSON objects. Lumora must record the exact
uncompressed offset and length of each canonical article while writing the
artifact. Both parts are required:

- `seek.gzidx`: compressed-stream seek points.
- `manifest.json`: semantic fragment locations and identities.

The project has no write support. Lumora will keep its existing deterministic
streaming gzip writer, then build and export the read index after canonical
publication.

### Local dependency probe

`indexed_gzip 1.10.3` installed successfully from a wheel in the local CPython
3.13 environment. PyPI publishes stable-ABI wheels for normal CPython 3.11+
and platform wheels for Windows, Linux, and macOS. The package uses the zlib
license and contains a native C/Cython extension.

### Exact incident seek benchmark

A fresh exported index was measured against the exact canonical artifact:

| Seek spacing | Seek points |  Exported index |   Build | Random 512 KiB read |
| ------------ | ----------: | --------------: | ------: | ------------------: |
| 1 MiB        |          64 | 2,065,571 bytes | 0.089 s |             0.006 s |
| 4 MiB        |          19 |   590,201 bytes | 0.094 s |             0.020 s |
| 8 MiB        |          10 |   295,127 bytes | 0.099 s |             0.026 s |

Use `4 MiB` spacing initially. It keeps the raw seek index below 9% of the
canonical gzip while leaving random 512 KiB reads around 20 ms on the measured
machine. Store the exported index inside a Deflated access ZIP; its repeated
32 KiB windows may compress further.

## Goals

1. Make backend cold-open cost proportional to one requested logical article,
   not the complete book.
2. Preserve canonical artifact bytes, semantic hashes, and all public bundle
   behavior.
3. Keep one small access-index file per canonical artifact, not one file per
   unit.
4. Keep the access index optional, immutable, content-bound, bounded, and
   garbage-collectable.
5. Retain immediate fallback to the current whole-artifact path.
6. Add no database table, queue, scheduler, Redis dependency, or generalized
   content-storage framework.

## Non-Goals

- Replacing the canonical `.json.gz` container.
- Changing parser, document, unit, index, or artifact semantics.
- Changing EPUB source IDs or durable locator behavior.
- Loading EPUB image/font/media bytes into the access index.
- Making original EPUB XHTML a request-time reading representation.
- Removing the whole-artifact loader.
- Expanding random access to Podcast, Audiobook, Comic, or PDF content.
- Introducing a custom compression format.
- Solving frontend rendering or network latency without separate evidence.

## Target Architecture

### Stored files

```text
cache/epub-artifacts/8e/
├── 8e863000...55bbba.json.gz
└── 8e863000...55bbba.access.zip
```

The canonical file remains authoritative. The access ZIP is a derived cache:

```text
8e863000...55bbba.access.zip
├── manifest.json
└── seek.gzidx
```

### Proposed read path

```mermaid
flowchart LR
    A[Open chapter 500] --> B[Resolve active artifact key]
    B --> C[Load access manifest]
    C --> D[Verify exact gzip identity]
    D --> E[Import indexed_gzip seek index]
    E --> F[Find unit offset and length]
    F --> G[pread selected JSON fragment]
    G --> H[Verify fragment SHA-256]
    H --> I[Validate one article]
    I --> J[Shared bundle projection]
    J --> K[Return identical ContentBundle]

    C -. missing or invalid .-> L[Existing whole-book loader]
    D -. mismatch .-> L
    E -. native/index failure .-> L
    G -. read/hash failure .-> L
    L --> K
```

### Publication sequence

```mermaid
sequenceDiagram
    participant W as EPUB index worker
    participant C as Canonical artifact store
    participant A as Access-index store
    participant D as Database activation

    W->>W: Parse and finalize logical units
    W->>C: Stream canonical gzip and record layout
    C->>C: Validate semantic key and published bytes
    C-->>W: Canonical artifact ready
    W->>A: Build full gzip seek index
    W->>A: Write manifest.json + seek.gzidx to temp ZIP
    A->>A: Validate binding, bounds, and sample fragments
    A->>A: Atomic create-if-absent publication
    A-->>W: Access index ready or optional failure
    W-->>D: Return validated EpubIndexCandidate
    D->>D: Migrate references and activate canonical key
```

The access index should normally be complete before candidate return, but its
failure is cache failure, not content failure. The candidate remains eligible
for canonical activation and records an access-index warning for diagnostics.

## Access Manifest Contract

Create an explicit versioned model, tentatively `EpubArtifactAccessManifestV1`.
Offsets are unsigned 64-bit positions in the decompressed canonical envelope.
Lengths are exact standalone canonical JSON fragment lengths.

```json
{
  "schema_version": 1,
  "indexed_gzip_version": "1.10.3",
  "spacing_bytes": 4194304,
  "artifact_key": "8e863000...",
  "artifact_format_version": 3,
  "build_fingerprint": "...",
  "source_sha256": "...",
  "source_item_id": "775f7a7e55017270",
  "gzip_sha256": "...",
  "gzip_size": 6603215,
  "envelope_size": 73824128,
  "package": {
    "offset": 0,
    "length": 0,
    "sha256": "..."
  },
  "parse_report": {
    "offset": 0,
    "length": 0,
    "sha256": "..."
  },
  "toc": [],
  "articles": [
    {
      "article_ordinal": 500,
      "unit_index": 500,
      "source_id": "epub:775f7a7e55017270@u7:500",
      "title": "Chapter title",
      "document_path": "...",
      "href": "...",
      "toc_href": "...",
      "start_fragment": null,
      "end_fragment": null,
      "offset": 18429433,
      "length": 16842,
      "sha256": "..."
    }
  ]
}
```

Final field names must follow existing provider/index terminology. Do not assume
that article ordinal, persisted `unit_index`, and index-entry count are always
identical; the pathological reference currently has 336 articles and 334 index
entries. Map explicitly by article ordinal, source ID, and unit index.

The manifest stores lightweight TOC/article descriptors once. The canonical
article fragment stores blocks and full text. The parse report remains one
book-level object and is never copied into each article or unit descriptor.

## Canonical Layout Recording

The current streaming codec already emits one canonical package, document,
article, and parse-report segment at a time. Extend that boundary with a layout
observer instead of reparsing serialized JSON.

The observer must record:

- Start offset before the first byte of a standalone fragment.
- Exact fragment byte length.
- SHA-256 of the exact fragment bytes.
- Article ordinal and durable identifiers.
- Final decompressed envelope length.

Requirements:

- Offsets are measured in the final canonical envelope, including outer-envelope
  prefixes.
- Fragment bytes exclude array commas and brackets so `json.loads(fragment)` is
  valid.
- Strings containing braces, brackets, escaped quotes, backslashes, Unicode, or
  control escapes do not affect boundaries because boundaries come from the
  encoder, not a scanner.
- Coalescing into 64 KiB output chunks must not lose segment boundaries.
- Layout recording must not retain all fragment bytes.
- Layout generation must produce exactly the existing canonical byte stream.

A small immutable result such as `EpubArtifactLayout` should be returned by the
filesystem publication operation or an adjacent codec operation. Avoid module
or provider instance state.

## Integrity Model

An imported `indexed_gzip` index automatically disables its full-stream
CRC/size check. Lumora must not treat the imported index as self-authenticating.

Before a random read:

1. Validate access-manifest schema and configured bounds.
2. Match artifact key, build fingerprint, source checksum, artifact format, and
   indexed-gzip version policy.
3. Match canonical gzip size.
4. SHA-256 the compressed gzip and match `gzip_sha256` on a cold descriptor
   load. Cache this binding only by exact path, size, and modification time.
5. Reject negative, overlapping where forbidden, overflowing, or out-of-envelope
   ranges.
6. Import `seek.gzidx` with a bounded byte size.
7. Read exactly the declared fragment length.
8. Match the fragment SHA-256.
9. Decode UTF-8 and parse exactly one JSON object.
10. Validate Pydantic/content models and article identity.
11. Fall back on any exception or mismatch.

The access ZIP is internal generated data, but still enforce:

- Exactly the expected entry names.
- Maximum two entries.
- Maximum compressed and expanded entry sizes.
- No extraction to the filesystem.
- No path traversal.
- No duplicate names.

The compressed artifact hash binds the opaque gzip seek index to the exact
canonical file. Fragment hashes detect incorrect offsets and selected-range
corruption. The existing whole-reader remains the final fail-closed verifier.

## Cache Model

Do not solve this by retaining more complete books in API memory.

Add a small bounded cache for validated access descriptors:

- Key: artifact key plus canonical file version.
- Value: parsed manifest and imported seek-index bytes or a lightweight reader
  factory.
- Bound by bytes, not only entry count.
- Do not retain a native file handle indefinitely.
- One reader per operation is acceptable initially; benchmark before pooling.
- Keep the existing single-flight behavior so concurrent first opens do not
  duplicate validation/import work.

A separate small selected-unit bundle cache may be considered only after the
random reader is correct. It is not required for the first implementation.

## Provider Boundary

`fetch_sync()` must not duplicate bundle construction logic.

Extract a shared projection that accepts:

- Artifact identity.
- One caller-owned article mapping.
- Article descriptors/TOC context.
- Requested chapter index.
- Filename/source identity.

Both paths call the same projection:

```text
legacy whole artifact -> selected article -> shared bundle projector
indexed random access -> selected article -> shared bundle projector
```

The shared projector remains responsible for:

- Content profile and progress unit.
- Capabilities.
- Stable source ID.
- Stable block and anchor IDs.
- TOC metadata.
- Document spans and fragment metadata.
- Artifact/schema metadata.

`get_articles()` and parser/index-candidate paths continue using the whole
artifact. Only request paths that already possess the database-active artifact
key and a concrete chapter index may use random access.

Asset reads may load the package fragment through the same random reader when
needed. Image and media bytes remain lazy reads from the original EPUB.

## Detailed Implementation Sequence

### Task 1: Freeze Cold-Open Compatibility And Performance Baselines

**Files:**

- Create: `scripts/benchmarks/_epub_random_access_probe.py`
- Modify: `scripts/benchmarks/epub_reference.py` or the narrow EPUB benchmark
  integration point
- Modify: `tests/test_epub_reference_benchmark.py`

Add a fresh-process probe that measures first, middle, and final chapter bundle
loads for:

- Exact incident EPUB.
- Pathological EPUB.
- At least one ordinary small EPUB.

Record:

- Canonical artifact key and source identity.
- Chapter source ID and index.
- Full `ContentBundle` canonical SHA-256.
- Wall time by source hash, access descriptor, gzip read, JSON/model decode, and
  bundle projection.
- Peak RSS.
- Fallback reason, if any.

Freeze old-path outputs before adding the fast path.

### Task 2: Pin And Package `indexed_gzip`

**Files:**

- Modify: `pyproject.toml`
- Modify: `uv.lock`
- Modify as needed: production/desktop dependency probes
- Test: `tests/test_runtime_dependencies.py`

Pin `indexed-gzip==1.10.3` initially. Verify import and a small seek/read probe in:

- Windows development CPython.
- Debian production image.
- Packaged desktop sidecar.
- CI-supported architecture matrix.

Treat import/native-load failure as feature unavailability and use the legacy
path. Do not make backend startup fail solely because random access is
unavailable until packaging evidence justifies a stricter policy.

Capture zlib-license attribution in the existing third-party license mechanism
if required by packaging policy.

### Task 3: Add Access Models And Codec

**Files:**

- Create: `app/services/content_providers/epub/artifact_access.py`
- Modify: `app/services/content_providers/epub/artifact_codec.py`
- Test: `tests/test_epub_artifact_access.py`

Implement:

- Versioned manifest models.
- Fragment/range models with strict integer bounds.
- Canonical manifest encoding.
- Access ZIP encode/decode with entry limits.
- Gzip/artifact binding checks.
- Fragment identity validation.

Start tests with malformed manifests, integer overflow, duplicate unit mapping,
wrong artifact identity, oversized entries, duplicate ZIP entries, missing
entries, and unsupported schema/library versions.

### Task 4: Record Layout Without Changing Canonical Bytes

**Files:**

- Modify: `app/services/content_providers/epub/artifact_codec.py`
- Modify: `app/services/content_providers/epub/artifact_store.py`
- Test: `tests/test_epub_artifact_store.py`
- Test: `tests/test_epub_artifact_access.py`

Add layout recording around package, parse-report, and article segment emission.

Required tests:

- Canonical semantic payload bytes remain byte-for-byte equal to the existing
  encoder.
- Canonical envelope bytes remain byte-for-byte equal.
- Gzip artifact key, envelope size, and gzip size remain unchanged for frozen
  fixtures and exact benchmark books.
- Every recorded fragment parses independently and equals the corresponding
  existing payload object.
- First, middle, and final article offsets are correct.
- Escaped/Unicode content cannot shift boundaries.
- Layout memory is proportional to descriptor count, not envelope bytes.

### Task 5: Build And Atomically Publish The Access ZIP

**Files:**

- Modify: `app/services/content_providers/epub/artifact_access.py`
- Modify: `app/services/content_providers/epub/artifact_store.py`
- Test: `tests/test_epub_artifact_access.py`
- Test: `tests/test_epub_artifact_store.py`

After canonical artifact publication and validation:

1. Compute compressed gzip SHA-256 and size.
2. Build the complete indexed-gzip index with 4 MiB spacing.
3. Export the opaque index to memory or private temporary storage.
4. Build the canonical access manifest from the recorded layout.
5. Write `manifest.json` and `seek.gzidx` into a deterministic temporary ZIP.
6. Validate ZIP entries, manifest binding, imported index, and sampled fragments.
7. `fsync` the temporary ZIP.
8. Publish create-if-absent beside the canonical artifact.
9. If a concurrent writer won, validate the existing access ZIP.
10. Remove temporary files in every outcome.

Access-index failure is logged and returned as optional publication diagnostics.
It does not delete or invalidate the canonical artifact.

### Task 6: Implement The Bounded Random Reader

**Files:**

- Modify: `app/services/content_providers/epub/artifact_access.py`
- Test: `tests/test_epub_artifact_access.py`

Implement bounded operations for:

- `load_article(artifact_key, article_ordinal|unit_index|source_id)`
- `load_package(artifact_key)`
- `load_parse_report(artifact_key)`
- `load_toc_descriptors(artifact_key)`

Use `IndexedGzipFile.pread()` with the exact manifest range. Validate compressed
artifact identity before importing the index and fragment identity after read.
Return typed, caller-owned values; never expose native reader state.

Tests must cover:

- First, middle, and final fragment reads.
- Concurrent reads.
- Wrong index for a valid gzip.
- Truncated/corrupt gzip.
- Truncated/corrupt exported index.
- Offset, length, and fragment-hash corruption.
- Missing access ZIP.
- Native import/seek/read exceptions.
- Bounded read rejection before allocation.

### Task 7: Add The Provider Fast Path

**Files:**

- Modify: `app/services/content_providers/epub_provider.py`
- Modify as needed: `app/api/routers/content_interfaces/content_bundle.py`
- Test: `tests/test_content_bundle_router_unit.py`
- Test: `tests/test_epub_artifact_access.py`
- Test: `tests/test_epub_artifact_store.py`

Refactor bundle construction into one shared projection. Then:

1. Resolve the database-active expected artifact key as today.
2. Attempt indexed access only when a concrete chapter index and active key are
   present.
3. Load the selected article and manifest TOC descriptors.
4. Produce the bundle through the shared projection.
5. On access failure, emit a structured metric/log reason and call the current
   whole-artifact path.

Do not schedule reindexing merely because an access ZIP is missing. Existing
artifact consistency behavior remains authoritative.

### Task 8: Add Access-Index Backfill And Lifecycle

**Files:**

- Create: `app/services/content/reading/epub_access_backfill.py`
- Modify: `app/services/content/reading/reading_content_indexer.py`
- Modify: `app/services/content_providers/epub/artifact_store.py`
- Test: `tests/test_epub_access_backfill.py`
- Test: `tests/test_reading_content_indexer_flow_unit.py`
- Test: `tests/test_epub_artifact_access.py`

New successful index builds generate access ZIPs automatically. After content
indexing and database cleanup are persisted, every startup, periodic, or manual
Reading scan also checks database-active artifact keys and backfills missing
sidecars. The backfill loads and validates the existing canonical artifact in one
bounded disposable process per key; it does not reparse source EPUBs, reindex
units, or update active pointers.

Do not build an access index synchronously in an API request. Missing indexes
continue through the legacy path until the post-index backfill phase repairs
them. Native unavailability, missing canonical bytes, worker limits, and sidecar
publication failures remain optional, are visible in index statistics, and retry
on a later scan without changing the content-index outcome.

Garbage collection must:

- Protect access ZIPs for every database-active artifact key.
- Apply the canonical artifact grace period.
- Delete an access ZIP when its canonical artifact is deleted.
- Delete orphan access ZIPs after grace.
- Sweep stale temporary ZIPs.
- Support a bounded maximum access-index byte budget.

### Task 9: Add Observability And Feature Control

**Files:**

- Modify: `app/config.py`
- Modify: EPUB provider/access modules
- Test: focused configuration and provider tests

Add one narrow read-path feature flag, for example:

```text
ENABLE_EPUB_INDEXED_GZIP_READS=true
```

The pre-release product default uses validated sidecars; operators can set the
flag to `false` for immediate fallback-only rollback. Emit structured fields
through existing logging and diagnostics:

- `artifact_key`
- `unit_index`
- `access_hit`
- `access_fallback_reason`
- `gzip_identity_ms`
- `seek_index_import_ms`
- `pread_ms`
- `fragment_decode_ms`
- `bundle_projection_ms`
- `fragment_bytes`

Do not log content text or filesystem paths beyond existing safe diagnostics.
Avoid high-cardinality global metrics keyed by artifact key; artifact identity
belongs in structured logs.

### Task 10: Prove Compatibility And Resource Gates

Run focused tests first:

```powershell
uv run pytest tests/test_epub_artifact_access.py tests/test_epub_artifact_store.py tests/test_content_bundle_router_unit.py tests/test_reading_content_indexer_epub_orchestration_unit.py -q
uv run ruff check app/services/content_providers/epub tests/test_epub_artifact_access.py
uv run ruff format --check app/services/content_providers/epub tests/test_epub_artifact_access.py
uv lock --check
```

Run the frozen pathological gate and complete two-root corpus comparison using:

- `C:\content\nce-content-download-test`
- `C:\content\lumoralingo-books-test`
- `D:\Program Files\Calibre Portable\Calibre`

For every selected unit, compare old and new canonical
`ContentBundle.model_dump(mode="json")` hashes. Cover all article descriptors,
not only index-eligible units.

Then run the backend fast gate, documenting the two known unrelated failures if
they still exist:

```powershell
uv run pytest tests --ignore=tests/e2e -m "not external and not manual"
```

## Acceptance Gates

### Compatibility

- Canonical `.json.gz` bytes remain unchanged for frozen artifacts.
- Artifact key, source checksum, source item ID, schema versions, envelope size,
  and gzip size remain unchanged.
- Old and indexed bundle canonical hashes match for every tested unit.
- Titles, full text, blocks, sentences, anchor IDs, locators, document spans,
  TOC, capabilities, resources, and progress totals match.
- Full corpus: zero new regressions and zero compatibility-component changes.

### Performance

- Exact incident first/middle/final backend cold bundle opens: target `<500 ms`
  each on the benchmark machine.
- Ordinary-book backend cold bundle open: no regression.
- 4 MiB random 512 KiB access: target `<50 ms`.
- Access-index build overhead: target `<1 s` for the incident artifact.
- Access ZIP: target `<15%` of canonical gzip size.
- Incident request incremental RSS: target `<64 MiB` above warm API baseline.
- No full `ParsedEpubArtifact` or all-article projection appears on an indexed
  bundle fast path.

Targets are gates to validate, not claims that may be waived without recording
new evidence and a product decision.

### Reliability

- Missing/corrupt/incompatible access data always reaches the legacy path.
- No partial access ZIP is visible.
- Concurrent publication converges.
- Access failure never changes active DB state.
- API startup and bundle reads work when the native extension is unavailable.
- Canonical artifact repair and fail-closed mismatch behavior remain unchanged.

## Production Rollout

1. Build and test the native dependency in all release targets.
2. For the existing internal production environment, explicitly keep
   `ENABLE_EPUB_INDEXED_GZIP_READS=false` while deploying the automatic backfill.
3. Let the startup Reading scan backfill only database-active canonical artifacts;
   monitor its sidecar counts, worker limits, bytes, and failures.
4. Verify generated access ZIP identities and first/middle/final fragment hashes.
5. Enable indexed reads for the internal production account after verification.
   Fresh public deployments use the release default and initial content indexing
   creates sidecars before those books have active traffic.
6. Compare bundle hashes, cold-open timings, fallback counts, API RSS, restart
   count, and cgroup OOM counters.
7. Keep the legacy path enabled permanently during the initial release series.

Production inspection remains read-only unless deployment or indexing writes are
explicitly authorized. Follow `docs/playbooks/self-host-release.md` for any
production operation.

## Rollback

Rollback does not require database changes or artifact migration:

1. Disable `ENABLE_EPUB_INDEXED_GZIP_READS`.
2. Requests immediately use the existing whole-artifact path.
3. Leave canonical artifacts and active pointers untouched.
4. Access ZIPs may remain inert or be garbage-collected later.
5. If the native dependency causes packaging/runtime instability, remove it in a
   subsequent release after reads are disabled.

No user progress, review, note, locator, source ID, or artifact key changes
through this rollback.

## Risks And Mitigations

### Native extension packaging

**Risk:** Wheel/loader incompatibility in production or desktop packaging.

**Mitigation:** Pin one release, probe every release target, keep import optional,
and retain legacy fallback.

### Imported-index CRC behavior

**Risk:** `indexed_gzip` disables full-stream CRC checking after index import.

**Mitigation:** Bind index to compressed gzip SHA-256 and size, validate selected
fragment SHA-256, and preserve whole-reader fallback.

### Canonical JSON layout coupling

**Risk:** Codec refactors change offsets while semantic output appears similar.

**Mitigation:** Generate offsets from labeled encoder segments, version the
access schema, bind the build fingerprint, and test byte equality and every
fragment boundary.

### Manifest/article identity ambiguity

**Risk:** Article ordinal, unit index, and index-entry count diverge.

**Mitigation:** Record all identities explicitly and test books with filtered
articles, including the 336-article/334-entry pathological reference.

### Fallback hides failures

**Risk:** The product remains correct but silently returns to five-second opens.

**Mitigation:** Structured fallback reasons, production monitoring, and an
acceptance gate requiring indexed hits for first/middle/final target units.

### Access-index storage accumulation

**Risk:** Thousands of historical artifacts retain stale sidecars.

**Mitigation:** Couple protection and deletion to canonical artifact GC, add a
byte budget, and sweep orphan/stale temporary files.

### Request-path memory regression

**Risk:** A helper accidentally calls `_load_epub()` or projects all articles
before attempting indexed access.

**Mitigation:** Fresh-process RSS tests and a test that fails if the fast path
calls the whole-artifact loader.

## Alternatives Considered

### One `.json.gz` per unit

Rejected as the default because the incident book would create 1,822 files and
filesystem allocation/metadata overhead would accumulate across active books.

### Grouped ZIP replacement artifact

Technically viable and measured within 3.6% of current gzip size at groups of 32,
but it changes the physical canonical container and requires a dual-container
migration. Keep as a future option if the indexed-gzip dependency proves
unacceptable.

### SQLite artifact

Provides random lookup but adds schema/connection machinery and still requires
per-group compression. The immutable `unit -> byte range` access pattern does
not justify a query engine.

### Seekable Zstandard/custom frame pack

Could improve compression and decompression but adds a native codec and a custom
container/index contract. Do not introduce it before the standard gzip approach
fails measured gates.

### Larger whole-book cache

May hide repeated latency but retains hundreds of megabytes for large books and
does not improve first cold open. It is not the root fix.

### Reparse original EPUB chapter on demand

Rejected because original XHTML files do not equal final logical units and do
not contain Lumora's canonical blocks, sentences, anchors, locators, or merged
TOC ranges.

## Primary References

- [`indexed_gzip` v1.10.3 README](https://github.com/pauldmccarthy/indexed_gzip/blob/v1.10.3/README.md): seek-point model, 32 KiB windows, index import/export, intended use, and lack of write support.
- [`IndexedGzipFile` v1.10.3 source](https://github.com/pauldmccarthy/indexed_gzip/blob/v1.10.3/indexed_gzip/indexed_gzip.pyx): `pread`, thread-safety wrapper, index import/export, bounds behavior, and imported-index CRC policy.
- [`indexed_gzip` v1.10.3 project metadata](https://github.com/pauldmccarthy/indexed_gzip/blob/v1.10.3/pyproject.toml): Python support, native build system, package metadata, and zlib license declaration.
- [PyPI release metadata](https://pypi.org/project/indexed-gzip/1.10.3/): published platform and stable-ABI wheels used for packaging feasibility assessment.

## Completion Criteria

The plan is complete only when:

- The canonical artifact remains byte-compatible with the baseline.
- The access index is atomically generated, bounded, validated, and
  garbage-collected.
- Fresh indexing and upgrades with existing active canonical artifacts both
  create sidecars automatically without changing database-owned content state.
- The fast path reconstructs one selected article without loading the whole
  artifact.
- Every old/new bundle comparison passes across the frozen corpus.
- Cold-open performance and RSS gates pass.
- Native packaging passes in production and desktop targets.
- Production-account rollout shows indexed hits without new errors, restarts,
  OOMs, or data drift.
- The permanent contract is summarized in
  `docs/playbooks/content-protocol-epub.md` after implementation.
