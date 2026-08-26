# Developer Onboarding

## Setup

```powershell
pnpm install
uv sync
./scripts/dev.ps1
```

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

```powershell
pnpm turbo dev
pnpm turbo dev --filter=@lumoralingo/web
pnpm turbo dev --filter=@lumoralingo/backend
pnpm dev:desktop
pnpm test:ci
uv run pytest tests --ignore=tests/e2e -m "not external and not manual" -n auto --maxprocesses=4 --dist=loadfile
```

## Documentation Map

- [Documentation index](../README.md)
- [Backend testing](../playbooks/backend-testing.md)
- [Frontend and mobile testing](../playbooks/frontend-mobile-testing.md)
- [Shared hooks](../playbooks/shared-hooks-view-model.md)
- [Design tokens](../playbooks/design-tokens-best-practices.md)
