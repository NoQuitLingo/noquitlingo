# lumoralingo_dictionary Maintainability Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Reduce long-term maintenance cost for `lumoralingo_dictionary` by making the shared package the canonical owner of local dictionary runtime behavior, removing private parser coupling, and tightening package boundaries without changing external API contracts.

**Architecture:** Keep the current main-backend plus `dictionary-service` topology and preserve Collins/LDOCE response payloads. Move duplicated local runtime logic into the shared package, leave thin runtime adapters in app code, and harden the public package surface with tests before removing compatibility paths.

**Tech Stack:** Python 3.11, FastAPI, Pydantic v2, aiosqlite, httpx, pytest, uv packaging

---

## Execution Notes

- Do not change the external HTTP route shape for the main backend or `dictionary-service` in this plan.
- Do not remove the main backend's `remote` vs `local` mode switch.
- Do not commit unless the user explicitly asks.
- Prefer the smallest change that centralizes ownership.

### Task 1: Add a public redirect helper and stop relying on parser private API

**Files:**

- Modify: `packages/python/lumoralingo_dictionary/parsers/collins.py`
- Modify: `packages/python/lumoralingo_dictionary/parsers/__init__.py`
- Modify: `app/services/dictionary/query_service.py`
- Modify: `apps/services/dictionary-service/dictionary_service/services/query_service.py`
- Modify: `tests/test_collins_parser_fixes.py`
- Modify: `tests/test_dictionary_query_service_unit.py`

**Step 1: Write the failing test**

Add a test that asserts redirect extraction is available through a public function instead of an underscore-prefixed method.

```python
def test_collins_public_redirect_helper_extracts_target_word():
    from lumoralingo_dictionary.parsers import extract_collins_cross_reference

    html = """
    <div class='collins_content'>
      <div class='collins_en_cn'>
        <span class='text_gray'>see:</span>
        <a class='explain' href='entry://unequivocal#unequivocally'>unequivocal</a>
      </div>
    </div>
    """

    assert extract_collins_cross_reference(html) == "unequivocal"
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_collins_parser_fixes.py::test_collins_public_redirect_helper_extracts_target_word -v`

Expected: FAIL because the helper does not exist yet.

**Step 3: Write minimal implementation**

Expose a public helper from the shared parser module that accepts HTML, parses it internally, and returns the redirect target when present. Update both query services to call that public helper instead of `collins_parser._extract_cross_reference(...)`.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_collins_parser_fixes.py tests/test_dictionary_query_service_unit.py -v`

Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 2: Move the shared SQLite backend into the package

**Files:**

- Create: `packages/python/lumoralingo_dictionary/runtime/__init__.py`
- Create: `packages/python/lumoralingo_dictionary/runtime/backends.py`
- Modify: `packages/python/lumoralingo_dictionary/pyproject.toml`
- Modify: `app/services/dictionary/sqlite_backend.py`
- Modify: `apps/services/dictionary-service/dictionary_service/services/sqlite_backend.py`
- Modify: `tests/test_dictionary_query_service_unit.py`
- Modify: `tests/test_dictionary_microservice_query_service.py`

**Step 1: Write the failing test**

Add a shared-package-oriented test that imports the backend from the runtime package and validates metadata loading behavior.

```python
@pytest.mark.asyncio
async def test_shared_runtime_sqlite_backend_loads_source_metadata(monkeypatch):
    from lumoralingo_dictionary.runtime.backends import SQLiteDictionaryBackend

    backend = SQLiteDictionaryBackend(base_dir=r"resources/dictionaries")
    ...
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py::test_shared_runtime_sqlite_backend_loads_source_metadata -v`

Expected: FAIL because the runtime module does not exist yet.

**Step 3: Write minimal implementation**

Move the shared backend logic into `lumoralingo_dictionary.runtime.backends`. Keep the existing app and service modules as thin adapters or re-exports for compatibility.

Implementation notes:

- keep `base_dir` injectable
- keep source classification behavior unchanged
- keep per-request SQLite connections unchanged
- keep HTML decoding, link following, and post-processing behavior unchanged

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py tests/test_dictionary_microservice_query_service.py -v`

Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 3: Move the local query service into the package

**Files:**

- Create: `packages/python/lumoralingo_dictionary/runtime/query.py`
- Modify: `packages/python/lumoralingo_dictionary/runtime/__init__.py`
- Modify: `app/services/dictionary/query_service.py`
- Modify: `apps/services/dictionary-service/dictionary_service/services/query_service.py`
- Modify: `tests/test_dictionary_query_service_unit.py`
- Modify: `tests/test_dictionary_microservice_query_service.py`

**Step 1: Write the failing test**

Add a test that imports `LocalDictionaryQueryService` from the shared runtime module and verifies cache-hit logging or repeated lookup behavior.

```python
@pytest.mark.asyncio
async def test_shared_runtime_query_service_logs_lookup_outcome(caplog):
    from lumoralingo_dictionary.runtime.query import LocalDictionaryQueryService
    ...
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_microservice_query_service.py::test_shared_runtime_query_service_logs_lookup_outcome -v`

Expected: FAIL because the shared query service module does not exist yet.

**Step 3: Write minimal implementation**

Create a shared `LocalDictionaryQueryService` that owns:

- per-key single-flight
- query-result cache
- Collins redirect follow-up behavior
- LDOCE structured lookup behavior
- optional backend injection for tests

Keep runtime wrappers thin:

- main backend wrapper: chooses local vs remote implementation
- dictionary-service wrapper: constructs the shared local implementation with service settings

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py tests/test_dictionary_microservice_query_service.py -v`

Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 4: Isolate HTML rewriting policy from service-specific routes

**Files:**

- Modify: `packages/python/lumoralingo_dictionary/html.py`
- Modify: `packages/python/lumoralingo_dictionary/runtime/backends.py`
- Modify: `app/services/dictionary/dictionary.py`
- Modify: `tests/test_dictionary_query_service_unit.py`

**Step 1: Write the failing test**

Add a focused test that proves HTML rewriting can accept URL-building policy instead of hardcoding service routes.

```python
def test_process_dictionary_html_uses_injected_asset_url_policy():
    from lumoralingo_dictionary.html import process_dictionary_html

    html = "<html><head></head><body><img src='foo.png'></body></html>"
    result = process_dictionary_html(
        html,
        dict_name="Collins.db",
        subdir="collins",
        resource_url_builder=lambda path: f"/custom/resource/{path}",
        asset_url_builder=lambda path, subdir: f"/custom/assets/{subdir}/{path}",
    )
    assert "/custom/resource/foo.png" in result
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py::test_process_dictionary_html_uses_injected_asset_url_policy -v`

Expected: FAIL because the helper is currently hardcoded.

**Step 3: Write minimal implementation**

Refactor `process_dictionary_html()` so the existing route shape remains the default, but callers can inject URL builders. Keep current behavior unchanged for callers that do not pass custom builders.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py -v`

Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 5: Make cache policy explicit and shared

**Files:**

- Create: `packages/python/lumoralingo_dictionary/runtime/cache.py`
- Modify: `packages/python/lumoralingo_dictionary/runtime/query.py`
- Modify: `packages/python/lumoralingo_dictionary/parsers/collins.py`
- Modify: `packages/python/lumoralingo_dictionary/parsers/ldoce.py`
- Modify: `tests/test_dictionary_query_service_unit.py`

**Step 1: Write the failing test**

Add a test that exercises bounded cache behavior through a small configured cache size.

```python
def test_shared_runtime_cache_respects_max_size():
    from lumoralingo_dictionary.runtime.cache import BoundedResultCache

    cache = BoundedResultCache(max_size=2)
    cache.set(("a",), 1)
    cache.set(("b",), 2)
    cache.set(("c",), 3)

    assert len(cache) <= 2
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py::test_shared_runtime_cache_respects_max_size -v`

Expected: FAIL because no shared cache implementation exists.

**Step 3: Write minimal implementation**

Introduce one small shared cache helper and migrate the query-service cache first. Only migrate parser caches if doing so stays small and does not alter behavior unexpectedly.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py -v`

Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 6: Migrate call sites toward canonical shared-package imports

**Files:**

- Modify: `tests/test_collins_parser.py`
- Modify: `tests/test_collins_parser_fixes.py`
- Modify: `tests/test_ldoce_parser.py`
- Modify: `tests/test_ldoce_parser_golden.py`
- Modify: `scripts/diagnose_ldoce.py`
- Modify: `scripts/diagnose_collocations.py`
- Modify: `scripts/generate_ldoce_golden.py`
- Modify: `tests/verification/verify_dict_bugs.py`

**Step 1: Write the failing test**

Add or tighten an import test that makes the shared package path the expected path for new code.

```python
def test_dictionary_tools_use_shared_package_import_path():
    from lumoralingo_dictionary.parsers.ldoce import ldoce_parser

    assert ldoce_parser is not None
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_shared_package_install.py -v`

Expected: FAIL if supporting tests do not yet cover the canonical path or if any helper still assumes the old path.

**Step 3: Write minimal implementation**

Update tests and scripts to prefer `lumoralingo_dictionary.*` imports. Keep app-level compatibility wrappers in place for now, but stop expanding their usage.

**Step 4: Run test to verify it passes**

Run:

```bash
uv run pytest tests/test_dictionary_shared_package_install.py tests/test_collins_parser.py tests/test_collins_parser_fixes.py tests/test_ldoce_parser.py tests/test_ldoce_parser_golden.py -v
```

Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 7: Add end-to-end contract verification for both runtimes

**Files:**

- Modify: `tests/test_dictionary_microservice_routes.py`
- Modify: `tests/test_dictionary_query_service_unit.py`
- Modify: `tests/test_dictionary_microservice_query_service.py`

**Step 1: Write the failing test**

Add a contract-oriented test that verifies the main backend and dictionary-service wrappers both rely on the shared runtime behavior for redirect resolution and not-found semantics.

```python
@pytest.mark.asyncio
async def test_main_backend_and_microservice_share_collins_redirect_behavior(...):
    ...
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py tests/test_dictionary_microservice_query_service.py tests/test_dictionary_microservice_routes.py -v`

Expected: FAIL until the wrappers are aligned around the shared runtime implementation.

**Step 3: Write minimal implementation**

Tighten tests and wrapper wiring so both runtimes rely on the same shared implementation and retain the same caller-visible behavior.

**Step 4: Run test to verify it passes**

Run:

```bash
uv run pytest tests/test_dictionary_query_service_unit.py tests/test_dictionary_microservice_query_service.py tests/test_dictionary_microservice_routes.py tests/test_dictionary_shared_package_install.py -v
```

Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

## Deferred Follow-Up

These items are intentionally left out of the first implementation pass:

- moving the shared package to `src/` layout
- removing app-level compatibility shims entirely
- adding package publishing automation
- introducing cross-process cache or external metrics infrastructure

Those should be planned only after the duplicate runtime code is removed and stable.
