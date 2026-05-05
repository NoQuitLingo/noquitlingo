# ZIP/CBZ Comic Provider Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add the backend ZIP/CBZ comic foundation so LumoraLingo can catalog local comic archives, expose page manifests through `ContentBundle`, serve page images lazily, and persist page progress.

**Architecture:** Implement a `comic` content provider behind the existing content provider registry and `/api/content/*` endpoints. The MVP supports ZIP/CBZ only, treats each archive as one openable unit, emits image blocks plus `metadata.page_refs`, and reuses anchor-based page progress. Web/Mobile renderer work is deliberately deferred.

**Tech Stack:** FastAPI, Pydantic, Python `zipfile`, SQLAlchemy async tests, existing `ContentBundle`/`ContentProgress`, existing content catalog/bundle routers, pytest.

---

## Scope

Implement now:

- `SourceType.COMIC = "comic"`.
- `COMIC_LIBRARY_DIR` and `LOCAL_COMIC_LIBRARY_DIR` settings with defaults under `CONTENT_DOWNLOAD_DIR/comics` and `LOCAL_RESOURCES_DIR/comics`.
- ZIP/CBZ archive reader with safe entry filtering, natural sort, lazy entry reads, and media type detection.
- `ComicProvider` with list, unit, bundle, and page asset methods.
- `/api/content/catalog/comic`, `/api/content/units/comic/{item_id}`, `/api/content/bundle?source_id=comic:{item_id}:0`, and `/api/content/asset` support.
- Page progress support for `source_type=comic` and `anchor.kind=page`.
- Unit tests with generated synthetic archives.
- Manual verification instructions for `C:\content\nce-content-download-local\comics`.

Defer:

- CBR/RAR, 7z/CB7, TAR/CBT.
- Dedicated Web/Mobile comic renderer controls.
- OCR/page object analysis.
- Source subscriptions/shelf integration beyond direct content APIs.
- PDF and MOBI/AZW conversion.

## Required Invariants

- Do not fully extract archives as the primary read path.
- Do not expose raw archive entry names as client-trusted paths.
- Do not let `/api/content/asset` accept absolute filesystem paths or traversal paths.
- Keep page indexes 0-based and dense.
- Automated tests must generate tiny synthetic archives; do not commit real copyrighted samples.
- The real local samples under `C:\content\nce-content-download-local` are only for manual verification.

## Task 1: Add Comic Source Schema And Settings

**Files:**

- Modify: `app/models/content/content_schemas.py`
- Modify: `app/config.py`
- Test: `tests/test_comic_schemas_unit.py`

**Step 1: Write the failing schema/settings tests**

Create `tests/test_comic_schemas_unit.py`:

```python
from pathlib import Path

from app.config import Settings
from app.models.content.content_schemas import SourceType


def test_source_type_includes_comic():
    assert SourceType.COMIC.value == "comic"


def test_comic_library_dirs_default_from_content_and_local_roots(tmp_path):
    settings = Settings(
        USER_HOME=tmp_path / "home",
        CONTENT_DOWNLOAD_DIR=str(tmp_path / "downloads"),
        LOCAL_RESOURCES_DIR=str(tmp_path / "local-resources"),
    )

    assert settings.comic_library_dir == tmp_path / "downloads" / "comics"
    assert settings.local_comic_library_dir == tmp_path / "local-resources" / "comics"
    assert settings.comic_library_dir.exists()
    assert settings.local_comic_library_dir.exists()


def test_comic_library_dirs_support_explicit_overrides(tmp_path):
    settings = Settings(
        USER_HOME=tmp_path / "home",
        COMIC_LIBRARY_DIR=str(tmp_path / "comic-main"),
        LOCAL_COMIC_LIBRARY_DIR=str(tmp_path / "comic-local"),
    )

    assert settings.comic_library_dir == tmp_path / "comic-main"
    assert settings.local_comic_library_dir == tmp_path / "comic-local"
```

**Step 2: Run test to verify it fails**

Run:

```powershell
uv run pytest tests/test_comic_schemas_unit.py -v
```

Expected: FAIL because `SourceType.COMIC`, `COMIC_LIBRARY_DIR`, `LOCAL_COMIC_LIBRARY_DIR`, `comic_library_dir`, and `local_comic_library_dir` do not exist.

**Step 3: Write minimal implementation**

In `app/models/content/content_schemas.py`, add:

```python
class SourceType(str, Enum):
    EPUB = "epub"
    PODCAST = "podcast"
    RSS = "rss"
    PLAIN_TEXT = "plain_text"
    AUDIOBOOK = "audiobook"
    COMIC = "comic"
```

In `app/config.py`, add fields near existing library settings:

```python
COMIC_LIBRARY_DIR: str = ""
LOCAL_COMIC_LIBRARY_DIR: str = ""
```

Add properties near `epub_library_dir` and `local_epub_library_dir`:

```python
@property
def comic_library_dir(self) -> Path:
    override = self.COMIC_LIBRARY_DIR.strip()
    if override:
        path = Path(override).expanduser()
    else:
        path = self.content_download_dir / "comics"
    path.mkdir(parents=True, exist_ok=True)
    return path

@property
def local_comic_library_dir(self) -> Path:
    override = self.LOCAL_COMIC_LIBRARY_DIR.strip()
    if override:
        path = Path(override).expanduser()
    else:
        path = self.local_resources_dir / "comics"
    path.mkdir(parents=True, exist_ok=True)
    return path
```

**Step 4: Run test to verify it passes**

Run:

```powershell
uv run pytest tests/test_comic_schemas_unit.py -v
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add app/models/content/content_schemas.py app/config.py tests/test_comic_schemas_unit.py
git commit -m "feat: add comic content source settings"
```

## Task 2: Add Synthetic Comic Fixtures For Tests

**Files:**

- Create: `tests/helpers/comic_fixtures.py`
- Test: `tests/test_comic_fixtures_unit.py`

**Step 1: Write the failing helper tests**

Create `tests/test_comic_fixtures_unit.py`:

```python
from zipfile import ZipFile

from tests.helpers.comic_fixtures import write_comic_zip_fixture


def test_write_comic_zip_fixture_creates_archive_entries(tmp_path):
    archive_path = tmp_path / "sample.cbz"
    write_comic_zip_fixture(
        archive_path,
        {
            "1.jpg": b"one",
            "2.jpg": b"two",
            "ComicInfo.xml": b"<ComicInfo><Title>Sample</Title></ComicInfo>",
        },
    )

    with ZipFile(archive_path) as zf:
        assert zf.read("1.jpg") == b"one"
        assert zf.read("2.jpg") == b"two"
        assert "ComicInfo.xml" in zf.namelist()
```

**Step 2: Run test to verify it fails**

Run:

```powershell
uv run pytest tests/test_comic_fixtures_unit.py -v
```

Expected: FAIL because `tests.helpers.comic_fixtures` does not exist.

**Step 3: Write minimal implementation**

Create `tests/helpers/comic_fixtures.py`:

```python
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile


def write_comic_zip_fixture(path: Path, entries: dict[str, bytes]) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(path, "w", compression=ZIP_DEFLATED) as zf:
        for name, data in entries.items():
            zf.writestr(name, data)
    return path
```

**Step 4: Run test to verify it passes**

Run:

```powershell
uv run pytest tests/test_comic_fixtures_unit.py -v
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add tests/helpers/comic_fixtures.py tests/test_comic_fixtures_unit.py
git commit -m "test: add comic archive fixtures"
```

## Task 3: Implement Safe ZIP/CBZ Archive Reader

**Files:**

- Create: `app/services/content_providers/comic/__init__.py`
- Create: `app/services/content_providers/comic/types.py`
- Create: `app/services/content_providers/comic/archive_reader.py`
- Test: `tests/test_comic_archive_reader_unit.py`

**Step 1: Write failing archive reader tests**

Create `tests/test_comic_archive_reader_unit.py`:

```python
import pytest

from app.services.content_providers.comic.archive_reader import (
    ComicArchiveError,
    list_zip_pages,
    read_zip_page_bytes,
)
from tests.helpers.comic_fixtures import write_comic_zip_fixture


def test_list_zip_pages_filters_junk_and_natural_sorts(tmp_path):
    archive = write_comic_zip_fixture(
        tmp_path / "comic.cbz",
        {
            "10.jpg": b"ten",
            "2.jpg": b"two",
            "1.jpg": b"one",
            "ComicInfo.xml": b"<ComicInfo />",
            "__MACOSX/1.jpg": b"junk",
            "._2.jpg": b"junk",
            ".hidden/3.jpg": b"junk",
            "notes.txt": b"not image",
        },
    )

    pages = list_zip_pages(archive)

    assert [page.index for page in pages] == [0, 1, 2]
    assert [page.entry_name for page in pages] == ["1.jpg", "2.jpg", "10.jpg"]
    assert [page.asset_path for page in pages] == ["pages/0", "pages/1", "pages/2"]
    assert pages[0].media_type == "image/jpeg"


@pytest.mark.parametrize(
    "entry_name",
    ["../secret.jpg", "/abs.jpg", "C:/abs.jpg", "folder/../../secret.jpg", "folder\\page.jpg"],
)
def test_list_zip_pages_rejects_unsafe_entries(tmp_path, entry_name):
    archive = write_comic_zip_fixture(tmp_path / "bad.cbz", {entry_name: b"bad"})

    with pytest.raises(ComicArchiveError):
        list_zip_pages(archive)


def test_read_zip_page_bytes_reads_by_page_asset_path(tmp_path):
    archive = write_comic_zip_fixture(
        tmp_path / "comic.cbz",
        {"1.jpg": b"one", "2.jpg": b"two"},
    )

    data, media_type = read_zip_page_bytes(archive, "pages/1")

    assert data == b"two"
    assert media_type == "image/jpeg"


def test_read_zip_page_bytes_rejects_invalid_asset_path(tmp_path):
    archive = write_comic_zip_fixture(tmp_path / "comic.cbz", {"1.jpg": b"one"})

    with pytest.raises(ComicArchiveError):
        read_zip_page_bytes(archive, "../1.jpg")
```

**Step 2: Run test to verify it fails**

Run:

```powershell
uv run pytest tests/test_comic_archive_reader_unit.py -v
```

Expected: FAIL because the comic package and archive reader do not exist.

**Step 3: Write minimal implementation**

Create `app/services/content_providers/comic/__init__.py` as an empty package marker.

Create `app/services/content_providers/comic/types.py`:

```python
from dataclasses import dataclass


@dataclass(frozen=True)
class ComicPageEntry:
    index: int
    entry_name: str
    asset_path: str
    media_type: str
```

Create `app/services/content_providers/comic/archive_reader.py`:

```python
from __future__ import annotations

import mimetypes
import posixpath
import re
from pathlib import Path, PurePosixPath
from zipfile import BadZipFile, ZipFile, is_zipfile

from app.services.content_providers.comic.types import ComicPageEntry


class ComicArchiveError(ValueError):
    pass


SUPPORTED_IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif"}


def _natural_key(value: str) -> list[object]:
    return [int(part) if part.isdigit() else part.lower() for part in re.split(r"(\d+)", value)]


def _normalize_entry_name(name: str) -> str:
    if "\\" in name:
        raise ComicArchiveError("Unsafe archive entry path")
    if not name or name.startswith("/") or re.match(r"^[A-Za-z]:", name):
        raise ComicArchiveError("Unsafe archive entry path")
    normalized = posixpath.normpath(name)
    if normalized in {".", ""} or normalized.startswith("../") or normalized == "..":
        raise ComicArchiveError("Unsafe archive entry path")
    return normalized


def _is_junk_entry(path: str) -> bool:
    parts = PurePosixPath(path).parts
    return any(
        part == "__MACOSX" or part.startswith("._") or part.startswith(".")
        for part in parts
    )


def _media_type_for_entry(path: str) -> str | None:
    suffix = PurePosixPath(path).suffix.lower()
    if suffix not in SUPPORTED_IMAGE_EXTENSIONS:
        return None
    guessed, _ = mimetypes.guess_type(path)
    return guessed or "application/octet-stream"


def list_zip_pages(archive_path: Path) -> list[ComicPageEntry]:
    if not is_zipfile(archive_path):
        raise ComicArchiveError("Comic archive is not a valid ZIP/CBZ file")
    try:
        with ZipFile(archive_path) as zf:
            names: list[str] = []
            for info in zf.infolist():
                if info.is_dir():
                    continue
                normalized = _normalize_entry_name(info.filename)
                if _is_junk_entry(normalized):
                    continue
                if _media_type_for_entry(normalized) is None:
                    continue
                names.append(normalized)
    except BadZipFile as exc:
        raise ComicArchiveError("Comic archive is not a valid ZIP/CBZ file") from exc

    names = sorted(dict.fromkeys(names), key=_natural_key)
    return [
        ComicPageEntry(
            index=index,
            entry_name=name,
            asset_path=f"pages/{index}",
            media_type=_media_type_for_entry(name) or "application/octet-stream",
        )
        for index, name in enumerate(names)
    ]


def read_zip_page_bytes(archive_path: Path, asset_path: str) -> tuple[bytes, str]:
    match = re.fullmatch(r"pages/(\d+)", asset_path or "")
    if not match:
        raise ComicArchiveError("Invalid comic page asset path")
    page_index = int(match.group(1))
    pages = list_zip_pages(archive_path)
    if page_index < 0 or page_index >= len(pages):
        raise ComicArchiveError("Comic page index out of range")
    page = pages[page_index]
    with ZipFile(archive_path) as zf:
        return zf.read(page.entry_name), page.media_type
```

**Step 4: Run test to verify it passes**

Run:

```powershell
uv run pytest tests/test_comic_archive_reader_unit.py -v
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add app/services/content_providers/comic tests/test_comic_archive_reader_unit.py
git commit -m "feat: add safe comic zip archive reader"
```

## Task 4: Add Comic Library Repository

**Files:**

- Create: `app/services/content_providers/comic/library_repository.py`
- Test: `tests/test_comic_library_repository_unit.py`

**Step 1: Write failing repository tests**

Create `tests/test_comic_library_repository_unit.py`:

```python
from pathlib import Path

from app.services.content_providers.comic.library_repository import ComicLibraryRepository
from tests.helpers.comic_fixtures import write_comic_zip_fixture


def test_list_books_reads_main_and_local_roots(tmp_path):
    main = tmp_path / "main"
    local = tmp_path / "local"
    write_comic_zip_fixture(main / "downloaded.cbz", {"1.jpg": b"one"})
    write_comic_zip_fixture(local / "local-book.zip", {"1.jpg": b"one"})

    repo = ComicLibraryRepository(main_dir=main, local_dir=local)

    books = repo.list_books()

    assert [book["filename"] for book in books] == ["downloaded.cbz", "local/local-book.zip"]
    assert all(book["id"] for book in books)
    assert books[0]["page_count"] == 1


def test_resolve_scoped_filepath_blocks_traversal(tmp_path):
    repo = ComicLibraryRepository(main_dir=tmp_path / "main", local_dir=tmp_path / "local")

    assert repo.resolve_scoped_filepath("../secret.cbz") is None
    assert repo.resolve_scoped_filepath("local/../secret.cbz") is None


def test_get_filename_for_book_id_resolves_hash_alias(tmp_path):
    write_comic_zip_fixture(tmp_path / "main" / "sample.cbz", {"1.jpg": b"one"})
    repo = ComicLibraryRepository(main_dir=tmp_path / "main", local_dir=tmp_path / "local")
    book = repo.list_books()[0]

    assert repo.resolve_item_reference(book["id"]) == "sample.cbz"
    assert repo.resolve_item_reference("sample.cbz") == "sample.cbz"
```

**Step 2: Run test to verify it fails**

Run:

```powershell
uv run pytest tests/test_comic_library_repository_unit.py -v
```

Expected: FAIL because `ComicLibraryRepository` does not exist.

**Step 3: Write minimal implementation**

Create `app/services/content_providers/comic/library_repository.py`:

```python
from __future__ import annotations

import hashlib
from pathlib import Path

from app.config import settings
from app.services.content_providers.comic.archive_reader import ComicArchiveError, list_zip_pages


SUPPORTED_COMIC_ARCHIVE_EXTENSIONS = {".cbz", ".zip"}


class ComicLibraryRepository:
    def __init__(self, main_dir: Path | None = None, local_dir: Path | None = None):
        self.main_dir = Path(main_dir or settings.comic_library_dir)
        self.local_dir = Path(local_dir or settings.local_comic_library_dir)

    def _iter_roots(self) -> list[tuple[Path, str]]:
        roots = [(self.main_dir, "")]
        if self.local_dir.resolve() != self.main_dir.resolve():
            roots.append((self.local_dir, "local/"))
        return roots

    def resolve_scoped_filepath(self, filename: str) -> tuple[Path, str] | None:
        if filename.startswith("local/"):
            base = self.local_dir
            relative = filename[len("local/") :]
            prefix = "local/"
        else:
            base = self.main_dir
            relative = filename
            prefix = ""
        filepath = (base / relative).resolve()
        try:
            filepath.relative_to(base.resolve())
        except ValueError:
            return None
        if filepath.suffix.lower() not in SUPPORTED_COMIC_ARCHIVE_EXTENSIONS:
            return None
        if not filepath.exists() or not filepath.is_file():
            return None
        return filepath, prefix

    def compute_book_id(self, filepath: Path) -> str:
        hasher = hashlib.sha1()
        with filepath.open("rb") as f:
            for chunk in iter(lambda: f.read(1024 * 1024), b""):
                hasher.update(chunk)
        return hasher.hexdigest()[:16]

    def list_books(self) -> list[dict]:
        books: list[dict] = []
        for root, prefix in self._iter_roots():
            if not root.exists():
                continue
            for path in sorted(root.rglob("*"), key=lambda p: str(p).lower()):
                if path.suffix.lower() not in SUPPORTED_COMIC_ARCHIVE_EXTENSIONS or not path.is_file():
                    continue
                relative = path.relative_to(root).as_posix()
                filename = f"{prefix}{relative}"
                try:
                    page_count = len(list_zip_pages(path))
                except ComicArchiveError:
                    page_count = 0
                books.append(
                    {
                        "id": self.compute_book_id(path),
                        "filename": filename,
                        "title": path.stem,
                        "format": path.suffix.lower().lstrip("."),
                        "page_count": page_count,
                        "size_bytes": path.stat().st_size,
                        "modified_at": path.stat().st_mtime,
                    }
                )
        return books

    def resolve_item_reference(self, item_reference: str) -> str | None:
        if self.resolve_scoped_filepath(item_reference):
            return item_reference
        for book in self.list_books():
            if book.get("id") == item_reference:
                return str(book.get("filename"))
        return None
```

**Step 4: Run test to verify it passes**

Run:

```powershell
uv run pytest tests/test_comic_library_repository_unit.py -v
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add app/services/content_providers/comic/library_repository.py tests/test_comic_library_repository_unit.py
git commit -m "feat: add comic library repository"
```

## Task 5: Build Comic Manifest And Bundle Payloads

**Files:**

- Create: `app/services/content_providers/comic/manifest_builder.py`
- Test: `tests/test_comic_manifest_builder_unit.py`

**Step 1: Write failing manifest tests**

Create `tests/test_comic_manifest_builder_unit.py`:

```python
from app.models.content.content_schemas import BlockType
from app.services.content_providers.comic.manifest_builder import build_comic_bundle
from tests.helpers.comic_fixtures import write_comic_zip_fixture


def test_build_comic_bundle_exposes_image_blocks_and_page_refs(tmp_path):
    archive = write_comic_zip_fixture(
        tmp_path / "sample.cbz",
        {"1.jpg": b"one", "2.png": b"two"},
    )

    bundle = build_comic_bundle(
        source_item_id="comic-id",
        filename="sample.cbz",
        title="Sample",
        archive_path=archive,
    )

    assert bundle.id == "comic:comic-id:0"
    assert bundle.source_type.value == "comic"
    assert bundle.title == "Sample"
    assert bundle.full_text == ""
    assert [block.type for block in bundle.blocks] == [BlockType.IMAGE, BlockType.IMAGE]
    assert [block.page_index for block in bundle.blocks] == [0, 1]
    assert [block.image_path for block in bundle.blocks] == ["pages/0", "pages/1"]
    assert bundle.metadata["content_profile"] == "image_pages"
    assert bundle.metadata["progress_unit"] == "page"
    assert bundle.metadata["page_count"] == 2
    assert bundle.metadata["capabilities"]["has_images"] is True
    assert bundle.metadata["capabilities"]["supports_sentence_study"] is False
    assert bundle.metadata["page_refs"][0]["asset_path"] == "pages/0"
```

**Step 2: Run test to verify it fails**

Run:

```powershell
uv run pytest tests/test_comic_manifest_builder_unit.py -v
```

Expected: FAIL because `manifest_builder.py` does not exist.

**Step 3: Write minimal implementation**

Create `app/services/content_providers/comic/manifest_builder.py`:

```python
from pathlib import Path

from app.models.content.content_schemas import (
    BlockType,
    ContentBlock,
    ContentBundle,
    SourceType,
)
from app.services.content_providers.comic.archive_reader import list_zip_pages


def build_comic_capabilities() -> dict[str, bool]:
    return {
        "has_catalog": True,
        "has_units": True,
        "has_text": False,
        "has_segments": False,
        "has_audio": False,
        "has_images": True,
        "has_timeline": False,
        "has_region_alignment": False,
        "supports_tts_fallback": False,
        "supports_highlight": False,
        "supports_sentence_study": False,
    }


def build_comic_bundle(
    *,
    source_item_id: str,
    filename: str,
    title: str,
    archive_path: Path,
) -> ContentBundle:
    source_id = f"comic:{source_item_id}:0"
    pages = list_zip_pages(archive_path)
    page_refs = [
        {
            "page_id": f"{source_id}#p{page.index}",
            "index": page.index,
            "source_id": source_id,
            "kind": "archive_entry",
            "locator": page.entry_name,
            "media_type": page.media_type,
            "asset_path": page.asset_path,
            "roles": [],
        }
        for page in pages
    ]
    blocks = [
        ContentBlock(
            type=BlockType.IMAGE,
            block_id=f"p{page.index}",
            anchor_id=f"{source_id}#p{page.index}",
            page_index=page.index,
            image_path=page.asset_path,
            alt=f"Page {page.index + 1}",
        )
        for page in pages
    ]
    return ContentBundle(
        id=source_id,
        source_type=SourceType.COMIC,
        title=title,
        blocks=blocks,
        sentences=[],
        full_text="",
        metadata={
            "filename": filename,
            "content_profile": "image_pages",
            "progress_unit": "page",
            "page_count": len(pages),
            "capabilities": build_comic_capabilities(),
            "page_refs": page_refs,
        },
    )
```

**Step 4: Run test to verify it passes**

Run:

```powershell
uv run pytest tests/test_comic_manifest_builder_unit.py -v
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add app/services/content_providers/comic/manifest_builder.py tests/test_comic_manifest_builder_unit.py
git commit -m "feat: build comic page bundles"
```

## Task 6: Implement ComicProvider And Register It

**Files:**

- Create: `app/services/content_providers/comic/provider.py`
- Modify: `app/services/content/content_service.py`
- Test: `tests/test_comic_provider_unit.py`

**Step 1: Write failing provider tests**

Create `tests/test_comic_provider_unit.py`:

```python
import pytest

from app.models.content.content_schemas import SourceType
from app.services.content.content_service import ContentService
from app.services.content_providers.comic.provider import ComicProvider
from tests.helpers.comic_fixtures import write_comic_zip_fixture


@pytest.mark.asyncio
async def test_comic_provider_fetches_single_archive_bundle(tmp_path):
    write_comic_zip_fixture(tmp_path / "comic.cbz", {"1.jpg": b"one"})
    provider = ComicProvider(main_dir=tmp_path, local_dir=tmp_path / "local")
    item = provider.list_books()[0]

    bundle = await provider.fetch(filename=item["filename"], unit_index=0)

    assert bundle.source_type == SourceType.COMIC
    assert bundle.metadata["page_count"] == 1


def test_comic_provider_serves_page_asset(tmp_path):
    write_comic_zip_fixture(tmp_path / "comic.cbz", {"1.jpg": b"one"})
    provider = ComicProvider(main_dir=tmp_path, local_dir=tmp_path / "local")
    item = provider.list_books()[0]

    data, media_type = provider.get_image(item["filename"], "pages/0")

    assert data == b"one"
    assert media_type == "image/jpeg"


def test_content_service_registers_comic_provider():
    service = ContentService()

    assert service.get_provider(SourceType.COMIC).source_type == SourceType.COMIC
```

**Step 2: Run test to verify it fails**

Run:

```powershell
uv run pytest tests/test_comic_provider_unit.py -v
```

Expected: FAIL because `ComicProvider` does not exist and `ContentService` is not registered for comic.

**Step 3: Write minimal implementation**

Create `app/services/content_providers/comic/provider.py`:

```python
from pathlib import Path
from typing import Any

from app.models.content.content_schemas import ContentBundle, SourceType
from app.services.content_providers.base import BaseContentProvider
from app.services.content_providers.comic.archive_reader import read_zip_page_bytes
from app.services.content_providers.comic.library_repository import ComicLibraryRepository
from app.services.content_providers.comic.manifest_builder import (
    build_comic_bundle,
    build_comic_capabilities,
)


class ComicProvider(BaseContentProvider):
    @property
    def source_type(self) -> SourceType:
        return SourceType.COMIC

    def __init__(self, main_dir: Path | None = None, local_dir: Path | None = None):
        self.repository = ComicLibraryRepository(main_dir=main_dir, local_dir=local_dir)

    def get_capabilities(self) -> dict[str, bool]:
        return build_comic_capabilities()

    def list_books(self) -> list[dict[str, Any]]:
        return self.repository.list_books()

    def resolve_item_reference(self, item_reference: str) -> str | None:
        return self.repository.resolve_item_reference(item_reference)

    def get_book_id(self, filename: str) -> str | None:
        resolved = self.repository.resolve_scoped_filepath(filename)
        if not resolved:
            return None
        path, _prefix = resolved
        return self.repository.compute_book_id(path)

    def get_units(self, filename: str) -> dict[str, Any]:
        resolved = self.repository.resolve_scoped_filepath(filename)
        if not resolved:
            raise FileNotFoundError(f"Comic not found: {filename}")
        path, _prefix = resolved
        item_id = self.get_book_id(filename) or filename
        title = path.stem
        page_count = len(build_comic_bundle(
            source_item_id=item_id,
            filename=filename,
            title=title,
            archive_path=path,
        ).blocks)
        return {
            "source_type": SourceType.COMIC.value,
            "item_id": item_id,
            "title": title,
            "total_units": 1,
            "toc": [],
            "units": [
                {
                    "index": 0,
                    "title": title,
                    "preview": f"{page_count} pages",
                    "source_id": f"comic:{item_id}:0",
                    "sentence_count": 0,
                    "progress_total": page_count,
                    "content_profile": "image_pages",
                    "progress_unit": "page",
                    "capabilities": self.get_capabilities(),
                }
            ],
        }

    async def fetch(self, *args: Any, **kwargs: Any) -> ContentBundle:
        filename = kwargs.get("filename")
        unit_index = int(kwargs.get("unit_index") or kwargs.get("chapter_index") or 0)
        if not filename:
            raise ValueError("Comic filename is required")
        if unit_index != 0:
            raise IndexError("Comic MVP supports only unit index 0")
        resolved = self.repository.resolve_scoped_filepath(str(filename))
        if not resolved:
            raise FileNotFoundError(f"Comic not found: {filename}")
        path, _prefix = resolved
        item_id = self.get_book_id(str(filename)) or str(filename)
        return build_comic_bundle(
            source_item_id=item_id,
            filename=str(filename),
            title=path.stem,
            archive_path=path,
        )

    def get_image(self, filename: str, image_path: str) -> tuple[bytes, str]:
        resolved = self.repository.resolve_scoped_filepath(filename)
        if not resolved:
            raise FileNotFoundError(f"Comic not found: {filename}")
        path, _prefix = resolved
        return read_zip_page_bytes(path, image_path)
```

Modify `app/services/content/content_service.py`:

```python
from app.services.content_providers.comic.provider import ComicProvider
```

Register it in `ContentService.__init__`:

```python
self.register_provider(ComicProvider())
```

**Step 4: Run test to verify it passes**

Run:

```powershell
uv run pytest tests/test_comic_provider_unit.py -v
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add app/services/content/content_service.py app/services/content_providers/comic/provider.py tests/test_comic_provider_unit.py
git commit -m "feat: register comic content provider"
```

## Task 7: Wire Comic Catalog And Units Endpoints

**Files:**

- Modify: `app/api/routers/content_interfaces/content_catalog.py`
- Test: `tests/test_content_catalog_router_unit.py`

**Step 1: Write failing catalog route tests**

Append to `tests/test_content_catalog_router_unit.py`:

```python
@pytest.mark.asyncio
async def test_get_content_catalog_and_units_supports_comic(monkeypatch):
    class _Provider:
        def list_books(self):
            return [{"id": "comic-id", "filename": "comic.cbz", "title": "Comic", "page_count": 2}]

        def resolve_item_reference(self, item_reference):
            return "comic.cbz" if item_reference in {"comic-id", "comic.cbz"} else None

        def get_units(self, filename):
            assert filename == "comic.cbz"
            return {
                "source_type": "comic",
                "item_id": "comic-id",
                "title": "Comic",
                "total_units": 1,
                "toc": [],
                "units": [{"source_id": "comic:comic-id:0", "progress_unit": "page"}],
            }

    monkeypatch.setattr(router, "ComicProvider", _Provider)

    catalog = await router.get_content_catalog("comic", "u1", cast(Any, _FakeDB([])))
    assert catalog["items"] == [{"id": "comic-id", "filename": "comic.cbz", "title": "Comic", "page_count": 2}]

    units = await router.get_content_units("comic", "comic-id", "u1", cast(Any, _FakeDB([])))
    assert units["units"][0]["source_id"] == "comic:comic-id:0"
```

**Step 2: Run test to verify it fails**

Run:

```powershell
uv run pytest tests/test_content_catalog_router_unit.py::test_get_content_catalog_and_units_supports_comic -v
```

Expected: FAIL because the router rejects non-EPUB source types and has no `ComicProvider` import.

**Step 3: Write minimal implementation**

In `app/api/routers/content_interfaces/content_catalog.py`, add:

```python
from app.services.content_providers.comic.provider import ComicProvider
```

Update `get_content_catalog` before the EPUB branch:

```python
if source_type == SourceType.COMIC.value:
    provider = ComicProvider()
    return {"source_type": source_type, "items": provider.list_books()}
```

Update `get_content_units` before the EPUB branch:

```python
if source_type == SourceType.COMIC.value:
    provider = ComicProvider()
    resolved = provider.resolve_item_reference(item_id)
    if not resolved:
        raise HTTPException(status_code=404, detail="Comic not found or not accessible")
    return provider.get_units(resolved)
```

For `get_content_units_with_status`, add a minimal MVP branch that returns units without DB-backed status:

```python
if source_type == SourceType.COMIC.value:
    provider = ComicProvider()
    resolved = provider.resolve_item_reference(item_id)
    if not resolved:
        raise HTTPException(status_code=404, detail="Comic not found or not accessible")
    return provider.get_units(resolved)
```

This keeps source subscription integration out of the MVP while making direct API testing possible.

**Step 4: Run tests to verify they pass**

Run:

```powershell
uv run pytest tests/test_content_catalog_router_unit.py -v
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add app/api/routers/content_interfaces/content_catalog.py tests/test_content_catalog_router_unit.py
git commit -m "feat: expose comic catalog endpoints"
```

## Task 8: Wire Comic Bundle And Asset Endpoints

**Files:**

- Modify: `app/api/routers/content_interfaces/content_bundle.py`
- Test: `tests/test_content_bundle_router_unit.py`

**Step 1: Write failing bundle and asset route tests**

Append to `tests/test_content_bundle_router_unit.py`:

```python
@pytest.mark.asyncio
async def test_get_content_bundle_supports_comic(monkeypatch):
    async def _fake_get_content(source_type, **params):
        assert source_type.value == "comic"
        assert params == {"filename": "comic.cbz", "unit_index": 0}
        return ContentBundle(
            id="comic:comic-id:0",
            source_type=source_type,
            title="Comic",
            blocks=[],
            metadata={"content_profile": "image_pages", "progress_unit": "page"},
        )

    class _Provider:
        def resolve_item_reference(self, item_reference):
            return "comic.cbz" if item_reference == "comic-id" else None

    monkeypatch.setattr(router, "ComicProvider", _Provider)
    monkeypatch.setattr(router.content_service, "get_content", _fake_get_content)

    result = await router.get_content_bundle("comic:comic-id:0", user_id="u1", db=object())

    assert result["id"] == "comic:comic-id:0"
    assert result["source_type"] == "comic"
    assert result["metadata"]["progress_unit"] == "page"


@pytest.mark.asyncio
async def test_get_content_asset_supports_comic(monkeypatch):
    class _Provider:
        def resolve_item_reference(self, item_reference):
            return "comic.cbz" if item_reference == "comic-id" else None

        def get_image(self, filename, image_path):
            assert filename == "comic.cbz"
            assert image_path == "pages/0"
            return b"page", "image/jpeg"

    monkeypatch.setattr(router, "ComicProvider", _Provider)

    response = await router.get_content_asset("comic:comic-id:0", "pages/0", user_id="u1", db=object())

    assert response.body == b"page"
    assert response.media_type == "image/jpeg"
```

**Step 2: Run test to verify it fails**

Run:

```powershell
uv run pytest tests/test_content_bundle_router_unit.py::test_get_content_bundle_supports_comic tests/test_content_bundle_router_unit.py::test_get_content_asset_supports_comic -v
```

Expected: FAIL because the bundle and asset endpoints reject `comic`.

**Step 3: Write minimal implementation**

In `app/api/routers/content_interfaces/content_bundle.py`, add:

```python
from app.services.content_providers.comic.archive_reader import ComicArchiveError
from app.services.content_providers.comic.provider import ComicProvider
```

In `get_content_bundle`, add a `comic` branch before the EPUB branch:

```python
if parsed.source_type == SourceType.COMIC.value:
    provider = ComicProvider()
    resolved = provider.resolve_item_reference(parsed.item_id)
    if not resolved:
        raise HTTPException(status_code=404, detail="Comic not found or not accessible")
    bundle = await content_service.get_content(
        SourceType.COMIC,
        filename=resolved,
        unit_index=parsed.unit_index,
    )
    return _build_core_bundle_payload(bundle, include_sentences=False)
```

In `get_content_asset`, move EPUB path normalization into the EPUB branch and add a comic branch:

```python
if parsed.source_type == SourceType.COMIC.value:
    provider = ComicProvider()
    resolved = provider.resolve_item_reference(parsed.item_id)
    if not resolved:
        raise HTTPException(status_code=404, detail="Comic not found or not accessible")
    try:
        image_data, content_type = provider.get_image(resolved, path)
    except ComicArchiveError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return Response(
        content=image_data,
        media_type=content_type,
        headers={"Cache-Control": "public, max-age=86400"},
    )
```

Keep the existing EPUB branch behavior and traversal tests unchanged.

**Step 4: Run tests to verify they pass**

Run:

```powershell
uv run pytest tests/test_content_bundle_router_unit.py -v
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add app/api/routers/content_interfaces/content_bundle.py tests/test_content_bundle_router_unit.py
git commit -m "feat: expose comic bundles and assets"
```

## Task 9: Add Comic Page Progress Support

**Files:**

- Modify: `app/models/content/content_schemas.py`
- Modify: `app/services/content/content_progress_service.py`
- Test: `tests/test_content_progress_service_unit.py`

**Step 1: Write failing progress tests**

Append to `tests/test_content_progress_service_unit.py`:

```python
@pytest.mark.asyncio
async def test_resolve_comic_unit_metadata_returns_page_total(monkeypatch, tmp_path):
    class _Provider:
        def resolve_item_reference(self, item_reference):
            return "comic.cbz" if item_reference == "comic-id" else None

        def get_units(self, filename):
            assert filename == "comic.cbz"
            return {
                "units": [
                    {
                        "source_id": "comic:comic-id:0",
                        "title": "Comic",
                        "progress_unit": "page",
                        "progress_total": 3,
                    }
                ]
            }

    monkeypatch.setattr(service, "ComicProvider", _Provider, raising=False)

    metadata = await service.resolve_content_unit_progress_metadata(
        object(),
        user_id="user-1",
        source_type="comic",
        source_id="comic:comic-id:0",
    )

    assert metadata.canonical_source_id == "comic:comic-id:0"
    assert metadata.progress_unit == "page"
    assert metadata.total == 3
    assert metadata.title == "Comic"
```

**Step 2: Run test to verify it fails**

Run:

```powershell
uv run pytest tests/test_content_progress_service_unit.py::test_resolve_comic_unit_metadata_returns_page_total -v
```

Expected: FAIL because progress only supports EPUB.

**Step 3: Write minimal implementation**

In `app/models/content/content_schemas.py`, change:

```python
class ContentProgressRequest(BaseModel):
    source_type: Literal["epub", "comic"]
```

Change `ContentActivityRequest.source_type` only if activity recording is also intended for comics. For this MVP, keep activity scoped to EPUB unless product wants comic study-time stats immediately.

In `app/services/content/content_progress_service.py`, add import:

```python
from app.services.content_providers.comic.provider import ComicProvider
```

Change:

```python
SUPPORTED_PROGRESS_SOURCE_TYPES = {"epub", "comic"}
```

Refactor `resolve_content_unit_progress_metadata`:

```python
async def _resolve_comic_unit_progress_metadata(
    *,
    source_id: str,
) -> ContentUnitProgressMetadata:
    parsed = parse_source_id(source_id)
    if not parsed or parsed.source_type != SourceType.COMIC.value:
        raise HTTPException(status_code=400, detail="Invalid comic source_id")
    provider = ComicProvider()
    resolved = provider.resolve_item_reference(parsed.item_id)
    if not resolved:
        raise HTTPException(status_code=404, detail="Comic not found or not accessible")
    units_payload = provider.get_units(resolved)
    units = units_payload.get("units") or []
    if parsed.unit_index < 0 or parsed.unit_index >= len(units):
        raise HTTPException(status_code=404, detail="Content unit not found")
    unit = units[parsed.unit_index]
    total = int(unit.get("progress_total") or 0)
    return ContentUnitProgressMetadata(
        canonical_source_id=str(unit.get("source_id") or source_id),
        progress_unit=str(unit.get("progress_unit") or "page"),
        total=total,
        title=unit.get("title"),
    )
```

Then dispatch in `resolve_content_unit_progress_metadata`:

```python
if source_type == SourceType.COMIC.value:
    return await _resolve_comic_unit_progress_metadata(source_id=source_id)
if source_type != SourceType.EPUB.value:
    raise HTTPException(...)
```

Import `parse_source_id` from `app.services.core.source_id`.

**Step 4: Run tests to verify they pass**

Run:

```powershell
uv run pytest tests/test_content_progress_service_unit.py tests/test_content_progress_router_unit.py -v
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add app/models/content/content_schemas.py app/services/content/content_progress_service.py tests/test_content_progress_service_unit.py
git commit -m "feat: support comic page progress"
```

## Task 10: Run Focused And Broad Verification

**Files:**

- No source changes unless verification reveals failures.

**Step 1: Run focused backend tests**

Run:

```powershell
uv run pytest tests/test_comic_schemas_unit.py tests/test_comic_fixtures_unit.py tests/test_comic_archive_reader_unit.py tests/test_comic_library_repository_unit.py tests/test_comic_manifest_builder_unit.py tests/test_comic_provider_unit.py tests/test_content_catalog_router_unit.py tests/test_content_bundle_router_unit.py tests/test_content_progress_service_unit.py tests/test_content_progress_router_unit.py -v
```

Expected: PASS.

**Step 2: Run relevant EPUB regressions**

Run:

```powershell
uv run pytest tests/test_epub_asset_service.py tests/test_epub_blocks.py tests/test_epub_listing.py tests/test_content_bundle_router_unit.py tests/test_content_catalog_router_unit.py -v
```

Expected: PASS.

**Step 3: Regenerate TypeScript API types if OpenAPI-facing schemas changed**

Run:

```powershell
pnpm turbo gen:types
```

Expected: updates `packages/api/src/schema.d.ts` if schema generation detects the new `comic` source type.

**Step 4: Run frontend typechecks if generated types changed**

Run:

```powershell
pnpm --filter @lumoralingo/web run typecheck
pnpm --filter @lumoralingo/mobile run typecheck
```

Expected: PASS.

**Step 5: Inspect diff**

Run:

```powershell
git status --short
git diff --stat
```

Expected: only intentional source, tests, generated type, and docs changes are present.

**Step 6: Commit verification fixes if needed**

If verification required fixes:

```powershell
git add <fixed files>
git commit -m "fix: stabilize comic provider foundation"
```

## Manual Verification With Local Samples

The user-provided local samples are under:

`C:\content\nce-content-download-local\comics`

Use them only for local manual verification. Do not commit them.

Set the content root before starting the backend:

```powershell
$env:CONTENT_DOWNLOAD_DIR = "C:\content\nce-content-download-local"
pnpm turbo dev --filter=@lumoralingo/backend
```

Verify with authenticated API calls:

- `GET /api/content/catalog/comic`
- `GET /api/content/units/comic/{item_id}`
- `GET /api/content/bundle?source_id=comic:{item_id}:0&include_sentences=false`
- `GET /api/content/asset?source_id=comic:{item_id}:0&path=pages/0`
- `PUT /api/content/progress` with `source_type=comic`, `anchor.kind=page`, and `anchor.index=0`

Expected sample files to appear:

- `15分钟 00-36 END.cbz`
- `bobby_make_believe.zip`

`少女終末旅行卷_01.epub` should remain EPUB/image-heavy EPUB work, not ComicProvider work.

## Implementation Notes

- Keep route logic thin. If route branches grow, extract provider dispatch helpers into `app/services/content/*` rather than importing router functions from services.
- Do not update `AGENTS.md` unless implementation establishes a stable long-term contract.
- Keep `ComicProvider` ZIP-only in this first pass. Add CBR/RAR/7z only after a separate dependency and deployment review.
- Do not use real local samples in automated tests.
- If source subscription/shelf support becomes necessary during execution, stop and write a follow-up plan instead of expanding this MVP silently.
