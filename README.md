# LumoraLingo

> Status: Active development. Features, APIs, storage contracts, and documentation may change frequently.

LumoraLingo is a context-first English learning platform with a local-first approach to dictionaries, content, and study resources.

## Current Scope

| Area                         | What is in the repository today                                                                                             |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Hybrid Dictionary            | Collins COBUILD and LDOCE structured lookups, local dictionary assets, shared parser package, standalone dictionary service |
| Reading and Sentence Study   | EPUB reading, sentence splitting, word and collocation highlighting, progress tracking, unfamiliar-item flows               |
| Podcast Learning             | Feed subscriptions, offline and progress tracking, AI transcription, intensive listening player                             |
| Audiobooks                   | Local audiobook library, subtitle-synced playback, shared resume cursor                                                     |
| Voice Practice               | Realtime voice flows, Voice Lab, coach and agent-style interactions                                                         |
| Review and Analytics         | SM-2 sentence review, content review queues, study-time and performance stats                                               |
| Cross-Platform Clients       | React web app, Expo mobile app, Electron desktop shell                                                                      |
| Additional Content Providers | Comic provider, local content subscriptions, shared content catalog and bundle APIs                                         |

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

- Node.js 22.12+
- pnpm 9+
- Python 3.13+
- `uv`
- PostgreSQL

Optional but recommended:

- Offline MDX/MDD artifact compilation via `uv sync --extra dictionary-build`
- Local CPU Content OCR via `uv sync --extra content-ocr-local-cpu`
- Local dictionary assets under `resources/dictionaries/`
- Calibre `ebook-convert` on the backend runtime `PATH` when running outside the default Docker image and local `MOBI`, `AZW`, or `AZW3` books should open in Reading/Sentence Study

## Setup

```bash
pnpm install
uv sync
# For an offline MDX/MDD artifact build only:
# uv sync --extra dictionary-build

# Copy .env.example to .env and update the values you need.

uv run alembic upgrade head
```

Electron 42+ installs its JavaScript package during `pnpm install` and downloads
the pinned platform runtime on demand. Desktop launch commands run a preflight
that invokes Electron's documented `install-electron` bin when the runtime is
missing or incomplete; web, mobile, and backend-only installs do not download it.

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

| Workflow                             | Command                                  |
| ------------------------------------ | ---------------------------------------- |
| Full stack development               | `pnpm dev`                               |
| Backend only                         | `pnpm --filter @lumoralingo/backend dev` |
| Web only                             | `pnpm --filter @lumoralingo/web dev`     |
| Mobile app                           | `pnpm --filter @lumoralingo/mobile dev`  |
| Desktop app                          | `pnpm dev:desktop`                       |
| PowerShell backend helper            | `./scripts/dev.ps1`                      |
| PowerShell backend helper with HTTPS | `./scripts/dev.ps1 -Https`               |

Default local URLs:

- Web: `http://localhost:5173`
- API: `http://localhost:8000`
- Dictionary service: `http://127.0.0.1:8011`

### Local Git Hooks

This repository includes optional local Git hooks under `scripts/git-hooks/`. To enable them for this clone only, run:

```bash
pnpm hooks:install
```

The command sets this repository's local `core.hooksPath` to `scripts/git-hooks` and does not change global Git config or other repositories. Once enabled, commits run path-scoped local gates before the commit is created, including Web tests/color/asset guards, Mobile style/route guards, Python `ruff`, security audits, Desktop static checks, and shared package tests when matching files are staged. Git does not automatically enable tracked hook files after clone or pull, so developers who want this pre-commit guard should run the install command once per clone.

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

## Self-host Docker

The current Self-host runtime targets one Linux Docker Compose host. App
Releases use a small manifest plus versioned App/Gateway images; images can be
loaded from one locally transferred archive or pulled from a registry.
Install the host Runtime, configure the environment, and apply a Release:

```bash
sudo bash ./deploy/self-host/install-runtime.sh ./deploy/self-host
cp ./deploy/self-host/.env.example lumora.env
# Configure secrets and absolute protected-data paths in lumora.env.
sudo lumora install <release-manifest.json> \
  --image-archive <images.tar.gz> \
  --env-file ./lumora.env
sudo lumora status
```

Updates, verified backups, rollback, restore, and Compose access all go through
the installed `lumora` CLI. See `deploy/self-host/README.md` for the operator
guide and `docs/playbooks/offline-image-deploy.md` for release transfer details.

## Content OCR

Content OCR powers image-backed reading surfaces such as Comic current-page OCR. The standard Docker runtime defaults OCR to disabled because PaddleOCR-VL dependencies are optional and heavy.

User-facing provider choices:

- `CONTENT_OCR_PROVIDER=local`: private local PaddleOCR-VL 1.6. Requires local PaddleOCR/PaddlePaddle dependencies.
- `CONTENT_OCR_PROVIDER=official_api`: remote PaddleOCR Official API. Requires `BAIDU_AISTUDIO_ACCESS_TOKEN`; current page images are sent to the provider.
- `CONTENT_OCR_PROVIDER=disabled`: OCR is off.

CPU local OCR for source/server installs:

```bash
uv sync --extra content-ocr-local-cpu
```

Self-host App Releases use the standard image. Configure remote OCR in the
operator environment before installation:

```env
CONTENT_OCR_PROVIDER=official_api
BAIDU_AISTUDIO_ACCESS_TOKEN=<token>
```

Official Self-host images do not contain local PaddleOCR dependencies. Use
`official_api`, leave OCR disabled, or operate a source-based backend with the
appropriate CPU/GPU dependencies. Do not install PaddleOCR manually inside a
running container.

NVIDIA GPU local OCR is hardware/CUDA-specific and should be installed manually. CUDA 12.6 example:

```bash
uv sync
uv pip install paddlepaddle-gpu==3.2.1 -i https://www.paddlepaddle.org.cn/packages/stable/cu126/
uv pip install -U "paddleocr[doc-parser]>=3.6.0"
```

Do not install both `paddlepaddle` and `paddlepaddle-gpu` in the same environment. For CUDA versions other than 12.6, Apple Silicon, AMD GPU, Intel Arc, or other hardware, follow PaddleOCR-VL's official hardware guide before setting `CONTENT_OCR_PROVIDER=local`.

Packaged desktop apps do not bundle PaddleOCR-VL in the standard sidecar backend. Use `official_api`, leave OCR disabled, or connect desktop to an external/managed backend where PaddleOCR is installed.

Advanced self-hosted deployments may use the PaddleOCR CLI or a user-managed vLLM/Docker service, but vLLM only accelerates the VLM recognition stage. The PaddleOCR client still needs PaddleOCR/PaddlePaddle for layout analysis.

More details: `docs/playbooks/content-ocr-runtime.md`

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
pnpm --filter @lumoralingo/desktop sandbox:doctor
```

The stable Linux desktop artifact is a verified `.deb`; build/install and
AppArmor guidance lives in `apps/desktop/README.md` and
`docs/playbooks/desktop-runtime-release.md`.

When backend OpenAPI models change, run `pnpm gen:types` to regenerate frontend API types.

## Content and Local Resources

Dictionary resources remain under `resources/dictionaries/`. Learning content uses one root configured by `CONTENT_ROOT`; when that override is empty or absent, it defaults to `<USER_HOME>/content` (`~/.lumoralingo/content` with both settings unset).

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

- `docs/README.md`
- `docs/playbooks/`
- `docs/guides/`
- `docs/plans/`

## License

Unless otherwise noted, LumoraLingo's original source code is licensed under
the GNU Affero General Public License v3.0 only (`AGPL-3.0-only`). See
[`LICENSE`](LICENSE).

A separate commercial license may be available from the copyright holder.
Third-party dependencies, models, data, fonts, and other bundled resources
remain subject to their own licenses and are not relicensed by this
repository's AGPL license.

## Notes

- The repository is a monorepo managed with pnpm workspaces and Turborepo.
- The backend uses FastAPI, SQLAlchemy async sessions, PostgreSQL, and Alembic migrations.
- The web client is a React 19 SPA, the mobile client uses Expo, and the desktop client uses Electron.
- Some integration tests and runtime features require external provider credentials to be present in `.env`.
