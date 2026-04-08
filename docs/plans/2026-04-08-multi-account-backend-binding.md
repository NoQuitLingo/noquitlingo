# Multi-Account Backend Binding Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add frontend-only multi-account login/switching where each account is bound to its own backend origin, with exactly one active account at runtime.

**Architecture:** Introduce a local account registry (metadata + per-account token state), then make API base URL and auth token resolution read from active account context. Keep backward compatibility by migrating legacy single-account settings on first load.

**Tech Stack:** React 19, TypeScript, Vitest, Vite, shared `@lumoralingo/api` AuthService singleton.

---

### Task 1: Account persistence and migration primitives

**Files:**

- Create: `apps/web/src/auth/accountProfiles.ts`
- Create: `apps/web/src/auth/accountProfiles.test.ts`

**Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import {
  createAccountProfile,
  migrateLegacySingleAccount,
  readAccountRegistry,
} from "./accountProfiles";

describe("accountProfiles", () => {
  it("creates and stores account profile with normalized origin", () => {
    // test localStorage write and normalized backend URL
  });

  it("migrates legacy access_token and backend settings once", () => {
    // seed legacy keys and assert account registry created
  });
});
```

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test -- src/auth/accountProfiles.test.ts`
Expected: FAIL with module/function-not-found errors.

**Step 3: Write minimal implementation**

```ts
export function createAccountProfile(
  input: CreateAccountInput,
): AccountProfile {
  // normalize backend origin, persist account list, return created profile
}

export function migrateLegacySingleAccount(
  storage = localStorage,
): AccountRegistry {
  // read user_settings/access_token/token_expiry and create one default profile if needed
}
```

**Step 4: Run test to verify it passes**

Run: `pnpm --filter @lumoralingo/web test -- src/auth/accountProfiles.test.ts`
Expected: PASS.

**Step 5: Commit**

```bash
git add apps/web/src/auth/accountProfiles.ts apps/web/src/auth/accountProfiles.test.ts
git commit -m "feat(web): add account profile storage and legacy migration"
```

### Task 2: Active account session state and switch guard

**Files:**

- Create: `apps/web/src/auth/accountSession.ts`
- Create: `apps/web/src/auth/accountSession.test.ts`

**Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import { switchActiveAccount } from "./accountSession";

describe("accountSession", () => {
  it("switches active account atomically", async () => {
    // assert state changes idle->switching->idle with new active id
  });

  it("rolls back when probe fails", async () => {
    // assert previous account remains active
  });
});
```

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test -- src/auth/accountSession.test.ts`
Expected: FAIL with missing exports.

**Step 3: Write minimal implementation**

```ts
export async function switchActiveAccount(
  params: SwitchParams,
): Promise<SwitchResult> {
  // lock switching, set next account in memory, run probe callback,
  // rollback on error, increment generation
}
```

**Step 4: Run test to verify it passes**

Run: `pnpm --filter @lumoralingo/web test -- src/auth/accountSession.test.ts`
Expected: PASS.

**Step 5: Commit**

```bash
git add apps/web/src/auth/accountSession.ts apps/web/src/auth/accountSession.test.ts
git commit -m "feat(web): add active account switching state machine"
```

### Task 3: Wire auth and backend resolver to active account

**Files:**

- Modify: `apps/web/src/api/auth.ts`
- Modify: `apps/web/src/utils/backendEndpoint.ts`
- Modify: `apps/web/src/main.tsx`
- Create: `apps/web/src/api/auth.multiAccount.test.ts`
- Modify: `apps/web/src/utils/__tests__/backendEndpoint.test.ts`

**Step 1: Write the failing test**

```ts
it("resolves auth base url from active account backend origin", () => {
  // seed account registry with active account
  // assert initializeAuthBaseUrlFromStorage points to account backend
});

it("resolves ws/api endpoints from active account when available", () => {
  // assert resolver ignores legacy override if active account exists
});
```

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test -- src/api/auth.multiAccount.test.ts src/utils/__tests__/backendEndpoint.test.ts`
Expected: FAIL, old resolver still tied to user_settings only.

**Step 3: Write minimal implementation**

```ts
export function getResolvedBackendOriginFromStorage(...) {
  // priority: active account backend > legacy override settings
}
```

```ts
export function resolveBackendOrigin(...) {
  // same priority in URL resolver path
}
```

**Step 4: Run test to verify it passes**

Run: `pnpm --filter @lumoralingo/web test -- src/api/auth.multiAccount.test.ts src/utils/__tests__/backendEndpoint.test.ts`
Expected: PASS.

**Step 5: Commit**

```bash
git add apps/web/src/api/auth.ts apps/web/src/utils/backendEndpoint.ts apps/web/src/main.tsx apps/web/src/api/auth.multiAccount.test.ts apps/web/src/utils/__tests__/backendEndpoint.test.ts
git commit -m "feat(web): route auth and endpoints by active account"
```

### Task 4: Auth context integration (login/logout/switch semantics)

**Files:**

- Modify: `apps/web/src/context/AuthContext.tsx`
- Modify: `apps/web/src/api/auth.ts`
- Create: `apps/web/src/context/AuthContext.multiAccount.test.tsx`

**Step 1: Write the failing test**

```tsx
it("login binds token to active account", async () => {
  // mock apiLogin/getCurrentUser and assert account-scoped token writes
});

it("logout clears only active account token", async () => {
  // ensure other saved accounts remain intact
});
```

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test -- src/context/AuthContext.multiAccount.test.tsx`
Expected: FAIL, current auth context assumes single global token.

**Step 3: Write minimal implementation**

```ts
const login = async (
  email: string,
  password: string,
  backendBaseUrl?: string,
) => {
  // ensure/create profile, set active profile, call api login, persist scoped token
};

const logout = async () => {
  // clear token only for active account and keep account metadata
};
```

**Step 4: Run test to verify it passes**

Run: `pnpm --filter @lumoralingo/web test -- src/context/AuthContext.multiAccount.test.tsx`
Expected: PASS.

**Step 5: Commit**

```bash
git add apps/web/src/context/AuthContext.tsx apps/web/src/api/auth.ts apps/web/src/context/AuthContext.multiAccount.test.tsx
git commit -m "feat(web): scope auth session to active account"
```

### Task 5: Login page account manager UI

**Files:**

- Modify: `apps/web/src/views/auth/LoginPage.tsx`
- Create: `apps/web/src/views/auth/LoginPage.multiAccount.test.tsx`

**Step 1: Write the failing test**

```tsx
it("shows saved account cards and supports switching", async () => {
  // render page with seeded accounts and assert switch callback invoked
});

it("adds a new account with custom backend and logs in", async () => {
  // fill backend/email/password and assert account added
});
```

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test -- src/views/auth/LoginPage.multiAccount.test.tsx`
Expected: FAIL, UI lacks multi-account controls.

**Step 3: Write minimal implementation**

```tsx
// Add Saved Accounts panel
// Add actions: Switch / Re-auth / Remove
// Keep existing single login form as account add/login form
```

**Step 4: Run test to verify it passes**

Run: `pnpm --filter @lumoralingo/web test -- src/views/auth/LoginPage.multiAccount.test.tsx`
Expected: PASS.

**Step 5: Commit**

```bash
git add apps/web/src/views/auth/LoginPage.tsx apps/web/src/views/auth/LoginPage.multiAccount.test.tsx
git commit -m "feat(web): add multi-account manager on login page"
```

### Task 6: Regression and quality checks

**Files:**

- Modify: `apps/web/src/context/GlobalContext.tsx` (compatibility adjustments only if needed)
- Modify: `apps/web/src/views/SourceSubscriptionsView.tsx` (ensure active account backend still compatible with local visibility behavior)
- Modify: `docs/plans/2026-04-08-multi-account-backend-binding-design.md` (update if implementation differs)

**Step 1: Write the failing regression test(s)**

```ts
it("keeps legacy single-account flow working when no account registry exists", () => {
  // assert fallback to existing behavior
});
```

**Step 2: Run targeted tests to verify failures**

Run: `pnpm --filter @lumoralingo/web test -- src/utils/__tests__/backendEndpoint.test.ts src/views/sourceSubscriptions/localSourceVisibility.test.ts`
Expected: FAIL if compatibility behavior changed.

**Step 3: Implement minimal compatibility fixes**

```ts
// Preserve fallback logic and existing desktop-local visibility guard
```

**Step 4: Run full web verification**

Run: `pnpm --filter @lumoralingo/web test`
Expected: PASS.

Run: `pnpm --filter @lumoralingo/web typecheck`
Expected: PASS.

**Step 5: Commit**

```bash
git add apps/web/src/context/GlobalContext.tsx apps/web/src/views/SourceSubscriptionsView.tsx docs/plans/2026-04-08-multi-account-backend-binding-design.md
git commit -m "test(web): verify multi-account routing compatibility"
```
