# Multi-Account Backend Binding Design

## Context

Desktop users need to log in with different accounts that may belong to different backend origins (local backend vs remote backend). The current web auth stack uses one global backend override and one global token store, which causes account/environment coupling and accidental routing mismatch.

## Goals

- Support multiple saved accounts on the home/login entry.
- Bind each account to its own backend origin.
- Switch account in one action (account + backend + token).
- Keep backend unchanged.
- Keep only one active account at a time.

## Non-Goals

- No simultaneous multi-backend data aggregation in one screen.
- No backend schema/API changes.
- No cross-account sync/migration in this phase.

## Chosen Approach (Option 1)

Persist account records in frontend local storage. Each record carries backend origin and auth token state. Runtime API routing always derives from the active account record (not from a global override toggle).

## Data Model

`AccountProfile` (local persistence):

- `id: string`
- `email: string`
- `label?: string`
- `backendBaseUrl: string` (normalized origin)
- `status: "active" | "reauth_required" | "unreachable"`
- `lastUsedAt: string`
- `createdAt: string`

`AccountTokenState` (local persistence, per account id):

- `accessToken: string`
- `tokenExpiry: number`

`AccountSessionState` (memory):

- `activeAccountId: string | null`
- `switchState: "idle" | "switching" | "error"`
- `generation: number` (request response staleness guard)

## Routing and Auth Rules

1. Any API/WS URL resolution reads backend origin from active account.
2. Any auth header reads token from active account token map.
3. Switching account atomically updates: active account id, auth service base URL, token storage scope.
4. Global settings `backendOverrideEnabled/backendBaseUrl` become compatibility settings and are no longer source of truth during account-bound sessions.

## UX Changes

- Login page gets an account switcher area:
  - Add account (backend URL + login)
  - Saved account cards (email, backend badge, status)
  - Switch account
  - Re-authenticate account
  - Remove account
- Current active account visibly pinned/highlighted.

## Failure Handling

- Backend unreachable during switch: rollback to previous account; show error toast.
- 401/refresh failure: mark target account `reauth_required`; keep other accounts unaffected.
- Invalid URL on add/edit: reject before submit with inline validation.
- Concurrent switch clicks: ignore while `switchState === "switching"`.

## Security and Storage Notes

- Phase 1 stores account metadata and token state in localStorage (no backend changes).
- Token storage remains per-account isolated to prevent bleed between backends.
- Electron secure storage hardening can be added in follow-up without API changes.

## Test Strategy

- Unit tests for account store CRUD, active account switching, and rollback logic.
- Unit tests for backend URL resolution from active account.
- Unit tests for auth token scoping and refresh behavior by account id.
- Regression test: existing backend override behavior still works when no multi-account data exists.

## Rollout

1. Introduce account storage and context.
2. Wire auth/url resolver to active account.
3. Add login/account switcher UI.
4. Keep backward compatibility migration from existing `user_settings` + `access_token`.
