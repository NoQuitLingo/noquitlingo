# CLAUDE.md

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
│   └── ui-tokens/          # 共享设计令牌 (颜色、字体、间距)
│       └── src/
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

## Shortcuts (Windows)

```powershell
./scripts/dev.ps1        # Start Server (HTTP)
./scripts/dev.ps1 -Https # Start Server (HTTPS)
./scripts/test.ps1       # Run JS/Web/Mobile fast gate + backend unit tests
pnpm dev:desktop         # Start Backend + Web + Desktop shell
```

test environment account:

- username: `admin@test.com`
- password: `111admin@test.com`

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
  - Deploy persistence depends on `/var/lib/lumoralingo` (`app-data` volume + default `USER_HOME`/`CONTENT_DOWNLOAD_DIR`).
  - `restore.sh` / `health-check.sh` read DB identity from `deploy/.env`; `backup.sh` enforces env checks and strict shell mode.
  - CORS/WS allowlist envs (`CORS_ALLOWED_ORIGINS`, `WS_ALLOWED_ORIGINS`) are list fields and should use JSON array strings in `deploy/.env`; because deploy scripts use `source .env`, wrap those JSON values with outer single quotes (for example `'["http://127.0.0.1:5173"]'`) so shell parsing does not strip inner JSON quotes and trigger startup `SettingsError`.

## User Administration

> Detailed guide: [User Administration Playbook](docs/playbooks/user-administration.md)

Use `scripts/user_admin.py` for user management (create, migrate, reset password).

## Testing

- Frontend/mobile testing architecture detailed guide: [Frontend And Mobile Testing Playbook](docs/playbooks/frontend-mobile-testing.md)
- Memory contract (keep in mind):
  - Root frontend/mobile fast gate is `pnpm test:ci`; it intentionally uses explicit package filters for Web/Mobile tests, behavior tests, typechecks, and lints instead of broad `turbo test/typecheck/lint`.
  - `scripts/test.ps1` runs `pnpm test:ci` first, then backend unit tests with `uv run pytest tests --ignore=tests/e2e`; environment-dependent Python e2e checks stay separate unless intentionally reintroduced.
  - Web UI behavior tests should use Testing Library in `apps/web/src/**/*.behavior.test.{ts,tsx}` and run with `pnpm --filter @lumoralingo/web test:ui`; keep plain Vitest for logic/contract/guard tests.
  - Mobile UI behavior tests should use React Native Testing Library through the shared `apps/mobile/src/test/` helpers; import RNTL from `@testing-library/react-native/pure`, use `renderWithProviders` when shared providers are needed, and avoid adding new behavior tests with direct `react-test-renderer` tree assertions.
  - Mobile RNTL tests rely on `apps/mobile/src/test/setupRntl.ts` because RNTL internals use CommonJS `require("react-native")`; Vite aliases alone do not intercept that path, so do not remove the CJS loader patch unless the full mobile suite proves it unnecessary.
  - Playwright owns Web SPA runtime smoke coverage under `apps/web/e2e/`; route mocks must be explicit and unexpected `/api/**` calls should fail.
  - Maestro owns native mobile launch smoke coverage under `apps/mobile/maestro/`; it targets native app id `com.lumoralingo.practice` (not Expo Go), should tolerate logged-out or already-logged-in state through stable login/tab-shell text, and is manual/nightly until CI has stable native build/device provisioning.
  - Electron shell coverage remains separate from browser SPA coverage; keep `pnpm test:desktop:smoke` and `pnpm test:desktop:e2e` for preload/IPC/window boot.
  - Do not skip or quarantine red frontend/mobile tests silently; record owner, reason, exact failing command, removal criteria, and target removal date.

```bash
# Run JS/Web/Mobile fast gate + backend unit tests
./scripts/test.ps1

# Run frontend/mobile fast CI gate only
pnpm test:ci

# Run all backend pytest tests directly, including environment-dependent tests when configured
uv run pytest tests -v

# Run Voice Lab Integration Tests (Backend)
uv run pytest tests/test_voice_lab_integration.py -v

# Run Deepgram WebSocket Tests
uv run pytest tests/test_deepgram_websocket.py -v

# Run Manual Verification Config (requires running server)
# 1. Start Dev Server: ./scripts/dev.ps1
# 2. Run Script: uv run python tests/verification/verify_deepgram_websocket.py
```

## Environment Configuration

Create a `.env` file in the project root:

```env
# Required for LLM features
DEEPSEEK_API_KEY=your_key
DEEPSEEK_BASE_URL=https://api.deepseek.com/v1
MODEL_NAME=deepseek-chat

# Required for Voice feature
GEMINI_API_KEY=your_key
DASHSCOPE_API_KEY=your_key # Alibaba Cloud Dashscope (Qwen)

# Database (defaults to local postgres)
DATABASE_URL=postgresql+asyncpg://postgres:postgres@localhost:5432/lumoralingo_practice
SQL_ECHO=false  # Set true to log SQL statements and parameters

# Network / TLS
OUTBOUND_SSL_VERIFY=true  # Keep true in production; set false only for trusted local proxy debugging

# Authentication (IMPORTANT: Change SECRET_KEY in production!)
# Generate with: openssl rand -hex 32
SECRET_KEY=your-32-byte-hex-secret-key
ALLOW_REGISTRATION=true  # Set to false to disable public registration
```

## Database Management

> Detailed guide: [Database Management Playbook](docs/playbooks/database-management.md)

Use `alembic` for migrations.

## TTS

The system uses **Edge-TTS** for audio.

- **Library**: `edge-tts` (Official Microsoft Edge TTS API wrapper).
- **Voice**: `en-US-AndrewMultilingualNeural`.
- **Flow**: Backend streams bytes -> Frontend plays Blob via Web Audio API.

### Backend Internal Structure (`app/`)

```
app/
├── main.py, config.py          # Entry & Config
├── app_factory.py              # FastAPI assembly (lifespan, routers, middleware, SPA mount)
├── core/db.py                  # SQLAlchemy async session
├── services/                   # Business Logic
│   ├── llm.py                  # DeepSeek + Gemini Client
│   ├── dictionary/resource_service.py  # Dictionary asset/resource lifecycle
│   └── ...
├── api/routers/                # FastAPI Routers
└── models/                     # Pydantic & ORM Models
```

- **API router composition**: `app/api/router.py` is the single aggregation entry that composes feature-interface package routers (`app/api/routers/core/`, `app/api/routers/content_interfaces/`, `app/api/routers/learning/`, `app/api/routers/voice_interfaces/`, `app/api/routers/ai_tools/`, `app/api/routers/aui/`); each package internally includes its own sub-routers; `app/app_factory.py` includes this composed router.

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

The `llm_service` singleton in `app/services/core/llm.py` provides:

- **Sync Client**: `llm_service.sync_client` (OpenAI/DeepSeek) for blocking operations.
- **Async Client**: `llm_service.async_client` for async endpoints.
- **Voice Client**: `llm_service.voice_client` (Gemini) for WebSocket voice sessions.

ALL generators and routes use this service rather than creating clients directly.

### Content Feeder Service (Multi-Example)

- **Role**: Feeds rich content to the Negotiation Interface.
- **Service**: `app/services/content/content_feeder.py`.
- **Method**: `get_all_examples(word)` orchestrates dictionary parsing and structures data for navigation.
- **Models**: Uses `WordExampleSet` to support hierarchical navigation (Word -> Entry -> Sense -> Example).

### Dictionary Service

The application supports loading multiple MDX dictionaries simultaneously.

- **Source**: `resources/dictionaries/` (recursive scan at startup).
- **App resource boundary**: `app/services/dictionary/resource_service.py` owns dictionary asset/resource discovery plus startup/shutdown lifecycle for `/dict-assets` and `/dict/resource`.
- **Asset Serving**:
  - Dictionary HTML rewriting uses absolute proxy paths (`/dict-assets/{subdir}/...`) for CSS/JS.
  - Binary assets (images/audio) are served via `/dict-assets/{path}` tunnel.
- Falls back to MDD cache if file not found on disk.
- **Structured lookup boundary**: source-specific parsed lookups should go through `app/services/dictionary/query_service.py` (`dictionary_query_service.lookup_collins` / `lookup_ldoce`); the old HTML aggregation lookup path is removed and should not be reintroduced.
- **Legacy lookup adapter**: `POST /api/dictionary/lookup` is retained only as a thin compatibility adapter for existing frontend callers; it must compose `dictionary_query_service` structured lookups and should not regain manager-owned dictionary scanning/cache logic.
- **Runtime mode switch**: `DICTIONARY_QUERY_MODE` selects `local` vs `remote`; remote mode uses `DICTIONARY_SERVICE_BASE_URL` and keeps existing response schemas stable.
- **Concurrency rule**: SQLite compatibility paths should use metadata plus per-request read connections, not one long-lived shared query connection per DB.
- **Standalone microservice**: the deployable dictionary service lives under `apps/services/dictionary-service/` and exposes `GET /livez`, `GET /readyz`, compatibility `GET /healthz`, and `GET /api/dictionary/collins/{word}` / `GET /api/dictionary/ldoce/{word}` with optional `include_raw_html` and `X-Dictionary-Service-Key`.
- **Shared dictionary package**: the canonical dictionary package lives under `packages/python/lumoralingo_dictionary/` with `src/lumoralingo_dictionary/` layout and is installed as `lumoralingo-dictionary`, imported in code as `lumoralingo_dictionary`; it owns dictionary contracts, schemas, parsers, and default local runtime/factory helpers. Both the main backend and the standalone dictionary service should depend on this package instead of defining app-local schema/protocol shims.
- **Managed dev dictionary runtime**: backend local development defaults to `DICTIONARY_QUERY_MODE=remote`, `DICTIONARY_SERVICE_BASE_URL=http://127.0.0.1:8011`, and `DICTIONARY_SERVICE_MANAGED=true`; the backend auto-starts the dictionary service only for loopback targets.
- **Desktop dictionary runtime**: packaged desktop starts dictionary sidecar before backend sidecar and injects remote dictionary env into the backend sidecar; desktop readiness probes should target `/readyz`, while desktop dev can keep dictionary sidecar off because the external backend auto-manages local dictionary startup.
- **Production dictionary runtime**: `deploy/docker-compose.yml` now models `dictionary-service` as a sibling container to `app`; production app containers must keep `DICTIONARY_SERVICE_MANAGED=false`, talk to the service over internal networking, and use `/readyz` as the primary container health probe.

### Weak Points Dashboard

- **Web Route**: `/weak-points` (entry added in `/nav`).
- **API**: `GET /api/vocabulary/unfamiliar-items`
  - Query params: `item_type=all|word|phrase`, `sort=recent|count|difficulty`, `q`, `limit`, `offset`
- **Data Sources**: Aggregates from `SentenceLearningRecord.word_clicks/phrase_clicks`, `VocabLearningLog`, `ReviewItem.highlighted_items`, and `WordProficiency`.
- **Purpose**: Unified view for unfamiliar words/collocations with context samples, review queue status, and difficulty signals.

### Web Home & Theme V2

- Detailed rules moved to `docs/playbooks/web-nav-home-theme-v2.md`.
- Memory contract (keep in mind):
  - `/nav` IA remains `Continue Learning -> Collections -> Source Grid -> Study Modes` with continue data from `/api/content/continue`.
  - No-history state stays task-first, supports discover-rail entry/return, and keeps in-session subscribe flow on rail.
  - Continue and chapter resume use canonical `content_progress_cursors`; EPUB mode entry is `book_id` first, with `metadata.resume_sentence_index` for chapter-level reopen.
  - Navigation consistency is strict: use `navigateBackOr` and reuse `AppTopNav` across top-level routes; `Library` and `Discover` source tabs remain responsibility-split.
  - Podcast collection routing/count contracts on nav (`/nav?collection=podcast`, `/api/podcast/feeds`) must be preserved.
  - Theme contracts remain token-driven (`bg`/`semantic`/`chart` split), and performance heatmap keeps dedicated 365-day data contract.
  - Study-time timezone contract is strict: analytics timestamps use UTC semantics (`TIMESTAMPTZ`), and DB sessions enforce UTC in `app/core/db.py`; do not reintroduce naive local-wall-clock assumptions in performance queries.
  - `/api/performance/study-time` timezone handling must stay IANA-based (`tz` query), with invalid values falling back to `UTC` and response metadata including requested/resolved timezone context.
  - Daily study-time output must prune future local-day buckets (relative to the resolved timezone) to avoid phantom "tomorrow" bars on the stats heatmap.
  - Web media/resource URL resolution must be centralized in `apps/web/src/utils/mediaUrl.ts`; for browser-native URL sinks (`img/src`, `audio/src`, `sendBeacon`, etc.) use `resolveBackendResourceUrl` / `buildContentAssetUrl` / `resolveCoverImageUrl`, and avoid ad-hoc `resolveApiUrl(...)` or relative `/api/...` string assembly in views/components.
  - Nav cover/thumbnail URLs from backend payloads (especially relative `/api/content/asset?...`) must be resolved with backend-origin helpers so desktop/web backend override does not fall back to local dev origin and trigger `404`.
  - For cross-origin desktop override over plain HTTP IP origins, nav cover asset URLs should include access-token query fallback (`token=...`) because refresh-token cookies may be unavailable on subresource requests; otherwise `/api/content/asset` can fail with `401`.
  - Content asset token-query fallback policy is centralized: `mediaUrl` uses `accessTokenFallback: auto` for `/api/content/asset` and `never` for non-asset endpoints (e.g. podcast session beacon/audio playback URLs).
  - Guardrail remains enabled via `apps/web/scripts/check-content-asset-url.mjs` (`pnpm --filter @lumoralingo/web run lint:asset-url`) to block new hardcoded `/api/content/asset?...` usage outside `mediaUrl.ts`.
  - Performance heatmap mobile geometry must keep the horizontal scroller width-truthful (`w-max min-w-full`) and must not use `justify-center` wrappers that produce centered clipping and broken right-edge auto-alignment.
  - Performance heatmap right-edge auto-alignment must tolerate delayed layout (mobile real devices + StrictMode): do not depend on one-time guard refs; keep delayed retries with resize/mutation re-alignment.

### Vocabulary Context History

- **API**: `GET /api/vocabulary/contexts?word=...`
- **Behavior**: Returns explicit lookup history from `VocabLearningLog` only (for "我查过什么").
- **Metadata**: Includes `source_title` / `source_label` for source-aware display in WordInspector (uses `ReadingSession.article_title` and podcast episode titles when available).
- **Usage Exploration API**: `GET /api/vocabulary/usages?word=...&limit=10&exclude_sentence=...` aggregates from `SentenceLearningRecord`, `ReviewItem`, lookup logs, and recent EPUB source text search for cross-article "other usages".
- **Service Boundary**: context/usages aggregation logic is centralized in `app/services/learning/vocabulary_service.py`; router remains thin for request/response mapping.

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

- **Parser**: `packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/parsers/collins.py`
- **Models**: `packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/schemas/collins.py`
- **API**: `GET /api/dictionary/collins/{word}`
- **Ownership**: parsing contracts and payload schemas belong to the shared `lumoralingo_dictionary` package; app code should consume the shared package rather than reintroducing app-local parser or schema shims.

> See: [Dictionary Maintenance Playbook](docs/playbooks/dictionary-maintenance.md)

### LDOCE Dictionary Parser

Structured data from Longman LDOCE6++ dictionary.

- **Parser**: `packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/parsers/ldoce.py`
- **Models**: `packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/schemas/ldoce.py`
- **API**: `GET /api/dictionary/ldoce/{word}`
- **Ownership**: parsing contracts and payload schemas belong to the shared `lumoralingo_dictionary` package; app code should consume the shared package rather than reintroducing app-local parser or schema shims.

### Podcast System

Offline playback with PWA support, audio caching via Cache API, and episode state tracking (resume position, finished status). See: [Podcast System Documentation](docs/podcast-system.md)

- Detailed runtime/transcription rules moved to `docs/playbooks/podcast-system-runtime.md`.
- Memory contract (keep in mind):
  - Favorites remain server-backed (`podcast_favorite_episodes` + `/api/podcast/favorites*`).
  - Backend router split under `/api/podcast` (feed/session/download/transcription routes) is stable and should stay modular.
  - Feed detail uses server-side `q` filtering and optional `resume_episode`; podcast session tracking uses v2 ordered snapshot ingest (`/session/start-v2`, `/session/ingest-v2`, `/session/end-v2`) with token + `seq` monotonic contract.
  - Podcast progress authority is `podcast_episode_progress`: `position_seconds` is the only saved playback position, controls resume and visible progress bars, and may move backward during rewind/replay; `is_finished` remains sticky and independent from the progress bar. Do not reintroduce podcast progress authority through `content_progress_cursors`, `user_episode_states`, or high-water/furthest progress fields.
  - Performance aggregation is version-aware: v2 sessions aggregate from `podcast_listening_deltas.delta_seconds` by `occurred_at` day, while v1 stays on `podcast_listening_sessions.total_active_seconds` fallback (no double count).
  - Intensive podcast v2 tracking may mark bounded paused transcript work as study-active through snapshot `is_interacting`; stats still read only committed delta rows, but those rows can now include active jump/lookup windows in intensive mode.
  - Podcast v2 delta timestamp contract is UTC-aware (`podcast_listening_deltas.occurred_at`): keep epoch/client timestamp conversion in UTC and avoid naive datetime writes.
  - Web normal + intensive podcast playback must share `PodcastSessionTracker` (committed-only semantics, no client-estimated study-time merge into performance totals).
  - Podcast web playback/session URL sinks must go through `resolveBackendResourceUrl` in `apps/web/src/utils/mediaUrl.ts` (including `sendBeacon` ingest URL and remote `audio_url` playback fallback) so backend override applies consistently.
  - Web playlists remain client-local; downloads badge uses `PodcastContext.offlineEpisodes` as single source of truth.
  - Podcast offline scope must derive from active account context (account-bound backend origin + active-account token), not legacy `user_settings`/global `access_token`; otherwise cross-backend ID contamination causes downloads badge/list mismatch and wrong episode metadata.
  - Mobile podcast library subscription ordering must mirror web feed-access prioritization: entering a subscribed feed bumps a scoped local access counter, and library channel cards sort descending by that counter so recently/frequently opened channels surface first.
  - Podcast layout keeps `AppTopNav` consistency, and playback UI state remains driven by native audio events + mediaSession interruption guards.
  - Podcast Live CC provider routing stays backend-owned through `/api/realtime-captions/ws?provider=...`; `fun_asr` uses `DASHSCOPE_API_KEY`, while `xfyun_rtasr` uses backend-only `XFYUN_RTASR_APP_ID` / `XFYUN_RTASR_ACCESS_KEY_ID` / `XFYUN_RTASR_ACCESS_KEY_SECRET` and paced PCM16 16 kHz frames.
  - Xfyun RTASR `seg_id` values can increment for cumulative revisions of the same recognition window; backend mapping must diff against the prior emitted cumulative text (token-tail tolerant), not treat `seg_id` as a stable utterance key, or Live CC repeats entire paragraphs.
  - Intensive transcription contract (providers/APIs/study basket/keymap/subtitle offset/format support) is preserved in the playbook runbook.

### Audiobook System

Local audiobook playback with synchronized subtitle highlighting.

- **Backend Provider**: `app/services/content_providers/audiobook_provider.py`
- **API Routes**: `app/api/routers/content_interfaces/audiobook.py`
  - `GET /api/content/audiobook/` - List all audiobooks
  - `GET /api/content/audiobook/{book_id}` - Get audiobook content with subtitle segments
  - `GET /api/content/audiobook/{book_id}/audio` - Stream audio file
  - `GET /api/content/audiobook/{book_id}/cover` - Serve local audiobook cover image (when available)
  - `GET /api/content/audiobook/{book_id}/progress` + `PUT /api/content/audiobook/{book_id}/progress` - Shared resume cursor (`track_index + position_seconds`) and `last_mode` (`casual|timeline`)
- **Progress Cursor Model**: `content_progress_cursors` (`ContentProgressCursor`) is the canonical per-content progress record; for audiobook both casual and timeline modes share this single cursor.
- **Shared API Client**: `packages/api/src/endpoints/audiobook.ts`
- **Frontend Hook**: `packages/shared/src/hooks/useAudioPlayer.ts` - Audio playback state management
- **Frontend Renderer**: `apps/web/src/components/content/renderers/AudioContentRenderer.tsx`
- **Views**: `apps/web/src/views/audiobook/` - Library and Player views
- **Mobile Views**: `apps/mobile/app/(tabs)/audiobook.tsx` and `apps/mobile/app/audiobook/[bookId].tsx`
- **Subtitle Formats**: SRT, VTT, LRC
- **Directory Structure**: `resources/audiobooks/{book_id}/` containing `audio.mp3` + `subtitles.srt` + optional `metadata.json`

### Comic Provider Boundaries

- **Provider**: `app/services/content_providers/comic/provider.py` currently supports ZIP/CBZ archives only; do not add RAR/7z/PDF/MOBI/OCR without a dependency and threat-model review.
- **Manifest contract**: `ComicManifest` is the single backend source of truth for comic catalog, units, bundle, asset, and progress metadata. Build it through `app/services/content_providers/comic/manifest.py` and cache it through `manifest_cache.py` instead of re-listing archive pages ad hoc.
- **Asset path contract**: clients must treat comic page assets as opaque `pages/{index}` paths. Do not expose raw archive entry names in client-facing asset URLs.
- **Metadata contract**: catalog and bundle metadata should come from the manifest. Catalog items expose ComicInfo metadata, cover asset path, page count, and thumbnail URL; bundle metadata additionally exposes page refs with byte sizes, optional dimensions, roles, and reading direction.
- **Invalid archive contract**: invalid ZIP/CBZ files remain visible in catalog with `page_count=0` and `metadata.error`, but they must not resolve for units, bundle, asset, or progress access.
- **Visual Reading completion/history contract**: comic completion is durable on `content_progress.is_completed` + `completed_at`; reaching the final page sets completion idempotently, rereading may move the saved page backward without clearing completion, Continue hides explicit completed items plus legacy final-page progress, and comic catalog responses should expose `card_state`, progress labels, and missing-file problem items for Web/Mobile libraries.

### EPUB Provider Boundaries

- **Provider**: `app/services/content_providers/epub_provider.py`
- **Public methods for routers/services**: `list_books()`, `resolve_filename(filename_or_id)`, `get_articles(filename_or_id)`, `get_block_sentence_count(article)`, `split_sentences(text)`
- **Rule**: callers should not access private EPUB internals (`_load_epub`, `_cached_articles`, `_split_sentences_lenient`, `_extract_structured_blocks`) outside the provider
- **EPUB package contract**: EPUB parsing is spine-first through the OPF package model; do not reintroduce catalog/unit ordering from loose archive item scans.
- **EPUB asset contract**: EPUB resources should resolve by normalized manifest href and be read lazily from the EPUB container; `/api/content/asset` must keep the same EPUB access checks as bundle reads.
- **EPUB profile contract**: EPUB units expose `content_profile` (`prose|image_pages|fixed_layout|mixed`), `progress_unit` (`sentence|page|region`), and capabilities metadata. Image-heavy/fixed-layout units remain available for Reading but must not be offered as Sentence Study prose.
- **Anchor/progress contract**: EPUB bundles may expose stable block/sentence anchors (`block_id`, `anchor_id`, per-block sentence coordinates). New Reading/Sentence Study progress writes should include typed `content_progress_cursors.locator` data while preserving legacy sentence progress fields.

### Source ID Parsing

- **Utility**: `app/services/core/source_id.py` provides shared helpers (`parse_source_id`, `parse_epub_source_id`)
- **Rule**: routers/services should reuse these helpers for `{source_type}:{item_id}:{index}` parsing instead of ad-hoc `split(":")` logic

### Unified Content Protocol

- **Catalog API**: `GET /api/content/catalog/{source_type}` returns provider items (for EPUB includes stable `id` + `filename` + optional `thumbnail_url` from EPUB cover detection)
- **Units API**: `GET /api/content/units/{source_type}/{item_id}` and `/with-status` return chapter/unit lists keyed by stable item id
- **Bundle API**: `GET /api/content/bundle?source_id=...` is the unified read endpoint for reading/sentence-study overlays
- **Asset API**: `GET /api/content/asset?source_id=...&path=...` serves provider assets (EPUB in-book images + cover images)
- **Router Split**: `app/api/routers/content_interfaces/content.py` is composition-only; catalog/units/status logic lives in `app/api/routers/content_interfaces/content_catalog.py`, and bundle/asset logic lives in `app/api/routers/content_interfaces/content_bundle.py`
- **Unified Player API**: `GET /api/content/player/{source_type}/{content_id}` is handled in `app/api/routers/content_interfaces/content_player.py` (podcast + audiobook bundle for intensive player)
- **Capabilities Contract**: providers expose `get_capabilities()` and include flags under `ContentBundle.metadata.capabilities`

### Content Source Subscription v1

- Detailed orchestration rules moved to `docs/playbooks/content-source-subscriptions-v1.md`.
- Memory contract (keep in mind):
  - Discover/subscription/shelf/download APIs are stable under `source_subscriptions.py` + `SourceSubscriptionsView` (`/sources`) orchestration.
  - `download_records` is the status source of truth; native downloads use shared artifact rows, while user rows still track personal status/history.
  - Reading native downloads persist under `<CONTENT_DOWNLOAD_DIR>/epub/{item_id}` and per-user EPUB access checks must remain enforced on catalog/units/bundle/asset endpoints.
  - Desktop web settings now use one unified download base directory (`desktopContentDownloadDir`); podcast offline audio is stored under `<desktopContentDownloadDir>/podcasts`.
  - Built-in local subscriptions (`builtin:reading:local`, `builtin:audiobook:local`) are always active and non-unsubscribable; local-library directories stay isolated from remote download storage.
  - Podcast-in-library view must reuse channel discovery UI (`PodcastChannelDiscovery`) and keep `/podcast/search` behavior aligned.
  - Discover fetch remains GitHub-token-aware with TTL cache + stale-while-refresh single-flight behavior, and discover tab avoids duplicate bootstrap fetches.

### Content Renderer System

Unified rendering system for different content types (epub, podcast, audiobook). See: [Content Renderer Playbook](docs/playbooks/content-renderer.md)

**CRITICAL Memory**:

- Use `studyWordSet` + `studyPhraseSet` (NOT `studyHighlightSet`) - split for different rendering styles
- Use `getCollocations` callback (NOT static collocations array) - each sentence needs its own collocations
- `MemoizedSentence.jsx` re-exports `SentenceBlock` - always use `SentenceBlock` for new code
- Collocation detection outputs `reasoning` (English rationale) + `difficulty` (1/2/3) + optional `confidence`; frontend/mobile apply global real-time filtering via `collocationDisplayLevel` (`basic|core|full`) across reading/sentence-study/podcast/audiobook/review flows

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

### 1. Two-Stage LLM Generation

- **Stage 1 (Theme)**: Generate vocabulary slots first (`app/generators/theme.py`).
- **Stage 2 (Content)**: Generate sentences/stories using _only_ the specific vocabulary from Stage 1.

### 2. Unified Log System (Log Bridge)

A centralized logging system that collects both frontend and backend logs.

**Architecture**:

- **`app/services/core/log_collector.py`**: Color-coded terminal output + file logging
- **`frontend/src/utils/logBridge.js`**: Intercepts `console.log` and sends to backend via `navigator.sendBeacon`
- **Log File**: `logs/unified.log` (cleared on each server restart)
  > Don't commit `logs/unified.log` to git.

**Categories** (Generic, not vendor-specific):
| Category | Description | Color |
| --------------- | ----------------------------- | ------ |
| `user_input` | User speech/text, STT results | Blue |
| `agent_output` | AI responses, TTS | Green |
| `function_call` | Tool/function executions | Violet |
| `audio` | Audio processing, chunks | Cyan |
| `network` | API calls, WebSocket, latency | Yellow |
| `lifecycle` | Connect/disconnect/init | White |
| `general` | Default | White |

**For AI Debugging**: Read `logs/unified.log` directly:

```powershell
Get-Content logs/unified.log -Tail 50   # Last 50 lines
```

### 2.5 User Action Tracking (Analytics)

- **Purpose**: Persist key learning behavior as structured events for factual timeline queries and future recommendation systems.
- **Storage**: `user_action_events` table (ORM: `app/models/learning/learning_orm.py::UserActionEvent`; migration: `alembic/versions/f2a7b3c1d9e8_add_user_action_events_table.py`).
- **API**: `POST /api/analytics/events/batch`, `GET /api/analytics/events`, `GET /api/analytics/stats/basic` (router: `app/api/routers/learning/analytics.py`).
- **Service Boundary**: ingestion/query logic in `app/services/learning/user_activity_service.py`; voice-agent factual timeline query in `app/services/learning/user_activity_query_service.py` and exposed via `get_user_activity_timeline` in `app/services/ai_tools/agent_functions.py`.
- **Web SDK**: `apps/web/src/utils/analyticsTracker.ts` with batched flush and page-hide flush; key reading/sentence-study/podcast/review flows emit structured events.
- **Boundary Rule**: keep analytics separate from debug log bridge (`/api/logs`); do not mix behavior analytics with console/debug logs.
- **Current scope**: factual behavior tracking only (no recommendation/ranking algorithm in current implementation).

### 3. Multi-Dictionary Isolation

- **No Global Base URL**: We do _not_ use `<base>` tags in the frontend.
- **Path Rewriting**: The backend rewrites all relative asset links at runtime to point to their specific dictionary subdirectory.
- This prevents CSS/JS conflicts between different dictionaries.

### 4. Review Algorithm Debugging

- **Debug Route Namespace (Web)**: web debug tools live under `/debug/*`; current routes are `/debug/review-schedule`, `/debug/memory-curve`, and `/debug/analytics-tracker` (frontend analytics queue/flush inspector). Legacy `/performance/debug` and `/performance/memory-debug` remain as redirects for compatibility.
- **Endpoints**:
  - `GET /api/review/debug/schedule` - Logic trace for upcoming 14 days
  - `GET /api/review/debug/memory-curve` - Interval histograms and bucket stats
- **Service Boundary**: SM-2 math and debug aggregation live in `app/services/learning/review_service.py`; `app/api/routers/learning/review.py` maps HTTP requests/responses.
- **Unit Tests**: `tests/test_sm2_core.py` ensures mathematical correctness
- **Undo Logic**: `/undo` endpoint reverts the last review's SM-2 state changes

### 4.5 Content Review Queues

- Content-level review queues remain separate from the sentence-level SM-2 queue; do not merge Reading/Podcast content review into `review_items` / `/api/review/*`.
- The shared substrate is `content_review_items`, `content_review_signals`, and `content_review_sessions` (ORM: `app/models/learning/content_review_orm.py`; service: `app/services/learning/content_review_service.py`).
- `/review` is the segmented landing page for `Sentence`, `Reading`, and `Podcast`; sentence SM-2 remains the dedicated in-session route at `/review/sentences`.
- Reading auto-enrolls once on first chapter completion through `app/api/routers/content_interfaces/reading.py` + `content_review_service.upsert_reading_chapter_item`; later ordinary rereads must not create duplicates or reschedule the content-review item.
- Reading content-review mode reuses `/reading` with query context (`review_mode=content_review`, `review_item_id=...`); keep normal `WordInspector` behavior while also recording token-level or collocation-level difficulty signals with sentence context.
- Podcast review enrollment is manual from intensive-player completion via `POST /api/content-review/podcast/{episode_id}/enqueue`; the old podcast sentence-level `Add All to Review` study-basket path is removed.
- Content-review session start is resume-first: `POST /api/content-review/items/{item_id}/sessions` should return the existing active session for ordinary re-entry instead of interrupting it and creating a fresh one.
- `content_review_sessions.progress_state` + `progress_updated_at` own in-progress Podcast Review resume state; `result_summary` remains final-outcome data only.
- Podcast review web resume is keyed by `signal_key` (not only array index) and autosaves through `PUT /api/content-review/items/{item_id}/sessions/{session_id}/progress`.
- Content-review completion and abandon writes are keyed by `review_session_id` and must remain idempotent; repeated completion/abandon for the same session must return stored results without double-applying scheduling.
- Interrupted content-review sessions do not change schedule; only explicit abandon resets the item back to stage 0.

### 5. Async/Sync Hybrid

- **API Routes**: Use `async def` and run blocking LLM calls in thread pools via `run_in_threadpool`.
- **CRITICAL RULE**: Do NOT use `async def` for CPU-bound or blocking I/O operations (like `time.sleep`, heavy file parsing) unless you `await` them. If you can't await them, use `def` (sync) so FastAPI runs them in a thread pool. Mixing blocking code in `async def` will freeze the entire event loop.
- **Database**: All DB operations are async using `AsyncSessionLocal`.
- **Concurrent DB Tasks**: Never share one `AsyncSession` across `asyncio.gather` tasks; create isolated sessions per concurrent task (same pattern as collocation batch detection and stats aggregation).
- **Tests**: Use `pytest-asyncio` with function-scoped fixtures for isolation.

### 6. Stateful Chat Sessions

- **Creation**: `start_new_mission()` generates mission, stores in DB, returns session_id.
- **Continuation**: `handle_chat_turn()` loads history, calls LLM, updates DB.
- **Storage**: PostgreSQL with JSONB columns for flexible mission/history data.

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
- Expo SDK 54 mobile pitfall: `expo` bundles native `react-native-worklets@0.5.1`; under `pnpm`, permissive peer resolution from `react-native-reanimated` can float JS `react-native-worklets` to `0.7.x` and crash at startup with `WorkletsError` version mismatch. Keep `apps/mobile/package.json` pinned to `react-native-worklets: 0.5.1` unless the native shell/SDK is upgraded in sync.
- Android emulator/dev-client startup pitfall: if the app gets stuck on an endless loading screen at launch, or if the focused app stops emitting expected React Native/logcat events such as `/reading-benchmark` `[ReadingBenchmark]` logs, a practical recovery is to close the app, fully close the Android emulator, then restart the emulator and open the app again; this often clears the stuck dev-client/runtime state without code changes.
- Android ADB screenshot pitfall: avoid using `adb exec-out screencap -p > ...` during automated agent flows (for example writing `reading-benchmark.png` under the temp opencode directory), because capturing/reading screenshots can interrupt the whole workflow. Prefer logcat/text-based verification unless the user explicitly asks for image capture.

### Content Renderer Pitfalls

See: [Content Renderer Playbook](docs/playbooks/content-renderer.md) for detailed pitfalls and solutions.

**Quick Reference**:

- Use `studyWordSet` + `studyPhraseSet` (NOT `studyHighlightSet`)
- Use `getCollocations` callback (NOT static collocations array)
- `MemoizedSentence.jsx` re-exports `SentenceBlock` - always use `SentenceBlock` for new code
- Reading wordlist highlight toggle must only control `highlightSet` (CET/COCA); do not gate study highlights with the same flag
- Reading study highlight baseline should hydrate from global `bundle.study_highlights` (SentenceStudy word/phrase clicks), then merge source-scoped lookup logs for sidebar/actions
- If wordlist switching appears ineffective, first verify `/api/books/` is non-empty (seed via `uv run python scripts/seed_word_lists.py`)
- Cross-mode continuity contract: Sentence Study unknown-word continuity into Reading depends on `bundle.study_highlights` global aggregation (from `SentenceLearningRecord` clicks)
- When using renderer, pass custom logic via props (renderer handles all rendering internally)
- Reading progressive collocation loading must keep container-scoped sentence re-observation (MutationObserver on the reading container, not global document). If removed, newly lazy-rendered sentences show text but never trigger collocation extraction/rendering.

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
  - Reading/Sentence Study list entry stays shared in `UnifiedArticleListMobile.tsx`, with catalog/units legacy compatibility (`items/books`, `units/articles`).
  - Mobile Reading article rendering is native-first under `apps/mobile/src/features/reading/native/` (`NativeReadingRenderer` + sentence anchor registry + bottom-sheet lookup sheet); do not reintroduce the old mobile `WebView`/`htmlGenerator.ts` reading path.
  - Mobile Reading chrome must stay web-aligned: fixed toolbar has actions only (no persistent article title), article title lives in scrollable content with duplicate leading heading suppressed, and Lookups remains a right-middle floating trigger rather than a toolbar item.
  - Mobile Reading lookup bottom sheet should own sheet motion separately from modal/backdrop lifecycle: bind drag gestures to a wide handle area, translate the sheet while dragging, use `Modal animationType="none"`, and hide/disable the backdrop immediately when drag-close is committed before unmounting after sheet animation.
  - Mobile reading collocation/filter semantics must stay aligned with web `SentenceBlock.tsx`, with single-source filtering logic in `packages/shared/src/utils/collocationHighlight.ts`.
  - Mobile Reading highlight rendering must preserve the rich/plain window architecture: rich windows use wrapped token `Text` boxes with real `borderBottomColor` for study/collocation underlines, while off-window sentences stay plain for fast scrolling. Do not use RN inline `textDecorationColor`, do not merge short study phrases into one RN `Text`, do not reintroduce experimental native `LumoraReadingText`, and do not make the whole article rich-rendered; detailed failed attempts and final values are in `docs/playbooks/mobile-dev-pitfalls.md` section 20.
  - `CollocationLevelSwitch.tsx` remains the shared UI for `collocationDisplayLevel` across reading/sentence-study/podcast/audiobook mobile flows.
  - Settings parity with web is strict (`podcastSpeed`, `transcriptionRemote*` key semantics and provider-specific parameter mapping).
  - Mobile parity card shells (Library/Discover/Review/Stats/Settings) must keep critical visuals in RN `StyleSheet` (`rgba` background, radius, border, optional shadow/elevation); avoid relying on NativeWind alpha slash classes for these shells.
  - Mobile full-screen/page backgrounds must have explicit RN `style` fallbacks (`surfaceStyles.page` / `surfaceStyles.pageBackground`) in addition to `bg-bg-base`; do not rely on NativeWind alone for opaque roots, and do not place fixed-height backdrop wash bands behind scroll views because they create visible white/gray split lines during Home scrolling.
  - Mobile foundation alpha backgrounds (`bg-bg-base/xx`, `bg-bg-surface/xx`, `bg-bg-elevated/xx`) are banned in source; use `StyleSheet`/`nativeWindFallbacks` with explicit `rgba(...)` and keep `apps/mobile/src/styles/mobilePageBackground.test.ts` green.
  - Mobile podcast detail styling must reuse `apps/mobile/src/components/podcast/podcastStyles.ts` (web-aligned accent/border/tint constants) and `apps/mobile/src/components/podcast/transcriptStatus.ts`; avoid `border-*/xx` alpha token classes on podcast detail/search/header surfaces because NativeWind fallback can render black borders on real devices.
  - Mobile style guardrail command is `pnpm --filter @lumoralingo/mobile run lint:styles` (`apps/mobile/scripts/style-audit.mjs`): strict-fails reintroducing `border-*/xx` classes in podcast detail/tab surfaces and reports app-wide hotspot files for incremental visual unification.
  - Mobile podcast playlists/OPML routes and unified player deep-link shape (`/player/[sourceType]/[contentId]`) must remain aligned.
  - Mobile audio playback and recording should use `expo-audio`; `expo-av` has been removed from `apps/mobile` and `apps/mobile/src/utils/noExpoAvDependency.test.ts` guards against reintroducing it.
  - Mobile podcast Live CC belongs only to normal playback (`apps/mobile/app/podcast/player.tsx`); non-Android transport uses `expo-audio` sample events through `AudioService.startLiveCaptionSampleStream` + `mobileLiveCaptionController.ts`, while Android uses the `apps/mobile/modules/lumora-media3-audio` Media3 PCM tap because Expo Android sampling is Visualizer-backed waveform data; Intensive Listening remains transcript-backed and must not show Live CC controls.
  - Mobile review debug routes (`/performance/debug`, `/performance/memory-debug`) remain exposed via stats tab.

## Playbooks (Detailed Tool Guides)

以下 Playbook 模块包含详细操作指南，需要时按需加载：

| Playbook                       | 路径                                                                                                   | 何时使用                                                                                                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Enhanced API Client**        | [docs/playbooks/api-client.md](docs/playbooks/api-client.md)                                           | **HTTP 请求** - 便利方法、错误处理、流式响应、超时控制                                                                                                                         |
| **Content Renderer**           | [docs/playbooks/content-renderer.md](docs/playbooks/content-renderer.md)                               | **内容渲染** - SentenceBlock、Collocation、Renderer 架构                                                                                                                       |
| **Mobile Architecture**        | [docs/playbooks/mobile-architecture.md](docs/playbooks/mobile-architecture.md)                         | **移动端开发** - 架构契约、跨端内容流与设置一致性                                                                                                                              |
| **Mobile Dev Pitfalls**        | [docs/playbooks/mobile-dev-pitfalls.md](docs/playbooks/mobile-dev-pitfalls.md)                         | **移动端开发** - NativeWind 样式问题、Alpha 语法、条件 className                                                                                                               |
| Mobile React Profiler          | [docs/playbooks/mobile-react-profiler.md](docs/playbooks/mobile-react-profiler.md)                     | **移动端性能排查** - React DevTools Profiler 导出解析、commit/fiber 热点定位、Reading/List 首屏渲染优化                                                                        |
| Mobile Viewport Pitfalls       | [docs/playbooks/mobile-viewport-pitfalls.md](docs/playbooks/mobile-viewport-pitfalls.md)               | **Web 全屏页面** - dvh/vh 冲突、地址栏手势、控件紧凑化                                                                                                                         |
| Mobile Quick Reference         | [docs/MOBILE_QUICK_REFERENCE.md](docs/MOBILE_QUICK_REFERENCE.md)                                       | **移动端开发** - 快速参考与代码模板                                                                                                                                            |
| Transcription Service          | [docs/transcription-service.md](docs/transcription-service.md)                                         | **远程转写服务** - Client/Server 配置指南                                                                                                                                      |
| Podcast Transcription Modes    | [docs/playbooks/podcast-transcription-deployment-modes.md](docs/playbooks/podcast-transcription-deployment-modes.md) | **Podcast 转写部署** - 本地一体化、生产调用本地 worker、分离 worker、官方 provider 配置                                                                                         |
| User Administration            | [docs/playbooks/user-administration.md](docs/playbooks/user-administration.md)                         | **管理用户** - 创建、迁移数据、重置密码                                                                                                                                        |
| Database Management            | [docs/playbooks/database-management.md](docs/playbooks/database-management.md)                         | **数据库维护** - Alembic 迁移命令                                                                                                                                              |
| DB Explain Analyze             | [docs/playbooks/db-explain-analyze.md](docs/playbooks/db-explain-analyze.md)                           | **数据库性能排查** - 当接口怀疑被 PostgreSQL、索引、行数或大 JSON 响应拖慢时使用，包含 Windows/PowerShell 可直接运行的 `EXPLAIN ANALYZE`、代表用户选择、索引验证与常见踩坑规避 |
| Dictionary Maintenance         | [docs/playbooks/dictionary-maintenance.md](docs/playbooks/dictionary-maintenance.md)                   | **词典维护** - Parser Golden Standard 测试                                                                                                                                     |
| Mobile Voice Debugging         | [docs/playbooks/mobile-voice-debugging.md](docs/playbooks/mobile-voice-debugging.md)                   | **移动端调试** - HTTPS 证书与远程调试                                                                                                                                          |
| Frontend And Mobile Testing    | [docs/playbooks/frontend-mobile-testing.md](docs/playbooks/frontend-mobile-testing.md)                 | **前端/移动端测试** - Vitest、Testing Library、RNTL、Playwright、Maestro 分层与 CI 门禁                                                                                          |
| Post-Change Verification       | [docs/playbooks/post-change-verification.md](docs/playbooks/post-change-verification.md)               | **代码变更后、通知用户前** - 自动验证变更是否有问题                                                                                                                            |
| Desktop Runtime & Release      | [docs/playbooks/desktop-runtime-release.md](docs/playbooks/desktop-runtime-release.md)                 | **桌面端开发/发布** - Electron 运行时、IPC、打包签名、诊断与校验                                                                                                               |
| Deployment Script Operations   | [docs/playbooks/deployment-script-operations.md](docs/playbooks/deployment-script-operations.md)       | **部署运维** - deploy/backup/rollback/health-check 脚本约束                                                                                                                    |
| Web Nav Home Theme V2          | [docs/playbooks/web-nav-home-theme-v2.md](docs/playbooks/web-nav-home-theme-v2.md)                     | **Web 首页导航** - /nav IA、无历史态、Discover Rail、主题与热力图契约                                                                                                          |
| Podcast System Runtime         | [docs/playbooks/podcast-system-runtime.md](docs/playbooks/podcast-system-runtime.md)                   | **Podcast 开发** - 收藏/播放/播放队列/AI 转写与精听契约                                                                                                                        |
| Unified Unfamiliar Highlights  | [docs/playbooks/unified-unfamiliar-highlights.md](docs/playbooks/unified-unfamiliar-highlights.md)     | **跨材料词汇高亮** - 全局收集、来源保留、Mark Known 回收契约                                                                                                                   |
| Content Source Subscription v1 | [docs/playbooks/content-source-subscriptions-v1.md](docs/playbooks/content-source-subscriptions-v1.md) | 订阅源发现/订阅/书架/下载编排与访问控制契约                                                                                                                                    |
| Local Deployment               | [docs/playbooks/local-deployment.md](docs/playbooks/local-deployment.md)                               | Docker 本地/内网部署                                                                                                                                                           |
| Voice Integrations             | [docs/playbooks/voice-integrations.md](docs/playbooks/voice-integrations.md)                           | 调用 ElevenLabs/Deepgram/Gemini/Dashscope 语音 API                                                                                                                             |
| AUI Streaming Protocol         | [docs/playbooks/aui-streaming-protocol.md](docs/playbooks/aui-streaming-protocol.md)                   | 实现或调试 Agent 实时流式 UI 更新                                                                                                                                              |
| Podcast Architecture           | [docs/playbooks/podcast-architecture.md](docs/playbooks/podcast-architecture.md)                       | **Podcast 开发** - Apple API 策略与缓存机制                                                                                                                                    |
| SDK Debugging                  | [docs/playbooks/sdk-debugging.md](docs/playbooks/sdk-debugging.md)                                     | 第三方 SDK 调用失败的诊断方法                                                                                                                                                  |
| API Docs Query                 | [docs/playbooks/api-docs-query.md](docs/playbooks/api-docs-query.md)                                   | 查询 ElevenLabs/Deepgram 离线 API 文档                                                                                                                                         |
| Design Tokens Best Practices   | [docs/playbooks/design-tokens-best-practices.md](docs/playbooks/design-tokens-best-practices.md)       | **设计系统开发** - DTCG 标准、Style Dictionary、多平台输出                                                                                                                     |
