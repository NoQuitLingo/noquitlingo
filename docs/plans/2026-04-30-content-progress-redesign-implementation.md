# Content Progress Redesign Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Replace ReadingSession/cursor-based EPUB progress with shared ContentProgress and ContentActivityDaily models used by Reading and Sentence Study across web and mobile.

**Architecture:** Add a clean backend progress/activity layer under the content domain, backed by new `content_progress` and `content_activity_daily` tables. Reading and Sentence Study write the same anchor-based progress API; activity is reported separately as best-effort daily deltas. Catalog, bundle, continue, web, and mobile restore/progress UI derive state from `ContentProgress` only.

**Tech Stack:** FastAPI, SQLAlchemy 2.0 async, Alembic, Pydantic, React/Vite, Expo React Native, pnpm workspaces, Vitest, pytest.

**Important:** Do not commit unless the user explicitly requests it. The task checkpoint steps below say what to commit if commits are requested; otherwise leave changes uncommitted.

**Post-review corrections:** This implementation plan incorporates a read-only SubAgent review. The following constraints override any older wording in this file:

- V1 implementation scope is EPUB only. RSS/plain-text need separate provider metadata resolvers before using this API.
- `fixed_layout` and `image_pages` must normalize to dense `page` anchors. Do not introduce `region` in this redesign.
- EPUB `source_id` must be canonicalized before persistence and response to `epub:{stable_book_id}:{unit_index}`.
- `ContentProgress` successful writes must bump the user's `content` cache version and own reading-completion side effects.
- Client-side current-position tracking is the authority for Sentence Study progress. `record_learning_command()` must stop writing old cursors and must not write `ContentProgress`.
- Backend status values are only `not_started`, `in_progress`, and `completed`. Do not keep `new` or `read` in product payloads.
- Stats must not double count Sentence Study. If `ContentActivityDaily(mode="sentence_study")` is introduced, performance totals must stop adding `SentenceLearningRecord.dwell_time_ms` for the same metric.
- Pending progress must be scoped by active account and backend origin.
- Old `/api/reading/start|heartbeat|end` must not write EPUB/RSS progress after the switch.

---

## Task 1: Add Backend ORM Models And Migration

**Files:**
- Modify: `app/models/learning/learning_orm.py`
- Modify: `app/models/orm/__init__.py`
- Create: `alembic/versions/<revision>_add_content_progress_and_activity.py`
- Test: `tests/test_content_progress_models_unit.py`

**Step 1: Write the failing model smoke test**

Create `tests/test_content_progress_models_unit.py`:

```python
from sqlalchemy import CheckConstraint, UniqueConstraint

from app.models.orm import ContentActivityDaily, ContentProgress


def _unique_columns(model):
    table = model.__table__
    return {
        tuple(constraint.columns.keys())
        for constraint in table.constraints
        if isinstance(constraint, UniqueConstraint)
    }


def test_content_progress_has_unit_unique_constraint():
    assert (
        "user_id",
        "source_type",
        "source_id",
    ) in _unique_columns(ContentProgress)


def test_content_activity_daily_has_daily_mode_unique_constraint():
    assert (
        "user_id",
        "source_type",
        "source_id",
        "mode",
        "local_date",
    ) in _unique_columns(ContentActivityDaily)


def _check_names(model):
    return {
        constraint.name
        for constraint in model.__table__.constraints
        if isinstance(constraint, CheckConstraint)
    }


def test_content_progress_has_integrity_checks():
    assert "ck_content_progress_anchor_kind" in _check_names(ContentProgress)
    assert "ck_content_progress_anchor_index" in _check_names(ContentProgress)


def test_content_activity_daily_has_integrity_checks():
    assert "ck_content_activity_daily_mode" in _check_names(ContentActivityDaily)
    assert "ck_content_activity_daily_active_seconds" in _check_names(ContentActivityDaily)
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_content_progress_models_unit.py -q`

Expected: FAIL because `ContentProgress` and `ContentActivityDaily` do not exist.

**Step 3: Add ORM models**

In `app/models/learning/learning_orm.py`, add models near existing content/learning records:

```python
class ContentProgress(Base):
    __tablename__ = "content_progress"
    __table_args__ = (
        Index("idx_content_progress_user", "user_id"),
        Index("idx_content_progress_user_updated", "user_id", "updated_at"),
        Index("idx_content_progress_source", "source_type", "source_id"),
        CheckConstraint("anchor_kind IN ('sentence', 'page')", name="ck_content_progress_anchor_kind"),
        CheckConstraint("anchor_index >= 0", name="ck_content_progress_anchor_index"),
        UniqueConstraint(
            "user_id",
            "source_type",
            "source_id",
            name="uq_content_progress_user_source",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, nullable=False)
    source_type: Mapped[str] = mapped_column(Text, nullable=False)
    source_id: Mapped[str] = mapped_column(Text, nullable=False)
    anchor_kind: Mapped[str] = mapped_column(Text, nullable=False)
    anchor_index: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at: Mapped[datetime] = mapped_column(TIMESTAMP(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(TIMESTAMP(timezone=True), server_default=func.now(), onupdate=func.now())


class ContentActivityDaily(Base):
    __tablename__ = "content_activity_daily"
    __table_args__ = (
        Index("idx_content_activity_daily_user_date", "user_id", "local_date"),
        Index("idx_content_activity_daily_source", "source_type", "source_id"),
        CheckConstraint("mode IN ('reading', 'sentence_study')", name="ck_content_activity_daily_mode"),
        CheckConstraint("active_seconds >= 0", name="ck_content_activity_daily_active_seconds"),
        UniqueConstraint(
            "user_id",
            "source_type",
            "source_id",
            "mode",
            "local_date",
            name="uq_content_activity_daily_user_source_mode_date",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, nullable=False)
    source_type: Mapped[str] = mapped_column(Text, nullable=False)
    source_id: Mapped[str] = mapped_column(Text, nullable=False)
    mode: Mapped[str] = mapped_column(Text, nullable=False)
    local_date: Mapped[date] = mapped_column(Date, nullable=False)
    active_seconds: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(TIMESTAMP(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(TIMESTAMP(timezone=True), server_default=func.now(), onupdate=func.now())
```

Also import `date`, `Date`, `CheckConstraint`, and `UniqueConstraint` if missing.

In `app/models/orm/__init__.py`, export both models.

**Step 4: Add Alembic migration**

Create migration with both tables, constraints, and indexes. Use `TIMESTAMP(timezone=True)` for instants. Include the `(user_id, updated_at)` index for Continue Learning queries.

**Step 5: Run model test**

Run: `uv run pytest tests/test_content_progress_models_unit.py -q`

Expected: PASS.

**Step 6: Checkpoint**

If commits are requested: commit the model and migration changes as `feat: add content progress models`.

---

## Task 2: Add Content Progress Schemas And Service

**Files:**
- Modify: `app/models/content/content_schemas.py`
- Create: `app/services/content/content_progress_service.py`
- Test: `tests/test_content_progress_service_unit.py`

**Step 1: Write failing service tests**

Create tests for pure validation helpers before DB upsert:

```python
import pytest
from fastapi import HTTPException

from app.services.content.content_progress_service import validate_anchor_for_unit


def test_validate_sentence_anchor_accepts_valid_index():
    validate_anchor_for_unit(
        anchor_kind="sentence",
        anchor_index=3,
        expected_progress_unit="sentence",
        total=10,
    )


def test_validate_anchor_rejects_kind_mismatch():
    with pytest.raises(HTTPException) as exc:
        validate_anchor_for_unit(
            anchor_kind="page",
            anchor_index=3,
            expected_progress_unit="sentence",
            total=10,
        )
    assert exc.value.status_code == 400


def test_validate_anchor_rejects_out_of_range_index():
    with pytest.raises(HTTPException) as exc:
        validate_anchor_for_unit(
            anchor_kind="sentence",
            anchor_index=10,
            expected_progress_unit="sentence",
            total=10,
        )
    assert exc.value.status_code == 400
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_content_progress_service_unit.py -q`

Expected: FAIL because service does not exist.

**Step 3: Add schemas**

In `app/models/content/content_schemas.py`, add:

```python
from datetime import date
from typing import Literal

from pydantic import BaseModel, Field


class ContentAnchor(BaseModel):
    kind: Literal["sentence", "page"]
    index: int = Field(ge=0)


class ContentProgressRequest(BaseModel):
    source_type: Literal["epub"]
    source_id: str
    anchor: ContentAnchor


class ContentProgressResponse(BaseModel):
    source_type: str
    source_id: str
    anchor: Optional[ContentAnchor] = None
    updated_at: Optional[datetime] = None


class ContentActivityRequest(BaseModel):
    source_type: Literal["epub"]
    source_id: str
    mode: Literal["reading", "sentence_study"]
    local_date: date
    active_seconds_delta: int = Field(gt=0, le=300)
```

**Step 4: Add service skeleton**

In `app/services/content/content_progress_service.py`, add:

```python
from datetime import date

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.models.content.content_schemas import ContentAnchor
from app.models.orm import ContentActivityDaily, ContentProgress


SUPPORTED_PROGRESS_SOURCE_TYPES = {"epub"}
SUPPORTED_ACTIVITY_MODES = {"reading", "sentence_study"}
MAX_ACTIVITY_DELTA_SECONDS = 300


def expected_anchor_kind(progress_unit: str) -> str:
    if progress_unit == "page":
        return "page"
    if progress_unit == "sentence":
        return "sentence"
    raise HTTPException(status_code=400, detail=f"Unsupported progress_unit: {progress_unit}")


def validate_anchor_for_unit(*, anchor_kind: str, anchor_index: int, expected_progress_unit: str, total: int) -> None:
    expected_kind = expected_anchor_kind(expected_progress_unit)
    if anchor_kind != expected_kind:
        raise HTTPException(status_code=400, detail="Anchor kind does not match content unit")
    if total <= 0:
        raise HTTPException(status_code=400, detail="Content unit has no progress units")
    if anchor_index < 0 or anchor_index >= total:
        raise HTTPException(status_code=400, detail="Anchor index out of range")
```

Then add async functions in the same service:

- `get_content_progress(db, user_id, source_type, source_id)`
- `save_content_progress(db, user_id, source_type, source_id, anchor)`
- `record_content_activity(db, user_id, source_type, source_id, mode, local_date, active_seconds_delta)`

Use provider validation for save in a later task; keep this task focused on service structure and pure validation. Use dialect-neutral select/update/insert logic unless the test database is confirmed to be PostgreSQL-only.

**Step 5: Run service tests**

Run: `uv run pytest tests/test_content_progress_service_unit.py -q`

Expected: PASS.

**Step 6: Checkpoint**

If commits are requested: commit as `feat: add content progress service`.

---

## Task 3: Implement Provider Metadata Validation

**Files:**
- Modify: `app/services/content/content_progress_service.py`
- Modify: `app/services/content/content_catalog_service.py`
- Modify: `app/services/content_providers/epub_provider.py`
- Test: `tests/test_content_progress_service_unit.py`

**Step 1: Add failing tests for EPUB source validation**

Add tests with monkeypatched provider/access resolution:

```python
@pytest.mark.asyncio
async def test_resolve_epub_unit_metadata_returns_progress_unit_and_total(monkeypatch):
    # Arrange fake accessible filename and fake provider article metadata.
    # Assert metadata.progress_unit == "sentence" and metadata.total == 12.
    ...


@pytest.mark.asyncio
async def test_resolve_epub_unit_metadata_returns_canonical_source_id(monkeypatch):
    # Arrange a filename-based request that resolves to a stable book id.
    # Assert metadata.canonical_source_id == "epub:stable-book-id:2".
    ...


def test_fixed_layout_progress_unit_normalizes_to_page():
    # Assert content_catalog_service returns page, not region, for fixed layout.
    ...


@pytest.mark.asyncio
async def test_resolve_epub_unit_metadata_rejects_inaccessible_source(monkeypatch):
    # Arrange access resolver returning None.
    # Assert HTTPException 404.
    ...
```

**Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/test_content_progress_service_unit.py -q`

Expected: FAIL for missing resolver.

**Step 3: Implement metadata resolver**

In `app/services/content/content_progress_service.py`, add:

```python
from dataclasses import dataclass

from app.models.content.content_schemas import SourceType
from app.services.content import content_catalog_service, source_subscription_service
from app.services.content_providers.epub_provider import EpubProvider
from app.services.core.source_id import parse_epub_source_id


@dataclass(frozen=True)
class ContentUnitProgressMetadata:
    canonical_source_id: str
    progress_unit: str
    total: int


async def resolve_content_unit_progress_metadata(db: AsyncSession, *, user_id: str, source_type: str, source_id: str) -> ContentUnitProgressMetadata:
    if source_type != SourceType.EPUB.value:
        raise HTTPException(status_code=400, detail=f"Unsupported progress source_type: {source_type}")

    parsed = parse_epub_source_id(source_id)
    if not parsed:
        raise HTTPException(status_code=400, detail="Invalid EPUB source_id")
    item_id, chapter_index = parsed

    resolved = await source_subscription_service.resolve_user_accessible_epub_filename(
        db, user_id=user_id, item_reference=item_id
    )
    if not resolved:
        raise HTTPException(status_code=404, detail="EPUB not found or not accessible")

    provider = EpubProvider()
    canonical_item_id = provider.get_book_id(resolved) or resolved
    canonical_source_id = f"epub:{canonical_item_id}:{chapter_index}"
    articles = provider.get_articles(resolved)
    if chapter_index < 0 or chapter_index >= len(articles):
        raise HTTPException(status_code=404, detail="Content unit not found")

    article = articles[chapter_index]
    sentence_count = provider.get_block_sentence_count(article)
    content_profile = content_catalog_service.get_article_content_profile(article, sentence_count)
    progress_unit = article.get("progress_unit") or content_catalog_service.get_article_progress_unit(content_profile)
    if progress_unit == "region":
        progress_unit = "page"
    total = content_catalog_service.get_article_progress_total(article, sentence_count, progress_unit)
    return ContentUnitProgressMetadata(canonical_source_id=canonical_source_id, progress_unit=progress_unit, total=total)
```

Update `save_content_progress` to call this resolver and `validate_anchor_for_unit` before upserting. Persist and return `metadata.canonical_source_id`, not the raw request source id.

Also update provider/catalog page metadata:

- `fixed_layout` and `image_pages` units must use `progress_unit = "page"` for this redesign.
- bundle/image blocks for page units must expose stable dense page indexes from `0` to `total - 1`.
- raw EPUB page labels, if any, are display metadata only and must not become `ContentAnchor.index`.

**Step 4: Run tests**

Run: `uv run pytest tests/test_content_progress_service_unit.py -q`

Expected: PASS.

**Step 5: Checkpoint**

If commits are requested: commit as `feat: validate content progress anchors`.

---

## Task 4: Add Content Progress And Activity Routes

**Files:**
- Create: `app/api/routers/content_interfaces/content_progress.py`
- Modify: `app/api/routers/content_interfaces/content.py`
- Modify: `app/services/content/content_progress_service.py`
- Test: `tests/test_content_progress_router_unit.py`

**Step 1: Write failing router tests**

Create tests that call endpoint functions directly with a fake db and monkeypatched service:

```python
@pytest.mark.asyncio
async def test_get_content_progress_returns_null_anchor(monkeypatch):
    ...


@pytest.mark.asyncio
async def test_put_content_progress_saves_anchor(monkeypatch):
    ...


@pytest.mark.asyncio
async def test_post_content_activity_records_delta(monkeypatch):
    ...


@pytest.mark.asyncio
async def test_put_content_progress_bumps_content_cache(monkeypatch):
    ...


@pytest.mark.asyncio
async def test_put_content_progress_completed_enqueue_is_idempotent(monkeypatch):
    ...
```

**Step 2: Run tests to verify failure**

Run: `uv run pytest tests/test_content_progress_router_unit.py -q`

Expected: FAIL because router does not exist.

**Step 3: Implement router**

Create `app/api/routers/content_interfaces/content_progress.py`:

```python
from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.models.content.content_schemas import ContentActivityRequest, ContentProgressRequest, ContentProgressResponse
from app.services.content import content_progress_service

router = APIRouter()


@router.get("/api/content/progress", response_model=ContentProgressResponse)
async def get_content_progress(source_type: str, source_id: str, user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)):
    return await content_progress_service.get_content_progress(db, user_id=user_id, source_type=source_type, source_id=source_id)


@router.put("/api/content/progress", response_model=ContentProgressResponse)
async def put_content_progress(req: ContentProgressRequest, user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)):
    return await content_progress_service.save_content_progress(db, user_id=user_id, source_type=req.source_type, source_id=req.source_id, anchor=req.anchor)


@router.post("/api/content/activity")
async def post_content_activity(req: ContentActivityRequest, user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)):
    await content_progress_service.record_content_activity(db, user_id=user_id, source_type=req.source_type, source_id=req.source_id, mode=req.mode, local_date=req.local_date, active_seconds_delta=req.active_seconds_delta)
    return {"status": "ok"}
```

Include this router in `app/api/routers/content_interfaces/content.py`.

Service transaction/cache rules:

- `save_content_progress()` is a command function for the content progress router and commits its own upsert.
- Every successful progress save bumps `cache_service.bump_version("content", user_id)` after the row is written.
- The function returns the canonical source id from metadata resolution.
- When the saved anchor derives `completed`, call the existing reading content-review enrollment service idempotently for EPUB prose/page units where Reading review applies.
- `record_content_activity()` is also a command function and commits its own aggregate update.
- Activity writes must not invalidate content list/bundle caches. If stats cache invalidation is needed, use a throttled stats/content version policy in Task 6.

**Step 4: Run router tests**

Run: `uv run pytest tests/test_content_progress_router_unit.py -q`

Expected: PASS.

**Step 5: Checkpoint**

If commits are requested: commit as `feat: add content progress API`.

---

## Task 5: Switch Catalog And Bundle Metadata To ContentProgress

**Files:**
- Modify: `app/services/content/content_catalog_service.py`
- Modify: `app/services/content/content_bundle_overlay_service.py`
- Modify: `app/api/routers/content_interfaces/content_bundle.py`
- Test: `tests/test_content_catalog_router_unit.py`
- Test: `tests/test_content_bundle_router_unit.py`

**Step 1: Write failing tests for derived progress**

Update catalog tests to assert:

- no progress row yields unified `content_progress.current_index == 0` and status `not_started`
- `anchor_index=41,total=100` yields current `42/100` and `in_progress`
- `anchor_index=99,total=100` yields `completed`
- moving back to `anchor_index=10` yields `in_progress`
- study history with a higher `SentenceLearningRecord.sentence_index` does not increase `content_progress.current_index`

Update bundle tests to expect metadata:

```json
{
  "resume_anchor": { "kind": "sentence", "index": 41 },
  "resume_progress_current": 42,
  "resume_progress_total": 100
}
```

**Step 2: Run tests to verify failure**

Run: `uv run pytest tests/test_content_catalog_router_unit.py tests/test_content_bundle_router_unit.py -q`

Expected: FAIL because catalog/bundle still read `ContentProgressCursor`.

**Step 3: Replace cursor queries**

In `content_catalog_service.py`:

- import `ContentProgress` instead of `ContentProgressCursor` for EPUB unit progress
- query `ContentProgress.source_id`, `anchor_kind`, `anchor_index`, `updated_at`
- derive unified `content_progress.current_index = anchor_index + 1`
- derive `status` from anchor and `progress_total`
- remove `new` and `read` status values from backend product payloads
- update both `list_epub_articles_with_status()` and `get_article_status()`
- remove `reading_sessions` from article payload or set it absent
- keep study history fields only as learning stats; do not let `study_progress.current_index` drive list numerator or resume

In `content_bundle_overlay_service.py`:

- replace `fetch_resume_overlay_metadata` cursor read with `ContentProgress`
- return `resume_anchor`, `resume_progress_current`, `resume_progress_total`
- stop returning `resume_sentence_index`, `resume_progress_count`, and `resume_locator` as product metadata

Keep study highlights and unclear sentence overlay untouched.

**Step 4: Run tests**

Run: `uv run pytest tests/test_content_catalog_router_unit.py tests/test_content_bundle_router_unit.py -q`

Expected: PASS.

**Step 5: Checkpoint**

If commits are requested: commit as `refactor: derive content status from progress anchors`.

---

## Task 6: Update Continue Learning And Stats Aggregation

**Files:**
- Modify: `app/services/content/continue_items_service.py`
- Modify: `app/api/routers/content_interfaces/content_continue.py`
- Modify: `app/database/performance_aggregations.py`
- Modify: `app/database/reading.py`
- Modify: `app/api/routers/core/stats.py`
- Test: existing performance/continue tests or create `tests/test_content_continue_progress_unit.py`

**Step 1: Write failing tests**

Create tests that verify Continue Learning uses `ContentProgress.updated_at` and anchor-derived percent for EPUB units.

Add performance aggregation tests that verify:

- reading seconds come from `ContentActivityDaily(mode="reading")` rather than `ReadingSession`
- sentence-study seconds come from `ContentActivityDaily(mode="sentence_study")` for the migrated stats path
- `SentenceLearningRecord.dwell_time_ms` is not added on top of `ContentActivityDaily(mode="sentence_study")`
- content activity rows are bucketed by stored `local_date`

**Step 2: Run tests to verify failure**

Run targeted tests, for example: `uv run pytest tests/test_content_continue_progress_unit.py -q`

Expected: FAIL.

**Step 3: Implement continue changes**

In `continue_items_service.py`:

- stop reading EPUB/RSS continue state from `content_progress_cursors`
- read `ContentProgress`
- compute progress percent as `(anchor_index + 1) / total`
- sort by `ContentProgress.updated_at`
- reuse the same EPUB access/source metadata resolution path as content progress validation

In `content_continue.py`:

- remove EPUB dependencies on the old `content_progress_cursors` table preflight
- preserve media cursor behavior only for media routes that still own playback progress

**Step 4: Implement stats changes**

In `performance_aggregations.py`:

- replace `ReadingSession.total_active_seconds` with `ContentActivityDaily.active_seconds` filtered by `mode == "reading"`
- replace sentence study study-time totals with `ContentActivityDaily.active_seconds` filtered by `mode == "sentence_study"` after web/mobile sentence-study activity posting is in place
- keep `SentenceLearningRecord.dwell_time_ms` as per-record learning metadata, not as the performance totals authority after migration
- remove `validated_word_count` and quality-specific reading session counts from returned stats
- define replacement `/api/performance` and `/api/performance/study-time` response semantics for reading/sentence-study active seconds, active days, active sources, and completed units
- for `ContentActivityDaily`, filter/bucket by stored `local_date`; do not re-bucket these rows from UTC timestamps for arbitrary `tz` requests
- update response metadata if needed to explain that content activity dates are client-local dates

In `database/reading.py`:

- stop using `ReadingSession` for v2 stats
- either retire `/api/reading/stats` or make it return `ContentActivityDaily`/`ContentProgress`-based totals without quality/validated-word fields

Cache rules:

- progress writes bump `content` cache version in Task 4
- activity writes should invalidate stats with a throttled policy or a dedicated stats cache version, not by bumping expensive content caches every heartbeat

**Step 5: Run tests**

Run: `uv run pytest tests/test_content_continue_progress_unit.py tests/test_performance_aggregation*.py -q`

Expected: PASS or update exact existing test names discovered during implementation.

**Step 6: Checkpoint**

If commits are requested: commit as `refactor: aggregate content activity stats`.

---

## Task 7: Stop Backend Sentence Study Writing Progress

**Files:**
- Modify: `app/services/learning/sentence_study_recording_service.py`
- Modify: `app/api/routers/learning/sentence_study.py`
- Test: `tests/test_sentence_study_recording_service.py` or create `tests/test_sentence_study_content_progress_unit.py`

**Step 1: Write failing test**

Test `record_learning_command` with an EPUB request and assert:

- it does not call `upsert_progress_cursor`
- it does not call `save_content_progress`
- it still creates `SentenceLearningRecord`, profile updates, and review items as before

**Step 2: Run test to verify failure**

Run: `uv run pytest tests/test_sentence_study_content_progress_unit.py -q`

Expected: FAIL because current code writes `upsert_progress_cursor`.

**Step 3: Replace cursor write**

In `sentence_study_recording_service.py`:

- remove imports from `progress_cursor_service`
- remove the EPUB `upsert_progress_cursor(...)` block
- do not call `save_content_progress(...)` from this backend learning-record command
- keep `cache_service.bump_version("vocab", user_id)` and `cache_service.bump_version("review", user_id)`
- only bump `content` here if study highlights/unclear overlays still depend on `SentenceLearningRecord`; do not bump it for progress semantics

Do not change `SentenceLearningRecord` behavior.

**Step 4: Run tests**

Run: `uv run pytest tests/test_sentence_study_content_progress_unit.py -q`

Expected: PASS.

**Step 5: Checkpoint**

If commits are requested: commit as `refactor: stop backend sentence study cursor writes`.

---

## Task 7A: Replace ReadingSession Source-Title Dependencies

**Files:**
- Create: `app/services/content/source_title_service.py`
- Modify: `app/services/learning/vocabulary_service.py`
- Modify: `app/services/learning/vocabulary_usage_pipeline.py`
- Test: create `tests/test_content_source_title_service_unit.py`

**Step 1: Write failing tests**

Create tests that verify EPUB titles can be resolved from canonical `source_id` and provider/catalog metadata without `ReadingSession.article_title`.

```python
@pytest.mark.asyncio
async def test_resolve_epub_source_title_from_provider_metadata(monkeypatch):
    ...


@pytest.mark.asyncio
async def test_vocabulary_context_title_does_not_require_reading_session(monkeypatch):
    ...
```

**Step 2: Run tests to verify failure**

Run: `uv run pytest tests/test_content_source_title_service_unit.py -q`

Expected: FAIL because the resolver does not exist.

**Step 3: Implement source-title resolver**

Create a service that:

- parses EPUB source IDs with shared source-id helpers
- resolves the accessible EPUB filename when a user id/db is available
- reads provider/catalog metadata for the unit title
- falls back to deterministic source-id formatting only when provider metadata is unavailable

**Step 4: Replace ReadingSession title lookups**

In vocabulary context and usage code:

- stop querying `ReadingSession` only to recover titles
- use the source-title resolver for EPUB/RSS source keys
- keep podcast title lookup through podcast tables

**Step 5: Run tests**

Run: `uv run pytest tests/test_content_source_title_service_unit.py -q`

Expected: PASS.

**Step 6: Checkpoint**

If commits are requested: commit as `refactor: resolve content titles without reading sessions`.

---

## Task 8: Add Shared TypeScript Content Progress API Client

**Files:**
- Create: `packages/api/src/endpoints/contentProgress.ts`
- Modify: `packages/api/src/index.ts`
- Modify: `packages/api/src/endpoints/reading.ts`
- Test: add or update package API tests if present

**Step 1: Add failing TypeScript usage test or typecheck expectation**

Add a small test if the package has endpoint tests. Otherwise this task is verified by typecheck after importing the new API from web/mobile.

**Step 2: Implement client**

Create `contentProgress.ts`:

```ts
import { apiGet, apiPost, apiPut } from "../auth";

export type ContentAnchor =
  | { kind: "sentence"; index: number }
  | { kind: "page"; index: number };

export interface ContentProgressResponse {
  source_type: string;
  source_id: string;
  anchor: ContentAnchor | null;
  updated_at: string | null;
}

export interface ContentProgressRequest {
  source_type: string;
  source_id: string;
  anchor: ContentAnchor;
}

export interface ContentActivityRequest {
  source_type: string;
  source_id: string;
  mode: "reading" | "sentence_study";
  local_date: string;
  active_seconds_delta: number;
}

export const contentProgressApi = {
  getProgress(sourceType: string, sourceId: string) {
    return apiGet(
      `/api/content/progress?source_type=${encodeURIComponent(sourceType)}&source_id=${encodeURIComponent(sourceId)}`,
    ) as Promise<ContentProgressResponse>;
  },
  putProgress(data: ContentProgressRequest) {
    return apiPut("/api/content/progress", data) as Promise<ContentProgressResponse>;
  },
  postActivity(data: ContentActivityRequest) {
    return apiPost("/api/content/activity", data) as Promise<{ status: "ok" }>;
  },
};
```

Export from `packages/api/src/index.ts`.

Mark old `readingApi.startSession/sendHeartbeat/endSession/recordWordClick` as removed or stop using them. Do not keep new code on those APIs.

**Step 3: Run typecheck for package consumers after integration tasks**

Run later: `pnpm --filter @lumoralingo/web typecheck` and mobile typecheck if available.

**Step 4: Checkpoint**

If commits are requested: commit as `feat: add content progress API client`.

---

## Task 9: Replace Web ReadingTracker With Content Progress/Activity Tracking

**Files:**
- Modify or replace: `apps/web/src/utils/ReadingTracker.ts`
- Modify: `apps/web/src/components/reading/ReadingMode.tsx`
- Modify: `apps/web/src/components/reading/ReaderView.tsx`
- Modify: `apps/web/src/components/reading/ReadingVirtualizedRenderer.tsx`
- Modify: `apps/web/src/components/reading/PageReadingRenderer.tsx`
- Test: `apps/web/src/utils/ReadingTracker.test.ts`
- Test: `apps/web/src/components/reading/ReadingVirtualizedRenderer.test.tsx`
- Test: `apps/web/src/components/reading/PageReadingRenderer.test.tsx`
- Test: add/update `ReaderView` non-virtualized fallback tests if that path remains active

**Step 1: Write failing tests for tracker behavior**

Update `ReadingTracker.test.ts` to assert:

- no `/api/reading/start` call
- no `/api/reading/heartbeat` call
- scroll/top anchor save calls `PUT /api/content/progress`
- activity delta calls `POST /api/content/activity`
- 4xx progress errors are not stored as pending
- network errors store pending progress
- pending progress keys include active account/backend scope
- restore suppression prevents progress PUT during imperative restore

**Step 2: Run tests to verify failure**

Run: `pnpm --filter @lumoralingo/web test -- src/utils/ReadingTracker.test.ts`

Expected: FAIL because old session tracker is still used.

**Step 3: Implement new tracker semantics**

Either rename the class or keep file path for minimal imports. The class should track:

- `sourceType`
- `sourceId`
- current `ContentAnchor`
- debounce timer for progress PUT
- activity accumulation timer
- pending progress persistence key

Required public methods:

```ts
setAnchor(anchor: ContentAnchor, options?: { immediate?: boolean }): void;
recordInteraction(): void;
flushProgress(): Promise<void>;
flushActivity(): Promise<void>;
dispose(): Promise<void>;
```

Do not track `sessionId`, `maxSentenceReached`, or `scrollJumpCount`.

Pending storage contract for web:

- key includes active account id, backend origin, source type, and canonical source id
- payload contains `{ source_type, source_id, anchor, saved_at, attempt_count }`
- 4xx validation errors do not create pending entries
- network/5xx errors create or replace the pending entry for that scoped key
- successful PUT removes only the matching scoped pending entry

**Step 4: Update renderer anchor reporting**

In `ReaderView.tsx` and renderers:

- during restoration, suppress progress writes
- after restoration, report top sentence/page anchor
- virtualized text must not use `range.start`, `range.end`, rendered range, overscan, or `increaseViewportBy` as progress
- virtualized text should compute top anchor from measured sentence elements relative to the scroll container viewport top
- non-virtualized fallback must use the same top-anchor algorithm, not arbitrary `IntersectionObserver` callback order
- page renderer reports the dense top page anchor and supports initial page restore
- imperative scroll/jump APIs must not call `setAnchor` directly unless the action is user-initiated
- restoration suppression ends after scroll settles and at least one post-layout frame completes

**Step 5: Run web tests**

Run:

`pnpm --filter @lumoralingo/web test -- src/utils/ReadingTracker.test.ts src/components/reading/PageReadingRenderer.test.tsx src/components/reading/ReadingVirtualizedRenderer.test.tsx`

Expected: PASS.

**Step 6: Checkpoint**

If commits are requested: commit as `refactor: track web content progress anchors`.

---

## Task 10: Update Web Bundle Resume And Article List UI

**Files:**
- Modify: `apps/web/src/components/reading/resumeLocator.ts` if present
- Modify: `apps/web/src/components/reading/ReadingMode.tsx`
- Modify: `apps/web/src/components/reading/ArticleListView.tsx`
- Modify: `apps/web/src/components/shared/ArticleCard.tsx`
- Modify: `apps/web/src/components/shared/articleMetricLabel.ts`
- Test: `apps/web/src/components/reading/resumeLocator.test.ts`

**Step 1: Write failing resume tests**

Update resume tests to use `resume_anchor`:

```ts
expect(getWebResumeAnchor({ resume_anchor: { kind: "sentence", index: 12 } })).toEqual({ kind: "sentence", index: 12 });
```

Remove assertions that prefer `resume_locator` or `resume_sentence_index`.

**Step 2: Run tests to verify failure**

Run: `pnpm --filter @lumoralingo/web test -- src/components/reading/resumeLocator.test.ts`

Expected: FAIL.

**Step 3: Update web resume parsing**

- Replace legacy resume sentence parsing with `resume_anchor` parsing.
- Restore sentence anchors through existing sentence scroll APIs.
- Restore page anchors through page renderer.
- remove fallbacks to `resume_locator` and `resume_sentence_index` from product code/tests

**Step 4: Remove reads UI**

In `ArticleCard.tsx` and article list components:

- remove `reading_sessions` rendering
- support `not_started | in_progress | completed`
- show progress `current / total` from unified `content_progress`
- remove UI logic that computes progress as max of study progress and reading progress
- remove `read` from status unions on active product paths

**Step 5: Run tests and typecheck**

Run:

- `pnpm --filter @lumoralingo/web test -- src/components/reading/resumeLocator.test.ts`
- `pnpm --filter @lumoralingo/web typecheck`

Expected: PASS.

**Step 6: Checkpoint**

If commits are requested: commit as `refactor: use content anchors in web reading UI`.

---

## Task 11: Update Web Sentence Study To Share ContentProgress

**Files:**
- Modify: `apps/web/src/components/sentence-study/SentenceStudy.tsx`
- Modify: `apps/web/src/components/sentence-study/api.ts`
- Test: add/update Sentence Study tests if present

**Step 1: Write failing tests**

Test that:

- opening Sentence Study reads `GET /api/content/progress` and starts from `anchor.index` when kind is `sentence`
- changing the current study sentence triggers `PUT /api/content/progress` with `{ kind: "sentence", index: currentIndex }`
- current sentence progress does not depend on highest studied index
- `POST /api/content/activity` reports `mode: "sentence_study"` active deltas after the stats migration is in place

**Step 2: Run tests to verify failure**

Run targeted Vitest command for Sentence Study tests.

**Step 3: Implement progress write**

- Add `contentProgressApi.putProgress` call when current sentence changes, with debounce.
- Add `contentProgressApi.getProgress` startup restore before falling back to old learning-history progress.
- Force flush on unmount/pagehide if the current sentence is known.
- Report `ContentActivityDaily(mode="sentence_study")` deltas using the same active/idle semantics chosen for study-time stats.
- Preserve `sentenceStudyApi.recordLearning` for learning records.

**Step 4: Run tests and typecheck**

Run: `pnpm --filter @lumoralingo/web typecheck`

Expected: PASS.

**Step 5: Checkpoint**

If commits are requested: commit as `feat: sync sentence study content progress on web`.

---

## Task 12: Update Mobile Reading And Study Tracking

**Files:**
- Modify: `packages/shared/src/utils/contentReaderMode.ts`
- Modify: `apps/mobile/src/features/reading/resume.ts`
- Modify: `apps/mobile/app/reading/[id].tsx`
- Modify: `apps/mobile/src/features/reading/native/NativeReadingRenderer.tsx`
- Modify: `apps/mobile/src/features/reading/native/NativePageReadingRenderer.tsx`
- Modify: `apps/mobile/app/study/[id].tsx`
- Modify or replace: `packages/shared/src/hooks/useReadingTracker.ts`
- Modify: `packages/shared/src/hooks/useSentenceStudy.ts`
- Modify: `packages/shared/src/utils/contentReaderMode.test.ts`
- Modify or extend: `packages/shared/src/platform/adapter.ts`
- Test: `apps/mobile/src/features/reading/resume.test.ts`
- Test: `apps/mobile/src/features/reading/native/NativeReadingRenderer.test.tsx`
- Test: `apps/mobile/src/features/reading/native/NativePageReadingRenderer.test.tsx`
- Test: `apps/mobile/src/features/reading/useReadingTracker.test.tsx`

**Step 1: Write failing mobile resume tests**

Update tests to assert `resume_anchor` is the only supported resume input.

Also update shared `contentReaderMode` tests so the supported shape is `{ resume_anchor: { kind, index } }` and legacy `resume_locator` / `resume_sentence_index` fallbacks are removed from product parsing.

**Step 2: Run tests to verify failure**

Run mobile test command for the changed tests.

**Step 3: Implement mobile content anchor restoration**

- Replace `getResumeSentenceIndex` with `getResumeAnchor`.
- Restore sentence anchors through `NativeReadingRenderer.jumpToSentence`.
- Restore page anchors in `NativePageReadingRenderer`.
- Suppress progress saves during programmatic restoration.
- implement an explicit `restorePending -> restoring -> restored` state machine and ignore anchor reports until restore completion plus one post-layout/frame confirmation

**Step 4: Replace mobile session tracking**

- Stop using `readingApi.startSession/sendHeartbeat/endSession` from shared hook.
- Use `contentProgressApi.putProgress` and `contentProgressApi.postActivity`.
- Use local pending storage for failed progress saves.
- flush progress and activity when the platform visibility/AppState adapter reports inactive/background.
- define or extend a shared storage adapter; on mobile the implementation should use account/backend-scoped persistence rather than a global key.
- use an account/backend/source-scoped pending key and the same 4xx-vs-network retry behavior as web.

**Step 4A: Fix native top-anchor reporting**

In `NativeReadingRenderer` and `sentenceAnchors.ts`:

- make measured offset registry the authoritative progress source after measurements exist
- choose the first valid sentence whose top is at or after the viewport top threshold, not the sentence with minimum absolute distance
- prevent `onViewableItemsChanged` paragraph-start fallback from overwriting measured sentence anchors in long paragraphs
- add tests for headings/blank space, long paragraphs, and scrolling slightly past a sentence

**Step 4B: Add page-mode progress support**

In `NativePageReadingRenderer`:

- add `initialPageIndex`
- add an imperative or prop-driven jump-to-page behavior
- add visible top page reporting using dense page ordinals
- flush page anchors on background/exit
- ensure header rows or non-page blocks do not shift page anchor indexes

**Step 5: Update mobile study screen**

In `packages/shared/src/hooks/useSentenceStudy.ts` and `apps/mobile/app/study/[id].tsx`:

- restore initial `currentIndex` from `GET /api/content/progress` when the anchor kind is `sentence`
- save `{ kind: "sentence", index: currentIndex }` on current sentence change and exit
- report `ContentActivityDaily(mode="sentence_study")` deltas after the stats migration is in place
- keep learning records separate

**Step 6: Run tests and typecheck**

Run mobile test/typecheck commands available in the repo, plus `pnpm --filter @lumoralingo/mobile run lint:styles` if UI classes changed.

**Step 7: Checkpoint**

If commits are requested: commit as `feat: sync mobile content progress anchors`.

---

## Task 13: Generate Types And Remove Obsolete Reading Session Usage

**Files:**
- Modify generated: `packages/api/src/schema.d.ts`
- Modify generated/copy if applicable: `apps/web/src/types/schema.d.ts`
- Search/modify remaining references to `/api/reading/start`, `/api/reading/heartbeat`, `/api/reading/end`, `max_sentence_reached`, `validated_word_count`, `reading_quality`

**Step 1: Generate API types**

Run: `pnpm turbo gen:types`

Expected: generated schemas include `/api/content/progress` and `/api/content/activity`.

**Step 2: Search for obsolete references**

Use Grep for:

- `/api/reading/start`
- `/api/reading/heartbeat`
- `/api/reading/end`
- `max_sentence_reached`
- `validated_word_count`
- `reading_quality`
- `ReadingSession.article_title`
- `resume_sentence_index`
- `resume_locator`
- `content_progress_cursors.position_seconds` in EPUB/RSS paths

Expected: no product-path references for EPUB/RSS progress remain. Tests may retain obsolete references only if explicitly testing retired compatibility, which this redesign should avoid.

**Step 3: Remove obsolete UI/API usage**

- Remove old reading session endpoint client calls from active web/mobile code.
- Keep backend old routes only if temporarily needed, but ensure they do not write EPUB/RSS cursor/progress product state.
- Ensure vocabulary title/context paths use the new source-title resolver rather than `ReadingSession`.

**Step 4: Run typechecks**

Run:

- `pnpm --filter @lumoralingo/web typecheck`
- mobile typecheck command if available

Expected: PASS.

**Step 5: Checkpoint**

If commits are requested: commit as `chore: remove obsolete reading session usage`.

---

## Task 14: End-To-End Verification Matrix

**Files:**
- No planned code changes unless verification finds bugs.

**Step 1: Backend tests**

Run:

`uv run pytest tests/test_content_progress_models_unit.py tests/test_content_progress_service_unit.py tests/test_content_progress_router_unit.py tests/test_content_catalog_router_unit.py tests/test_content_bundle_router_unit.py -q`

Expected: PASS.

**Step 2: Web tests**

Run:

`pnpm --filter @lumoralingo/web test -- src/utils/ReadingTracker.test.ts src/components/reading/PageReadingRenderer.test.tsx src/components/reading/ReadingVirtualizedRenderer.test.tsx src/components/reading/resumeLocator.test.ts`

Expected: PASS.

**Step 3: Typecheck**

Run:

`pnpm --filter @lumoralingo/web typecheck`

Expected: PASS.

**Step 4: Manual web scenario**

Use the EPUB from the bug report:

`http://localhost:5173/reading?book_id=local%2FArchitecture%20Patterns%20with%20Python%20(Harry%20Percival%2C%20Bob%20Gregory)%20(Z-Library).epub`

Verify:

- unopened chapter shows `0 / total`
- opening and immediately exiting saves `1 / total` if top anchor is known
- scrolling down and exiting saves the top visible sentence/page
- reopening restores to that sentence/page
- scrolling back upward and exiting moves progress back
- reaching the final unit marks completed
- moving back from final unit marks in-progress
- Sentence Study and Reading share the same unit progress
- fixed-layout/image-page units save and restore dense page anchors
- direct old `/api/reading/*` product calls are not made by web Reading/Sentence Study

**Step 5: Manual mobile scenario**

Verify the same semantic behavior on mobile:

- sentence restoration across device layout differences
- page restoration for image-page EPUBs
- programmatic restore does not overwrite progress
- app background flush saves the latest anchor
- pending progress is scoped to the active account/backend and does not leak across accounts

**Step 6: Final cleanup**

Run a final Grep for obsolete concepts and update docs if needed.

**Step 7: Checkpoint**

If commits are requested: commit as `test: verify content progress redesign`.
