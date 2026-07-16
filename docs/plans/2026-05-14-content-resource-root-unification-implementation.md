# Content Resource Root Unification Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Replace scattered content path environment variables with one `CONTENT_ROOT` and a backend-owned content resource layout.

**Architecture:** Add a typed content resource path registry that derives all content library, download, cache, and staging paths from `Settings.CONTENT_ROOT`. Update providers and source subscription services to use the registry instead of reading format-specific settings. Since the product has not shipped, remove legacy content path settings rather than preserving backward compatibility.

**Tech Stack:** Python `pathlib`/dataclasses/Pydantic settings, FastAPI service layer, existing EPUB/comic/audiobook/podcast providers, Electron desktop env injection, Docker Compose env, pytest, pnpm desktop test.

---

## Constraints And Repo Policy

- Do not use subagents.
- Do not use git worktrees.
- Do not commit unless the user explicitly asks for a commit.
- No backward compatibility for old content path env vars is required.
- Use TDD: write/update tests first, run to see failure, then implement.
- Keep dictionary runtime path configuration out of this change.

## Canonical Target Layout

```text
CONTENT_ROOT/
├── library/
│   ├── books/
│   ├── comics/
│   └── audiobooks/
├── downloads/
│   ├── reading/
│   └── podcasts/
├── cache/
│   ├── converted-epub/
│   ├── covers/
│   └── manifests/
└── staging/
    └── transcription/
```

## Task 1: Collapse Settings To `CONTENT_ROOT`

**Files:**
- Modify: `app/config.py:26-39`, `app/config.py:262-360`
- Modify: `tests/test_core_db_main_config_unit.py`
- Modify: `tests/test_comic_schemas_unit.py`

**Step 1: Write failing settings tests**

In `tests/test_core_db_main_config_unit.py`, replace old conversion-dir tests with tests like:

```python
def test_content_root_defaults_under_user_home(tmp_path):
    settings = Settings(USER_HOME=tmp_path / "home", CONTENT_ROOT="")

    assert settings.content_root == tmp_path / "home" / "content"
    assert settings.content_root.exists()


def test_content_root_override(tmp_path):
    settings = Settings(
        USER_HOME=tmp_path / "home",
        CONTENT_ROOT=str(tmp_path / "content-root"),
    )

    assert settings.content_root == tmp_path / "content-root"
    assert settings.content_root.exists()
```

In `tests/test_comic_schemas_unit.py`, remove assertions for `comic_library_dir` and `local_comic_library_dir`; these will move to the resource path registry tests in Task 2.

**Step 2: Run tests to verify failure**

Run:

```powershell
uv run pytest tests/test_core_db_main_config_unit.py tests/test_comic_schemas_unit.py -v
```

Expected: FAIL because `CONTENT_ROOT` and `content_root` do not exist yet, and old comic path properties still exist/are being removed.

**Step 3: Implement minimal settings change**

In `app/config.py`:

- Add `CONTENT_ROOT: str = ""`.
- Keep `USER_HOME`.
- Keep `EBOOK_CONVERT_BINARY` and `EBOOK_CONVERT_TIMEOUT_SECONDS`.
- Remove these fields and properties:
  - `CONTENT_DOWNLOAD_DIR`
  - `EPUB_LIBRARY_DIR`
  - `COMIC_LIBRARY_DIR`
  - `LOCAL_RESOURCES_DIR`
  - `LOCAL_EPUB_LIBRARY_DIR`
  - `LOCAL_COMIC_LIBRARY_DIR`
  - `LOCAL_AUDIOBOOK_LIBRARY_DIR`
  - `LOCAL_CONVERTED_EPUB_DIR`
  - `content_download_dir`
  - `epub_library_dir`
  - `comic_library_dir`
  - `local_resources_dir`
  - `local_epub_library_dir`
  - `local_comic_library_dir`
  - `local_audiobook_library_dir`
  - `local_converted_epub_dir`
- Add:

```python
@property
def content_root(self) -> Path:
    raw = self.CONTENT_ROOT.strip()
    if raw:
        path = Path(raw).expanduser()
    else:
        path = self.home_dir / "content"
    path.mkdir(parents=True, exist_ok=True)
    return path
```

Do not update provider/service call sites in this task; they will fail until later tasks.

**Step 4: Run focused tests**

Run:

```powershell
uv run pytest tests/test_core_db_main_config_unit.py -v
```

Expected: PASS for config tests.

**Step 5: Checkpoint**

Run:

```powershell
git diff -- app/config.py tests/test_core_db_main_config_unit.py tests/test_comic_schemas_unit.py
```

Expected: settings expose only `CONTENT_ROOT` for content paths. Do not commit.

## Task 2: Add Content Resource Path Registry

**Files:**
- Create: `app/services/content/resource_paths.py`
- Create: `tests/test_content_resource_paths_unit.py`

**Step 1: Write failing registry tests**

Create `tests/test_content_resource_paths_unit.py`:

```python
from app.services.content.resource_paths import ContentResourcePaths


def test_content_resource_paths_derive_canonical_layout(tmp_path):
    paths = ContentResourcePaths.from_root(tmp_path / "content")

    assert paths.root == tmp_path / "content"
    assert paths.local_books == tmp_path / "content" / "library" / "books"
    assert paths.local_comics == tmp_path / "content" / "library" / "comics"
    assert paths.local_audiobooks == tmp_path / "content" / "library" / "audiobooks"
    assert paths.downloaded_reading == tmp_path / "content" / "downloads" / "reading"
    assert paths.downloaded_podcasts == tmp_path / "content" / "downloads" / "podcasts"
    assert paths.converted_epub_cache == tmp_path / "content" / "cache" / "converted-epub"
    assert paths.cover_cache == tmp_path / "content" / "cache" / "covers"
    assert paths.manifest_cache == tmp_path / "content" / "cache" / "manifests"
    assert paths.transcription_staging == tmp_path / "content" / "staging" / "transcription"


def test_content_resource_paths_create_directories(tmp_path):
    paths = ContentResourcePaths.from_root(tmp_path / "content")

    for path in paths.all_dirs():
        assert path.exists()
        assert path.is_dir()
```

**Step 2: Run test to verify failure**

Run:

```powershell
uv run pytest tests/test_content_resource_paths_unit.py -v
```

Expected: FAIL because `app.services.content.resource_paths` does not exist.

**Step 3: Implement registry**

Create `app/services/content/resource_paths.py`:

```python
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from app.config import settings


@dataclass(frozen=True)
class ContentResourcePaths:
    root: Path
    local_books: Path
    local_comics: Path
    local_audiobooks: Path
    downloaded_reading: Path
    downloaded_podcasts: Path
    converted_epub_cache: Path
    cover_cache: Path
    manifest_cache: Path
    transcription_staging: Path

    @classmethod
    def from_root(cls, root: Path | str) -> "ContentResourcePaths":
        root_path = Path(root).expanduser()
        paths = cls(
            root=root_path,
            local_books=root_path / "library" / "books",
            local_comics=root_path / "library" / "comics",
            local_audiobooks=root_path / "library" / "audiobooks",
            downloaded_reading=root_path / "downloads" / "reading",
            downloaded_podcasts=root_path / "downloads" / "podcasts",
            converted_epub_cache=root_path / "cache" / "converted-epub",
            cover_cache=root_path / "cache" / "covers",
            manifest_cache=root_path / "cache" / "manifests",
            transcription_staging=root_path / "staging" / "transcription",
        )
        for path in paths.all_dirs():
            path.mkdir(parents=True, exist_ok=True)
        return paths

    def all_dirs(self) -> tuple[Path, ...]:
        return (
            self.root,
            self.local_books,
            self.local_comics,
            self.local_audiobooks,
            self.downloaded_reading,
            self.downloaded_podcasts,
            self.converted_epub_cache,
            self.cover_cache,
            self.manifest_cache,
            self.transcription_staging,
        )


content_paths = ContentResourcePaths.from_root(settings.content_root)
```

**Step 4: Run test**

Run:

```powershell
uv run pytest tests/test_content_resource_paths_unit.py -v
```

Expected: PASS.

**Step 5: Checkpoint**

Run:

```powershell
git diff -- app/services/content/resource_paths.py tests/test_content_resource_paths_unit.py
```

Expected: only registry and tests changed. Do not commit.

## Task 3: Simplify Desktop Managed Backend Env

**Files:**
- Modify: `apps/desktop/src/main/managedBackendEnv.ts`
- Modify: `apps/desktop/scripts/managed-backend-env.test.mjs`

**Step 1: Write failing desktop env test**

Update `apps/desktop/scripts/managed-backend-env.test.mjs` to assert:

```js
assert.equal(env.CONTENT_ROOT, root);
assert.equal(env.CONTENT_DOWNLOAD_DIR, undefined);
assert.equal(env.LOCAL_RESOURCES_DIR, undefined);
assert.equal(env.LOCAL_EPUB_LIBRARY_DIR, undefined);
assert.equal(env.LOCAL_COMIC_LIBRARY_DIR, undefined);
assert.equal(env.LOCAL_AUDIOBOOK_LIBRARY_DIR, undefined);
assert.equal(env.LOCAL_CONVERTED_EPUB_DIR, undefined);
```

For the blank-root case, pass `{ CONTENT_ROOT: "from-parent" }` and assert it remains unchanged.

**Step 2: Run test to verify failure**

Run:

```powershell
pnpm --filter @lumoralingo/desktop run test:managed-env
```

Expected: FAIL because the builder still sets legacy env vars.

**Step 3: Implement env injection**

In `buildManagedBackendContentEnv`, remove `join` import and set only:

```ts
env.CONTENT_ROOT = normalizedDir;
```

**Step 4: Run test**

Run:

```powershell
pnpm --filter @lumoralingo/desktop run test:managed-env
```

Expected: PASS.

**Step 5: Checkpoint**

Run:

```powershell
git diff -- apps/desktop/src/main/managedBackendEnv.ts apps/desktop/scripts/managed-backend-env.test.mjs
```

Expected: desktop injects only `CONTENT_ROOT`. Do not commit.

## Task 4: Update EPUB And Local Book Materialization Paths

**Files:**
- Modify: `app/services/content_providers/epub_provider.py:190-276`
- Modify: `app/services/content/book_conversion_service.py`
- Modify: `app/services/content/source_subscription_refresh.py:60-320`
- Modify: `app/services/content/source_subscription_service.py:900-940`
- Modify: `tests/test_epub_provider_helpers.py`
- Modify: `tests/test_book_conversion_service_unit.py`
- Modify: `tests/test_source_shelf_router_unit.py`

**Step 1: Write/update failing EPUB path tests**

In `tests/test_epub_provider_helpers.py`, update provider setup to use:

```python
provider.EPUB_DIR = tmp_path / "content" / "downloads" / "reading"
provider.LOCAL_CACHE_EPUB_DIR = tmp_path / "content" / "cache" / "converted-epub"
```

Remove `provider.LOCAL_EPUB_DIR` usage and remove tests that depend on `local/` scoped filenames. Add/assert:

```python
def test_epub_provider_does_not_list_user_library_books(tmp_path):
    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path / "content" / "downloads" / "reading"
    provider.LOCAL_CACHE_EPUB_DIR = tmp_path / "content" / "cache" / "converted-epub"
    local_book = tmp_path / "content" / "library" / "books" / "book.epub"
    local_book.parent.mkdir(parents=True, exist_ok=True)
    local_book.write_bytes(b"epub")

    assert provider.list_books() == []
```

**Step 2: Run tests to verify failure**

Run:

```powershell
uv run pytest tests/test_epub_provider_helpers.py tests/test_book_conversion_service_unit.py tests/test_source_shelf_router_unit.py::test_open_local_epub_item_does_not_require_download -v
```

Expected: FAIL because code still references `settings.local_epub_library_dir` and `LOCAL_EPUB_DIR`.

**Step 3: Implement EPUB provider registry paths**

In `app/services/content_providers/epub_provider.py`:

- Import `content_paths`.
- Set `self.EPUB_DIR = content_paths.downloaded_reading`.
- Set `self.LOCAL_CACHE_EPUB_DIR = content_paths.converted_epub_cache`.
- Remove `self.LOCAL_EPUB_DIR`.
- `_iter_epub_roots()` returns only `(EPUB_DIR, "")` and `(LOCAL_CACHE_EPUB_DIR, "local-cache/")` when distinct.
- `_resolve_scoped_filepath()` supports only default and `local-cache/` scopes.
- `list_books()` root selection supports only those two roots.
- `_get_cached_epub()` no longer needs the `local/` fallback.

**Step 4: Implement local book materialization paths**

In `app/services/content/source_subscription_refresh.py`:

- Import `content_paths`.
- Scan `content_paths.local_books` instead of `settings.local_resources_dir`.
- Remove `_local_epub_filename`; local library EPUBs should materialize to `local-cache/` like MOBI/AZW3.
- Store `filename=None` until open-time materialization succeeds.

In `app/services/content/source_subscription_service.py`:

- Pass `local_epub_dir=content_paths.downloaded_reading` to `ensure_local_book_epub` so user-library EPUBs copy into cache.
- Pass `converted_epub_dir=content_paths.converted_epub_cache`.
- Keep `is_local_epub_filename()` scoped to `local-cache/` only, unless a default downloaded reading filename is explicitly allowed by download records.

**Step 5: Run focused tests**

Run:

```powershell
uv run pytest tests/test_epub_provider_helpers.py tests/test_book_conversion_service_unit.py tests/test_source_shelf_router_unit.py -v
```

Expected: PASS.

**Step 6: Checkpoint**

Run:

```powershell
git diff -- app/services/content_providers/epub_provider.py app/services/content/book_conversion_service.py app/services/content/source_subscription_refresh.py app/services/content/source_subscription_service.py tests/test_epub_provider_helpers.py tests/test_book_conversion_service_unit.py tests/test_source_shelf_router_unit.py
```

Expected: EPUB and local book code use the registry. Do not commit.

## Task 5: Update Comic, Audiobook, Podcast, And Download Paths

**Files:**
- Modify: `app/services/content_providers/comic/library_repository.py:16-24`
- Modify: `app/services/content_providers/audiobook_provider.py:58-60`
- Modify: `app/services/content/source_subscription_downloads.py:146-171`
- Modify: `app/api/routers/content_interfaces/podcast_common.py:100-106`
- Modify: `tests/test_comic_schemas_unit.py`
- Modify: `tests/test_source_downloads_router_unit.py`
- Modify: `tests/test_podcast_common_unit.py`
- Modify: `tests/test_podcast_proxy.py`

**Step 1: Write/update failing path tests**

In `tests/test_comic_schemas_unit.py`, replace old settings tests with registry/provider tests:

```python
from app.services.content.resource_paths import ContentResourcePaths
from app.services.content_providers.comic.library_repository import ComicLibraryRepository


def test_comic_repository_defaults_to_content_local_comics(monkeypatch, tmp_path):
    paths = ContentResourcePaths.from_root(tmp_path / "content")
    monkeypatch.setattr(
        "app.services.content_providers.comic.library_repository.content_paths",
        paths,
    )

    repo = ComicLibraryRepository()

    assert repo.local_dir == paths.local_comics
```

Update `tests/test_source_downloads_router_unit.py` expected download root from `settings.content_download_dir` to `content_paths.downloaded_reading` or `content_paths.downloaded_podcasts` as appropriate.

**Step 2: Run tests to verify failure**

Run:

```powershell
uv run pytest tests/test_comic_schemas_unit.py tests/test_source_downloads_router_unit.py tests/test_podcast_common_unit.py tests/test_podcast_proxy.py -v
```

Expected: FAIL because services still read old settings properties.

**Step 3: Implement provider/service path changes**

In `ComicLibraryRepository`:

- Import `content_paths`.
- Default `main_dir` and `local_dir` to `content_paths.local_comics`.
- Remove the remote/local split unless needed by tests; both default roots should not duplicate. The simplest clean model is one comic local library root.

In `AudiobookProvider.__init__`:

```python
self.AUDIOBOOK_DIR = content_paths.local_audiobooks
```

In `source_subscription_downloads._resolve_download_path`:

- Book downloads write under `content_paths.downloaded_reading`.
- Podcast downloads write under `content_paths.downloaded_podcasts / user_id`.

In `podcast_common.py`, use `content_paths.downloaded_podcasts` for proxy/cache storage.

**Step 4: Run focused tests**

Run:

```powershell
uv run pytest tests/test_comic_schemas_unit.py tests/test_source_downloads_router_unit.py tests/test_podcast_common_unit.py tests/test_podcast_proxy.py -v
```

Expected: PASS.

**Step 5: Checkpoint**

Run:

```powershell
git diff -- app/services/content_providers/comic/library_repository.py app/services/content_providers/audiobook_provider.py app/services/content/source_subscription_downloads.py app/api/routers/content_interfaces/podcast_common.py tests/test_comic_schemas_unit.py tests/test_source_downloads_router_unit.py tests/test_podcast_common_unit.py tests/test_podcast_proxy.py
```

Expected: remaining content path reads use the registry. Do not commit.

## Task 6: Remove Legacy Content Path References From Codebase

**Files:**
- Modify any remaining code/tests found by grep.

**Step 1: Search for legacy identifiers**

Run:

```powershell
rg "CONTENT_DOWNLOAD_DIR|EPUB_LIBRARY_DIR|COMIC_LIBRARY_DIR|LOCAL_RESOURCES_DIR|LOCAL_EPUB_LIBRARY_DIR|LOCAL_COMIC_LIBRARY_DIR|LOCAL_AUDIOBOOK_LIBRARY_DIR|LOCAL_CONVERTED_EPUB_DIR|content_download_dir|epub_library_dir|comic_library_dir|local_resources_dir|local_epub_library_dir|local_comic_library_dir|local_audiobook_library_dir|local_converted_epub_dir" app tests apps/desktop deploy .env.example README.md AGENTS.md docs/playbooks
```

Expected: matches remain in docs/plans historical files only. Any app/test/deploy/current-doc match should be removed or rewritten.

**Step 2: Update remaining references**

Use `content_paths` in code and `CONTENT_ROOT` in current docs/config examples.

Do not edit `CLAUDE.md` or `GEMINI.md` directly unless the user asks for generated agent copies.

**Step 3: Run grep again**

Run the same `rg` command.

Expected: only historical `docs/plans/**` references remain.

**Step 4: Checkpoint**

Run:

```powershell
git diff --stat
```

Expected: changes limited to planned content-resource path unification. Do not commit.

## Task 7: Update Deployment And Documentation

**Files:**
- Modify: `deploy/self-host/compose.yml`
- Modify: `deploy/self-host/.env.example`
- Modify: `.env.example`
- Modify: `README.md`
- Modify: `docs/playbooks/content-source-subscriptions-v1.md`
- Modify: `docs/playbooks/self-host-release.md`
- Modify: `AGENTS.md`

**Step 1: Update deploy config**

In `deploy/self-host/compose.yml`, replace content path envs with:

```yaml
CONTENT_ROOT: ${CONTENT_ROOT:-/var/lib/lumoralingo/content}
```

In `deploy/self-host/.env.example`, replace the local content directory block with:

```env
# Root for all app-managed and local content resources.
CONTENT_ROOT=
```

**Step 2: Update current docs**

Update current docs to say:

- One public content root is `CONTENT_ROOT`.
- Backend derives `library/`, `downloads/`, `cache/`, and `staging/` under it.
- Desktop injects only `CONTENT_ROOT`.
- Built-in local Reading scans `CONTENT_ROOT/library/books`.
- Comics scan `CONTENT_ROOT/library/comics`.
- Audiobooks scan `CONTENT_ROOT/library/audiobooks`.
- Converted EPUBs live under `CONTENT_ROOT/cache/converted-epub`.

**Step 3: Review docs diff**

Run:

```powershell
git diff -- deploy/self-host/compose.yml deploy/self-host/.env.example .env.example README.md docs/playbooks/content-source-subscriptions-v1.md docs/playbooks/self-host-release.md AGENTS.md
```

Expected: docs describe durable architecture, not temporary implementation notes. Do not commit.

## Task 8: Full Verification

**Files:**
- No edits unless failures reveal bugs.

**Step 1: Run focused backend path tests**

Run:

```powershell
uv run pytest tests/test_core_db_main_config_unit.py tests/test_content_resource_paths_unit.py tests/test_comic_schemas_unit.py tests/test_epub_provider_helpers.py tests/test_book_conversion_service_unit.py tests/test_source_shelf_router_unit.py tests/test_source_downloads_router_unit.py tests/test_podcast_common_unit.py tests/test_podcast_proxy.py -v
```

Expected: PASS.

**Step 2: Run desktop env test**

Run:

```powershell
pnpm --filter @lumoralingo/desktop run test:managed-env
```

Expected: PASS.

**Step 3: Run source subscription tests**

Run:

```powershell
uv run pytest tests/test_source_subscriptions_router_unit.py tests/test_source_shelf_router_unit.py tests/test_source_downloads_router_unit.py -v
```

Expected: PASS.

**Step 4: Run broader backend unit slice**

Run:

```powershell
uv run pytest tests --ignore=tests/e2e -v
```

Expected: PASS, or document unrelated pre-existing failures with exact failing tests.

**Step 5: Run whitespace check**

Run:

```powershell
git diff --check
```

Expected: no whitespace errors.

**Step 6: Final diff review**

Run:

```powershell
git diff --stat
git status --short
```

Expected: changes limited to resource-path settings, registry, providers/services, tests, desktop env, deploy/docs. Do not commit unless explicitly requested.
