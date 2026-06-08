# AGENTS.md

This file is long-term memory for coding agents working in this repository. Keep it updated with stable decisions and pitfalls; avoid adding short-lived process notes.

`AGENTS.md` is the maintained source of truth for agent memory in this repo. `CLAUDE.md` and `GEMINI.md` are derived copies and should not be updated independently.

## Project Overview

This is a comprehensive AI-powered English learning platform that combines:

1. **Hybrid Dictionary** - Collins COBUILD + Longman LDOCE with AI context explanations
2. **Sentence Study** - Progressive i+1 learning with 4-stage scaffolding
3. **Voice Practice** - Real-time AI conversation with Gemini/Deepgram
4. **Scenario Roleplay** - Contextual dialogue with specified topics & tenses
5. **Podcast System** - Subscription, offline playback & AI transcription
6. **Audiobook Player** - Synchronized subtitles (SRT/VTT/LRC)
7. **SM-2 Review** - Spaced repetition with memory curve visualization
8. **Weak Points Tracking** - Unified view of difficult vocabulary & phrases

The backend is built with **FastAPI** and the frontend is a **React** Single Page Application (SPA) built with **Vite**.

## Development Setup

```bash
# Install dependencies (Root)
pnpm install
uv sync

# Run the Full Stack (Frontend + Backend)
pnpm turbo dev

# Run specific parts
pnpm turbo dev --filter=@lumoralingo/web      # Web only
pnpm turbo dev --filter=@lumoralingo/backend  # Backend only
pnpm dev:desktop                       # Desktop (Backend + Web + Electron)
pnpm dist:desktop:win                  # Desktop installer (Windows)
```

## Develop constraints
- Do not load an already loaded skill.
- Do not use SubAgent to implement features or change any code unless the user explicitly asks for it.
- Do not use git worktree. Unless the user explicitly asks for it, and use Worktree_* tools rather than git worktree commands directly if you have Worktree_* tools available.


## Architecture (Monorepo)

The project follows a **Monorepo** structure using `pnpm workspaces` and `Turborepo`.

### Workspace Structure

```
/
├── apps/
│   ├── web/                # React Vite App (前端 SPA)
│   │   ├── src/            # 前端源码
│   │   ├── public/         # 静态资源
│   │   └── scripts/        # 构建脚本
│   ├── mobile/             # Expo React Native (跨端移动应用)
│   │   ├── app/            # Expo 入口
│   │   ├── src/            # 移动端源码
│   │   └── assets/         # 移动端资源
│   ├── desktop/            # Electron 桌面壳 (Windows/macOS/Linux)
│   │   └── src/            # main/preload/renderer 入口
│   └── backend/            # 后端逻辑代理 (package.json only)
├── packages/
│   ├── api/                # 共享 API 逻辑 (认证、类型、客户端)
│   │   └── src/
│   ├── shared/             # 共享 Hooks、工具、状态 (Zustand)
│   │   ├── hooks/          # 纯逻辑 hooks (View Model 模式)
│   │   ├── utils/          # 通用工具函数
│   │   └── platform/       # 平台兼容性处理
│   ├── store/              # 全局状态管理 (Zustand stores)
│   │   └── src/
│   └── ui-tokens/          # 共享设计令牌 source/generator/generated outputs
│       ├── tokens/         # DTCG-style primitive/semantic/component/engineering token sources
│       ├── scripts/        # validation/build/freshness guardrails
│       └── generated/      # committed generated outputs
├── app/                    # Python 后端 (FastAPI)
│   └── AGENTS.md           # 后端所有文件的结构和功能说明文档
├── scripts/                # 工具脚本
│   ├── dev.ps1             # 开发服务器启动
│   ├── test.ps1            # 测试脚本
│   └── user_admin.py       # 用户管理
├── resources/              # 词典资源
│   └── dictionaries/       # MDX/MDD 词典文件
├── alembic/                # 数据库迁移
│   └── versions/
├── tests/                  # 测试套件
├── docs/                   # 文档
│   ├── playbooks/          # 项目操作手册
│   └── *.md                # 系统文档
└── turbo.json              # Turborepo 构建编排
```

## Shared Logic & Patterns (CRITICAL MEMORY)

### 1. Type Safety Contract (OpenAPI -> TypeScript)

1. Backend: Update Pydantic models in `app/models/`.
2. Root: Run `pnpm turbo gen:types`.
3. Frontend: `@lumoralingo/api/src/schema.d.ts` is updated.
4. Result: Types are available via `import { components } from '../schema'`.

### 2. Async Authentication & Token Storage

`AuthService` methods (`getAccessToken`, `isTokenExpired`) are **ASYNC** (return Promises).

```javascript
// BAD
const token = getAccessToken();
config.headers.Authorization = `Bearer ${token}`; // "[object Promise]" -> 401 Error

// GOOD
const token = await getAccessToken();
config.headers.Authorization = `Bearer ${token}`;
```

### 3. Shared Hooks (View Model Pattern)

**Location**: `packages/shared/src/hooks/`

Pure logic hooks (no UI). Example: `useWordExplainer` returns `{ data, actions }`.

### 4. Collocation Cache Reset Script

When collocation prompt/schema changes and you need full re-detection, use:

```bash
uv run python scripts/clear_collocation_cache.py --yes
```

This clears DB cache table `sentence_collocation_cache`; restart backend to clear in-memory cache too.

### 5. Design Tokens Single Source Of Truth

Detailed project contract: [Design Tokens Single Source Playbook](docs/playbooks/design-tokens-best-practices.md)

- `packages/ui-tokens/tokens/{primitive,semantic,component,engineering}` is the only editable design-token source of truth.
- `packages/ui-tokens/generated/**` is committed generated output; never hand-edit it.
- `tokens/platform/**` and root `tokens/*.json` are forbidden. Platform differences belong in token metadata, transforms, or formats.
- Legacy Cyber-Noir material may exist only under `packages/ui-tokens/tokens/legacy/cyber-noir/**` and must not enter default outputs.
- Web must import generated CSS before app CSS and consume the generated Tailwind preset; PWA manifest colors derive from generated tokens.
- Mobile must keep `nativewind/preset`, consume generated NativeWind/RN outputs through thin wrappers, and keep NativeWind fallback generated output as a plain object while app wrappers call `StyleSheet.create`.
- New hardcoded colors and high-risk NativeWind alpha utilities are blocked by guards; existing Mobile debt is time-boxed/count-based in `packages/ui-tokens/token-migration-allowlist.json` and should only shrink.
- After token changes run `pnpm tokens:build`, `pnpm tokens:check-generated`, and `pnpm lint:design-system`.

## Shortcuts (Windows)

```powershell
./scripts/dev.ps1        # Start Server (HTTP)
./scripts/dev.ps1 -Https # Start Server (HTTPS)
./scripts/test.ps1       # Run JS/Web/Mobile fast gate + backend unit tests
pnpm dev:desktop         # Start Backend + Web + Desktop shell
```

- Desktop detailed runbook moved to `docs/playbooks/desktop-runtime-release.md`.
- Memory contract (keep in mind):
  - Runtime mode default is `sidecar` and sidecar build is part of desktop `dist:*` pipeline.
  - Desktop verification commands are `pnpm test:desktop:smoke` and `pnpm test:desktop:e2e`.
  - Preload contract source stays in `apps/desktop/src/shared/ipc.ts` (`window.lumoraDesktop`).
  - Security boundaries remain strict (origin/frame checks + approved absolute-root file IPC).
  - Windows shell pitfalls (tray icon rasterization, native window shaping, scroll/titlebar constraints) are persistent and should be preserved.
  - Frameless titlebar layout should use root viewport cropping (`#root` fixed with `top: var(--lumoralingo-titlebar-height); bottom: 0`) instead of `body` padding compensation to avoid ghost scrolling.
  - Desktop routes that use `100dvh`/`100vh` formulas (especially `/nav` no-history min-height guards) must subtract `var(--lumoralingo-titlebar-height, 0px)`.
  - Desktop fullscreen route wrappers should use a titlebar-aware viewport height (`100dvh - var(--lumoralingo-titlebar-height, 0px)`) instead of raw `h-safe-viewport` to avoid top overflow after shell inset changes.
  - Desktop renderer polish must apply injected CSS before geometry script execution; parallel injection can cause delayed (about 1s) root reflow and visible page jump.
  - Desktop local-dev web entry should not force `upgrade-insecure-requests` when backend override targets `http://` IP origins; forced HTTPS upgrade causes certificate CN mismatch failures (`ERR_CERT_COMMON_NAME_INVALID`).

## Deployment Script Notes

- Deployment/rollback detailed runbook moved to `docs/playbooks/deployment-script-operations.md`.
- Memory contract (keep in mind):
  - `deploy.sh` auto-prunes dangling images (use `--no-prune` to keep intermediates).
  - `deploy.sh` defaults to preloaded-image deployment (`--no-build`); use `--build` only when server-side build is intentionally required.
  - `deploy/.env.build` is the deploy-only config source (`DEPLOY_BUILD_ON_SERVER`, `DEPLOY_APP_IMAGE`, `DEPLOY_APP_TAG`), while runtime app settings stay in `deploy/.env`.
  - `prod-rollback.sh` always takes a `pre_rollback` snapshot and prioritizes app-internal health verification.
  - Deploy persistence depends on `/var/lib/lumoralingo` (`app-data` volume + default `USER_HOME`/`CONTENT_ROOT`).
  - `restore.sh` / `health-check.sh` read DB identity from `deploy/.env`; `backup.sh` enforces env checks and strict shell mode.
  - CORS/WS allowlist envs (`CORS_ALLOWED_ORIGINS`, `WS_ALLOWED_ORIGINS`) are list fields and should use JSON array strings in `deploy/.env`; because deploy scripts use `source .env`, wrap those JSON values with outer single quotes (for example `'["http://127.0.0.1:5173"]'`) so shell parsing does not strip inner JSON quotes and trigger startup `SettingsError`.

## User Administration

> Detailed guide: [User Administration Playbook](docs/playbooks/user-administration.md)

Use `scripts/user_admin.py` for user management (create, migrate, reset password).

## Testing

- Frontend/mobile testing architecture detailed guide: [Frontend And Mobile Testing Playbook](docs/playbooks/frontend-mobile-testing.md)
- Backend testing architecture detailed guide: [Backend Testing Playbook](docs/playbooks/backend-testing.md)
- Memory contract (keep in mind):
  - Root frontend/mobile fast gate is `pnpm test:ci`; it intentionally uses explicit package filters for Web/Mobile tests, behavior tests, typechecks, and lints instead of broad `turbo test/typecheck/lint`.
  - `scripts/test.ps1` runs `pnpm test:ci` first, then backend fast pytest gate with `uv run pytest tests --ignore=tests/e2e -m "not external and not manual"`; environment-dependent Python e2e, external provider, and manual checks stay opt-in.
  - Backend fast integration tests live under `tests/integration/` and use the `integration` marker; provider/credential checks use `external`, and live/manual probes use `manual`.
  - Backend default pytest setup currently forces SQLite in `tests/conftest.py` before app import; do not treat the default gate as PostgreSQL-specific integration coverage.
  - Services that open independent `AsyncSessionLocal()` sessions can bypass request-scoped test transactions; avoid those flows in fast integration tests unless a fixture seam explicitly handles isolation.
  - Web UI behavior tests should use Testing Library in `apps/web/src/**/*.behavior.test.{ts,tsx}` and run with `pnpm --filter @lumoralingo/web test:ui`; keep plain Vitest for logic/contract/guard tests.
  - Mobile UI behavior tests should use React Native Testing Library; formal Jest/RNTL (`*.jest.test.{ts,tsx}` with `@testing-library/react-native`) owns migrated user-facing UI and route behavior, while Vitest stays for pure logic, scripts, guardrails, and explicit adapter-contract tests. Use `renderWithProviders` when shared providers are needed, and do not reintroduce `react-test-renderer`, `renderWithAct`, or renderer-warning suppression helpers under `apps/mobile/src`.
  - Mobile RNTL tests rely on `apps/mobile/src/test/setupRntl.ts` because RNTL internals use CommonJS `require("react-native")`; Vite aliases alone do not intercept that path, so do not remove the CJS loader patch unless the full mobile suite proves it unnecessary.
  - Playwright owns Web SPA runtime smoke coverage under `apps/web/e2e/`; route mocks must be explicit and unexpected `/api/**` calls should fail.
  - Maestro owns native mobile launch smoke coverage under `apps/mobile/maestro/`; it targets native app id `com.lumoralingo.practice` (not Expo Go), should tolerate logged-out or already-logged-in state through stable login/tab-shell text, and is manual/nightly until CI has stable native build/device provisioning.
  - Electron shell coverage remains separate from browser SPA coverage; keep `pnpm test:desktop:smoke` and `pnpm test:desktop:e2e` for preload/IPC/window boot.
  - Do not skip or quarantine red frontend/mobile tests silently; record owner, reason, exact failing command, removal criteria, and target removal date.

```bash
# Run JS/Web/Mobile fast gate + backend fast pytest gate
./scripts/test.ps1

# Run frontend/mobile fast CI gate only
pnpm test:ci

# Run backend fast pytest gate only
uv run pytest tests --ignore=tests/e2e -m "not external and not manual"

# Run backend fast integration layer only
uv run pytest tests/integration -m integration -v

# Run Voice Lab Integration Tests (Backend, external provider opt-in)
uv run pytest tests/test_voice_lab_integration.py -m external -v

# Run Deepgram WebSocket Tests (external provider opt-in)
uv run pytest tests/test_deepgram_websocket.py -m external -v

# Run Manual Verification Config (requires running server)
# 1. Start Dev Server: ./scripts/dev.ps1
# 2. Run Script: uv run python tests/verification/verify_deepgram_websocket.py
```

## Environment Configuration

> Detailed guide: [Environment Configuration Playbook](docs/playbooks/environment-configuration.md)

Create the project-root `.env` from `.env.example`; keep the minimal local bootstrap values and related runtime env notes in the playbook.

## Database Management

> Detailed guide: [Database Management Playbook](docs/playbooks/database-management.md)

Use `alembic` for migrations.

## TTS

The system uses **Edge-TTS** for audio.

- **Voice**: `en-US-AndrewMultilingualNeural`.
- **Backend assembly**: `app/app_factory.py` builds the FastAPI app and includes the composed router from `app/api/router.py`.

### Backend Maintainability Boundaries (Phase 2)

- Router/service dependency rule is strict: service modules must not import from `app.api.routers.*`; orchestration shared across routes belongs in `app/services/*`.
- Podcast transcription orchestration ownership is `app/services/content/podcast_transcription_service.py`; routers and source-subscription flows call this service instead of cross-calling router helpers.
- Learning write-command orchestration ownership is service-first: `app/services/learning/review_command_service.py` and `app/services/learning/sentence_study_recording_service.py`; routers map request/response and HTTP exceptions only.
- Podcast domain split contract: `PodcastService` is a facade; feed/query logic lives in `app/services/content/podcast_feed_service.py`, playback state in `app/services/content/podcast_playback_state_service.py`, favorites in `app/services/content/podcast_favorite_service.py`.
- Vocabulary usage aggregation pipeline is centralized in `app/services/learning/vocabulary_usage_pipeline.py`; `vocabulary_service.fetch_word_usages` composes pipeline steps while keeping public signatures stable.
- Unfamiliar items aggregation pipeline is centralized in `app/services/learning/unfamiliar_items_pipeline.py`; service keeps cache/version and response behavior unchanged.
- Learning mutation cache-bump policy is centralized in `app/services/core/cache_invalidation.py` (`invalidate_vocab_review_content`, `invalidate_vocab_and_review`, `invalidate_vocab_and_content`) and should be reused instead of ad-hoc multi-line version bumps.

## Core Systems (Detailed Documentation)

### Authentication System

Multi-user authentication with JWT tokens, token refresh strategy, and data migration tools. See: [Auth System Documentation](docs/auth-system.md)

- **Auth deps source**: `app/api/security/auth_deps.py` is the canonical home for auth dependencies (`get_current_user`, `require_current_user`, `get_current_user_id`); `app/api/deps/auth.py` re-exports them for router usage.
- **Web multi-account login contract**: before calling `login`, always bind runtime to the target account (`setActiveAccount`/`activateAccountById`) so `authService` base URL + token storage scope match that account; otherwise login can hit stale backend origin and produce refresh-time `401` after reload.
- **Web account switch/remove contract**: after switching/removing active account, immediately re-initialize auth routing (`activateAccountById` or `initializeAuthBaseUrlFromStorage`) so API origin and legacy token mirror the new active account.

### Database Layer

- **Engine**: PostgreSQL with async support (`asyncpg`).
- **ORM**: SQLAlchemy 2.0 with async sessions.
- **Migrations**: Alembic for schema versioning.
- **Test Isolation**: Tests use `lumoralingo_practice_test` database with transaction rollback per test.
- **Timestamp Contract**: server-side instants use UTC-aware semantics end-to-end. New ORM instant columns should use `TIMESTAMP(timezone=True)`, application writes should use `app/core/datetime_utils.py` helpers (for example `utc_now()`), and mixed-source aggregation/sorting must normalize legacy values before comparing.
- **Timestamp Migration Rule**: when converting legacy naive timestamp columns, do not assume one global interpretation. Follow the existing TIMESTAMPTZ migration precedent and classify each column explicitly as historical `Asia/Shanghai` wall-clock data or UTC-semantic data before writing the Alembic `postgresql_using` clause.

### LLM Service Pattern

All generators and routes should use the shared `llm_service` singleton in `app/services/core/llm.py` rather than creating clients directly.

### Content Feeder Service (Multi-Example)

`app/services/content/content_feeder.py` owns `get_all_examples(word)` for the Negotiation Interface and returns `WordExampleSet`-structured example navigation data.

### Dictionary Service

Detailed runtime/architecture guide moved to `docs/playbooks/dictionary-runtime.md`.

- Memory contract (keep in mind):
  - Raw dictionary files live under `resources/dictionaries/` and are scanned recursively at startup.
  - `app/services/dictionary/resource_service.py` owns dictionary asset/resource discovery and `/dict-assets` / `/dict/resource` lifecycle.
  - Source-specific parsed lookups must go through `app/services/dictionary/query_service.py`; do not reintroduce the old HTML aggregation lookup path.
  - `POST /api/dictionary/lookup` remains a thin compatibility adapter and must not regain manager-owned scanning/cache logic.
  - `DICTIONARY_QUERY_MODE` selects `local` vs `remote`; remote mode uses `DICTIONARY_SERVICE_BASE_URL` and must preserve existing response schemas.
  - The shared dictionary package under `packages/python/lumoralingo_dictionary/` owns contracts, schemas, parsers, and runtime helpers; app code should consume it instead of app-local shims.
  - Desktop and production readiness probes should target `/readyz`.

### Weak Points Dashboard

- **Web Route**: `/weak-points`.
- **API**: `GET /api/vocabulary/unfamiliar-items` is the unified unfamiliar-item aggregation surface.
- **Aggregation sources**: `SentenceLearningRecord.word_clicks/phrase_clicks`, `VocabLearningLog`, `ReviewItem.highlighted_items`, and `WordProficiency`.

### Web Home & Theme V2

- Detailed rules moved to `docs/playbooks/web-nav-home-theme-v2.md`.
- Memory contract (keep in mind):
  - `/nav` IA remains `Continue Learning -> Collections -> Source Grid -> Study Modes` with continue data from `/api/content/continue`.
  - No-history state stays task-first, supports discover-rail entry/return, and keeps in-session subscribe flow on rail.
  - Continue and chapter resume use canonical `content_progress_cursors`; EPUB mode entry is `book_id` first, with `metadata.resume_sentence_index` for chapter-level reopen.
  - Navigation consistency is strict: use `navigateBackOr` and reuse `AppTopNav` across top-level routes; `Library` and `Discover` source tabs remain responsibility-split.
  - Podcast collection routing/count contracts on nav (`/nav?collection=podcast`, `/api/podcast/feeds`) must be preserved.
  - Theme contracts remain token-driven (`bg`/`semantic`/`chart` split), and performance heatmap keeps dedicated 365-day data contract.
  - Study-time timezone contract: timestamps use UTC semantics (`TIMESTAMPTZ`); `/api/performance/study-time` uses IANA timezone (`tz` query) with invalid fallback to `UTC`; daily output prunes future local-day buckets.
  - Web media/resource URL resolution must be centralized in `apps/web/src/utils/mediaUrl.ts`; use `resolveBackendResourceUrl` / `buildContentAssetUrl` / `resolveCoverImageUrl`, avoid ad-hoc `/api/...` strings. Content asset URLs use `accessTokenFallback: auto` for cross-origin desktop; guardrail: `pnpm --filter @lumoralingo/web run lint:asset-url`.
  - List/card cover contract: clients should prefer structured thumbnails (`artwork.thumbnail_url`, `cover.thumbnail_url`, flat `thumbnail_url`) and avoid rendering inline `data:image` payloads in lists. Backend list payloads should not send inline base64 covers; old remote Reading base64 covers are repaired into cached `/api/content/cover-asset` thumbnails on read/asset access.

### Vocabulary Context History

- **API**: `GET /api/vocabulary/contexts?word=...`
- **Behavior**: returns explicit lookup history from `VocabLearningLog` only.
- **Metadata contract**: include `source_title` / `source_label` for source-aware WordInspector display.
- **Usage exploration**: `GET /api/vocabulary/usages?...` stays centralized in `app/services/learning/vocabulary_service.py`.

### Unified Unfamiliar Highlights

- Detailed cross-material contract moved to `docs/playbooks/unified-unfamiliar-highlights.md`.
- Memory contract (keep in mind):
  - Unfamiliar item aggregation source of truth is `GET /api/vocabulary/unfamiliar-items` (SLR clicks + lookup logs + review highlights + proficiency signals).
  - Cross-material highlighting is default-on for Reading, Sentence Study, Podcast intensive player, and Audiobook (casual + timeline); do not add per-page toggle.
  - Lookup logging must preserve provenance (`source_type` + `source_id`) for later context tracing and recommendation features.
  - `Mark Known` (`/api/proficiency/word`) must keep review queue clean: remove token from `ReviewItem.highlighted_items`, delete empty review items, and keep mastered tokens out of new `POST /api/review/create` payload persistence.
  - Mastered tokens must not appear in unfamiliar aggregation outputs (`/api/vocabulary/unfamiliar-items`, `/api/vocabulary/difficult-words`).

### Collins Dictionary Parser

High-quality structured data from Collins COBUILD dictionary.

- Runtime and ownership details: `docs/playbooks/dictionary-runtime.md`
- Parser maintenance and benchmarks: `docs/playbooks/dictionary-maintenance.md`

### LDOCE Dictionary Parser

Structured data from Longman LDOCE6++ dictionary.

- Runtime and ownership details: `docs/playbooks/dictionary-runtime.md`
- Parser maintenance and benchmarks: `docs/playbooks/dictionary-maintenance.md`

### Podcast System

Offline playback with PWA support, audio caching via Cache API, and episode state tracking (resume position, finished status). See: [Podcast System Documentation](docs/podcast-system.md)

- Detailed runtime/transcription rules moved to `docs/playbooks/podcast-system-runtime.md`.
- Memory contract (keep in mind):
  - Favorites remain server-backed (`podcast_favorite_episodes` + `/api/podcast/favorites*`).
  - Podcast playlists are server-backed per account (`podcast_playlists` + `podcast_playlist_items` + `/api/podcast/playlists*`); Web/Mobile legacy local playlist stores should only be used as one-time import sources.
  - Podcast playlists are saved user collections only. The current podcast playback list is player-owned (`Current List` / `Current Podcast List`) and must not appear as a playlist in Podcast tabs or add-to-playlist surfaces.
  - User-facing `Play Queue` is superseded; direct channel playback should use channel source context, playlist playback should use playlist source context, and completion should resolve next episodes from source context rather than a default playlist or static client-side upcoming-list snapshot.
  - Podcast progress authority is `podcast_episode_progress`: `position_seconds` is the only saved playback position; `is_finished` is independent and sticky. Do not reintroduce progress authority through `content_progress_cursors` or `user_episode_states`.
  - Podcast completion must be explicit from native playback completion or active-playing near-end fallback; paused/error position sync must not infer `is_finished` solely from near-end position.
  - Mobile v2 session snapshots should include native `duration_seconds` when known; backend progress duration may increase from client-observed duration to avoid stale RSS/enclosure durations making progress look complete too early.
  - Session tracking uses v2 ordered snapshot ingest (`/session/start-v2`, `/session/ingest-v2`, `/session/end-v2`) with token + `seq` monotonic contract.
  - Performance aggregation is version-aware: v2 from `podcast_listening_deltas.delta_seconds` by `occurred_at` day, v1 from `podcast_listening_sessions.total_active_seconds` fallback (no double count).
  - Web normal + intensive podcast playback must share `PodcastSessionTracker` (committed-only semantics).
  - Backend proxy playback URLs must use scoped podcast media tokens (`media_token`) instead of normal 15-minute access tokens; browser and native media elements may issue delayed Range requests after background/network interruptions.
  - Podcast web playback/session URL sinks must go through `resolveBackendResourceUrl` in `apps/web/src/utils/mediaUrl.ts` so backend override applies consistently.
  - Podcast offline scope must derive from active account context (account-bound backend origin + active-account token).
  - Downloads badge uses `PodcastContext.offlineEpisodes` as single source of truth.
  - Live CC provider routing stays backend-owned; Intensive Listening remains transcript-backed and must not show Live CC controls.
  - Intensive transcription contract is preserved in the playbook runbook.

### Audiobook System

Local audiobook playback with synchronized subtitle highlighting.

- Detailed runtime and surface contract moved to `docs/playbooks/audiobook-system.md`.
- Memory contract (keep in mind):
  - `content_progress_cursors` is the canonical audiobook progress record.
  - Audiobook casual and timeline modes share one resume cursor plus `last_mode`.
  - Web and mobile audiobook flows should stay aligned with the shared API client and playback hook.
  - Supported subtitle formats remain SRT, VTT, and LRC.

### Comic Provider Boundaries

- Detailed contract moved to `docs/playbooks/comic-content-protocol.md`.
- Memory contract (keep in mind):
  - Provider supports ZIP/CBZ, CBR/RAR through a bounded 7-Zip-style backend, and image-page EPUB under `library/comics`; do not add 7z/PDF/MOBI/OCR without dependency and threat-model review.
  - Default production Docker app images use Debian `p7zip-full` for Visual Reading CBR/RAR support; Bookworm `7zip` alone installs `7zz` without `Rar`/`Rar5` support, so keep final-image probes checking both formats.
  - `ComicManifest` is the single backend source of truth for catalog, units, bundle, asset, and progress metadata.
  - Clients must treat comic page assets as opaque `pages/{index}` paths; do not expose raw archive entry names.
  - Comic completion is durable on `content_progress.is_completed` + `completed_at`; rereading may move saved page backward without clearing completion.

### EPUB Provider Boundaries

Detailed contract moved to `docs/playbooks/content-protocol-epub.md`.

- Memory contract (keep in mind):
  - Routers/services should only use the EPUB provider's public methods.
  - EPUB parsing remains spine-first through the OPF package model.
  - EPUB assets must resolve by normalized manifest href and preserve bundle-equivalent access checks.
  - Fixed-layout and image-page units remain valid for Reading but not Sentence Study prose.
  - New progress writes should include typed `content_progress_cursors.locator` data while preserving legacy sentence progress fields.

### Source ID Parsing

Detailed contract moved to `docs/playbooks/content-protocol-epub.md`.

- Memory contract: reuse `app/services/core/source_id.py` helpers (`parse_source_id`, `parse_epub_source_id`) instead of ad-hoc parsing.

### Unified Content Protocol

Detailed contract moved to `docs/playbooks/content-protocol-epub.md`.

- Memory contract (keep in mind):
  - `GET /api/content/catalog/{source_type}`, `/units`, `/bundle`, and `/asset` are the stable unified content endpoints.
  - `content.py` remains composition-only; catalog/status and bundle/asset logic stay split.
  - Providers expose capabilities through `get_capabilities()` and `ContentBundle.metadata.capabilities`.
  - `GET /api/content/player/{source_type}/{content_id}` remains the unified player assembly endpoint.

### Content Source Subscription v1

- Detailed orchestration rules moved to `docs/playbooks/content-source-subscriptions-v1.md`.
- Memory contract (keep in mind):
  - Discover/subscription/shelf/download APIs are stable under `source_subscriptions.py` + `SourceSubscriptionsView` (`/sources`) orchestration.
  - `download_records` is the status source of truth; native downloads use shared artifact rows, while user rows still track personal status/history.
  - Reading native downloads persist under `CONTENT_ROOT/downloads/reading/{item_id}` and per-user EPUB access checks must remain enforced on catalog/units/bundle/asset endpoints.
  - Desktop web settings now use one unified content root (`desktopContentDownloadDir`) injected as backend `CONTENT_ROOT`; podcast offline audio is stored under `CONTENT_ROOT/downloads/podcasts`.
  - Built-in local subscriptions (`builtin:reading:local`, `builtin:audiobook:local`) are always active and non-unsubscribable; local-library directories stay isolated from remote download storage.
  - Built-in local Reading scans `CONTENT_ROOT/library/books` for Calibre-style book folders; EPUB/MOBI/AZW/AZW3 materialize to the managed `CONTENT_ROOT/cache/converted-epub` cache through Calibre `ebook-convert`, and PDF remains catalog-visible but unsupported.
  - Default production Docker app images include Calibre `ebook-convert` for out-of-the-box local MOBI/AZW/AZW3 conversion; custom slim/manual runtimes must provide `ebook-convert` on PATH or configure `EBOOK_CONVERT_BINARY`.
  - Persistent content index ownership: `source_items` stores item-level metadata, `source_item_units` stores chapter/page/track metadata, and nav-facing continue/source-summary/catalog/units/progress metadata paths should read the index instead of provider filesystem scans. Manual rebuild: `uv run python scripts/rebuild_content_index.py --scope all`.
  - Podcast-in-library view must reuse channel discovery UI (`PodcastChannelDiscovery`) and keep `/podcast/search` behavior aligned.
  - Discover fetch remains GitHub-token-aware with TTL cache + stale-while-refresh single-flight behavior, and discover tab avoids duplicate bootstrap fetches.

### Content Renderer System

Unified rendering system for different content types (epub, podcast, audiobook). See: [Content Renderer Playbook](docs/playbooks/content-renderer.md)

**CRITICAL Memory**:

- Use `studyWordSet` + `studyPhraseSet` (NOT `studyHighlightSet`) - split for different rendering styles
- Use `getCollocations` callback (NOT static collocations array) - each sentence needs its own collocations
- `MemoizedSentence.jsx` re-exports `SentenceBlock` - always use `SentenceBlock` for new code
- Collocation detection outputs `reasoning` (English rationale) + `difficulty` (1/2/3) + optional `confidence`; frontend/mobile apply global real-time filtering via `collocationDisplayLevel` (`basic|core|full`) across reading/sentence-study/podcast/audiobook/review flows
- Reading wordlist highlight toggle must only control `highlightSet` (CET/COCA); do not gate study highlights with the same flag
- Reading study highlight baseline hydrates from global `bundle.study_highlights` (SentenceStudy clicks), then merges source-scoped lookup logs
- If wordlist switching appears ineffective, first verify `/api/books/` is non-empty (seed via `uv run python scripts/seed_word_lists.py`)
- Cross-mode continuity: Sentence Study unknown-word continuity depends on `bundle.study_highlights` global aggregation
- Pass custom logic via props; the renderer handles all rendering internally
- Reading progressive collocation loading must keep container-scoped sentence re-observation (MutationObserver on the reading container, not global document)

### Coach Service (Agentic)

Central orchestrator for "Neural Link" mode with tool-using agent pattern. LLM decides UI components via DSML parser. Includes Voice/WebSocket integration. See: [Coach Service Documentation](docs/coach-service.md)

### Context-Aware Image Generation

- **Service**: `app/services/ai_tools/image_generation.py` using Zhipu GLM-Image.
- **Trigger**: LLM analyzes sentence context to determine if visual aid helps understanding.
- **Parallelism**: Image detection runs parallel to text explanation to reduce latency.
- **Storage**: generated images are stored in Postgres (`generated_images` table) as raw bytes.
- **Config**: Controlled by `ENABLE_IMAGE_GENERATION` in `.env`.
- **Frontend**: `WordInspector` receives `image_check` events via SSE to trigger generation.

## Key Design Patterns

Treat this file as project memory: update it when stable architecture/contracts/pitfalls change, and avoid temporary implementation-progress notes.

### 1. LLM Content Generation

All generation must go through the shared `llm_service` singleton in `app/services/core/llm.py`; do not instantiate feature-local LLM clients.

### 2. Unified Log System (Log Bridge)

Detailed guide moved to `docs/playbooks/log-bridge.md`.

- Memory contract (keep in mind):
  - Frontend and backend logs are centralized in `logs/unified.log`.
  - Frontend logging is bridged through `frontend/src/utils/logBridge.js`.
  - Do not commit `logs/unified.log`.

### 2.5 User Action Tracking (Analytics)

Detailed guide moved to `docs/playbooks/analytics-tracking.md`.

- Memory contract (keep in mind):
  - Structured learning behavior persists in `user_action_events`.
  - Analytics ingestion/query logic stays separate from debug logging.
  - Web tracking uses `apps/web/src/utils/analyticsTracker.ts` batched flush semantics.
  - Current scope remains factual behavior tracking only.

### 3. Multi-Dictionary Isolation

- **No Global Base URL**: We do _not_ use `<base>` tags in the frontend.
- **Path Rewriting**: The backend rewrites all relative asset links at runtime to point to their specific dictionary subdirectory.
- This prevents CSS/JS conflicts between different dictionaries.

### 4. Review Algorithm Debugging

Detailed guide moved to `docs/playbooks/review-debugging.md`.

- Memory contract (keep in mind):
  - Review debug web tools live under `/debug/*` with legacy `/performance/*` redirects preserved.
  - SM-2 math and debug aggregation stay in `app/services/learning/review_service.py`.
  - `tests/test_sm2_core.py` guards mathematical correctness.
  - `/undo` reverts the last review's SM-2 state changes.

### 4.5 Content Review Queues

- Detailed rules moved to `docs/playbooks/content-review-queues.md`.
- Memory contract (keep in mind):
  - Content-level review queues remain separate from sentence-level SM-2; do not merge Reading/Podcast content review into `review_items` / `/api/review/*`.
  - Reading auto-enrolls once on first chapter completion; later rereads must not create duplicates or reschedule.
  - Podcast review enrollment is manual from intensive-player completion; old sentence-level `Add All to Review` path is removed.
  - Session start is resume-first; Podcast review web resume is keyed by `signal_key`.
  - Completion and abandon writes are idempotent; only explicit abandon resets item to stage 0.

### 5. Async/Sync Hybrid

- **API Routes**: Use `async def` and run blocking LLM calls in thread pools via `run_in_threadpool`.
- **CRITICAL RULE**: Do NOT use `async def` for CPU-bound or blocking I/O operations (like `time.sleep`, heavy file parsing) unless you `await` them. If you can't await them, use `def` (sync) so FastAPI runs them in a thread pool. Mixing blocking code in `async def` will freeze the entire event loop.
- **Database**: All DB operations are async using `AsyncSessionLocal`.
- **Concurrent DB Tasks**: Never share one `AsyncSession` across `asyncio.gather` tasks; create isolated sessions per concurrent task (same pattern as collocation batch detection and stats aggregation).
- **Tests**: Use `pytest-asyncio` with function-scoped fixtures for isolation.

## File Locations

**Source Code**:

- `app/` - Main application package
  - `services/` - Business logic
  - `api/routers/` - FastAPI routers
- `frontend/src/components/sentence-study/` - Sentence Study views & components
- `templates/` - Jinja2 HTML templates
- `resources/dictionaries/` - MDX/MDD dictionary files
- `alembic/` - Database migrations

**User Data**:

- `~/.lumoralingo/` - Storage for user/runtime data
- **PostgreSQL**: Primary storage for sessions, stories, attempts, and chat history

## Common Pitfalls

Windows testing conflicts, Tailwind CSS variable issues, NativeWind alpha syntax limitations, podcast RSS limits, and Docker dependency management. See: [Common Pitfalls Documentation](docs/common-pitfalls.md)

- JSON payload persistence pitfall: when writing Pydantic objects into SQLAlchemy `JSON/JSONB` columns (e.g., study basket payloads), use `model_dump(mode="json")` instead of plain `model_dump()` to avoid `datetime` serialization failures at DB commit.
- Multi-account desktop/web pitfall: if podcast downloads badge count differs from downloads list, first verify offline scope source (`active account backend/token`) before backend debugging; mixed scopes can show foreign episode IDs and seemingly random titles.
- Mobile podcast artwork pitfall: keep cover image container geometry stable across active/inactive states; changing `borderWidth`, padding, or size around `expo-image`/RN image nodes can trigger Android native image re-layout where `onLoad` succeeds but the bitmap renders blank. Prefer fixed border widths with color-only state changes.
- Expo SDK 54 mobile pitfall: `expo` bundles native `react-native-worklets@0.5.1`; under `pnpm`, permissive peer resolution from `react-native-reanimated` can float JS `react-native-worklets` to `0.7.x` and crash at startup with `WorkletsError` version mismatch. Keep `apps/mobile/package.json` pinned to `react-native-worklets: 0.5.1` unless the native shell/SDK is upgraded in sync.
- Android emulator/dev-client startup pitfall: if the app gets stuck on an endless loading screen at launch, or if the focused app stops emitting expected React Native/logcat events such as `/reading-benchmark` `[ReadingBenchmark]` logs, a practical recovery is to close the app, fully close the Android emulator, then restart the emulator and open the app again; this often clears the stuck dev-client/runtime state without code changes.
- Android ADB screenshot pitfall: avoid using `adb exec-out screencap -p > ...` during automated agent flows (for example writing `reading-benchmark.png` under the temp opencode directory), because capturing/reading screenshots can interrupt the whole workflow. Prefer logcat/text-based verification unless the user explicitly asks for image capture.

### Content Renderer Pitfalls

See: [Content Renderer Playbook](docs/playbooks/content-renderer.md) for detailed pitfalls and solutions.

### Mobile Viewport & Full-Screen Layout Pitfalls

Web 全屏页面（精听播放器、Audiobook 播放器）在真机移动浏览器上的三个高频陷阱，DevTools 模拟器无法复现。See: [Mobile Viewport Pitfalls Playbook](docs/playbooks/mobile-viewport-pitfalls.md)

**Quick Reference**:

- `min-h-screen` 会杀死 `h-dvh` — `min-height: 100vh` 优先级高于 `height: 100dvh`，底部被裁
- 整页可滑动 / 地址栏手势 — 需三层防御：`fixed inset-0` + body lock + `overscroll-y-contain`
- 移动端控件堆叠溢出 — 时间贴进度条、播放行纯居中、冗余文字隐藏
- **TopNav + Fullscreen Rule (Web)**: 使用 `AppTopNav` 的全屏页面（如 `/nav`）必须采用 `h-safe-viewport + flex` 外层，并将实际滚动放在内部 `flex-1 min-h-0 overflow-y-auto overscroll-y-contain` 容器；避免 `AppTopNav + min-h-screen` 叠加导致“空页面也可上下滚动”。
- **Fullscreen Container Rule (Web)**: 非 TopNav 的全屏学习页面（如 `sentence-study`、`voice`、`audiobook`、`podcast detail`）应优先使用“内部滚动区隔离” (`min-h-0 + overflow-y-auto + overscroll-y-contain`)；当真机出现整页滑动/地址栏手势（例如 `/reading` 详情页首屏顶部工具栏消失、轻微滑动后才出现）时，升级为 `fixed inset-*` 根容器 + `html/body` scroll lock。

## Mobile Architecture & Guidelines

React Native + Expo + NativeWind architecture. Covers audio background tasks, WebView bridge, voice PTT, Zustand persistence, and SSE streaming. See: [Mobile Architecture Documentation](docs/mobile-architecture.md)

- Detailed mobile architecture rules moved to `docs/playbooks/mobile-architecture.md`.
- Memory contract (keep in mind):
  - Reading/Sentence Study list entry stays shared in `UnifiedArticleListMobile.tsx`.
  - Mobile Reading article rendering is native-first under `apps/mobile/src/features/reading/native/`; do not reintroduce the old mobile `WebView`/`htmlGenerator.ts` reading path.
  - Mobile reading collocation/filter semantics must stay aligned with web `SentenceBlock.tsx`, with single-source filtering logic in `packages/shared/src/utils/collocationHighlight.ts`.
  - `CollocationLevelSwitch.tsx` remains the shared UI for `collocationDisplayLevel` across reading/sentence-study/podcast/audiobook mobile flows.
  - Settings parity with web is strict (`podcastSpeed`, `transcriptionRemote*` key semantics and provider-specific parameter mapping).
  - Mobile audio playback and recording should use `expo-audio`; `expo-av` has been removed and `apps/mobile/src/utils/noExpoAvDependency.test.ts` guards against reintroducing it.
  - Mobile parity card shells must keep critical visuals in RN `StyleSheet`; foundation alpha backgrounds (`bg-bg-base/xx`, etc.) are banned. Use generated `colorTokens` / `rgbaToken` / `nativeWindFallbacks` instead of raw hardcoded colors.
  - Mobile style guardrail: `pnpm --filter @lumoralingo/mobile run lint:styles`.
  - Mobile podcast Live CC belongs only to normal playback; Intensive Listening remains transcript-backed.

## Playbooks (Detailed Tool Guides)

以下 Playbook 模块包含详细操作指南，需要时按需加载：

如果经过重复验证发现 Playbook 流程、命令或注意事项需要更新，应直接更新对应位置，保持文档与实际操作一致。

| Playbook                       | 路径                                                                                                   | 何时使用                                                                                                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Enhanced API Client**        | [docs/playbooks/api-client.md](docs/playbooks/api-client.md)                                           | **HTTP 请求** - 便利方法、错误处理、流式响应、超时控制                                                                                                                         |
| **Content Renderer**           | [docs/playbooks/content-renderer.md](docs/playbooks/content-renderer.md)                               | **内容渲染** - SentenceBlock、Collocation、Renderer 架构                                                                                                                       |
| **Content OCR Runtime**        | [docs/playbooks/content-ocr-runtime.md](docs/playbooks/content-ocr-runtime.md)                         | **Content OCR** - Provider 选择、PaddleOCR-VL 依赖、Desktop packaged 行为、CLI/Docker/self-hosted OCR 边界                                                                      |
| **Content Review Queues**      | [docs/playbooks/content-review-queues.md](docs/playbooks/content-review-queues.md)                     | **内容复习** - Reading/Podcast 复习 enrollment、session 生命周期、进度持久化与 scheduling                                                                                      |
| **Mobile Architecture**        | [docs/playbooks/mobile-architecture.md](docs/playbooks/mobile-architecture.md)                         | **移动端开发** - 架构契约、跨端内容流与设置一致性                                                                                                                              |
| **Mobile Dev Pitfalls**        | [docs/playbooks/mobile-dev-pitfalls.md](docs/playbooks/mobile-dev-pitfalls.md)                         | **移动端开发** - NativeWind 样式问题、Alpha 语法、条件 className、小型连续动画卡顿                                                                                              |
| Mobile React Profiler          | [docs/playbooks/mobile-react-profiler.md](docs/playbooks/mobile-react-profiler.md)                     | **移动端性能排查** - React DevTools Profiler 导出解析、commit/fiber 热点定位、Reading/List 首屏渲染优化                                                                        |
| Mobile Viewport Pitfalls       | [docs/playbooks/mobile-viewport-pitfalls.md](docs/playbooks/mobile-viewport-pitfalls.md)               | **Web 全屏页面** - dvh/vh 冲突、地址栏手势、控件紧凑化                                                                                                                         |
| Mobile Quick Reference         | [docs/MOBILE_QUICK_REFERENCE.md](docs/MOBILE_QUICK_REFERENCE.md)                                       | **移动端开发** - 快速参考与代码模板                                                                                                                                            |
| Transcription Service          | [docs/transcription-service.md](docs/transcription-service.md)                                         | **远程转写服务** - Client/Server 配置指南                                                                                                                                      |
| Podcast Transcription Modes    | [docs/playbooks/podcast-transcription-deployment-modes.md](docs/playbooks/podcast-transcription-deployment-modes.md) | **Podcast 转写部署** - 本地一体化、生产调用本地 worker、分离 worker、官方 provider 配置                                                                                         |
| User Administration            | [docs/playbooks/user-administration.md](docs/playbooks/user-administration.md)                         | **管理用户** - 创建、迁移数据、重置密码                                                                                                                                        |
| Environment Configuration      | [docs/playbooks/environment-configuration.md](docs/playbooks/environment-configuration.md)             | **环境配置** - 本地 `.env` 必填项、根环境变量与相关运行时说明                                                                                                                  |
| Database Management            | [docs/playbooks/database-management.md](docs/playbooks/database-management.md)                         | **数据库维护** - Alembic 迁移命令                                                                                                                                              |
| DB Explain Analyze             | [docs/playbooks/db-explain-analyze.md](docs/playbooks/db-explain-analyze.md)                           | **数据库性能排查** - 当接口怀疑被 PostgreSQL、索引、行数或大 JSON 响应拖慢时使用，包含 Windows/PowerShell 可直接运行的 `EXPLAIN ANALYZE`、代表用户选择、索引验证与常见踩坑规避 |
| Dictionary Runtime             | [docs/playbooks/dictionary-runtime.md](docs/playbooks/dictionary-runtime.md)                           | **词典运行时** - 词典加载、查询路由、资源代理、shared package 与本地/桌面/生产运行模式                                                                                        |
| Dictionary Maintenance         | [docs/playbooks/dictionary-maintenance.md](docs/playbooks/dictionary-maintenance.md)                   | **词典维护** - Parser Golden Standard 测试                                                                                                                                     |
| Log Bridge                     | [docs/playbooks/log-bridge.md](docs/playbooks/log-bridge.md)                                           | **统一日志** - 前后端日志桥接、分类与 `unified.log` 调试入口                                                                                                                   |
| Mobile Voice Debugging         | [docs/playbooks/mobile-voice-debugging.md](docs/playbooks/mobile-voice-debugging.md)                   | **移动端调试** - HTTPS 证书与远程调试                                                                                                                                          |
| Mobile CDP And ADB Debugging   | [docs/playbooks/mobile-cdp-adb-debugging.md](docs/playbooks/mobile-cdp-adb-debugging.md)               | **移动端调试** - RN DevTools CDP、ADB/logcat、Network、Performance entries、gfxinfo 与 UI hierarchy 验证                                                                        |
| Chrome MCP Performance And E2E | [docs/playbooks/chrome-mcp-performance-e2e.md](docs/playbooks/chrome-mcp-performance-e2e.md)           | **性能排查/E2E 验证** - Chrome MCP trace、Network、Performance API 与页面流程验证                                                                                              |
| Frontend And Mobile Testing    | [docs/playbooks/frontend-mobile-testing.md](docs/playbooks/frontend-mobile-testing.md)                 | **前端/移动端测试** - Vitest、Testing Library、RNTL、Playwright、Maestro 分层与 CI 门禁                                                                                          |
| Backend Testing                | [docs/playbooks/backend-testing.md](docs/playbooks/backend-testing.md)                                 | **后端测试** - pytest 分层、fast integration、markers、默认 gate 与 SQLite/Postgres 边界                                                                                       |
| Post-Change Verification       | [docs/playbooks/post-change-verification.md](docs/playbooks/post-change-verification.md)               | **代码变更后、通知用户前** - 自动验证变更是否有问题                                                                                                                            |
| Desktop Runtime & Release      | [docs/playbooks/desktop-runtime-release.md](docs/playbooks/desktop-runtime-release.md)                 | **桌面端开发/发布** - Electron 运行时、IPC、打包签名、诊断与校验                                                                                                               |
| Deployment Script Operations   | [docs/playbooks/deployment-script-operations.md](docs/playbooks/deployment-script-operations.md)       | **部署运维** - deploy/backup/rollback/health-check 脚本约束                                                                                                                    |
| Web Nav Home Theme V2          | [docs/playbooks/web-nav-home-theme-v2.md](docs/playbooks/web-nav-home-theme-v2.md)                     | **Web 首页导航** - /nav IA、无历史态、Discover Rail、主题与热力图契约                                                                                                          |
| Podcast System Runtime         | [docs/playbooks/podcast-system-runtime.md](docs/playbooks/podcast-system-runtime.md)                   | **Podcast 开发** - 收藏/播放/播放队列/AI 转写与精听契约                                                                                                                        |
| Unified Unfamiliar Highlights  | [docs/playbooks/unified-unfamiliar-highlights.md](docs/playbooks/unified-unfamiliar-highlights.md)     | **跨材料词汇高亮** - 全局收集、来源保留、Mark Known 回收契约                                                                                                                   |
| Content Source Subscription v1 | [docs/playbooks/content-source-subscriptions-v1.md](docs/playbooks/content-source-subscriptions-v1.md) | 订阅源发现/订阅/书架/下载编排与访问控制契约                                                                                                                                    |
| Audiobook System               | [docs/playbooks/audiobook-system.md](docs/playbooks/audiobook-system.md)                               | **有声书系统** - Provider、路由、进度、字幕与 Web/Mobile 播放契约                                                                                                              |
| Content Protocol EPUB          | [docs/playbooks/content-protocol-epub.md](docs/playbooks/content-protocol-epub.md)                     | **内容协议** - EPUB provider 边界、统一 content API、source id 与 progress locator 契约                                                                                       |
| EPUB Parse Quality             | [docs/playbooks/epub-parse-quality.md](docs/playbooks/epub-parse-quality.md)                           | **EPUB 解析质量** - 新增 Reading EPUB 后检查章节、标题、generated pages 与 parse quality 状态                                                                                 |
| Comic Content Protocol         | [docs/playbooks/comic-content-protocol.md](docs/playbooks/comic-content-protocol.md)                   | **漫画内容** - ZIP/CBZ catalog、units、bundle、asset、progress 协议契约                                                                                                        |
| Analytics Tracking             | [docs/playbooks/analytics-tracking.md](docs/playbooks/analytics-tracking.md)                           | **行为追踪** - 用户行为事件入库、查询 API、Web tracker 与 agent 时间线事实数据                                                                                                 |
| Local Deployment               | [docs/playbooks/local-deployment.md](docs/playbooks/local-deployment.md)                               | Docker 本地/内网部署                                                                                                                                                           |
| Voice Integrations             | [docs/playbooks/voice-integrations.md](docs/playbooks/voice-integrations.md)                           | 调用 ElevenLabs/Deepgram/Gemini/Dashscope 语音 API                                                                                                                             |
| AUI Streaming Protocol         | [docs/playbooks/aui-streaming-protocol.md](docs/playbooks/aui-streaming-protocol.md)                   | 实现或调试 Agent 实时流式 UI 更新                                                                                                                                              |
| Podcast Architecture           | [docs/playbooks/podcast-architecture.md](docs/playbooks/podcast-architecture.md)                       | **Podcast 开发** - Apple API 策略与缓存机制                                                                                                                                    |
| Review Debugging               | [docs/playbooks/review-debugging.md](docs/playbooks/review-debugging.md)                               | **复习调试** - SM-2 schedule、memory curve、debug endpoint 与 undo 契约                                                                                                        |
| SDK Debugging                  | [docs/playbooks/sdk-debugging.md](docs/playbooks/sdk-debugging.md)                                     | 第三方 SDK 调用失败的诊断方法                                                                                                                                                  |
| API Docs Query                 | [docs/playbooks/api-docs-query.md](docs/playbooks/api-docs-query.md)                                   | 查询 ElevenLabs/Deepgram 离线 API 文档                                                                                                                                         |
| Design Tokens Single Source    | [docs/playbooks/design-tokens-best-practices.md](docs/playbooks/design-tokens-best-practices.md)       | **设计系统开发** - 当前工程 design-token 单一来源、generated outputs、Web/Mobile 消费方式与 guardrails                                                                         |
