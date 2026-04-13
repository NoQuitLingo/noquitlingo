# Dictionary Legacy Manager Removal Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Remove the backend legacy `DictionaryManager` implementation center and replace it with a narrow dictionary resource service while deleting the legacy HTML aggregation lookup API.

**Architecture:** Keep structured dictionary queries owned by the shared package and app query composition module. Add an app-level resource service for asset lifecycle and resource retrieval only. Remove `app/services/dictionary/dictionary.py` and `POST /api/dictionary/lookup`, then migrate tests and scripts to the new ownership boundary.

**Tech Stack:** Python 3.11, FastAPI, aiosqlite, pytest, shared package `lumoralingo-dictionary`

---

### Task 1: Add a narrow dictionary resource service

**Files:**

- Create: `app/services/dictionary/resource_service.py`
- Test: `tests/test_dictionary_resource_service_unit.py`

**Step 1: Write the failing test**

Add a focused unit test for resource metadata loading and resource retrieval.

```python
@pytest.mark.asyncio
async def test_dictionary_resource_service_loads_sqlite_sources_and_reads_resource(monkeypatch):
    service = DictionaryResourceService(base_dir="resources/dictionaries")
    ...
    await service.load()
    content, media_type = await service.get_resource("sound.wav")
    assert content == b"data"
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_resource_service_unit.py::test_dictionary_resource_service_loads_sqlite_sources_and_reads_resource -v`
Expected: FAIL because the service does not exist yet.

**Step 3: Write minimal implementation**

- Extract the resource-only parts of `DictionaryManager` into the new service.
- Keep only load, shutdown, and `get_resource(path)`.
- Reuse current SQLite and legacy MDD resource behavior where needed.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_dictionary_resource_service_unit.py -v`
Expected: PASS.

**Step 5: Commit**

```bash
git add app/services/dictionary/resource_service.py tests/test_dictionary_resource_service_unit.py
git commit -m "refactor: add dictionary resource service"
```

### Task 2: Remove legacy lookup route and wire routers to the new resource service

**Files:**

- Modify: `app/api/routers/learning/dictionary.py`
- Modify: `tests/test_dictionary_router_unit.py`
- Modify: `tests/test_dictionary.py`

**Step 1: Write the failing test**

Add a router test that expects the legacy lookup handler to be absent while resource handlers still work.

```python
def test_dictionary_router_no_longer_exposes_legacy_lookup_handler():
    assert not hasattr(router, "api_dict_lookup")
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_router_unit.py::test_dictionary_router_no_longer_exposes_legacy_lookup_handler -v`
Expected: FAIL because the handler still exists.

**Step 3: Write minimal implementation**

- Remove `DictionaryLookupRequest` and `api_dict_lookup`.
- Replace `dict_manager.get_resource(...)` usage with the new resource service.
- Keep `/dict-assets` and `/dict/resource` unchanged externally.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_dictionary_router_unit.py tests/test_dictionary.py -v`
Expected: PASS.

**Step 5: Commit**

```bash
git add app/api/routers/learning/dictionary.py tests/test_dictionary_router_unit.py tests/test_dictionary.py
git commit -m "refactor: remove legacy dictionary lookup route"
```

### Task 3: Move app lifecycle wiring to the resource service

**Files:**

- Modify: `app/app_factory.py`
- Modify: `tests/test_app_factory_unit.py`

**Step 1: Write the failing test**

Add a test that app startup and shutdown use the resource service object instead of `dict_manager`.

```python
@pytest.mark.asyncio
async def test_app_factory_uses_dictionary_resource_service_lifecycle(monkeypatch):
    ...
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_app_factory_unit.py::test_app_factory_uses_dictionary_resource_service_lifecycle -v`
Expected: FAIL because the factory still imports `dict_manager`.

**Step 3: Write minimal implementation**

- Replace `dict_manager` lifecycle calls with the new resource service.
- Keep all other startup/shutdown behavior unchanged.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_app_factory_unit.py -v`
Expected: PASS.

**Step 5: Commit**

```bash
git add app/app_factory.py tests/test_app_factory_unit.py
git commit -m "refactor: move dictionary lifecycle to resource service"
```

### Task 4: Remove the legacy manager module and migrate remaining tests/scripts

**Files:**

- Delete: `app/services/dictionary/dictionary.py`
- Modify: `tests/verification/verify_dict_bugs.py`
- Modify: `tests/verification/verify_content_feeder.py`
- Modify: `scripts/generate_ldoce_golden.py`
- Modify: `scripts/extract_ldoce_samples.py`
- Modify: any remaining references found by search

**Step 1: Write the failing test**

Add or update tests so no remaining code path imports `app.services.dictionary.dictionary`.

```python
def test_no_remaining_legacy_dictionary_manager_imports():
    assert True
```

Use search-guided verification for this task.

**Step 2: Run verification to confirm imports still exist**

Run: `uv run pytest tests/test_dictionary_router_unit.py tests/test_dictionary.py tests/test_app_factory_unit.py -v`
Expected: FAIL or import errors until references are migrated.

**Step 3: Write minimal implementation**

- Delete the legacy manager module.
- Update scripts and verification helpers to use structured query paths or the new resource service.
- Remove stale imports and comments that still describe `dict_manager.lookup(...)`.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_dictionary_router_unit.py tests/test_dictionary.py tests/test_app_factory_unit.py tests/test_dictionary_resource_service_unit.py -v`
Expected: PASS.

**Step 5: Commit**

```bash
git add app/services/dictionary/resource_service.py app/api/routers/learning/dictionary.py app/app_factory.py tests scripts
git commit -m "refactor: delete legacy dictionary manager"
```

### Task 5: Update docs and run final dictionary verification

**Files:**

- Modify: `AGENTS.md`
- Modify: any docs mentioning `DictionaryManager` or legacy lookup API

**Step 1: Write the failing doc/test check**

Define the expected new rule in docs before editing:

```text
The app owns dictionary resource serving only. Structured dictionary query ownership lives in the shared package and app composition layer.
```

**Step 2: Run focused verification before doc edits**

Run: `uv run pytest tests/test_dictionary_resource_service_unit.py tests/test_dictionary_router_unit.py tests/test_dictionary.py tests/test_app_factory_unit.py -v`
Expected: PASS or current truthful state.

**Step 3: Write minimal implementation**

- Update docs to remove `DictionaryManager` as a maintained concept.
- Document the new resource-service-only app boundary.

**Step 4: Run final verification**

Run: `uv run pytest tests/test_dictionary_package_build.py tests/test_dictionary_shared_package_install.py tests/test_dictionary_query_service_unit.py tests/test_dictionary_service_contract.py tests/test_dictionary_microservice_query_service.py tests/test_dictionary_microservice_routes.py tests/test_dictionary_router_unit.py tests/test_dictionary.py tests/test_app_factory_unit.py tests/test_dictionary_resource_service_unit.py tests/test_collins_parser_fixes.py -v`
Expected: PASS.

**Step 5: Commit**

```bash
git add AGENTS.md tests docs
git commit -m "docs: document dictionary resource service boundary"
```
