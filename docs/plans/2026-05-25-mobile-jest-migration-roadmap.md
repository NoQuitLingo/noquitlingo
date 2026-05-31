# Mobile Jest Migration Roadmap Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Gradually migrate `apps/mobile` from Vitest-first mobile tests to an official `jest-expo` path without breaking the existing required Vitest gate.

**Architecture:** Keep Vitest as the default required gate while Jest coverage grows in a separate, explicit subset. Add Jest tests with `*.jest.test.{ts,tsx}`, keep spike experiments isolated, and only add Jest to CI after the formal subset is stable and no longer depends on spike-only coverage.

**Tech Stack:** Expo SDK 55, React Native 0.83, React 19.2, `jest-expo`, `@testing-library/react-native`, Vitest, pnpm workspaces, GitHub Actions.

---

## Current Context

- `apps/mobile` has a formal Jest runner in `apps/mobile/jest.config.cjs`.
- `apps/mobile` has a narrowed spike runner in `apps/mobile/jest.spike.config.cjs`.
- `pnpm --filter @lumoralingo/mobile test` still runs Vitest and remains a required CI gate.
- `pnpm --filter @lumoralingo/mobile run test:jest` is now a required CI gate after mobile Vitest and only runs `src/**/*.jest.test.{ts,tsx}`.
- `pnpm --filter @lumoralingo/mobile run test:jest-spike` runs only `apps/mobile/jest-spike/**/*.test.{ts,tsx}`.
- Current formal Jest subset has 12 source test files and 77 tests, including route/helper coverage, `NavCards`, `PlayerBar`, `ReadingLookupSheet`, and `PodcastSeekBar`.
- Current mobile Vitest gate has 118 files and 625 tests after retiring route/helper duplicates, RNTL duplicates, and the old `PodcastSeekBar` renderer test.
- Retired duplicate Vitest coverage: `routes.test.ts`, `routeFiles.test.ts`, `mobileRouteMapper.test.ts`, `NavCards.test.tsx`, `PlayerBar.test.tsx`, and `ReadingLookupSheet.test.tsx`.
- Migrated one legacy renderer candidate to Jest RNTL: `PodcastSeekBar.jest.test.tsx` replaced `PodcastSeekBar.test.tsx`.
- Existing policy is in `docs/playbooks/frontend-mobile-testing.md`.
- Do not use git worktrees unless the user explicitly asks. This plan should be executed in the current workspace under the repo's `AGENTS.md` constraint.

## Completion Result 2026-05-31

- Formal mobile Jest now owns migrated user-facing React Native UI and route behavior with 29 source test files under `apps/mobile/src/**/*.jest.test.{ts,tsx}`.
- Mobile Vitest remains required for pure logic, scripts, guardrails, and explicit adapter-contract tests; the latest full mobile Vitest run passed 101 files and 530 tests.
- Legacy mobile source usage of `react-test-renderer`, `renderWithAct`, and renderer-warning suppression helpers was removed from `apps/mobile/src`; `apps/mobile/src/test/render.tsx` was deleted.
- The direct `react-test-renderer` dependency is deliberately retained for `@testing-library/react-native` peer resolution and `jest-expo` tooling, not for app source-test imports.
- The stable legacy `books/[filename]` redirect spike was promoted to `apps/mobile/src/navigation/appRoutes.jest.test.tsx`; `test:jest-spike` remains opt-in for remaining experimental route/runtime coverage.

## Guardrails

- Keep `apps/mobile/package.json` `test` mapped to `vitest run src scripts` until a later explicit cutover.
- Keep existing Vitest files in place until equivalent Jest coverage is stable and required, then remove duplicates in small commits.
- Use `*.jest.test.{ts,tsx}` for formal Jest migration candidates.
- Do not add new direct `react-test-renderer` behavior coverage.
- Do not mount `apps/mobile/app/_layout.tsx` or the full Expo Router tree for route smoke coverage.
- Keep Maestro out of required PR gates until CI has stable native build and device provisioning.
- Keep mocks local unless at least two tests need the same stable runtime boundary.

## Phase Overview

1. Stabilize Jest runner boundaries.
2. Port low-risk pure route/helper tests to formal Jest.
3. Port a small set of RNTL component tests to formal Jest.
4. Add formal Jest to CI as an additional gate only after Phase 2 and Phase 3 are stable.
5. Retire duplicated Vitest coverage once Jest is required.
6. Reduce legacy `react-test-renderer` coverage with RNTL replacements.
7. Keep Expo Router real-route tests as targeted spike/formal tests, never full app layout smoke.
8. Leave Maestro as manual/nightly until native CI exists.

---

### Task 1: Stabilize Jest Runner Boundaries

**Files:**
- Modify: `apps/mobile/jest.config.cjs`
- Modify: `apps/mobile/jest.spike.config.cjs`
- Modify: `apps/mobile/package.json`
- Modify: `docs/playbooks/frontend-mobile-testing.md`
- Modify: `docs/plans/2026-05-25-mobile-jest-spike-design.md`

**Reason:** Formal `test:jest` should be safe to promote to CI later. Spike tests are useful but should not silently become required when running the formal Jest subset.

**Step 1: Narrow formal Jest test matching**

Change `apps/mobile/jest.config.cjs` so it only matches formal source tests:

```js
module.exports = {
  preset: "jest-expo",
  rootDir: ".",
  setupFilesAfterEnv: ["<rootDir>/src/test/jestSetup.ts"],
  testMatch: ["<rootDir>/src/**/*.jest.test.ts?(x)"],
  moduleNameMapper: {
    "^@lumoralingo/api/(.*)$": "<rootDir>/../../packages/api/src/$1",
    "^@lumoralingo/shared/(.*)$": "<rootDir>/../../packages/shared/src/$1",
    "^@lumoralingo/store/(.*)$": "<rootDir>/../../packages/store/src/$1",
    "^@lumoralingo/ui-tokens/generated/(.*)$":
      "<rootDir>/../../packages/ui-tokens/generated/$1",
    "^@lumoralingo/ui-tokens$":
      "<rootDir>/../../packages/ui-tokens/generated/js/index.js",
  },
};
```

**Step 2: Keep spike config explicit**

Keep `apps/mobile/jest.spike.config.cjs` as:

```js
module.exports = {
  ...require("./jest.config.cjs"),
  testMatch: ["<rootDir>/jest-spike/**/*.test.ts?(x)"],
};
```

**Step 3: Do not add CI yet**

Leave `apps/mobile/package.json` scripts as-is unless a combined local script is useful. If adding one, prefer:

```json
"test:jest:all": "pnpm run test:jest && pnpm run test:jest-spike"
```

Do not replace `test`, and do not add Jest to root `test:ci` in this task.

**Step 4: Update docs**

Update `docs/playbooks/frontend-mobile-testing.md` to say:

- `test:jest` is the formal migration subset.
- `test:jest-spike` is opt-in experimental route/runtime coverage.
- `test:jest` no longer includes `jest-spike` unless an explicit combined command is added.

Update `docs/plans/2026-05-25-mobile-jest-spike-design.md` with the boundary decision.

**Step 5: Verify**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest -- --listTests
pnpm --filter @lumoralingo/mobile run test:jest
pnpm --filter @lumoralingo/mobile run test:jest-spike
pnpm --filter @lumoralingo/mobile test
```

Expected:

- The `--listTests` output includes formal `apps/mobile/src/**/*.jest.test.*` files and does not include any `apps/mobile/jest-spike/*` file. A passing command alone is not enough because spike tests may also pass.
- `test:jest` runs only formal `src/**/*.jest.test.*` tests.
- `test:jest-spike` still passes.
- Vitest default still passes.

**Step 6: Commit**

```powershell
git add -- apps/mobile/jest.config.cjs apps/mobile/jest.spike.config.cjs apps/mobile/package.json docs/playbooks/frontend-mobile-testing.md docs/plans/2026-05-25-mobile-jest-spike-design.md
git commit -m "test: separate mobile jest spike runner"
```

---

### Task 2: Port Route And Mapping Contracts To Formal Jest

**Files:**
- Create: `apps/mobile/src/utils/mobileRouteMapper.jest.test.ts`
- Create: `apps/mobile/src/navigation/routeFiles.jest.test.ts`
- Modify: `apps/mobile/src/navigation/routes.jest.test.ts`
- Existing reference: `apps/mobile/src/utils/mobileRouteMapper.test.ts`
- Existing reference: `apps/mobile/src/navigation/routeFiles.test.ts`
- Existing reference: `apps/mobile/src/navigation/routes.test.ts`

**Reason:** Route helpers and route-file contracts are low-risk Jest candidates because they are pure or filesystem-based and do not need native runtime mocks.

**Step 1: Add Jest route mapper coverage**

Create `apps/mobile/src/utils/mobileRouteMapper.jest.test.ts`:

```ts
import { mapBackendRouteToMobile } from "./mobileRouteMapper";

describe("mapBackendRouteToMobile under Jest", () => {
  it("maps backend reading source routes to native dynamic reading routes", () => {
    expect(mapBackendRouteToMobile("/reading?source_id=source id")).toBe(
      "/reading/source%20id",
    );
  });

  it("maps backend comic routes to native mobile comic routes", () => {
    expect(mapBackendRouteToMobile("/comic")).toBe("/comic");
    expect(mapBackendRouteToMobile("/comic/comic%20id?from=continue")).toBe(
      "/comic/comic%20id?from=continue",
    );
  });

  it("keeps unified player backend routes on native dynamic player routes", () => {
    expect(mapBackendRouteToMobile("/player/podcast/episode id")).toBe(
      "/player/podcast/episode%20id",
    );
    expect(mapBackendRouteToMobile("/player/audiobook/book id?mode=casual")).toBe(
      "/player/audiobook/book%20id",
    );
  });

  it("marks podcast continue routes so the player waits for fresh progress", () => {
    expect(mapBackendRouteToMobile("/podcast/feed/7?resume_episode=42")).toBe(
      "/podcast/player?episodeId=42&resume=1",
    );
  });
});
```

**Step 2: Add Jest route-file contract coverage**

Create `apps/mobile/src/navigation/routeFiles.jest.test.ts`:

```ts
import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { mapBackendRouteToMobile } from "../utils/mobileRouteMapper";
import { mobileRoutes } from "./routes";

const appDir = resolve(process.cwd(), "app");

const routeFileExists = (relativePath: string) =>
  existsSync(resolve(appDir, relativePath));

describe("mobile Expo route file contracts under Jest", () => {
  it.each([
    {
      name: "reading source detail",
      route: mapBackendRouteToMobile("/reading?source_id=source id"),
      routePattern: /^\/reading\/[^/]+$/,
      routeFile: "reading/[id].tsx",
    },
    {
      name: "podcast feed detail",
      route: mobileRoutes.podcastFeed("feed id"),
      routePattern: /^\/podcast\/[^/]+$/,
      routeFile: "podcast/[id].tsx",
    },
    {
      name: "unified podcast player",
      route: mobileRoutes.unifiedPlayer("podcast", "episode id"),
      routePattern: /^\/player\/podcast\/[^/]+$/,
      routeFile: "player/[sourceType]/[contentId].tsx",
    },
    {
      name: "unified audiobook player",
      route: mobileRoutes.unifiedPlayer("audiobook", "book id"),
      routePattern: /^\/player\/audiobook\/[^/]+$/,
      routeFile: "player/[sourceType]/[contentId].tsx",
    },
    {
      name: "comic reader",
      route: mobileRoutes.comicReader("comic id"),
      routePattern: /^\/comic\/[^/]+$/,
      routeFile: "comic/[itemId].tsx",
    },
    {
      name: "podcast review session",
      route: "/review/podcast/44",
      routePattern: /^\/review\/podcast\/[^/]+$/,
      routeFile: "review/podcast/[itemId].tsx",
    },
  ])(
    "keeps $name backed by an app route file",
    ({ route, routePattern, routeFile }) => {
      expect(route).toMatch(routePattern);
      expect(routeFileExists(routeFile)).toBe(true);
    },
  );
});
```

**Step 3: Expand existing route helper Jest coverage**

Replace `apps/mobile/src/navigation/routes.jest.test.ts` with full parity for `apps/mobile/src/navigation/routes.test.ts`, not just the existing single `unifiedPlayer` assertion:

```ts
import {
  getPodcastPlayerCollapseFallback,
  mobileRoutes,
  shouldHideGlobalPlayerBar,
} from "./routes";
import {
  getMobileAuthGuardRedirect,
  getMobileLoginSuccessRedirect,
} from "./authGuard";

describe("mobile podcast routes under Jest", () => {
  it("builds native visual reading routes", () => {
    expect(mobileRoutes.visualReadingLibrary()).toBe("/comic");
    expect(mobileRoutes.comicReader("comic id")).toBe("/comic/comic%20id");
  });

  it("builds dynamic content routes with encoded path segments", () => {
    expect(mobileRoutes.studyDetail("reading/source 1")).toBe(
      "/study/reading%2Fsource%201",
    );
    expect(mobileRoutes.podcastFeed("feed id")).toBe("/podcast/feed%20id");
    expect(mobileRoutes.unifiedPlayer("podcast", "episode id")).toBe(
      "/player/podcast/episode%20id",
    );
    expect(mobileRoutes.unifiedPlayer("audiobook", "book id")).toBe(
      "/player/audiobook/book%20id",
    );
  });

  it("opens nav podcast sources inside the tab navigator", () => {
    expect(mobileRoutes.podcastFromNavSource()).toBe(
      "/(tabs)/podcast?from=nav&collection=podcast",
    );
  });

  it("keeps a deterministic return target for the full-screen player", () => {
    expect(mobileRoutes.podcastPlayer(42, "/podcast/7")).toEqual({
      pathname: "/podcast/player",
      params: {
        episodeId: "42",
        returnTo: "/podcast/7",
      },
    });
  });

  it("does not expose the legacy native podcast intensive route", () => {
    expect("podcastIntensive" in mobileRoutes).toBe(false);
  });

  it("hides the global mini player on unified player routes", () => {
    expect(shouldHideGlobalPlayerBar("/player/podcast/42")).toBe(true);
    expect(shouldHideGlobalPlayerBar("/player/audiobook/book-1")).toBe(true);
    expect(shouldHideGlobalPlayerBar("/comic/book-1")).toBe(true);
  });

  it("falls back to the podcast root when collapse has no reliable history", () => {
    expect(getPodcastPlayerCollapseFallback()).toBe("/podcast");
    expect(getPodcastPlayerCollapseFallback("/podcast/player")).toBe(
      "/podcast",
    );
    expect(getPodcastPlayerCollapseFallback("/podcast/7")).toBe("/podcast/7");
  });
});

describe("mobile auth guard under Jest", () => {
  it("builds a stable add-account route without query timing", () => {
    expect(mobileRoutes.authAddAccount()).toBe("/auth/add-account");
  });

  it("redirects signed-in users away from normal auth routes", () => {
    expect(
      getMobileAuthGuardRedirect({
        hasUser: true,
        segments: ["auth", "login"],
      }),
    ).toBe(mobileRoutes.tabHome());
  });

  it("keeps signed-in users on the add-account login route", () => {
    expect(
      getMobileAuthGuardRedirect({
        hasUser: true,
        segments: ["auth", "login"],
        mode: "add-account",
      }),
    ).toBeNull();
  });

  it("keeps signed-in users on the dedicated add-account route", () => {
    expect(
      getMobileAuthGuardRedirect({
        hasUser: true,
        segments: ["auth", "add-account"],
      }),
    ).toBeNull();
  });

  it("sends successful add-account logins back to Settings", () => {
    expect(getMobileLoginSuccessRedirect({ mode: "add-account" })).toBe(
      mobileRoutes.tabSettings(),
    );
    expect(getMobileLoginSuccessRedirect({ mode: undefined })).toBeNull();
  });
});
```

**Step 4: Verify focused Jest files**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest -- --runTestsByPath src/utils/mobileRouteMapper.jest.test.ts src/navigation/routeFiles.jest.test.ts src/navigation/routes.jest.test.ts
```

Expected: all route and mapping Jest tests pass.

**Step 5: Verify full mobile test gates**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest
pnpm --filter @lumoralingo/mobile test
pnpm --filter @lumoralingo/mobile typecheck
```

Expected: all pass.

**Step 6: Commit**

```powershell
git add -- apps/mobile/src/utils/mobileRouteMapper.jest.test.ts apps/mobile/src/navigation/routeFiles.jest.test.ts apps/mobile/src/navigation/routes.jest.test.ts
git commit -m "test: port mobile route contracts to jest"
```

---

### Task 3: Port Low-Mock Pure Helper Tests To Formal Jest

**Files:**
- Candidate create: `apps/mobile/src/utils/navHelpers.jest.test.ts`
- Candidate create: `apps/mobile/src/features/podcast/playerControls.jest.test.ts`
- Candidate create: `apps/mobile/src/features/podcast/podcastHomeHelpers.jest.test.ts`
- Candidate create: `apps/mobile/src/features/visual-reading/comicReaderState.jest.test.ts`
- Candidate create: `apps/mobile/src/features/nav/continueDisplay.jest.test.ts`
- Existing references: same paths without `.jest` suffix.

**Reason:** These tests should exercise pure data transformation or small helper contracts before moving higher-mock service tests.

**Step 1: Start with one low-mock file**

Use `apps/mobile/src/utils/navHelpers.test.ts` as the first candidate because it only mocks `../lib/platform-init`.

Create `apps/mobile/src/utils/navHelpers.jest.test.ts`:

```ts
jest.mock("../lib/platform-init", () => ({
  getApiBaseUrl: () => "https://api.test",
}));

import { isProtectedAssetUrl } from "./navHelpers";

describe("isProtectedAssetUrl under Jest", () => {
  it("treats content assets and cover asset thumbnails as protected", () => {
    expect(isProtectedAssetUrl("https://api.test/api/content/asset?path=cover")).toBe(
      true,
    );
    expect(
      isProtectedAssetUrl(
        "https://api.test/api/content/cover-asset?cover_id=abc&variant=thumb&v=v1",
      ),
    ).toBe(true);
  });

  it("does not mark public podcast artwork routes as protected", () => {
    expect(
      isProtectedAssetUrl(
        "https://api.test/api/podcast/feed/1/artwork?variant=thumb",
      ),
    ).toBe(false);
    expect(isProtectedAssetUrl("https://cdn.example.com/artwork.jpg")).toBe(false);
  });
});
```

**Step 2: Verify focused Jest file**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest -- --runTestsByPath src/utils/navHelpers.jest.test.ts
```

Expected: pass.

**Step 3: Port one candidate at a time**

For each candidate, copy behavior from the Vitest file and convert only the runner API:

- Remove `import { describe, expect, it, vi } from "vitest"`.
- Replace `vi.fn()` with `jest.fn()`.
- Replace `vi.mock()` with `jest.mock()`.
- Replace `vi.mocked(value)` with `jest.mocked(value)`.
- Replace `vi.spyOn()` with `jest.spyOn()`.
- Keep local mocks local.

Do not port high-mock service tests such as `AudioService.test.ts` in this task.

**Step 4: Verify after each file**

Run a focused command first:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest -- --runTestsByPath <path-to-new-jest-test>
```

Then run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest
pnpm --filter @lumoralingo/mobile test
```

Expected: both pass.

**Step 5: Commit each small batch**

```powershell
git add -- <new-jest-test-files>
git commit -m "test: port mobile helper tests to jest"
```

---

### Task 3A: Complete Existing NavCards Jest Parity

**Files:**
- Modify: `apps/mobile/src/components/nav/NavCards.jest.test.tsx`
- Existing reference: `apps/mobile/src/components/nav/NavCards.test.tsx`

**Reason:** The existing Jest file covers one-source rendering and failed badges, but the Vitest file also protects the empty-source regression where `MiniCoverStack` must not synthesize fallback covers. Do not delete the Vitest duplicate until this case exists in Jest.

**Step 1: Add the missing empty-source assertion**

Add this test to `apps/mobile/src/components/nav/NavCards.jest.test.tsx`:

```tsx
it("does not synthesize collection fallback covers when there are no sources", () => {
  render(<MiniCoverStack sources={[]} />);

  expect(screen.queryByText("VR")).toBeNull();
});
```

**Step 2: Verify focused Jest file**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest -- --runTestsByPath src/components/nav/NavCards.jest.test.tsx
```

Expected: the empty-source, one-source, and failed-badge cases all pass under Jest.

**Step 3: Verify full gates**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest
pnpm --filter @lumoralingo/mobile test
pnpm --filter @lumoralingo/mobile typecheck
```

Expected: all pass.

**Step 4: Commit**

```powershell
git add -- apps/mobile/src/components/nav/NavCards.jest.test.tsx
git commit -m "test: complete nav cards jest parity"
```

---

### Task 4: Port PlayerBar To Formal Jest RNTL

**Files:**
- Create: `apps/mobile/src/components/PlayerBar.jest.test.tsx`
- Existing reference: `apps/mobile/src/components/PlayerBar.test.tsx`
- Maybe modify: `apps/mobile/src/test/jestSetup.ts` only if a reusable mock is required by at least two Jest tests.

**Reason:** `PlayerBar` is a small user-visible RNTL test with store interaction, local router mock, and local audio service mock. It is a good first real behavior migration after presentational `NavCards`.

**Step 1: Create Jest version**

Create `apps/mobile/src/components/PlayerBar.jest.test.tsx` by copying the Vitest test and converting runner APIs:

```tsx
import React from "react";
import { ActivityIndicator } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { usePodcastStore } from "@lumoralingo/store";

const mockRouter = {
  push: jest.fn(),
};

const mockAudioService = {
  pause: jest.fn(),
  resume: jest.fn(),
  unload: jest.fn(),
};

jest.mock("expo-router", () => ({
  usePathname: () => "/podcast/1",
  useRouter: () => mockRouter,
}));

jest.mock("lucide-react-native", () => ({
  Music: "Music",
  Pause: "Pause",
  Play: "Play",
  X: "X",
}));

jest.mock("../services/AudioService", () => ({
  audioService: mockAudioService,
}));

import PlayerBar from "./PlayerBar";

describe("PlayerBar podcast loading state under Jest", () => {
  beforeEach(() => {
    act(() => {
      const store = usePodcastStore.getState();
      store.reset();
      store.setBuffering(false);
      store.setEpisode({
        id: 42,
        title: "Episode under test",
        audio_url: "https://example.com/audio.mp3",
        duration_seconds: 600,
      } as any);
      store.setIsPlaying(false);
      store.setBuffering(true);
    });
    mockRouter.push.mockClear();
    mockAudioService.pause.mockClear();
    mockAudioService.resume.mockClear();
    mockAudioService.unload.mockClear();
  });

  it("shows loading instead of paused while the current episode is buffering", () => {
    const view = render(<PlayerBar />);

    expect(screen.getByText(/Loading/)).toBeTruthy();
    expect(
      screen.getByLabelText("Pause podcast").props.accessibilityState,
    ).toMatchObject({
      busy: true,
    });
    expect(view.UNSAFE_getByType(ActivityIndicator)).toBeTruthy();
  });
});
```

After the first test passes, add the remaining three cases from `PlayerBar.test.tsx`.

**Step 2: Verify focused Jest file**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest -- --runTestsByPath src/components/PlayerBar.jest.test.tsx
```

Expected: pass. Keep mock objects named with the `mock*` prefix when they are referenced from `jest.mock` factories; Jest's hoist transform rejects arbitrary out-of-scope factory references.

**Step 3: Verify full mobile gates**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest
pnpm --filter @lumoralingo/mobile test
pnpm --filter @lumoralingo/mobile typecheck
```

Expected: all pass.

**Step 4: Commit**

```powershell
git add -- apps/mobile/src/components/PlayerBar.jest.test.tsx apps/mobile/src/test/jestSetup.ts
git commit -m "test: port player bar behavior to jest"
```

Only include `jestSetup.ts` if it actually changed.

---

### Task 5: Port Reading Lookup Sheet To Formal Jest RNTL

**Files:**
- Create: `apps/mobile/src/features/reading/native/ReadingLookupSheet.jest.test.tsx`
- Existing reference: `apps/mobile/src/features/reading/native/ReadingLookupSheet.test.tsx`

**Reason:** This test already uses RNTL and mostly asserts visible output plus a few native responder details. It is a good second RNTL migration candidate.

**Step 1: Copy the test and convert runner APIs**

Create `ReadingLookupSheet.jest.test.tsx` from the existing file:

- Replace `import React, { act } from "react"` with the same import.
- Replace `@testing-library/react-native/pure` with `@testing-library/react-native`.
- Remove `import { describe, expect, it, vi } from "vitest"`.
- Replace every `vi.fn()` with `jest.fn()`.

**Step 2: Verify focused Jest file**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest -- --runTestsByPath src/features/reading/native/ReadingLookupSheet.jest.test.tsx
```

Expected: pass.

**Step 3: Keep structural assertions narrow**

If `UNSAFE_getByType(ScrollView)` becomes brittle under `jest-expo`, keep it only if the bounded scroll contract is still important. Otherwise prefer user-visible behavior and `testID` assertions.

**Step 4: Verify full gates**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest
pnpm --filter @lumoralingo/mobile test
pnpm --filter @lumoralingo/mobile typecheck
```

Expected: all pass.

**Step 5: Commit**

```powershell
git add -- apps/mobile/src/features/reading/native/ReadingLookupSheet.jest.test.tsx
git commit -m "test: port reading lookup sheet to jest"
```

---

### Task 6: Add Formal Jest To CI As An Additional Gate

**Files:**
- Modify: `package.json`
- Modify: `.github/workflows/frontend-mobile-tests.yml`
- Modify: `docs/playbooks/frontend-mobile-testing.md`

**Prerequisite:** Complete Tasks 1 through 5 and keep `test:jest` stable across at least one full local verification run.

**Reason:** Once formal Jest has route/helper coverage plus at least two RNTL component tests, it is useful as a CI signal. It should be additive, not a replacement for Vitest.

**Step 1: Add Jest to root fast gate**

Modify root `package.json` `test:ci` to include mobile Jest after mobile Vitest:

```json
"test:ci": "pnpm --filter @lumoralingo/web test && pnpm --filter @lumoralingo/web test:ui && pnpm --filter @lumoralingo/mobile test && pnpm --filter @lumoralingo/mobile run test:jest && pnpm --filter @lumoralingo/web typecheck && pnpm --filter @lumoralingo/mobile typecheck && pnpm --filter @lumoralingo/web lint && pnpm --filter @lumoralingo/mobile lint"
```

**Step 2: Add Jest to GitHub Actions**

In `.github/workflows/frontend-mobile-tests.yml`, add after `Run mobile tests`:

```yaml
      - name: Run mobile Jest migration tests
        run: pnpm --filter @lumoralingo/mobile run test:jest
```

Do not add `test:jest-spike` and do not add Maestro.

**Step 3: Update playbook**

Update `docs/playbooks/frontend-mobile-testing.md` gate matrix so `@lumoralingo/mobile` required PR gate includes `test:jest` after this task lands.

**Step 4: Verify locally**

Run:

```powershell
pnpm --filter @lumoralingo/mobile test
pnpm --filter @lumoralingo/mobile run test:jest
pnpm --filter @lumoralingo/mobile typecheck
pnpm --filter @lumoralingo/mobile lint
```

If time allows, run:

```powershell
pnpm test:ci
```

Expected: all pass, with only known lint warnings if they already exist.

**Step 5: Commit**

```powershell
git add -- package.json .github/workflows/frontend-mobile-tests.yml docs/playbooks/frontend-mobile-testing.md
git commit -m "ci: run mobile jest migration tests"
```

---

### Task 7: Retire Duplicated Vitest Tests In Small Batches

**Files:**
- Delete after CI is green: duplicated Vitest tests that now have required Jest equivalents and have passed the parity checklist below.
- Likely deletes after parity is confirmed:
  - `apps/mobile/src/navigation/routes.test.ts`
  - `apps/mobile/src/utils/mobileRouteMapper.test.ts`
  - `apps/mobile/src/navigation/routeFiles.test.ts`
  - `apps/mobile/src/components/nav/NavCards.test.tsx`
  - `apps/mobile/src/components/PlayerBar.test.tsx`
  - `apps/mobile/src/features/reading/native/ReadingLookupSheet.test.tsx`

**Prerequisite:** Task 6 is merged or at least accepted locally, so Jest coverage is required before deleting Vitest duplicates.

**Parity checklist before deletion:**
- `apps/mobile/src/navigation/routes.test.ts`: do not delete until `routes.jest.test.ts` covers visual reading routes, encoded dynamic content routes, nav podcast source tab route, podcast player return target, absence of `podcastIntensive`, global mini-player hiding, collapse fallback, add-account route, signed-in auth redirects, add-account auth exceptions, and add-account login success redirect.
- `apps/mobile/src/components/nav/NavCards.test.tsx`: do not delete until `NavCards.jest.test.tsx` covers empty sources, one actual source without padding, and failed problem badge rendering.
- `apps/mobile/src/utils/mobileRouteMapper.test.ts`, `apps/mobile/src/navigation/routeFiles.test.ts`, `apps/mobile/src/components/PlayerBar.test.tsx`, and `apps/mobile/src/features/reading/native/ReadingLookupSheet.test.tsx`: do not delete until their Jest equivalents contain the same behavior assertions or an intentional documented replacement.

**Reason:** Keeping duplicate tests forever doubles maintenance and can hide runner-specific drift.

**Step 1: Delete one pure duplicate batch**

Delete only route/helper duplicates first, and only after the parity checklist is satisfied:

```text
apps/mobile/src/navigation/routes.test.ts
apps/mobile/src/utils/mobileRouteMapper.test.ts
apps/mobile/src/navigation/routeFiles.test.ts
```

**Step 2: Verify**

Run:

```powershell
pnpm --filter @lumoralingo/mobile test
pnpm --filter @lumoralingo/mobile run test:jest
pnpm --filter @lumoralingo/mobile typecheck
```

Expected: all pass. Vitest count should drop, Jest should retain the same route/helper behavior coverage.

**Step 3: Commit pure duplicate deletion**

```powershell
git add -- apps/mobile/src/navigation/routes.test.ts apps/mobile/src/utils/mobileRouteMapper.test.ts apps/mobile/src/navigation/routeFiles.test.ts
git commit -m "test: retire duplicate mobile route vitest tests"
```

**Step 4: Delete one RNTL duplicate batch**

Delete only after Jest equivalents have passed in CI or have been verified locally and the parity checklist is satisfied:

```text
apps/mobile/src/components/nav/NavCards.test.tsx
apps/mobile/src/components/PlayerBar.test.tsx
apps/mobile/src/features/reading/native/ReadingLookupSheet.test.tsx
```

**Step 5: Verify and commit**

Run:

```powershell
pnpm --filter @lumoralingo/mobile test
pnpm --filter @lumoralingo/mobile run test:jest
pnpm --filter @lumoralingo/mobile typecheck
```

Commit:

```powershell
git add -- apps/mobile/src/components/nav/NavCards.test.tsx apps/mobile/src/components/PlayerBar.test.tsx apps/mobile/src/features/reading/native/ReadingLookupSheet.test.tsx
git commit -m "test: retire duplicate mobile rntl vitest tests"
```

---

### Task 8: Reduce Legacy React Test Renderer Coverage

**Files:**
- Existing legacy direct renderer tests include:
  - `apps/mobile/src/components/DictionaryModal.test.tsx`
  - `apps/mobile/src/components/DictionaryResults.test.tsx`
  - `apps/mobile/src/components/ImageLightbox.test.tsx`
  - `apps/mobile/src/components/UnifiedArticleListMobile.test.ts`
  - `apps/mobile/src/components/podcast/PodcastDetailView.loadingState.test.tsx`
  - `apps/mobile/src/features/nav/components/NavSourceGrid.test.tsx`
  - `apps/mobile/src/features/nav/components/NavHomeEntrance.test.tsx`
  - `apps/mobile/src/features/nav/components/NavHomeSkeleton.test.tsx`
  - `apps/mobile/src/features/podcast/PodcastSeekBar.test.tsx`
  - `apps/mobile/src/features/podcast/PodcastPlaylistModal.test.tsx`
  - `apps/mobile/src/features/podcast/PodcastPlayerAdjustmentModal.test.tsx`
  - `apps/mobile/src/features/reading/native/NativeSentence.test.tsx`
  - `apps/mobile/src/features/reading/native/NativeReadingRenderer.test.tsx`
  - `apps/mobile/src/features/reading/native/NativeParagraphBlock.test.tsx`
  - `apps/mobile/src/features/reading/native/NativePageReadingRenderer.test.tsx`
  - Hook harness tests such as `useReadingTracker.test.tsx`, `useUnifiedPlayerLocalState.test.tsx`, `useRefreshDashboardOnFocus.test.tsx`, and `useNavBackHandler.test.tsx`.

**Reason:** These tests produce React 19 deprecation warnings and often assert implementation details. Replace behavior tests with RNTL, but keep narrow adapter contracts only when they protect important native integration details.

**Step 1: Pick one visible component**

Recommended first candidates:

1. `apps/mobile/src/features/podcast/PodcastSeekBar.test.tsx`
2. `apps/mobile/src/features/podcast/PodcastPlaylistModal.test.tsx`
3. `apps/mobile/src/components/ImageLightbox.test.tsx`
4. `apps/mobile/src/features/nav/components/NavHomeSkeleton.test.tsx`

Avoid `NativeReadingRenderer` first because native reading rendering has more complex performance and virtualization contracts.

**Step 2: Add a Jest RNTL replacement before deleting legacy coverage**

Create `<same-dir>/<Component>.jest.test.tsx` with RNTL visible behavior assertions.

Use this pattern:

```tsx
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";

import { ComponentUnderTest } from "./ComponentUnderTest";

describe("ComponentUnderTest under Jest", () => {
  it("shows the user-visible state", () => {
    render(<ComponentUnderTest />);

    expect(screen.getByText("Visible Label")).toBeTruthy();
  });
});
```

**Step 3: Verify focused and full gates**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest -- --runTestsByPath <new-jest-file>
pnpm --filter @lumoralingo/mobile run test:jest
pnpm --filter @lumoralingo/mobile test
pnpm --filter @lumoralingo/mobile typecheck
```

Expected: all pass.

**Step 4: Delete or keep legacy file deliberately**

If the Jest test fully replaces the user-visible behavior, delete the old renderer test in the same commit.

If the old renderer test protects a native adapter detail that RNTL cannot express, keep it for now and add a short comment near the test name explaining why it remains structural.

**Step 5: Commit each migrated component**

```powershell
git add -- <new-jest-test> <deleted-or-modified-legacy-test>
git commit -m "test: migrate <component> from renderer to rntl"
```

---

### Task 9: Keep Expo Router Real-Route Coverage Targeted

**Files:**
- Existing: `apps/mobile/jest-spike/app-routes.jest-spike.test.tsx`
- Potential create later: `apps/mobile/src/navigation/appRoutes.jest.test.tsx` only after a route pattern is stable enough for CI.

**Reason:** The spike proved real route modules can be tested without full root layout. Keep this targeted to redirects and route-module behavior, not whole-app boot.

**Step 1: Keep current spike as opt-in**

Do not move `app-routes.jest-spike.test.tsx` into `src` until it has no experimental assumptions.

**Step 2: Add one route at a time if needed**

Good candidates are route modules with simple redirects or param mapping:

- `apps/mobile/app/books/[filename].tsx`
- route aliases that redirect legacy paths to current native screens

Do not mount `apps/mobile/app/_layout.tsx`.

**Step 3: Verify spike separately**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest-spike
```

Expected: pass.

**Step 4: Promote only stable route coverage**

If a route test is stable enough for CI, create a formal `src/**/*.jest.test.tsx` wrapper and run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest
pnpm --filter @lumoralingo/mobile test
```

Commit:

```powershell
git add -- apps/mobile/src/navigation/appRoutes.jest.test.tsx
git commit -m "test: add targeted mobile route module jest coverage"
```

---

### Task 10: Document Migration Status After Each Batch

**Files:**
- Modify: `docs/playbooks/frontend-mobile-testing.md`
- Modify: `docs/plans/2026-05-25-mobile-jest-spike-design.md` or create a dated progress note if the original design doc becomes too long.

**Reason:** Future work should not need to rediscover which runner owns which tests or why Maestro is not required.

**Step 1: Update playbook rules only for stable policy**

Keep long-lived rules in `docs/playbooks/frontend-mobile-testing.md`, such as:

- Which command is required in CI.
- Whether `test:jest` is required.
- Whether duplicate Vitest coverage should be deleted.
- Which imports are preferred for Vitest RNTL and Jest RNTL.

**Step 2: Update plan/progress docs for temporary status**

Use dated plan docs for temporary migration facts, such as:

- Number of formal Jest files.
- Which batches were migrated.
- Known mock compatibility issues.

**Step 3: Verify docs and gates**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest
pnpm --filter @lumoralingo/mobile test
pnpm --filter @lumoralingo/mobile typecheck
pnpm --filter @lumoralingo/mobile lint
```

Expected: all pass, with only existing lint warnings.

**Step 4: Commit**

```powershell
git add -- docs/playbooks/frontend-mobile-testing.md docs/plans/2026-05-25-mobile-jest-spike-design.md
git commit -m "docs: update mobile jest migration status"
```

---

## Recommended Immediate Next Commit Sequence

1. `test: separate mobile jest spike runner`
2. `test: port mobile route contracts to jest`
3. `test: port mobile helper tests to jest`
4. `test: complete nav cards jest parity`
5. `test: port player bar behavior to jest`
6. `test: port reading lookup sheet to jest`
7. `ci: run mobile jest migration tests`
8. `test: retire duplicate mobile route vitest tests`
9. `test: retire duplicate mobile rntl vitest tests`

## Verification Matrix

Run after every task that changes code or test files:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest
pnpm --filter @lumoralingo/mobile test
pnpm --filter @lumoralingo/mobile typecheck
```

Run before any CI or workflow commit:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest-spike
pnpm --filter @lumoralingo/mobile lint
pnpm test:ci
```

Run Maestro only when explicitly doing native runtime smoke work:

```powershell
pnpm --filter @lumoralingo/mobile test:e2e:smoke
```

Expected Maestro prerequisite: native app installed, Metro running, emulator/device connected. Do not make Maestro a PR gate in this migration.
