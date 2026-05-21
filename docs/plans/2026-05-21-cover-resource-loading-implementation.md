# Cover Resource Loading Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Complete the remaining phases from `docs/plans/2026-05-21-cover-resource-loading-design.md` after the Web Phase 1a stopgap.

**Architecture:** Keep the first durable backend contract shelf-only. Mobile gets a virtualized source shelf grid. Backend adds a minimal `CoverResource` on `ShelfItem`, stores local-book cover metadata under `SourceItem.detail_json["cover"]`, generates thumbnails during local source refresh, and serves `cover-thumb` through `/api/content/asset` with user access checks.

**Tech Stack:** FastAPI, SQLAlchemy async ORM, Pydantic, Pillow, React/Vite, Expo React Native, React Query, Vitest, pytest.

**Commit Policy:** Do not commit unless the user explicitly asks.

---

### Task 1: Mobile Source Shelf Virtualization

**Files:**
- Modify: `apps/mobile/src/features/sources/screens/SourceShelfGrid.tsx`
- Modify: `apps/mobile/src/features/sources/screens/SourcesScreen.tsx`
- Modify: `apps/mobile/src/features/sources/screens/SourcesScreen.styles.ts`
- Create: `apps/mobile/src/features/sources/screens/SourceShelfGrid.test.tsx`

**Steps:**
1. Write an RNTL test proving `SourceShelfGrid` renders shelf content through a virtualized list primitive and does not render a same-axis nested `ScrollView` inside shelf content.
2. Run `pnpm --filter @lumoralingo/mobile test -- src/features/sources/screens/SourceShelfGrid.test.tsx` and confirm the new test fails because the component uses `View + map`.
3. Replace shelf `View + map` with `FlatList` using `numColumns={2}`, stable `keyExtractor`, `renderItem`, and focused batch/window settings.
4. Replace source shelf cover `react-native` `Image` with `expo-image` `Image` and keep auth-aware source construction centralized.
5. Keep loading, empty, and background-updating UI inside list header/empty components.
6. Run the targeted mobile test and `pnpm --filter @lumoralingo/mobile typecheck`.

### Task 2: Shelf CoverResource Contract

**Files:**
- Modify: `app/models/content/source_subscription_schemas.py`
- Create: `app/services/content/cover_resource_service.py`
- Modify: `app/services/content/source_subscription_service.py`
- Modify: `packages/api/src/endpoints/sources.ts`
- Modify: `apps/web/src/views/SourceSubscriptionsView.tsx`
- Modify: `apps/web/src/views/sourceSubscriptions/ShelfItemsGrid.tsx`
- Modify: `apps/mobile/src/features/sources/sourceShelfCovers.ts`
- Modify: `apps/mobile/src/features/sources/sourceCoverUrl.ts`
- Modify: `apps/mobile/src/features/sources/screens/SourceShelfGrid.tsx`
- Test: `tests/test_source_shelf_router_unit.py`
- Test: `apps/web/src/views/sourceSubscriptions/ShelfItemsGrid.test.tsx`
- Test: `apps/mobile/src/features/sources/sourceShelfCovers.test.ts`
- Test: `apps/mobile/src/features/sources/sourceCoverUrl.test.ts`

**Steps:**
1. Add failing backend unit tests for `ShelfItem.cover` inclusion and `cover_url` compatibility.
2. Add failing Web/Mobile tests proving list cards prefer `cover.thumbnail_url` over legacy `cover_url`.
3. Add `CoverResource` Pydantic/API types with nullable `thumbnail_url`, `image_url`, and `version`.
4. Add one backend helper that parses `detail_json["cover"]` and derives backend-emitted resource URLs; clients must not synthesize `cover-thumb`.
5. Update shelf builders and Web/Mobile resolvers to prefer structured thumbnails for list cards.
6. Run targeted backend, Web, Mobile tests and typechecks.

### Task 3: Local-Book Thumbnail Metadata And Serving

**Files:**
- Modify: `app/services/content/local_book_cover_service.py`
- Modify: `app/services/content/source_subscription_refresh.py`
- Modify: `app/api/routers/content_interfaces/content_bundle.py`
- Test: `tests/test_local_book_cover_service_unit.py`
- Test: `tests/test_content_bundle_router_unit.py`

**Steps:**
1. Add failing tests for local-book thumbnail generation from an external cover, `cover-thumb` asset reads, and path traversal rejection.
2. Add failing router tests proving local-book asset requests call access verification before reading thumbnail/original bytes.
3. Implement thumbnail generation with Pillow in sync code called during local source refresh/index, not in normal asset request flow.
4. Store stable metadata in `detail_json["cover"]` with asset keys, mime, dimensions, version, and fingerprint.
5. Serve `cover-thumb` from `CONTENT_ROOT/cache/covers` by approved cache-relative asset key, falling back only for legacy original `cover` behavior.
6. Ensure local-book asset serving verifies the requesting user can access the source item before returning cached or original bytes.
7. Run targeted backend tests.

### Task 4: Cache/Auth Hardening

**Files:**
- Modify: `app/api/routers/content_interfaces/content_bundle.py`
- Modify: `app/services/content/local_book_cover_service.py`
- Test: `tests/test_content_bundle_router_unit.py`

**Steps:**
1. Add failing tests for cache headers: versioned local thumbnails are `private, max-age=31536000, immutable`; legacy original covers keep shorter private cache.
2. Add or adjust response helpers so cache policy follows asset type and local/private resource status.
3. Run targeted router tests.

### Task 5: Generated Types And Final Verification

**Files:**
- Generated: `packages/api/src/schema.d.ts` if root generation updates it.
- Generated: `apps/web/src/types/schema.d.ts` if Web generation updates it.

**Steps:**
1. Run `pnpm turbo gen:types` if backend response models changed.
2. Run focused backend tests: `uv run pytest tests/test_source_shelf_router_unit.py tests/test_local_book_cover_service_unit.py tests/test_content_bundle_router_unit.py`.
3. Run focused Web tests and typecheck.
4. Run focused Mobile tests and typecheck.
5. Run style guardrails if Mobile UI files changed: `pnpm --filter @lumoralingo/mobile run lint:styles`.
6. Report that HAR recapture remains manual because it requires a running app/browser session with the target local library.
