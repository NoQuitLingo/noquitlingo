# Dictionary Raw HTML Removal Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Remove dictionary `raw_html` usage and contract surface, then optimize structured dictionary lookups by eliminating browser-oriented HTML rewrite work from the structured query path.

**Architecture:** The implementation narrows the entire dictionary stack to structured results only. Shared schemas, service contracts, routers, and UI code stop exposing or expecting raw HTML. Internal example extraction moves from HTML parsing to structured model traversal. The runtime backend keeps source lookup and redirect following, but structured parsing consumes raw source HTML directly instead of post-processed browser HTML.

**Tech Stack:** FastAPI, Pydantic, BeautifulSoup/lxml, aiosqlite, React, TypeScript, pytest

---

### Task 1: Remove raw HTML from shared dictionary contracts

**Files:**
- Modify: `packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/contracts/query.py`
- Modify: `packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/schemas/collins.py`
- Modify: `packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/schemas/ldoce.py`
- Modify: `packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/runtime/query.py`
- Modify: `packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/parsers/collins.py`
- Modify: `packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/parsers/ldoce.py`
- Test: `tests/test_dictionary_query_service_unit.py`
- Test: `tests/test_dictionary_microservice_query_service.py`

**Step 1: Write the failing tests**

- Add tests asserting `lookup_collins(word)` and `lookup_ldoce(word)` no longer accept `include_raw_html`.
- Add tests asserting returned models do not contain `raw_html` in `model_dump()`.

**Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py tests/test_dictionary_microservice_query_service.py -v`
Expected: FAIL because the old contract and schema still expose raw HTML.

**Step 3: Write the minimal implementation**

- Remove `include_raw_html` from the shared protocol.
- Remove `raw_html` fields from `CollinsWord` and `LDOCEWord`.
- Remove `include_raw_html` branches from runtime query and parser cache keys.

**Step 4: Run tests to verify they pass**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py tests/test_dictionary_microservice_query_service.py -v`
Expected: PASS.

**Step 5: Commit**

```bash
git add packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/contracts/query.py packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/schemas/collins.py packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/schemas/ldoce.py packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/runtime/query.py packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/parsers/collins.py packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/parsers/ldoce.py tests/test_dictionary_query_service_unit.py tests/test_dictionary_microservice_query_service.py
git commit -m "refactor: remove dictionary raw-html contract"
```

### Task 2: Remove raw HTML from app and microservice router surfaces

**Files:**
- Modify: `app/api/routers/learning/dictionary.py`
- Modify: `app/api/routers/ai_tools/inspect.py`
- Modify: `app/services/dictionary/remote_query_service.py`
- Modify: `apps/services/dictionary-service/dictionary_service/api/routers/dictionary.py`
- Test: `tests/test_dictionary_router_unit.py`
- Test: `tests/test_dictionary_microservice_routes.py`
- Test: `tests/test_dictionary_service_contract.py`
- Test: `tests/test_dictionary.py`

**Step 1: Write the failing tests**

- Add tests asserting `POST /api/dictionary/lookup` is removed.
- Add tests asserting dictionary GET routes no longer accept `include_raw_html`.
- Add tests asserting `/api/inspect` no longer returns `raw_results`.
- Add tests asserting the remote client no longer sends `include_raw_html` query params.

**Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/test_dictionary_router_unit.py tests/test_dictionary_microservice_routes.py tests/test_dictionary_service_contract.py tests/test_dictionary.py -v`
Expected: FAIL because the old routes and params still exist.

**Step 3: Write the minimal implementation**

- Delete the legacy lookup adapter route.
- Remove `include_raw_html` from app and microservice dictionary endpoints.
- Remove `raw_results` shaping from `/api/inspect`.
- Update the remote dictionary client to request structured endpoints only.

**Step 4: Run tests to verify they pass**

Run: `uv run pytest tests/test_dictionary_router_unit.py tests/test_dictionary_microservice_routes.py tests/test_dictionary_service_contract.py tests/test_dictionary.py -v`
Expected: PASS.

**Step 5: Commit**

```bash
git add app/api/routers/learning/dictionary.py app/api/routers/ai_tools/inspect.py app/services/dictionary/remote_query_service.py apps/services/dictionary-service/dictionary_service/api/routers/dictionary.py tests/test_dictionary_router_unit.py tests/test_dictionary_microservice_routes.py tests/test_dictionary_service_contract.py tests/test_dictionary.py
git commit -m "refactor: drop dictionary raw-html endpoints"
```

### Task 3: Replace internal raw HTML consumers with structured extraction

**Files:**
- Modify: `app/services/ai_tools/context_service.py`
- Test: `tests/test_context_service.py`

**Step 1: Write the failing tests**

- Add tests proving dictionary context extraction works from structured Collins and LDOCE entries without `raw_html`.
- Add tests covering deduplication and result limits with structured examples.

**Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/test_context_service.py -v`
Expected: FAIL because the service still expects `raw_html`.

**Step 3: Write the minimal implementation**

- Replace HTML scraping in `extract_from_dictionary()` with direct traversal of structured senses and examples.
- Keep existing dedupe and limiting behavior stable.

**Step 4: Run tests to verify they pass**

Run: `uv run pytest tests/test_context_service.py -v`
Expected: PASS.

**Step 5: Commit**

```bash
git add app/services/ai_tools/context_service.py tests/test_context_service.py
git commit -m "refactor: use structured dictionary examples"
```

### Task 4: Delete dead web raw HTML dictionary UI

**Files:**
- Delete: `apps/web/src/components/Dictionary/DictionaryModal.tsx`
- Delete: `apps/web/src/components/Dictionary/DangerousHtml.tsx`
- Delete or simplify: `apps/web/src/context/DictionaryContext.tsx`
- Modify: `apps/web/src/App.tsx`
- Modify: `apps/web/src/api/client.ts`
- Search: `apps/web/src/**/*.{ts,tsx}` for `lookupDictionary`, `DictionaryProvider`, `useDictionary`

**Step 1: Write the failing test or verification target**

- Add or update a narrow web test if one already exists for the provider path.
- If no good unit test exists, use search-based verification as the guardrail: there should be no remaining `lookupDictionary` or modal/provider usage after cleanup.

**Step 2: Run verification to establish current state**

Run: `rg "lookupDictionary|DictionaryProvider|useDictionary|DictionaryModal|DangerousHtml" apps/web/src`
Expected: current matches still exist.

**Step 3: Write the minimal implementation**

- Remove unused modal and HTML iframe rendering code.
- Remove the unused provider wrapper from `App.tsx`.
- Remove the unused API helper.

**Step 4: Run verification to confirm cleanup**

Run: `rg "lookupDictionary|DictionaryProvider|useDictionary|DictionaryModal|DangerousHtml" apps/web/src`
Expected: no active matches remain.

**Step 5: Commit**

```bash
git add apps/web/src/App.tsx apps/web/src/api/client.ts apps/web/src/context/DictionaryContext.tsx apps/web/src/components/Dictionary/DictionaryModal.tsx apps/web/src/components/Dictionary/DangerousHtml.tsx
git commit -m "refactor: remove dead dictionary html ui"
```

### Task 5: Remove browser HTML rewrite work from structured lookup path

**Files:**
- Modify: `packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/runtime/backends.py`
- Modify: `packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/runtime/query.py`
- Modify: `tests/test_dictionary_query_service_unit.py`
- Modify: `tests/test_dictionary_microservice_query_service.py`

**Step 1: Write the failing tests**

- Add tests asserting structured lookup parses raw source HTML and does not call `process_dictionary_html(...)`.
- Add tests covering redirect resolution still working for Collins link entries.

**Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py tests/test_dictionary_microservice_query_service.py -v`
Expected: FAIL because the backend still rewrites HTML before returning it.

**Step 3: Write the minimal implementation**

- Split backend responsibilities so structured query receives raw source HTML.
- Keep source lookup and `@@@LINK=` following behavior.
- Remove `process_dictionary_html(...)` from the structured lookup path.

**Step 4: Run tests to verify they pass**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py tests/test_dictionary_microservice_query_service.py -v`
Expected: PASS.

**Step 5: Commit**

```bash
git add packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/runtime/backends.py packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/runtime/query.py tests/test_dictionary_query_service_unit.py tests/test_dictionary_microservice_query_service.py
git commit -m "perf: remove html rewrite from dictionary parsing"
```

### Task 6: Regenerate API types if contract output changed

**Files:**
- Modify: `packages/api/src/schema.d.ts`
- Modify: `apps/web/src/types/schema.d.ts`

**Step 1: Run type generation**

Run: `pnpm turbo gen:types`
Expected: generated schema files update to remove `raw_html` and `include_raw_html`.

**Step 2: Review the diff**

Run: `git diff -- packages/api/src/schema.d.ts apps/web/src/types/schema.d.ts`
Expected: generated types match the new contract.

**Step 3: Commit**

```bash
git add packages/api/src/schema.d.ts apps/web/src/types/schema.d.ts
git commit -m "chore: regenerate dictionary api types"
```

### Task 7: Run focused verification and full relevant test coverage

**Files:**
- Verify: dictionary runtime, routers, context service, and active UI callsites

**Step 1: Run targeted backend tests**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py tests/test_dictionary_microservice_query_service.py tests/test_dictionary_router_unit.py tests/test_dictionary_microservice_routes.py tests/test_dictionary_service_contract.py tests/test_dictionary.py tests/test_context_service.py -v`
Expected: PASS.

**Step 2: Run focused web/mobile guardrails**

Run: `rg "lookupDictionary|DictionaryProvider|useDictionary|DictionaryModal|DangerousHtml|raw_html|include_raw_html" apps/web/src apps/mobile packages/shared`
Expected: no remaining active product usage of removed contract or dead UI path.

**Step 3: Run contract generation check if not already done**

Run: `pnpm turbo gen:types`
Expected: clean or already up to date.

**Step 4: Optional focused performance spot-check**

Run a local benchmark or targeted test for representative large entries such as `get`, `run`, or `on` through the structured lookup service.
Expected: lower latency than the old rewrite-plus-parse path.

**Step 5: Final commit**

```bash
git add .
git commit -m "refactor: remove raw-html dictionary path"
```
