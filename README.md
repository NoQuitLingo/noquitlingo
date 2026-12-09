# LumoraLingo

LumoraLingo helps you learn English with your own books, podcasts, and audiobooks. Look up words as you read, study sentences in context, and review what you've learned.

> LumoraLingo is in active development. Features, APIs, and storage formats may change.

## Installation

Run LumoraLingo on your own Linux server using prebuilt Docker images. You don't need to clone this repository or build anything. Already have a server address? [Connect to your server](#connect-to-your-server) instead.

### Run your own server

Start with a fresh Linux server with Docker Engine, Docker Compose 2.30 or newer, and a domain name or public IPv4 address your devices can reach.

**1. Download the installer.** From a writable directory on the server, download the [installer from GitHub](https://github.com/lumoralingo/lumoralingo/blob/self-host-downloads/install.sh):

```bash
curl --fail --output lumora-install.sh \
  https://raw.githubusercontent.com/lumoralingo/lumoralingo/refs/heads/self-host-downloads/install.sh
```

**2. Install the `lumora` command.** Once the download succeeds, you can inspect `lumora-install.sh` before running it from the same directory:

```bash
sudo bash lumora-install.sh
```

**3. Start LumoraLingo.** Run this on the same server and follow the HTTPS prompts:

```bash
sudo lumora install
```

For an automatic Let's Encrypt certificate, check the [Certbot and port 80 requirements](deploy/self-host/README.md#first-install). When asked for an HTTPS port, enter a free port or press Enter to let `lumora` choose one. Make sure your firewall allows that port.

When setup finishes, copy the full HTTPS address printed after `Server address:`, including any port.

### Connect to your server

Open the address in a browser on the phone or computer you want to use. On the LumoraLingo sign-in page, use an account on that server, or create one if registration is open.

To try your first book in the browser, open **Library → Books**. On an empty shelf, choose **Add a book** and select an EPUB. When the book is ready, open it from the shelf to start reading.

Prefer an installed app? Use the same address, without adding `/api`:

- **Desktop:** Choose **Connect to my server** during setup and paste the address. If the app can't connect, you can use the same address in your browser.
- **Android or iPhone:** Choose **Sign-in options → Self-hosted server**, paste the address, and tap **Save server** before signing in.

### Update your server

Run `sudo lumora update` on the server. It checks for a signed stable release and applies it if one is available.

See the server guide for [backups and rollback](deploy/self-host/README.md#rollback-backup-and-restore) or [manual and offline installs](deploy/self-host/README.md#manual-offline-and-unattended-installs).

## What you can do

- **Read:** Look up a word in an EPUB or study a difficult sentence in context. Your library can also hold PDFs and comics.
- **Listen:** Follow a podcast, replay a passage for listening practice, or resume an audiobook where you left off.
- **Practice:** Have a voice conversation or revisit words and sentences in spaced review.

## Develop from Source

To run the web app and API locally, use the Node.js and pnpm versions specified in [`package.json`](package.json), Python 3.13 or newer, `uv`, and PostgreSQL. From the root of your checkout, install the dependencies:

```bash
pnpm install
uv sync
```

Create a PostgreSQL database. If `.env` doesn't exist yet, copy [`.env.example`](.env.example) to `.env`. Set `DATABASE_URL` to your database and `SECRET_KEY` to a random secret. Then apply the migrations and start the API and web app:

```bash
uv run alembic upgrade head
pnpm turbo dev --filter=@lumoralingo/backend --filter=@lumoralingo/web
```

Open the local URL printed by Vite (normally `http://localhost:5173`). For other clients and the workspace layout, see [developer onboarding](docs/guides/developer-onboarding.md).

### Optional tools

- To build offline dictionary artifacts, install the build tools with `uv sync --extra dictionary-build`. Local dictionary assets live in `resources/dictionaries/`.
- For [local CPU text recognition](#content-ocr), use `uv sync --extra content-ocr-local-cpu`.
- To read local MOBI, AZW, or AZW3 books outside the standard Docker image, put Calibre's `ebook-convert` on the backend `PATH`.
- The first desktop launch downloads the pinned Electron runtime. Web, mobile, and backend-only installs don't need it.

Add provider keys only for the features you want to use. See `.env.example` for options such as:

- `DEEPSEEK_API_KEY`
- `GEMINI_API_KEY`
- `DEEPGRAM_API_KEY`
- `DASHSCOPE_API_KEY`
- `ELEVENLABS_API_KEY`

### Local Development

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

#### Local Git Hooks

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

- [Documentation index](docs/README.md)
- [Developer guides](docs/guides/) and [workspace layout](docs/guides/developer-onboarding.md#workspace-boundaries)
- [Operations and maintenance playbooks](docs/playbooks/)
- [Design plans](docs/plans/)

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
