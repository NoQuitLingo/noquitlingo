# Content OCR Result Persistence Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Persist Content OCR results in a generic durable table so Visual Reading batch OCR results survive navigation, refresh, and backend restart.

**Architecture:** Add `content_ocr_results` as a generic result table, then make `ContentOcrService` read and write it before using the provider. Keep current OCR target support limited to comic pages while preserving future-compatible table fields.

**Tech Stack:** FastAPI, SQLAlchemy async ORM, Alembic, Pydantic v2, pytest-asyncio.

---

## Task 1: Add Durable OCR Result Model And Migration

**Files:**
- Modify: `app/models/content/content_orm.py`
- Modify: `app/models/orm/__init__.py`
- Modify: `tests/test_content_ocr_models.py`
- Create or update migration after `alembic/versions/c2f4a8b6d901_add_content_ocr_jobs.py`

**Step 1: Write failing model tests**

Add tests asserting:

```python
def test_content_ocr_result_model_table_name():
    from app.models.orm import ContentOcrResultRecord

    assert ContentOcrResultRecord.__tablename__ == "content_ocr_results"


def test_content_ocr_result_model_has_generic_lookup_columns():
    from app.models.orm import ContentOcrResultRecord


    columns = ContentOcrResultRecord.__table__.columns
    assert "user_id" in columns
    assert "source_type" in columns
    assert "source_id" in columns
    assert "target_kind" in columns
    assert "target_id" in columns
    assert "target_index" in columns
    assert "result_json" in columns
```

**Step 2: Run tests and verify failure**

Run: `uv run pytest tests/test_content_ocr_models.py::test_content_ocr_result_model_table_name tests/test_content_ocr_models.py::test_content_ocr_result_model_has_generic_lookup_columns -q`

Expected: FAIL because `ContentOcrResultRecord` is not defined/exported.

**Step 3: Add ORM model**

In `app/models/content/content_orm.py`, add `ContentOcrResultRecord` near `ContentOcrJob`:

```python
class ContentOcrResultRecord(Base):
    """Durable OCR result for a content target."""

    __tablename__ = "content_ocr_results"
    __table_args__ = (
        UniqueConstraint(
            "user_id",
            "source_id",
            "target_kind",
            "target_id",
            "schema_version",
            "engine_signature",
            "normalization_signature",
            name="uq_content_ocr_results_versioned_target",
        ),
        Index("idx_content_ocr_results_lookup", "user_id", "source_id", "target_kind", "target_id"),
        Index("idx_content_ocr_results_user_source", "user_id", "source_id"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    source_type: Mapped[str] = mapped_column(Text, nullable=False)
    source_id: Mapped[str] = mapped_column(Text, nullable=False)
    target_kind: Mapped[str] = mapped_column(Text, nullable=False)
    target_id: Mapped[str] = mapped_column(Text, nullable=False)
    target_index: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    status: Mapped[str] = mapped_column(Text, nullable=False)
    schema_version: Mapped[str] = mapped_column(Text, nullable=False)
    engine_signature: Mapped[str] = mapped_column(Text, nullable=False)
    normalization_signature: Mapped[str] = mapped_column(Text, nullable=False)
    result_json: Mapped[Dict[str, Any]] = mapped_column(JSON, nullable=False)
    generated_at: Mapped[datetime] = mapped_column(TIMESTAMP(timezone=True), nullable=False)
    created_at: Mapped[datetime] = mapped_column(TIMESTAMP(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(TIMESTAMP(timezone=True), server_default=func.now(), onupdate=func.now())
```

Export it from `app/models/orm/__init__.py`.

**Step 4: Add migration**

Create an Alembic revision after `c2f4a8b6d901` that creates `content_ocr_results` with matching columns, indexes, and unique constraint.

**Step 5: Run tests and verify pass**

Run: `uv run pytest tests/test_content_ocr_models.py -q`

Expected: PASS.

---

## Task 2: Add Durable Result Store

**Files:**
- Create: `app/services/content/ocr/result_store.py`
- Modify: `tests/test_content_ocr_service.py`

**Step 1: Write failing service persistence test**

Add a test that scans with one `ContentOcrService`, creates a new service instance, then reads status from the database:

```python
@pytest.mark.asyncio
async def test_content_ocr_status_reads_durable_result_after_service_recreation(db_session):
    provider = _ComicProvider()
    first_service = ContentOcrService(
        comic_provider_factory=lambda: provider,
        ocr_provider=FakeContentOcrProvider(),
        cache_store=InMemoryContentOcrCacheStore(),
    )

    await first_service.scan(
        source_id="comic:comic-id:0",
        target=ContentOcrTarget(kind="page", id="0"),
        trigger="manual_current_target",
        user_id="u1",
        db=db_session,
    )

    second_service = ContentOcrService(
        comic_provider_factory=lambda: provider,
        ocr_provider=FakeContentOcrProvider(),
        cache_store=InMemoryContentOcrCacheStore(),
    )
    response = await second_service.get_status(
        source_id="comic:comic-id:0",
        target=ContentOcrTarget(kind="page", id="0"),
        user_id="u1",
        db=db_session,
    )

    assert response.status == "ready"
    assert response.result is not None
    assert response.result.regions[0].text == "Hello from OCR."
```

**Step 2: Run test and verify failure**

Run: `uv run pytest tests/test_content_ocr_service.py::test_content_ocr_status_reads_durable_result_after_service_recreation -q`

Expected: FAIL because status returns `missing`.

**Step 3: Implement `ContentOcrResultStore`**

Create `app/services/content/ocr/result_store.py` with methods:

- `get_latest(db, user_id, resolved) -> ContentOcrResult | None`
- `save(db, user_id, result) -> ContentOcrResult`

Implementation details:

- Query by `user_id`, `source_id`, `target_kind`, `target_id`.
- Order by `generated_at desc, id desc`.
- Validate rows with `ContentOcrResult.model_validate(record.result_json)`.
- Save with `result.model_dump(mode="json")`.
- Use `record.status`, `schema_version`, `engine_signature`, `normalization_signature`, and `generated_at` from the result.
- For uniqueness conflicts, prefer a simple select-before-insert/update path in this phase.

**Step 4: Wire store into `ContentOcrService`**

Modify `ContentOcrService.__init__` to accept `result_store: ContentOcrResultStore | None = None`.

Modify `get_status`:

1. Resolve target.
2. Read durable result with `user_id`.
3. If present, update memory cache and return it.
4. Then check memory cache.
5. Else return missing.

Modify `_scan_resolved_target` to receive `user_id` and `db`:

1. Read durable result first.
2. Then memory cache.
3. Scan provider only on miss.
4. Save durable result.
5. Update memory cache.

Update callers `scan` and `scan_page_for_job` to pass `user_id` and `db`.

**Step 5: Run test and verify pass**

Run: `uv run pytest tests/test_content_ocr_service.py::test_content_ocr_status_reads_durable_result_after_service_recreation -q`

Expected: PASS.

---

## Task 3: Make Manual Scan Idempotent Through Durable Results

**Files:**
- Modify: `tests/test_content_ocr_service.py`
- Modify: `app/services/content/ocr/content_ocr_service.py`

**Step 1: Write failing duplicate-provider test**

Add a test that scans with one service, then scans again with a new service and verifies the provider read count stays at one:

```python
@pytest.mark.asyncio
async def test_content_ocr_scan_reuses_durable_result_without_duplicate_provider_read(db_session):
    provider = _ComicProvider()
    first_service = ContentOcrService(
        comic_provider_factory=lambda: provider,
        ocr_provider=FakeContentOcrProvider(),
        cache_store=InMemoryContentOcrCacheStore(),
    )
    second_service = ContentOcrService(
        comic_provider_factory=lambda: provider,
        ocr_provider=FakeContentOcrProvider(),
        cache_store=InMemoryContentOcrCacheStore(),
    )

    await first_service.scan(...)
    await second_service.scan(...)

    assert provider.reads == [("comic.cbz", "pages/0", "comic-id")]
```

Use the same scan arguments as existing tests.

**Step 2: Run test and verify failure**

Run the single test. Expected: FAIL until `_scan_resolved_target` reads durable storage before provider.

**Step 3: Implement minimal durable read-before-scan logic**

If Task 2 already added this logic, adjust only as needed.

**Step 4: Run test and verify pass**

Run the single test. Expected: PASS.

---

## Task 4: Persist `no_text` Results

**Files:**
- Modify: `tests/test_content_ocr_service.py`
- Modify: `app/services/content/ocr/content_ocr_service.py`

**Step 1: Write failing no-text persistence test**

Add a test using `_NoTextOcrProvider` where a second service returns `no_text` from durable storage without a second provider read.

**Step 2: Run test and verify failure**

Run the single new test. Expected: FAIL until `no_text` rows are saved and loaded.

**Step 3: Ensure `no_text` result is saved**

`_scan_resolved_target` already builds a `ContentOcrResult` for `no_text`; save it through the durable store exactly like `ready`.

**Step 4: Run test and verify pass**

Run the single test. Expected: PASS.

---

## Task 5: Make Batch Jobs Reuse Durable Results

**Files:**
- Modify: `tests/test_content_ocr_job_service.py`
- Modify: `app/services/content/ocr/content_ocr_job_service.py` only if needed

**Step 1: Write failing job reuse test**

Use real `ContentOcrService` with durable store. First scan page 0 manually. Then run a 1-page batch job and assert job completes with `ready_targets == 1` and provider read count remains one.

**Step 2: Run test and verify failure**

Expected: FAIL until `scan_page_for_job` reads durable storage through `ContentOcrService`.

**Step 3: Implement minimal fix**

If Task 2 wired `scan_page_for_job` through durable read-before-scan, no job service changes should be needed.

**Step 4: Run test and verify pass**

Run the single test. Expected: PASS.

---

## Task 6: Router-Level Persistence Coverage

**Files:**
- Modify: `tests/test_content_ocr_router.py`

**Step 1: Write router test**

Add a route-level test where `POST /api/content/ocr/scan` returns ready and a later `GET /api/content/ocr` returns ready from the same service/store path.

**Step 2: Run test and verify failure or pass**

Run the single router test. If service-level wiring already covers it, it may pass immediately; if so, keep it as integration coverage.

**Step 3: Fix only router wiring if needed**

Ensure route-level `content_ocr_service` and `content_ocr_job_service` still share the same service instance.

**Step 4: Run test and verify pass**

Run: `uv run pytest tests/test_content_ocr_router.py -q`

Expected: PASS.

---

## Task 7: Final Verification

**Files:**
- No code changes unless tests reveal issues.

**Step 1: Run focused backend OCR tests**

Run: `uv run pytest tests/test_content_ocr_router.py tests/test_content_ocr_job_service.py tests/test_content_ocr_service.py tests/test_content_ocr_models.py -q`

Expected: all pass.

**Step 2: Run web OCR-adjacent tests**

Run: `pnpm --filter @lumoralingo/web test:ui -- src/views/navDashboard/VisualReadingCollectionPanel.behavior.test.tsx src/views/navDashboard/CollectionSourceGrid.behavior.test.tsx`

Expected: all pass.

**Step 3: Run web API tests**

Run: `pnpm --filter @lumoralingo/web test -- src/api/comic.test.ts`

Expected: all pass.

**Step 4: Run web typecheck**

Run: `pnpm --filter @lumoralingo/web typecheck`

Expected: pass.
