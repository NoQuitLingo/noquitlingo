# Comic Backend Hardening Design

Date: 2026-05-05

## Goal

Turn the ZIP/CBZ `ComicProvider` MVP into a backend foundation that can support real comic libraries before any Web or Mobile reader work starts.

The backend should be able to answer these questions reliably:

- Which comic archives are available?
- What metadata does each archive expose?
- How many pages does each archive have?
- Which page should be used as cover/thumbnail?
- What stable page refs should clients consume?
- How are archive manifests cached and invalidated?
- How are page bytes served safely and lazily?
- How is page progress validated and persisted?

## Current State

The first ComicProvider implementation has landed in recent commits:

- `app/models/content/content_schemas.py` includes `SourceType.COMIC`.
- `app/config.py` includes comic library roots.
- `app/services/content_providers/comic/archive_reader.py` safely lists ZIP/CBZ image entries and serves `pages/{index}` bytes.
- `app/services/content_providers/comic/library_repository.py` discovers archives under main and local comic roots.
- `app/services/content_providers/comic/manifest_builder.py` builds image blocks and `metadata.page_refs`.
- `app/services/content_providers/comic/provider.py` implements the provider facade.
- `app/api/routers/content_interfaces/content_catalog.py` exposes comic catalog and units.
- `app/api/routers/content_interfaces/content_bundle.py` exposes comic bundle and asset bytes.
- `app/services/content/content_progress_service.py` supports comic page progress.

Focused verification run after those commits:

```text
69 passed, 2 warnings
```

## Scope

This design covers backend hardening only:

- Manifest cache and invalidation.
- ComicInfo.xml metadata parsing.
- Cover/thumbnail selection.
- Page dimensions when cheap and safe.
- Bundle/catalog metadata enrichment.
- Asset-serving safety and cache behavior.
- Real-sample manual verification.

Out of scope:

- Web/Mobile comic reader controls.
- `/nav`, source shelf, or source subscription product entry integration.
- RAR/CBR, 7z/CB7, TAR/CBT.
- PDF provider.
- MOBI/AZW conversion.
- OCR/page object overlays.
- ComicInfo.xml write-back.

## Design Principles

### Backend Owns Archive Semantics

Clients should never understand ZIP entries or local file paths. Clients receive provider-normalized `source_id`, `page_refs`, `image_path`, and `asset_path` values. The only supported page asset path in this phase remains opaque `pages/{index}`.

### Manifests Are The Backend Contract

Catalog, units, bundle, progress metadata, and asset validation should use the same manifest data. Avoid separate code paths that each rescan archive entries and compute page counts differently.

### Lazy Bytes, Eager Metadata Only When Cheap

Do not cache or load full page bytes during catalog or bundle generation. Page bytes are read only from `/api/content/asset` requests. Metadata that requires only central-directory reads is acceptable during manifest build. Image dimensions may be eager only if the chosen parser reads headers without decoding full images.

### Stable But Not Over-Persisted

The next step should introduce an in-process manifest cache keyed by file fingerprint. It does not need a database table yet. Persisted artifact tables should wait until source subscriptions/download integration requires them.

## ComicManifest

Introduce an internal `ComicManifest` model under `app/services/content_providers/comic/types.py` or a dedicated `manifest.py`.

Target shape:

```python
@dataclass(frozen=True)
class ComicManifest:
    item_id: str
    filename: str
    title: str
    archive_path: Path
    fingerprint: ComicArchiveFingerprint
    format: str
    page_count: int
    pages: tuple[ComicPageEntry, ...]
    cover_asset_path: str | None
    metadata: ComicMetadata
```

Fingerprint shape:

```python
@dataclass(frozen=True)
class ComicArchiveFingerprint:
    resolved_path: str
    size_bytes: int
    modified_ns: int
```

`checksum` can be added later for downloaded artifacts, but path + size + nanosecond mtime is enough for local cache invalidation in this phase.

## Page Model

Extend `ComicPageEntry` from the current minimal shape:

```python
@dataclass(frozen=True)
class ComicPageEntry:
    index: int
    entry_name: str
    asset_path: str
    media_type: str
    byte_size: int | None = None
    width: int | None = None
    height: int | None = None
    roles: tuple[str, ...] = ()
```

Rules:

- `index` stays dense and 0-based.
- `asset_path` remains `pages/{index}`.
- `entry_name` stays backend/internal and should not be required by clients.
- `roles` can contain values like `cover`, `front`, or `page`.
- `width` and `height` may be `None`; clients must tolerate missing dimensions.

## Manifest Cache

Add a small LRU/TTL cache in the comic provider package.

Cache key:

```text
resolved absolute archive path + size_bytes + modified_ns + manifest_builder_version
```

Cache value:

```text
ComicManifest
```

Recommended defaults:

- Max entries: 50.
- TTL: 5 minutes.

Invalidation rules:

- If size or mtime changes, rebuild.
- If archive path no longer exists, evict.
- If manifest builder version changes, rebuild.
- Tests should assert cache hit avoids repeated `ZipFile.infolist()` work.

The cache should not hold image bytes.

## ComicInfo.xml Metadata

Add read-only ComicInfo.xml parsing.

Fields to parse first:

- `Title`
- `Series`
- `Number`
- `Volume`
- `Summary`
- `Writer`
- `Penciller`
- `Translator`
- `Genre`
- `Tags`
- `LanguageISO`
- `Manga`
- `PageCount`

Parsing rules:

- Search for case-insensitive basename `ComicInfo.xml` in safe archive entries.
- Use secure XML parsing that disables external entities/DTD behavior.
- Treat invalid XML as missing metadata, not archive failure.
- Normalize comma-separated people/tag fields to lists where useful.
- Preserve raw strings in metadata when normalization is ambiguous.

Fallback rules:

- `title`: `ComicInfo.Title` -> `ComicInfo.Series` + `Number` -> archive stem.
- `language`: `ComicInfo.LanguageISO` -> default `en` only if unknown is unacceptable to current schema.
- `reading_direction`: `Manga=YesAndRightToLeft` or similar -> `rtl`; otherwise `ltr` or `unknown`.

## Cover And Thumbnail

Cover selection priority:

1. ComicInfo page metadata if available in the future.
2. Image entry whose basename contains `cover`, `front`, or `folder`.
3. First page after natural sorting.

Catalog item output should include:

- `page_count`
- `thumbnail_url`
- `cover_asset_path`
- `metadata.title`
- `metadata.series`
- `metadata.reading_direction`

`thumbnail_url` should use the existing asset endpoint shape:

```text
/api/content/asset?source_id=comic:{item_id}:0&path=pages/{cover_index}
```

No generated thumbnail cache is required in this phase. The browser/client may request the cover page image as the thumbnail. Downsampled thumbnail generation can be a later optimization.

## Page Dimensions

Preferred behavior:

- Fill `width` and `height` when cheap through a header-only image parser.
- Avoid decoding full images in catalog/list paths.
- If no dependency is already available, use Pillow only if it is already in backend dependencies or accepted as a small dependency.
- If dimensions fail for one page, keep that page and set dimensions to `None`.

Bundle image blocks should map dimensions:

- `ContentBlock.image_width = page.width`
- `ContentBlock.image_height = page.height`

`metadata.page_refs[]` should also include dimensions when available.

## Bundle Metadata

Comic bundles should include:

```python
metadata = {
    "filename": filename,
    "content_profile": "image_pages",
    "progress_unit": "page",
    "page_count": manifest.page_count,
    "cover_asset_path": manifest.cover_asset_path,
    "reading_direction": "rtl" | "ltr" | "unknown",
    "comic_metadata": {...},
    "capabilities": build_comic_capabilities(),
    "page_refs": [...],
}
```

Catalog and unit APIs should derive from the same manifest, so `page_count` and title match bundle output.

## Asset Safety

Keep existing guarantees:

- `path` must match `pages/{index}`.
- Index must be in manifest range.
- Archive entry names are resolved from manifest, not client input.
- Unsafe archive entries still fail listing or are ignored according to current tests.
- Corrupt ZIPs should not crash catalog; they should return `page_count=0` or be excluded if that proves cleaner.

Open design decision: catalog currently includes invalid archives with `page_count=0`. The hardening implementation should decide whether to keep this for diagnosability or hide invalid archives from catalog.

## Performance Expectations

Expected API behavior after hardening:

- Catalog over a large directory reads each archive central directory at most once per cache TTL/fingerprint.
- Bundle generation reuses manifest cache.
- Asset reads reuse manifest cache and then read only the selected ZIP entry bytes.
- No API path reads all page image bytes.

Manual large-sample verification should use:

```text
C:\content\nce-content-download-local\comics\15分钟 00-36 END.cbz
C:\content\nce-content-download-local\comics\bobby_make_believe.zip
```

## Testing Strategy

Automated tests should keep using generated synthetic ZIP/CBZ fixtures.

Add or extend tests for:

- Manifest cache hit and invalidation by mtime/size.
- Natural sort still stable with nested paths.
- ComicInfo.xml parsing success, missing metadata, and invalid XML.
- Cover selection by filename and fallback to first page.
- Page dimensions success and failure fallback.
- Catalog item `thumbnail_url` and metadata fields.
- Bundle `metadata.page_refs`, dimensions, cover path, and reading direction.
- Asset serving still rejects invalid `pages/...` paths.
- Invalid/corrupt ZIP catalog behavior.

Manual tests should use the real local sample directory only outside git.

## Risks

### Cache Staleness

Path + size + mtime can miss rare same-size rewrites with unchanged mtime.

Mitigation: use nanosecond mtime where available and include a manifest builder version. Add checksum later for downloaded managed artifacts.

### Catalog Latency

Parsing ComicInfo and dimensions during catalog can slow large libraries.

Mitigation: keep dimension parsing optional/failure-tolerant and cache manifests. Do not decode full images.

### XML Safety

ComicInfo.xml is untrusted archive content.

Mitigation: use hardened XML parser settings or a parser that does not resolve external entities. Treat parse errors as metadata misses.

### Client Contract Drift

Future clients may start depending on backend-internal entry names if exposed.

Mitigation: keep `asset_path` as the only client route path. If `locator` appears in metadata, document it as informational and not callable.

## Open Decisions

1. Should invalid ZIP/CBZ archives appear in catalog with `page_count=0`, or be hidden from catalog?
2. Should page dimensions be eager in manifest build or lazy in a second cache layer?
3. Should `ComicInfo.xml` invalid XML produce metadata warnings in logs, or stay silent to avoid noisy libraries?
4. Should generated thumbnails be delayed until client integration, or added now for catalog performance?

## Bottom Line

The next backend step is not another format and not a reader. It is a `ComicManifest`-centered hardening pass: cache the archive manifest, parse metadata safely, select cover pages, expose dimensions when cheap, and make catalog/units/bundle/asset/progress all derive from the same provider-owned manifest.
