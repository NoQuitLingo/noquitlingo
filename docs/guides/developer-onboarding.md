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

## Desktop and mobile releases

Push a **new** tag on a commit merged into the default branch. Use the exact
source version and matching [release notes](../../packages/shared/src/releaseNotes/releases.json).

| Tag                                                           | Version source                           | One draft after all builds pass                                  |
| ------------------------------------------------------------- | ---------------------------------------- | ---------------------------------------------------------------- |
| [desktop-vX.Y.Z](../../.github/workflows/desktop-release.yml) | `apps/desktop/package.json`              | Windows EXE, Apple Silicon DMG (approval required) and Linux DEB |
| [mobile-vX.Y.Z](../../.github/workflows/mobile-release.yml)   | `expo.version` in `apps/mobile/app.json` | Signed Android APK and unsigned iPhone/iPad IPA                  |

Both mobile clients use the same numeric version. Include it once for each of
`android` and `ios` in the release notes; they can share an entry. The APK's
build number is assigned by Expo, not by the tag. Do not pre-create the
release. Check the draft and its checksums, then publish manually. Neither tag
activates an update or submits to an app store. See the [desktop guide](../../apps/desktop/README.md#signing-and-release-ci)
for signing and desktop preview tags.

On tag builds, GitHub attests the final EXE, DMG, DEB and unsigned IPA before
creating the draft. These provenance records are **public** even while the
release is a draft. The APK is built by Expo, not by the GitHub runner; the
workflow checks its source revision, signing certificate and package metadata.
Verify a download with `gh attestation verify FILE --repo NoQuitLingo/noquitlingo`
and check the expected workflow and tag. Provenance does not replace code signing.

To rehearse a single mobile build, run **Mobile Release** manually and choose
`android` (default branch only) or `ios`. Manual runs keep Actions artifacts
for seven days and create no release. Android rehearsals use the same signed
Expo profile and consume a version code.

### Unsigned iOS releases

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
