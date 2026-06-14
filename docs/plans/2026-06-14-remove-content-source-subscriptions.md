# Remove Content Source Subscriptions Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Remove the content-source subscription feature and make local-first content access depend on source/index/download ownership instead of `UserSourceSubscription`.

**Architecture:** Keep `ContentSource`, `SourceItem`, `SourceItemUnit`, and `DownloadRecord` as content library infrastructure. Remove only the per-user content-source subscription layer after runtime paths no longer depend on it. Podcast feed subscriptions are a separate feature and must stay intact.

**Tech Stack:** FastAPI, SQLAlchemy async, Alembic, React/Vite web app, Expo React Native mobile app, shared `@lumoralingo/api` package, pytest, Vitest/Jest.

---

## Current Coupling Summary

- Backend routes still expose `/api/subscriptions`, `/api/subscriptions/{subscription_id}/shelf`, and `/api/subscriptions/{subscription_id}/refresh`.
- Backend services still use active `UserSourceSubscription` rows for source visibility, local item access, shelf listing, open/download authorization, and source summary generation.
- Web `/sources` and mobile Sources tab still call `sourcesApi.listSubscriptions()` and `sourcesApi.getShelf(subscriptionId)`.
- Generated OpenAPI/types and many tests still encode subscription contracts.
- `user_source_subscriptions` must not be dropped until runtime imports and route contracts are gone.

## Non-Goals

- Do not remove podcast feed subscriptions (`PodcastFeedSubscription`, `podcastApi.getSubscriptions`).
- Do not remove `ContentSource`, `SourceItem`, `SourceItemUnit`, or `DownloadRecord`; these are now content index/download infrastructure.
- Do not delete old Alembic migrations. Add a new migration when persistence cleanup is safe.

---

### Task 1: Backend Access Model Tests

**Files:**
- Modify: `tests/test_content_catalog_router_unit.py`
- Modify: `tests/test_content_bundle_router_unit.py`
- Modify: `tests/test_source_summary_service_unit.py`
- Modify: `tests/test_source_shelf_router_unit.py`
- Modify: `tests/test_source_subscription_service_download_dedupe_unit.py`

**Step 1: Write failing tests for local-first visibility without subscriptions**

Add focused tests proving:

- Indexed local reading items are visible without any `UserSourceSubscription` row.
- Local book cover and EPUB asset access works without a built-in local subscription.
- Source summary includes local reading/audiobook/visual-reading items without `list_user_subscriptions()`.
- Remote reading items remain hidden unless the user has a completed `DownloadRecord`.

**Step 2: Run tests to verify failures**

Run:

```powershell
uv run pytest tests/test_content_catalog_router_unit.py tests/test_content_bundle_router_unit.py tests/test_source_summary_service_unit.py -q
```

Expected: new tests fail because active subscription rows are still required.

**Step 3: Do not change implementation yet**

Commit or checkpoint only the tests if this is being implemented as separate commits.

---

### Task 2: Replace Backend Subscription Gates

**Files:**
- Modify: `app/services/content/index/content_index_query_service.py`
- Modify: `app/services/content/subscription/source_subscription_service.py`
- Modify: `app/api/routers/content_interfaces/content_bundle.py`

**Step 1: Remove indexed EPUB dependency on active subscriptions**

In `content_index_query_service.py`, remove `_active_subscription_source_ids()` and change `_indexed_epub_items()` so:

- Local reading source items are included when `ContentSource.source_id == BUILTIN_READING_SOURCE_ID` and both source/item are active.
- `local-cache/` items are included as local items.
- Remote reading items are included only when their `SourceItem.id` is in completed `DownloadRecord.item_db_id` for the user.

**Step 2: Replace local book access gates**

In `source_subscription_service.py`, update:

- `get_accessible_local_book_source_item`
- `_resolve_user_accessible_local_book_epub_filename`

Both should query active built-in local `ContentSource` + active `SourceItem`; they should not join `UserSourceSubscription`.

**Step 3: Replace generic item access gate**

Refactor `get_source_item_for_user_or_raise()` so it uses a helper like:

```python
async def user_can_access_source_item(db: AsyncSession, user_id: str, item: SourceItem, source: ContentSource) -> bool:
    if source.source_id in {BUILTIN_READING_SOURCE_ID, BUILTIN_VISUAL_READING_SOURCE_ID, BUILTIN_AUDIOBOOK_SOURCE_ID}:
        return source.status == "active" and item.status == "active"
    if source.source_type == DiscoverSourceType.READING.value:
        return await has_user_completed_native_download(db, user_id=user_id, item_db_id=item.id)
    return False
```

Keep this conservative. Do not grant remote non-reading access unless a replacement ownership rule exists.

**Step 4: Run targeted backend tests**

Run:

```powershell
uv run pytest tests/test_content_catalog_router_unit.py tests/test_content_bundle_router_unit.py tests/test_source_summary_service_unit.py tests/test_source_shelf_router_unit.py tests/test_source_subscription_service_download_dedupe_unit.py -q
```

Expected: tests from Task 1 pass or reveal remaining subscription gates.

---

### Task 3: Rebuild Source Summary Without Subscriptions

**Files:**
- Modify: `app/services/content/subscription/source_summary_service.py`
- Test: `tests/test_source_summary_service_unit.py`

**Step 1: Write failing summary tests**

Add tests that construct active built-in local `ContentSource` rows and `SourceItem` rows without `UserSourceSubscription`, then assert `/api/content/source-summary` includes them.

Add one remote reading test where a remote `SourceItem` appears only with a completed `DownloadRecord`.

**Step 2: Run tests to verify failure**

Run:

```powershell
uv run pytest tests/test_source_summary_service_unit.py -q
```

Expected: tests fail because `_build_content_source_summary()` starts from `list_user_subscriptions()`.

**Step 3: Replace summary source query**

Change `_build_content_source_summary()` to query active `ContentSource` rows for target collections directly. Then query grouped active `SourceItem` rows by source id.

Rules:

- Built-in local reading/audiobook/visual-reading sources are visible by default.
- Remote reading items require completed `DownloadRecord`.
- Preview IDs must stop using `subscription.id`. Use stable ids such as `epub:{item.item_id}`, `audiobook:{item.item_id}`, and `comic:{item.item_id}`.

**Step 4: Run summary tests**

Run:

```powershell
uv run pytest tests/test_source_summary_service_unit.py -q
```

Expected: source summary tests pass.

---

### Task 4: Add Source-First Shelf Replacement Or Remove Shelf Dependency

**Files:**
- Modify: `app/api/routers/content_interfaces/source_shelf.py`
- Modify: `app/services/content/subscription/source_subscription_service.py`
- Test: `tests/test_source_shelf_router_unit.py`
- Test: `tests/test_source_downloads_router_unit.py`

**Step 1: Decide the replacement route shape before editing**

Use one of these approaches:

- Preferred: make clients use existing catalog/source-summary routes and keep only `/api/shelf/items/{item_db_id}/open|download` temporarily.
- Alternative: add `GET /api/content/sources/{source_id}/items` for source-first item listing.

Document the choice in the PR description or in this plan before implementation.

**Step 2: Write route tests for the chosen replacement**

If using catalog/source-summary only, add tests proving open/download no longer requires subscription membership.

If adding source-first listing, add tests for built-in local source listing and remote downloaded reading filtering.

**Step 3: Implement the minimal route/service change**

Do not keep `subscription_id` in any new contract.

**Step 4: Run route tests**

Run:

```powershell
uv run pytest tests/test_source_shelf_router_unit.py tests/test_source_downloads_router_unit.py -q
```

Expected: replacement route/open/download behavior passes without `UserSourceSubscription` setup.

---

### Task 5: Migrate Web Away From Subscription API

**Files:**
- Modify or delete: `apps/web/src/views/SourceSubscriptionsView.tsx`
- Modify: `apps/web/src/App.tsx`
- Modify: `apps/web/src/components/layout/appTopNavConfig.ts`
- Modify: `apps/web/src/api/navDashboard.ts`
- Modify: `apps/web/src/views/navDashboard/sourceCards.ts`
- Test: `apps/web/src/views/NavDashboard.behavior.test.tsx`
- Test: `apps/web/src/api/navDashboard.test.ts`
- Test: `apps/web/e2e/smoke.spec.ts`

**Step 1: Choose `/sources` behavior**

Use one of these approaches:

- Preferred: route `/sources` to the local library/source collection experience backed by `source-summary` and catalog APIs.
- Simpler interim: redirect `/sources` to `/nav` or the existing library collection route if one exists.

**Step 2: Write failing web tests**

Update tests to assert `/api/subscriptions` and `/api/subscriptions/{id}/shelf` are not called by nav/library flows.

**Step 3: Remove subscription calls from web code**

Remove or replace:

- `getSubscriptions()`
- `getSubscriptionShelf()`
- `sourcesApi.listSubscriptions()` in source/library UI
- `sourcesApi.getShelf(subscriptionId)` in source/library UI
- unsubscribe and refresh-shelf UI actions

**Step 4: Run web tests**

Run:

```powershell
pnpm --filter @lumoralingo/web test -- SourceSubscriptions NavDashboard navDashboard
```

If the package test command differs, use the nearest existing targeted web test command and record it.

---

### Task 6: Migrate Mobile Away From Subscription API

**Files:**
- Modify: `apps/mobile/src/features/sources/queries.ts`
- Modify: `apps/mobile/src/features/sources/screens/SourcesScreen.tsx`
- Modify: `apps/mobile/src/features/nav/queries.ts`
- Test: `apps/mobile/src/features/sources/**/*.test.tsx`
- Test: `apps/mobile/src/features/nav/queries.test.ts`

**Step 1: Write failing mobile tests**

Assert mobile Sources no longer calls `sourcesApi.listSubscriptions()` or `sourcesApi.getShelf()`.

**Step 2: Replace Sources data loading**

Use:

- `sourcesApi.getSourceSummary()` for collection previews.
- `/api/content/catalog/epub` for reading.
- `/api/content/catalog/comic` for visual reading.
- `sourcesApi.listDownloads()` for download status.

Keep podcast feed subscription APIs unchanged.

**Step 3: Remove unsubscribe/refresh-shelf UI**

Replace manual refresh with catalog/source-summary query invalidation if needed.

**Step 4: Run mobile tests**

Run:

```powershell
pnpm test:ci -- --runInBand apps/mobile/src/features/sources apps/mobile/src/features/nav
```

If that command is not supported, run the repo's targeted mobile Jest/Vitest command and record it.

---

### Task 7: Remove Shared API Subscription Client

**Files:**
- Modify: `packages/api/src/endpoints/sources.ts`
- Modify: `packages/api/src/endpoints/sources.test.ts`
- Modify generated after backend removal: `packages/api/src/schema.d.ts`
- Modify generated after backend removal: `apps/web/src/types/schema.d.ts`
- Modify generated after backend removal: `apps/web/openapi.json`

**Step 1: Remove unused client methods after app imports are gone**

Delete:

- `SourceSubscriptionItem`
- `createSubscription`
- `listSubscriptions`
- `deleteSubscription`
- `refreshShelf`
- `getShelf`

Keep:

- `getSourceSummary`
- `openItem` if still supported
- `startDownload`
- `listDownloads`
- `verifyDownload`
- `deleteDownload`

**Step 2: Run import search**

Run:

```powershell
rg "listSubscriptions|createSubscription|deleteSubscription|refreshShelf|getShelf|SourceSubscriptionItem|subscription_id" apps packages
```

Expected: only podcast-specific subscription uses and generated files remain before type regeneration.

**Step 3: Run package tests**

Run:

```powershell
pnpm --filter @lumoralingo/api test
```

Expected: API package tests pass after removing subscription client tests or rewriting them around replacement APIs.

---

### Task 8: Remove Backend Subscription Routes And Schemas

**Files:**
- Modify: `app/api/routers/content_interfaces/source_subscriptions.py`
- Modify: `app/api/routers/content_interfaces/source_shelf.py`
- Modify: `app/api/routers/content_interfaces/__init__.py`
- Modify: `app/models/content/source_subscription_schemas.py`
- Modify: `app/services/content/subscription/source_subscription_service.py`
- Test: `tests/test_source_subscriptions_router_unit.py`
- Test: `tests/test_source_shelf_router_unit.py`

**Step 1: Delete route tests for removed contracts**

Delete or rewrite tests for:

- `POST /api/subscriptions`
- `GET /api/subscriptions`
- `DELETE /api/subscriptions/{subscription_id}`
- `GET /api/subscriptions/{subscription_id}/shelf`
- `POST /api/subscriptions/{subscription_id}/refresh`

**Step 2: Remove router registrations**

Stop registering subscription routes. Keep `/api/content/source-summary` by moving it to a non-subscription router if it remains.

**Step 3: Remove subscription-only schemas**

Delete `SubscriptionCreateRequest`, `SubscriptionCreateResponse`, `SubscriptionInfo`, `SubscriptionListItem`, and `SubscriptionListResponse` once no routes use them.

Keep or rename reusable schemas such as `LearningMode`, `ShelfItem`, `Download*`, and `CoverResource`.

**Step 4: Run backend route tests**

Run:

```powershell
uv run pytest tests/test_source_subscriptions_router_unit.py tests/test_source_shelf_router_unit.py tests/test_source_downloads_router_unit.py -q
```

Expected: removed-route tests are gone or rewritten; download/open replacement tests pass.

---

### Task 9: Retire Or Rewrite Remote Download Migration Script

**Files:**
- Modify or delete: `scripts/migrate_remote_downloads_to_local_library.py`
- Modify: `app/services/content/reading/remote_download_local_library_migration.py`
- Test: `tests/test_remote_downloads_to_local_library_migration_unit.py`

**Step 1: Decide whether the migration is still needed**

If production/dev data still needs one final import, keep the script temporarily but remove subscription disabling.

If migration has already completed everywhere, delete the script and tests.

**Step 2: If keeping it, rewrite without subscriptions**

Remove:

- `UserSourceSubscription` import
- `subscription_id` collection
- `_disable_remote_reading_subscriptions`
- `--disable-remote-reading-subscriptions`

Use only `DownloadRecord + SourceItem + ContentSource`.

**Step 3: Run script tests**

Run:

```powershell
uv run pytest tests/test_remote_downloads_to_local_library_migration_unit.py -q
```

Expected: tests pass without `UserSourceSubscription` fixtures.

---

### Task 10: Drop `user_source_subscriptions`

**Files:**
- Create: `alembic/versions/<new_revision>_drop_user_source_subscriptions.py`
- Modify: `app/models/content/content_orm.py`
- Modify: `app/models/orm/__init__.py`
- Test: `tests/test_content_source_subscription_models_unit.py`

**Step 1: Verify no runtime imports remain**

Run:

```powershell
rg "UserSourceSubscription|user_source_subscriptions" app tests scripts alembic
```

Expected: only old Alembic migrations remain. Do not proceed if app/tests/scripts still import it.

**Step 2: Add Alembic migration**

Create a new migration that drops indexes and table for `user_source_subscriptions`. Do not edit old migrations.

**Step 3: Remove ORM class and exports**

Delete `UserSourceSubscription` from `content_orm.py` and `app/models/orm/__init__.py`.

**Step 4: Run migration/test checks**

Run:

```powershell
uv run pytest tests/test_content_source_subscription_models_unit.py -q
```

Then run the backend fast gate if feasible:

```powershell
uv run pytest tests --ignore=tests/e2e -m "not external and not manual"
```

Expected: no model tests reference `UserSourceSubscription`; backend tests pass or only unrelated pre-existing failures remain.

---

### Task 11: Regenerate Types And Update Docs

**Files:**
- Modify: `apps/web/openapi.json`
- Modify: `apps/web/src/types/schema.d.ts`
- Modify: `packages/api/src/schema.d.ts`
- Modify: `AGENTS.md`
- Modify or delete: `docs/playbooks/content-source-subscriptions-v1.md`
- Modify: `docs/playbooks/web-nav-home-theme-v2.md`
- Modify: `README.md`

**Step 1: Regenerate API schema/types**

Run:

```powershell
pnpm turbo gen:types
```

Expected: generated schemas no longer include `/api/subscriptions*`.

**Step 2: Update docs**

Replace source subscription ownership wording with local content library/index/download ownership.

Remove playbook index entries that point to subscription-specific runbooks, or mark the old playbook obsolete if historical reference is still useful.

**Step 3: Run docs/API checks**

Run:

```powershell
rg "/api/subscriptions|UserSourceSubscription|user_source_subscriptions|SourceSubscriptionsView" AGENTS.md README.md docs apps packages app tests scripts
```

Expected: no runtime or current docs references remain, except historical docs if intentionally retained and clearly marked obsolete.

---

### Task 12: Final Verification

**Files:**
- No edits expected.

**Step 1: Run backend focused gates**

Run:

```powershell
uv run pytest tests/test_content_catalog_router_unit.py tests/test_content_bundle_router_unit.py tests/test_source_summary_service_unit.py tests/test_source_downloads_router_unit.py -q
```

**Step 2: Run frontend/mobile gates**

Run:

```powershell
pnpm test:ci
```

**Step 3: Run full local fast gate if feasible**

Run:

```powershell
./scripts/test.ps1
```

**Step 4: Manual smoke checks**

Verify:

- Reading library shows local indexed books without subscription rows.
- Remote downloaded reading covers still load with completed `DownloadRecord`.
- `/sources` no longer calls `/api/subscriptions`.
- Mobile Sources/Nav no longer calls `/api/subscriptions`.
- Podcast feed subscriptions still work.

---

## Rollback Notes

- Do not drop `user_source_subscriptions` until all app and test imports are gone.
- Keep backend route removal after clients are migrated, or ship a temporary compatibility window returning source-summary-backed data.
- If mobile releases lag web/backend, keep compatibility routes until the oldest supported mobile build no longer calls `/api/subscriptions*`.
