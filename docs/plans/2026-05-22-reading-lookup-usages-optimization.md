# Reading Lookup Usages Optimization Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Make mobile and web Reading word lookup responsive by lazy-loading `Other Usages`, scoping usages to the current EPUB book, and preventing lookup logs from invalidating expensive usage caches.

**Architecture:** Keep lookup logging synchronous and lightweight, but narrow its cache invalidation. Add optional source scope parameters to the usages API and route them through the vocabulary service/pipeline. Update mobile and web dictionary popups so usages load only when the user opens the `USAGES` tab, with current-book scope metadata when available.

**Tech Stack:** FastAPI, SQLAlchemy async, Pydantic, React/Vite, React Native/Expo, Vitest, pytest.

---

## Notes

- Repository policy overrides generic plan habits: do not commit unless the user explicitly asks.
- The approved design is `docs/plans/2026-05-22-reading-lookup-usages-optimization-design.md`.
- Current book means the same EPUB/source item across all chapters, not only the current chapter.

### Task 1: Add Current-Book Scope To Usage Pipeline

**Files:**
- Modify: `app/services/learning/vocabulary_usage_pipeline.py`
- Test: `tests/test_vocabulary_usage_pipeline_unit.py`

**Step 1: Write the failing tests**

Replace `test_collect_usage_rows_scans_recent_epub_content_progress` with tests that lock in the new behavior:

```python
@pytest.mark.asyncio
async def test_collect_usage_rows_current_book_scope_filters_epub_sources(monkeypatch):
    updated_at = datetime(2026, 4, 30, 12, 0, tzinfo=timezone.utc)
    db = _FakeDb(
        [
            [
                SimpleNamespace(
                    source_type="epub",
                    source_id="epub:book-a@u2:0",
                    context_sentence="Run fast.",
                    created_at=updated_at,
                ),
                SimpleNamespace(
                    source_type="epub",
                    source_id="epub:book-b@u2:0",
                    context_sentence="Run elsewhere.",
                    created_at=updated_at,
                ),
            ],
            [
                SimpleNamespace(
                    source_type="epub",
                    source_id="epub:book-a@u2:1",
                    sentence_text="They run daily.",
                    updated_at=updated_at,
                )
            ],
            [
                SimpleNamespace(
                    source_id="epub:book-a@u2:2",
                    sentence_text="Run it again.",
                    created_at=updated_at,
                )
            ],
        ]
    )

    async def _unexpected_get_content(*args, **kwargs):
        raise AssertionError("usages must not parse EPUB content in request path")

    monkeypatch.setattr(
        pipeline.content_service,
        "get_content",
        _unexpected_get_content,
    )

    rows = await pipeline.collect_usage_rows(
        db=db,
        user_id="u1",
        word="run",
        fetch_limit=10,
        excluded_context="",
        source_type="epub",
        source_id="epub:book-a@u2:3",
        scope="current_book",
    )

    assert {row["source_id"] for row in rows} == {
        "epub:book-a@u2:0",
        "epub:book-a@u2:1",
        "epub:book-a@u2:2",
    }
    assert all("content_progress" not in stmt.lower() for stmt in db.statements)
```

Also add a helper-level test if the helper is public enough:

```python
def test_source_id_belongs_to_current_epub_book():
    assert pipeline.source_id_matches_usage_scope(
        "epub:book-a@u2:4",
        source_type="epub",
        source_id="epub:book-a@u2:1",
        scope="current_book",
    )
    assert not pipeline.source_id_matches_usage_scope(
        "epub:book-b@u2:4",
        source_type="epub",
        source_id="epub:book-a@u2:1",
        scope="current_book",
    )
```

**Step 2: Run tests to verify failure**

Run: `uv run pytest tests/test_vocabulary_usage_pipeline_unit.py -v`

Expected: FAIL because `collect_usage_rows` does not accept scope arguments and still queries `content_progress`.

**Step 3: Implement the minimal pipeline change**

In `vocabulary_usage_pipeline.py`:

- Add a scope type such as `UsageScope = Literal["all", "current_book"]` if useful.
- Add `source_type: Optional[str] = None`, `source_id: Optional[str] = None`, and `scope: str = "all"` parameters to `collect_usage_rows`.
- Add a small helper that compares EPUB source ids by parsed item id:

```python
def source_id_matches_usage_scope(
    candidate_source_id: Optional[str],
    *,
    source_type: Optional[str],
    source_id: Optional[str],
    scope: str,
) -> bool:
    if scope != "current_book":
        return True
    if source_type != "epub" or not source_id or not candidate_source_id:
        return False
    target = parse_source_id(source_id)
    candidate = parse_source_id(candidate_source_id)
    return bool(
        target
        and candidate
        and target.source_type == "epub"
        and candidate.source_type == "epub"
        and target.item_id == candidate.item_id
    )
```

- Apply SQL-level filters where possible:

```python
book_prefix = None
parsed = parse_source_id(source_id or "") if scope == "current_book" else None
if parsed and parsed.source_type == "epub":
    book_prefix = f"epub:{parsed.item_id}"
```

Use `source_id.like(f"{book_prefix}:%")` and `source_id.like(f"{book_prefix}@u2:%")` where the ORM column is available. Keep the Python helper as defense-in-depth for returned rows.

- Remove the block that queries `ContentProgress` and calls `content_service.get_content`.

**Step 4: Run tests to verify pass**

Run: `uv run pytest tests/test_vocabulary_usage_pipeline_unit.py -v`

Expected: PASS.

**Step 5: Checkpoint**

Run: `git diff -- app/services/learning/vocabulary_usage_pipeline.py tests/test_vocabulary_usage_pipeline_unit.py`

Expected: only the scoped pipeline and tests changed. Do not commit unless explicitly requested.

### Task 2: Thread Usage Scope Through Service, Router, And API Clients

**Files:**
- Modify: `app/services/learning/vocabulary_service.py`
- Modify: `app/api/routers/learning/vocabulary.py`
- Modify: `packages/api/src/endpoints/vocabulary.ts`
- Modify: `apps/web/src/api/client.ts`
- Test: `tests/test_vocabulary_service_unit.py`
- Test: `tests/test_vocabulary_router_unit.py`

**Step 1: Write the failing backend tests**

Update `test_fetch_word_usages_uses_pipeline` so the fake `collect_usage_rows` asserts it receives scope data:

```python
async def _collect_usage_rows(
    db,
    user_id,
    word,
    fetch_limit,
    excluded_context,
    source_type=None,
    source_id=None,
    scope="all",
):
    calls.append(("collect", user_id, word, fetch_limit, excluded_context, source_type, source_id, scope))
    return [...]
```

Call the service with:

```python
result = await vocabulary_service.fetch_word_usages(
    db=object(),
    user_id="u1",
    word="run",
    limit=5,
    exclude_sentence="ignored",
    source_type="epub",
    source_id="epub:book-a@u2:3",
    scope="current_book",
)
```

Update `test_word_contexts_and_usages_delegate` to call:

```python
u = await router.get_word_usages(
    "run",
    limit=3,
    exclude_sentence="skip",
    source_type="epub",
    source_id="epub:book-a@u2:3",
    scope="current_book",
    db=object(),
    current_user=user,
)
```

and assert `_usages` receives those arguments.

**Step 2: Run tests to verify failure**

Run: `uv run pytest tests/test_vocabulary_service_unit.py tests/test_vocabulary_router_unit.py::test_word_contexts_and_usages_delegate -v`

Expected: FAIL because signatures do not accept the new parameters.

**Step 3: Implement backend parameter threading**

In `vocabulary_service.fetch_word_usages`, add optional parameters:

```python
source_type: Optional[str] = None,
source_id: Optional[str] = None,
```

Pass them to `vocabulary_usage_pipeline.collect_usage_rows`.

In `router.get_word_usages`, add query params:

```python
source_type: Optional[str] = Query(default=None),
source_id: Optional[str] = Query(default=None),
```

Include these in the cache key:

```python
"st", _hash_token(source_type),
"sid", _hash_token(source_id),
"scope", scope,
```

Then pass them into `fetch_word_usages`.

**Step 4: Implement TypeScript API parameters**

In `packages/api/src/endpoints/vocabulary.ts`, extend `VocabularyContextQueryOptions`:

```ts
sourceType?: string;
sourceId?: string | null;
scope?: "all" | "current_book";
```

Update `buildVocabularyContextQuery` to set `source_type`, `source_id`, and `scope` when provided.

Make the same option extension in `apps/web/src/api/client.ts`.

**Step 5: Run tests to verify pass**

Run: `uv run pytest tests/test_vocabulary_service_unit.py tests/test_vocabulary_router_unit.py::test_word_contexts_and_usages_delegate -v`

Expected: PASS.

**Step 6: Checkpoint**

Run: `git diff -- app/services/learning/vocabulary_service.py app/api/routers/learning/vocabulary.py packages/api/src/endpoints/vocabulary.ts apps/web/src/api/client.ts tests/test_vocabulary_service_unit.py tests/test_vocabulary_router_unit.py`

Expected: new scope parameters are threaded consistently. Do not commit unless explicitly requested.

### Task 3: Narrow Lookup Log Cache Invalidation

**Files:**
- Modify: `app/services/core/cache_invalidation.py`
- Modify: `app/api/routers/learning/vocabulary.py`
- Test: `tests/test_vocabulary_router_unit.py`

**Step 1: Write the failing test**

In `test_log_vocabulary_lookup_duplicate_and_create`, monkeypatch the router invalidation function and assert only content-level invalidation is called for a newly inserted lookup:

```python
calls = []

async def _invalidate_lookup_log_write(user_id):
    calls.append(user_id)

monkeypatch.setattr(router, "invalidate_lookup_log_write", _invalidate_lookup_log_write)
```

Assert after the new-log path:

```python
assert calls == ["u1"]
```

If the existing test remains too broad, add a focused test named `test_log_vocabulary_lookup_uses_narrow_cache_invalidation`.

**Step 2: Run test to verify failure**

Run: `uv run pytest tests/test_vocabulary_router_unit.py::test_log_vocabulary_lookup_duplicate_and_create -v`

Expected: FAIL because the narrow helper does not exist or the router still calls `invalidate_vocab_and_content`.

**Step 3: Implement narrow invalidation**

In `cache_invalidation.py`, add:

```python
async def invalidate_lookup_log_write(user_id: str) -> None:
    await cache_service.bump_version("content", user_id)
```

In `vocabulary.py`, replace the log route import and call from `invalidate_vocab_and_content` to `invalidate_lookup_log_write`.

Do not change delete/proficiency/review invalidation in this task.

**Step 4: Run test to verify pass**

Run: `uv run pytest tests/test_vocabulary_router_unit.py::test_log_vocabulary_lookup_duplicate_and_create -v`

Expected: PASS.

**Step 5: Checkpoint**

Run: `git diff -- app/services/core/cache_invalidation.py app/api/routers/learning/vocabulary.py tests/test_vocabulary_router_unit.py`

Expected: lookup log writes no longer bump `vocab` cache. Do not commit unless explicitly requested.

### Task 4: Lazy-Load Web WordInspector Usages With Current-Book Scope

**Files:**
- Modify: `apps/web/src/components/reading/WordInspector.tsx`
- Modify: `apps/web/src/components/reading/ReadingMode.tsx`
- Test: `apps/web/src/components/reading/WordInspector.behavior.test.tsx`

**Step 1: Write the failing behavior test**

Update the mock so `getWordUsages` can be inspected:

```ts
import { getWordUsages } from "../../api/client";

vi.mock("../../api/client", () => ({
  getWordContexts: vi.fn().mockResolvedValue([]),
  getWordUsages: vi.fn().mockResolvedValue([]),
}));
```

Add a test:

```tsx
it("loads usages only after opening the usages tab with current-book scope", async () => {
  const user = userEvent.setup();
  render(
    <WordInspector
      {...baseProps}
      lookupSourceMeta={{ sourceType: "epub", sourceId: "epub:book-a@u2:3" }}
    />,
  );

  expect(getWordUsages).not.toHaveBeenCalled();

  await user.click(screen.getByRole("button", { name: /usages/i }));

  expect(getWordUsages).toHaveBeenCalledWith("tenacious", {
    limit: 10,
    excludeSentence: "She remained tenacious during practice.",
    sourceType: "epub",
    sourceId: "epub:book-a@u2:3",
    scope: "current_book",
  });
});
```

**Step 2: Run test to verify failure**

Run: `pnpm --filter @lumoralingo/web test:ui -- WordInspector.behavior.test.tsx`

Expected: FAIL because usages load eagerly and `lookupSourceMeta` is not supported.

**Step 3: Implement lazy web usages**

In `WordInspector.tsx`:

- Add prop:

```ts
lookupSourceMeta?: {
  sourceType?: string;
  sourceId?: string | null;
};
```

- Keep the existing background fetch for history only.
- Remove `setIsUsagesLoading(true)` and `getWordUsages` from the eager background fetch.
- Add a `hasLoadedUsagesRef` or state key so usages load once per selected word/source/context when `activeTab === "USAGES"`.
- When loading usages, pass source scope only for EPUB:

```ts
const usageScopeOptions =
  lookupSourceMeta?.sourceType === "epub" && lookupSourceMeta.sourceId
    ? {
        sourceType: "epub",
        sourceId: lookupSourceMeta.sourceId,
        scope: "current_book" as const,
      }
    : {};
```

In `ReadingMode.tsx`, pass:

```tsx
lookupSourceMeta={{
  sourceType: "epub",
  sourceId: selectedArticle?.id || null,
}}
```

**Step 4: Run test to verify pass**

Run: `pnpm --filter @lumoralingo/web test:ui -- WordInspector.behavior.test.tsx`

Expected: PASS.

**Step 5: Checkpoint**

Run: `git diff -- apps/web/src/components/reading/WordInspector.tsx apps/web/src/components/reading/ReadingMode.tsx apps/web/src/components/reading/WordInspector.behavior.test.tsx`

Expected: web usages are lazy and scoped for reading. Do not commit unless explicitly requested.

### Task 5: Lazy-Load Mobile DictionaryModal Usages With Current-Book Scope

**Files:**
- Modify: `apps/mobile/src/components/DictionaryModal.tsx`
- Modify: `apps/mobile/app/reading/[id].tsx`
- Test: `apps/mobile/src/components/DictionaryModal.test.tsx`

**Step 1: Write the failing test**

Import `DictionaryModal` and `vocabularyApi` in the test file. Add a minimal render helper with required props.

```tsx
it("loads usages only after opening the usages tab with current-book scope", async () => {
  vi.mocked(vocabularyApi.getContexts).mockResolvedValue([]);
  vi.mocked(vocabularyApi.getUsages).mockResolvedValue([]);

  let renderer: ReturnType<typeof create> | null = null;
  await act(async () => {
    renderer = create(
      <DictionaryModal
        visible={true}
        onClose={vi.fn()}
        inspectorData={{ found: false }}
        contextExplanation={null}
        isInspecting={false}
        isExplaining={false}
        selectedWord="tenacious"
        isPhrase={false}
        explainStyle="default"
        generatedImage={null}
        isGeneratingImage={false}
        imagePrompt={null}
        onExplainStyle={vi.fn()}
        onGenerateImage={vi.fn()}
        onMarkAsKnown={vi.fn()}
        onPlayAudio={vi.fn()}
        currentSentenceContext="She remained tenacious during practice."
        lookupSourceMeta={{ sourceType: "epub", sourceId: "epub:book-a@u2:3" }}
      />,
    );
  });

  expect(vocabularyApi.getUsages).not.toHaveBeenCalled();

  const usagesButton = renderer!.root
    .findAllByType("TouchableOpacity")
    .find((node) => JSON.stringify(node.props.children).includes("Usages"));
  await act(async () => usagesButton!.props.onPress());

  expect(vocabularyApi.getUsages).toHaveBeenCalledWith("tenacious", {
    limit: 10,
    excludeSentence: "She remained tenacious during practice.",
    sourceType: "epub",
    sourceId: "epub:book-a@u2:3",
    scope: "current_book",
  });
});
```

**Step 2: Run test to verify failure**

Run: `pnpm --filter @lumoralingo/mobile test -- DictionaryModal.test.tsx`

Expected: FAIL because usages load eagerly and `lookupSourceMeta` is not supported.

**Step 3: Implement lazy mobile usages**

In `DictionaryModal.tsx`:

- Add optional prop:

```ts
lookupSourceMeta?: {
  sourceType?: string;
  sourceId?: string | null;
};
```

- Keep history eager in the existing delayed effect.
- Remove eager `vocabularyApi.getUsages` from that effect.
- Add a separate effect that runs only when `visible`, `selectedWord`, and `activeTab === "USAGES"`.
- Pass current-book scope for EPUB source metadata.

In `apps/mobile/app/reading/[id].tsx`, pass:

```tsx
lookupSourceMeta={{
  sourceType: "epub",
  sourceId: articleSourceId || null,
}}
```

**Step 4: Run test to verify pass**

Run: `pnpm --filter @lumoralingo/mobile test -- DictionaryModal.test.tsx`

Expected: PASS.

**Step 5: Checkpoint**

Run: `git diff -- apps/mobile/src/components/DictionaryModal.tsx apps/mobile/app/reading/[id].tsx apps/mobile/src/components/DictionaryModal.test.tsx`

Expected: mobile usages are lazy and scoped for reading. Do not commit unless explicitly requested.

### Task 6: Verification And Regression Check

**Files:**
- No new files unless tests require updates.

**Step 1: Run backend focused tests**

Run: `uv run pytest tests/test_vocabulary_usage_pipeline_unit.py tests/test_vocabulary_service_unit.py tests/test_vocabulary_router_unit.py -v`

Expected: PASS.

**Step 2: Run frontend/mobile focused tests**

Run: `pnpm --filter @lumoralingo/web test:ui -- WordInspector.behavior.test.tsx`

Expected: PASS.

Run: `pnpm --filter @lumoralingo/mobile test -- DictionaryModal.test.tsx`

Expected: PASS.

**Step 3: Optional endpoint timing check**

With backend running, log in with the test account and call the same lookup sequence. Expected behavior:

- Initial popup requests should not include `/api/vocabulary/usages`.
- Opening the `USAGES` tab should call `/api/vocabulary/usages` with `scope=current_book`, `source_type=epub`, and current `source_id`.
- Repeated lookup logs should not force the current-book usages cache cold.

**Step 4: Full fast gate if time allows**

Run: `./scripts/test.ps1`

Expected: PASS. If it is too slow or environment-dependent, record the focused test results and any skipped full-gate reason.

**Step 5: Final diff review**

Run: `git diff --stat`

Run: `git diff`

Expected: only planned backend, API client, web, mobile, tests, and plan files changed. Do not commit unless explicitly requested.
