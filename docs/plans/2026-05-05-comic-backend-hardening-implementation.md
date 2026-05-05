# Comic Backend Hardening Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Harden the backend ZIP/CBZ comic foundation with cached manifests, ComicInfo metadata, cover selection, page dimensions, enriched bundle/catalog metadata, and real-sample verification.

**Architecture:** Make `ComicManifest` the single backend source of truth for comic catalog, units, bundle, asset, and progress metadata. Keep clients on opaque `pages/{index}` asset paths and keep Web/Mobile renderer work out of this phase.

**Tech Stack:** FastAPI, Pydantic/dataclasses, Python `zipfile`, secure XML parsing, optional Pillow/image header parsing if already available, pytest, existing content provider/router/progress services.

---

## Scope

Implement:

- Internal `ComicManifest`, `ComicMetadata`, and `ComicArchiveFingerprint` types.
- Manifest cache with fingerprint invalidation.
- ComicInfo.xml read-only parsing.
- Cover page selection.
- Optional page dimensions and byte sizes.
- Provider/router metadata enrichment from the manifest.
- Tests for cache, metadata, cover, dimensions, bundle/catalog, and asset safety.
- Manual API verification with local samples in `C:\content\nce-content-download-local\comics`.

Do not implement:

- Client rendering.
- Source shelf/nav integration.
- RAR/7z/PDF/MOBI/OCR.
- Generated thumbnails.

## Task 1: Add Manifest And Metadata Types

**Files:**

- Modify: `app/services/content_providers/comic/types.py`
- Test: `tests/test_comic_manifest_types_unit.py`

**Step 1: Write the failing test**

Create `tests/test_comic_manifest_types_unit.py`:

```python
from pathlib import Path

from app.services.content_providers.comic.types import (
    ComicArchiveFingerprint,
    ComicManifest,
    ComicMetadata,
    ComicPageEntry,
)


def test_comic_manifest_types_hold_page_and_metadata_contract():
    fingerprint = ComicArchiveFingerprint(
        resolved_path="C:/books/comic.cbz",
        size_bytes=123,
        modified_ns=456,
    )
    metadata = ComicMetadata(title="Title", series="Series", reading_direction="rtl")
    page = ComicPageEntry(
        index=0,
        entry_name="001.jpg",
        asset_path="pages/0",
        media_type="image/jpeg",
        byte_size=10,
        width=800,
        height=1200,
        roles=("cover",),
    )
    manifest = ComicManifest(
        item_id="id",
        filename="comic.cbz",
        title="Title",
        archive_path=Path("C:/books/comic.cbz"),
        fingerprint=fingerprint,
        format="cbz",
        page_count=1,
        pages=(page,),
        cover_asset_path="pages/0",
        metadata=metadata,
    )

    assert manifest.pages[0].width == 800
    assert manifest.metadata.reading_direction == "rtl"
    assert manifest.cover_asset_path == "pages/0"
```

**Step 2: Run the test to verify it fails**

Run:

```powershell
uv run pytest tests/test_comic_manifest_types_unit.py -v
```

Expected: FAIL because the new types and fields do not exist.

**Step 3: Implement the types**

Update `app/services/content_providers/comic/types.py`:

```python
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal


@dataclass(frozen=True)
class ComicArchiveFingerprint:
    resolved_path: str
    size_bytes: int
    modified_ns: int


@dataclass(frozen=True)
class ComicMetadata:
    title: str | None = None
    series: str | None = None
    number: str | None = None
    volume: str | None = None
    summary: str | None = None
    writers: tuple[str, ...] = ()
    pencillers: tuple[str, ...] = ()
    translators: tuple[str, ...] = ()
    genres: tuple[str, ...] = ()
    tags: tuple[str, ...] = ()
    language: str | None = None
    manga: str | None = None
    reading_direction: Literal["ltr", "rtl", "unknown"] = "unknown"
    page_count: int | None = None

    def to_dict(self) -> dict:
        return {
            "title": self.title,
            "series": self.series,
            "number": self.number,
            "volume": self.volume,
            "summary": self.summary,
            "writers": list(self.writers),
            "pencillers": list(self.pencillers),
            "translators": list(self.translators),
            "genres": list(self.genres),
            "tags": list(self.tags),
            "language": self.language,
            "manga": self.manga,
            "reading_direction": self.reading_direction,
            "page_count": self.page_count,
        }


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
    metadata: ComicMetadata = field(default_factory=ComicMetadata)
```

**Step 4: Run tests**

Run:

```powershell
uv run pytest tests/test_comic_manifest_types_unit.py tests/test_comic_archive_reader_unit.py -v
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add app/services/content_providers/comic/types.py tests/test_comic_manifest_types_unit.py
git commit -m "feat: add comic manifest types"
```

## Task 2: Add ComicInfo Parser

**Files:**

- Create: `app/services/content_providers/comic/comic_info.py`
- Test: `tests/test_comic_info_unit.py`

**Step 1: Write the failing tests**

Create `tests/test_comic_info_unit.py`:

```python
from app.services.content_providers.comic.comic_info import parse_comic_info_xml


def test_parse_comic_info_xml_maps_common_fields():
    xml = b"""
    <ComicInfo>
      <Title>Chapter One</Title>
      <Series>Series Name</Series>
      <Number>1</Number>
      <Volume>2</Volume>
      <Summary>Summary text.</Summary>
      <Writer>Alice, Bob</Writer>
      <Penciller>Carol</Penciller>
      <Translator>Dan</Translator>
      <Genre>Adventure, Slice of Life</Genre>
      <Tags>tag1, tag2</Tags>
      <LanguageISO>ja</LanguageISO>
      <Manga>YesAndRightToLeft</Manga>
      <PageCount>12</PageCount>
    </ComicInfo>
    """

    metadata = parse_comic_info_xml(xml)

    assert metadata.title == "Chapter One"
    assert metadata.series == "Series Name"
    assert metadata.writers == ("Alice", "Bob")
    assert metadata.genres == ("Adventure", "Slice of Life")
    assert metadata.language == "ja"
    assert metadata.reading_direction == "rtl"
    assert metadata.page_count == 12


def test_parse_comic_info_xml_returns_empty_metadata_for_invalid_xml():
    metadata = parse_comic_info_xml(b"<ComicInfo>")

    assert metadata.title is None
    assert metadata.reading_direction == "unknown"
```

**Step 2: Run the test to verify it fails**

Run:

```powershell
uv run pytest tests/test_comic_info_unit.py -v
```

Expected: FAIL because `comic_info.py` does not exist.

**Step 3: Implement the parser**

Create `app/services/content_providers/comic/comic_info.py`:

```python
from __future__ import annotations

import xml.etree.ElementTree as ET

from app.services.content_providers.comic.types import ComicMetadata


def _text(root: ET.Element, tag: str) -> str | None:
    node = root.find(tag)
    if node is None or node.text is None:
        return None
    value = node.text.strip()
    return value or None


def _split_people(value: str | None) -> tuple[str, ...]:
    if not value:
        return ()
    return tuple(part.strip() for part in value.split(",") if part.strip())


def _page_count(value: str | None) -> int | None:
    if not value:
        return None
    try:
        parsed = int(value)
        return parsed if parsed >= 0 else None
    except ValueError:
        return None


def _reading_direction(manga: str | None) -> str:
    normalized = (manga or "").strip().lower()
    if "righttoleft" in normalized or normalized in {"yes", "rtl"}:
        return "rtl"
    if normalized in {"no", "ltr"}:
        return "ltr"
    return "unknown"


def parse_comic_info_xml(data: bytes) -> ComicMetadata:
    try:
        root = ET.fromstring(data)
    except ET.ParseError:
        return ComicMetadata()

    manga = _text(root, "Manga")
    return ComicMetadata(
        title=_text(root, "Title"),
        series=_text(root, "Series"),
        number=_text(root, "Number"),
        volume=_text(root, "Volume"),
        summary=_text(root, "Summary"),
        writers=_split_people(_text(root, "Writer")),
        pencillers=_split_people(_text(root, "Penciller")),
        translators=_split_people(_text(root, "Translator")),
        genres=_split_people(_text(root, "Genre")),
        tags=_split_people(_text(root, "Tags")),
        language=_text(root, "LanguageISO"),
        manga=manga,
        reading_direction=_reading_direction(manga),
        page_count=_page_count(_text(root, "PageCount")),
    )
```

If XML security review requires hardened parsing beyond stdlib behavior, replace this parser before shipping remote archive ingestion.

**Step 4: Run tests**

Run:

```powershell
uv run pytest tests/test_comic_info_unit.py -v
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add app/services/content_providers/comic/comic_info.py tests/test_comic_info_unit.py
git commit -m "feat: parse comic info metadata"
```

## Task 3: Build ComicManifest From ZIP Archives

**Files:**

- Modify: `app/services/content_providers/comic/archive_reader.py`
- Create: `app/services/content_providers/comic/manifest.py`
- Test: `tests/test_comic_manifest_unit.py`

**Step 1: Write failing manifest tests**

Create `tests/test_comic_manifest_unit.py`:

```python
from app.services.content_providers.comic.manifest import build_comic_manifest
from tests.helpers.comic_fixtures import write_comic_zip_fixture


def test_build_comic_manifest_uses_comic_info_title_and_cover_role(tmp_path):
    archive = write_comic_zip_fixture(
        tmp_path / "sample.cbz",
        {
            "002.jpg": b"two",
            "cover.jpg": b"cover",
            "ComicInfo.xml": b"<ComicInfo><Title>Comic Title</Title><Manga>YesAndRightToLeft</Manga></ComicInfo>",
        },
    )

    manifest = build_comic_manifest(
        archive_path=archive,
        filename="sample.cbz",
        item_id="id",
    )

    assert manifest.title == "Comic Title"
    assert manifest.page_count == 2
    assert manifest.cover_asset_path == "pages/0"
    assert manifest.pages[0].entry_name == "cover.jpg"
    assert "cover" in manifest.pages[0].roles
    assert manifest.metadata.reading_direction == "rtl"


def test_build_comic_manifest_falls_back_to_archive_stem_and_first_page(tmp_path):
    archive = write_comic_zip_fixture(
        tmp_path / "fallback.cbz",
        {"2.jpg": b"two", "10.jpg": b"ten"},
    )

    manifest = build_comic_manifest(
        archive_path=archive,
        filename="fallback.cbz",
        item_id="id",
    )

    assert manifest.title == "fallback"
    assert manifest.cover_asset_path == "pages/0"
    assert manifest.pages[0].entry_name == "2.jpg"
```

**Step 2: Run the test to verify it fails**

Run:

```powershell
uv run pytest tests/test_comic_manifest_unit.py -v
```

Expected: FAIL because `manifest.py` does not exist.

**Step 3: Implement manifest builder**

Create `app/services/content_providers/comic/manifest.py` with these responsibilities:

- Compute `ComicArchiveFingerprint` from `Path.resolve()`, `stat().st_size`, and `stat().st_mtime_ns`.
- List image pages with byte sizes from `ZipInfo.file_size`.
- Read the first safe `ComicInfo.xml` entry by case-insensitive basename.
- Parse metadata through `parse_comic_info_xml`.
- Mark cover page by filename token first, then fallback first page.
- Return `ComicManifest`.

Implementation sketch:

```python
from __future__ import annotations

from pathlib import Path, PurePosixPath
from zipfile import ZipFile

from app.services.content_providers.comic.archive_reader import list_zip_pages
from app.services.content_providers.comic.comic_info import parse_comic_info_xml
from app.services.content_providers.comic.types import (
    ComicArchiveFingerprint,
    ComicManifest,
    ComicMetadata,
    ComicPageEntry,
)

COVER_TOKENS = ("cover", "front", "folder")


def build_fingerprint(path: Path) -> ComicArchiveFingerprint:
    stat = path.stat()
    return ComicArchiveFingerprint(
        resolved_path=str(path.resolve()),
        size_bytes=stat.st_size,
        modified_ns=stat.st_mtime_ns,
    )


def _load_comic_info(path: Path) -> ComicMetadata:
    with ZipFile(path) as zf:
        for info in zf.infolist():
            if PurePosixPath(info.filename).name.lower() == "comicinfo.xml":
                return parse_comic_info_xml(zf.read(info.filename))
    return ComicMetadata()


def _cover_index(pages: list[ComicPageEntry]) -> int | None:
    for page in pages:
        basename = PurePosixPath(page.entry_name).name.lower()
        if any(token in basename for token in COVER_TOKENS):
            return page.index
    return pages[0].index if pages else None


def build_comic_manifest(*, archive_path: Path, filename: str, item_id: str) -> ComicManifest:
    metadata = _load_comic_info(archive_path)
    raw_pages = list_zip_pages(archive_path)
    cover_index = _cover_index(raw_pages)
    pages = tuple(
        ComicPageEntry(
            index=page.index,
            entry_name=page.entry_name,
            asset_path=page.asset_path,
            media_type=page.media_type,
            byte_size=page.byte_size,
            width=page.width,
            height=page.height,
            roles=tuple((*page.roles, "cover")) if page.index == cover_index else page.roles,
        )
        for page in raw_pages
    )
    title = metadata.title or metadata.series or archive_path.stem
    cover_asset_path = f"pages/{cover_index}" if cover_index is not None else None
    return ComicManifest(
        item_id=item_id,
        filename=filename,
        title=title,
        archive_path=archive_path,
        fingerprint=build_fingerprint(archive_path),
        format=archive_path.suffix.lower().lstrip("."),
        page_count=len(pages),
        pages=pages,
        cover_asset_path=cover_asset_path,
        metadata=metadata,
    )
```

Also update `list_zip_pages` to populate `byte_size` from `ZipInfo.file_size`.

**Step 4: Run tests**

Run:

```powershell
uv run pytest tests/test_comic_manifest_unit.py tests/test_comic_archive_reader_unit.py -v
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add app/services/content_providers/comic/archive_reader.py app/services/content_providers/comic/manifest.py tests/test_comic_manifest_unit.py
git commit -m "feat: build comic manifests from archives"
```

## Task 4: Add Manifest Cache

**Files:**

- Create: `app/services/content_providers/comic/manifest_cache.py`
- Test: `tests/test_comic_manifest_cache_unit.py`

**Step 1: Write failing cache tests**

Create `tests/test_comic_manifest_cache_unit.py`:

```python
from app.services.content_providers.comic.manifest_cache import ComicManifestCache
from tests.helpers.comic_fixtures import write_comic_zip_fixture


def test_manifest_cache_reuses_manifest_for_same_fingerprint(tmp_path):
    archive = write_comic_zip_fixture(tmp_path / "comic.cbz", {"1.jpg": b"one"})
    calls = {"count": 0}

    def builder():
        calls["count"] += 1
        from app.services.content_providers.comic.manifest import build_comic_manifest
        return build_comic_manifest(archive_path=archive, filename="comic.cbz", item_id="id")

    cache = ComicManifestCache(max_entries=10, ttl_seconds=60)

    first = cache.get_or_build(archive, builder)
    second = cache.get_or_build(archive, builder)

    assert first is second
    assert calls["count"] == 1


def test_manifest_cache_invalidates_when_file_changes(tmp_path):
    archive = write_comic_zip_fixture(tmp_path / "comic.cbz", {"1.jpg": b"one"})
    cache = ComicManifestCache(max_entries=10, ttl_seconds=60)

    def builder():
        from app.services.content_providers.comic.manifest import build_comic_manifest
        return build_comic_manifest(archive_path=archive, filename="comic.cbz", item_id="id")

    first = cache.get_or_build(archive, builder)
    write_comic_zip_fixture(archive, {"1.jpg": b"one", "2.jpg": b"two"})
    second = cache.get_or_build(archive, builder)

    assert second is not first
    assert second.page_count == 2
```

**Step 2: Run the test to verify it fails**

Run:

```powershell
uv run pytest tests/test_comic_manifest_cache_unit.py -v
```

Expected: FAIL because `manifest_cache.py` does not exist.

**Step 3: Implement the cache**

Create `app/services/content_providers/comic/manifest_cache.py`:

```python
from __future__ import annotations

import time
from collections import OrderedDict
from pathlib import Path
from typing import Callable

from app.services.content_providers.comic.manifest import build_fingerprint
from app.services.content_providers.comic.types import ComicManifest

MANIFEST_BUILDER_VERSION = "comic-manifest-v1"


class ComicManifestCache:
    def __init__(self, max_entries: int = 50, ttl_seconds: int = 300):
        self.max_entries = max_entries
        self.ttl_seconds = ttl_seconds
        self._entries: OrderedDict[str, tuple[float, ComicManifest]] = OrderedDict()

    def _key(self, archive_path: Path) -> str:
        fp = build_fingerprint(archive_path)
        return f"{MANIFEST_BUILDER_VERSION}|{fp.resolved_path}|{fp.size_bytes}|{fp.modified_ns}"

    def get_or_build(self, archive_path: Path, builder: Callable[[], ComicManifest]) -> ComicManifest:
        key = self._key(archive_path)
        now = time.time()
        cached = self._entries.get(key)
        if cached and now - cached[0] <= self.ttl_seconds:
            self._entries.move_to_end(key)
            return cached[1]
        manifest = builder()
        self._entries[key] = (now, manifest)
        self._entries.move_to_end(key)
        while len(self._entries) > self.max_entries:
            self._entries.popitem(last=False)
        return manifest

    def clear(self) -> None:
        self._entries.clear()


comic_manifest_cache = ComicManifestCache()
```

**Step 4: Run tests**

Run:

```powershell
uv run pytest tests/test_comic_manifest_cache_unit.py -v
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add app/services/content_providers/comic/manifest_cache.py tests/test_comic_manifest_cache_unit.py
git commit -m "feat: cache comic manifests"
```

## Task 5: Refactor Repository And Provider To Use Manifests

**Files:**

- Modify: `app/services/content_providers/comic/library_repository.py`
- Modify: `app/services/content_providers/comic/provider.py`
- Modify: `app/services/content_providers/comic/manifest_builder.py`
- Test: `tests/test_comic_provider_unit.py`
- Test: `tests/test_comic_library_repository_unit.py`
- Test: `tests/test_comic_manifest_builder_unit.py`

**Step 1: Write failing tests for enriched provider output**

Extend `tests/test_comic_provider_unit.py`:

```python
def test_comic_provider_catalog_includes_manifest_metadata_and_thumbnail(tmp_path):
    write_comic_zip_fixture(
        tmp_path / "comic.cbz",
        {
            "cover.jpg": b"cover",
            "2.jpg": b"two",
            "ComicInfo.xml": b"<ComicInfo><Title>Comic Title</Title></ComicInfo>",
        },
    )
    provider = ComicProvider(main_dir=tmp_path, local_dir=tmp_path / "local")

    item = provider.list_books()[0]

    assert item["title"] == "Comic Title"
    assert item["page_count"] == 2
    assert item["cover_asset_path"] == "pages/0"
    assert item["thumbnail_url"].startswith("/api/content/asset?source_id=comic:")
    assert item["metadata"]["title"] == "Comic Title"
```

Extend `tests/test_comic_manifest_builder_unit.py`:

```python
def test_build_comic_bundle_uses_manifest_metadata(tmp_path):
    write_comic_zip_fixture(
        tmp_path / "comic.cbz",
        {"cover.jpg": b"cover", "ComicInfo.xml": b"<ComicInfo><Title>Title</Title></ComicInfo>"},
    )
    provider = ComicProvider(main_dir=tmp_path, local_dir=tmp_path / "local")
    item = provider.list_books()[0]

    bundle = await provider.fetch(filename=item["filename"], unit_index=0)

    assert bundle.title == "Title"
    assert bundle.metadata["cover_asset_path"] == "pages/0"
    assert bundle.metadata["comic_metadata"]["title"] == "Title"
```

If using `await`, mark the second test with `@pytest.mark.asyncio`.

**Step 2: Run the tests to verify they fail**

Run:

```powershell
uv run pytest tests/test_comic_provider_unit.py tests/test_comic_manifest_builder_unit.py -v
```

Expected: FAIL because provider output still uses old page-count-only logic.

**Step 3: Refactor implementation**

Implementation requirements:

- `ComicLibraryRepository` gets a `get_manifest(filename: str) -> ComicManifest | None` method.
- `get_manifest` resolves the scoped file, computes item id, and uses `comic_manifest_cache.get_or_build`.
- `list_books` builds catalog items from manifests, not raw `list_zip_pages`.
- `ComicProvider.get_units`, `fetch`, and `get_image` use `repository.get_manifest`.
- `manifest_builder.build_comic_bundle` should accept either a `ComicManifest` or be replaced by `build_comic_bundle_from_manifest(manifest)`.

Catalog item shape should include:

```python
{
    "id": manifest.item_id,
    "filename": manifest.filename,
    "title": manifest.title,
    "format": manifest.format,
    "page_count": manifest.page_count,
    "cover_asset_path": manifest.cover_asset_path,
    "thumbnail_url": f"/api/content/asset?source_id=comic:{manifest.item_id}:0&path={manifest.cover_asset_path}",
    "metadata": manifest.metadata.to_dict(),
}
```

Bundle metadata should include:

```python
"cover_asset_path": manifest.cover_asset_path,
"reading_direction": manifest.metadata.reading_direction,
"comic_metadata": manifest.metadata.to_dict(),
```

**Step 4: Run tests**

Run:

```powershell
uv run pytest tests/test_comic_provider_unit.py tests/test_comic_library_repository_unit.py tests/test_comic_manifest_builder_unit.py -v
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add app/services/content_providers/comic tests/test_comic_provider_unit.py tests/test_comic_library_repository_unit.py tests/test_comic_manifest_builder_unit.py
git commit -m "feat: use cached comic manifests"
```

## Task 6: Add Page Dimensions When Cheap

**Files:**

- Create: `app/services/content_providers/comic/image_metadata.py`
- Modify: `app/services/content_providers/comic/manifest.py`
- Test: `tests/test_comic_image_metadata_unit.py`
- Test: `tests/test_comic_manifest_unit.py`

**Step 1: Write failing tests**

Create `tests/test_comic_image_metadata_unit.py`:

```python
from io import BytesIO

import pytest
from PIL import Image

from app.services.content_providers.comic.image_metadata import read_image_dimensions


def _png(width: int, height: int) -> bytes:
    image = Image.new("RGB", (width, height), color="white")
    buffer = BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def test_read_image_dimensions_returns_size():
    assert read_image_dimensions(_png(320, 480)) == (320, 480)


def test_read_image_dimensions_returns_none_for_invalid_image():
    assert read_image_dimensions(b"not image") is None
```

If Pillow is not installed, stop and choose either a lightweight header parser or add Pillow dependency through the normal dependency workflow.

Add manifest assertion:

```python
def test_build_comic_manifest_includes_page_dimensions(tmp_path):
    image_bytes = _png(320, 480)
    archive = write_comic_zip_fixture(tmp_path / "comic.cbz", {"1.png": image_bytes})

    manifest = build_comic_manifest(archive_path=archive, filename="comic.cbz", item_id="id")

    assert manifest.pages[0].width == 320
    assert manifest.pages[0].height == 480
```

**Step 2: Run tests to verify they fail**

Run:

```powershell
uv run pytest tests/test_comic_image_metadata_unit.py tests/test_comic_manifest_unit.py -v
```

Expected: FAIL because dimensions are not implemented.

**Step 3: Implement dimensions**

Create `app/services/content_providers/comic/image_metadata.py`:

```python
from io import BytesIO


def read_image_dimensions(data: bytes) -> tuple[int, int] | None:
    try:
        from PIL import Image

        with Image.open(BytesIO(data)) as image:
            return int(image.width), int(image.height)
    except Exception:
        return None
```

In `manifest.py`, while building pages, read each selected entry and call `read_image_dimensions`. If performance concerns arise, only read dimensions for catalog-sized libraries after manifest cache is in place.

**Step 4: Run tests**

Run:

```powershell
uv run pytest tests/test_comic_image_metadata_unit.py tests/test_comic_manifest_unit.py -v
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add app/services/content_providers/comic/image_metadata.py app/services/content_providers/comic/manifest.py tests/test_comic_image_metadata_unit.py tests/test_comic_manifest_unit.py
git commit -m "feat: read comic page dimensions"
```

## Task 7: Enrich Bundle And Catalog Router Tests

**Files:**

- Modify: `tests/test_content_catalog_router_unit.py`
- Modify: `tests/test_content_bundle_router_unit.py`
- Modify: `app/api/routers/content_interfaces/content_catalog.py` if needed
- Modify: `app/api/routers/content_interfaces/content_bundle.py` if needed

**Step 1: Add failing route-level assertions**

In `tests/test_content_catalog_router_unit.py`, update the comic route test so the fake provider includes `thumbnail_url`, `metadata`, and `cover_asset_path`, then assert those fields are preserved.

In `tests/test_content_bundle_router_unit.py`, update `test_get_content_bundle_supports_comic` to assert:

```python
assert result["metadata"]["cover_asset_path"] == "pages/0"
assert result["metadata"]["comic_metadata"]["title"] == "Comic"
assert result["metadata"]["page_refs"][0]["width"] == 320
```

**Step 2: Run tests to verify failures or confirm route passthrough**

Run:

```powershell
uv run pytest tests/test_content_catalog_router_unit.py::test_get_content_catalog_and_units_supports_comic tests/test_content_bundle_router_unit.py::test_get_content_bundle_supports_comic -v
```

Expected: either PASS if route passthrough already preserves metadata, or FAIL with missing serialization fields.

**Step 3: Implement route fixes if needed**

If `_build_core_bundle_payload` drops metadata fields, preserve them by ensuring provider puts them under `bundle.metadata`. It already copies `bundle.metadata`; avoid custom route logic unless necessary.

If catalog branch strips fields, return `provider.list_books()` unchanged.

**Step 4: Run focused route tests**

Run:

```powershell
uv run pytest tests/test_content_catalog_router_unit.py tests/test_content_bundle_router_unit.py -v
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add app/api/routers/content_interfaces/content_catalog.py app/api/routers/content_interfaces/content_bundle.py tests/test_content_catalog_router_unit.py tests/test_content_bundle_router_unit.py
git commit -m "test: lock comic route metadata contract"
```

## Task 8: Add Invalid Archive Catalog Behavior

**Files:**

- Modify: `app/services/content_providers/comic/library_repository.py`
- Test: `tests/test_comic_library_repository_unit.py`

**Step 1: Decide and test behavior**

Use this behavior for now: keep invalid ZIP/CBZ files visible with `page_count=0` and `metadata.error` so users can diagnose bad files later.

Add test:

```python
def test_list_books_keeps_invalid_archive_with_error_metadata(tmp_path):
    comic_path = tmp_path / "main" / "bad.cbz"
    comic_path.parent.mkdir(parents=True, exist_ok=True)
    comic_path.write_bytes(b"not a zip")
    repo = ComicLibraryRepository(main_dir=tmp_path / "main", local_dir=tmp_path / "local")

    books = repo.list_books()

    assert books[0]["filename"] == "bad.cbz"
    assert books[0]["page_count"] == 0
    assert books[0]["metadata"]["error"]
```

**Step 2: Run test to verify it fails**

Run:

```powershell
uv run pytest tests/test_comic_library_repository_unit.py::test_list_books_keeps_invalid_archive_with_error_metadata -v
```

Expected: FAIL if current catalog does not include error metadata.

**Step 3: Implement behavior**

In `ComicLibraryRepository.list_books`, catch `ComicArchiveError` from manifest build and return a catalog item with:

```python
{
    "id": self.compute_book_id(path),
    "filename": filename,
    "title": path.stem,
    "format": path.suffix.lower().lstrip("."),
    "page_count": 0,
    "cover_asset_path": None,
    "thumbnail_url": None,
    "metadata": {"error": str(exc)},
}
```

Do not allow bundle or asset fetch for invalid archives; those should still return 404/400.

**Step 4: Run tests**

Run:

```powershell
uv run pytest tests/test_comic_library_repository_unit.py tests/test_comic_provider_unit.py -v
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add app/services/content_providers/comic/library_repository.py tests/test_comic_library_repository_unit.py
git commit -m "feat: surface invalid comic archives in catalog"
```

## Task 9: Focused Regression And Type Verification

**Files:**

- Generated type files only if `gen:types` changes them.

**Step 1: Run focused comic/backend tests**

Run:

```powershell
uv run pytest tests/test_comic_schemas_unit.py tests/test_comic_fixtures_unit.py tests/test_comic_archive_reader_unit.py tests/test_comic_manifest_types_unit.py tests/test_comic_info_unit.py tests/test_comic_manifest_unit.py tests/test_comic_manifest_cache_unit.py tests/test_comic_image_metadata_unit.py tests/test_comic_library_repository_unit.py tests/test_comic_manifest_builder_unit.py tests/test_comic_provider_unit.py tests/test_content_catalog_router_unit.py tests/test_content_bundle_router_unit.py tests/test_content_progress_service_unit.py tests/test_content_progress_router_unit.py -v
```

Expected: PASS.

**Step 2: Run EPUB/content regressions**

Run:

```powershell
uv run pytest tests/test_epub_asset_service.py tests/test_epub_blocks.py tests/test_epub_listing.py tests/test_content_catalog_router_unit.py tests/test_content_bundle_router_unit.py tests/test_content_progress_service_unit.py -v
```

Expected: PASS.

**Step 3: Regenerate API types**

Run:

```powershell
pnpm turbo gen:types
```

Expected: generated schema files update only if OpenAPI output changed.

**Step 4: Run frontend typechecks if generated types changed**

Run:

```powershell
pnpm --filter @lumoralingo/web run typecheck
pnpm --filter @lumoralingo/mobile run typecheck
```

Expected: PASS.

**Step 5: Commit generated type updates if any**

```powershell
git add packages/api/src/schema.d.ts apps/web/src/types/schema.d.ts
git commit -m "chore: update comic hardening API types"
```

Skip this commit if generated files did not change.

## Task 10: Manual Verification With Real Samples

**Files:**

- No source changes unless bugs are found.

**Step 1: Start backend against local sample root**

Run in a development shell:

```powershell
$env:CONTENT_DOWNLOAD_DIR = "C:\content\nce-content-download-local"
pnpm turbo dev --filter=@lumoralingo/backend
```

**Step 2: Verify catalog**

Call authenticated endpoint:

```text
GET /api/content/catalog/comic
```

Expected:

- `15分钟 00-36 END.cbz` appears.
- `bobby_make_believe.zip` appears.
- Each valid item has `page_count > 0`.
- Each valid item has `thumbnail_url` if a cover page is available.
- `少女終末旅行卷_01.epub` does not appear in comic catalog.

**Step 3: Verify units and bundle**

For each valid comic item:

```text
GET /api/content/units/comic/{item_id}
GET /api/content/bundle?source_id=comic:{item_id}:0&include_sentences=false
```

Expected:

- Units return one image-page unit.
- Bundle `metadata.page_count` matches units `progress_total`.
- Bundle contains image blocks with `image_path=pages/{index}`.
- Bundle includes `metadata.page_refs`.

**Step 4: Verify page asset**

Call:

```text
GET /api/content/asset?source_id=comic:{item_id}:0&path=pages/0
```

Expected:

- Response is image bytes.
- Content-Type matches the page media type.
- Invalid paths like `../0.jpg` and `pages/not-number` return 400.

**Step 5: Verify progress**

Call:

```text
PUT /api/content/progress
```

Body:

```json
{
  "source_type": "comic",
  "source_id": "comic:{item_id}:0",
  "anchor": { "kind": "page", "index": 0 }
}
```

Expected:

- Response source type is `comic`.
- Anchor is saved as page index 0.
- Out-of-range page indexes return 400.

**Step 6: Commit fixes if manual verification finds bugs**

```powershell
git add <fixed files>
git commit -m "fix: harden comic backend sample handling"
```

## Task 11: Documentation And Stable Memory Check

**Files:**

- Modify: `docs/plans/2026-05-05-comic-backend-hardening-design.md` if design changes during implementation.
- Modify: `AGENTS.md` only if a stable long-term contract is established.

**Step 1: Update plan/design if implementation diverged**

If implementation chooses different invalid archive behavior, dimension strategy, or cache policy, update `docs/plans/2026-05-05-comic-backend-hardening-design.md`.

**Step 2: Consider AGENTS update**

Only update `AGENTS.md` if the implementation establishes durable contracts such as:

- ComicProvider remains ZIP/CBZ-only until a dependency review.
- Comic page asset paths are opaque `pages/{index}`.
- Comic manifests are the single source of truth for catalog/units/bundle/asset/progress.

**Step 3: Commit docs if changed**

```powershell
git add docs/plans/2026-05-05-comic-backend-hardening-design.md AGENTS.md
git commit -m "docs: record comic backend hardening contract"
```

Skip this commit if no docs changed.

## Completion Criteria

- Focused comic/backend tests pass.
- EPUB/content regressions pass.
- Generated types are current if OpenAPI changed.
- Real sample catalog/bundle/asset/progress manual checks are documented.
- No client renderer code is changed.
- No real sample files are committed.
