# Design Tokens Single Source Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Make `@lumoralingo/ui-tokens` the committed single source of truth for Web, Mobile, Tailwind, RN style fallbacks, NativeWind fallbacks, and docs token data.

**Architecture:** Token JSON under `packages/ui-tokens/tokens/{primitive,semantic,component}` becomes the only editable registry. Build scripts resolve aliases and emit committed generated CSS, Tailwind preset, JS plus `.d.ts` modules, RN-ready objects, NativeWind fallback objects, and docs table data. Web and Mobile consume generated outputs while app-specific CSS utilities and RN wrappers stay local.

**Tech Stack:** DTCG-style JSON tokens, Node ESM scripts, Style Dictionary dependency decision, Tailwind CSS, NativeWind, React Native/Expo, Vitest/Node test runner, Turborepo.

---

## Execution Mode

The current session will use `superpowers:subagent-driven-development` because the user requested coordinator-led SubAgent execution. To avoid file conflicts, implementation SubAgents must be sequential if used for edits; parallel SubAgents are only for read-only research or review. Do not create a git worktree because this repository's `AGENTS.md` forbids worktrees unless explicitly requested.

Do not commit automatically. The repository instructions only allow commits when explicitly requested.

## Task 1: Token Package Test Harness And Phase 0 Decision

**Files:**

- Modify: `packages/ui-tokens/package.json`
- Modify: `package.json`
- Modify: `turbo.json`
- Create: `packages/ui-tokens/turbo.json`
- Create: `packages/ui-tokens/scripts/__tests__/token-pipeline.test.mjs`

**Step 1: Write failing tests**

Create a Node test file that shells package scripts and validates expected package metadata:

```js
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

test("ui-tokens package exposes token validation scripts", async () => {
  const packageJson = JSON.parse(
    await readFile(new URL("../../package.json", import.meta.url), "utf8"),
  );
  assert.equal(
    packageJson.scripts["tokens:validate"],
    "node ./scripts/validate.mjs",
  );
  assert.equal(packageJson.scripts["tokens:build"], "node ./scripts/build.mjs");
  assert.equal(
    packageJson.scripts["tokens:check-generated"],
    "node ./scripts/check-generated.mjs",
  );
});

test("root package exposes design-token guard scripts", async () => {
  const packageJson = JSON.parse(
    await readFile(
      new URL("../../../../package.json", import.meta.url),
      "utf8",
    ),
  );
  assert.equal(
    packageJson.scripts["tokens:validate"],
    "pnpm --filter @lumoralingo/ui-tokens tokens:validate",
  );
  assert.equal(
    packageJson.scripts["tokens:check-generated"],
    "pnpm --filter @lumoralingo/ui-tokens tokens:check-generated",
  );
  assert.match(packageJson.scripts["lint:design-system"], /tokens:validate/);
});
```

**Step 2: Run tests and verify RED**

Run:

```powershell
pnpm --filter @lumoralingo/ui-tokens run test:tokens
```

Expected: fails because `test:tokens`, token scripts, and root scripts do not exist.

**Step 3: Implement minimal package/root scripts**

- Add `test:tokens`: `node --test scripts/__tests__/*.test.mjs`.
- Add `tokens:validate`, `tokens:build`, and `tokens:check-generated` scripts in `packages/ui-tokens/package.json`.
- Keep `build` as an alias to `tokens:build`.
- Replace Windows-hostile `rm -rf` with a Node clean script or remove it until implemented.
- Add root `tokens:validate`, `tokens:check-generated`, and `lint:design-system` scripts.
- Add `packages/ui-tokens/turbo.json` with `tokens:validate`, `tokens:build`, `tokens:check-generated`, `lint`, and `test:tokens` tasks.
- Add matching root `turbo.json` tasks if absent.

**Step 4: Decide Style Dictionary version**

Use the approved design's Phase 0 rule:

- If keeping `style-dictionary@5`, update root `engines.node` to `>=22` and document the decision in the implementation notes.
- If preserving root `>=18`, downgrade `packages/ui-tokens` to Style Dictionary v4 before writing build scripts.

Prefer the smallest safe change after checking the current lockfile and local Node version.

**Step 5: Run tests and verify GREEN**

Run:

```powershell
pnpm --filter @lumoralingo/ui-tokens run test:tokens
```

Expected: package metadata tests pass.

## Task 2: Token Registry Restructure And Validation

**Files:**

- Create: `packages/ui-tokens/tokens/primitive/*.json`
- Create: `packages/ui-tokens/tokens/semantic/*.json`
- Create: `packages/ui-tokens/tokens/component/*.json`
- Create: `packages/ui-tokens/tokens/legacy/cyber-noir/*.json`
- Delete or empty from default source: `packages/ui-tokens/tokens/colors.json`, `semantic.json`, `spacing.json`, `typography.json`, `shadows.json`
- Create: `packages/ui-tokens/scripts/validate.mjs`
- Create: `packages/ui-tokens/scripts/token-utils.mjs`
- Modify: `packages/ui-tokens/scripts/__tests__/token-pipeline.test.mjs`

**Step 1: Write failing validation tests**

Add tests that create temporary token trees and import validation helpers from `token-utils.mjs`:

- Validation fails if `tokens/platform/*.json` exists.
- Validation fails if a component color/status/surface token has a literal color instead of an alias.
- Validation fails if default source includes `tokens/legacy/cyber-noir/**`.
- Validation passes for aliases like `{color.bg.base}`.

**Step 2: Run tests and verify RED**

Run:

```powershell
pnpm --filter @lumoralingo/ui-tokens run test:tokens
```

Expected: tests fail because validation helpers do not exist.

**Step 3: Implement validation helpers**

Implement reusable helpers in `scripts/token-utils.mjs`:

- Recursively read token JSON.
- Identify token leaves by `$value`.
- Resolve aliases of the form `{path.to.token}`.
- Convert hex colors to RGB triplets.
- Validate allowed editable roots.
- Validate component token alias policy.
- Validate legacy exclusion from default build.

Implement `scripts/validate.mjs` as a CLI wrapper that exits non-zero with concise messages.

**Step 4: Move token sources**

- Move old Cyber-Noir values under `tokens/legacy/cyber-noir/**`.
- Create canonical light tokens from current Web/Mobile values:
  - primitives for neutral/accent/status/category/chart colors, spacing, radius, typography, shadows.
  - semantic aliases for bg/text/border/accent/status/chart.
  - component aliases for surface/status/native fallback groups.
- Keep canonical metadata only inside token files; do not add `tokens/platform`.

**Step 5: Run validation and tests**

Run:

```powershell
pnpm --filter @lumoralingo/ui-tokens run test:tokens
pnpm --filter @lumoralingo/ui-tokens tokens:validate
```

Expected: both pass.

## Task 3: Generated Outputs And Freshness Check

**Files:**

- Create: `packages/ui-tokens/scripts/build.mjs`
- Create: `packages/ui-tokens/scripts/check-generated.mjs`
- Create/update: `packages/ui-tokens/generated/css/variables.css`
- Create/update: `packages/ui-tokens/generated/tailwind/preset.cjs`
- Create/update: `packages/ui-tokens/generated/tailwind/preset.d.ts`
- Create/update: `packages/ui-tokens/generated/js/index.js`
- Create/update: `packages/ui-tokens/generated/js/index.d.ts`
- Create/update: `packages/ui-tokens/generated/rn/index.js`
- Create/update: `packages/ui-tokens/generated/rn/index.d.ts`
- Create/update: `packages/ui-tokens/generated/nativewind/index.js`
- Create/update: `packages/ui-tokens/generated/nativewind/index.d.ts`
- Create/update: `packages/ui-tokens/generated/docs/tokens.table.json`
- Modify: `packages/ui-tokens/package.json`
- Modify: `packages/ui-tokens/scripts/__tests__/token-pipeline.test.mjs`

**Step 1: Write failing output tests**

Add tests that run `tokens:build` into a temp output directory or inspect generated strings from exported helpers:

- CSS contains `--color-bg-base` and `--color-bg-base-rgb`.
- Tailwind preset exports `theme.extend.colors.bg.base` with opacity support.
- RN output exports plain objects with numeric spacing/radius and hex colors.
- NativeWind output exports plain objects and does not import or call `StyleSheet.create`.
- Docs table excludes `legacy/cyber-noir` tokens.

**Step 2: Run tests and verify RED**

Run:

```powershell
pnpm --filter @lumoralingo/ui-tokens run test:tokens
```

Expected: fails because build helpers/generated outputs do not exist.

**Step 3: Implement build script**

Implement generation in small pure functions:

- Load only `tokens/primitive`, `tokens/semantic`, and `tokens/component`.
- Resolve aliases before emitting non-reference outputs.
- Emit CSS variables with both value vars and RGB triplet vars for colors.
- Emit Tailwind CJS preset compatible with Web ESM config and Mobile CJS config.
- Emit JS plus `.d.ts` package outputs, not TS source.
- Emit RN-ready values without CSS strings for spacing/radius.
- Emit NativeWind fallback plain objects only.
- Emit docs table JSON with token name, path, type, value, resolved value, description, and source file.

**Step 4: Implement freshness check**

`check-generated.mjs` should rebuild into a temp directory, compare with committed `generated/**`, and fail with the list of stale files.

**Step 5: Update package exports**

Update `packages/ui-tokens/package.json` exports for:

- `.`
- `./generated/css`
- `./generated/tailwind/preset`
- `./generated/js`
- `./generated/rn`
- `./generated/rn/surfaces`
- `./generated/nativewind`
- `./generated/nativewind/fallbacks`
- `./generated/docs/tokens.table.json`

**Step 6: Run build and checks**

Run:

```powershell
pnpm --filter @lumoralingo/ui-tokens run test:tokens
pnpm --filter @lumoralingo/ui-tokens tokens:validate
pnpm --filter @lumoralingo/ui-tokens tokens:build
pnpm --filter @lumoralingo/ui-tokens tokens:check-generated
```

Expected: all pass.

## Task 4: Web Migration

**Files:**

- Modify: `apps/web/package.json`
- Modify: `apps/web/src/main.tsx`
- Modify: `apps/web/src/index.css`
- Modify: `apps/web/tailwind.config.js`
- Modify: `apps/web/scripts/check-semantic-colors.mjs`
- Modify if needed: `apps/web/vite.config.js`

**Step 1: Write failing Web guard test or assertion**

Add or extend a script-level test if a Web script test harness exists. If not, run existing `lint:colors` before edits and record baseline. The behavior to prove is: generated token CSS is imported before app CSS, and Web no longer owns the root token registry.

**Step 2: Verify RED**

Run:

```powershell
pnpm --filter @lumoralingo/web run lint:colors
```

Expected: baseline may pass, but import/source assertions fail if added.

**Step 3: Migrate Web imports/config**

- Add `@lumoralingo/ui-tokens` workspace dependency.
- Import `@lumoralingo/ui-tokens/generated/css` in `src/main.tsx` before `./index.css`.
- Remove local token registry from `index.css`; keep app-only utilities.
- Replace hand-authored Tailwind theme token config with generated preset plus Web-only extensions.
- Do not add CSS `@import` unless also adding and verifying `postcss-import`.
- Update color lint allowlist so generated package paths are allowed but app hardcoded colors remain blocked.

**Step 4: Run Web verification**

Run:

```powershell
pnpm --filter @lumoralingo/web run lint:colors
pnpm --filter @lumoralingo/web typecheck
pnpm --filter @lumoralingo/web run build
```

Expected: all pass.

## Task 5: Mobile Migration

**Files:**

- Modify: `apps/mobile/global.css`
- Modify: `apps/mobile/tailwind.config.js`
- Modify: `apps/mobile/jest.config.cjs`
- Modify: `apps/mobile/src/styles/tokens.ts`
- Modify: `apps/mobile/src/styles/surfaces.ts`
- Modify: `apps/mobile/src/styles/status.ts`
- Modify: `apps/mobile/src/styles/nativeWindFallbacks.ts`
- Modify if needed: `apps/mobile/scripts/style-audit.mjs`
- Modify if needed: `apps/mobile/scripts/style-audit.test.mjs`

**Step 1: Write failing Mobile tests**

Extend existing tests or add focused Vitest tests that assert:

- `nativeWindFallbacks.ts` wraps local fallback objects in `StyleSheet.create`, while package generated fallback output is plain object data.
- `tokens.ts` exposes the same public `colorTokens`, `spacingTokens`, `radiusTokens`, and `rgbaToken` API from generated RN tokens.
- Mobile Tailwind config keeps `nativewind/preset` and also composes generated token preset.

**Step 2: Run tests and verify RED**

Run:

```powershell
pnpm --filter @lumoralingo/mobile exec vitest run src/styles/nativeWindBorderFallback.test.ts src/styles/mobilePageBackground.test.ts
```

Expected: new tests fail before migration.

**Step 3: Migrate Mobile imports/config**

- Move generated CSS import before Tailwind directives, or import generated CSS from a verified entry path before `global.css` is processed.
- Remove local token overrides from `global.css` once generated CSS provides equivalent vars and RGB aliases.
- Compose generated Tailwind preset with `nativewind/preset`; do not replace NativeWind preset.
- Update stable local wrappers in `src/styles/*.ts` to re-export/adapt generated RN and NativeWind outputs.
- Keep `StyleSheet.create` only in app-local fallback wrapper modules.
- Update Jest module mapper so generated package exports resolve to generated JS/declarations, not `packages/ui-tokens/src`.

**Step 4: Run Mobile verification**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run lint:styles
pnpm --filter @lumoralingo/mobile typecheck
pnpm --filter @lumoralingo/mobile exec vitest run scripts/style-audit.test.mjs src/styles/nativeWindBorderFallback.test.ts src/styles/mobilePageBackground.test.ts
pnpm --filter @lumoralingo/mobile run test:jest
```

Expected: all pass or failures are investigated and fixed before continuing.

## Task 6: Root CI Wiring And Final Verification

**Files:**

- Modify: `package.json`
- Modify: `turbo.json`
- Modify if needed: `docs/plans/2026-05-31-design-tokens-single-source-of-truth-design.md`

**Step 1: Write/verify root gate expectations**

Root `lint:design-system` must run:

```powershell
pnpm tokens:validate && pnpm tokens:check-generated && pnpm --filter @lumoralingo/web lint:colors && pnpm --filter @lumoralingo/mobile lint:styles
```

**Step 2: Run final focused gates**

Run:

```powershell
pnpm lint:design-system
pnpm --filter @lumoralingo/ui-tokens run test:tokens
pnpm --filter @lumoralingo/web typecheck
pnpm --filter @lumoralingo/mobile typecheck
```

**Step 3: Run broader gate if time permits**

Run:

```powershell
pnpm test:ci
```

Expected: pass. If it fails for unrelated pre-existing tests, capture exact command, failure, and why it is unrelated.

## SubAgent Review Checkpoints

After each implementation task, dispatch read-only reviewers:

1. Spec compliance reviewer: compare changed files against this plan and the approved design doc.
2. Code quality reviewer: inspect minimality, maintainability, generated output shape, and guardrail strength.

Reviewer SubAgents must not edit files. If they find issues, the coordinator or a single sequential implementer fixes them, then the relevant reviewer re-runs.
