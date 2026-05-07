# Technical Debt Guardrails Implementation Plan

> **For agents:** Implementation must run in the current session. Do not use implementation Sub-Agents, do not use git worktrees, and do not create commits unless the user explicitly asks.

**Goal:** Reduce cross-platform technical debt by turning fragile architecture contracts into automated guardrails and by landing two low-risk backend cleanup items.

**Architecture:** This plan intentionally avoids large component/service splits. It adds tests and package scripts around existing contracts, keeps runtime behavior stable, and only refactors duplicate backend cache invalidation calls into the existing helper.

**Tech Stack:** React/Vite/Vitest, Expo React Native/Vitest, pnpm/Turborepo, FastAPI/Python/pytest.

---

## Context From Sub-Agent Audit

Four read-only Sub-Agents audited Web, Backend, Mobile, and cross-package engineering debt.

High-value findings:

- Web has large composition roots and fragile media/backend URL contracts, but broad component extraction is risky in this session.
- Backend already has documented service/router and cache invalidation boundaries; some learning write paths still bypass the cache invalidation helper, and collocation prefetch silently swallows failures.
- Mobile has large route files and complex audio/session state machines; native-first Reading is the key contract to protect, not refactor in this pass.
- Engineering scripts make tests/typechecks less discoverable across packages; root/turbo currently lacks a standard `test` entrypoint.

The PM/technical leader Sub-Agent recommended a focused **Engineering Boundary Guardrails** package instead of large refactors.

## Current-Session Scope

### Task 1: Web Media URL Contract Tests

**Files:**

- Modify: `apps/web/src/utils/mediaUrl.test.ts`

**Steps:**

1. Add tests for `resolveBackendResourceUrl` with `accessTokenFallback: "never"`.
2. Add tests for auto token fallback on absolute `/api/content/asset` URLs.
3. Add tests that existing `token` / `access_token` query params are preserved.
4. Add tests that non-asset API endpoints do not receive token fallback in `auto` mode.
5. Add tests that `data:` and `blob:` URLs are returned unchanged.

**Verification:**

```powershell
pnpm --filter @lumoralingo/web test -- src/utils/mediaUrl.test.ts
```

### Task 2: Mobile Native-First Reading Guard

**Files:**

- Modify: `apps/mobile/src/utils/noExpoAvDependency.test.ts`
- Modify: `docs/playbooks/mobile-architecture.md`

**Steps:**

1. Add a test that mobile source files do not reintroduce `htmlGenerator` or `react-native-webview` usage in Reading code paths.
2. Keep package dependency checks out of scope; package-level `react-native-webview` may remain until dependency ownership is confirmed.
3. Update stale mobile architecture wording so it points to native Reading renderer paths, not old WebView/htmlGenerator paths.

**Verification:**

```powershell
pnpm --filter @lumoralingo/mobile exec vitest run src/utils/noExpoAvDependency.test.ts
```

### Task 3: Package Script Discoverability

**Files:**

- Modify: `package.json`
- Modify: `turbo.json`
- Modify: `apps/mobile/package.json`
- Modify: `packages/api/package.json`
- Modify: `packages/shared/package.json`

**Steps:**

1. Add root `test` as `turbo test`.
2. Add Turbo `test` task without pulling Python tests into Turbo.
3. Add package-local `test` scripts only where tests already exist and Vitest is already available through workspace dependency resolution.
4. Add package-local `typecheck` scripts where missing and pre-checked as stable.
5. Do not change CI workflows in this session.

**Downgrade note:** Pre-checks showed existing TypeScript debt in `packages/shared`, `packages/store`, and `packages/ui-tokens`; do not wire those typecheck scripts in this pass because that would make root `turbo typecheck` fail for unrelated existing issues.

**Verification:**

```powershell
pnpm turbo test --dry=json
pnpm turbo typecheck --dry=json
pnpm --filter @lumoralingo/api test
pnpm --filter @lumoralingo/shared test
pnpm --filter @lumoralingo/mobile run typecheck
```

### Task 4: Backend Cache Invalidation Cleanup

**Files:**

- Modify: `app/services/learning/sentence_study_recording_service.py`
- Modify: `app/services/learning/review_command_service.py`
- Modify: `tests/test_architecture_service_router_boundary_unit.py`

**Steps:**

1. Replace duplicate learning write-path `cache_service.bump_version(...)` sequences with `invalidate_vocab_review_content(...)` or `invalidate_vocab_and_content(...)` as appropriate.
2. Add an architecture guard that learning write-command services import the centralized cache invalidation helper rather than the raw cache service.
3. Keep commit/refresh ordering unchanged.

**Verification:**

```powershell
uv run pytest tests/test_cache_invalidation_unit.py tests/test_review_command_service_unit.py tests/test_sentence_study_recording_service_unit.py tests/test_architecture_service_router_boundary_unit.py -v
```

### Task 5: Backend Collocation Prefetch Observability

**Files:**

- Modify: `app/api/routers/learning/sentence_study.py`
- Modify: `tests/test_sentence_study_router_unit.py`

**Steps:**

1. Replace the silent `except Exception: pass` inside prefetch background work with existing `log_collector.log(...)` warning behavior.
2. Keep endpoint response unchanged: `{"status": "prefetching", "count": ...}`.
3. Add or update focused router test coverage for failed background prefetch logging if the existing test harness supports it without timing flakiness.

**Verification:**

```powershell
uv run pytest tests/test_sentence_study_router_unit.py -v
```

## Deferred Items

- Split `PodcastFeedDetailView`, `UnifiedPlayerView`, `Reading`, `SentenceStudy`, or large Mobile routes.
- Refactor Mobile `AudioService`, Media3, Live CC, or playback session state machines.
- Refactor source subscription download pipeline or background download orchestration.
- Unify Web-local podcast API with `packages/api`.
- Move Python tests into Turbo or change CI workflows.
- Change OpenAPI `gen:types` output behavior.

## Completion Criteria

- The implementation changes only guardrails, scripts, docs, and low-risk backend cleanup.
- Runtime API/product behavior remains unchanged.
- Targeted Web, Mobile, package-script, and Backend verification commands complete or any failures are documented with exact output and downgrade scope.
- `git diff` shows no unrelated modifications.
