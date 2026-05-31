# Mobile Jest Spike Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add a sidecar `jest-expo` spike for `apps/mobile` that evaluates Jest without changing the existing Vitest gate.

**Architecture:** Keep Vitest as the default runner and add a separate Jest config, setup file, script, and tiny spike test set. The spike should prove or disprove basic TypeScript/helper execution, RNTL rendering, and minimal Expo Router testing without broad harness rewrites.

**Tech Stack:** Expo SDK 55, React Native 0.83, React 19.2, pnpm workspaces, `jest-expo`, React Native Testing Library, Expo Router.

---

## Task 1: Add Jest Spike Runner

**Files:**
- Modify: `apps/mobile/package.json`
- Modify: `pnpm-lock.yaml`
- Create: `apps/mobile/jest.spike.config.cjs`
- Create: `apps/mobile/src/test/jestSpikeSetup.ts`

**Step 1: Install sidecar dev dependencies**

Run from repo root:

```powershell
pnpm --filter @lumoralingo/mobile add -D jest jest-expo @types/jest
```

Expected: `apps/mobile/package.json` and `pnpm-lock.yaml` update. Do not remove Vitest dependencies or scripts.

**Step 2: Add a sidecar script**

Add this script to `apps/mobile/package.json`:

```json
"test:jest-spike": "jest --config jest.spike.config.cjs --runInBand"
```

Expected: existing `test` and `test:watch` scripts still point to Vitest.

**Step 3: Create Jest config**

Create `apps/mobile/jest.spike.config.cjs`:

```js
module.exports = {
  preset: "jest-expo",
  rootDir: ".",
  setupFilesAfterEnv: ["<rootDir>/src/test/jestSpikeSetup.ts"],
  testMatch: ["<rootDir>/src/test/jest-spike/**/*.test.ts?(x)"],
  moduleNameMapper: {
    "^@lumoralingo/api/(.*)$": "<rootDir>/../../packages/api/src/$1",
    "^@lumoralingo/shared/(.*)$": "<rootDir>/../../packages/shared/src/$1",
    "^@lumoralingo/store/(.*)$": "<rootDir>/../../packages/store/src/$1",
    "^@lumoralingo/ui-tokens/generated/(.*)$": "<rootDir>/../../packages/ui-tokens/generated/$1",
    "^@lumoralingo/ui-tokens$": "<rootDir>/../../packages/ui-tokens/generated/js/index.js"
  }
};
```

If Jest fails on pnpm ESM packages, add the smallest `transformIgnorePatterns` needed and document why in the final spike notes.

**Step 4: Create Jest setup**

Create `apps/mobile/src/test/jestSpikeSetup.ts` with only spike-local globals and mocks:

```ts
import "@testing-library/react-native/extend-expect";

global.React = require("react");

jest.mock("lucide-react-native", () => ({
  ArrowRight: () => null,
  Compass: () => null,
}));
```

If `extend-expect` is unavailable in the installed RNTL version, remove that import and use plain Jest assertions in spike tests.

**Step 5: Run empty spike to verify discovery**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest-spike
```

Expected: fails with no tests found, or passes with no tests depending on Jest behavior. Any transform/config error should be fixed before Task 2.

**Step 6: Commit**

Run:

```powershell
git status --short
git diff
git add apps/mobile/package.json apps/mobile/jest.spike.config.cjs apps/mobile/src/test/jestSpikeSetup.ts pnpm-lock.yaml
git commit -m "test: add mobile jest spike runner"
```

## Task 2: Add Representative Spike Tests

**Files:**
- Create: `apps/mobile/src/test/jest-spike/routes.jest-spike.test.ts`
- Create: `apps/mobile/src/test/jest-spike/nav-cards.jest-spike.test.tsx`
- Create or defer with notes: `apps/mobile/src/test/jest-spike/expo-router.jest-spike.test.tsx`

**Step 1: Add pure helper test**

Create `apps/mobile/src/test/jest-spike/routes.jest-spike.test.ts`:

```ts
import { mobileRoutes } from "../../navigation/routes";

describe("Jest spike route helpers", () => {
  it("runs TypeScript helper tests through jest-expo", () => {
    expect(mobileRoutes.unifiedPlayer("podcast", "episode id")).toBe(
      "/player/podcast/episode%20id",
    );
  });
});
```

**Step 2: Run the pure helper spike**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest-spike -- --runTestsByPath src/test/jest-spike/routes.jest-spike.test.ts
```

Expected: PASS. If it fails on workspace alias or TypeScript transform, fix only the Jest spike config.

**Step 3: Add lightweight RNTL test**

Create `apps/mobile/src/test/jest-spike/nav-cards.jest-spike.test.tsx`:

```tsx
import React from "react";
import { render, screen } from "@testing-library/react-native";

import { CoverCard } from "../../components/nav/NavCards";

jest.mock("../../utils/navHelpers", () => ({
  withTone: (index: number) => ({
    base: `base-${index}`,
    orb: `orb-${index}`,
  }),
}));

jest.mock("../../features/sources/sourceCoverImage", () => ({
  buildSourceCoverImageSource: () => null,
}));

describe("Jest spike RNTL rendering", () => {
  it("renders a simple React Native component", () => {
    render(
      <CoverCard
        title="Dragon Ball Volume 1"
        subtitle="Local EPUB Library"
        coverGlyph="DB"
        toneIndex={0}
        typeLabel="EPUB"
        problemLabel="FAILED"
      />,
    );

    expect(screen.getByText("FAILED")).toBeTruthy();
  });
});
```

**Step 4: Run the RNTL spike**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest-spike -- --runTestsByPath src/test/jest-spike/nav-cards.jest-spike.test.tsx
```

Expected: PASS. If Expo/RN native imports fail, add the smallest setup mock needed in `jestSpikeSetup.ts`.

**Step 5: Try minimal Expo Router test**

Attempt `apps/mobile/src/test/jest-spike/expo-router.jest-spike.test.tsx` only if `expo-router/testing-library` imports cleanly:

```tsx
import React from "react";
import { Text } from "react-native";
import { renderRouter, screen } from "expo-router/testing-library";

describe("Jest spike Expo Router", () => {
  it("renders a minimal route fixture", () => {
    renderRouter({ index: () => <Text>Router spike</Text> });

    expect(screen.getByText("Router spike")).toBeTruthy();
  });
});
```

If this fails because of package/runtime compatibility, delete or skip the test and record the exact blocker in docs during Task 3. Do not mount the real `apps/mobile/app/_layout.tsx`.

**Step 6: Run full spike**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest-spike
```

Expected: PASS for committed spike tests. Any intentionally deferred Expo Router result should be documented, not committed as a failing test.

**Step 7: Commit**

Run:

```powershell
git status --short
git diff
git add apps/mobile/src/test/jest-spike apps/mobile/jest.spike.config.cjs apps/mobile/src/test/jestSpikeSetup.ts
git commit -m "test: add mobile jest spike coverage"
```

## Task 3: Document Results And Verify Existing Gate

**Files:**
- Modify: `docs/playbooks/frontend-mobile-testing.md`
- Modify: `docs/plans/2026-05-25-mobile-jest-spike-design.md`

**Step 1: Document spike status**

Update the mobile testing playbook to say:

```md
`test:jest-spike` is an opt-in evaluation command for `jest-expo`. It is not part of PR CI and does not replace the Vitest mobile gate.
```

Add which representative layers passed: helper, RNTL, and Expo Router if applicable.

**Step 2: Record conclusion in design doc**

Append a short `## Spike Result` section to `docs/plans/2026-05-25-mobile-jest-spike-design.md` with the commands run and outcome.

**Step 3: Verify sidecar and existing suite**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest-spike
pnpm --filter @lumoralingo/mobile test
pnpm --filter @lumoralingo/mobile typecheck
```

Expected: all pass. If Jest introduces type errors due `@types/jest` global conflicts, adjust config or package dependency choices so existing TypeScript remains green.

**Step 4: Commit**

Run:

```powershell
git status --short
git diff
git add docs/playbooks/frontend-mobile-testing.md docs/plans/2026-05-25-mobile-jest-spike-design.md
git commit -m "docs: record mobile jest spike results"
```

## Final Verification

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest-spike
pnpm --filter @lumoralingo/mobile test
pnpm --filter @lumoralingo/mobile typecheck
pnpm --filter @lumoralingo/mobile lint
git status --short
```

Expected: commands pass and working tree is clean.
