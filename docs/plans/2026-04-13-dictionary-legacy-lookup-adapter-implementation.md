# Dictionary Legacy Lookup Adapter Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Restore the legacy `POST /api/dictionary/lookup` path as a thin adapter over canonical structured dictionary query services so the frontend can keep its existing path.

**Architecture:** Add a small adapter in the dictionary router that calls `dictionary_query_service.lookup_collins` and `lookup_ldoce` with `include_raw_html=True`, then maps successful results back into the old response envelope. Keep logging and failure handling local to the adapter and do not reintroduce the old `DictionaryManager`.

**Tech Stack:** Python 3.11, FastAPI, Pydantic v2, pytest, shared package `lumoralingo-dictionary`

---

### Task 1: Add failing tests for the restored legacy lookup path

**Files:**

- Modify: `tests/test_dictionary_router_unit.py`
- Modify: `tests/test_dictionary.py`

**Step 1: Write the failing test**

Add one unit test and one route test that expect `POST /api/dictionary/lookup` to return legacy-shaped results sourced from the structured query service.

```python
@pytest.mark.asyncio
async def test_lookup_adapter_maps_structured_queries_to_legacy_results(monkeypatch):
    ...

@pytest.mark.asyncio
async def test_api_dictionary_lookup_uses_structured_query_adapter(client):
    ...
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_router_unit.py::test_lookup_adapter_maps_structured_queries_to_legacy_results tests/test_dictionary.py::test_api_dictionary_lookup_uses_structured_query_adapter -v`
Expected: FAIL because the route is currently absent.

**Step 3: Write minimal implementation**

Implement only enough adapter behavior to satisfy the tests.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_dictionary_router_unit.py tests/test_dictionary.py -v`
Expected: PASS.

**Step 5: Commit**

```bash
git add app/api/routers/learning/dictionary.py tests/test_dictionary_router_unit.py tests/test_dictionary.py
git commit -m "feat: restore legacy dictionary lookup adapter"
```

### Task 2: Cover adapter failure behavior and finish docs alignment

**Files:**

- Modify: `tests/test_dictionary_router_unit.py`
- Modify: `AGENTS.md`

**Step 1: Write the failing test**

Add a focused test that both source failures yield an empty result envelope plus error field.

```python
@pytest.mark.asyncio
async def test_lookup_adapter_returns_empty_results_when_all_sources_fail(monkeypatch):
    ...
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_router_unit.py::test_lookup_adapter_returns_empty_results_when_all_sources_fail -v`
Expected: FAIL until the adapter handles aggregate failure.

**Step 3: Write minimal implementation**

- Add failure handling and logging.
- Update docs to describe the retained legacy path as a thin adapter, not a manager-backed implementation.

**Step 4: Run final verification**

Run: `uv run pytest tests/test_dictionary_package_build.py tests/test_dictionary_shared_package_install.py tests/test_dictionary_query_service_unit.py tests/test_dictionary_service_contract.py tests/test_dictionary_microservice_query_service.py tests/test_dictionary_microservice_routes.py tests/test_dictionary_router_unit.py tests/test_dictionary.py tests/test_app_factory_unit.py tests/test_dictionary_resource_service_unit.py tests/test_collins_parser_fixes.py -v`
Expected: PASS.

**Step 5: Commit**

```bash
git add AGENTS.md app/api/routers/learning/dictionary.py tests/test_dictionary_router_unit.py tests/test_dictionary.py
git commit -m "test: cover legacy dictionary lookup adapter"
```
