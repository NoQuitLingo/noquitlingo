# CLAUDE.md

This file provides guidance to Coding agent when working with this repository. Whenever corrected, after making a mistake or misinterpreting, add a section in here to instruct future sessions, avoiding the mistake again.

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
pnpm turbo dev --filter=@nce/web      # Web only
pnpm turbo dev --filter=@nce/backend  # Backend only
pnpm dev:desktop                       # Desktop (Backend + Web + Electron)
pnpm dist:desktop:win                  # Desktop installer (Windows)
```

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
│   ├── api/routers/        # API 路由
│   │   ├── auth.py         # 认证相关
│   │   ├── content.py      # 内容管理
│   │   ├── dictionary.py   # 词典查询
│   │   ├── review.py       # 复习算法
│   │   ├── sentence_study.py # 句子学习
│   │   ├── podcast.py      # 播客系统
│   │   ├── voice_lab.py    # 语音实验室
│   │   ├── aui_websocket.py # Agent UI WebSocket
│   │   └── ...
│   ├── services/           # 业务逻辑层
│   │   ├── llm.py          # LLM 客户端 (DeepSeek + Gemini)
│   │   ├── dictionary.py   # MDX/MDD 词典管理
│   │   ├── tts.py          # TTS 语音合成 (Edge-TTS)
│   │   ├── voice/          # 语音服务
│   │   │   ├── voice_session.py
│   │   │   └── voice_tester.py
│   │   ├── content/        # 内容服务
│   │   │   └── content_feeder.py
│   │   ├── learning/       # 学习服务
│   │   │   ├── proficiency_service.py  # 熟练度评估
│   │   │   └── sentence_study_service.py # 句子学习
│   │   ├── parsing/        # 词典解析器
│   │   │   ├── collins_parser.py   # Collins COBUILD
│   │   │   └── ldoce_parser.py     # Longman LDOCE
│   │   ├── media/          # 媒体处理
│   │   ├── voice_lab.py    # 语音实验室核心
│   │   ├── podcast_service.py # 播客服务
│   │   ├── negotiation_service.py # 谈判对话服务
│   │   ├── context_service.py   # 上下文服务
│   │   ├── log_collector.py     # 统一日志收集
│   │   ├── image_generation.py  # AI 图片生成 (智谱)
│   │   ├── auth.py         # 认证服务
│   │   ├── agent_functions.py   # Agent 工具函数
│   │   └── aui/            # Agent UI 核心
│   ├── models/             # 数据模型
│   │   ├── orm.py          # SQLAlchemy ORM 定义
│   │   ├── auth_schemas.py # 认证 Pydantic 模型
│   │   ├── collins_schemas.py   # Collins 词典模型
│   │   ├── ldoce_schemas.py     # LDOCE 词典模型
│   │   └── *_schemas.py    # 其他业务模型
│   ├── core/               # 核心工具
│   │   ├── db.py           # SQLAlchemy 异步会话
│   │   └── utils.py        # 通用工具
│   ├── generators/         # LLM 内容生成器
│   └── prompts.yaml        # LLM Prompt 模板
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
│   ├── skills/             # 技能指南
│   └── *.md                # 系统文档
└── turbo.json              # Turborepo 构建编排
```

## Shared Logic & Patterns (CRITICAL MEMORY)

### 1. Type Safety Contract (OpenAPI -> TypeScript)

1. Backend: Update Pydantic models in `app/models/`.
2. Root: Run `pnpm turbo gen:types`.
3. Frontend: `@nce/api/src/schema.d.ts` is updated.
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
./scripts/test.ps1       # Run All Tests (E2E + Backend)
pnpm dev:desktop         # Start Backend + Web + Desktop shell
```

test environment account:

- username: `admin@test.com`
- password: `111admin@test.com`

- Desktop backend modes: `NCE_DESKTOP_BACKEND_MODE=external|managed|sidecar|off` (packaged default is `sidecar`, runtime files loaded from `apps/desktop/resources/backend`).
- Desktop sidecar build pipeline: desktop `dist:*` scripts now auto-run `pnpm --filter @nce/desktop build:sidecar:backend`, which compiles `scripts/desktop_sidecar_backend.py` with PyInstaller and bundles `apps/web/dist` into `apps/desktop/resources/backend/nce-backend(.exe)`.
- Desktop startup diagnostics: when backend/web boot fails, Electron opens a local diagnostics page with retry + open-log-folder actions (main log file: `desktop-main.log` under app userData logs directory).
- Desktop release signing: `.github/workflows/desktop-release.yml` builds signed Windows installers on `desktop-v*` tags using `NCE_WIN_CERT_BASE64` + `NCE_WIN_CERT_PASSWORD` secrets and publishes updater metadata (`latest*.yml`) with release assets.
- Desktop smoke verification: `pnpm test:desktop:smoke` boots desktop preview against a fixture page and validates startup/load in CI.
- Desktop runtime E2E verification: `pnpm test:desktop:e2e` runs Playwright Electron checks for preload IPC, settings snapshot persistence, tray task summary bridge, and deep-link routing.
- Desktop build workflow: `.github/workflows/desktop-build.yml` runs Windows smoke+package on push and can package macOS/Linux artifacts via manual dispatch; CI now provisions Python + uv so sidecar backend build runs during packaging.
- Desktop preload bridge: shared IPC contract in `apps/desktop/src/shared/ipc.ts`; expose scoped capabilities (`retryLoad`, `openLogDir`, `openExternal`, `getRuntimeInfo`, native dialog/clipboard/notification/path APIs, plus `pickFileFromDialog` + `saveFileToDialog` for desktop file workflows) via `window.nceDesktop`.
- Desktop preload bridge: shared IPC contract in `apps/desktop/src/shared/ipc.ts`; additionally supports `saveFileToPath`, desktop settings snapshot persistence (`getSettingsSnapshot` / `saveSettingsSnapshot`), diagnostics export (`exportDiagnosticsBundle`), and generic file-system IPC (`readTextFile`, `writeTextFile`, `pathExists`, `statPath`, `listDirectory`) for desktop-local data integration.
- Desktop preload bridge: window control IPC (`minimizeWindow`, `toggleMaximizeWindow`, `closeWindow`) is available for custom desktop chrome on Windows frameless mode.
- Desktop main process modularization: `apps/desktop/src/main/index.ts` now delegates IPC registration to `ipcWindowSystemHandlers.ts`, `ipcTaskRuntimeHandlers.ts`, and `ipcFileHandlers.ts`; backend process orchestration lives in `backendLifecycle.ts`, and renderer polish/window-shape/path-security/input-sanitization/diagnostics-zip logic are split into dedicated helper modules for easier maintenance.
- Desktop native menu: app-level File/View/Help menu with desktop shortcuts for retry/load diagnostics (`CmdOrCtrl+R`, `CmdOrCtrl+Shift+L`) and player controls (`MediaPlayPause`, `Alt+Up`, `Alt+Down` -> send Space/k/j hotkeys).
- Desktop security guardrails: permission requests (`media`, `notifications`) are allowed only for app origin; optional external-link allowlist can be enforced with `NCE_DESKTOP_EXTERNAL_ORIGINS`.
- Desktop security guardrails: privileged IPC handlers validate sender origin + main frame before serving requests.
- Desktop security guardrails: file-system IPC (`saveFileToPath`, `readTextFile`, `writeTextFile`, `deletePath`, `pathExists`, `statPath`, `listDirectory`) only accepts absolute paths under desktop-approved roots (`downloads/documents/desktop/temp/userData`) to reduce renderer-driven path abuse risk.
- Web desktop integration: Podcast Downloads supports desktop audio export to configured folder (`desktopPodcastDownloadDir`), Settings surfaces Desktop Runtime controls (log folder, export directory, diagnostics export), and desktop runtime persists web settings snapshot under app userData.
- Desktop tray integration: desktop main process persists task-center records (`desktop-tasks.json`) via preload task APIs (`upsertTask` / `removeTask` / `listTasks` / `clearTasks`) and keeps tray tooltip/menu running+failed counts in sync with stored tasks (quick action opens `/podcast/downloads`).
- Desktop diagnostics export: `exportDiagnosticsBundle` now writes a ZIP containing `runtime.json`, `desktop-main.log`, and `desktop-settings.json`.
- Desktop main log rotation: desktop runtime rotates `desktop-main.log` to `desktop-main.log.1` when size exceeds ~5MB (checked periodically) to prevent unbounded log growth under long-running tray sessions.
- Desktop audio offline storage: desktop podcast downloads persist directly to the configured OS directory, tracked in `desktop_exported_audio_map` (appData + local cache) with file metadata validation; playback prefers local `file://` source with automatic network fallback on local-file mismatch/failure.
- Desktop auto-update: packaged app supports optional `electron-updater` checks when `NCE_DESKTOP_AUTO_UPDATE=true` (optional generic feed override via `NCE_DESKTOP_AUTO_UPDATE_FEED_URL`).
- Desktop crash recovery: main/renderer process failures are logged and trigger relaunch-or-close recovery dialog.
- Desktop deep links: app registers `nce://` protocol and routes incoming links into the existing single-instance window.
- Desktop login launch: `NCE_DESKTOP_AUTO_LAUNCH=true|false` can force open-at-login behavior on Windows/macOS.
- Desktop tray mode: close-to-tray behavior is enabled by default; set `NCE_DESKTOP_TRAY=false` to disable (quick actions: show/retry/quit).
- Desktop installer defaults: NSIS config creates desktop/start-menu shortcuts and can auto-run app after install.
- Desktop icon assets: window/tray icons are sourced from `apps/desktop/assets/icons` and packaged into runtime `resources/icons`.
- Desktop UI pitfalls (Windows): tray SVG can render as transparent in some environments; prefer rasterized tray image (`nativeImage.toPNG()` round-trip) and keep multi-step icon fallback.
- Desktop UI pitfalls (Windows): rounded corners are reliable only with native window shaping (`BrowserWindow.setShape`) for frameless windows; CSS-only clip/radius is often visually ignored.
- Desktop UI pitfalls (scroll): avoid adding `overflow: hidden` / `clip-path` on `html`/`body`/`#root` for shell effects; these frequently break page scrolling in embedded web app routes.
- Desktop UI pitfalls (custom titlebar): keep explicit drag region + no-drag button area, and route custom controls through preload IPC (`minimizeWindow`, `toggleMaximizeWindow`, `closeWindow`).

## Deployment Script Notes

- `deploy/scripts/deploy.sh` now prunes dangling images (`<none>`) after successful deploy to control disk growth on VPS.
- Use `./scripts/deploy.sh --no-prune` when you need to keep intermediate images for debugging.
- `deploy/scripts/prod-backup.sh` creates on-demand production SQL backups with metadata (git SHA + Alembic revision).
- `deploy/scripts/prod-rollback.sh` restores a backup and auto-creates a `pre_rollback` safety snapshot before destructive restore.
- Docker deploy persistence: `deploy/docker-compose.yml` now mounts named volume `app-data` to `/var/lib/nce` and sets default `USER_HOME`/`CONTENT_DOWNLOAD_DIR` there, so library downloads survive container recreation/restart.
- `deploy/scripts/restore.sh` now reads `DB_USER`/`DB_PASSWORD`/`DB_NAME` from `deploy/.env` instead of hardcoded `postgres`/`nce_practice`, so restore works with custom database settings.
- `deploy/scripts/health-check.sh` now reads `DB_USER` from `deploy/.env` for `pg_isready`, avoiding false negatives on non-default DB users.
- `deploy/scripts/deploy.sh` swap setup now degrades gracefully on non-root or restricted hosts (warn-and-continue instead of hard failure).
- `deploy/scripts/health-check.sh` now reports both app-internal health (`app:8000/health`) and ingress health (`https://localhost/health` via nginx), helping isolate app-vs-proxy failures.
- `deploy/scripts/backup.sh` now enforces required env checks (`PGUSER`/`PGDATABASE`) and strict shell mode (`set -euo pipefail`) for safer cron backups.
- `deploy/scripts/prod-rollback.sh` verification now checks app-internal health first and treats ingress health as a warning, so DB rollback success is separated from nginx/SSL issues.

## User Administration

> Detailed guide: [User Administration Skill](docs/skills/user-administration.md)

Use `scripts/user_admin.py` for user management (create, migrate, reset password).

## Testing

```bash
# Run All Automated Tests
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
DATABASE_URL=postgresql+asyncpg://postgres:postgres@localhost:5432/nce_practice
SQL_ECHO=false  # Set true to log SQL statements and parameters

# Network / TLS
OUTBOUND_SSL_VERIFY=true  # Keep true in production; set false only for trusted local proxy debugging

# Authentication (IMPORTANT: Change SECRET_KEY in production!)
# Generate with: openssl rand -hex 32
SECRET_KEY=your-32-byte-hex-secret-key
ALLOW_REGISTRATION=true  # Set to false to disable public registration
```

## Database Management

> Detailed guide: [Database Management Skill](docs/skills/database-management.md)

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
│   ├── dictionary.py           # MDX/MDD Dictionary Manager
│   └── ...
├── api/routers/                # FastAPI Routers
└── models/                     # Pydantic & ORM Models
```

- **API router composition**: `app/api/router.py` is the single aggregation entry that composes feature-interface package routers (`app/api/routers/core/`, `app/api/routers/content_interfaces/`, `app/api/routers/learning/`, `app/api/routers/voice_interfaces/`, `app/api/routers/ai_tools/`, `app/api/routers/aui/`); each package internally includes its own sub-routers; `app/app_factory.py` includes this composed router.

## Core Systems (Detailed Documentation)

### Authentication System

Multi-user authentication with JWT tokens, token refresh strategy, and data migration tools. See: [Auth System Documentation](docs/auth-system.md)

- **Auth deps source**: `app/api/security/auth_deps.py` is the canonical home for auth dependencies (`get_current_user`, `require_current_user`, `get_current_user_id`); `app/api/deps/auth.py` re-exports them for router usage.

### Database Layer

- **Engine**: PostgreSQL with async support (`asyncpg`).
- **ORM**: SQLAlchemy 2.0 with async sessions.
- **Migrations**: Alembic for schema versioning.
- **Test Isolation**: Tests use `nce_practice_test` database with transaction rollback per test.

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
- **Backend**: `app.services.dictionary.dict_manager` loads MDX (definitions) and MDD (resources).
- **Asset Serving**:
  - Definitions are rewritten to use absolute proxy paths (`/dict-assets/{subdir}/...`) for CSS/JS.
  - Binary assets (images/audio) are served via `/dict-assets/{path}` tunnel.
- Falls back to MDD cache if file not found on disk.

### Weak Points Dashboard

- **Web Route**: `/weak-points` (entry added in `/nav`).
- **API**: `GET /api/vocabulary/unfamiliar-items`
  - Query params: `item_type=all|word|phrase`, `sort=recent|count|difficulty`, `q`, `limit`, `offset`
- **Data Sources**: Aggregates from `SentenceLearningRecord.word_clicks/phrase_clicks`, `VocabLearningLog`, `ReviewItem.highlighted_items`, and `WordProficiency`.
- **Purpose**: Unified view for unfamiliar words/collocations with context samples, review queue status, and difficulty signals.

### Web Home & Theme V2

- **Home IA**: `/nav` is implemented as `Continue Learning -> Collections -> Source Grid -> Study Modes` in `apps/web/src/views/NavDashboard.tsx`; source-grid data is sourced from subscription+shelf APIs (`/api/subscriptions` + `/api/subscriptions/{id}/shelf`) for reading/audiobook/podcast source governance, while continue cards use unified mode-aware resume payload from `/api/content/continue`.
- **No-History Task-First Rule (Web Nav)**: when `/nav` has no continue items but is not fully empty, `NavDashboard` should render the task-first onboarding hero (`apps/web/src/components/nav/NavNoHistoryTaskHero.tsx`) with one-click start actions and desktop min-height treatment, so first-screen blank space is reduced and users are pushed to immediate session start.
- **No-History Hero Mobile Hierarchy Rule (Web Nav)**: on mobile, `NavNoHistoryTaskHero` should avoid nested card stacks and extra instructional chips; keep start actions as the primary block with a compact secondary discover entry, while desktop/tablet retains dual-intent grouping.
- **No-History Discover Rail Entry Rule (Web Nav)**: in no-history state, hero discovery should be a single non-technical rail-entry action (e.g., `Find something to learn`); clicking it switches the continue section into the same full-width marquee discover rail used by fully-empty `/nav`, so users can browse/subscribe without leaving dashboard context.
- **No-History Discover Rail Return Rule (Web Nav)**: when no-history state is showing discover rail, provide an explicit in-context return action (e.g., `Back to quick start`) to restore task-first hero without requiring page refresh.
- **Empty Discover Rail Subscribe Rule (Web)**: empty-home marquee subscribe actions must stay on the rolling discover rail without reloading `/nav` data in-session (so users can subscribe multiple items continuously), and only a manual page refresh should collapse discover rail into subscribed-content home state; discover reading/audiobook cards still derive already-subscribed status from `subscriptions.source_id` on load.
- **Marquee Interaction Rule (Web)**: `apps/web/src/components/nav/MarqueeDiscoverRail.tsx` auto-scroll drag handling must ignore subscribe button interactions (use `data-stop-row-drag="true"` on the subscribe button target) so clicking `Subscribe` is not swallowed by row drag/pointer capture while desktop row drag still works.
- **Marquee Drag Selection Rule (Web)**: marquee row track should disable text selection (`select-none`) and call `event.preventDefault()` during active pointer-drag movement to prevent card text from being highlighted after horizontal drag on desktop.
- **Podcast Collection Entry (Web)**: `/nav?collection=podcast` should present a dedicated `Podcast Hub` source card; opening that source should jump into the full `/podcast` workspace (Library/Search/Downloads/Favorites/Playlists) instead of generic source-detail mode cards.
- **Podcast Collection Direct Jump (Web)**: entering `/nav?collection=podcast` (or podcast source-detail state) should auto-route to `/podcast` directly so users do not need an extra click before reaching podcast workspace.
- **Podcast Source Return Rule (Web)**: when entering podcast workspace from `/nav`, preserve `?from=nav&collection=podcast` on podcast top tabs and show a `Back to Podcast Source` action that routes to `/nav`.
- **Podcast Source Count Rule (Web Nav)**: `/nav` collection card count and podcast hub subscribed-channel stat must use `/api/podcast/feeds` (actual channel subscriptions), not source-subscription entries from `/api/subscriptions`, otherwise counts can show `0` even when podcast channels are subscribed.
- **Continue Resume Contract**: `/api/content/continue` returns mode-aware entries (`reading`, `sentence_study`, `podcast_normal`, `podcast_intensive`, `audiobook_casual`, `audiobook_timeline`), so nav resume keeps the user in the same learning mode instead of forcing a mode switch.
- **Unified Progress Cursor Rule**: Continue items use canonical `content_progress_cursors` state (single progress per content with `last_mode` as entry hint) for EPUB/Podcast/Audiobook; mode should choose resume path, not fork progress timelines.
- **Source-first Entry Rule**: For EPUB sources, nav study-mode entry should route with `book_id` (`/reading?book_id=...`, `/sentence-study?book_id=...`) so users land on chapter/article list first; only explicit resume uses `source_id` deep link.
- **Reading Chapter Resume Rule (Web + Backend)**: reading chapter cards should surface cursor-driven progress from `content_progress_cursors` (`reading_progress.current_index/total`) so reading-only sessions are not shown as `0/xxx`; EPUB bundle payload should include `metadata.resume_sentence_index` for chapter-level auto-scroll resume when reopening in `/reading`.
- **Back Navigation Rule**: Secondary pages should use `navigateBackOr` from `apps/web/src/utils/navigation.ts` (history back with `/nav` fallback) instead of hardcoded `navigate("/nav")`, so back behavior respects user path context.
- **Learning Session Lifecycle Rule (Web)**: Reading and Sentence Study async flows must use per-session stale guards (epoch/token checks) and explicit cleanup on unmount/back-navigation (tracker end, abort controllers, and interval teardown) so outdated requests cannot restart heartbeats or overwrite current article/session state.
- **Top Nav Reuse Rule (Web)**: Global top header/tabs are centralized in `apps/web/src/components/layout/AppTopNav.tsx`; `/nav` and top-level `/sources`, `/podcast`, `/review-queue`, `/performance`, `/settings` should reuse this component to avoid navigation drift.
- **Top Nav Review Entry Rule (Web)**: `AppTopNav` must include a direct `Review` tab linking to `/review-queue` so spaced-repetition queue entry is always reachable from primary navigation.
- **Review Header Hierarchy Rule (Web)**: `ReviewQueue` should keep `AppTopNav` as primary navigation and use a subtle secondary back action (compact text button) in the page header instead of a prominent circular icon-only back button, to avoid duplicate visual emphasis.
- **Top Nav Account Menu Rule (Web)**: `AppTopNav` account area (desktop top-right and mobile top-right) uses a user dropdown menu (not static pill) and must expose a direct `Log out` action with loading/disabled state, outside-click dismiss, and `Escape` key close behavior.
- **Top Nav Source Tabs Rule (Web)**: `Library` routes to `/sources?tab=library` (subscribed sources + shelf detail only), and `Discover` routes to `/sources?tab=discover` (discover + subscribe flow); keep this split so subscription discovery and subscribed-library management stay separate.
- **Source Tab Responsibility Rule (Web)**: `Library` is read/manage-only for already-subscribed sources (source selector + item list/modes), while `Discover` owns source-provider search plus subscribe/unsubscribe actions.
- **Web Color Token Contract**: Web tokens are defined in `apps/web/src/index.css` and `apps/web/tailwind.config.js` with a role split: `bg` surface layering (`base/subtle/surface/elevated`), `semantic` status colors (`info/success/warning/danger` + `*-container`), and `chart` categorical palette (`chart-1..6`) for analytics widgets.
- **Surface/Chart Usage Rule**: Nav and general cards should prioritize `bg-surface`/`bg-elevated` layering over pure white on canvas, and performance charts should use `chart-*` tokens (not semantic status colors) to avoid color-meaning collisions.
- **Performance Contribution Graph Rule (Web)**: `/performance` includes a GitHub-style `Learning Activity` heatmap (`apps/web/src/components/performance/widgets/StudyContributionGraph.tsx`) built with `react-activity-calendar`, mapping color by absolute minute thresholds (`0`, `1-14`, `15-44`, `45-89`, `>=90`) and fixed ~1-year geometry. Heatmap data should come from a dedicated 365-day `GET /api/performance/study-time` fetch (independent of `7/30/90` chart toggles) so history remains visible while layout stays stable.

### Vocabulary Context History

- **API**: `GET /api/vocabulary/contexts?word=...`
- **Behavior**: Returns explicit lookup history from `VocabLearningLog` only (for "我查过什么").
- **Metadata**: Includes `source_title` / `source_label` for source-aware display in WordInspector (uses `ReadingSession.article_title` and podcast episode titles when available).
- **Usage Exploration API**: `GET /api/vocabulary/usages?word=...&limit=10&exclude_sentence=...` aggregates from `SentenceLearningRecord`, `ReviewItem`, lookup logs, and recent EPUB source text search for cross-article "other usages".
- **Service Boundary**: context/usages aggregation logic is centralized in `app/services/learning/vocabulary_service.py`; router remains thin for request/response mapping.

### Collins Dictionary Parser

High-quality structured data from Collins COBUILD dictionary.

- **Parser**: `app/services/dictionary/collins_parser.py`
- **Models**: `app/models/dictionary/collins_schemas.py` (Pydantic models).
- **API**: `GET /api/dictionary/collins/{word}`

> See: [Dictionary Maintenance Skill](docs/skills/dictionary-maintenance.md)

### LDOCE Dictionary Parser

Structured data from Longman LDOCE6++ dictionary.

- **Parser**: `app/services/dictionary/ldoce_parser.py`
- **Models**: `app/models/dictionary/ldoce_schemas.py` (Pydantic models).
- **API**: `GET /api/dictionary/ldoce/{word}`

### Podcast System

Offline playback with PWA support, audio caching via Cache API, and episode state tracking (resume position, finished status). See: [Podcast System Documentation](docs/podcast-system.md)

- **Favorites (Server-backed)**:
  - **Data Model**: `PodcastFavoriteEpisode` (`podcast_favorite_episodes`)
  - **API**: `GET /api/podcast/favorites`, `GET /api/podcast/favorites/ids`, `POST /api/podcast/episode/{id}/favorite`, `DELETE /api/podcast/episode/{id}/favorite`
  - **Web**: Favorites page and in-feed favorite toggle in `apps/web/src/views/podcast/PodcastFeedDetailView.tsx`
  - **Mobile**: Favorites list route `apps/mobile/app/podcast/favorites.tsx`, entry button in `apps/mobile/app/(tabs)/podcast.tsx`, and in-feed favorite toggle in `apps/mobile/src/components/podcast/PodcastDetailView.tsx`
- **Router Composition (Backend)**:
  - `app/api/routers/content_interfaces/podcast.py` is the composition entry (`/api/podcast` prefix)
  - Feed/favorites/opml/image endpoints: `app/api/routers/content_interfaces/podcast_feed_routes.py`
  - Session/sync/device endpoints: `app/api/routers/content_interfaces/podcast_session_routes.py`
  - Download proxy endpoints: `app/api/routers/content_interfaces/podcast_download_routes.py`
  - Transcription trigger/background task endpoints: `app/api/routers/content_interfaces/podcast_transcription_routes.py`
- **Feed Detail Search (Backend + Web)**:
  - `GET /api/podcast/feed/{feed_id}` now supports optional `q` for server-side episode keyword filtering (title)
  - `apps/web/src/views/podcast/PodcastFeedDetailView.tsx` uses this query param so filtering works correctly with paginated "Load More" lists
  - `PodcastFeedDetailView` also supports optional `resume_episode` query param to auto-start normal-mode playback for a target episode (used by nav continue to avoid switching users into intensive mode unexpectedly)
- **Performance Ranking**:
  - `GET /api/performance/study-time` includes `podcast_channels` (Top 10 channels by podcast study seconds in selected time range, including channel cover `image_url`), aggregated from `podcast_listening_sessions` -> `podcast_episodes` -> `podcast_feeds`
  - Podcast totals/channels use `podcast_listening_sessions.total_active_seconds` (real active study time) as the single aggregation source
- **Session Analytics Mode Tag**:
  - `podcast_listening_sessions.listening_mode` distinguishes session source (`normal` feed playback vs `intensive` unified-player mode)
  - Aggregation for `GET /api/performance/study-time` remains unified under `podcast` total for now (mode tag is for future split analytics)
- **Playlists (Client-only)**:
  - Stored in browser `localStorage` via `apps/web/src/utils/podcastPlaylists.ts`
  - Web routes: `/podcast/playlists` and `/podcast/playlist/:playlistId`
  - Add-to-playlist action available per episode in feed detail view
  - Web playlist detail playback now seeds a queue in `apps/web/src/context/PodcastContext.tsx` so when an episode ends it auto-continues to the next item in that playlist
  - Playlist detail should prune stale episode IDs (items missing from `/api/podcast/episodes/batch`) from local playlist storage, so list counts and detail contents stay consistent when upstream podcast episodes are removed.
- **Downloads Count Source Rule (Web)**:
  - Podcast top-nav `Downloads` badge should use `PodcastContext.offlineEpisodes` as the single source of truth (not direct `localStorage.offline_episodes` reads), so tab count and downloads list stay consistent across web/desktop runtime paths.
- **Podcast Layout Nav Reuse Rule (Web)**:
  - `apps/web/src/components/podcast/PodcastLayout.tsx` is the shared wrapper for podcast routes and should include global `AppTopNav` + podcast sub-tabs, so `/podcast` and `/podcast/*` pages keep consistent top navigation.
  - Top-level podcast tabs (`/podcast`, `/podcast/search`, `/podcast/downloads`, `/podcast/favorites`, `/podcast/playlists`) should hide the extra local title/header row by default to avoid double headers with `AppTopNav`.
- **Podcast Background Playback Guardrail (Web)**:
  - `apps/web/src/context/PodcastContext.tsx` must treat native `audio` element events (`play`/`pause`/`waiting`/`stalled`) as source-of-truth for UI state, so Bluetooth disconnects and system-level interruptions do not leave play/pause controls out of sync.
  - Web normal-mode podcast playback should integrate `navigator.mediaSession` metadata/action handlers and maintain interruption recovery flags (`intendedPlaying` + `resumePending`) to attempt auto-resume only when returning to foreground (`visibilitychange`/`pageshow`), while avoiding auto-resume for explicit user pauses or near-end completion.

#### AI Transcription (Intensive Listening Mode)

Podcast episodes can be transcribed using AI to enable time-aligned subtitle display.

- **Design Document**: `docs/podcast-ai-transcription-design.md`
- **Architecture**: `Client-Server` (Optional Remote Transcription)
- **Transcription Engine**: `app/services/transcription/` - Pluggable engine architecture
  - `remote.py` - HTTP Client for remote GPU worker
  - `sensevoice.py` - Local SenseVoice GPU implementation
  - `faster_whisper_engine.py` - Local faster-whisper engine (`TRANSCRIPTION_LOCAL_ENGINE=faster_whisper`, or per-request `remote_provider=faster_whisper`)
- **API**: `POST /api/podcast/episode/{id}/transcribe` - Trigger transcription (supports self-hosted remote via `remote_url` + `api_key`, Aliyun official via `remote_provider=aliyun_official` + `api_key` + optional `remote_model`, local faster-whisper override via `remote_provider=faster_whisper`, and desktop-local media reuse via optional `local_file_path` to avoid duplicate network download)
  - **Probe API**: `POST /api/podcast/transcription/probe` - Manually verify self-hosted remote endpoint or validate Aliyun/faster-whisper provider configuration from settings
  - Remote worker endpoints: `POST /api/transcribe/jobs` + `GET /api/transcribe/jobs/{job_id}` (async submit/poll; avoids long single-request proxy timeout)
  - Remote mode supports `audio_url` input so the worker can fetch audio directly (avoids uploading full podcast bytes from caller)
- **Data Model**: `PodcastEpisode.transcript_segments` (JSONB) stores time-aligned segments
- **Frontend (Web)**: "Intensive Listening" flow in `apps/web/src/views/podcast/PodcastFeedDetailView.tsx` + `apps/web/src/views/player/UnifiedPlayerView.tsx`
  - `UnifiedPlayerView` now includes a Study Basket side panel for podcast/audiobook intensive listening: clicked word/collocation lookups and bookmarked subtitle sentences are staged in basket, manageable (remove/un-bookmark), and batch-submitted to review queue via one-click add (no immediate enqueue on click)
  - Study Basket state is persisted server-side per user + content scope via `/api/study-basket/{source_type}/{content_id}` (web syncs basket automatically, so refresh/reopen keeps collected items)
  - Podcast intensive keyboard controls now support `podcastKeymapMode` (`standard` / `vim`) from Settings: Vim mode provides `j/k` sentence navigation plus single-line quick jump (`s` -> label targets including multi-word collocations -> `K` query, `;`/`,` cycle, `Esc` close)
  - Unified player subtitle sync now supports per-content timing offset in web intensive mode (localStorage key `subtitle-offset:{sourceType}:{contentId}`), with UI and shortcuts (`[` earlier, `]` later, `\` reset); offset shifts subtitle matching and sentence seek timing together
- **Frontend (Mobile)**: "Intensive Listening" flow in `apps/mobile/app/podcast/intensive.tsx` (entry from `apps/mobile/src/components/podcast/PodcastDetailView.tsx`)

**Audio Format Support**:

- Native support (soundfile): WAV, FLAC, OGG, AIFF
- Requires ffmpeg: MP3, M4A, M4V, AAC, MP4, WebM, Opus

To enable M4A/MP4 transcription, install ffmpeg:

```bash
# Windows
winget install ffmpeg

# Ubuntu/Debian
sudo apt install ffmpeg

# macOS
brew install ffmpeg
```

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

### EPUB Provider Boundaries

- **Provider**: `app/services/content_providers/epub_provider.py`
- **Public methods for routers/services**: `list_books()`, `resolve_filename(filename_or_id)`, `get_articles(filename_or_id)`, `get_block_sentence_count(article)`, `split_sentences(text)`
- **Rule**: callers should not access private EPUB internals (`_load_epub`, `_cached_articles`, `_split_sentences_lenient`, `_extract_structured_blocks`) outside the provider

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

- **Discover APIs**: `GET /api/discover/sources` and `GET /api/discover/sources/{source_id}` are implemented in `app/api/routers/content_interfaces/source_subscriptions.py`; v1 prefers a built-in remote discover index (`settings.DISCOVER_SOURCES_INDEX_URL`, defaulting to GitHub raw JSON), with podcast discover (`source_id=podcast:rss:<base64url(rss_url)>`) as fallback.
- **Subscription APIs**: `POST /api/subscriptions`, `GET /api/subscriptions`, and `DELETE /api/subscriptions/{subscription_id}` persist to `content_sources` + `user_source_subscriptions` via `app/services/content/source_subscription_service.py`.
- **Shelf APIs**: `GET /api/subscriptions/{subscription_id}/shelf`, `POST /api/subscriptions/{subscription_id}/refresh`, `GET /api/shelf/items/{item_db_id}/modes`, `POST /api/shelf/items/{item_db_id}/prepare-mode`, and `POST /api/shelf/items/{item_db_id}/open` use `source_items` cache with mode capability tri-state (`native|derivable|unsupported`).
- **Download APIs**: `POST /api/shelf/items/{item_db_id}/download`, `GET /api/downloads`, `GET /api/downloads/{download_id}`, `POST /api/downloads/{download_id}/verify`, and `DELETE /api/downloads/{download_id}` use `download_records` as status source of truth.
- **Server download behavior (v1)**: native source downloads use a shared artifact record (`download_records.user_id="__nce_shared_download__"`) and shared local path per `(item_db_id, mode)` to avoid duplicate network downloads across users; each user still keeps their own `download_records` row for status/history. `/api/downloads` and `/api/downloads/{id}` perform fast file presence/size checks and auto-flip status to `missing` when local files are removed.
- **Verify API behavior (v1)**: `POST /api/downloads/{download_id}/verify?strict=true` performs checksum verification (sha256) in addition to fast existence/size checks.
- **Prepare-mode tracking (v1)**: derivable `podcast_intensive` preparation also writes mode-scoped `download_records` (`queued/downloading/completed/failed`) so derived artifacts share the same download status pipeline.
- **Reading download path (v1)**: native `book` downloads are persisted under the unified content root `<CONTENT_DOWNLOAD_DIR>/epub/{item_id}` (guarded relative path), enabling `/reading?book_id=...` and `/sentence-study?book_id=...` direct open even when the source item is not part of local catalog list.
- **EPUB library root (v1)**: EPUB provider catalog scans recursively under `settings.epub_library_dir` (default `<CONTENT_DOWNLOAD_DIR>/epub`; optional override via `EPUB_LIBRARY_DIR`).
- **Unified content download root (v1)**: `CONTENT_DOWNLOAD_DIR` (default `~/.english_tense_practice/downloads`) is the shared base for source-subscription downloads; native reading files are stored under `<root>/epub/{item_id}` and native podcast files under `<root>/podcasts/__nce_shared_download__/...` (shared artifact path). When `CONTENT_DOWNLOAD_DIR` is set, EPUB provider catalog root switches to `<root>/epub`.
- **Reading catalog access rule (backend)**: `GET /api/content/catalog/epub`, `/api/content/units/epub/{item_id}`, `/api/content/units/epub/{item_id}/with-status`, `/api/content/bundle`, and `/api/content/asset` must enforce per-user EPUB access via completed user download records (plus `local/*` built-in library files), so one user's downloaded EPUB never auto-leaks into another user's Reading list.
- **Asset auth compatibility rule (backend)**: `/api/content/asset` authentication supports access-token header and refresh-token cookie fallback (`get_current_user_id_with_access_or_refresh`) so `<img>` requests can stay authenticated in web UI while still enforcing per-user EPUB access checks.
- **Shelf open guard (backend)**: opening reading/sentence-study for `book` shelf items requires a completed user-native download record; `/api/shelf/items/{item_db_id}/open` returns error until the user has downloaded that item.
- **Desktop runtime -> backend download root**: Desktop Settings `desktopContentDownloadDir` is persisted in desktop snapshot and injected into managed backend env as `CONTENT_DOWNLOAD_DIR` on backend start (restart backend/app to apply new path).
- **Web entry**: `apps/web/src/views/SourceSubscriptionsView.tsx` exposes `/sources` for source switch, discover subscribe fallback, shelf refresh, and mode-open orchestration.
- **Podcast-in-Library Rule (Web)**: when the active source in `SourceSubscriptionsView` is a subscribed `podcast` source, the detail panel should render podcast channel discovery/search (same data source as `/podcast/search`) and allow channel subscribe actions in-place, instead of shelf item cards.
- **Podcast Discovery UI Reuse (Web)**: podcast channel search/trending/category/subscribe UI is centralized in `apps/web/src/components/podcast/PodcastChannelDiscovery.tsx` and reused by both `/podcast/search` and `/sources?tab=library` (podcast source mode) to avoid behavior drift.
- **Web entry**: `SourceSubscriptionsView` also includes native download trigger plus download record verify/remove actions against `/api/downloads*`.
- **Current v1 provider scope**: orchestration supports podcast sources plus built-in reading JSON sources (`items_url` payload with `items[]`; legacy `books[]` is tolerated and normalized during refresh), while preserving compatibility with existing content/player routes.
- **Built-in local sources (v1)**: backend auto-provisions per-user built-in local subscriptions (`builtin:reading:local`, `builtin:audiobook:local`) and auto-refreshes their shelf on list/open so files dropped into configured local directories are recognized without manual subscribe.
- **Built-in unsubscribe policy (v1)**: built-in local subscriptions are always active and cannot be unsubscribed (`DELETE /api/subscriptions/{id}` returns 400 for built-in entries).
- **Local-vs-Download storage split (v1)**: remote source downloads stay under `CONTENT_DOWNLOAD_DIR` (`epub/` for reading downloads, `podcasts/` for podcast downloads), while built-in local subscriptions scan manual library directories (`LOCAL_EPUB_LIBRARY_DIR` / `LOCAL_AUDIOBOOK_LIBRARY_DIR`, defaulting to `<home>/.english_tense_practice/local-resources/{epub|audiobooks}`) so "manual local files" are isolated from subscription download artifacts.
- **GitHub source auth (v1)**: discover index and `items_url` fetchers attach `Authorization: Bearer <GITHUB_TOKEN>` automatically for GitHub hosts (`raw.githubusercontent.com` / `api.github.com` / `github.com`) when `GITHUB_TOKEN` is configured.
- **Discover fetch cache (v1)**: remote discover index / `items_url` JSON fetches use backend in-memory TTL cache (`DISCOVER_REMOTE_CACHE_TTL_SECONDS`, default 300s) and fall back to stale cached payload on transient fetch failures.
- **Discover stale-while-refresh rule (v1)**: when discover cache is stale but exists, backend returns stale payload immediately and refreshes in background with per-URL single-flight dedupe (avoids blocking `/api/discover/sources` on GitHub raw latency spikes).
- **Discover page load rule (Web)**: `/sources?tab=discover` should avoid duplicate discover fetches on initial entry; bootstrap calls run in parallel (`subscriptions`, `downloads`, `discover`) and search-triggered discover fetch should run only on explicit submit, not every keystroke.

### Content Renderer System

Unified rendering system for different content types (epub, podcast, audiobook). See: [Content Renderer Skill](docs/skills/content-renderer.md)

**CRITICAL Memory**:

- Use `studyWordSet` + `studyPhraseSet` (NOT `studyHighlightSet`) - split for different rendering styles
- Use `getCollocations` callback (NOT static collocations array) - each sentence needs its own collocations
- `MemoizedSentence.jsx` re-exports `SentenceBlock` - always use `SentenceBlock` for new code
- Collocation detection now outputs `reasoning` (English rationale) + `difficulty` (1/2/3) + optional `confidence`; frontend/mobile apply global real-time filtering via `collocationDisplayLevel` (`basic|core|full`) across reading/sentence-study/podcast/audiobook/review flows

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

Tracing project by this markdown file. So update this file when you update the code. Do not add progressive infomations to this file. This file is like a long term memory of the project. So you should make sure this file is always up to date.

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

- `~/.english_tense_practice/` - Storage for cached themes (legacy file-based cache)
- **PostgreSQL**: Primary storage for sessions, stories, attempts, and chat history

## Common Pitfalls

Windows testing conflicts, Tailwind CSS variable issues, NativeWind alpha syntax limitations, podcast RSS limits, and Docker dependency management. See: [Common Pitfalls Documentation](docs/common-pitfalls.md)

### Content Renderer Pitfalls

See: [Content Renderer Skill](docs/skills/content-renderer.md) for detailed pitfalls and solutions.

**Quick Reference**:

- Use `studyWordSet` + `studyPhraseSet` (NOT `studyHighlightSet`)
- Use `getCollocations` callback (NOT static collocations array)
- `MemoizedSentence.jsx` re-exports `SentenceBlock` - always use `SentenceBlock` for new code
- When using renderer, pass custom logic via props (renderer handles all rendering internally)

### Mobile Viewport & Full-Screen Layout Pitfalls

Web 全屏页面（精听播放器、Audiobook 播放器）在真机移动浏览器上的三个高频陷阱，DevTools 模拟器无法复现。See: [Mobile Viewport Pitfalls Skill](docs/skills/mobile-viewport-pitfalls.md)

**Quick Reference**:

- `min-h-screen` 会杀死 `h-dvh` — `min-height: 100vh` 优先级高于 `height: 100dvh`，底部被裁
- 整页可滑动 / 地址栏手势 — 需三层防御：`fixed inset-0` + body lock + `overscroll-y-contain`
- 移动端控件堆叠溢出 — 时间贴进度条、播放行纯居中、冗余文字隐藏
- **TopNav + Fullscreen Rule (Web)**: 使用 `AppTopNav` 的全屏页面（含 `/nav`、`/reading`）必须采用 `h-safe-viewport + flex` 外层，并将实际滚动放在内部 `flex-1 min-h-0 overflow-y-auto overscroll-y-contain` 容器；避免 `AppTopNav + min-h-screen` 叠加导致“空页面也可上下滚动”。
- **Fullscreen Container Rule (Web)**: 非 TopNav 的全屏学习页面（如 `sentence-study`、`voice`、`audiobook`、`podcast detail`）也应优先使用 `h-safe-viewport`（避免 `h-screen`/`min-h-screen`），并把滚动限制在内部内容区（`min-h-0 + overflow-y-auto + overscroll-y-contain`），减少移动端地址栏变化引发的空白滚动。

## Mobile Architecture & Guidelines

React Native + Expo + NativeWind architecture. Covers audio background tasks, WebView bridge, voice PTT, Zustand persistence, and SSE streaming. See: [Mobile Architecture Documentation](docs/mobile-architecture.md)

- **Reading/Sentence Study List Reuse (Mobile)**: `apps/mobile/src/components/UnifiedArticleListMobile.tsx` is the shared entry list UI for both `apps/mobile/app/(tabs)/library.tsx` (Reading) and `apps/mobile/app/sentence-study.tsx` (Sentence Study), mirroring Web's `UnifiedArticleListView` pattern.
- **Unified Content Contract**: mobile book/article list loaders must support `catalog` as `items` (legacy `books`) and units as `units` (legacy `articles`) to stay compatible with `/api/content/catalog/epub` and `/api/content/units/epub/{item_id}/with-status`.
- **Reading Collocations (Mobile)**: `apps/mobile/app/reading/[id].tsx` loads sentence collocations via shared `useCollocationLoader`, and `apps/mobile/src/utils/htmlGenerator.ts` renders phrase-level dashed collocation highlights in the WebView (filtered by global `collocationDisplayLevel`).
- **Shared Collocation Logic**: use `packages/shared/src/utils/collocationHighlight.ts` (`filterCollocationsByLevel`, `normalizeStudyHighlights`, `normalizePhrase`) as the single source of truth for Reading/Sentence Study collocation filtering and study-highlight normalization.
- **Shared Collocation Level Switch (Mobile)**: `apps/mobile/src/components/content/CollocationLevelSwitch.tsx` is the shared UI control for `collocationDisplayLevel`; Reading, Sentence Study, Podcast Intensive, and Audiobook should reuse this component to avoid UI drift.
- **Settings Contract Parity**: `packages/store/src/modules/settings` should keep `podcastSpeed` and `transcriptionRemote*` keys aligned with web `GlobalSettings`; keep self-hosted and Aliyun API keys separated (`transcriptionRemoteApiKey` for custom, `transcriptionRemoteAliyunApiKey` for Aliyun official), and mobile podcast intensive transcription should pass optional `remote_url` / `api_key` (self-hosted), `remote_provider=aliyun_official` / `remote_model` (Aliyun official), or `remote_provider=faster_whisper` (local faster-whisper override) through `podcastApi.transcribeEpisode` when remote mode is enabled.
- **Podcast Playlists + OPML (Mobile)**: mobile supports local playlist management at `apps/mobile/app/podcast/playlists.tsx` and `apps/mobile/app/podcast/playlist/[playlistId].tsx` (storage utility: `apps/mobile/src/utils/podcastPlaylists.ts`), and OPML import/export tools at `apps/mobile/app/podcast/opml.tsx`.
- **Unified Player Route (Mobile)**: mobile exposes `/player/[sourceType]/[contentId]` via `apps/mobile/app/player/[sourceType]/[contentId].tsx` to align deep-link shape with web unified player paths while delegating to platform-specific screens.
- **Mobile Debug Route Parity**: mobile exposes review debug routes `apps/mobile/app/performance/debug.tsx` and `apps/mobile/app/performance/memory-debug.tsx` with access from `apps/mobile/app/(tabs)/stats.tsx`.

## Skills (Detailed Tool Guides)

以下技能模块包含详细操作指南，需要时按需加载：

| Skill                        | 路径                                                                                                           | 何时使用                                                            |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| **Enhanced API Client**      | [docs/skills/api-client.md](docs/skills/api-client.md)                                                         | **HTTP 请求** - 便利方法、错误处理、流式响应、超时控制              |
| **Content Renderer**         | [docs/skills/content-renderer.md](docs/skills/content-renderer.md)                                             | **内容渲染** - SentenceBlock、Collocation、Renderer 架构            |
| **Mobile Architecture**      | [docs/MOBILE_ARCHITECTURE_PLAN.md](docs/MOBILE_ARCHITECTURE_PLAN.md)                                           | **移动端开发** - 跨端复用架构与迁移计划                             |
| **Mobile Dev Pitfalls**      | [docs/skills/mobile-dev-pitfalls.md](docs/skills/mobile-dev-pitfalls.md)                                       | **移动端开发** - NativeWind 样式问题、Alpha 语法、条件 className    |
| Mobile Viewport Pitfalls     | [docs/skills/mobile-viewport-pitfalls.md](docs/skills/mobile-viewport-pitfalls.md)                             | **Web 全屏页面** - dvh/vh 冲突、地址栏手势、控件紧凑化              |
| Mobile Quick Reference       | [docs/MOBILE_QUICK_REFERENCE.md](docs/MOBILE_QUICK_REFERENCE.md)                                               | **移动端开发** - 快速参考与代码模板                                 |
| Transcription Service        | [docs/transcription-service.md](docs/transcription-service.md)                                                 | **远程转写服务** - Client/Server 配置指南                           |
| User Administration          | [docs/skills/user-administration.md](docs/skills/user-administration.md)                                       | **管理用户** - 创建、迁移数据、重置密码                             |
| Database Management          | [docs/skills/database-management.md](docs/skills/database-management.md)                                       | **数据库维护** - Alembic 迁移命令                                   |
| Dictionary Maintenance       | [docs/skills/dictionary-maintenance.md](docs/skills/dictionary-maintenance.md)                                 | **词典维护** - Parser Golden Standard 测试                          |
| Mobile Voice Debugging       | [docs/skills/mobile-voice-debugging.md](docs/skills/mobile-voice-debugging.md)                                 | **移动端调试** - HTTPS 证书与远程调试                               |
| Post-Change Verification     | [docs/skills/post-change-verification.md](docs/skills/post-change-verification.md)                             | **代码变更后、通知用户前** - 自动验证变更是否有问题                 |
| Local Deployment             | [docs/skills/local-deployment.md](docs/skills/local-deployment.md)                                             | Docker 本地/内网部署                                                |
| Voice Integrations           | [docs/skills/voice-integrations.md](docs/skills/voice-integrations.md)                                         | 调用 ElevenLabs/Deepgram/Gemini/Dashscope 语音 API                  |
| AUI Streaming Protocol       | [docs/skills/aui-streaming-protocol.md](docs/skills/aui-streaming-protocol.md)                                 | 实现或调试 Agent 实时流式 UI 更新                                   |
| Podcast Architecture         | [docs/skills/podcast-architecture.md](docs/skills/podcast-architecture.md)                                     | **Podcast 开发** - Apple API 策略与缓存机制                         |
| SDK Debugging                | [docs/skills/sdk-debugging.md](docs/skills/sdk-debugging.md)                                                   | 第三方 SDK 调用失败的诊断方法                                       |
| API Docs Query               | [docs/skills/api-docs-query.md](docs/skills/api-docs-query.md)                                                 | 查询 ElevenLabs/Deepgram 离线 API 文档                              |
| Design Tokens Best Practices | [docs/skills/design-tokens-best-practices.md](docs/skills/design-tokens-best-practices.md)                     | **设计系统开发** - DTCG 标准、Style Dictionary、多平台输出          |
| Content Sources JSON Update  | [.opencode/skills/update-content-sources-json/SKILL.md](.opencode/skills/update-content-sources-json/SKILL.md) | 自动更新 Economist/New Yorker/Atlantic/Wired 内容源与 discover JSON |
