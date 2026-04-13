# UTC-Aware Datetime Governance Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Unify server-side datetime handling around UTC-aware instants so storage, Python runtime behavior, and aggregate ordering all use one consistent contract.

**Architecture:** Introduce one shared datetime utility for UTC-aware creation and normalization, migrate server-side instant ORM columns to `TIMESTAMP(timezone=True)` using explicit per-column source-timezone assumptions, and update active services to stop writing or comparing naive datetimes. Verification includes regression tests for mixed-source ordering and focused migration-safe service coverage.

**Tech Stack:** Python, FastAPI, SQLAlchemy, Alembic, PostgreSQL, pytest

---

### Task 1: Add shared UTC datetime utility

**Files:**

- Create: `app/core/datetime_utils.py`
- Test: `tests/test_datetime_utils_unit.py`

**Step 1: Write failing tests**

Cover:

- `utc_now()` returns aware UTC datetime
- `ensure_utc_datetime()` preserves UTC instant for aware input
- `ensure_utc_datetime()` upgrades naive input to UTC-aware without shifting wall clock
- `normalize_instant_for_ordering()` returns comparable aware UTC value for `None`, naive, and aware inputs

**Step 2: Run tests to verify failure**

Run: `uv run pytest tests/test_datetime_utils_unit.py -q`

**Step 3: Write minimal implementation**

Implement only the small helper surface needed by active services.

**Step 4: Re-run tests**

Run: `uv run pytest tests/test_datetime_utils_unit.py -q`

**Step 5: Commit**

`git commit -m "refactor: add utc datetime helpers"`

### Task 2: Convert active server-instant ORM columns to `TIMESTAMP(timezone=True)`

**Files:**

- Modify: `app/models/auth/user_orm.py`
- Modify: `app/models/content/content_orm.py`
- Modify: `app/models/content/podcast_orm.py`
- Modify: `app/models/learning/learning_orm.py`
- Modify: `app/models/learning/review_orm.py`
- Modify: `app/models/voice/voice_orm.py`
- Modify: `app/models/ai_tools/cache_orm.py`
- Create: `alembic/versions/<new_revision>_convert_remaining_server_instants_to_timestamptz.py`

**Step 1: Inventory and classify each converted column**

Document for the migration whether each historical column should be interpreted as `Asia/Shanghai` wall clock or UTC instant.

**Step 2: Write migration-safe tests if practical for high-risk columns**

Add focused tests around services most sensitive to converted columns.

**Step 3: Update ORM definitions**

Change server-instant columns to `TIMESTAMP(timezone=True)`.

**Step 4: Write Alembic migration**

Follow the existing timestamptz migration pattern and keep per-column rationale explicit.

**Step 5: Verify migration shape**

Run: `uv run alembic upgrade head`

**Step 6: Commit**

`git commit -m "refactor: standardize server instants as timestamptz"`

### Task 3: Update active write paths to emit aware UTC datetimes

**Files:**

- Modify: `app/api/routers/learning/review.py`
- Modify: `app/api/routers/learning/sentence_study.py`
- Modify: `app/api/routers/learning/vocabulary.py`
- Modify: `app/database/reading.py`
- Modify: `app/services/content/podcast_feed_service.py`
- Modify: `app/services/content/podcast_playback_state_service.py`
- Modify: `app/services/content/podcast_service.py`
- Modify: `app/services/content/podcast_trending.py`
- Modify: `app/services/content/source_subscription_downloads.py`
- Modify: `app/services/content/source_subscription_service.py`
- Modify: `app/services/core/auth.py`
- Modify: `app/services/learning/review_command_service.py`
- Modify: `app/services/learning/review_service.py`
- Modify: `app/services/learning/sentence_study_recording_service.py`
- Modify: `app/services/learning/sentence_study_service.py`
- Modify: `app/services/learning/user_activity_query_service.py`
- Modify: `app/services/learning/user_activity_service.py`
- Modify: `app/services/learning/unfamiliar_items_pipeline.py`
- Modify: `app/services/learning/vocabulary_service.py`
- Modify: `app/services/learning/vocabulary_usage_pipeline.py`
- Modify: `app/services/aui/aui_events.py`

**Step 1: Replace direct `datetime.utcnow()` writes in active code paths**

Use the shared helper instead of ad-hoc naive creation.

**Step 2: Remove duplicated normalization helpers where shared helper is sufficient**

Keep code minimal; only retain domain-specific helpers if they add real behavior beyond UTC normalization.

**Step 3: Run focused tests for touched domains**

Run: `uv run pytest tests/test_vocabulary_usage_pipeline_unit.py tests/test_vocabulary_service_unit.py tests/test_vocabulary_router_unit.py -q`

**Step 4: Commit**

`git commit -m "refactor: use utc-aware datetimes in active services"`

### Task 4: Fix comparison and ordering paths that aggregate mixed sources

**Files:**

- Modify: `app/services/learning/vocabulary_usage_pipeline.py`
- Modify: `app/services/learning/unfamiliar_items_pipeline.py`
- Modify: `app/services/content/continue_items_service.py`
- Modify: `app/services/content/source_subscription_downloads.py`
- Modify: `app/services/learning/user_activity_service.py`
- Test: `tests/test_vocabulary_usage_pipeline_unit.py`
- Test: `tests/test_unfamiliar_items_pipeline_unit.py`
- Test: `tests/test_continue_items_service_unit.py`

**Step 1: Write failing regression tests**

Add mixed aware/naive ordering/comparison cases for each affected path.

**Step 2: Run tests to verify failure**

Run the targeted failing tests individually.

**Step 3: Implement normalization through shared helper**

Make comparison and sorting code operate on one comparable UTC-aware semantic value.

**Step 4: Re-run focused tests**

Run: `uv run pytest tests/test_vocabulary_usage_pipeline_unit.py tests/test_unfamiliar_items_pipeline_unit.py tests/test_continue_items_service_unit.py -q`

**Step 5: Commit**

`git commit -m "fix: normalize datetime ordering across aggregates"`

### Task 5: Update memory docs and timestamp contract

**Files:**

- Modify: `AGENTS.md`

**Step 1: Add explicit UTC-aware timestamp contract**

Document that server-side instants use UTC-aware semantics end-to-end and new code must avoid naive datetime writes.

**Step 2: Mention migration precedent and comparison rule**

Clarify that mixed-source aggregation must normalize before ordering if legacy data can still surface.

**Step 3: Commit**

`git commit -m "docs: record utc-aware datetime contract"`

### Task 6: Verification

**Files:**

- Test: `tests/test_datetime_utils_unit.py`
- Test: `tests/test_vocabulary_usage_pipeline_unit.py`
- Test: `tests/test_unfamiliar_items_pipeline_unit.py`
- Test: `tests/test_vocabulary_service_unit.py`
- Test: `tests/test_vocabulary_router_unit.py`
- Test: `tests/test_continue_items_service_unit.py`
- Test: any newly added targeted tests for review/user activity/downloads if needed

**Step 1: Run focused backend test suite**

Run:

`uv run pytest tests/test_datetime_utils_unit.py tests/test_vocabulary_usage_pipeline_unit.py tests/test_unfamiliar_items_pipeline_unit.py tests/test_vocabulary_service_unit.py tests/test_vocabulary_router_unit.py tests/test_continue_items_service_unit.py -q`

**Step 2: Run broader affected-surface tests**

Run a broader slice if touched files have existing coverage.

**Step 3: Run migration verification**

Run: `uv run alembic upgrade head`

**Step 4: Review git diff and ensure no naive datetime writes remain in touched paths**

Run: `git diff --stat` and targeted `rg` checks.

**Step 5: Final commit if needed**

Use a commit message that reflects the final integrated timestamp-governance work.
