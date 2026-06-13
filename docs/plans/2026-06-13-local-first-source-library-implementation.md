# Local-First Source Library Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Convert Source Library to local-first and provide an idempotent production-safe migration for completed remote EPUB downloads.

**Architecture:** Keep Alembic schema unchanged. Add a backend operational migration service plus CLI script to copy completed remote reading downloads into `CONTENT_ROOT/library/books`, rebuild the existing local reading index, and optionally disable migrated remote reading subscriptions. Update the web Library view to show only built-in local sources.

**Tech Stack:** FastAPI service layer, SQLAlchemy 2.0 async, existing content resource path helpers, React/Vite, Vitest, pytest.

---

### Task 1: Migration Candidate Service Tests

**Files:**
- Create: `tests/test_remote_downloads_to_local_library_migration_unit.py`
- Read: `app/models/content/content_orm.py`
- Read: `app/services/content/core/resource_paths.py`

**Step 1: Write failing tests**

Add pytest cases for the future migration service:

```python
import pytest

from app.services.content.reading.remote_download_local_library_migration import (
    collect_remote_reading_download_candidates,
)


@pytest.mark.asyncio
async def test_collects_completed_remote_reading_downloads(db_session, tmp_path):
    # Arrange one remote reading ContentSource, SourceItem, UserSourceSubscription,
    # and completed DownloadRecord with a real EPUB file path.
    # Also arrange one builtin local source item and one incomplete remote download.
    # Act: collect candidates for all users.
    # Assert: only the completed non-builtin remote reading download is returned.
    ...


@pytest.mark.asyncio
async def test_collect_candidates_can_scope_to_user(db_session, tmp_path):
    # Arrange two users with completed remote reading downloads.
    # Act with user_id for one user.
    # Assert only that user's candidate is returned.
    ...
```

Use existing ORM classes through `app.models.orm` or `source_subscription_service` imports. Keep fixtures minimal: only columns required by constraints and selection logic.

**Step 2: Run tests to verify failure**

Run:

```powershell
uv run pytest tests/test_remote_downloads_to_local_library_migration_unit.py -v
```

Expected: import failure because the migration module does not exist.

### Task 2: Candidate Collection Implementation

**Files:**
- Create: `app/services/content/reading/remote_download_local_library_migration.py`
- Test: `tests/test_remote_downloads_to_local_library_migration_unit.py`

**Step 1: Implement minimal dataclass and query**

Create a service module with:

```python
from dataclasses import dataclass
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.orm import ContentSource, DownloadRecord, SourceItem, UserSourceSubscription


BUILTIN_READING_SOURCE_ID = "builtin:reading:local"


@dataclass(frozen=True)
class RemoteReadingDownloadCandidate:
    user_id: str
    subscription_id: int | None
    source_db_id: int
    source_id: str
    source_title: str
    item_db_id: int
    item_id: str
    item_title: str
    local_path: Path
    total_bytes: int | None


async def collect_remote_reading_download_candidates(
    db: AsyncSession,
    *,
    user_id: str | None = None,
) -> list[RemoteReadingDownloadCandidate]:
    ...
```

Selection rules:

- Completed `DownloadRecord` rows only.
- `storage_backend == "server_fs"`.
- `DownloadRecord.local_path` must be a non-empty string.
- Join `SourceItem` and `ContentSource`.
- `ContentSource.source_type == "reading"`.
- `ContentSource.source_id != BUILTIN_READING_SOURCE_ID`.
- `SourceItem.item_type == "book"`.
- Left-join `UserSourceSubscription` for the same user/source to expose `subscription_id` when present.

**Step 2: Run tests**

Run:

```powershell
uv run pytest tests/test_remote_downloads_to_local_library_migration_unit.py -v
```

Expected: candidate tests pass.

### Task 3: Destination Planning And Copy Tests

**Files:**
- Modify: `tests/test_remote_downloads_to_local_library_migration_unit.py`
- Modify: `app/services/content/reading/remote_download_local_library_migration.py`

**Step 1: Add failing tests for dry-run planning**

Cover:

- Missing source file becomes skipped with reason `missing_source_file`.
- Existing destination with same size is skipped as `already_imported`.
- Existing destination with different size chooses a suffixed filename.
- Generated destination stays under a supplied local books root.

**Step 2: Implement planning helpers**

Add dataclasses:

```python
@dataclass(frozen=True)
class RemoteDownloadImportPlan:
    candidate: RemoteReadingDownloadCandidate
    destination_path: Path | None
    action: str
    reason: str | None = None


@dataclass(frozen=True)
class RemoteDownloadMigrationSummary:
    scanned: int = 0
    planned: int = 0
    copied: int = 0
    skipped: int = 0
    disabled_subscriptions: int = 0
    errors: list[str] = None
```

Implement a safe path planner that writes into:

```text
<local_books_root>/Imported/<safe-source-title>/<safe-item-title-or-id>.epub
```

Use ASCII-safe filename normalization and prevent absolute/path traversal issues.

**Step 3: Run tests**

Run:

```powershell
uv run pytest tests/test_remote_downloads_to_local_library_migration_unit.py -v
```

Expected: planning tests pass.

### Task 4: Apply Mode And Subscription Disable Tests

**Files:**
- Modify: `tests/test_remote_downloads_to_local_library_migration_unit.py`
- Modify: `app/services/content/reading/remote_download_local_library_migration.py`

**Step 1: Add failing tests**

Cover:

- `dry_run=True` does not copy files and does not change subscriptions.
- `dry_run=False` copies file content.
- Re-running apply is idempotent.
- `disable_remote_reading_subscriptions=True` disables only remote reading subscriptions after apply.
- Built-in local subscriptions remain active.

**Step 2: Implement apply function**

Add:

```python
async def migrate_remote_downloads_to_local_library(
    db: AsyncSession,
    *,
    local_books_root: Path,
    user_id: str | None = None,
    dry_run: bool = True,
    disable_remote_reading_subscriptions: bool = False,
) -> RemoteDownloadMigrationSummary:
    ...
```

Implementation rules:

- Copy with `shutil.copy2` only in apply mode.
- Create destination directories as needed.
- Never delete original files.
- Disable subscriptions only when `dry_run=False` and the flag is true.
- Commit once at the end when DB state changes; rollback on hard exception.

**Step 3: Run unit tests**

Run:

```powershell
uv run pytest tests/test_remote_downloads_to_local_library_migration_unit.py -v
```

Expected: all migration service tests pass.

### Task 5: CLI Script

**Files:**
- Create: `scripts/migrate_remote_downloads_to_local_library.py`
- Modify: `tests/test_remote_downloads_to_local_library_migration_unit.py` if CLI parsing is tested directly.

**Step 1: Add script**

The script should:

- Insert repo root into `sys.path`, following `scripts/migrate_local_book_cache_names.py`.
- Accept exactly one of `--dry-run` or `--apply`; default to dry-run if keeping backwards-compatible safety is preferred.
- Accept optional `--user-id`.
- Accept `--disable-remote-reading-subscriptions`.
- Open `AsyncSessionLocal`.
- Call `migrate_remote_downloads_to_local_library(..., local_books_root=content_paths.local_books, ...)`.
- Print JSON with `schema_version`, counts, skipped reasons, and copied paths.
- Exit non-zero on hard errors.

**Step 2: Smoke dry-run command**

Run:

```powershell
uv run python scripts/migrate_remote_downloads_to_local_library.py --dry-run
```

Expected: JSON output, no file changes required.

### Task 6: Web Local-Only Library Visibility

**Files:**
- Modify: `apps/web/src/views/sourceSubscriptions/localSourceVisibility.ts`
- Modify: `apps/web/src/views/sourceSubscriptions/localSourceVisibility.test.ts`
- Modify: `apps/web/src/views/SourceSubscriptionsView.tsx`

**Step 1: Update tests first**

Change visibility tests so non-builtin subscriptions are excluded from Library:

```ts
it("hides non-builtin subscriptions from the local-first library", () => {
  expect(
    shouldIncludeSubscriptionInLibrary({
      sourceId: "reading:remote-fixture",
      localShelfItemCount: 4,
      isDesktopRuntime: false,
      backendOverrideEnabled: false,
    }),
  ).toBe(false);
});
```

Add coverage that builtin local sources are visible, including empty sources if the chosen UX is to expose local library entry points.

**Step 2: Run failing frontend test**

Run:

```powershell
pnpm --filter @lumoralingo/web test -- src/views/sourceSubscriptions/localSourceVisibility.test.ts
```

Expected: failure because non-builtin sources are currently visible.

**Step 3: Implement local-only filter**

Update `shouldIncludeSubscriptionInLibrary` to return false for non-builtin sources. Prefer making builtin local sources visible even when empty, unless product chooses to keep the old empty hiding behavior.

Update `SourceSubscriptionsView.tsx` copy:

- Title can remain `Source Library` or become `Local Library`.
- Empty state should say local content is loaded from the configured local library directories.
- Avoid mentioning old subscriptions.

**Step 4: Run frontend tests**

Run:

```powershell
pnpm --filter @lumoralingo/web test -- src/views/sourceSubscriptions/localSourceVisibility.test.ts
```

Expected: pass.

### Task 7: API And Summary Regression Tests

**Files:**
- Modify: `tests/test_source_subscriptions_router_unit.py`
- Optionally modify: `app/services/content/subscription/source_summary_service.py` if summary still counts disabled remote subscriptions incorrectly.

**Step 1: Add backend regression tests**

Cover:

- `list_user_subscriptions` still provisions builtin local sources.
- Disabled remote reading subscriptions do not appear in `/api/subscriptions`.
- Source summary counts migrated local source items after index rebuild setup.

**Step 2: Run targeted tests**

Run:

```powershell
uv run pytest tests/test_source_subscriptions_router_unit.py tests/test_remote_downloads_to_local_library_migration_unit.py -v
```

Expected: pass.

### Task 8: Documentation Updates

**Files:**
- Modify: `docs/playbooks/content-source-subscriptions-v1.md`
- Modify: `docs/playbooks/deployment-script-operations.md` if production runbook detail should be discoverable there.

**Step 1: Update content subscription playbook**

Add a short section:

- Source Library is local-first.
- Remote reading downloads must be imported with `scripts/migrate_remote_downloads_to_local_library.py` before disabling old remote reading subscriptions.
- Rebuild reading index after migration.

**Step 2: Update deployment playbook**

Add one pointer under Docker Persistence or Backup section:

- Before local-first content migration, back up SQL and `app-data` volume.

### Task 9: Verification Gate

**Files:**
- Read: `docs/playbooks/post-change-verification.md`

**Step 1: Run targeted backend tests**

```powershell
uv run pytest tests/test_remote_downloads_to_local_library_migration_unit.py tests/test_source_subscriptions_router_unit.py -v
```

Expected: pass.

**Step 2: Run targeted frontend test**

```powershell
pnpm --filter @lumoralingo/web test -- src/views/sourceSubscriptions/localSourceVisibility.test.ts
```

Expected: pass.

**Step 3: Run migration dry-run smoke**

```powershell
uv run python scripts/migrate_remote_downloads_to_local_library.py --dry-run
```

Expected: valid JSON output and no file changes.

**Step 4: Optional broader fast gate**

If time allows, run:

```powershell
./scripts/test.ps1
```

Expected: pass, or document unrelated existing failures with exact command output.
