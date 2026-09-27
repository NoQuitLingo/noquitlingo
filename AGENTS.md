# AGENTS.md

Long-term memory for coding agents working in this repository. Keep this file small, stable, and useful at session start. Put detailed runbooks and domain-specific procedures in `docs/playbooks/` and link them here instead of duplicating them.

`AGENTS.md` is the maintained source of truth for root agent memory. `CLAUDE.md` and `GEMINI.md` are derived pointers and should not be updated independently.

## How To Use This File

- Treat this file as bootstrap context: global rules, commands, critical contracts, and playbook routing.
- Before changing a subsystem, read the relevant playbook listed below. If a repeated workflow or pitfall changes, update the playbook first and keep only the short pointer here.
- Do not add temporary implementation notes, one-off debugging history, or progress logs. Use commit history, issue comments, or plans for that.
- If working under `app/`, also read `app/AGENTS.md` for backend package structure.

## Project Snapshot

LumoraLingo is an AI-powered English learning platform with hybrid dictionaries, Sentence Study, voice practice, scenario roleplay, podcast and audiobook playback, spaced review, weak-point tracking, content subscriptions, comics, and content OCR.

- Backend: FastAPI, SQLAlchemy 2.0 async, Alembic, PostgreSQL in production.
- Web: React SPA built with Vite under `apps/web/`.
- Mobile: Expo React Native under `apps/mobile/`.
- Desktop: Electron shell under `apps/desktop/`.
- Shared packages: `packages/api`, `packages/shared`, `packages/store`, `packages/ui-tokens`.
- Dictionary resources: `resources/dictionaries/`; shared dictionary code: `packages/python/lumoralingo_dictionary/`.
- Browser extension: sibling repository `../lumoralingo-chrome-extension` (same parent directory); If sibling repository exists, read its own `AGENTS.md` before changing it.

## Agent Constraints

- Do not load an already loaded skill.
- Do not use SubAgent to implement features or change code unless the user explicitly asks for it.
- Do not use git worktrees unless the user explicitly asks. If needed, use Worktree tools instead of raw `git worktree` commands.
- Preserve user changes in a dirty worktree. Never revert unrelated edits without explicit instruction.
- Keep `AGENTS.md` concise. Prefer playbook updates for detailed procedures.
- Keep repository-pinned Prettier/Ruff output within the intended file scope; do not revert it as unrelated or rerun checks solely for formatting-only changes.
- Balance between abstraction and over-engineering. Do not over-engineering!
- **Do not follow tdd rigidly, you can write test after part of the plan is implemented, this is more efficient than small incremental red-green cycles.**

## Common Commands

```bash
pnpm install
uv sync

pnpm turbo dev
pnpm turbo dev --filter=@lumoralingo/web
pnpm turbo dev --filter=@lumoralingo/backend
pnpm dev:desktop
pnpm dist:desktop:win
pnpm argent:worktree -- <feature-branch>
```

Windows shortcuts:

```powershell
./scripts/dev.ps1
./scripts/dev.ps1 -Https
./scripts/test.ps1
pnpm dev:desktop
```

### Argent Test Worktrees

For Argent-assisted testing, create a sibling worktree with `pnpm argent:worktree -- <feature-branch>`, then start the coding agent in the printed directory. Before opening a PR to `dev`, drop the temporary Argent setup commit and verify the PR diff contains no Argent environment files.

## Verification Gates

- Full local fast gate: `./scripts/test.ps1`.
- Frontend/mobile fast gate: `pnpm test:ci`.
- Backend fast gate: `uv run pytest tests --ignore=tests/e2e -m "not external and not manual" -n auto --maxprocesses=4 --dist=loadfile`.
- Backend integration layer: `uv run pytest tests/integration -m integration -v`.
- Desktop shell gates: `pnpm test:desktop:smoke` and `pnpm test:desktop:e2e`.
- The pre-commit hook is a fast staged-change feedback layer: it runs formatting,
  static checks, and related tests, with conservative full-package fallbacks for
  shared/configuration/deletion changes. It does not replace the full gates above.
- Do not silently skip or quarantine red frontend/mobile tests. Record owner, reason, exact failing command, removal criteria, and target removal date.
- Before final handoff or push, run the full gate command that matches the complete
  touched area, such as the focused package gate, `pnpm test:ci`, or
  `./scripts/test.ps1 -Full` for Web bootstrap/E2E-sensitive changes. Intermediate
  commits may rely on the pre-commit feedback layer when the full matching gate is
  run once over the final commit range.
- For post-change checks, use `docs/playbooks/post-change-verification.md`.

Testing details live in `docs/playbooks/frontend-mobile-testing.md` and `docs/playbooks/backend-testing.md`.

## Cross-Cutting Contracts

### Type Safety

Backend schema changes start in Pydantic models under `app/models/`. Run `pnpm turbo gen:types` so `@lumoralingo/api/src/schema.d.ts` updates before frontend/mobile code relies on new shapes.

### Internationalization

- Production UI and explanation locales are `en-US`, `zh-CN`, `zh-TW`, `ja-JP`, `ko-KR`, `es-419`, `pt-BR`, `fr-FR`, `de-DE`, `ru-RU`, `ar-SA`, `hi-IN`, `id-ID`, `vi-VN`, and `th-TH`; Arabic is RTL.
- Keep UI locale independent from learning language, explanation locale, content language, and speech locale. Reading learning stages remain English; only the explicit support-language stage uses `explanationLocale`.
- Catalogs are authored and bundled source files. Do not add runtime machine translation or call an external translation API.
- Use logical layout properties and shared directional icons; explicitly isolate English learning content as LTR. See `docs/playbooks/internationalization.md`.

### Auth And Accounts

- `AuthService` token methods are async. Always `await getAccessToken()` and similar calls before writing authorization headers.
- Auth dependencies live in `app/api/security/auth_deps.py`; `app/api/deps/auth.py` re-exports them for router usage.
- Before web multi-account login, bind runtime to the target account with `setActiveAccount` or `activateAccountById` so base URL and token storage scope match.
- After switching or removing the active account, reinitialize auth routing with `activateAccountById` or `initializeAuthBaseUrlFromStorage`.

### User-Facing Feedback

- Never render unknown backend/native `Error.message`, `detail`, paths, URLs, or stack traces as product copy. Map known codes/statuses and use a domain-specific fallback.
- Recoverable failures need a direct action; destructive confirmations must name the exact scope and retained data. See `docs/playbooks/user-facing-feedback.md`.

### Backend Boundaries

- `app/app_factory.py` builds the FastAPI app and includes the composed router from `app/api/router.py`.
- Service modules must not import from `app.api.routers.*`; shared orchestration belongs in `app/services/*`.
- All LLM generation must go through the shared `llm_service` singleton in `app/services/core/llm.py`.
- API routes may be `async def`, but blocking or CPU-bound work must run in a thread pool or sync endpoint. Do not block the event loop.
- A pooled connection or transaction must not cross an external provider, queue, streaming, or long file/CPU wait. Use injected short-session phases; see `docs/playbooks/async-database-session-boundaries.md`.
- Never share one `AsyncSession` across `asyncio.gather` tasks; create isolated sessions per concurrent task.
- When persisting Pydantic objects to JSON/JSONB columns, use `model_dump(mode="json")` to avoid datetime serialization failures.

### Database And Time

- Use Alembic for schema migrations. See `docs/playbooks/database-management.md`.
- Before a production database upgrade, enumerate every revision from the observed production revision to the target. Destructive or data-semantic migrations require a latest-production-backup rehearsal, before/after invariants for user-visible state, and the applicable cross-client workflow; fresh-database tests and migration round trips are not substitutes.
- Server-side instants use UTC-aware semantics end to end. New instant columns should use `TIMESTAMP(timezone=True)` and writes should use helpers from `app/core/datetime_utils.py`.
- When migrating legacy naive timestamps, classify each column explicitly as historical `Asia/Shanghai` wall-clock data or UTC-semantic data before writing `postgresql_using`.
- Default pytest setup currently forces SQLite before app import; do not treat the fast gate as PostgreSQL-specific integration coverage.

### Design Tokens

- `packages/ui-tokens/tokens/{primitive,semantic,component,engineering}` is the only editable design-token source of truth.
- `packages/ui-tokens/generated/**` is committed generated output; never hand-edit it.
- `tokens/platform/**` and root `tokens/*.json` are forbidden. Platform differences belong in token metadata, transforms, or formats.
- Web must import generated CSS before app CSS and consume the generated Tailwind preset; PWA manifest colors derive from generated tokens.
- See `docs/playbooks/design-tokens-best-practices.md` before design-system work.

### Shared Hooks

- Cross-platform business logic belongs in pure view-model hooks under `packages/shared/src/hooks/`, typically returning `{ data, actions }`. See `docs/playbooks/shared-hooks-view-model.md`.

### Content And Media

- Web media/resource URL resolution must stay centralized in `apps/web/src/utils/mediaUrl.ts`; use `resolveBackendResourceUrl`, `buildContentAssetUrl`, or `resolveCoverImageUrl` instead of ad-hoc `/api/...` strings.
- Content asset URLs use `accessTokenFallback: auto` for cross-origin desktop. Guardrail: `pnpm --filter @lumoralingo/web run lint:asset-url`.
- Lists/cards should prefer structured thumbnails (`artwork.thumbnail_url`, `cover.thumbnail_url`, flat `thumbnail_url`) and avoid inline `data:image` payloads.
- Source IDs should use `app/services/core/source_id.py` helpers instead of ad-hoc parsing.

### Rendering And Highlights

- New content rendering should use `SentenceBlock`; `MemoizedSentence.jsx` re-exports it.
- Use `studyWordSet` plus `studyPhraseSet`, not a combined `studyHighlightSet`.
- Use a `getCollocations` callback per sentence rather than a static collocations array.
- Collocation filtering is global through `collocationDisplayLevel` (`basic|core|full`); shared filtering logic belongs in `packages/shared/src/utils/collocationHighlight.ts`.
- Reading wordlist highlighting must only control CET/COCA `highlightSet`; do not gate study highlights with the same toggle.
- Cross-material unfamiliar aggregation source of truth is `GET /api/vocabulary/unfamiliar-items`. Mastered tokens must stay out of unfamiliar outputs and new review payload persistence.

### Review And Learning

- Sentence and Reading own separate Items and product rules while sharing `review_schedules`, `review_transitions`, and the single FSRS adapter in `app/services/learning/review_scheduling_service.py`.
- Reading enrollment, Evidence, resumable Sessions, Signals, Rating mapping, mastery pause/reactivation, and queue projection stay in `app/services/learning/reading_review_service.py`; clients use `/api/reading-review/*` and never submit Ratings or due dates.
- Podcast remains on the legacy `content_review_*` substrate and must not be moved into shared scheduling without a separate domain design.
- Learning mutation cache invalidation should reuse `app/services/core/cache_invalidation.py` helpers instead of ad-hoc version bumps.

### Desktop

- Packaged desktop runtime defaults to `sidecar`; desktop `dist:*` builds include the sidecar.
- Preload contract source stays in `apps/desktop/src/shared/ipc.ts` (`window.lumoraDesktop`).
- Keep origin/frame checks and approved absolute-root file IPC boundaries strict.
- Frameless titlebar layouts must subtract `var(--lumoralingo-titlebar-height, 0px)` from route `100vh`/`100dvh` formulas and pin `#root` to the usable rectangle. See `docs/playbooks/desktop-runtime-release.md`.
- Desktop local-dev web entry must not force `upgrade-insecure-requests` when backend override targets `http://` IP origins.
- Linux desktop sandbox diagnosis and `.deb` release follow the pinned electron-builder defaults and `docs/playbooks/desktop-linux-sandbox-release.md`.

### Mobile

- Mobile Reading rendering is native-first under `apps/mobile/src/features/reading/native/`; do not reintroduce the old WebView reading path.
- Reading/Sentence Study list entry stays shared in `apps/mobile/src/components/UnifiedArticleListMobile.tsx`.
- Mobile audio playback and recording should use `expo-audio`; do not reintroduce `expo-av`. Guardrail: `apps/mobile/src/utils/noExpoAvDependency.test.ts`.
- Expo SDK 57 pins native `react-native-worklets@0.10.1`; keep JS `react-native-worklets` aligned unless the native shell/SDK upgrades in sync.
- Mobile parity card shells must keep critical visuals in RN `StyleSheet` with explicit `rgba(...)`; NativeWind foundation alpha backgrounds are banned.
- Mobile Live CC belongs only to normal Podcast playback; Intensive Listening is transcript-backed. For Android Media3 automation, see `docs/playbooks/mobile-podcast-android-media3-automation.md`.

## System Ownership Map

- Dictionary: runtime/resource discovery in `app/services/dictionary/resource_service.py`; source-specific parsed lookups through `app/services/dictionary/query_service.py`; compatibility route `POST /api/dictionary/lookup` stays thin. See `docs/playbooks/dictionary-runtime.md`.
- Content protocol: stable endpoints are `/api/content/catalog/{source_type}`, `/units`, `/bundle`, `/asset`, and `/player/{source_type}/{content_id}`. See `docs/playbooks/content-protocol-epub.md`.
- Content upload: authenticated learning-content imports are owned by `app/services/content/upload/`; `ContentUploadModule` crosses the `ContentUploadStore` seam (filesystem is the only current adapter), canonical assets are shared through `builtin:reading:local`, and uploader claims remain private. See `docs/playbooks/content-upload.md`.
- Content notes: reading notes use the versioned `content_notes` module, typed sentence/text-range locators, optimistic concurrency, and fail-closed EPUB locator migration; PDF highlights remain separate. See `docs/playbooks/content-notes.md`.
- Content OCR: provider selection, PaddleOCR-VL dependencies, packaged desktop behavior, CLI/Docker/self-hosted boundaries live in `docs/playbooks/content-ocr-runtime.md`.
- Context-aware image generation: visual-aid decisions use Zhipu GLM-Image through `app/services/ai_tools/image_generation.py`, gated by `ENABLE_IMAGE_GENERATION`. See `docs/playbooks/context-aware-image-generation.md`.
- Contextual lookup: frozen scene sessions, stateless follow-up streaming, licensed dictionary evidence, and Web/Mobile conversation parity live in `docs/playbooks/contextual-lookup.md`.
- Source library: `/api/content/source-summary`, source item open, and persistent content index use `content_sources`, `source_items`, and `source_item_units`; scanner-managed Reading files are shared across authenticated users, while plain text and learning state remain user-private. Legacy source downloads and content-source subscriptions are removed. See `docs/playbooks/content-source-subscriptions-v1.md`.
- Podcast: progress authority is `podcast_episode_progress`; session v2 ingest is ordered by token plus `seq`; web normal and intensive playback share `PodcastSessionTracker`. See `docs/playbooks/podcast-system-runtime.md`.
- Audiobook: `content_progress_cursors` is the canonical progress record; casual and timeline modes share one resume cursor plus `last_mode`. See `docs/playbooks/audiobook-system.md`.
- EPUB: provider parsing is spine-first through OPF; official TOC ranges merge converter-created spine continuations; assets resolve by normalized manifest href; new progress writes should include typed locator data. See `docs/playbooks/content-protocol-epub.md`.
- PDF: exact indexed revisions bind bundles and assets; the worker is bundled; only backend-attested flat or bounded hierarchical page trees use the patched PDF.js fast path; full page images and versioned thumbnails remain separate assets. See `docs/playbooks/pdf-runtime.md`.
- Comic: ZIP/CBZ, CBR/RAR through a bounded 7-Zip-style backend, and image-page EPUB under `library/comics` are supported; do not add 7z/PDF/MOBI/OCR without dependency and threat-model review. `ComicManifest` is the source of truth, and clients treat page assets as opaque `pages/{index}` paths. See `docs/playbooks/comic-content-protocol.md`.
- Current Activity Context: running V1 exposes one `ongoing + recent` Consumer read model projected by per-domain owners. `ongoing` retains primary/companion roles; `recent` contains typed Actions and deterministic Patterns, while confirmed Facts stay internal. The Inspector defaults to “正在进行 / 刚刚发生”, and technical roles/types/payloads stay in Advanced diagnostics. Import only from `@lumoralingo/shared/current-activity`; legacy Learning Context/Event/Signal/Activity Behavior paths are removed. See `docs/plans/2026-08-24-current-activity-context-architecture.md`.
- Analytics: factual learning behavior persists in `user_action_events`; ingestion/query logic stays separate from debug logging, and Web/Mobile persistence boundaries strip learning content, provider/backend messages, and secrets. See `docs/playbooks/analytics-tracking.md`.
- Observability: production backend logs are structured stdout with request-ID correlation and container rotation. `logs/unified.log` is only the development frontend bridge and is never a backend or production sink; never commit it. See `docs/playbooks/log-bridge.md`.

## Operational Pitfalls

- Self-host production is an internal manifest-driven single-host runtime: build App/Gateway locally, transfer one optional Docker image archive plus the Release descriptor, and install/update only through `lumora`. Ordinary deployment does not run a DIND smoke or require a clean worktree. See `docs/playbooks/self-host-release.md`.
- Self-host HTTPS is optional: `USE_HTTPS=true` makes `lumora` include `compose.https.yml`; Gateway terminates TLS and user-owned certificates stay read-only under `TLS_CERTS_PATH`.
- Self-host `lumora rollback` targets only local `previous`; same-revision rollback switches images directly, while cross-revision rollback creates a safety backup and runs Alembic downgrade. It never lowers the active PostgreSQL image.
- In Self-host env files, wrap CORS/WS JSON arrays and secrets containing `$`, `#`, or spaces in outer single quotes so Compose preserves literal values. After editing `shared/.env`, recreate the affected service with `lumora compose up`; `docker restart` does not reload container environment.
- Self-host App Releases contain only manifest/bootstrap metadata. The versioned host Runtime is independent, and persistent data defaults under `/opt/lumoralingo/shared/{data,cache,backups}`.
- Bump `deploy/self-host/runtime-version` whenever installed `lumora`, Compose, environment template, or backup Runtime behavior changes; installed Runtime versions are immutable.
- Production Docker images use Debian `p7zip-full` for Visual Reading CBR/RAR support; keep final-image probes checking both `Rar` and `Rar5` support.
- Web fullscreen pages using `AppTopNav` should use `h-safe-viewport + flex` outside and an internal `flex-1 min-h-0 overflow-y-auto overscroll-y-contain` scroll region. See `docs/playbooks/mobile-viewport-pitfalls.md`.
- On mobile browsers, `min-h-screen` can override `h-dvh`; fullscreen learning pages often need internal scroll isolation or a fixed root container.
- If an Android emulator/dev client wedges after it was running, close both and restart before assuming code changed. On Linux, an immediate Argent `boot-device` `SIGABRT` before ADB registration means the emulator failed during host-side startup. Do not recreate the AVD at once; follow `docs/playbooks/local-environment-troubleshooting.md` to check the display setup, KVM, snapshot health, host memory, and verbose emulator logs.
- Avoid `adb exec-out screencap -p > ...` in automated agent flows unless the user explicitly asks for screenshots; prefer logcat/text verification.
- If podcast download badge and list disagree, first verify offline scope source: active account backend origin and active-account token.
- Collocation prompt/schema changes that need full re-detection should run `uv run python scripts/clear_collocation_cache.py --yes` and restart backend to clear in-memory cache.

## Playbook Index

Load these on demand before touching the matching area:

| Area                                     | Playbook                                                     |
| ---------------------------------------- | ------------------------------------------------------------ |
| API client                               | `docs/playbooks/api-client.md`                               |
| Client read caches                       | `docs/playbooks/client-read-cache.md`                        |
| Application performance benchmarking     | `docs/playbooks/application-performance-benchmarking.md`     |
| Async database session boundaries        | `docs/playbooks/async-database-session-boundaries.md`        |
| AUI streaming protocol                   | `docs/playbooks/aui-streaming-protocol.md`                   |
| Analytics tracking                       | `docs/playbooks/analytics-tracking.md`                       |
| Audiobook system                         | `docs/playbooks/audiobook-system.md`                         |
| Backend testing                          | `docs/playbooks/backend-testing.md`                          |
| Chrome MCP performance/E2E               | `docs/playbooks/chrome-mcp-performance-e2e.md`               |
| Comic content protocol                   | `docs/playbooks/comic-content-protocol.md`                   |
| Content import A/B benchmarking          | `docs/playbooks/content-import-benchmarking.md`              |
| Content notes backend                    | `docs/playbooks/content-notes.md`                            |
| Content OCR runtime                      | `docs/playbooks/content-ocr-runtime.md`                      |
| Context-aware image generation           | `docs/playbooks/context-aware-image-generation.md`           |
| Content protocol, EPUB, source IDs       | `docs/playbooks/content-protocol-epub.md`                    |
| Content upload                           | `docs/playbooks/content-upload.md`                           |
| Content renderer / WordWise              | `docs/playbooks/content-renderer.md`                         |
| Preview diagnostics                      | `docs/playbooks/preview-diagnostics.md`                      |
| Content review queues                    | `docs/playbooks/content-review-queues.md`                    |
| Content source subscriptions             | `docs/playbooks/content-source-subscriptions-v1.md`          |
| Database management                      | `docs/playbooks/database-management.md`                      |
| DB performance analysis                  | `docs/playbooks/db-explain-analyze.md`                       |
| Desktop E2E automation                   | `docs/playbooks/desktop-e2e-automation.md`                   |
| Desktop runtime and release              | `docs/playbooks/desktop-runtime-release.md`                  |
| Desktop Linux sandbox and `.deb` release | `docs/playbooks/desktop-linux-sandbox-release.md`            |
| Design tokens single source              | `docs/playbooks/design-tokens-best-practices.md`             |
| Dictionary maintenance                   | `docs/playbooks/dictionary-maintenance.md`                   |
| Dictionary runtime                       | `docs/playbooks/dictionary-runtime.md`                       |
| Environment configuration                | `docs/playbooks/environment-configuration.md`                |
| EPUB parse quality                       | `docs/playbooks/epub-parse-quality.md`                       |
| Frontend/mobile testing                  | `docs/playbooks/frontend-mobile-testing.md`                  |
| Internationalization                     | `docs/playbooks/internationalization.md`                     |
| Local deployment                         | `docs/playbooks/local-deployment.md`                         |
| Local environment troubleshooting        | `docs/playbooks/local-environment-troubleshooting.md`        |
| Log bridge                               | `docs/playbooks/log-bridge.md`                               |
| Mobile architecture                      | `docs/playbooks/mobile-architecture.md`                      |
| Mobile CDP/ADB debugging                 | `docs/playbooks/mobile-cdp-adb-debugging.md`                 |
| Mobile dev pitfalls                      | `docs/playbooks/mobile-dev-pitfalls.md`                      |
| Mobile podcast Android Media3 automation | `docs/playbooks/mobile-podcast-android-media3-automation.md` |
| Mobile React profiler                    | `docs/playbooks/mobile-react-profiler.md`                    |
| Mobile viewport pitfalls                 | `docs/playbooks/mobile-viewport-pitfalls.md`                 |
| Mobile voice debugging                   | `docs/playbooks/mobile-voice-debugging.md`                   |
| Podcast architecture                     | `docs/playbooks/podcast-architecture.md`                     |
| Podcast system runtime                   | `docs/playbooks/podcast-system-runtime.md`                   |
| Podcast transcription deployment         | `docs/playbooks/podcast-transcription-deployment-modes.md`   |
| PDF runtime                              | `docs/playbooks/pdf-runtime.md`                              |
| Post-change verification                 | `docs/playbooks/post-change-verification.md`                 |
| Standalone egress proxy                  | `docs/playbooks/setup-proxy-client.md`                       |
| Review debugging                         | `docs/playbooks/review-debugging.md`                         |
| Runtime cache diagnostics                | `docs/playbooks/runtime-cache-diagnostics.md`                |
| SDK debugging                            | `docs/playbooks/sdk-debugging.md`                            |
| S3 storage foundation                    | `docs/playbooks/s3-storage-foundation.md`                    |
| Shared hooks view model                  | `docs/playbooks/shared-hooks-view-model.md`                  |
| Single-host deployment                   | `docs/playbooks/self-host-release.md`                        |
| Self-host recovery                       | `docs/playbooks/self-host-recovery.md`                       |
| Storybook                                | `docs/playbooks/storybook.md`                                |
| Unified unfamiliar highlights            | `docs/playbooks/unified-unfamiliar-highlights.md`            |
| User administration                      | `docs/playbooks/user-administration.md`                      |
| User-facing feedback                     | `docs/playbooks/user-facing-feedback.md`                     |
| Visual automation verification           | `docs/playbooks/visual-automation-verification.md`           |
| Voice integrations                       | `docs/playbooks/voice-integrations.md`                       |
| Web nav/home/theme v2                    | `docs/playbooks/web-nav-home-theme-v2.md`                    |

Additional documentation lives in `docs/README.md`.
