# Dictionary Package Contract Boundary Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Turn `lumoralingo_dictionary` into the canonical dictionary contract package for the repo while keeping code in the monorepo and making the package suitable for private publishing.

**Architecture:** Promote dictionary contracts into the shared package, convert the package to a standard `src/` layout, make app code depend on shared contracts instead of app-local shims, and strengthen package-level verification. Keep `dictionary-service` as an app inside this repo and preserve current Collins/LDOCE response schemas.

**Tech Stack:** Python 3.11, setuptools, FastAPI, Pydantic v2, httpx, aiosqlite, pytest, uv

---

### Task 1: Move `lumoralingo_dictionary` to `src/` layout

**Files:**

- Create: `packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/__init__.py`
- Create: `packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/contracts/__init__.py`
- Move: `packages/python/lumoralingo_dictionary/*.py`
- Move: `packages/python/lumoralingo_dictionary/parsers/`
- Move: `packages/python/lumoralingo_dictionary/schemas/`
- Move: `packages/python/lumoralingo_dictionary/runtime/`
- Modify: `packages/python/lumoralingo_dictionary/pyproject.toml`
- Test: `tests/test_dictionary_shared_package_install.py`

**Step 1: Write the failing test**

Extend the package smoke test so it imports from the installed top-level package and from the new contract namespace.

```python
def test_shared_dictionary_package_imports_contracts_and_runtime():
    from lumoralingo_dictionary.contracts import DictionaryQueryService
    from lumoralingo_dictionary.runtime.query import LocalDictionaryQueryService

    assert DictionaryQueryService is not None
    assert LocalDictionaryQueryService is not None
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_shared_package_install.py::test_shared_dictionary_package_imports_contracts_and_runtime -v`
Expected: FAIL because `contracts` does not exist yet or package discovery is incomplete.

**Step 3: Write minimal implementation**

- Create `src/lumoralingo_dictionary/` and move current package modules under it.
- Update `pyproject.toml` to use standard `package-dir = {"" = "src"}` and package discovery under `src`.
- Keep imports consistent after the move.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_dictionary_shared_package_install.py -v`
Expected: PASS.

**Step 5: Commit**

```bash
git add packages/python/lumoralingo_dictionary tests/test_dictionary_shared_package_install.py
git commit -m "refactor: adopt src layout for dictionary package"
```

### Task 2: Add canonical shared contracts

**Files:**

- Create: `packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/contracts/query.py`
- Create: `packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/contracts/backend.py`
- Modify: `packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/contracts/__init__.py`
- Modify: `packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/runtime/query.py`
- Modify: `packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/runtime/backends.py`
- Test: `tests/test_dictionary_query_service_unit.py`

**Step 1: Write the failing test**

Add a test that asserts local runtime classes satisfy the shared contracts.

```python
def test_shared_local_runtime_uses_canonical_contract_types():
    from lumoralingo_dictionary.contracts import DictionaryBackend, DictionaryQueryService
    from lumoralingo_dictionary.runtime.backends import SQLiteDictionaryBackend
    from lumoralingo_dictionary.runtime.query import LocalDictionaryQueryService

    assert DictionaryBackend is not None
    assert DictionaryQueryService is not None
    assert SQLiteDictionaryBackend is not None
    assert LocalDictionaryQueryService is not None
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py::test_shared_local_runtime_uses_canonical_contract_types -v`
Expected: FAIL because shared contracts are not defined yet.

**Step 3: Write minimal implementation**

- Define `DictionarySource`, `DictionaryBackend`, and `DictionaryQueryService` in the shared package.
- Update runtime modules to import and implement those shared contracts.
- Remove duplicate protocol declarations from shared runtime modules where possible.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py -v`
Expected: PASS.

**Step 5: Commit**

```bash
git add packages/python/lumoralingo_dictionary tests/test_dictionary_query_service_unit.py
git commit -m "refactor: add shared dictionary contracts"
```

### Task 3: Convert app composition to depend on shared contracts

**Files:**

- Modify: `app/services/dictionary/query_service.py`
- Modify: `app/services/dictionary/remote_query_service.py`
- Modify: `app/api/routers/learning/dictionary.py`
- Modify: `app/api/routers/ai_tools/inspect.py`
- Modify: `app/services/aui/vocabulary.py`
- Modify: `app/services/ai_tools/agent_functions.py`
- Modify: `app/services/ai_tools/context_service.py`
- Modify: `app/services/content/content_feeder.py`
- Test: `tests/test_dictionary_query_service_unit.py`
- Test: `tests/test_dictionary_service_contract.py`

**Step 1: Write the failing test**

Add a test that the app factory returns a value typed against the shared contract and no longer defines an app-local duplicate protocol.

```python
def test_app_dictionary_query_service_uses_shared_contract():
    from app.services.dictionary.query_service import create_dictionary_query_service
    from lumoralingo_dictionary.contracts import DictionaryQueryService

    service = create_dictionary_query_service()
    assert isinstance(service, DictionaryQueryService)
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py::test_app_dictionary_query_service_uses_shared_contract -v`
Expected: FAIL because the app module still defines its own protocol or cannot satisfy runtime-checkable validation.

**Step 3: Write minimal implementation**

- Replace the app-local `DictionaryQueryService` protocol with the shared package contract.
- If runtime `isinstance` checks are needed, make the shared protocol runtime-checkable.
- Keep `app/services/dictionary/query_service.py` as composition-only.
- Keep `RemoteDictionaryQueryService` as an implementation of the shared query contract.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py tests/test_dictionary_service_contract.py -v`
Expected: PASS.

**Step 5: Commit**

```bash
git add app/services/dictionary app/api/routers/learning/dictionary.py app/api/routers/ai_tools/inspect.py app/services/aui/vocabulary.py app/services/ai_tools/agent_functions.py app/services/ai_tools/context_service.py app/services/content/content_feeder.py tests/test_dictionary_query_service_unit.py tests/test_dictionary_service_contract.py
git commit -m "refactor: make app depend on shared dictionary contracts"
```

### Task 4: Remove app-level schema and parser shim imports

**Files:**

- Modify: `tests/test_dictionary_query_service_unit.py`
- Modify: `tests/test_dictionary_router_unit.py`
- Modify: any remaining dictionary-related app modules importing `app.models.dictionary.*`
- Delete or rewrite: `app/models/dictionary/collins_schemas.py`
- Delete or rewrite: `app/models/dictionary/ldoce_schemas.py`
- Delete or rewrite: `app/services/dictionary/collins_parser.py`
- Delete or rewrite: `app/services/dictionary/ldoce_parser.py`
- Test: `tests/test_dictionary_query_service_unit.py`
- Test: `tests/test_dictionary_router_unit.py`

**Step 1: Write the failing test**

Add a test that verifies canonical dictionary imports no longer go through app shim modules.

```python
def test_dictionary_router_uses_shared_schema_imports():
    from lumoralingo_dictionary.schemas.collins import CollinsWord
    from lumoralingo_dictionary.schemas.ldoce import LDOCEWord

    assert CollinsWord is not None
    assert LDOCEWord is not None
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_router_unit.py::test_dictionary_router_uses_shared_schema_imports -v`
Expected: FAIL if tests or modules still depend on app shim imports.

**Step 3: Write minimal implementation**

- Replace remaining app dictionary schema/parser imports with canonical package imports.
- Remove shim modules that no longer serve a real composition purpose.
- Keep only modules that assemble app configuration.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py tests/test_dictionary_router_unit.py -v`
Expected: PASS.

**Step 5: Commit**

```bash
git add app/models/dictionary app/services/dictionary tests/test_dictionary_query_service_unit.py tests/test_dictionary_router_unit.py
git commit -m "refactor: remove dictionary shim imports"
```

### Task 5: Add package factory helpers and tighten runtime assembly

**Files:**

- Create: `packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/factories.py`
- Modify: `packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/__init__.py`
- Modify: `packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/runtime/__init__.py`
- Modify: `app/services/dictionary/query_service.py`
- Modify: `apps/services/dictionary-service/dictionary_service/services/query_service.py`
- Test: `tests/test_dictionary_query_service_unit.py`
- Test: `tests/test_dictionary_microservice_query_service.py`

**Step 1: Write the failing test**

Add a test that shared factory helpers can construct a local query service without app-specific imports.

```python
def test_shared_factory_creates_local_query_service():
    from lumoralingo_dictionary.factories import create_local_query_service

    service = create_local_query_service(base_dir="resources/dictionaries")
    assert service is not None
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py::test_shared_factory_creates_local_query_service -v`
Expected: FAIL because shared factory helpers do not exist yet.

**Step 3: Write minimal implementation**

- Add shared factory helpers for local runtime construction.
- Update app and microservice wrappers to use shared factory logic where appropriate.
- Keep service-specific configuration in the app/service modules only.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py tests/test_dictionary_microservice_query_service.py -v`
Expected: PASS.

**Step 5: Commit**

```bash
git add packages/python/lumoralingo_dictionary app/services/dictionary/query_service.py apps/services/dictionary-service/dictionary_service/services/query_service.py tests/test_dictionary_query_service_unit.py tests/test_dictionary_microservice_query_service.py
git commit -m "refactor: add shared dictionary factory helpers"
```

### Task 6: Strengthen build, install, and service contract verification

**Files:**

- Modify: `tests/test_dictionary_shared_package_install.py`
- Modify: `tests/test_dictionary_service_contract.py`
- Modify: `tests/test_dictionary_microservice_routes.py`
- Create if needed: `tests/test_dictionary_package_build.py`
- Modify if needed: repo test config for package build smoke command

**Step 1: Write the failing test**

Add a package build smoke test and a public API import smoke test.

```python
def test_dictionary_package_public_api_imports():
    from lumoralingo_dictionary import process_dictionary_html
    from lumoralingo_dictionary.contracts import DictionaryQueryService
    from lumoralingo_dictionary.factories import create_local_query_service

    assert process_dictionary_html is not None
    assert DictionaryQueryService is not None
    assert create_local_query_service is not None
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_shared_package_install.py::test_dictionary_package_public_api_imports -v`
Expected: FAIL until the public API is exported consistently.

**Step 3: Write minimal implementation**

- Export the intended public package surface explicitly.
- Add a build smoke path, for example `python -m build` or equivalent repo command, and ensure it works against the package.
- Keep the verification focused on package-level behavior, not app runtime behavior.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_dictionary_shared_package_install.py tests/test_dictionary_service_contract.py tests/test_dictionary_microservice_routes.py -v`
Expected: PASS.

**Step 5: Commit**

```bash
git add tests packages/python/lumoralingo_dictionary
git commit -m "test: harden dictionary package contract verification"
```

### Task 7: Update docs and operational entry points to match the new boundary

**Files:**

- Modify: `apps/services/dictionary-service/README.md`
- Modify: `AGENTS.md`
- Modify: any relevant docs that describe dictionary package ownership or import paths
- Review: `scripts/desktop_sidecar_dictionary.py`
- Review: `apps/services/dictionary-service/dictionary_service/_bootstrap.py`

**Step 1: Write the failing doc/test check**

Add or tighten one focused test or assertion in docs-related verification if available, otherwise define the expected runtime rule explicitly before editing docs.

```text
The shared package is the canonical contract and publishable unit.
dictionary-service remains an in-repo runtime app.
```

**Step 2: Run verification to confirm the old wording is outdated**

Run: `uv run pytest tests/test_dictionary_shared_package_install.py -v`
Expected: PASS or N/A. The purpose here is to confirm code behavior before updating docs.

**Step 3: Write minimal implementation**

- Update docs to describe the new package contract boundary.
- Document that code stays in the monorepo but the shared package is the private-publishable unit.
- Narrow bootstrap descriptions so they reflect current runtime needs rather than legacy import glue.

**Step 4: Run final focused verification**

Run: `uv run pytest tests/test_dictionary_shared_package_install.py tests/test_dictionary_query_service_unit.py tests/test_dictionary_service_contract.py tests/test_dictionary_microservice_query_service.py tests/test_dictionary_microservice_routes.py tests/test_dictionary_router_unit.py -v`
Expected: PASS.

**Step 5: Commit**

```bash
git add apps/services/dictionary-service/README.md AGENTS.md scripts/desktop_sidecar_dictionary.py apps/services/dictionary-service/dictionary_service/_bootstrap.py tests
git commit -m "docs: document dictionary package contract boundary"
```
