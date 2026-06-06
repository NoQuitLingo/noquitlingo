# CBR/RAR And EPUB Comic Visual Reading Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add out-of-the-box Visual Reading support for `.cbr`/`.rar` and image-page `.epub` files under `CONTENT_ROOT/library/comics`.

**Architecture:** Keep the current `comic:{item_id}:0` protocol and introduce backend archive adapters that all produce the existing `ComicManifest` shape. ZIP/CBZ stays on Python `zipfile`; RAR/CBR uses a controlled 7-Zip-style tool backend; EPUB comics use the existing EPUB package reader to preserve spine order where possible.

**Tech Stack:** FastAPI backend, Python 3.11, SQLAlchemy content index, Python `zipfile`, external `7z/7zz/7za` command execution, existing EPUB `package_reader`, Electron sidecar env injection, Docker runtime packages, pytest.

**Repo policy:** Do not actually commit during execution unless the user explicitly asks. The task-level commit steps in older plan templates are intentionally omitted.

---

## Acceptance Criteria

- `.cbz` and `.zip` still index and open exactly as before.
- `.cbr` and `.rar` index and open through a 7-Zip-style backend when `7z`/`7zz`/`7za` is available by explicit path, PATH/common install location, Docker runtime, or packaged desktop bundled fallback.
- Packaged desktop includes a bundled 7-Zip-style fallback before claiming out-of-box `.cbr/.rar` support.
- `.epub` files placed under `CONTENT_ROOT/library/comics` appear in Visual Reading when they contain readable image pages.
- Non-image/prose EPUB files in `library/comics` become problem items with actionable copy instead of broken reader entries.
- One unreadable file never blocks the rest of the local comic library.
- Visual Reading library UI mentions CBZ, ZIP, CBR, RAR, and image-page EPUB; refresh/rescan is a normal user path through `POST /api/content/index/refresh?scope=visual-reading&wait=true` or a shared client helper wrapping that endpoint.
- Archive subprocesses are bounded by timeout, list-output byte cap, page byte cap, and no shell execution.

### Task 1: Add Archive Tool Settings And Resolver

**Files:**

- Modify: `app/config.py`
- Create: `app/services/content_providers/comic/archive_tool.py`
- Test: `tests/test_comic_archive_tool_unit.py`

**Step 1: Write failing tests**

Create tests that cover explicit path, PATH lookup, and RAR/RAR5 capability parsing:

```python
from pathlib import Path

from app.services.content_providers.comic.archive_tool import (
    ArchiveToolConfig,
    archive_tool_supports_rar,
    resolve_archive_tool,
)


def test_resolve_archive_tool_prefers_explicit_existing_path(tmp_path):
    tool = tmp_path / "7z.exe"
    tool.write_text("fake", encoding="utf-8")

    resolved = resolve_archive_tool(
        ArchiveToolConfig(explicit_tool=str(tool), search_path=""),
    )

    assert resolved is not None
    assert resolved.command == str(tool)
    assert resolved.source == "explicit"


def test_resolve_archive_tool_returns_none_for_missing_tools(tmp_path):
    resolved = resolve_archive_tool(
        ArchiveToolConfig(explicit_tool="", search_path=str(tmp_path)),
    )
    assert resolved is None


def test_resolve_archive_tool_uses_bundled_only_after_path(tmp_path):
    path_dir = tmp_path / "path"
    path_dir.mkdir()
    path_tool = path_dir / "7z.exe"
    path_tool.write_text("fake", encoding="utf-8")
    bundled_tool = tmp_path / "bundled-7z.exe"
    bundled_tool.write_text("fake", encoding="utf-8")

    resolved = resolve_archive_tool(
        ArchiveToolConfig(
            explicit_tool="",
            bundled_tool=str(bundled_tool),
            search_path=str(path_dir),
        ),
    )

    assert resolved is not None
    assert resolved.command == str(path_tool)
    assert resolved.source == "path"


def test_resolve_archive_tool_checks_common_locations_before_bundled(tmp_path, monkeypatch):
    common_tool = tmp_path / "common-7z.exe"
    common_tool.write_text("fake", encoding="utf-8")
    bundled_tool = tmp_path / "bundled-7z.exe"
    bundled_tool.write_text("fake", encoding="utf-8")
    monkeypatch.setattr(
        "app.services.content_providers.comic.archive_tool._common_archive_tool_paths",
        lambda: (str(common_tool),),
    )

    resolved = resolve_archive_tool(
        ArchiveToolConfig(
            explicit_tool="",
            bundled_tool=str(bundled_tool),
            search_path="",
        ),
    )

    assert resolved is not None
    assert resolved.command == str(common_tool)
    assert resolved.source == "common-path"


def test_archive_tool_supports_rar_detects_rar_and_rar5():
    output = """
Formats:
 0  ...F..................  Rar      rar r00       R a r ! 1A 07 00
 0  ...F..................  Rar5     rar r00       R a r ! 1A 07 01 00
"""
    assert archive_tool_supports_rar(output) is True
```

**Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/test_comic_archive_tool_unit.py -v`

Expected: FAIL because `archive_tool.py` does not exist.

**Step 3: Implement minimal resolver**

Add settings:

```python
COMIC_ARCHIVE_TOOL: str = ""
COMIC_ARCHIVE_BUNDLED_TOOL: str = ""
COMIC_ARCHIVE_TIMEOUT_SECONDS: int = 30
COMIC_ARCHIVE_MAX_PAGES: int = 3000
COMIC_ARCHIVE_MAX_PAGE_BYTES: int = 50 * 1024 * 1024
COMIC_ARCHIVE_MAX_LIST_OUTPUT_BYTES: int = 2 * 1024 * 1024
```

Implement `archive_tool.py` with:

```python
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
import os
import shutil


ARCHIVE_TOOL_NAMES = ("7z", "7zz", "7za")


@dataclass(frozen=True)
class ArchiveToolConfig:
    explicit_tool: str = ""
    bundled_tool: str = ""
    search_path: str | None = None


@dataclass(frozen=True)
class ResolvedArchiveTool:
    command: str
    source: str
    kind: str


def _existing_executable(path: str) -> str | None:
    value = str(path or "").strip().strip('"')
    if not value:
        return None
    candidate = Path(value).expanduser()
    return str(candidate) if candidate.is_file() else None


def resolve_archive_tool(config: ArchiveToolConfig) -> ResolvedArchiveTool | None:
    explicit = _existing_executable(config.explicit_tool)
    if explicit:
        return ResolvedArchiveTool(explicit, "explicit", _tool_kind(explicit))

    for name in ARCHIVE_TOOL_NAMES:
        found = shutil.which(name, path=config.search_path or os.environ.get("PATH"))
        if found:
            return ResolvedArchiveTool(found, "path", _tool_kind(name))

    for candidate in _common_archive_tool_paths():
        found = _existing_executable(candidate)
        if found:
            return ResolvedArchiveTool(found, "common-path", _tool_kind(found))

    bundled = _existing_executable(config.bundled_tool)
    if bundled:
        return ResolvedArchiveTool(bundled, "bundled", _tool_kind(bundled))

    return None


def _tool_kind(command: str) -> str:
    name = Path(command).name.lower()
    if name.startswith("7z"):
        return "7z"
    return "unknown"


def _common_archive_tool_paths() -> tuple[str, ...]:
    return (
        r"C:\\Program Files\\7-Zip\\7z.exe",
        r"C:\\Program Files (x86)\\7-Zip\\7z.exe",
        "/usr/bin/7z",
        "/usr/bin/7zz",
        "/opt/homebrew/bin/7z",
        "/opt/homebrew/bin/7zz",
    )


def archive_tool_supports_rar(info_output: str) -> bool:
    lowered = info_output.lower()
    return " rar" in lowered and "rar5" in lowered
```

**Step 4: Run tests to verify they pass**

Run: `uv run pytest tests/test_comic_archive_tool_unit.py -v`

Expected: PASS.

---

### Task 2: Add 7-Zip RAR Page Listing And Single-Page Extraction

**Files:**

- Modify: `app/services/content_providers/comic/archive_reader.py`
- Test: `tests/test_comic_archive_reader_unit.py`

**Step 1: Write failing tests**

Add tests using a fake command runner. Do not require real `.rar` files in fast tests.

```python
from pathlib import Path

from app.services.content_providers.comic.archive_reader import (
    SevenZipArchiveRunner,
    list_rar_pages,
    read_rar_page_bytes,
)


class FakeRunner(SevenZipArchiveRunner):
    def __init__(self):
        self.calls = []

    def run_text(self, args, *, timeout_seconds, max_output_bytes):
        self.calls.append(args)
        return """
Path = cover.jpg
Folder = -
Size = 10

Path = pages/002.png
Folder = -
Size = 20

Path = ../bad.jpg
Folder = -
Size = 30
"""

    def run_bytes(self, args, *, timeout_seconds, max_output_bytes):
        self.calls.append(args)
        return b"image-bytes"


def test_list_rar_pages_filters_and_natural_sorts(tmp_path):
    archive = tmp_path / "book.cbr"
    archive.write_bytes(b"rar")
    pages = list_rar_pages(
        archive,
        tool_command="7z",
        runner=FakeRunner(),
        timeout_seconds=5,
    )
    assert [page.entry_name for page in pages] == ["cover.jpg", "pages/002.png"]
    assert [page.asset_path for page in pages] == ["pages/0", "pages/1"]


def test_read_rar_page_bytes_extracts_selected_entry(tmp_path):
    archive = tmp_path / "book.cbr"
    archive.write_bytes(b"rar")
    runner = FakeRunner()
    data, media_type = read_rar_page_bytes(
        archive,
        "pages/002.png",
        tool_command="7z",
        runner=runner,
        timeout_seconds=5,
        max_page_bytes=1024,
    )
    assert data == b"image-bytes"
    assert media_type == "image/png"
    assert runner.calls[-1][-1] == "pages/002.png"
```

**Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/test_comic_archive_reader_unit.py -v`

Expected: FAIL because RAR helpers do not exist.

**Step 3: Implement minimal RAR helpers**

In `archive_reader.py`:

- Keep `list_zip_pages` and `read_zip_page_bytes` unchanged.
- Add `SevenZipArchiveRunner` protocol/class with two bounded operations:
  - `run_text(args, timeout_seconds, max_output_bytes)` for `7z l -slt` list output.
  - `run_bytes(args, timeout_seconds, max_output_bytes)` for `7z x -so` page bytes.
- Implement the real runner with `subprocess.Popen`, `shell=False`, `stdin=subprocess.DEVNULL`, bounded stdout reads, stderr capture capped to a small diagnostic size, timeout handling, and process kill on byte-cap overflow.
- Drain stdout and stderr concurrently, or otherwise prove stderr cannot fill its pipe while stdout is streaming. Avoid designs that can deadlock on large stderr output.
- If concurrent RAR operations can run from request handlers, protect them with a small internal semaphore. Do not add a public concurrency setting in the MVP.
- Add `list_rar_pages()` using `7z l -slt <archive>`.
- Parse `Path =`, `Folder =`, and `Size =` blocks.
- Reuse `_normalize_entry_name`, `_is_junk_entry`, `_media_type_for_entry`, and `_natural_key`.
- Add `read_rar_page_bytes()` that extracts a provided archive entry with `7z x -so <archive> <entry>` and enforces `COMIC_ARCHIVE_MAX_PAGE_BYTES` during streaming.
- Do not re-list the archive for every page read in production. The repository/provider should pass the manifest `entry_name` for `pages/N`.
- Treat encrypted/password prompts, unsupported methods, and non-zero exit codes as controlled `ComicArchiveError` values with stable diagnostic codes.

Add tests for:

- list output over `COMIC_ARCHIVE_MAX_LIST_OUTPUT_BYTES` fails without unbounded memory growth.
- extraction output over `COMIC_ARCHIVE_MAX_PAGE_BYTES` kills the process and returns a controlled error.
- encrypted/password archive output or non-zero 7-Zip failure returns a stable diagnostic code and does not expose raw stderr in user-facing metadata.
- unsafe entries with backslashes, drive letters, traversal, absolute paths, and control characters are ignored or rejected.

**Step 4: Run tests**

Run: `uv run pytest tests/test_comic_archive_reader_unit.py -v`

Expected: PASS.

---

### Task 3: Make Comic Manifest Format-Agnostic

**Files:**

- Modify: `app/services/content_providers/comic/manifest.py`
- Modify: `app/services/content_providers/comic/provider.py`
- Test: `tests/test_comic_manifest_unit.py`

**Step 1: Write failing tests**

Add tests that pass a fake page reader into manifest building so RAR pages can produce the same manifest shape as ZIP pages.

```python
from pathlib import Path

from app.services.content_providers.comic.manifest import build_comic_manifest_from_pages
from app.services.content_providers.comic.types import ComicPageEntry


def test_build_comic_manifest_from_pages_preserves_comic_contract(tmp_path):
    archive = tmp_path / "sample.cbr"
    archive.write_bytes(b"rar")
    manifest = build_comic_manifest_from_pages(
        archive_path=archive,
        filename="sample.cbr",
        item_id="comic-id",
        pages=[
            ComicPageEntry(index=0, entry_name="001.jpg", asset_path="pages/0", media_type="image/jpeg", byte_size=10),
            ComicPageEntry(index=1, entry_name="002.jpg", asset_path="pages/1", media_type="image/jpeg", byte_size=10),
        ],
        title="Sample",
        metadata=None,
    )
    assert manifest.format == "cbr"
    assert manifest.page_count == 2
    assert manifest.cover_asset_path == "pages/0"
```

**Step 2: Implement shared manifest builder**

Extract common code from `build_comic_manifest()` into `build_comic_manifest_from_pages()`. Keep ZIP-specific `ComicInfo.xml` metadata loading for ZIP/CBZ. For RAR/CBR, metadata may be empty in this phase unless a future helper reads `ComicInfo.xml` through the RAR adapter.

Update `ComicProvider.get_image()` so it delegates to repository/adapter rather than always opening `ZipFile`.

**Step 3: Run tests**

Run: `uv run pytest tests/test_comic_manifest_unit.py tests/test_comic_content_indexer_unit.py -v`

Expected: PASS.

---

### Task 4: Add CBR/RAR Repository Support

**Files:**

- Modify: `app/services/content_providers/comic/library_repository.py`
- Modify: `app/services/content/comic/comic_content_indexer.py`
- Test: `tests/test_comic_library_repository_unit.py`
- Test: `tests/test_comic_content_indexer_unit.py`

**Step 1: Write failing tests**

Test that `.cbr` and `.rar` are scanned, unreadable items are returned as problem records, and fake RAR manifests produce catalog items.

```python
def test_supported_comic_extensions_include_rar_and_cbr():
    assert ".cbr" in SUPPORTED_COMIC_ARCHIVE_EXTENSIONS
    assert ".rar" in SUPPORTED_COMIC_ARCHIVE_EXTENSIONS
```

Add a repository test that monkeypatches RAR page listing to return two pages for `book.cbr`, then assert `list_books()` returns `format == "cbr"` and `page_count == 2`.

**Step 2: Implement repository branching**

- Extend supported extensions to include `.cbr` and `.rar`.
- If `zipfile.is_zipfile(path)` is true, use ZIP adapter even when extension is `.cbr`.
- For `.cbr/.rar`, resolve archive tool and call RAR adapter.
- If no tool is available, return invalid catalog item with metadata error such as `RAR backend unavailable`.
- Keep invalid items active/problematic so previews can show the issue.
- Store stable problem metadata rather than raw tool output:
  - `diagnostic_code`
  - `problem_label`
  - `problem_detail`
  - `recommended_action`

**Step 3: Run tests**

Run: `uv run pytest tests/test_comic_library_repository_unit.py tests/test_comic_content_indexer_unit.py -v`

Expected: PASS.

---

### Task 5: Add EPUB Comic Adapter For `library/comics`

**Files:**

- Create: `app/services/content_providers/comic/epub_comic_adapter.py`
- Modify: `app/services/content_providers/comic/library_repository.py`
- Test: `tests/test_epub_comic_adapter_unit.py`

**Step 1: Write failing tests**

Create a tiny synthetic EPUB fixture in test code with `META-INF/container.xml`, an OPF manifest/spine, and two image resources.

Assert:

- `build_epub_comic_manifest()` returns `page_count == 2`.
- Page order follows spine-referenced XHTML image order when available.
- `read_epub_comic_page_bytes(manifest, "pages/1")` returns the second image bytes.

**Step 2: Implement EPUB comic adapter**

Use existing `read_epub_package()` from `app/services/content_providers/epub/package_reader.py`.

Implementation rules:

- Prefer linear spine order.
- For each spine XHTML, parse `<img src>` references and SVG `<image href>` / `<image xlink:href>` references, then resolve them with `normalize_package_path()`.
- If spine extraction finds no images, fall back to all image manifest resources sorted by path only when the EPUB is page-dominant: fixed-layout/pre-paginated metadata, or at least 3 image resources with no substantial prose text in linear spine XHTML.
- If no readable image pages are found, index the EPUB as a problem item with a diagnostic code such as `epub_no_image_pages`.
- If the EPUB has only cover/inline illustrations or substantial prose, index it as a problem item with `epub_not_image_page_comic` and a recommendation to put prose EPUBs under `library/books`.
- Output `ComicManifest` with `format="epub"`, `content_profile="image_pages"`, and no sentence-study capability.
- Asset reads use the stored EPUB path and page entry mapping.

**Step 3: Run tests**

Run: `uv run pytest tests/test_epub_comic_adapter_unit.py -v`

Expected: PASS.

---

### Task 6: Refresh Source Summary Cache After Index Changes

**Files:**

- Modify: `app/services/content/index/content_index_repository.py`
- Or Modify: `app/services/content/index/content_index_service.py`
- Test: `tests/test_source_summary_service_unit.py`

**Step 1: Write failing test**

Add a test proving a completed visual-reading index run bumps the user's content cache version or otherwise invalidates source-summary SWR cache.

If user-specific invalidation is not practical at index time, use a content-index generation token in the source-summary cache key.

**Step 2: Implement minimal invalidation**

Preferred low-risk approach: include the `ContentIndexState.generation` for relevant local scopes in the source-summary cache key, so local content changes invalidate cached summary without requiring per-user bumps.

**Step 3: Run tests**

Run: `uv run pytest tests/test_source_summary_service_unit.py -v`

Expected: PASS.

---

### Task 7: Wire Docker Runtime Tool

**Files:**

- Modify: `Dockerfile`
- Test manually with Docker build, if environment allows.

**Step 1: Prove the Debian package in the final runtime image**

Candidate package order is `7zip` first, then `p7zip-full` only if `7zip` is unavailable or lacks RAR/RAR5 support in Bookworm. Before landing the Dockerfile change, run a final-image probe that installs the candidate package and executes:

```bash
command -v 7z || command -v 7zz || command -v 7za
7z i || 7zz i || 7za i
```

Expected: the output includes both `Rar` and `Rar5`. Record the verified package name in the Dockerfile comment next to `INSTALL_COMIC_ARCHIVE_TOOL`.

**Step 2: Add package to final runtime stage**

Add an ARG such as:

```dockerfile
ARG INSTALL_COMIC_ARCHIVE_TOOL=true
```

Install the verified package in Stage 3, not only `python-deps`.

**Step 3: Add lightweight verification**

During build or startup diagnostics, verify `7z i` output contains `Rar` and `Rar5`. Do not fail app startup if disabled, but log a clear warning.

**Step 4: Verification command**

Run if Docker is available: `docker build --build-arg INSTALL_COMIC_ARCHIVE_TOOL=true -t lumoralingo-comic-archive-test .`

Expected: build succeeds, `7z`/`7zz` is present in the final image, and the final-image tool reports `Rar` and `Rar5` support.

---

### Task 8: Wire Desktop Tool Resolution

**Files:**

- Modify: `apps/desktop/src/main/managedBackendEnv.ts`
- Modify: `apps/desktop/src/main/managedBackend.ts` if needed for resource path resolution
- Modify: `apps/desktop/package.json` or electron-builder config to package a bundled 7-Zip-style fallback before desktop claims out-of-box `.cbr/.rar` support
- Test: `apps/desktop/scripts/managed-backend-env.test.mjs`

**Step 1: Write failing test**

Extend managed env tests to assert that a bundled archive tool path becomes `COMIC_ARCHIVE_BUNDLED_TOOL` while preserving `CONTENT_ROOT`, and that an existing user-provided `COMIC_ARCHIVE_TOOL` is not overwritten.

**Step 2: Implement env injection**

- Keep system PATH lookup as the backend's first normal runtime behavior.
- Package a bundled archive tool under desktop resources as a release blocker for packaged desktop out-of-box support.
- If a bundled archive tool exists under desktop resources, inject `COMIC_ARCHIVE_BUNDLED_TOOL` only when the user has not set one.
- Do not inject the bundled tool as `COMIC_ARCHIVE_TOOL`, because that would override PATH/system tools and violate the desired resolver order.
- Log which source was selected in diagnostics.

**Step 3: Run tests**

Run: `pnpm --filter @lumoralingo/desktop test:managed-env`

Expected: PASS.

---

### Task 9: Update Visual Reading UX Copy, Refresh, And Problem States

**Files:**

- Modify: `apps/web/src/views/comic/ComicLibraryView.tsx`
- Modify: `apps/web/src/views/comic/ComicReaderView.tsx`
- Modify: shared API endpoint helper if one exists for content index refresh, otherwise add the smallest helper around `POST /api/content/index/refresh?scope=visual-reading&wait=true`
- Modify: `apps/mobile/src/features/visual-reading/ComicLibraryScreen.tsx`
- Modify: `apps/mobile/src/features/visual-reading/ComicReaderScreen.tsx`
- Test: existing Web/Mobile visual-reading behavior tests near these files, or add focused tests if no suitable coverage exists.

**Step 1: Write failing behavior tests**

Add or update tests that verify:

- Empty library copy mentions CBZ, ZIP, CBR, RAR, and image-page EPUB.
- A problem preview item shows `problem_label`, `problem_detail`, and `recommended_action` when present.
- Refresh action calls `POST /api/content/index/refresh?scope=visual-reading&wait=true`, then refetches catalog/source-summary data rather than only repainting stale data.
- Reader page asset failure shows a page-specific error state with Retry and Back to Library.

**Step 2: Implement minimal UI updates**

- Keep the current card/list visual language.
- Do not add a new settings page.
- Surface problem items clearly, but do not block opening readable comics.
- Avoid exposing raw subprocess stderr in user-facing copy.

**Step 3: Run focused tests**

Run the smallest available Web/Mobile behavior tests for Visual Reading. If only broader gates exist, run the relevant package test command and note the scope.

---

### Task 10: Add End-To-End Backend Verification For Local Files

**Files:**

- Modify or create: `tests/test_comic_catalog_router_unit.py`
- Modify or create: `tests/test_comic_asset_router_unit.py`

**Step 1: Add tests**

Use generated `.cbz` and `.epub` fixtures for default tests. Add optional RAR test gated on available `COMIC_ARCHIVE_TOOL` or `7z`.

Assert:

- `/api/content/catalog/comic` includes EPUB comics placed in the comic library.
- `/api/content/bundle?source_id=comic:{item_id}:0` has `metadata.page_refs`.
- `/api/content/asset?...&path=pages/0` returns image bytes.
- An unavailable RAR backend produces an unreadable catalog item rather than a 500.

**Step 2: Run focused backend tests**

Run:

```powershell
uv run pytest tests/test_comic_* tests/test_epub_comic_adapter_unit.py tests/test_source_summary_service_unit.py -v
```

Expected: PASS.

---

### Task 11: Manual Verification With User Files

**Files:**

- No code files.

**Step 1: Restart backend or desktop sidecar**

Reason: PATH changes and content index code changes require a fresh process.

**Step 2: Refresh visual-reading index through the public API**

Call the same endpoint the UI refresh action should use:

```http
POST /api/content/index/refresh?scope=visual-reading&wait=true
```

Expected JSON should show `results.visual-reading.status == "completed"` and item count including `.cbz`, `.zip`, `.cbr`, and `.epub` comic files. Use `uv run python scripts/rebuild_content_index.py --scope visual-reading` only as a developer fallback if the API cannot be reached during local debugging.

**Step 3: Query summary**

Request `GET /api/content/source-summary?collection=visual-reading&preview_limit=20`.

Expected: Visual Reading count includes representative `.cbz`, `.zip`, `.cbr`, and image-page `.epub` comic files if they contain extractable images.

**Step 4: Open first page**

Request a bundle for the CBR item, then request `pages/0` through `/api/content/asset`.

Expected: image response with a valid image content type and no 500.

---

## Final Verification Gate

Run the smallest complete gate that matches changed files:

```powershell
uv run pytest tests/test_comic_archive_tool_unit.py tests/test_comic_archive_reader_unit.py tests/test_comic_manifest_unit.py tests/test_comic_library_repository_unit.py tests/test_epub_comic_adapter_unit.py tests/test_comic_content_indexer_unit.py tests/test_source_summary_service_unit.py -v
```

If Desktop env files changed, also run:

```powershell
pnpm --filter @lumoralingo/desktop test:managed-env
```

If Web/Mobile Visual Reading UI files changed, run the focused package tests that cover those views. If no focused tests exist, run the smallest available package test command and document the gap.

If Dockerfile changed and Docker is available, run the Docker build command from Task 7.
