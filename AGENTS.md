# AGENTS.md

Long-term memory for coding agents working in this repository. Keep this file small, stable, and useful at session start. Put detailed runbooks and domain-specific procedures in `docs/playbooks/` and link them here instead of duplicating them.

`AGENTS.md` is the maintained source of truth for root agent memory. `CLAUDE.md` and `GEMINI.md` are derived pointers and should not be updated independently.

## How To Use This File

- Treat this file as bootstrap context: global rules, commands, critical contracts, and playbook routing.
- Before changing a subsystem, read the relevant playbook listed below. If a repeated workflow or pitfall changes, update the playbook first and keep only the short pointer here.
- Do not add temporary implementation notes, one-off debugging history, or progress logs. Use commit history, issue comments, or plans for that.
- **Self-Evolution (local index):** [README](docs/local/self-evolution/README.md) maps domain keywords to optional local-only notes. Read matching notes when present, then verify against current code and playbooks.
- Before commit or handoff, audit for reusable learnings. If none, write nothing; otherwise add them to indexed domain files and ask before promoting them into tracked docs. See `docs/playbooks/post-change-verification.md#session-self-evolution-audit`.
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
- Prefer pragmatic abstractions and do not over-engineering! tests need not follow rigid red-green cycles.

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
- Podcast episode Review remains on legacy `content_review_*`; Podcast Clip Review already uses `podcast_review_*` and the shared FSRS adapter. Keep these domain owners distinct when adding local preparation or evidence replay. See `docs/playbooks/content-review-queues.md`.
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

- [Dictionary](docs/playbooks/dictionary-runtime.md): `app/services/dictionary/resource_service.py` discovers resources; `query_service.py` owns parsed lookups. Keep the API route thin.
- [Content protocol](docs/playbooks/content-protocol-epub.md): `/api/content/*` serves catalogs, units, bundles, assets, and players.
- [Content upload](docs/playbooks/content-upload.md): `app/services/content/upload/` owns imports behind `ContentUploadStore`; uploader claims stay private.
- [Content notes](docs/playbooks/content-notes.md): `content_notes` owns versioned Reading notes; PDF highlights stay separate.
- [Content OCR](docs/playbooks/content-ocr-runtime.md): `app/services/content/ocr/` owns provider selection and scans.
- [Context-aware image generation](docs/playbooks/context-aware-image-generation.md): visual aids go through `app/services/ai_tools/image_generation.py`, gated by `ENABLE_IMAGE_GENERATION`.
- [Contextual lookup](docs/playbooks/contextual-lookup.md): `packages/shared/src/contextualLookup/` owns frozen sessions; `app/services/learning/contextual_lookup_service.py` owns follow-ups.
- [Source library](docs/playbooks/content-source-subscriptions-v1.md): `content_sources`/`source_items`/`source_item_units` index sources; scanner-managed Reading files are shared, but plain text and learning state are private.
- [Podcast](docs/playbooks/podcast-system-runtime.md): `podcast_episode_progress` owns progress; Web modes share `PodcastSessionTracker`.
- [Audiobook](docs/playbooks/audiobook-system.md): `content_progress_cursors` owns the resume cursor across casual/timeline modes.
- [EPUB](docs/playbooks/content-protocol-epub.md): OPF spine drives parsing; progress uses typed locators.
- [PDF](docs/playbooks/pdf-runtime.md): indexed revisions bind bundles/assets; the PDF.js fast path requires backend-attested page trees.
- [Comic](docs/playbooks/comic-content-protocol.md): `ComicManifest` owns pages; clients treat `pages/{index}` as opaque. New formats require dependency and threat-model review.
- [Current Activity Context](docs/plans/2026-08-24-current-activity-context-architecture.md): per-domain owners project `ongoing + recent`; import only from `@lumoralingo/shared/current-activity`.
- [Analytics](docs/playbooks/analytics-tracking.md): `user_action_events` stores factual behavior; client persistence excludes learning content, provider messages, and secrets.
- [Observability](docs/playbooks/log-bridge.md): production backend logs use structured stdout; `logs/unified.log` is a dev-only frontend bridge and must not be committed.

## Operational Pitfalls

- Use `lumora` to install, update, or roll back the internal single-host runtime. Rollback targets local `previous` and never downgrades the active PostgreSQL image. See `docs/playbooks/self-host-release.md`.
- In Self-host env files, use outer single quotes for CORS/WS JSON arrays and secrets containing `$`, `#`, or spaces; recreate affected services after editing `shared/.env` rather than using `docker restart`. See `docs/playbooks/environment-configuration.md`.
- Bump `deploy/self-host/runtime-version` whenever installed `lumora`, Compose, environment template, or backup Runtime behavior changes; installed Runtime versions are immutable.
- Production Docker images use Debian `p7zip-full` for Visual Reading CBR/RAR support; keep final-image probes checking both `Rar` and `Rar5` support.
- Web fullscreen layouts need viewport-safe sizing and isolated internal scrolling; do not pair `min-h-screen` with `h-dvh`. See `docs/playbooks/mobile-viewport-pitfalls.md`.
- Restart a wedged Android emulator/dev client before blaming code. For failures before ADB registration, diagnose the host before recreating the AVD; see `docs/playbooks/local-environment-troubleshooting.md`.
- Avoid `adb exec-out screencap -p > ...` in automated agent flows unless the user explicitly asks for screenshots; prefer logcat/text verification.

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
