# Dictionary Boundary Hardening Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Reduce residual dictionary architecture ambiguity by simplifying app-side composition, updating the single documentation source of truth, and adding a few high-signal regression guardrails.

**Architecture:** Keep the current ownership model intact. The shared package remains the canonical dictionary domain owner, the backend keeps only composition and resource-serving responsibilities, and the standalone dictionary-service remains the remote runtime host. This plan removes one unnecessary app-local subclass, updates `AGENTS.md`, and adds focused tests that protect the boundary without introducing new abstractions.

**Tech Stack:** Python, FastAPI, Pydantic, pytest, monorepo docs in Markdown

---

### Task 1: Simplify Dictionary Query Composition

**Files:**

- Modify: `app/services/dictionary/query_service.py`
- Test: `tests/test_dictionary_query_service_unit.py`

**Step 1: Write the failing test**

Add a test in `tests/test_dictionary_query_service_unit.py` that patches the shared factory path and verifies local mode returns the factory result directly.

```python
def test_create_dictionary_query_service_uses_shared_local_factory(monkeypatch):
    from app.services.dictionary import query_service

    sentinel = object()
    recorded: dict[str, object] = {}

    def _factory(*, base_dir: str):
        recorded["base_dir"] = base_dir
        return sentinel

    monkeypatch.setattr(query_service.settings, "DICTIONARY_QUERY_MODE", "local")
    monkeypatch.setattr(query_service, "create_local_query_service", _factory)

    service = query_service.create_dictionary_query_service()

    assert service is sentinel
    assert recorded == {"base_dir": "resources/dictionaries"}
```

**Step 2: Run test to verify it fails if local composition is not direct enough**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py::test_create_dictionary_query_service_uses_shared_local_factory -v`

Expected: either PASS immediately or reveal that local-mode composition still routes through unnecessary app-local code. If it already passes, continue with the cleanup and keep the test as a guardrail.

**Step 3: Write minimal implementation**

In `app/services/dictionary/query_service.py`:

- remove the app-local `LocalDictionaryQueryService` subclass if it adds no app-specific behavior
- keep imports minimal
- leave `create_dictionary_query_service()` as the only composition function
- keep `dictionary_query_service` typed as `DictionaryQueryService`

Target shape:

```python
from app.config import settings
from lumoralingo_dictionary.contracts import DictionaryQueryService
from lumoralingo_dictionary.factories import create_local_query_service

from app.services.dictionary.remote_query_service import RemoteDictionaryQueryService


def create_dictionary_query_service() -> DictionaryQueryService:
    ...
```

**Step 4: Run focused tests**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py tests/test_dictionary_service_contract.py -v`

Expected: PASS. Local and remote composition tests should still pass.

**Step 5: Commit**

```bash
git add app/services/dictionary/query_service.py tests/test_dictionary_query_service_unit.py
git commit -m "refactor: simplify dictionary query composition"
```

### Task 2: Update Long-Term Memory Source

**Files:**

- Modify: `AGENTS.md`

**Step 1: Write the failing review checklist**

Create a short checklist while editing `AGENTS.md`:

- no mention of removed `app/services/dictionary/dictionary.py`
- no mention of app-local parser/schema ownership
- explicit note that only `AGENTS.md` is the maintained source because `CLAUDE.md` and `GEMINI.md` are derived copies
- dictionary boundaries match the current code

**Step 2: Inspect current dictionary memory sections**

Review only the dictionary-related sections in `AGENTS.md` and identify stale wording.

Run: `uv run pytest tests/test_dictionary_query_service_unit.py::test_dictionary_query_service_imports_exist -v`

Expected: PASS. This is a quick sanity check before doc-only editing.

**Step 3: Write minimal documentation updates**

Update `AGENTS.md` to reflect the current dictionary model:

- shared package owns contracts, schemas, parsers, and local runtime
- app owns query composition, resource service, and managed service startup
- `POST /api/dictionary/lookup` is a compatibility adapter only
- `CLAUDE.md` and `GEMINI.md` should not be edited independently if the repo policy section can state that safely and briefly

Keep the wording short and architectural. Do not add process noise.

**Step 4: Run lightweight verification**

Run: `uv run pytest tests/test_dictionary_router_unit.py::test_lookup_adapter_maps_structured_queries_to_legacy_results -v`

Expected: PASS. This confirms the documented adapter contract still matches behavior.

**Step 5: Commit**

```bash
git add AGENTS.md
git commit -m "docs: align dictionary architecture memory"
```

### Task 3: Add Boundary Guardrail Tests

**Files:**

- Modify: `tests/test_dictionary_query_service_unit.py`
- Modify: `tests/test_dictionary_resource_service_unit.py`
- Optional Modify: `tests/test_dictionary_shared_package_install.py`

**Step 1: Write the failing tests**

Add only small, direct tests.

Candidate test A in `tests/test_dictionary_query_service_unit.py`:

```python
def test_create_dictionary_query_service_remote_mode_returns_remote_client(monkeypatch):
    from app.services.dictionary import query_service
    from app.services.dictionary.remote_query_service import RemoteDictionaryQueryService

    monkeypatch.setattr(query_service.settings, "DICTIONARY_QUERY_MODE", "remote")
    monkeypatch.setattr(
        query_service.settings,
        "DICTIONARY_SERVICE_BASE_URL",
        "http://dictionary-service:8011",
    )

    service = query_service.create_dictionary_query_service()

    assert isinstance(service, RemoteDictionaryQueryService)
```

Candidate test B in `tests/test_dictionary_resource_service_unit.py`:

```python
@pytest.mark.asyncio
async def test_dictionary_resource_service_shutdown_resets_state():
    from app.services.dictionary.resource_service import DictionaryResourceService

    service = DictionaryResourceService(base_dir="resources/dictionaries")
    service.databases.append({"name": "demo.db"})
    service.loaded = True

    await service.shutdown()

    assert service.databases == []
    assert service.loaded is False
```

Candidate test C in `tests/test_dictionary_shared_package_install.py`:

```python
def test_shared_dictionary_package_exposes_contracts_without_app_shims():
    from lumoralingo_dictionary.contracts import DictionaryQueryService

    assert DictionaryQueryService is not None
```

Only keep tests that add new protection. Avoid duplicates.

**Step 2: Run the new tests to verify failure or coverage gap**

Run each targeted node you add, for example:

`uv run pytest tests/test_dictionary_query_service_unit.py::test_create_dictionary_query_service_remote_mode_returns_remote_client -v`

Expected: FAIL only if the guardrail exposes a real gap. If the behavior already exists, keep the passing test as the guardrail.

**Step 3: Write minimal implementation if needed**

Only change code if a new guardrail reveals a real issue. Prefer no production change here unless the test exposes an actual mismatch.

**Step 4: Run the focused suite**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py tests/test_dictionary_resource_service_unit.py tests/test_dictionary_shared_package_install.py tests/test_dictionary_router_unit.py -v`

Expected: PASS.

**Step 5: Commit**

```bash
git add tests/test_dictionary_query_service_unit.py tests/test_dictionary_resource_service_unit.py tests/test_dictionary_shared_package_install.py tests/test_dictionary_router_unit.py
git commit -m "test: add dictionary boundary guardrails"
```

### Task 4: Run Final Dictionary Verification

**Files:**

- Verify only: `app/services/dictionary/query_service.py`
- Verify only: `AGENTS.md`
- Verify only: `tests/test_dictionary_query_service_unit.py`
- Verify only: `tests/test_dictionary_router_unit.py`
- Verify only: `tests/test_dictionary_resource_service_unit.py`
- Verify only: `tests/test_dictionary_service_contract.py`

**Step 1: Run the focused regression suite**

Run:

```bash
uv run pytest tests/test_dictionary_query_service_unit.py tests/test_dictionary_router_unit.py tests/test_dictionary_resource_service_unit.py tests/test_dictionary_service_contract.py tests/test_dictionary_shared_package_install.py -v
```

Expected: PASS.

**Step 2: Run one broader integration slice**

Run:

```bash
uv run pytest tests/test_dictionary.py tests/test_dictionary_microservice_routes.py tests/test_app_factory_unit.py -v
```

Expected: PASS. If failures appear, determine whether they are caused by the hardening changes or pre-existing environment issues.

**Step 3: Review worktree**

Run: `git status --short`

Expected: only the intended files are modified.

**Step 4: Commit**

```bash
git add app/services/dictionary/query_service.py AGENTS.md tests/test_dictionary_query_service_unit.py tests/test_dictionary_resource_service_unit.py tests/test_dictionary_shared_package_install.py
git commit -m "refactor: harden dictionary architecture boundaries"
```

If you already committed per task, skip this final combined commit.
