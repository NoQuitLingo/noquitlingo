# Dictionary Query Service Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Introduce a source-aware dictionary query service that removes the shared SQLite connection bottleneck, centralizes caching and single-flight deduplication, and keeps existing dictionary API routes unchanged.

**Architecture:** Add a service boundary between routers and storage/parsers. The new `LocalDictionaryQueryService` will own source-aware lookup, cache, and in-flight deduplication, while a `SQLiteDictionaryBackend` will own raw SQLite access, redirect following, and HTML processing. Existing routes will call the new service and return the same response schemas as before.

**Tech Stack:** FastAPI, Python asyncio, aiosqlite, BeautifulSoup, pytest, pytest-asyncio

---

### Task 1: Add service and backend module skeletons

**Files:**

- Create: `app/services/dictionary/query_service.py`
- Create: `app/services/dictionary/sqlite_backend.py`
- Modify: `app/services/dictionary/__init__.py`
- Test: `tests/test_dictionary_query_service_unit.py`

**Step 1: Write the failing test**

Add a new unit test file that imports `dictionary_query_service` and `SQLiteDictionaryBackend` from their final module paths.

```python
def test_dictionary_query_service_imports_exist():
    from app.services.dictionary.query_service import dictionary_query_service
    from app.services.dictionary.sqlite_backend import SQLiteDictionaryBackend

    assert dictionary_query_service is not None
    assert SQLiteDictionaryBackend is not None
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py::test_dictionary_query_service_imports_exist -v`
Expected: FAIL with import error because modules do not exist yet.

**Step 3: Write minimal implementation**

Create the new modules with minimal class/function placeholders:

- `DictionaryQueryService` protocol or base class
- `LocalDictionaryQueryService`
- `SQLiteDictionaryBackend`
- `dictionary_query_service` singleton placeholder

Export the new modules from `app/services/dictionary/__init__.py` only if that file already exposes service-level imports; otherwise keep it minimal.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py::test_dictionary_query_service_imports_exist -v`
Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 2: Move SQLite dictionary discovery metadata out of hot query path

**Files:**

- Modify: `app/services/dictionary/sqlite_backend.py`
- Test: `tests/test_dictionary_service_unit.py`
- Test: `tests/test_dictionary_query_service_unit.py`

**Step 1: Write the failing test**

Add unit tests that verify backend startup metadata contains source-specific database records without requiring shared live query connections on the object.

```python
@pytest.mark.asyncio
async def test_sqlite_backend_loads_source_metadata_without_shared_connections(monkeypatch):
    backend = SQLiteDictionaryBackend()
    # monkeypatch os.walk / sqlite discovery helpers
    await backend.load()
    assert backend.is_loaded is True
    assert backend.sources["collins"]
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py::test_sqlite_backend_loads_source_metadata_without_shared_connections -v`
Expected: FAIL because backend metadata API is not implemented.

**Step 3: Write minimal implementation**

Implement backend discovery with these rules:

- Startup stores source metadata such as db path, dictionary name, and asset subdir.
- Do not keep one long-lived `aiosqlite` query connection per database for normal lookup flow.
- Add simple source classification logic based on dictionary filename.

Keep source map explicit:

- `collins` -> matching Collins db entries
- `ldoce` -> matching LDOCE/Longman db entries

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py::test_sqlite_backend_loads_source_metadata_without_shared_connections -v`
Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 3: Implement source-aware raw HTML lookup in backend

**Files:**

- Modify: `app/services/dictionary/sqlite_backend.py`
- Test: `tests/test_dictionary_query_service_unit.py`

**Step 1: Write the failing test**

Add tests that verify backend lookup only touches the requested source and returns processed HTML for that source.

```python
@pytest.mark.asyncio
async def test_lookup_html_only_reads_requested_source(monkeypatch):
    backend = SQLiteDictionaryBackend()
    # seed backend.sources with one collins and one ldoce fake db record
    html = await backend.lookup_html("collins", "mucus")
    assert html == "<html>collins</html>"
    assert ldoce_query_call_count == 0
```

Add another test for redirect handling within the same source.

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py::test_lookup_html_only_reads_requested_source -v`
Expected: FAIL because source-aware lookup is not implemented yet.

**Step 3: Write minimal implementation**

Implement in backend:

- `lookup_html(source, word)`
- short-lived SQLite read connection per lookup, or a tiny helper that opens/closes per lookup
- exact word / `word_lower` query
- redirect following for `@@@LINK=` within same source
- existing HTML rewrite behavior from current `_process_html`

Keep helper extraction small. Reuse current processing behavior instead of redesigning HTML rewriting.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py::test_lookup_html_only_reads_requested_source -v`
Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 4: Implement service-layer cache and single-flight for Collins

**Files:**

- Modify: `app/services/dictionary/query_service.py`
- Test: `tests/test_dictionary_query_service_unit.py`

**Step 1: Write the failing test**

Add tests for:

- cache key includes source and `include_raw_html`
- concurrent identical Collins requests share one backend call

```python
@pytest.mark.asyncio
async def test_lookup_collins_deduplicates_inflight_requests(monkeypatch):
    call_count = 0

    async def fake_lookup_html(source, word):
        nonlocal call_count
        call_count += 1
        await asyncio.sleep(0.01)
        return COLLINS_HTML

    service = LocalDictionaryQueryService(...)
    first, second = await asyncio.gather(
        service.lookup_collins("mucus"),
        service.lookup_collins("mucus"),
    )

    assert first.found is True
    assert second.found is True
    assert call_count == 1
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py::test_lookup_collins_deduplicates_inflight_requests -v`
Expected: FAIL because no cache/single-flight exists.

**Step 3: Write minimal implementation**

Implement in `LocalDictionaryQueryService`:

- internal result cache keyed by `(source, word.lower(), include_raw_html)`
- internal in-flight task map keyed the same way
- `lookup_collins(...)` that calls backend once, parses Collins HTML once, returns `CollinsWord`
- cleanup in-flight entry in `finally`

Use the existing `collins_parser` and preserve current `found=False` fallback behavior.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py::test_lookup_collins_deduplicates_inflight_requests -v`
Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 5: Implement service-layer cache and single-flight for LDOCE

**Files:**

- Modify: `app/services/dictionary/query_service.py`
- Test: `tests/test_dictionary_query_service_unit.py`

**Step 1: Write the failing test**

Add equivalent LDOCE tests to verify:

- source-aware cache separation from Collins
- concurrent identical LDOCE requests share one backend call

```python
@pytest.mark.asyncio
async def test_lookup_ldoce_uses_source_scoped_cache(monkeypatch):
    service = LocalDictionaryQueryService(...)
    await service.lookup_ldoce("mucus")
    await service.lookup_collins("mucus")
    assert backend_call_count == 2
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py::test_lookup_ldoce_uses_source_scoped_cache -v`
Expected: FAIL because LDOCE path is not implemented or cache is not source-scoped.

**Step 3: Write minimal implementation**

Implement `lookup_ldoce(...)` using the same service machinery and existing `ldoce_parser`.

Make sure:

- cache keys do not collide across sources
- include_raw_html variants are separated
- parser failures still return `LDOCEWord(word=word, found=False)`

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py::test_lookup_ldoce_uses_source_scoped_cache -v`
Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 6: Preserve Collins cross-reference behavior in the new service

**Files:**

- Modify: `app/services/dictionary/query_service.py`
- Modify: `app/api/routers/learning/dictionary.py`
- Test: `tests/test_dictionary_router_unit.py`
- Test: `tests/test_dictionary_query_service_unit.py`

**Step 1: Write the failing test**

Add a service-level or router-level test that covers the existing Collins cross-reference behavior.

```python
@pytest.mark.asyncio
async def test_lookup_collins_follows_cross_reference_when_entry_has_no_senses(monkeypatch):
    service = LocalDictionaryQueryService(...)
    result = await service.lookup_collins("alias")
    assert result.found is True
    assert result.entry is not None
    assert len(result.entry.senses) > 0
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py::test_lookup_collins_follows_cross_reference_when_entry_has_no_senses -v`
Expected: FAIL because the recursion/cross-reference behavior is not yet preserved.

**Step 3: Write minimal implementation**

Move the existing Collins cross-reference logic out of router internals and into the service implementation.

Keep the same behavior:

- max recursion depth
- use parsed Collins entry to detect empty senses
- extract cross-reference target from Collins HTML
- return referenced entry while preserving original queried word

The router should stop owning this logic.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py::test_lookup_collins_follows_cross_reference_when_entry_has_no_senses -v`
Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 7: Rewire dictionary routes to use the new service boundary

**Files:**

- Modify: `app/api/routers/learning/dictionary.py`
- Test: `tests/test_dictionary_router_unit.py`

**Step 1: Write the failing test**

Add router tests that verify route handlers delegate to `dictionary_query_service` and no longer depend on `dict_manager.lookup` for normal route flow.

```python
@pytest.mark.asyncio
async def test_get_collins_word_delegates_to_query_service(monkeypatch):
    called = False

    async def fake_lookup(word, include_raw_html=False):
        nonlocal called
        called = True
        return CollinsWord(word=word, found=False)

    monkeypatch.setattr(router, "dictionary_query_service", Stub(...))
    await router.get_collins_word("mucus")
    assert called is True
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_router_unit.py::test_get_collins_word_delegates_to_query_service -v`
Expected: FAIL because router still calls old internals.

**Step 3: Write minimal implementation**

Update routes so that:

- `get_collins_word` calls `dictionary_query_service.lookup_collins`
- `get_ldoce_word` calls `dictionary_query_service.lookup_ldoce`
- unified route dispatches to those service methods

Keep public route signatures and response models unchanged.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_dictionary_router_unit.py::test_get_collins_word_delegates_to_query_service -v`
Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 8: Remove or narrow old manager responsibilities

**Files:**

- Modify: `app/services/dictionary/dictionary.py`
- Test: `tests/test_dictionary_service_unit.py`

**Step 1: Write the failing test**

Add tests that lock in the new responsibility split. For example, old all-dictionary `lookup()` should either become unused compatibility code or a thin adapter around the new backend.

```python
def test_legacy_dictionary_manager_no_longer_owns_route_level_lookup_policy():
    manager = DictionaryManager()
    assert not hasattr(manager, "_lookup_cache") or manager.lookup_policy_is_legacy_only
```

If a compatibility adapter is simpler, test that it delegates rather than duplicating source-aware routing logic.

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_service_unit.py -v`
Expected: at least one failure showing old responsibilities still leak into manager behavior.

**Step 3: Write minimal implementation**

Reduce `DictionaryManager` to one of these two shapes:

- compatibility wrapper for old callers not yet migrated, or
- startup/shutdown helper retained only where still necessary

Do not leave duplicate source-aware cache and lookup logic in both places.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_dictionary_service_unit.py -v`
Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 9: Run focused regression suite

**Files:**

- Test: `tests/test_dictionary_query_service_unit.py`
- Test: `tests/test_dictionary_router_unit.py`
- Test: `tests/test_dictionary_service_unit.py`
- Test: `tests/test_collins_parser.py`
- Test: `tests/test_ldoce_parser.py`

**Step 1: Run focused dictionary tests**

Run:

```bash
uv run pytest tests/test_dictionary_query_service_unit.py tests/test_dictionary_router_unit.py tests/test_dictionary_service_unit.py tests/test_collins_parser.py tests/test_ldoce_parser.py -v
```

Expected: PASS.

**Step 2: Investigate any failures before broadening scope**

If failures occur, fix only the minimal root cause and rerun the same focused suite.

**Step 3: Run a broader backend safety net**

Run:

```bash
uv run pytest tests/test_app_factory_unit.py -v
```

Expected: PASS.

**Step 4: Record verification notes**

Capture which tests passed and any known residual risk, especially around real-world SQLite concurrency not covered by unit tests.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 10: Prepare remote-service follow-up seam

**Files:**

- Modify: `app/services/dictionary/query_service.py`
- Optional Create: `app/services/dictionary/remote_query_service.py`
- Optional Test: `tests/test_dictionary_query_service_unit.py`

**Step 1: Write the failing test**

If the interface shape is still too local-only, add a small test that verifies a configurable implementation seam exists.

```python
def test_dictionary_query_service_can_be_swapped_by_implementation():
    service = get_dictionary_query_service()
    assert hasattr(service, "lookup_collins")
    assert hasattr(service, "lookup_ldoce")
```

**Step 2: Run test to verify it fails if needed**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py::test_dictionary_query_service_can_be_swapped_by_implementation -v`
Expected: FAIL only if there is no stable implementation seam yet.

**Step 3: Write minimal implementation**

Make the singleton creation path implementation-oriented instead of storage-oriented so a later remote implementation can plug in without router changes.

This can be as small as:

- a factory helper
- a clearly named singleton interface variable
- an optional remote-service placeholder module

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py::test_dictionary_query_service_can_be_swapped_by_implementation -v`
Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.
