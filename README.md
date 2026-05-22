# LumoraLingo

> Status: Active development. Features, APIs, storage contracts, and documentation may change frequently.

LumoraLingo is a context-first English learning platform with a local-first approach to dictionaries, content, and study resources.

## Current Scope

| Area | What is in the repository today |
| --- | --- |
| Hybrid Dictionary | Collins COBUILD and LDOCE structured lookups, local dictionary assets, shared parser package, standalone dictionary service |
| Reading and Sentence Study | EPUB reading, sentence splitting, word and collocation highlighting, progress tracking, unfamiliar-item flows |
| Podcast Learning | Feed subscriptions, offline and progress tracking, AI transcription, intensive listening player |
| Audiobooks | Local audiobook library, subtitle-synced playback, shared resume cursor |
| Voice Practice | Realtime voice flows, Voice Lab, coach and agent-style interactions |
| Review and Analytics | SM-2 sentence review, content review queues, weak-points dashboard, study-time and performance stats |
| Cross-Platform Clients | React web app, Expo mobile app, Electron desktop shell |
| Additional Content Providers | Comic provider, local content subscriptions, shared content catalog and bundle APIs |

## Architecture Snapshot

- `app/`: FastAPI backend, business services, database models, API routers, SSE and WebSocket flows
- `apps/web/`: React 19 + Vite single-page application
- `apps/mobile/`: Expo + React Native mobile client
- `apps/desktop/`: Electron desktop shell with sidecar-oriented runtime support
- `apps/services/dictionary-service/`: standalone dictionary microservice
- `packages/api/`, `packages/shared/`, `packages/store/`, `packages/ui-tokens/`: shared TypeScript packages
- `packages/python/lumoralingo_dictionary/`: shared Python dictionary package used by both backend and dictionary service

## Repository Layout

```text
.
├── app/                                   # FastAPI backend
├── apps/
│   ├── backend/                           # Backend workspace scripts
│   ├── desktop/                           # Electron desktop shell
│   ├── mobile/                            # Expo React Native app
│   ├── services/
│   │   └── dictionary-service/            # Standalone dictionary microservice
│   └── web/                               # React Vite web app
├── packages/
│   ├── api/                               # Shared API client and types
│   ├── shared/                            # Shared hooks and utilities
│   ├── store/                             # Shared Zustand stores
│   ├── ui-tokens/                         # Shared design tokens
│   └── python/
│       └── lumoralingo_dictionary/        # Shared dictionary package
├── resources/                             # Dictionaries, EPUBs, audiobooks, podcast assets, test fixtures
├── docs/                                  # Architecture notes, playbooks, onboarding docs
├── deploy/                                # Docker and deployment assets
├── scripts/                               # Local tooling and verification scripts
├── tests/                                 # Backend, integration, and verification tests
└── alembic/                               # Database migrations
```

## Prerequisites

- Node.js 18+
- pnpm 9+
- Python 3.11+
- `uv`
- PostgreSQL

Optional but recommended:

- Local MDX or MDD dictionary support via `uv sync --extra dictionary`
- Local dictionary assets under `resources/dictionaries/`
- Calibre `ebook-convert` on the backend runtime `PATH` when running outside the default Docker image and local `MOBI`, `AZW`, or `AZW3` books should open in Reading/Sentence Study

## Setup

```bash
pnpm install
uv sync --extra dictionary
# If you do not need local MDX/MDD dictionary parsing, plain `uv sync` is enough.

# Copy .env.example to .env and update the values you need.

uv run alembic upgrade head
```

At minimum, configure the database and auth settings in `.env`:

- `DATABASE_URL`
- `SECRET_KEY`

Provider keys are feature-specific. Add the ones you need from `.env.example`, such as:

- `DEEPSEEK_API_KEY`
- `GEMINI_API_KEY`
- `DEEPGRAM_API_KEY`
- `DASHSCOPE_API_KEY`
- `ELEVENLABS_API_KEY`
- `ZHIPU_API_KEY`

## Local Development

| Workflow | Command |
| --- | --- |
| Full stack development | `pnpm dev` |
| Backend only | `pnpm --filter @lumoralingo/backend dev` |
| Web only | `pnpm --filter @lumoralingo/web dev` |
| Mobile app | `pnpm --filter @lumoralingo/mobile dev` |
| Desktop app | `pnpm dev:desktop` |
| PowerShell backend helper | `./scripts/dev.ps1` |
| PowerShell backend helper with HTTPS | `./scripts/dev.ps1 -Https` |

Default local URLs:

- Web: `http://localhost:5173`
- API: `http://localhost:8000`
- Dictionary service: `http://127.0.0.1:8011`

## Dictionary Runtime

The development environment defaults to remote dictionary mode:

```env
DICTIONARY_QUERY_MODE=remote
DICTIONARY_SERVICE_BASE_URL=http://127.0.0.1:8011
DICTIONARY_SERVICE_MANAGED=true
```

Behavior in local development:

- The backend talks to the standalone dictionary service instead of parsing dictionaries inside the request path.
- If the configured dictionary service target is local loopback and the service is not already running, the backend can start it automatically.
- For production-style deployment or when running the service yourself, set `DICTIONARY_SERVICE_MANAGED=false`.

To run the dictionary service manually from the repository root:

```bash
uv run uvicorn dictionary_service.main:app --app-dir apps/services/dictionary-service --host 127.0.0.1 --port 8011
```

More details: `apps/services/dictionary-service/README.md`

## Common Commands

```bash
pnpm lint
pnpm typecheck
pnpm gen:types

pnpm --filter @lumoralingo/web test
pnpm --filter @lumoralingo/mobile test
uv run pytest tests -v
./scripts/test.ps1

pnpm build:desktop
pnpm test:desktop:smoke
pnpm test:desktop:e2e
pnpm dist:desktop:win
```

When backend OpenAPI models change, run `pnpm gen:types` to regenerate frontend API types.

## Content and Local Resources

Dictionary resources remain under `resources/dictionaries/`. Learning content uses one root configured by `CONTENT_ROOT`.

Backend-owned content layout:

```text
CONTENT_ROOT/
├── library/books
├── library/comics
├── library/audiobooks
├── downloads/reading
├── downloads/podcasts
├── cache/converted-epub
└── staging/transcription
```

Local Reading supports EPUB directly. Local `MOBI`, `AZW`, and `AZW3` books are converted to managed EPUB files under `CONTENT_ROOT/cache/converted-epub` through Calibre `ebook-convert`.

The default Docker runtime image includes Calibre `ebook-convert` for out-of-the-box conversion. For manual backend runs or custom slim images, install Calibre so the `ebook-convert` command is visible to the backend process, or set `EBOOK_CONVERT_BINARY` to the executable path. Without it, convertible local books remain catalog-visible but are marked unsupported and are not counted as directly usable Reading/Sentence Study items.

## Documentation

- `docs/DEVELOPER_ONBOARDING.md`
- `docs/playbooks/`
- `docs/mobile-architecture.md`
- `docs/podcast-system.md`
- `docs/playbooks/desktop-runtime-release.md`
- `docs/playbooks/content-source-subscriptions-v1.md`
- `apps/services/dictionary-service/README.md`

## Notes

- The repository is a monorepo managed with pnpm workspaces and Turborepo.
- The backend uses FastAPI, SQLAlchemy async sessions, PostgreSQL, and Alembic migrations.
- The web client is a React 19 SPA, the mobile client uses Expo, and the desktop client uses Electron.
- Some integration tests and runtime features require external provider credentials to be present in `.env`.
