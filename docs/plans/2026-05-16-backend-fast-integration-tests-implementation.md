# Backend Fast Integration Tests Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.
> **Repo constraint:** Do not create commits, use git worktrees, or dispatch implementation subagents unless the user explicitly asks.

**Goal:** Add a clear backend fast integration-test layer for stable in-process FastAPI API flows that can run in the default backend gate without external services.

**Architecture:** Keep existing backend fixtures stable for the first pass. Add explicit pytest markers, update the default backend command to exclude external/manual checks, and create a `tests/integration/` suite that uses ASGI in-process requests plus SQLite-backed persistence. Do not include PostgreSQL-specific write paths or services that bypass request-scoped DB sessions in the first batch.

**Tech Stack:** pytest, pytest-asyncio, httpx `AsyncClient`, `ASGITransport`, FastAPI dependency overrides, SQLAlchemy async sessions, SQLite test database.

---

## Task 1: Register Markers And Tighten Default Backend Gate

**Files:**

- Modify: `pytest.ini`
- Modify: `scripts/test.ps1`

**Step 1: Register backend test markers**

Modify `pytest.ini`:

```ini
[pytest]
asyncio_mode = auto
asyncio_default_fixture_loop_scope = session
testpaths = tests
python_files = test_*.py
addopts = -v -ra -q
pythonpath =
    .
    apps/services/dictionary-service
markers =
    integration: fast in-process backend integration tests with no external services
    external: tests that call real external services or require external credentials
    manual: manual/live-server verification tests excluded from the default gate
env =
    DATABASE_URL=postgresql+asyncpg://postgres:gxt980613@localhost:5432/lumoralingo_practice_test
```

**Step 2: Exclude external/manual checks from default backend script**

Modify `scripts/test.ps1` line 9 from:

```powershell
uv run pytest tests --ignore=tests/e2e
```

to:

```powershell
uv run pytest tests --ignore=tests/e2e -m "not external and not manual"
```

**Step 3: Run marker sanity check**

Run:

```powershell
uv run pytest --markers
```

Expected: output includes `integration`, `external`, and `manual`.

## Task 2: Create Integration Test Helper Layer

**Files:**

- Create: `tests/integration/__init__.py`
- Create: `tests/integration/conftest.py`

**Step 1: Add package marker**

Create `tests/integration/__init__.py` as an empty file.

**Step 2: Add auth-safe ASGI client helper**

Create `tests/integration/conftest.py`:

```python
from __future__ import annotations

from collections.abc import AsyncGenerator

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_db
from app.main import app


@pytest.fixture
async def db_only_client(
    db_session: AsyncSession,
) -> AsyncGenerator[AsyncClient, None]:
    """ASGI client that keeps real auth dependencies but uses the test DB."""

    async def override_get_db():
        yield db_session

    previous_overrides = dict(app.dependency_overrides)
    app.dependency_overrides[get_db] = override_get_db

    try:
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as ac:
            yield ac
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(previous_overrides)
```

**Step 3: Run empty integration collection**

Run:

```powershell
uv run pytest tests/integration -m integration -v
```

Expected: pytest collects successfully. It may report no tests until Task 3 adds or moves the first test.

## Task 3: Move Existing Books API Test Into Integration Layer

**Files:**

- Move: `tests/test_books_api.py` -> `tests/integration/test_books_api.py`

**Step 1: Mark the moved test module as integration**

After moving the file, add near the imports:

```python
pytestmark = pytest.mark.integration
```

Keep the existing seeded `WordBook` / `WordBookEntry` flow. Do not create a duplicate test file.

**Step 2: Run moved books test**

Run:

```powershell
uv run pytest tests/integration/test_books_api.py -v
```

Expected: PASS. If it fails, fix only import/path/test setup issues unless the failure exposes a real API bug.

**Step 3: Verify old path is gone**

Run:

```powershell
git status --short
```

Expected: shows the file move, not two copies of the same test.

## Task 4: Add Auth Fast Integration Flow

**Files:**

- Create: `tests/integration/test_auth_api_flow.py`
- Read: `app/api/routers/core/auth.py`
- Read: `app/services/core/auth.py`

**Step 1: Write the failing auth flow test**

Create `tests/integration/test_auth_api_flow.py`:

```python
from __future__ import annotations

import uuid

import pytest

from app.api.routers.core import auth as auth_router

pytestmark = pytest.mark.integration


@pytest.mark.asyncio
async def test_register_login_and_me_flow(db_only_client, monkeypatch):
    monkeypatch.setattr(auth_router.settings, "ALLOW_REGISTRATION", True)
    email = f"integration-{uuid.uuid4().hex}@example.com"
    password = "abc12345"

    status_response = await db_only_client.get("/api/auth/registration-status")
    assert status_response.status_code == 200
    assert status_response.json()["registration_allowed"] is True

    register_response = await db_only_client.post(
        "/api/auth/register",
        json={"email": email, "password": password, "username": "itest_user"},
    )
    assert register_response.status_code in {200, 201}
    assert register_response.json()["email"] == email

    login_response = await db_only_client.post(
        "/api/auth/login",
        json={"email": email, "password": password},
    )
    assert login_response.status_code == 200
    token = login_response.json()["access_token"]
    assert token

    me_response = await db_only_client.get(
        "/api/auth/me", headers={"Authorization": f"Bearer {token}"}
    )
    assert me_response.status_code == 200
    assert me_response.json()["email"] == email
```

**Step 2: Run auth integration test to verify behavior**

Run:

```powershell
uv run pytest tests/integration/test_auth_api_flow.py -v
```

Expected: FAIL only if the new `db_only_client` fixture has an override issue or the response schema differs. Adjust the test to the real response shape; do not override auth dependencies.

**Step 3: Run again after any fixture/test adjustment**

Run:

```powershell
uv run pytest tests/integration/test_auth_api_flow.py -v
```

Expected: PASS.

## Task 5: Add Review API Fast Integration Flow

**Files:**

- Create: `tests/integration/test_review_api_flow.py`
- Read: `app/api/routers/learning/review.py`
- Read: `app/services/learning/review_command_service.py`
- Read: `app/models/learning/review_schemas.py`

**Step 1: Write the failing review flow test**

Create `tests/integration/test_review_api_flow.py`:

```python
from __future__ import annotations

import pytest

pytestmark = pytest.mark.integration


@pytest.mark.asyncio
async def test_create_complete_and_undo_review_flow(client):
    create_response = await client.post(
        "/api/review/create",
        json={
            "source_id": "manual:integration-review",
            "sentence_index": 0,
            "sentence_text": "Integration tests protect review behavior.",
            "highlighted_items": ["protect"],
            "difficulty_type": "vocabulary",
        },
    )
    assert create_response.status_code == 200
    item_id = create_response.json()["id"]

    random_response = await client.get("/api/review/random?limit=10")
    assert random_response.status_code == 200
    random_items = random_response.json()["items"]
    assert any(item["id"] == item_id for item in random_items)

    complete_response = await client.post(
        "/api/review/complete",
        json={"item_id": item_id, "quality": 3, "duration_ms": 100},
    )
    assert complete_response.status_code == 200
    complete_payload = complete_response.json()
    assert complete_payload["repetition"] >= 1
    assert complete_payload["new_interval"] > 0

    undo_response = await client.post("/api/review/undo")
    assert undo_response.status_code == 200
    assert undo_response.json()["id"] == item_id
```

**Step 2: Run review integration test to verify behavior**

Run:

```powershell
uv run pytest tests/integration/test_review_api_flow.py -v
```

Expected: FAIL only if schema, cache state, or fixture setup needs adjustment. Keep the source id non-EPUB to avoid content provider loading.

**Step 3: Run again after any fixture/test adjustment**

Run:

```powershell
uv run pytest tests/integration/test_review_api_flow.py -v
```

Expected: PASS.

## Task 6: Mark External And Manual Tests Explicitly

**Files:**

- Modify: `tests/test_voice_lab_integration.py`
- Modify: `tests/test_deepgram_websocket.py`
- Modify: `tests/test_elevenlabs_websocket.py`
- Modify: `tests/verification/test_realtime_session.py`
- Modify if pytest-discoverable and manual-only: `tests/verification/test_podcast_download_range.py`

**Step 1: Mark provider tests as external**

Add module-level marker to provider/credential tests:

```python
pytestmark = pytest.mark.external
```

If a file also has local API smoke tests but primarily exists for provider checks, keep the whole file external for this pass. Splitting mixed files can be a later cleanup.

**Step 2: Mark manual verification tests as manual**

Add module-level marker to manual/live-server verification tests:

```python
pytestmark = pytest.mark.manual
```

Use `manual` for tests under `tests/verification/` that are not intended for default backend runs. Use `external` as well if they call real providers.

**Step 3: Verify marker selection**

Run:

```powershell
uv run pytest -m external --collect-only -q
uv run pytest -m manual --collect-only -q
```

Expected: provider tests appear under `external`; manual verification tests appear under `manual`.

## Task 7: Document Backend Integration Testing Policy

**Files:**

- Create: `docs/playbooks/backend-testing.md`
- Modify: `AGENTS.md`

**Step 1: Write playbook**

Include:

- layer definitions
- where to place new tests
- commands
- marker policy
- default gate expectations
- external-service opt-in rule
- manual verification rule
- current SQLite-vs-Postgres limitation
- warning that services using `AsyncSessionLocal()` can bypass the request-scoped test transaction
- deferred targets: content progress and unfamiliar/proficiency

**Step 2: Update AGENTS memory**

Add a short stable memory entry pointing to `docs/playbooks/backend-testing.md`. Also correct any wording that implies the default backend pytest suite uses Postgres; current default test setup forces SQLite in `tests/conftest.py`.

**Step 3: Verify documentation consistency**

Read the updated sections to ensure paths and commands are accurate.

## Task 8: Verify Backend Fast Integration Gate

**Files:**

- No source edits expected unless tests reveal a real bug.

**Step 1: Run integration suite**

Run:

```powershell
uv run pytest tests/integration -m integration -v
```

Expected: PASS.

**Step 2: Run backend default gate**

Run:

```powershell
uv run pytest tests --ignore=tests/e2e -m "not external and not manual"
```

Expected: PASS or a clearly documented unrelated pre-existing failure.

**Step 3: Check working tree**

Run:

```powershell
git status --short
```

Expected: only intentional test/docs/config changes are present. Existing unrelated worktree changes must not be reverted.

## Deferred Work

These are intentionally not part of the first implementation pass:

- Postgres integration gate for content progress, JSONB, TIMESTAMPTZ, indexes, and PostgreSQL upserts.
- Refactor or fixture seam for proficiency services that use independent `AsyncSessionLocal()` sessions.
- Full taxonomy migration for existing `*_router_unit.py` files that already behave like API/DB integration tests.
- Backend CI workflow. Add this later if the backend fast gate should become PR-enforced rather than local/script-enforced.
