# Developer Onboarding

## Setup

Install the Node.js and pnpm versions specified in [`package.json`](../../package.json), Python 3.13 or newer, `uv`, and PostgreSQL. From the root of your checkout, install the dependencies:

```bash
pnpm install
uv sync
```

Create a local PostgreSQL database. If `.env` doesn't exist, copy [`.env.example`](../../.env.example) to `.env`. Set `DATABASE_URL` to your database and `SECRET_KEY` to a random secret. Add provider keys only for the features you use; see [Environment configuration](../playbooks/environment-configuration.md#minimum-local-setup).

Apply the migrations, then start the API and web app:

```bash
uv run alembic upgrade head
pnpm turbo dev --filter=@noquitlingo/backend --filter=@noquitlingo/web
```

Open the URL printed by Vite (normally `http://localhost:5173`). On Windows, `./scripts/dev.ps1` starts just the backend; use `./scripts/dev.ps1 -Https` for HTTPS.

Electron 42+ leaves its platform runtime for the first desktop launch. The
desktop preflight downloads or repairs the pinned runtime through Electron's
documented `install-electron` bin; no separate setup command is required.

## Workspace Boundaries

- `app/`: FastAPI backend.
- `apps/web/`: Vite React client.
- `apps/mobile/`: Expo React Native client.
- `apps/desktop/`: Electron shell.
- `packages/api/`: shared API client and generated types.
- `packages/shared/`: cross-platform view-model hooks and utilities.
- `packages/store/`: shared Zustand state.
- `packages/ui-tokens/`: design-token source and generated consumers.

## Common Commands

To enable the optional pre-commit checks, run `pnpm hooks:install` once per clone. See [Post-change verification](../playbooks/post-change-verification.md#choose-the-verification-layer) for which checks to run before handing off a change.

```powershell
pnpm turbo dev
pnpm turbo dev --filter=@noquitlingo/web
pnpm turbo dev --filter=@noquitlingo/backend
pnpm --filter @noquitlingo/mobile dev
pnpm dev:desktop
pnpm test:ci
uv run pytest tests --ignore=tests/e2e -m "not external and not manual" -n auto --maxprocesses=4 --dist=loadfile
```

## Unsigned iOS releases

Run [iOS Release](../../.github/workflows/ios-release.yml) manually to rehearse a
Release build for physical iPhones and iPads. The seven-day Actions artifact
contains the unsigned IPA and its SHA-256 checksum. Manual runs do not publish.

To publish, merge the mobile version in `apps/mobile/app.json` and its matching
`ios` entry in [release notes](../../packages/shared/src/releaseNotes/releases.json)
into the default branch. Push a **new** `ios-vX.Y.Z` tag at that commit. Let the
workflow create the GitHub Release; do not create it first in the GitHub UI.
It publishes only the IPA and checksum, without changing the latest release,
Android or Windows updates, TestFlight, or the App Store.

Verify the download with `shasum -a 256 -c noquitlingo-ios-vX.Y.Z-unsigned.ipa.sha256`
before signing. The IPA is **not directly installable**. Sign embedded code and
`NoQuitLingoLookup.appex` before the containing app. Both targets need compatible
profiles for the shared App Group; the app also uses Sign in with Apple. A
personal signing profile may not support these capabilities.

## Documentation Map

- [Documentation index](../README.md)
- [Backend testing](../playbooks/backend-testing.md)
- [Desktop development and builds](../../apps/desktop/README.md)
- [Regenerating API types](../playbooks/api-client.md#generated-openapi-types)
- [Frontend and mobile testing](../playbooks/frontend-mobile-testing.md)
- [Shared hooks](../playbooks/shared-hooks-view-model.md)
- [Design tokens](../playbooks/design-tokens-best-practices.md)
