# Pre-Public Content Processing Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Implement the pre-public EPUB/content-processing foundation so LumoraLingo has spine-first EPUB parsing, manifest-backed resource delivery, explicit content profiles, stable anchors, and typed progress locators before adding MOBI, comics, OCR, or public compatibility guarantees.

**Architecture:** Keep existing public endpoints stable while replacing `EpubProvider` internals with smaller services behind a compatibility facade. Add fields and metadata rather than removing current `ContentBundle.blocks`, `paragraph.sentences[]`, sentence indexes, source ids, and asset URLs. Build foundations in TDD order: parser fixtures, manifest/spine parser, asset resolver, content profiles, anchors, progress locators, Web/Mobile compatibility.

**Tech Stack:** FastAPI, Pydantic, SQLAlchemy/Alembic, Python stdlib `zipfile`/`xml.etree.ElementTree`/`posixpath`, existing `ebooklib`/BeautifulSoup parser path, React/Vite, React Native/Expo, Vitest, pytest, pnpm/Turborepo.

**Implementation Status (2026-04-30):** Milestones 0-6 are implemented on this branch. Focused backend, Web typecheck/asset guard, and Mobile test/lint checks passed during implementation. The broad backend suite was also run and left 6 apparently unrelated failures: `tests/test_negotiation_integration.py::test_negotiation_next_content_with_book`, `tests/test_negotiation_integration.py::test_negotiation_next_content_no_book`, `tests/test_podcast_progress_scope_unit.py::test_podcast_continue_includes_finished_mid_track_replay`, `tests/test_stats_router_study_time.py::test_api_get_study_time_detail_passes_timezone`, `tests/test_stats_router_study_time.py::test_api_get_study_time_detail_falls_back_to_utc_for_invalid_timezone`, and `tests/test_stats_router_study_time.py::test_api_get_study_time_detail_cache_key_changes_with_podcast_version`.

---

## Execution Rules

This plan is intended to be followed exactly in a later implementation session.

### Repository Rules

- Do not use git worktrees in this repository.
- Do not use SubAgents to implement unless the user explicitly asks for SubAgent implementation.
- Do not commit unless the user explicitly asks for commits in the implementation session.
- If a task includes a checkpoint message, treat the commit command as documentation only unless commit approval exists.
- Never revert user changes or unrelated dirty worktree changes.
- Use `apply_patch` for manual code edits.

### License Rules

- Follow `C:\workspace\books-reading\OPEN_SOURCE_LICENSE_CONSTRAINTS.md`.
- Use external repos for architecture and behavior-level learning.
- Do not copy GPL/AGPL/MPL implementation code into LumoraLingo.
- Prefer clean-room reimplementation of all patterns learned from `booklore`, `calibre`, `seeneva-reader-android`, `Kotatsu`, `Aidoku`, `Audiobookshelf`, `hectorqin-reader`, and `eso`.
- If copying any MIT/BSD/Apache code is proposed, stop and get explicit approval plus source/notice tracking first.

### Verification Rules

- Run the task-specific verification command before marking a task complete.
- If a command fails, stop and fix that task before continuing.
- Do not claim completion without fresh command output.
- Keep Web and Mobile compatibility checks paired when changing shared content shapes.

### Baseline Commands

Use these commands throughout the plan:

```powershell
uv run pytest tests/test_epub_provider_helpers.py tests/test_epub_blocks.py tests/test_epub_listing.py tests/test_content_catalog_router_unit.py tests/test_content_bundle_router_unit.py tests/test_reading_router_unit.py -v
pnpm --filter @lumoralingo/web run typecheck
pnpm --filter @lumoralingo/web run lint:asset-url
pnpm --filter @lumoralingo/mobile run test
pnpm --filter @lumoralingo/mobile run lint
```

Use narrower commands inside individual tasks first. Run the broader commands at the end of each milestone.

---

## Required Context

### Design Documents

- `docs/plans/2026-04-30-pre-public-content-processing-architecture.md`
- `C:\workspace\books-reading\EPUB_MOBI_PROCESSING_PIPELINES.md`
- `C:\workspace\books-reading\COMIC_PROCESSING_TECHNICAL_RESEARCH.md`
- `C:\workspace\books-reading\OPEN_SOURCE_LICENSE_CONSTRAINTS.md`

### Current Backend Contracts

Current endpoints must remain stable during this implementation:

- `GET /api/content/catalog/epub`
- `GET /api/content/units/epub/{item_id}`
- `GET /api/content/units/epub/{item_id}/with-status`
- `GET /api/content/bundle?source_id=epub:{item_id}:{chapter_index}`
- `GET /api/content/asset?source_id=...&path=...`
- `POST /api/reading/start`
- `PUT /api/reading/heartbeat`
- `POST /api/reading/end`
- `POST /api/reading/word-click`

Current access rules must remain stable:

- `local/*` EPUBs are accessible as built-in local resources.
- Downloaded EPUBs require completed `download_records` rows.
- EPUB assets must enforce the same parent EPUB access boundary.
- Native downloaded EPUBs live under `<CONTENT_DOWNLOAD_DIR>/epub/{item_id}`.

### Current Backend Files

- `app/services/content_providers/epub_provider.py`
- `app/services/content_providers/base.py`
- `app/services/content/content_service.py`
- `app/api/routers/content_interfaces/content_catalog.py`
- `app/api/routers/content_interfaces/content_bundle.py`
- `app/api/routers/content_interfaces/reading.py`
- `app/services/content/content_catalog_service.py`
- `app/services/content/content_bundle_overlay_service.py`
- `app/services/content/source_subscription_service.py`
- `app/services/content/source_subscription_downloads.py`
- `app/services/content/source_subscription_refresh.py`
- `app/services/core/source_id.py`
- `app/models/content/content_schemas.py`
- `app/models/learning/learning_orm.py`
- `app/services/learning/progress_cursor_service.py`

### Current Web/Mobile Files

- `apps/web/src/components/reading/ReadingMode.tsx`
- `apps/web/src/components/reading/ReaderView.tsx`
- `apps/web/src/components/reading/ReadingVirtualizedRenderer.tsx`
- `apps/web/src/components/reading/readingNodes.ts`
- `apps/web/src/components/content/shared/SentenceBlock.tsx`
- `apps/web/src/components/content/types.ts`
- `apps/web/src/utils/ReadingTracker.ts`
- `apps/web/src/utils/mediaUrl.ts`
- `apps/mobile/src/components/UnifiedArticleListMobile.tsx`
- `apps/mobile/app/reading/[id].tsx`
- `apps/mobile/src/features/reading/native/NativeReadingRenderer.tsx`
- `apps/mobile/src/features/reading/native/normalizeArticleNodes.ts`
- `apps/mobile/src/features/reading/native/NativeImageBlock.tsx`
- `apps/mobile/src/features/reading/readingAssetUrl.ts`
- `packages/api/src/endpoints/reading.ts`
- `packages/api/src/endpoints/sentence-study.ts`
- `packages/shared/src/hooks/useArticleReader.ts`
- `packages/shared/src/hooks/useReadingTracker.ts`
- `packages/shared/src/hooks/useCollocationLoader.ts`
- `packages/shared/src/hooks/useWordExplainer.ts`

### Current Tests

- `tests/test_epub_provider_helpers.py`
- `tests/test_epub_blocks.py`
- `tests/test_epub_listing.py`
- `tests/test_content_catalog_router_unit.py`
- `tests/test_content_bundle_router_unit.py`
- `tests/test_reading_router_unit.py`
- `tests/test_content_source_subscription_models_unit.py`

---

## Milestone Overview

### Milestone 0: Baseline And Fixtures

Create reliable EPUB test fixtures and capture baseline behavior before changing internals.

### Milestone 1: Spine-First EPUB Package Model

Add internal EPUB package/manifest/spine parser and route `EpubProvider` article ordering through it.

### Milestone 2: Manifest-Backed Asset Resolution

Resolve image paths against XHTML base paths and serve asset bytes lazily from the EPUB container.

### Milestone 3: Content Profiles And Image-Heavy EPUB Units

Stop treating every EPUB unit as sentence-study prose. Keep image-heavy units visible and marked appropriately.

### Milestone 4: Stable Anchors And Frontend Compatibility

Add optional stable anchors and block ids while preserving sentence indexes and existing reader behavior.

### Milestone 5: Typed Progress Locators

Keep legacy sentence progress but add explicit progress locator data for future page/region content.

### Milestone 6: Foundation Verification And Documentation Update

Run focused and broad checks, update docs/AGENTS only for stable decisions, and prepare follow-up plans for MOBI, CBX, OCR.

---

## Milestone 0: Baseline And Fixtures

### Task 0.1: Run Baseline Tests

**Files:**

- No edits.

**Step 1: Run focused backend baseline**

Run:

```powershell
uv run pytest tests/test_epub_provider_helpers.py tests/test_epub_blocks.py tests/test_epub_listing.py tests/test_content_catalog_router_unit.py tests/test_content_bundle_router_unit.py tests/test_reading_router_unit.py -v
```

Expected: existing tests pass. If failures exist before edits, record them in the implementation session summary and decide whether they block this plan.

**Step 2: Run frontend compatibility baseline**

Run:

```powershell
pnpm --filter @lumoralingo/web run typecheck
pnpm --filter @lumoralingo/web run lint:asset-url
pnpm --filter @lumoralingo/mobile run test
pnpm --filter @lumoralingo/mobile run lint
```

Expected: commands pass, or existing unrelated failures are recorded before edits.

**Step 3: Checkpoint**

Do not commit unless explicitly authorized. If commits are authorized, commit only after no unrelated user changes are staged.

### Task 0.2: Add EPUB Fixture Builder

**Files:**

- Create: `tests/helpers/epub_fixtures.py`
- Modify if needed: `tests/helpers/__init__.py`

**Step 1: Write the fixture helper**

Create a helper that builds minimal EPUB files with controllable manifest order, spine order, nested XHTML paths, and image resources.

Use this shape:

```python
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile


@dataclass(frozen=True)
class EpubDocument:
    item_id: str
    href: str
    title: str
    body: str
    media_type: str = "application/xhtml+xml"


@dataclass(frozen=True)
class EpubResource:
    item_id: str
    href: str
    data: bytes
    media_type: str


@dataclass(frozen=True)
class EpubFixtureSpec:
    title: str = "Fixture Book"
    documents: list[EpubDocument] = field(default_factory=list)
    resources: list[EpubResource] = field(default_factory=list)
    spine_ids: list[str] = field(default_factory=list)
    nav_id: str | None = None
    cover_id: str | None = None


def write_epub_fixture(path: Path, spec: EpubFixtureSpec) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(path, "w") as zf:
        zf.writestr("mimetype", "application/epub+zip", compress_type=ZIP_STORED)
        zf.writestr(
            "META-INF/container.xml",
            """<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
""",
            compress_type=ZIP_DEFLATED,
        )

        manifest_items = []
        for doc in spec.documents:
            zf.writestr(f"OEBPS/{doc.href}", _xhtml(doc.title, doc.body), compress_type=ZIP_DEFLATED)
            manifest_items.append(
                f'<item id="{doc.item_id}" href="{doc.href}" media-type="{doc.media_type}"/>'
            )
        for resource in spec.resources:
            zf.writestr(f"OEBPS/{resource.href}", resource.data, compress_type=ZIP_DEFLATED)
            manifest_items.append(
                f'<item id="{resource.item_id}" href="{resource.href}" media-type="{resource.media_type}"/>'
            )

        spine_ids = spec.spine_ids or [doc.item_id for doc in spec.documents]
        spine_items = [f'<itemref idref="{item_id}"/>' for item_id in spine_ids]
        cover_meta = f'<meta name="cover" content="{spec.cover_id}"/>' if spec.cover_id else ""

        zf.writestr(
            "OEBPS/content.opf",
            f"""<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>{spec.title}</dc:title>
    {cover_meta}
  </metadata>
  <manifest>{''.join(manifest_items)}</manifest>
  <spine>{''.join(spine_items)}</spine>
</package>
""",
            compress_type=ZIP_DEFLATED,
        )
    return path


def _xhtml(title: str, body: str) -> str:
    return f"""<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><title>{title}</title></head>
  <body>{body}</body>
</html>
"""
```

**Step 2: Run import check**

Run:

```powershell
uv run python -c "from tests.helpers.epub_fixtures import EpubFixtureSpec, write_epub_fixture; print('ok')"
```

Expected: prints `ok`.

**Step 3: Checkpoint**

If commit approval exists:

```powershell
git add tests/helpers/epub_fixtures.py tests/helpers/__init__.py
git commit -m "test: add epub fixture builder"
```

Otherwise, skip commit and continue.

---

## Milestone 1: Spine-First EPUB Package Model

### Task 1.1: Write Failing Tests For Spine Order

**Files:**

- Create: `tests/test_epub_package_manifest.py`

**Step 1: Add tests for package parsing behavior**

Create tests that express the desired internal parser behavior before implementing it.

Test cases:

- `test_package_reader_uses_container_rootfile`
- `test_package_reader_extracts_manifest_and_spine_order`
- `test_package_reader_resolves_spine_documents_in_spine_order`

Example test shape:

```python
from app.services.content_providers.epub.package_reader import read_epub_package
from tests.helpers.epub_fixtures import EpubDocument, EpubFixtureSpec, write_epub_fixture


def test_package_reader_resolves_spine_documents_in_spine_order(tmp_path):
    epub_path = write_epub_fixture(
        tmp_path / "spine-order.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument("chap_a", "Text/a.xhtml", "A", "<h1>A</h1><p>First chapter text.</p>"),
                EpubDocument("chap_b", "Text/b.xhtml", "B", "<h1>B</h1><p>Second chapter text.</p>"),
            ],
            spine_ids=["chap_b", "chap_a"],
        ),
    )

    package = read_epub_package(epub_path)

    assert [item.item_id for item in package.spine] == ["chap_b", "chap_a"]
    assert [item.href for item in package.spine] == ["Text/b.xhtml", "Text/a.xhtml"]
```

**Step 2: Run tests and verify failure**

Run:

```powershell
uv run pytest tests/test_epub_package_manifest.py -v
```

Expected: fails because `app.services.content_providers.epub.package_reader` does not exist.

### Task 1.2: Implement EPUB Package Types

**Files:**

- Create: `app/services/content_providers/epub/__init__.py`
- Create: `app/services/content_providers/epub/types.py`

**Step 1: Add package marker**

Create `app/services/content_providers/epub/__init__.py` with a short module docstring.

**Step 2: Add internal dataclasses**

Create `types.py`:

```python
from __future__ import annotations

from dataclasses import dataclass
from pathlib import PurePosixPath


@dataclass(frozen=True)
class EpubManifestResource:
    item_id: str
    href: str
    normalized_path: str
    media_type: str | None = None
    properties: tuple[str, ...] = ()


@dataclass(frozen=True)
class EpubSpineItem:
    item_id: str
    href: str
    normalized_path: str
    media_type: str | None = None
    linear: bool = True


@dataclass(frozen=True)
class EpubPackage:
    epub_path: str
    opf_path: str
    opf_dir: str
    title: str | None
    manifest: dict[str, EpubManifestResource]
    resources_by_path: dict[str, EpubManifestResource]
    spine: list[EpubSpineItem]
    cover_resource_id: str | None = None


def normalize_package_path(base_dir: str, href: str) -> str:
    base = PurePosixPath(base_dir)
    candidate = PurePosixPath(href)
    if candidate.is_absolute() or ".." in candidate.parts:
        joined = PurePosixPath(base, candidate).as_posix()
    else:
        joined = PurePosixPath(base, href).as_posix()
    normalized = PurePosixPath(joined).as_posix().lstrip("/")
    if normalized.startswith("../") or "/../" in normalized:
        raise ValueError(f"Unsafe EPUB path: {href}")
    return normalized
```

Adjust `normalize_package_path` during implementation if tests reveal edge cases; the required behavior is safe POSIX normalization relative to OPF/document base paths.

**Step 3: Run syntax/import check**

Run:

```powershell
uv run python -c "from app.services.content_providers.epub.types import EpubPackage; print('ok')"
```

Expected: prints `ok`.

### Task 1.3: Implement EPUB Package Reader

**Files:**

- Create: `app/services/content_providers/epub/package_reader.py`
- Test: `tests/test_epub_package_manifest.py`

**Step 1: Implement minimal parser**

Use stdlib `zipfile` and `xml.etree.ElementTree`.

Required functions:

- `read_epub_package(epub_path: str | Path) -> EpubPackage`
- `_read_container_rootfile(zf: ZipFile) -> str`
- `_parse_opf(zf: ZipFile, opf_path: str) -> EpubPackage`
- `_xml_text(element) -> str | None`

Required behavior:

- Read `META-INF/container.xml`.
- Resolve the OPF rootfile path.
- Parse OPF manifest items.
- Parse OPF spine itemrefs in order.
- Resolve manifest hrefs relative to the OPF directory.
- Capture EPUB2 cover meta `meta[name=cover]`.
- Capture EPUB3 cover-image property if present.
- Ignore missing spine idrefs instead of crashing, but log/debug later if logging is available.

**Step 2: Run package tests**

Run:

```powershell
uv run pytest tests/test_epub_package_manifest.py -v
```

Expected: package manifest tests pass.

### Task 1.4: Wire Spine Order Into `EpubProvider`

**Files:**

- Modify: `app/services/content_providers/epub_provider.py`
- Modify: `tests/test_epub_provider_helpers.py`
- Modify or add: `tests/test_epub_blocks.py`

**Step 1: Write failing provider-level test**

Add a test that builds an EPUB where raw document order differs from spine order. Assert `EpubProvider.get_articles(filename)` returns spine order.

Test shape:

```python
def test_get_articles_uses_spine_order(tmp_path, monkeypatch):
    # configure provider root to tmp_path if current helper pattern supports it
    # build fixture with documents A/B but spine B/A
    # assert article titles are ["B", "A"]
```

Use the existing provider tests' settings/monkeypatch patterns rather than inventing a new global settings strategy.

**Step 2: Run and verify failure**

Run:

```powershell
uv run pytest tests/test_epub_provider_helpers.py tests/test_epub_blocks.py -v
```

Expected: new spine-order test fails against old item-order behavior.

**Step 3: Update provider internals**

Modify `EpubProvider._load_epub` to also load package metadata:

- Resolve file path once.
- Call `read_epub_package(filepath)`.
- Pass package into article extraction.
- Cache package metadata alongside articles.

Modify `_extract_articles`:

- Prefer `package.spine` entries whose media type is XHTML/HTML-like.
- Map spine `normalized_path` to `ebooklib` item names where possible.
- Preserve fallback to previous `book.get_items()` behavior if package parsing fails or no spine documents are usable.
- Store document base path in each article, for later asset resolution.

Article dict should include at least:

```python
{
    "title": title,
    "full_text": text,
    "source_id": item_name,
    "raw_images": raw_images,
    "raw_html": raw_html,
    "is_toc": is_toc,
    "block_sentence_count": count,
    "document_path": normalized_path,
    "document_base_path": base_path,
    "spine_index": index,
}
```

**Step 4: Run provider tests**

Run:

```powershell
uv run pytest tests/test_epub_provider_helpers.py tests/test_epub_blocks.py -v
```

Expected: tests pass.

**Step 5: Checkpoint**

If commit approval exists:

```powershell
git add app/services/content_providers/epub app/services/content_providers/epub_provider.py tests/test_epub_package_manifest.py tests/test_epub_provider_helpers.py tests/test_epub_blocks.py tests/helpers/epub_fixtures.py
git commit -m "refactor(epub): parse package manifest and spine order"
```

Otherwise, skip commit.

---

## Milestone 2: Manifest-Backed Asset Resolution

### Task 2.1: Write Failing Tests For Relative Image Paths

**Files:**

- Modify: `tests/test_epub_blocks.py`
- Modify: `tests/test_epub_provider_helpers.py`

**Step 1: Add relative path test**

Create fixture with:

- XHTML path: `Text/chapter.xhtml`
- image href in HTML: `../Images/panel.jpg`
- manifest resource href: `Images/panel.jpg`

Expected bundle block image path:

```python
assert image_block.image_path == "Images/panel.jpg"
```

**Step 2: Add duplicate basename test**

Create fixture with:

- `Images/panel.jpg`
- `Other/panel.jpg`

Expected behavior:

- exact path returns exact bytes
- basename-only fallback is allowed only if unambiguous
- ambiguous basename fallback raises `FileNotFoundError` or a domain-specific not-found error already mapped by the route

**Step 3: Run and verify failure**

Run:

```powershell
uv run pytest tests/test_epub_provider_helpers.py tests/test_epub_blocks.py -v
```

Expected: new path tests fail against current simple path stripping/basename fallback.

### Task 2.2: Add EPUB Asset Service

**Files:**

- Create: `app/services/content_providers/epub/asset_service.py`
- Modify: `app/services/content_providers/epub/types.py`

**Step 1: Implement path resolver**

Add a function that resolves resource hrefs against a document base path:

```python
from __future__ import annotations

import posixpath


def resolve_document_href(document_base_path: str, href: str) -> str:
    href_without_fragment = href.split("#", 1)[0].split("?", 1)[0]
    joined = posixpath.normpath(posixpath.join(document_base_path, href_without_fragment))
    normalized = joined.lstrip("/")
    if normalized == "." or normalized.startswith("../") or "/../" in normalized:
        raise ValueError(f"Unsafe EPUB resource href: {href}")
    return normalized
```

**Step 2: Implement lazy byte reader**

Add:

```python
def read_resource_bytes(epub_path: str | Path, resource_path: str) -> bytes:
    # validate no absolute path and no traversal
    # open ZipFile
    # read resource_path
```

Required behavior:

- Reject absolute paths.
- Reject `..` traversal.
- Read only requested zip member.
- Raise `FileNotFoundError` if missing.

**Step 3: Implement content type resolver**

Add:

```python
def get_resource_media_type(package: EpubPackage | None, resource_path: str) -> str | None:
    # prefer package.resources_by_path[resource_path].media_type
```

**Step 4: Run import check**

Run:

```powershell
uv run python -c "from app.services.content_providers.epub.asset_service import resolve_document_href; print(resolve_document_href('Text', '../Images/a.jpg'))"
```

Expected: prints `Images/a.jpg`.

### Task 2.3: Use Asset Service In Block Extraction And `get_image`

**Files:**

- Modify: `app/services/content_providers/epub_provider.py`
- Modify: `app/api/routers/content_interfaces/content_bundle.py` only if media-type plumbing requires it

**Step 1: Normalize image paths during block extraction**

Update `_extract_structured_blocks` so image `src` is resolved with the article's `document_base_path`.

Required behavior:

- `<img src="../Images/a.jpg">` in `Text/chapter.xhtml` emits `image_path="Images/a.jpg"`.
- fragment/query parts are stripped for asset lookup.
- unsafe paths are skipped or recorded as invalid, not served.

**Step 2: Update `fetch` call path**

When parsing `article.raw_html`, pass `document_base_path` into block extraction.

If the current method signature is `_extract_structured_blocks(self, soup)`, change it to:

```python
def _extract_structured_blocks(self, soup: BeautifulSoup, document_base_path: str = "") -> list[ContentBlock]:
```

Update all tests and internal calls.

**Step 3: Update `get_image`**

Make `get_image` use manifest/lazy read first:

- exact normalized path lookup
- lazy read bytes from zip
- media type from manifest
- unambiguous basename fallback only as legacy fallback

Do not eagerly read all images just to serve one asset.

**Step 4: Run tests**

Run:

```powershell
uv run pytest tests/test_epub_provider_helpers.py tests/test_epub_blocks.py tests/test_content_bundle_router_unit.py -v
```

Expected: tests pass.

### Task 2.4: Keep Asset Endpoint Contract Stable

**Files:**

- Modify: `tests/test_content_bundle_router_unit.py`
- Modify if needed: `app/api/routers/content_interfaces/content_bundle.py`

**Step 1: Add route-level test for exact path asset serving**

Assert `/api/content/asset?source_id=...&path=Images/a.jpg` still returns bytes and cache-control.

**Step 2: Add route-level test for traversal rejection**

Assert `path=../secret` is not served.

**Step 3: Run route tests**

Run:

```powershell
uv run pytest tests/test_content_bundle_router_unit.py -v
```

Expected: tests pass.

**Step 4: Run asset URL guard**

Run:

```powershell
pnpm --filter @lumoralingo/web run lint:asset-url
```

Expected: pass.

**Step 5: Checkpoint**

If commit approval exists:

```powershell
git add app/services/content_providers/epub app/services/content_providers/epub_provider.py app/api/routers/content_interfaces/content_bundle.py tests/test_epub_provider_helpers.py tests/test_epub_blocks.py tests/test_content_bundle_router_unit.py
git commit -m "refactor(epub): serve manifest assets lazily"
```

Otherwise, skip commit.

---

## Milestone 3: Content Profiles And Image-Heavy EPUB Units

### Task 3.1: Add Content Profile Test Cases

**Files:**

- Modify: `tests/test_content_catalog_router_unit.py`
- Modify: `tests/test_epub_listing.py`
- Modify: `tests/test_content_bundle_router_unit.py`

**Step 1: Write image-heavy unit listing test**

Create or mock an EPUB article with:

- no meaningful text
- one or more image blocks
- zero paragraph sentences

Expected:

- unit appears in `/api/content/units/epub/{item_id}` output
- `sentence_count` is `0`
- metadata or unit field marks `content_profile = "image_pages"`
- sentence-study capability is not implied for this unit

**Step 2: Write prose unit compatibility test**

Expected:

- existing text-heavy chapters remain listed
- `sentence_count` unchanged
- status calculation still works

**Step 3: Run and verify failure**

Run:

```powershell
uv run pytest tests/test_content_catalog_router_unit.py tests/test_epub_listing.py tests/test_content_bundle_router_unit.py -v
```

Expected: image-heavy unit test fails because current filters skip low-sentence chapters.

### Task 3.2: Add Optional Content Profile Metadata

**Files:**

- Modify: `app/models/content/content_schemas.py`
- Modify: `app/services/content_providers/epub_provider.py`

**Step 1: Keep schema additive**

Do not remove existing fields. Add optional metadata through existing `ContentBundle.metadata` first.

Use values:

- `content_profile = "prose"`
- `content_profile = "image_pages"`
- `content_profile = "fixed_layout"`
- `content_profile = "mixed"`

Use progress units:

- `progress_unit = "sentence"`
- `progress_unit = "page"`
- `progress_unit = "region"`

**Step 2: Add unit classifier**

Add a small private classifier in `epub_provider.py` or an internal helper:

```python
def _classify_article_profile(article: dict[str, Any], blocks: list[ContentBlock] | None = None) -> str:
    sentence_count = article.get("block_sentence_count") or 0
    image_count = len(article.get("raw_images") or [])
    if sentence_count >= 3:
        return "prose"
    if image_count > 0:
        return "image_pages"
    return "mixed"
```

Refine using actual block extraction when available.

**Step 3: Include profile in article/unit data**

Article dict should include:

```python
"content_profile": profile,
"progress_unit": "sentence" if profile == "prose" else "page",
```

Bundle metadata should include the same values.

### Task 3.3: Update Catalog Filtering

**Files:**

- Modify: `app/api/routers/content_interfaces/content_catalog.py`
- Modify: `app/services/content/content_catalog_service.py`

**Step 1: Preserve prose filter semantics**

For prose units, keep current useful behavior:

- skip obvious TOC
- require enough sentence content for sentence-study status

**Step 2: Allow image-heavy units**

Do not skip a unit solely because `sentence_count < 3` if `content_profile == "image_pages"` or it has image blocks.

Unit output should include optional fields:

```json
{
  "content_profile": "image_pages",
  "progress_unit": "page",
  "sentence_count": 0
}
```

**Step 3: Keep frontend compatibility**

Existing Web/Mobile article lists should tolerate unknown fields. If any TypeScript type rejects them, add optional fields to shared/list types.

**Step 4: Run backend tests**

Run:

```powershell
uv run pytest tests/test_content_catalog_router_unit.py tests/test_epub_listing.py tests/test_content_bundle_router_unit.py -v
```

Expected: tests pass.

**Step 5: Run frontend checks**

Run:

```powershell
pnpm --filter @lumoralingo/web run typecheck
pnpm --filter @lumoralingo/mobile run test
```

Expected: pass.

**Step 6: Checkpoint**

If commit approval exists:

```powershell
git add app/models/content/content_schemas.py app/services/content_providers/epub_provider.py app/api/routers/content_interfaces/content_catalog.py app/services/content/content_catalog_service.py tests/test_content_catalog_router_unit.py tests/test_epub_listing.py tests/test_content_bundle_router_unit.py
git commit -m "feat(epub): classify prose and image-heavy units"
```

Otherwise, skip commit.

---

## Milestone 4: Stable Anchors And Frontend Compatibility

### Task 4.1: Add Backend Anchor Tests

**Files:**

- Modify: `tests/test_content_bundle_router_unit.py`
- Modify: `tests/test_epub_blocks.py`

**Step 1: Test block ids**

Expected:

- each block in bundle payload may include `block_id`
- ids are stable for the same source/chapter/block order
- existing `type`, `text`, `sentences`, `image_path` fields remain unchanged

**Step 2: Test sentence anchors**

Expected flattened sentence payload includes optional fields:

```json
{
  "index": 0,
  "text": "...",
  "anchor_id": "...",
  "block_id": "...",
  "block_sentence_index": 0
}
```

Existing assertions for `index` and `text` must still pass.

**Step 3: Run and verify failure**

Run:

```powershell
uv run pytest tests/test_content_bundle_router_unit.py tests/test_epub_blocks.py -v
```

Expected: new anchor tests fail until implementation is added.

### Task 4.2: Add Anchor Fields Additively

**Files:**

- Modify: `app/models/content/content_schemas.py`
- Modify: `app/services/content_providers/epub_provider.py`
- Modify: `app/api/routers/content_interfaces/content_bundle.py`

**Step 1: Add optional fields to `ContentBlock`**

Add fields without removing existing fields:

```python
block_id: Optional[str] = None
anchor_id: Optional[str] = None
page_index: Optional[int] = None
image_width: Optional[int] = None
image_height: Optional[int] = None
```

Use the existing Pydantic style in `app/models/content/content_schemas.py`.

**Step 2: Generate stable block ids**

During bundle construction, assign ids like:

```text
b{block_index}
```

Do not include unstable hashes unless needed. The block id is stable relative to the current unit parse.

**Step 3: Generate sentence anchors**

For each paragraph sentence:

```text
{bundle.id}#b{block_index}:s{block_sentence_index}
```

**Step 4: Add bundle metadata**

Set:

```json
{
  "has_stable_anchors": true,
  "anchor_version": 1
}
```

**Step 5: Run backend tests**

Run:

```powershell
uv run pytest tests/test_content_bundle_router_unit.py tests/test_epub_blocks.py -v
```

Expected: pass.

### Task 4.3: Update Web Types And Preserve Rendering

**Files:**

- Modify: `apps/web/src/components/content/types.ts`
- Modify if needed: `apps/web/src/components/reading/readingNodes.ts`
- Modify if needed: `apps/web/src/components/reading/ReadingVirtualizedRenderer.tsx`

**Step 1: Add optional fields to Web content types**

Add optional fields matching backend additions:

```ts
block_id?: string;
anchor_id?: string;
page_index?: number;
image_width?: number;
image_height?: number;
```

**Step 2: Preserve block id in normalized reading nodes**

If useful, carry `blockId` through `ReadingNode`, but do not change render behavior yet.

**Step 3: Run Web checks**

Run:

```powershell
pnpm --filter @lumoralingo/web run typecheck
pnpm --filter @lumoralingo/web run lint:asset-url
```

Expected: pass.

### Task 4.4: Update Mobile Types/Renderer Compatibility

**Files:**

- Modify: `apps/mobile/src/features/reading/native/normalizeArticleNodes.ts`
- Modify if needed: `apps/mobile/src/features/reading/native/NativeReadingRenderer.tsx`
- Modify if needed: shared API types used by Mobile

**Step 1: Preserve optional block ids in native nodes**

Add optional fields only. Do not change sentence index behavior.

**Step 2: Run Mobile checks**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test
pnpm --filter @lumoralingo/mobile run lint
```

Expected: pass.

**Step 3: Checkpoint**

If commit approval exists:

```powershell
git add app/models/content/content_schemas.py app/services/content_providers/epub_provider.py app/api/routers/content_interfaces/content_bundle.py apps/web/src/components/content/types.ts apps/web/src/components/reading/readingNodes.ts apps/web/src/components/reading/ReadingVirtualizedRenderer.tsx apps/mobile/src/features/reading/native/normalizeArticleNodes.ts apps/mobile/src/features/reading/native/NativeReadingRenderer.tsx tests/test_content_bundle_router_unit.py tests/test_epub_blocks.py
git commit -m "feat(content): add stable anchors to epub bundles"
```

Otherwise, skip commit.

---

## Milestone 5: Typed Progress Locators

### Task 5.1: Decide Locator Storage Shape

**Files:**

- Modify later: `app/models/learning/learning_orm.py`
- Create later: Alembic migration under `alembic/versions/`

**Step 1: Choose storage shape**

Default choice for implementation:

- Add nullable JSON/JSONB column `locator` to `content_progress_cursors`.
- Keep existing `position_seconds`, `duration_seconds`, `track_index`, and `last_mode` unchanged.

Rationale:

- Minimum migration.
- Legacy code keeps working.
- Future page/region progress can fit without another schema change.

**Step 2: Confirm no separate table is needed now**

Do not create a companion table unless implementation discovers query/performance constraints.

### Task 5.2: Write Failing Progress Locator Tests

**Files:**

- Modify: `tests/test_reading_router_unit.py`
- Modify: `tests/test_content_bundle_router_unit.py`

**Step 1: Test reading heartbeat writes locator**

Expected locator shape for EPUB prose:

```json
{
  "kind": "sentence",
  "source_id": "epub:book:0",
  "sentence_index": 4,
  "progress_count": 5,
  "progress_unit": "sentence"
}
```

**Step 2: Test bundle resume returns locator**

Expected bundle metadata contains:

```json
{
  "resume_sentence_index": 4,
  "resume_progress_count": 5,
  "resume_locator": {
    "kind": "sentence",
    "sentence_index": 4
  }
}
```

**Step 3: Run and verify failure**

Run:

```powershell
uv run pytest tests/test_reading_router_unit.py tests/test_content_bundle_router_unit.py -v
```

Expected: new locator tests fail until schema/service changes are implemented.

### Task 5.3: Add Database Column And Migration

**Files:**

- Modify: `app/models/learning/learning_orm.py`
- Create: `alembic/versions/<revision>_add_content_progress_locator.py`

**Step 1: Add ORM field**

Add a nullable JSON field named `locator` to `ContentProgressCursor`.

Use the project's existing JSON/JSONB style. If existing models use SQLAlchemy `JSON`, follow that unless PostgreSQL JSONB is already standard in nearby migrations.

**Step 2: Add Alembic migration**

Migration should:

- add nullable column `locator`
- use JSONB for PostgreSQL if consistent with project conventions
- not backfill existing rows in this task

**Step 3: Run migration import check**

Run:

```powershell
uv run python -c "from app.models.learning.learning_orm import ContentProgressCursor; print(hasattr(ContentProgressCursor, 'locator'))"
```

Expected: prints `True`.

### Task 5.4: Write Locator In Progress Service/Routes

**Files:**

- Modify: `app/services/learning/progress_cursor_service.py`
- Modify: `app/api/routers/content_interfaces/reading.py`
- Modify if needed: `app/services/learning/sentence_study_recording_service.py`

**Step 1: Add helper to build sentence locator**

Add a small helper near progress cursor write logic:

```python
def build_sentence_progress_locator(source_id: str, sentence_index: int, total_sentences: int | None = None) -> dict[str, Any]:
    return {
        "kind": "sentence",
        "source_id": source_id,
        "sentence_index": max(sentence_index, 0),
        "progress_count": max(sentence_index + 1, 0),
        "total_sentences": total_sentences,
        "progress_unit": "sentence",
    }
```

Place the helper in the most appropriate existing service module, not in router-only code if sentence-study also needs it.

**Step 2: Write locator on reading start/heartbeat/end**

Continue writing legacy numeric fields exactly as before.

Also write `locator` on cursor upsert/update.

**Step 3: Write locator on sentence-study progress**

If `sentence_study_recording_service.py` updates EPUB `ContentProgressCursor`, add the same locator shape there.

**Step 4: Run tests**

Run:

```powershell
uv run pytest tests/test_reading_router_unit.py -v
```

Expected: pass.

### Task 5.5: Return Resume Locator In Bundle Metadata

**Files:**

- Modify: `app/services/content/content_bundle_overlay_service.py`
- Modify: `app/api/routers/content_interfaces/content_bundle.py` if serialization changes are needed
- Test: `tests/test_content_bundle_router_unit.py`

**Step 1: Extend resume overlay metadata**

Return:

```python
{
    "resume_sentence_index": ...,
    "resume_progress_count": ...,
    "resume_locator": cursor.locator,
}
```

If `cursor.locator` is missing, preserve current fallback from `position_seconds`.

**Step 2: Run bundle tests**

Run:

```powershell
uv run pytest tests/test_content_bundle_router_unit.py -v
```

Expected: pass.

**Step 3: Run progress tests together**

Run:

```powershell
uv run pytest tests/test_reading_router_unit.py tests/test_content_bundle_router_unit.py -v
```

Expected: pass.

**Step 4: Checkpoint**

If commit approval exists:

```powershell
git add app/models/learning/learning_orm.py alembic/versions app/services/learning/progress_cursor_service.py app/api/routers/content_interfaces/reading.py app/services/learning/sentence_study_recording_service.py app/services/content/content_bundle_overlay_service.py app/api/routers/content_interfaces/content_bundle.py tests/test_reading_router_unit.py tests/test_content_bundle_router_unit.py
git commit -m "feat(progress): add typed content progress locators"
```

Otherwise, skip commit.

---

## Milestone 6: Foundation Verification And Documentation Update

### Task 6.1: Run Focused Backend Suite

**Files:**

- No edits unless failures require fixes.

**Step 1: Run focused backend tests**

Run:

```powershell
uv run pytest tests/test_epub_provider_helpers.py tests/test_epub_blocks.py tests/test_epub_listing.py tests/test_content_catalog_router_unit.py tests/test_content_bundle_router_unit.py tests/test_reading_router_unit.py -v
```

Expected: pass.

**Step 2: If failures occur**

Fix failures before continuing. Do not broaden verification until focused suite passes.

### Task 6.2: Run Web/Mobile Compatibility Checks

**Files:**

- No edits unless failures require fixes.

**Step 1: Run Web checks**

Run:

```powershell
pnpm --filter @lumoralingo/web run typecheck
pnpm --filter @lumoralingo/web run lint:asset-url
```

Expected: pass.

**Step 2: Run Mobile checks**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test
pnpm --filter @lumoralingo/mobile run lint
```

Expected: pass.

### Task 6.3: Run Broader Backend Tests If Time Allows

**Files:**

- No edits unless failures require fixes.

**Step 1: Run broader tests**

Run:

```powershell
uv run pytest tests -v
```

Expected: pass, or unrelated existing failures documented with evidence.

If this command is too slow for the implementation session, state that it was not run and list the focused commands that were run.

### Task 6.4: Update Stable Documentation

**Files:**

- Modify if stable and approved: `AGENTS.md`
- Modify: `docs/plans/2026-04-30-pre-public-content-processing-architecture.md`
- Modify: `docs/plans/2026-04-30-pre-public-content-processing-implementation.md`

**Step 1: Update architecture document status**

Add a short implementation status note only after code changes are verified.

**Step 2: Update AGENTS only for stable memory**

Do this only if implementation creates durable rules, such as:

- EPUB parsing is spine-first.
- EPUB asset serving uses manifest-backed lazy resource reads.
- EPUB progress writes typed locators while preserving legacy sentence fields.

Do not add transient task progress to `AGENTS.md`.

**Step 3: Verify docs can be found**

Use Read/Glob or normal editor inspection. No test command required for docs-only changes.

### Task 6.5: Final Implementation Summary

**Files:**

- No edits.

**Step 1: Collect verification evidence**

List exact commands run and pass/fail outcomes.

**Step 2: Summarize changed contracts**

Include:

- endpoints preserved
- added optional fields
- migration added
- frontend/mobile compatibility status
- known follow-up tasks

**Step 3: Checkpoint**

If commit approval exists and all checks pass:

```powershell
git status --short
git add <verified files only>
git commit -m "refactor(epub): add manifest-backed content foundation"
```

Otherwise, do not commit.

---

## Follow-Up Plans Not Included In This Implementation

The following are intentionally out of scope for this foundation implementation and should each get their own implementation plan:

### MOBI/AZW Conversion Fallback

Do after EPUB foundation is stable.

Required future topics:

- conversion job service
- Calibre/ebook-convert availability checks
- original/derived artifact records
- conversion failure UI/API
- source subscription download integration

### Local Comic/CBX Foundation

Do after `PageRef` and asset serving are stable.

Required future topics:

- ZIP/CBZ first support
- RAR/7Z dependency decision
- archive entry sorting and junk filtering
- page count/page bytes APIs
- basic Web/Mobile page reader

### OCR/PageAnalysis

Do after page content has stable ids.

Required future topics:

- page hash
- analyzer versioning
- object detection job queue
- OCR result schema
- translation/TTS linkage
- overlay renderer

### Online Comic Sources

Do after local page model and access/cache policy are stable.

Required future topics:

- server-side source execution
- source sandbox policy
- headers/cookies/rate limits
- remote page proxy/cache
- download-to-library flow

---

## Definition Of Done For This Plan

This implementation is complete only when all are true:

- EPUB package parsing is spine-first for valid EPUBs.
- Existing EPUB endpoints still return backward-compatible payloads.
- `/api/content/asset` still works with backend-origin/token fallback and now resolves manifest paths safely.
- Image-heavy EPUB units are not silently dropped solely due to low text length.
- Prose EPUB sentence indexes still drive current Reading/Sentence Study behavior.
- Bundle payloads include optional stable anchor metadata without breaking Web/Mobile.
- Reading progress still writes legacy sentence progress and also writes typed locator metadata.
- Focused backend tests pass.
- Web typecheck and asset URL guard pass.
- Mobile test and lint scripts pass, or any pre-existing unrelated failures are documented before edits.
- License constraints are followed: no GPL/AGPL/MPL code copied.

---

## Quick Execution Checklist

1. Run baseline tests.
2. Add EPUB fixture helper.
3. Write package parser tests.
4. Implement EPUB package parser.
5. Wire spine order into `EpubProvider`.
6. Write asset path tests.
7. Implement lazy manifest-backed asset service.
8. Preserve `/api/content/asset` contract.
9. Write content profile tests.
10. Add unit `content_profile` and `progress_unit` metadata.
11. Allow image-heavy EPUB units in catalog/units.
12. Add stable block/sentence anchors.
13. Update Web/Mobile optional types only.
14. Add `ContentProgressCursor.locator` migration.
15. Write locator on reading and sentence-study progress.
16. Return `resume_locator` in bundle metadata.
17. Run focused backend suite.
18. Run Web checks.
19. Run Mobile checks.
20. Update docs and stable memory only after verification.
