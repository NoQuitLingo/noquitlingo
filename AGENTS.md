# AGENTS.md

Long-term memory for coding agents working in this repository. Keep this file small, stable, and useful at session start. Put detailed runbooks and domain-specific procedures in `docs/playbooks/` and link them here instead of duplicating them.

`AGENTS.md` is the maintained source of truth for root agent memory. `CLAUDE.md` and `GEMINI.md` are derived pointers and should not be updated independently.

Keep the Long-term memory introduction, Agent Constraints, Self-Evolution guidance,
and full Playbook Index in this file; do not delete or relocate them when trimming context.

## Agent Constraints

- Do not load an already loaded skill.
- Do not use SubAgent to implement features or change code unless the user explicitly asks for it.
- Do not use git worktrees unless the user explicitly asks.
- Preserve user changes in a dirty worktree. Never revert unrelated edits without explicit instruction.
- Keep `AGENTS.md` concise. Prefer playbook updates for detailed procedures.
- Keep repository-pinned Prettier/Ruff output within the intended file scope; do not revert it as unrelated or rerun checks solely for formatting-only changes.
- Prefer pragmatic abstractions and do not over-engineering! tests need not follow rigid red-green cycles.
- Check existing coverage before adding tests; cover distinct behavior or explicit contracts at the smallest reliable layer, using independent expected results and minimal fixtures/mocks; avoid duplicate cases, incidental implementation assertions, and speculative test infrastructure.
- Keep the UI focused on information that helps users understand, decide, or act; avoid persistent labels or explanations that repeat information already clearly conveyed visually.
- **UI Feedback:** Use the app's existing toast/notice system for transient errors, warnings, success messages, and status updates; never insert ad-hoc inline messages into primary content areas, except for field validation or persistent, actionable states that require inline feedback.

## How To Use This File

- Treat this file as bootstrap context: global rules, commands, critical contracts, and playbook routing.
- Before changing a subsystem, read the relevant playbook listed below. If a repeated workflow or pitfall changes, update the playbook first and keep only the short pointer here.
- Do not add temporary implementation notes, one-off debugging history, or progress logs. Use commit history, issue comments, or plans for that.
- **Self-Evolution (local index):** [README](docs/local/self-evolution/README.md) maps domain keywords to optional local-only notes. Read matching notes when present, then verify against current code and playbooks.
- Before commit or handoff, audit for reusable learnings. If none, write nothing; otherwise add them to indexed domain files and ask before promoting them into tracked docs. See `docs/playbooks/post-change-verification.md#session-self-evolution-audit`.
- If working under `app/`, also read `app/AGENTS.md` for backend package structure.
- Before changing files under `apps/mobile/`, read `apps/mobile/AGENTS.md`.
- Historical plans are not default context; consult an active specification only when relevant to the task.
- Use [GLOSSARY.md](GLOSSARY.md) for the project's domain vocabulary.
- API schema changes start in Pydantic models under `app/models/`; run `pnpm turbo gen:types` before clients rely on new shapes.
- All backend LLM generation goes through the shared `llm_service` singleton in `app/services/core/llm.py`.

## Project Map

NoQuitLingo is an AI-powered English learning platform with hybrid dictionaries, Sentence Study, voice practice, scenario roleplay, podcast and audiobook playback, spaced review, content subscriptions, comics, and content OCR.

- Backend: `app/` — FastAPI, SQLAlchemy 2.0 async, Alembic; production PostgreSQL. Read `app/AGENTS.md` before backend changes.
- Clients: `apps/web/` (React/Vite), `apps/mobile/` (Expo/React Native), `apps/desktop/` (Electron).
- Shared: `packages/api`, `packages/shared`, `packages/store`, `packages/ui-tokens`.
- Dictionaries: `resources/dictionaries/` and `packages/python/noquitlingo_dictionary/`.
- Browser extension: sibling `../noquitlingo-browser-extension`; read its own `AGENTS.md` before changing it.
- Language-core package or generator changes: [sync and verify the extension](docs/playbooks/post-change-verification.md#language-core-and-the-chrome-extension) with `pnpm language:sync-extension`. Commit any updated extension pin **before** the main commit.

## Common Commands

```bash
pnpm install
uv sync
pnpm turbo dev --filter=@noquitlingo/web
pnpm turbo dev --filter=@noquitlingo/backend
pnpm dev:desktop
```

Windows development: `./scripts/dev.ps1` (HTTPS: `-Https`).

## Verification Gates

Prefer a minimal, change-scoped test strategy: run the smallest focused tests and
static checks that reliably cover the changed behavior. Full suites are costly;
reserve them for broad/shared impact, uncertain coverage, or explicit requests.
Do not overdo tests: avoid redundant cases, tedious low-value assertions, and
over-engineered fixtures when existing coverage is sufficient.
Use [Post-change verification](docs/playbooks/post-change-verification.md) to choose
coverage. Pre-commit feedback alone is not proof of coverage. Do not silently skip
or quarantine red tests.

- Full local fast gate: `./scripts/test.ps1`.
- Web/Mobile fast gate: `pnpm test:ci`; broader Web bootstrap/E2E gate: `./scripts/test.ps1 -Full`.
- Backend fast gate: `uv run pytest tests --ignore=tests/e2e -m "not external and not manual" -n auto --maxprocesses=4 --dist=loadfile`.
- Backend integration: `uv run pytest tests/integration -m integration -v`.
- Desktop shell: `pnpm test:desktop:smoke` and `pnpm test:desktop:e2e`.
- Documentation only: `git diff --check`; validate edited links, commands and claims. No application runtime is needed solely for docs.

## Playbook Index

Read only the playbooks relevant to the current task. Subsystem contracts,
version pins, migration details and troubleshooting belong in these documents,
not in this bootstrap file. Check scope/status before using historical examples.

| Area                                      | Playbook                                                     |
| ----------------------------------------- | ------------------------------------------------------------ |
| API client                                | `docs/playbooks/api-client.md`                               |
| AUI streaming protocol                    | `docs/playbooks/aui-streaming-protocol.md`                   |
| Analytics tracking                        | `docs/playbooks/analytics-tracking.md`                       |
| Application performance benchmarking      | `docs/playbooks/application-performance-benchmarking.md`     |
| Archived Mobile Reading benchmark harness | `docs/playbooks/mobile-reading-benchmark-adb.md`             |
| Async database session boundaries         | `docs/playbooks/async-database-session-boundaries.md`        |
| Audiobook system                          | `docs/playbooks/audiobook-system.md`                         |
| Backend testing                           | `docs/playbooks/backend-testing.md`                          |
| Chrome MCP performance/E2E                | `docs/playbooks/chrome-mcp-performance-e2e.md`               |
| Client read caches                        | `docs/playbooks/client-read-cache.md`                        |
| Comic content protocol                    | `docs/playbooks/comic-content-protocol.md`                   |
| Content OCR runtime                       | `docs/playbooks/content-ocr-runtime.md`                      |
| Content import A/B benchmarking           | `docs/playbooks/content-import-benchmarking.md`              |
| Content notes backend                     | `docs/playbooks/content-notes.md`                            |
| Content protocol, EPUB, source IDs        | `docs/playbooks/content-protocol-epub.md`                    |
| Content renderer / WordWise               | `docs/playbooks/content-renderer.md`                         |
| Content review queues                     | `docs/playbooks/content-review-queues.md`                    |
| Content source subscriptions              | `docs/playbooks/content-source-subscriptions-v1.md`          |
| Content upload                            | `docs/playbooks/content-upload.md`                           |
| Contextual dictionary lookup              | `docs/playbooks/contextual-lookup.md`                        |
| DB performance analysis                   | `docs/playbooks/db-explain-analyze.md`                       |
| Database management                       | `docs/playbooks/database-management.md`                      |
| Design tokens single source               | `docs/playbooks/design-tokens-best-practices.md`             |
| Desktop E2E automation                    | `docs/playbooks/desktop-e2e-automation.md`                   |
| Desktop Linux sandbox and `.deb` release  | `docs/playbooks/desktop-linux-sandbox-release.md`            |
| Desktop Local-Only recovery               | `docs/playbooks/local-recovery.md`                           |
| Desktop runtime and release               | `docs/playbooks/desktop-runtime-release.md`                  |
| Dictionary entry.v2 builds                | `docs/playbooks/dictionary-entry-v2-builds.md`               |
| Dictionary maintenance                    | `docs/playbooks/dictionary-maintenance.md`                   |
| Dictionary runtime                        | `docs/playbooks/dictionary-runtime.md`                       |
| EPUB parse quality                        | `docs/playbooks/epub-parse-quality.md`                       |
| Environment configuration                 | `docs/playbooks/environment-configuration.md`                |
| Frontend/mobile testing                   | `docs/playbooks/frontend-mobile-testing.md`                  |
| Hosted feedback admission and lifecycle   | `docs/playbooks/hosted-feedback.md`                          |
| Internationalization                      | `docs/playbooks/internationalization.md`                     |
| Local data and offline preparation        | `docs/playbooks/local-data.md`                               |
| Local deployment                          | `docs/playbooks/local-deployment.md`                         |
| Local environment troubleshooting         | `docs/playbooks/local-environment-troubleshooting.md`        |
| Log bridge                                | `docs/playbooks/log-bridge.md`                               |
| Mobile CDP/ADB debugging                  | `docs/playbooks/mobile-cdp-adb-debugging.md`                 |
| Mobile React profiler                     | `docs/playbooks/mobile-react-profiler.md`                    |
| Mobile adaptive layout, Duo, list patches | `docs/playbooks/mobile-adaptive-layout.md`                   |
| Mobile architecture                       | `docs/playbooks/mobile-architecture.md`                      |
| Mobile dev pitfalls                       | `docs/playbooks/mobile-dev-pitfalls.md`                      |
| Mobile podcast Android Media3 automation  | `docs/playbooks/mobile-podcast-android-media3-automation.md` |
| Mobile viewport pitfalls (Web)            | `docs/playbooks/mobile-viewport-pitfalls.md`                 |
| Mobile voice debugging                    | `docs/playbooks/mobile-voice-debugging.md`                   |
| Offline image deployment                  | `docs/playbooks/offline-image-deploy.md`                     |
| Offline voice API documentation lookup    | `docs/playbooks/api-docs-query.md`                           |
| PDF runtime                               | `docs/playbooks/pdf-runtime.md`                              |
| Podcast architecture                      | `docs/playbooks/podcast-architecture.md`                     |
| Podcast system runtime                    | `docs/playbooks/podcast-system-runtime.md`                   |
| Podcast transcription deployment          | `docs/playbooks/podcast-transcription-deployment-modes.md`   |
| Post-change verification                  | `docs/playbooks/post-change-verification.md`                 |
| Preview diagnostics                       | `docs/playbooks/preview-diagnostics.md`                      |
| Review debugging                          | `docs/playbooks/review-debugging.md`                         |
| Runtime cache diagnostics                 | `docs/playbooks/runtime-cache-diagnostics.md`                |
| S3 storage foundation                     | `docs/playbooks/s3-storage-foundation.md`                    |
| SDK debugging                             | `docs/playbooks/sdk-debugging.md`                            |
| Self-host recovery                        | `docs/playbooks/self-host-recovery.md`                       |
| Shared hooks / Current Activity Context   | `docs/playbooks/shared-hooks-view-model.md`                  |
| Single-host deployment                    | `docs/playbooks/self-host-release.md`                        |
| Standalone egress proxy                   | `docs/playbooks/setup-proxy-client.md`                       |
| Storybook                                 | `docs/playbooks/storybook.md`                                |
| Unified unfamiliar highlights             | `docs/playbooks/unified-unfamiliar-highlights.md`            |
| User administration                       | `docs/playbooks/user-administration.md`                      |
| User-facing feedback                      | `docs/playbooks/user-facing-feedback.md`                     |
| Visual automation verification            | `docs/playbooks/visual-automation-verification.md`           |
| Voice integrations                        | `docs/playbooks/voice-integrations.md`                       |
| Voxtral Realtime on WSL2/vLLM             | `docs/playbooks/vllm-wsl2-voxtral-realtime.md`               |
| Web nav/home/theme v2                     | `docs/playbooks/web-nav-home-theme-v2.md`                    |

Additional documentation and architecture entry points: [docs/README.md](docs/README.md).
