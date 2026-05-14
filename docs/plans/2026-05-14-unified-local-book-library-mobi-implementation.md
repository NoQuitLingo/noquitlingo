# Unified Local Book Library And MOBI Support Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Make Calibre-style local book folders visible in local Reading sources and support MOBI/AZW3 reading by materializing an EPUB through Calibre `ebook-convert`.

**Architecture:** Add a backend local book scanner that groups Calibre-style folders into book records, then add a materialization service that resolves each readable local book to an EPUB filename understood by `EpubProvider`. EPUB files can be used directly or copied into a managed cache; MOBI/AZW3 files are converted into that same cache. The existing EPUB Reading and Sentence Study pipeline remains the only reading pipeline.

**Tech Stack:** FastAPI service layer, Python `pathlib`/`xml.etree.ElementTree`/`subprocess`, existing `EpubProvider`, SQLAlchemy-backed source subscription shelf, Electron desktop env injection, Vitest/node smoke test for desktop env, pytest for backend tests.

---

## Constraints And Repo Policy

- Do not implement a native MOBI parser in this phase.
- Do not copy Calibre source code; use behavior as design reference only.
- Do not modify user source files in the selected local library.
- Do not commit unless the user explicitly asks for a commit.
- Prefer small, test-first changes.

## Task 1: Add Backend Settings For Unified Local Root And EPUB Cache

**Files:**
- Modify: `app/config.py:26-36`, `app/config.py:291-329`
- Test: `tests/test_core_db_main_config_unit.py`

**Step 1: Write failing settings tests**

Add tests covering:

```python
from app.config import Settings


def test_local_converted_epub_dir_defaults_under_content_download_dir(tmp_path):
    settings = Settings(
        USER_HOME=tmp_path / "home",
        CONTENT_DOWNLOAD_DIR=str(tmp_path / "downloads"),
        LOCAL_CONVERTED_EPUB_DIR="",
    )

    assert settings.local_converted_epub_dir == (
        tmp_path / "downloads" / ".lumoralingo" / "converted-epub"
    )


def test_local_converted_epub_dir_override(tmp_path):
    settings = Settings(
        USER_HOME=tmp_path / "home",
        CONTENT_DOWNLOAD_DIR=str(tmp_path / "downloads"),
        LOCAL_CONVERTED_EPUB_DIR=str(tmp_path / "cache"),
    )

    assert settings.local_converted_epub_dir == tmp_path / "cache"
```

Also add a small test for conversion settings defaults:

```python
def test_ebook_conversion_settings_defaults():
    settings = Settings()

    assert settings.EBOOK_CONVERT_BINARY == ""
    assert settings.EBOOK_CONVERT_TIMEOUT_SECONDS > 0
```

**Step 2: Run tests to verify failure**

Run: `uv run pytest tests/test_core_db_main_config_unit.py -v`

Expected: FAIL because `LOCAL_CONVERTED_EPUB_DIR`, `EBOOK_CONVERT_BINARY`, `EBOOK_CONVERT_TIMEOUT_SECONDS`, and `local_converted_epub_dir` do not exist.

**Step 3: Implement settings**

In `app/config.py`, add fields:

```python
LOCAL_CONVERTED_EPUB_DIR: str = ""
EBOOK_CONVERT_BINARY: str = ""
EBOOK_CONVERT_TIMEOUT_SECONDS: int = 300
```

Add property near local library properties:

```python
@property
def local_converted_epub_dir(self) -> Path:
    override = self.LOCAL_CONVERTED_EPUB_DIR.strip()
    if override:
        path = Path(override).expanduser()
    else:
        path = self.content_download_dir / ".lumoralingo" / "converted-epub"
    path.mkdir(parents=True, exist_ok=True)
    return path
```

**Step 4: Run tests**

Run: `uv run pytest tests/test_core_db_main_config_unit.py -v`

Expected: PASS.

**Step 5: Checkpoint**

Run: `git diff -- app/config.py tests/test_core_db_main_config_unit.py`

Expected: Only settings and tests changed. Do not commit unless explicitly requested.

## Task 2: Pass Unified Local Root From Desktop To Backend

**Files:**
- Modify: `apps/desktop/src/main/managedBackendEnv.ts:3-17`
- Modify: `apps/desktop/scripts/managed-backend-env.test.mjs:8-14`

**Step 1: Write failing desktop env test**

Update `apps/desktop/scripts/managed-backend-env.test.mjs` to assert:

```js
assert.equal(env.LOCAL_RESOURCES_DIR, root);
assert.equal(env.LOCAL_CONVERTED_EPUB_DIR, join(root, ".lumoralingo", "converted-epub"));
```

Keep existing assertions for `LOCAL_EPUB_LIBRARY_DIR`, `LOCAL_COMIC_LIBRARY_DIR`, and `LOCAL_AUDIOBOOK_LIBRARY_DIR` so existing audiobook/comic behavior does not regress.

**Step 2: Run test to verify failure**

Run: `pnpm --filter @lumoralingo/desktop run test:managed-env`

Expected: FAIL because the env builder does not set `LOCAL_RESOURCES_DIR` or `LOCAL_CONVERTED_EPUB_DIR`.

**Step 3: Implement env injection**

In `buildManagedBackendContentEnv`, add:

```ts
env.LOCAL_RESOURCES_DIR = normalizedDir;
env.LOCAL_CONVERTED_EPUB_DIR = join(
  normalizedDir,
  ".lumoralingo",
  "converted-epub",
);
```

**Step 4: Run test**

Run: `pnpm --filter @lumoralingo/desktop run test:managed-env`

Expected: PASS.

**Step 5: Checkpoint**

Run: `git diff -- apps/desktop/src/main/managedBackendEnv.ts apps/desktop/scripts/managed-backend-env.test.mjs`

Expected: Only env injection and tests changed. Do not commit unless explicitly requested.

## Task 3: Add Local Book Scanner

**Files:**
- Create: `app/services/content/local_book_library.py`
- Test: `tests/test_local_book_library_scanner_unit.py`

**Step 1: Write failing scanner tests**

Create tests for Calibre folder discovery:

```python
from pathlib import Path

from app.services.content.local_book_library import scan_local_book_library


def write_calibre_opf(path: Path, title="The Design of Everyday Things", author="Don Norman"):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        f"""<?xml version='1.0' encoding='utf-8'?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="uuid_id" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
    <dc:identifier opf:scheme="calibre" id="calibre_id">84</dc:identifier>
    <dc:identifier opf:scheme="uuid" id="uuid_id">3884cc46-e32d-4038-ac9e-ce8aa0b90c88</dc:identifier>
    <dc:title>{title}</dc:title>
    <dc:creator opf:file-as="Norman, Don" opf:role="aut">{author}</dc:creator>
    <dc:language>eng</dc:language>
  </metadata>
</package>
""",
        encoding="utf-8",
    )


def test_scan_calibre_mobi_only_book(tmp_path):
    book_dir = tmp_path / "mobi" / "Don Norman" / "The Design of Everyday Things_ Revis (84)"
    write_calibre_opf(book_dir / "metadata.opf")
    (book_dir / "The Design of Everyday Things_ - Don Norman.mobi").write_bytes(b"mobi")
    (book_dir / "cover.jpg").write_bytes(b"cover")

    records = scan_local_book_library(tmp_path)

    assert len(records) == 1
    record = records[0]
    assert record.title == "The Design of Everyday Things"
    assert record.author == "Don Norman"
    assert record.primary_format == "mobi"
    assert record.status == "needs_conversion"
    assert record.cover_path == book_dir / "cover.jpg"
```

Add tests for EPUB preference and ignored folders:

```python
def test_scan_prefers_epub_over_mobi(tmp_path):
    book_dir = tmp_path / "Calibre" / "Example (1)"
    write_calibre_opf(book_dir / "metadata.opf", title="Example", author="Writer")
    (book_dir / "Example.mobi").write_bytes(b"mobi")
    (book_dir / "Example.epub").write_bytes(b"epub")

    [record] = scan_local_book_library(tmp_path)

    assert record.primary_format == "epub"
    assert record.status == "ready"


def test_scan_ignores_calibre_trash(tmp_path):
    trash_dir = tmp_path / ".caltrash" / "Old Book (9)"
    write_calibre_opf(trash_dir / "metadata.opf")
    (trash_dir / "Old Book.mobi").write_bytes(b"mobi")

    assert scan_local_book_library(tmp_path) == []
```

**Step 2: Run tests to verify failure**

Run: `uv run pytest tests/test_local_book_library_scanner_unit.py -v`

Expected: FAIL because module does not exist.

**Step 3: Implement scanner**

Create dataclasses:

```python
@dataclass(frozen=True)
class LocalBookFormat:
    format: str
    path: Path
    size_bytes: int


@dataclass(frozen=True)
class LocalBookRecord:
    id: str
    root: Path
    folder: Path
    title: str
    author: str | None
    language: str | None
    formats: tuple[LocalBookFormat, ...]
    primary_format: str | None
    primary_path: Path | None
    cover_path: Path | None
    metadata_path: Path | None
    status: str
```

Implement:

- `scan_local_book_library(root: Path) -> list[LocalBookRecord]`
- `parse_calibre_metadata_opf(path: Path) -> dict[str, str | None]`
- ignored dirs: hidden dirs, `.caltrash`, `__pycache__`, temp download suffixes.
- supported ebook formats: `.epub`, `.mobi`, `.azw`, `.azw3`, `.pdf`.
- primary preference: `epub`, `mobi`, `azw3`, `azw`, `pdf`.
- status: EPUB = `ready`, MOBI/AZW/AZW3 = `needs_conversion`, PDF = `unsupported`.

Generate stable ids from metadata UUID/calibre id when present, falling back to root-relative folder path. Use a short SHA-1 hex string prefixed by `local-book-`.

**Step 4: Run tests**

Run: `uv run pytest tests/test_local_book_library_scanner_unit.py -v`

Expected: PASS.

**Step 5: Checkpoint**

Run: `git diff -- app/services/content/local_book_library.py tests/test_local_book_library_scanner_unit.py`

Expected: Only scanner and tests changed. Do not commit unless explicitly requested.

## Task 4: Add EPUB Materialization And MOBI Conversion Service

**Files:**
- Create: `app/services/content/book_conversion_service.py`
- Test: `tests/test_book_conversion_service_unit.py`

**Step 1: Write failing materialization tests**

Create tests that do not require real Calibre:

```python
from pathlib import Path

import pytest

from app.services.content.book_conversion_service import (
    BookConversionError,
    ensure_local_book_epub,
)
from app.services.content.local_book_library import LocalBookFormat, LocalBookRecord


def record(tmp_path, fmt="mobi", name="book.mobi"):
    source = tmp_path / "library" / name
    source.parent.mkdir(parents=True, exist_ok=True)
    source.write_bytes(b"source")
    return LocalBookRecord(
        id="local-book-abc",
        root=tmp_path / "library",
        folder=source.parent,
        title="Book",
        author=None,
        language=None,
        formats=(LocalBookFormat(fmt, source, source.stat().st_size),),
        primary_format=fmt,
        primary_path=source,
        cover_path=None,
        metadata_path=None,
        status="needs_conversion" if fmt != "epub" else "ready",
    )
```

Test EPUB copy into cache when source is outside the existing local EPUB root:

```python
def test_ensure_epub_copies_external_epub_to_cache(tmp_path):
    item = record(tmp_path, fmt="epub", name="book.epub")
    cache_dir = tmp_path / "cache"

    filename = ensure_local_book_epub(
        item,
        local_epub_dir=tmp_path / "downloads" / "epub",
        converted_epub_dir=cache_dir,
        converter_binary="",
        timeout_seconds=300,
    )

    assert filename == "local-cache/local-book-abc.epub"
    assert (cache_dir / "local-book-abc.epub").read_bytes() == b"source"
```

Test MOBI conversion uses a fake runner:

```python
def test_ensure_epub_converts_mobi_with_runner(tmp_path):
    calls = []

    def runner(cmd, timeout):
        calls.append((cmd, timeout))
        Path(cmd[2]).write_bytes(b"converted")
        return ""

    filename = ensure_local_book_epub(
        record(tmp_path),
        local_epub_dir=tmp_path / "downloads" / "epub",
        converted_epub_dir=tmp_path / "cache",
        converter_binary="ebook-convert",
        timeout_seconds=123,
        runner=runner,
    )

    assert filename == "local-cache/local-book-abc.epub"
    assert calls[0][0][0] == "ebook-convert"
    assert calls[0][1] == 123
```

Test missing converter:

```python
def test_ensure_epub_requires_converter_for_mobi(tmp_path):
    with pytest.raises(BookConversionError, match="ebook-convert"):
        ensure_local_book_epub(
            record(tmp_path),
            local_epub_dir=tmp_path / "downloads" / "epub",
            converted_epub_dir=tmp_path / "cache",
            converter_binary="",
            timeout_seconds=300,
        )
```

**Step 2: Run tests to verify failure**

Run: `uv run pytest tests/test_book_conversion_service_unit.py -v`

Expected: FAIL because service does not exist.

**Step 3: Implement conversion service**

Implement:

```python
class BookConversionError(RuntimeError):
    pass


def ensure_local_book_epub(
    record: LocalBookRecord,
    *,
    local_epub_dir: Path,
    converted_epub_dir: Path,
    converter_binary: str,
    timeout_seconds: int,
    runner: Callable[[list[str], int], str] | None = None,
) -> str:
    ...
```

Behavior:

- If no primary path, raise `BookConversionError`.
- If primary format is EPUB and file is under `local_epub_dir`, return `local/<relative path>`.
- If primary format is EPUB outside `local_epub_dir`, copy to `converted_epub_dir/<record.id>.epub` and return `local-cache/<record.id>.epub`.
- If primary format is MOBI/AZW/AZW3, run `[converter_binary or "ebook-convert", source, output, "--flow-size", "0"]` only when a converter is available.
- If converter binary setting is empty, use `shutil.which("ebook-convert")`; if missing, raise a clear `BookConversionError`.
- Cache output by existence and non-zero size; do not reconvert if cache already exists.
- Capture stderr/stdout into a sidecar `.log` file on failure.

**Step 4: Run tests**

Run: `uv run pytest tests/test_book_conversion_service_unit.py -v`

Expected: PASS.

**Step 5: Checkpoint**

Run: `git diff -- app/services/content/book_conversion_service.py tests/test_book_conversion_service_unit.py`

Expected: Only conversion service and tests changed. Do not commit unless explicitly requested.

## Task 5: Let EpubProvider Resolve Managed Local Cache EPUBs

**Files:**
- Modify: `app/services/content_providers/epub_provider.py:190-225`, `app/services/content_providers/epub_provider.py:227-268`
- Test: `tests/test_epub_provider_helpers.py`

**Step 1: Write failing provider tests**

Add tests:

```python
def test_epub_provider_resolves_local_cache_prefix(monkeypatch, tmp_path):
    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path / "downloads" / "epub"
    provider.LOCAL_EPUB_DIR = tmp_path / "local" / "epub"
    provider.LOCAL_CACHE_EPUB_DIR = tmp_path / "cache"
    cached = provider.LOCAL_CACHE_EPUB_DIR / "local-book-abc.epub"
    cached.parent.mkdir(parents=True, exist_ok=True)
    cached.write_bytes(b"epub")

    assert provider.resolve_filename("local-cache/local-book-abc.epub") == "local-cache/local-book-abc.epub"


def test_epub_provider_lists_local_cache_books(monkeypatch, tmp_path):
    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path / "downloads" / "epub"
    provider.LOCAL_EPUB_DIR = tmp_path / "local" / "epub"
    provider.LOCAL_CACHE_EPUB_DIR = tmp_path / "cache"
    cached = provider.LOCAL_CACHE_EPUB_DIR / "local-book-abc.epub"
    cached.parent.mkdir(parents=True, exist_ok=True)
    cached.write_bytes(b"epub")

    monkeypatch.setattr(module, "_compute_book_id", lambda _path: "abc")
    monkeypatch.setattr(module, "_compute_book_cover_path", lambda _path: None)
    module._book_list_cache.clear()

    books = provider.list_books()

    assert any(book["filename"] == "local-cache/local-book-abc.epub" for book in books)
```

**Step 2: Run tests to verify failure**

Run: `uv run pytest tests/test_epub_provider_helpers.py -v`

Expected: FAIL because provider does not know `local-cache/`.

**Step 3: Implement provider support**

In `EpubProvider.__init__`, add:

```python
self.LOCAL_CACHE_EPUB_DIR = Path(settings.local_converted_epub_dir)
```

Update `_iter_epub_roots()` to append `(self.LOCAL_CACHE_EPUB_DIR, "local-cache/")` when distinct.

Update `_resolve_scoped_filepath()`:

- `local-cache/` resolves against `LOCAL_CACHE_EPUB_DIR`.
- `local/` keeps resolving against `LOCAL_EPUB_DIR` to preserve existing local EPUB behavior.

**Step 4: Run tests**

Run: `uv run pytest tests/test_epub_provider_helpers.py -v`

Expected: PASS.

**Step 5: Checkpoint**

Run: `git diff -- app/services/content_providers/epub_provider.py tests/test_epub_provider_helpers.py`

Expected: Only EPUB provider cache-prefix support and tests changed. Do not commit unless explicitly requested.

## Task 6: Refresh Built-In Local Reading Source From Unified Scanner

**Files:**
- Modify: `app/services/content/source_subscription_refresh.py:204-360`
- Modify: `app/services/content/source_subscription_service.py:806-846`
- Test: `tests/test_source_shelf_router_unit.py`

**Step 1: Write failing shelf test for MOBI-only Calibre folder**

Add a backend route test that monkeypatches the scanner:

```python
@pytest.mark.asyncio
async def test_local_reading_shelf_includes_mobi_only_calibre_book(client, monkeypatch, tmp_path):
    from app.services.content.local_book_library import LocalBookFormat, LocalBookRecord
    from app.services.content import source_subscription_refresh as refresh_ops

    mobi = tmp_path / "mobi" / "Don Norman" / "Book (84)" / "Book.mobi"
    mobi.parent.mkdir(parents=True, exist_ok=True)
    mobi.write_bytes(b"mobi")

    def fake_scan(_root):
        return [
            LocalBookRecord(
                id="local-book-don-norman",
                root=tmp_path,
                folder=mobi.parent,
                title="The Design of Everyday Things",
                author="Don Norman",
                language="eng",
                formats=(LocalBookFormat("mobi", mobi, mobi.stat().st_size),),
                primary_format="mobi",
                primary_path=mobi,
                cover_path=None,
                metadata_path=mobi.parent / "metadata.opf",
                status="needs_conversion",
            )
        ]

    monkeypatch.setattr(refresh_ops, "scan_local_book_library", fake_scan)

    subscriptions_resp = await client.get("/api/subscriptions?source_type=reading")
    local_sub = next(
        item for item in subscriptions_resp.json()["items"]
        if item["source_id"] == subscription_service.BUILTIN_READING_SOURCE_ID
    )

    shelf_resp = await client.get(f"/api/subscriptions/{local_sub['subscription_id']}/shelf")

    assert shelf_resp.status_code == 200
    [item] = shelf_resp.json()["items"]
    assert item["title"] == "The Design of Everyday Things"
    assert item["item_id"] == "local-book-don-norman"
    assert item["mode_capabilities"]["reading"] == "derivable"
```

**Step 2: Run test to verify failure**

Run: `uv run pytest tests/test_source_shelf_router_unit.py::test_local_reading_shelf_includes_mobi_only_calibre_book -v`

Expected: FAIL because local reading refresh still only calls `EpubProvider.list_books()` and filters `local/` EPUBs.

**Step 3: Implement scanner-backed local source refresh**

In `source_subscription_refresh.py`:

- Import `settings` and `scan_local_book_library`.
- For built-in local reading source, call `scan_local_book_library(settings.local_resources_dir)`.
- Map each `LocalBookRecord` to a `SourceItem` entry:
  - `item_id`: record id, not a raw path.
  - `title`: record title.
  - `summary`: include primary format and conversion status.
  - `item_type`: `book`.
  - `size_bytes`: primary source size.
  - `detail_json`: `book_id`, `local_book_id`, `source_format`, `source_path`, `source_root`, `status`, `author`, `lang`.
  - Do not include absolute paths in API response models; absolute paths only stay in DB `detail_json` server-side.
  - Capabilities: EPUB records use `reading=native`; MOBI/AZW/AZW3 use `reading=derivable`; PDF uses `reading=unsupported`.

Keep existing remote reading refresh behavior unchanged.

In `source_subscription_service.py`, update local item helpers:

```python
def is_local_epub_filename(filename: str) -> bool:
    return filename.startswith("local/") or filename.startswith("local-cache/")
```

Use it in `resolve_user_accessible_epub_filename()` and `is_local_epub_source_item()`.

For source items with `detail_json["local_book_id"]`, treat them as local reading items for the download guard.

**Step 4: Run focused tests**

Run: `uv run pytest tests/test_source_shelf_router_unit.py::test_local_reading_shelf_includes_mobi_only_calibre_book tests/test_source_shelf_router_unit.py::test_open_local_epub_item_does_not_require_download -v`

Expected: PASS.

**Step 5: Run source subscription tests**

Run: `uv run pytest tests/test_source_subscriptions_router_unit.py tests/test_source_shelf_router_unit.py -v`

Expected: PASS.

**Step 6: Checkpoint**

Run: `git diff -- app/services/content/source_subscription_refresh.py app/services/content/source_subscription_service.py tests/test_source_shelf_router_unit.py`

Expected: Only local reading refresh and tests changed. Do not commit unless explicitly requested.

## Task 7: Convert MOBI/AZW3 On Local Book Open

**Files:**
- Modify: `app/services/content/source_subscription_service.py:849-879`
- Modify: `app/api/routers/content_interfaces/source_shelf.py:103-145`
- Test: `tests/test_source_shelf_router_unit.py`

**Step 1: Write failing open-conversion test**

Add test:

```python
@pytest.mark.asyncio
async def test_open_mobi_local_book_materializes_epub_before_reading(client, monkeypatch, tmp_path):
    from app.services.content import source_subscription_refresh as refresh_ops
    from app.services.content import source_subscription_service as service
    from app.services.content.local_book_library import LocalBookFormat, LocalBookRecord

    mobi = tmp_path / "mobi" / "Don Norman" / "Book (84)" / "Book.mobi"
    mobi.parent.mkdir(parents=True, exist_ok=True)
    mobi.write_bytes(b"mobi")

    monkeypatch.setattr(
        refresh_ops,
        "scan_local_book_library",
        lambda _root: [
            LocalBookRecord(
                id="local-book-don-norman",
                root=tmp_path,
                folder=mobi.parent,
                title="The Design of Everyday Things",
                author="Don Norman",
                language="eng",
                formats=(LocalBookFormat("mobi", mobi, mobi.stat().st_size),),
                primary_format="mobi",
                primary_path=mobi,
                cover_path=None,
                metadata_path=None,
                status="needs_conversion",
            )
        ],
    )

    async def fake_materialize(*, item, **_kwargs):
        assert item.item_id == "local-book-don-norman"
        return "local-cache/local-book-don-norman.epub"

    monkeypatch.setattr(service, "materialize_local_book_epub", fake_materialize)

    subscriptions_resp = await client.get("/api/subscriptions?source_type=reading")
    local_sub = next(
        item for item in subscriptions_resp.json()["items"]
        if item["source_id"] == service.BUILTIN_READING_SOURCE_ID
    )
    shelf_resp = await client.get(f"/api/subscriptions/{local_sub['subscription_id']}/shelf")
    item_db_id = shelf_resp.json()["items"][0]["item_db_id"]

    open_resp = await client.post(
        f"/api/shelf/items/{item_db_id}/open",
        json={"mode": "reading"},
    )

    assert open_resp.status_code == 200
    assert open_resp.json()["query"]["book_id"] == "local-cache/local-book-don-norman.epub"
```

**Step 2: Run test to verify failure**

Run: `uv run pytest tests/test_source_shelf_router_unit.py::test_open_mobi_local_book_materializes_epub_before_reading -v`

Expected: FAIL because open does not materialize local books.

**Step 3: Implement materialization hook**

In `source_subscription_service.py`, add async service function:

```python
async def materialize_local_book_epub(db: AsyncSession, item: SourceItem) -> str:
    ...
```

Implementation details:

- Read `detail_json` and require `local_book_id`, `source_path`, `source_format`.
- Rebuild a minimal `LocalBookRecord` from DB details.
- Run `ensure_local_book_epub(...)` in `run_in_threadpool` using settings.
- Update `item.detail_json["epub_filename"]` with returned filename.
- Update `item.capabilities_json` so `reading` and `sentence_study` become `native` after success.
- Commit the DB update.
- Raise `ValueError` with a user-readable message on `BookConversionError`.

In `source_shelf.py` open route:

- For local book items whose selected mode is `READING` or `SENTENCE_STUDY`, call `materialize_local_book_epub()` before `build_open_payload()` when `detail_json["epub_filename"]` is missing.
- Preserve existing remote download guard.

In `build_open_payload()`, for `item.item_type == "book"`, use:

```python
book_reference = detail.get("epub_filename") if isinstance(detail.get("epub_filename"), str) else item.item_id
```

**Step 4: Run focused tests**

Run: `uv run pytest tests/test_source_shelf_router_unit.py::test_open_mobi_local_book_materializes_epub_before_reading tests/test_source_shelf_router_unit.py::test_open_local_epub_item_does_not_require_download -v`

Expected: PASS.

**Step 5: Run router tests**

Run: `uv run pytest tests/test_source_shelf_router_unit.py tests/test_source_subscriptions_router_unit.py -v`

Expected: PASS.

**Step 6: Checkpoint**

Run: `git diff -- app/services/content/source_subscription_service.py app/api/routers/content_interfaces/source_shelf.py tests/test_source_shelf_router_unit.py`

Expected: Only open/materialization flow and tests changed. Do not commit unless explicitly requested.

## Task 8: Add User-Visible Conversion Status Text

**Files:**
- Modify: `app/services/content/source_subscription_refresh.py:249-260`
- Optional Modify: `apps/web/src/views/SourceSubscriptionsView.tsx` only if existing shelf item rendering hides summary/status.
- Test: existing source shelf tests, add assertion to `tests/test_source_shelf_router_unit.py`

**Step 1: Add failing summary assertion**

In the MOBI shelf test from Task 6, assert:

```python
assert "MOBI" in item["summary"]
assert "conversion" in item["summary"].lower()
```

**Step 2: Run test to verify failure**

Run: `uv run pytest tests/test_source_shelf_router_unit.py::test_local_reading_shelf_includes_mobi_only_calibre_book -v`

Expected: FAIL if summary is generic.

**Step 3: Implement status copy**

When building local scanner-backed shelf entries, set summary based on status:

- EPUB: `Local EPUB resource`
- MOBI/AZW/AZW3: `Local MOBI resource. Conversion to EPUB is required before reading.`
- PDF: `Local PDF resource. PDF reading is not supported yet.`

Only modify web UI if the existing item card does not display `summary` or mode status clearly enough.

**Step 4: Run test**

Run: `uv run pytest tests/test_source_shelf_router_unit.py::test_local_reading_shelf_includes_mobi_only_calibre_book -v`

Expected: PASS.

**Step 5: Checkpoint**

Run: `git diff -- app/services/content/source_subscription_refresh.py tests/test_source_shelf_router_unit.py apps/web/src/views/SourceSubscriptionsView.tsx`

Expected: Only status copy and necessary UI display changes. Do not commit unless explicitly requested.

## Task 9: Update Documentation And Agent Memory

**Files:**
- Modify: `docs/playbooks/content-source-subscriptions-v1.md:38-60`
- Modify: `AGENTS.md` local source subscription memory section
- Do not modify: `CLAUDE.md`, `GEMINI.md` directly unless the repo has a generation step and user requests it.

**Step 1: Update playbook**

Document:

- Desktop sets `LOCAL_RESOURCES_DIR` to the selected content root.
- Built-in local reading scans the unified local root for Calibre-style book folders.
- EPUB is native; MOBI/AZW3 materialize to managed EPUB cache by `ebook-convert`.
- PDF is catalog/unsupported unless a later PDF design changes that.
- Converted EPUBs live under `LOCAL_CONVERTED_EPUB_DIR` defaulting to `<CONTENT_DOWNLOAD_DIR>/.lumoralingo/converted-epub`.

**Step 2: Update AGENTS memory**

Under Content Source Subscription v1 memory, replace the old format-specific-only wording with the new contract.

**Step 3: Review docs diff**

Run: `git diff -- docs/playbooks/content-source-subscriptions-v1.md AGENTS.md`

Expected: Docs reflect durable architecture, not temporary implementation notes.

**Step 4: Checkpoint**

Do not commit unless explicitly requested.

## Task 10: Full Verification

**Files:**
- No edits unless failures reveal bugs.

**Step 1: Run focused backend tests**

Run:

```powershell
uv run pytest tests/test_local_book_library_scanner_unit.py tests/test_book_conversion_service_unit.py tests/test_epub_provider_helpers.py tests/test_source_shelf_router_unit.py tests/test_source_subscriptions_router_unit.py -v
```

Expected: PASS.

**Step 2: Run desktop env test**

Run: `pnpm --filter @lumoralingo/desktop run test:managed-env`

Expected: PASS.

**Step 3: Run broader backend unit slice**

Run: `uv run pytest tests --ignore=tests/e2e -v`

Expected: PASS, or document unrelated pre-existing failures with exact failing tests.

**Step 4: Optional manual desktop verification**

Prerequisites:

- Calibre `ebook-convert` installed and visible on PATH, or `EBOOK_CONVERT_BINARY` configured.
- Desktop content directory set to `C:\content\nce-content-download-local`.
- MOBI-only Calibre folder exists at `C:\content\nce-content-download-local\mobi\Don Norman\The Design of Everyday Things_ Revis (84)`.

Manual checks:

- Open desktop Reading Sources.
- Confirm `The Design of Everyday Things` appears in the local reading source.
- Open it.
- Confirm conversion runs or a clear converter-missing error appears.
- If conversion succeeds, confirm Reading opens via the EPUB flow and Sentence Study remains available.

**Step 5: Final diff review**

Run: `git diff --stat`

Expected: Changes limited to planned backend scanner/conversion/provider/source refresh, desktop env, tests, and docs.

Do not commit unless explicitly requested.
