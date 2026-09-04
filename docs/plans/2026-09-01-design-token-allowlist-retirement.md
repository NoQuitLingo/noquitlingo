# Design Token Migration Allowlist Retirement Plan

**Status:** Implemented and verified
**Date:** 2026-09-01
**Scope:** Design-token validation, Mobile style audit, final Mobile token debt, generated token outputs, and visual verification

> This document is an execution artifact, not a long-term source of truth. After
> implementation, permanent policy belongs in
> `docs/playbooks/design-tokens-best-practices.md` and the Mobile style
> playbooks. Do not link runtime code or `AGENTS.md` to this plan.

## Goal

Retire the expired design-token migration allowlist permanently instead of
extending its date, while preserving current Mobile behavior and making the
normal repository gates independent of calendar time.

The completed change must:

- Remove the remaining allowlisted production debt.
- Preserve intentional test literals as independent regression expectations.
- Delete the allowlist data and all bypass/counting behavior.
- Keep a small fail-closed guard that rejects any future reintroduction of the
  retired allowlist file.
- Preserve Mobile Player, visual-page-reader, and Reading behavior.
- Pass the design-system and matching Mobile verification gates without a fake
  date, environment override, or temporary exemption.

## Incident And Evidence Summary

On 2026-09-01, `pnpm tokens:validate` fails before the Mobile audit runs:

```txt
token migration allowlist expired: 2026-08-31
```

The blocker is a design-token migration allowlist, not an authentication token.
The pre-commit path reaches it through:

```txt
pre-commit
  -> frontend full gate
  -> pnpm test:ci
  -> pnpm lint:design-system
  -> pnpm tokens:validate
```

The allowlist currently contains 66 entries:

| Category                                            | Current state |
| --------------------------------------------------- | ------------: |
| Hardcoded-color entries                             |            64 |
| High-risk alpha-utility entries                     |             2 |
| Sum of allowed hardcoded-color counts               |           699 |
| Actual hardcoded-color matches in allowlisted files |            10 |
| Actual high-risk alpha matches                      |            11 |
| Existing allowlisted files with zero matching debt  |            58 |
| Allowlisted paths that no longer exist              |             3 |
| Entries with actual remaining debt                  |             5 |

Only these entries remain active:

| File                                                                         | Pattern         | Actual | Runtime classification            |
| ---------------------------------------------------------------------------- | --------------- | -----: | --------------------------------- |
| `apps/mobile/src/features/player/UnifiedPlayerPanels.tsx`                    | alpha utility   |     10 | Production                        |
| `apps/mobile/src/features/player/unifiedPlayerUtils.tsx`                     | alpha utility   |      1 | Production                        |
| `apps/mobile/src/features/visual-reading/ComicReaderScreen.tsx`              | hardcoded color |      5 | Production                        |
| `apps/mobile/src/features/reading/native/NativeParagraphBlock.jest.test.tsx` | hardcoded color |      4 | Test-only regression expectations |
| `apps/mobile/src/features/podcast/downloadsCoverOverlay.test.ts`             | hardcoded color |      1 | Test-only regression expectation  |

Historical snapshots show that the allowlist stopped representing real debt:

| Point in history                    | Allowed hardcoded count | Actual hardcoded count |
| ----------------------------------- | ----------------------: | ---------------------: |
| Initial centralization (`4310321a`) |                     709 |                    709 |
| First major cleanup (`2673d719`)    |                     709 |                      9 |
| Token V2 completion (`06f77f1b`)    |                     709 |                      6 |
| Current                             |                     699 |                     10 |

The five current `ComicReaderScreen.tsx` literals were introduced by the later
fullscreen and page-loading work (`2e92f709`, `ddf580cc`). They are intentional
visual values, but an old counted allowance silently admitted them. This proves
that extending the date would preserve a stale bypass rather than manage a real
migration.

## Root Causes

1. **The allowlist measured historical file counts, not current debt.** Most
   entries reached zero but were never removed.
2. **Date validation executes before debt validation.** An expired empty or
   mostly stale list blocks every matching frontend gate.
3. **Counted entries can admit later literals.** A file can consume an unused
   historical count without proving that a new value is intentional.
4. **Test expectations and production styles share one regex policy.** Exact
   expected colors in tests were treated as migration debt even though replacing
   them with the implementation token would weaken those tests.
5. **NativeWind alpha utilities are unsafe on critical Mobile surfaces.** The
   repository has already seen missing backgrounds, conditional-class failures,
   and black fallback borders on real devices.

## Design Decisions

### 1. Retire The Bypass; Do Not Renew It

Do not extend `expiresAfter`, change `removeBy`, increase `allowedCount`, or add a
replacement environment switch. The migration file and all code that interprets
its entries will be removed.

`tokens:validate` will retain only a tombstone-style assertion: if
`packages/ui-tokens/token-migration-allowlist.json` is ever recreated, validation
must fail with a message that the migration bypass is retired and the debt must
be migrated.

### 2. Enforce Zero Production Hardcoded-Color Debt

Mobile production code and Mobile Storybook remain strict. A hardcoded hex,
`rgb(...)`, or `rgba(...)` in a product/story file is an error.

`*.test.*` and `*.spec.*` files may contain literal expected values. These files
are not bundled product UI, and independent literals can be necessary to catch
unintended token drift. Test files remain subject to the other applicable import
and structure checks.

The Mobile audit will report test-only literals separately so that the normal
production hardcoded-color report can truthfully be zero.

### 3. Preserve Native Runtime Appearance During Debt Retirement

This change is a guardrail and token cleanup, not a palette redesign.

- Existing explicit RN styles become the authority where they already determine
  runtime appearance.
- Do not change `engineering.nativeWindFallbacks.infoSoft` in this work. Its
  current action/status color mismatch can be reviewed separately; changing it
  here would introduce an unrelated visual decision.
- Remove only unsafe alpha color utilities. Keep spacing, radius, border width,
  accessibility behavior, component structure, and handlers unchanged.
- New fallback styles must be module-level `StyleSheet.create(...)` entries, not
  per-render inline objects.

### 4. Preserve The Visual Reader's Exact Dark Canvas

Do not map `#050505` to `color.surface.inverse`; the latter resolves to
`#111827` and would visibly tint the fullscreen canvas.

Add these canonical tokens:

```txt
color.neutral.1000 = #050505
color.surface.mediaCanvas -> color.neutral.1000

effect.shadow.mediaOverlay = {
  color: color.core.black,
  x: 0px,
  y: 12px,
  blur: 24px,
  spread: 0px,
  opacity: 0.24,
  elevation: 3
}
shadow.mediaOverlay -> effect.shadow.mediaOverlay
```

Expose the semantic surface through `colorTokens.surface.mediaCanvas` and the
structured shadow through `shadowTokens.mediaOverlay`. The generated shadow must
preserve the current RN geometry exactly.

### 5. Keep Reading Regression Expectations Independent

Do not change the four exact study-highlight expectations in
`NativeParagraphBlock.jest.test.tsx`, including:

```txt
rgba(255, 192, 0, 0.1)
```

Do not import the production token into those expectations. No Reading renderer,
token tree, list configuration, sentence wrapping, highlight ownership, or
collocation behavior changes in this migration.

### 6. Keep The Scope Narrow

The app-wide style report still contains non-strict alpha utilities outside the
two allowlisted Player files. They are outside this retirement because removing
them would broaden the change into a multi-surface visual redesign. Existing
strict/high-risk boundaries remain in force, and no new alpha utilities may be
added to those surfaces.

## Non-Goals

- No mass Mobile restyling.
- No changes to Reading production rendering.
- No changes to Player row/list structure, keys, memoization, or playback logic.
- No changes to comic/PDF gestures, page loading state, OCR, image sizing, or
  navigation.
- No change to the current action-info versus status-info palette decision.
- No Web visual change beyond additive generated token availability.
- No database, API schema, persistence, deployment, or release operation.
- No hand edits under `packages/ui-tokens/generated/**`.

## Historical Mobile Pitfalls That Constrain The Implementation

The implementation must explicitly avoid previously observed failures:

1. NativeWind v4 alpha slash classes can be ignored on RN.
2. Conditional/dynamic alpha classes can compile but fail at runtime.
3. A `border` width without an explicit RN `borderColor` can render black.
4. Fullscreen backgrounds cannot rely only on NativeWind classes.
5. Player/transcript render paths should not allocate new style objects per row.
6. Reading highlight tests must not become tautological token comparisons.
7. Comic loading and gesture code is sensitive; static style replacement must
   not alter its render or gesture tree.
8. Unit tests and Maestro functional assertions do not prove pixel-level visual
   parity on Android.

## Implementation Sequence

### Task 0: Capture The Baseline And Isolate The Change

**No production files change in this task.**

Record:

```powershell
git status --short --branch
pnpm --filter @lumoralingo/mobile run lint:styles
pnpm tokens:validate
```

Expected baseline:

- Mobile style audit passes only because the two Player files are allowlisted.
- `tokens:validate` fails only because the allowlist expired.
- There are 11 allowlisted Player alpha matches, 5 production Comic color
  literals, and 5 test-only color literals.

Run the existing focused tests before implementation:

```powershell
pnpm --filter @lumoralingo/mobile test scripts/style-audit.test.mjs src/features/player/UnifiedPlayerPanels.test.tsx src/features/visual-reading/ComicReaderScreen.ocr.test.tsx src/features/podcast/downloadsCoverOverlay.test.ts
pnpm --filter @lumoralingo/mobile test:jest src/features/player/UnifiedPlayerPanels.jest.test.tsx src/features/reading/native/NativeParagraphBlock.jest.test.tsx
```

Do not change the system clock, inject a fake `Date`, or patch the allowlist date
to create a temporary green baseline.

### Task 1: Lock The Permanent Audit Semantics

**Files:**

- Modify: `apps/mobile/scripts/style-audit.test.mjs`
- Later modify: `apps/mobile/scripts/style-audit.mjs`

Add or update contract tests proving:

1. A hardcoded color in a production `.ts`/`.tsx` file fails.
2. A hardcoded expected color in `*.test.*` or `*.spec.*` does not fail.
3. Test-only literals are reported separately from production debt.
4. A high-risk Player alpha utility always fails without a bypass.
5. Adding a fixture named `token-migration-allowlist.json` does not suppress
   either production error.
6. Named palette classes and direct generated/primitive/engineering imports keep
   their existing policy.

Remove tests whose desired behavior is "allows ... when migration allowlisted".
Do not weaken strict Reading or podcast alpha checks.

### Task 2: Add Exact Media Canvas And Shadow Tokens

**Files:**

- Modify: `packages/ui-tokens/tokens/primitive/color.json`
- Modify: `packages/ui-tokens/tokens/primitive/effect.json`
- Modify: `packages/ui-tokens/tokens/semantic/color.json`
- Modify: `packages/ui-tokens/tokens/semantic/effect.json`
- Modify: `packages/ui-tokens/scripts/token-utils.mjs`
- Modify: `packages/ui-tokens/scripts/__tests__/token-pipeline.test.mjs`
- Modify: `apps/mobile/src/styles/tokens.ts`
- Regenerate: `packages/ui-tokens/generated/**`

Implementation requirements:

1. Add `color.neutral.1000` with exact value `#050505`.
2. Add `color.surface.mediaCanvas` as a direct primitive alias.
3. Add exact structured `effect.shadow.mediaOverlay` and semantic
   `shadow.mediaOverlay` tokens.
4. Add `surface.mediaCanvas` to the generated Tailwind surface map and RN
   `colorTokens.surface` object.
5. Add `mediaOverlay` to the Mobile `ShadowTokenName` wrapper type.
6. Let the normal generator produce CSS, Tailwind, RN, JS, TypeScript, docs, and
   manifest changes. Never patch generated files directly.

Token-pipeline tests must prove:

- The semantic surface aliases the new primitive rather than another semantic
  token.
- The resolved media canvas remains `#050505`.
- RN output exposes `colorTokens.surface.mediaCanvas`.
- RN shadow output preserves color, offset, radius, opacity, and elevation.
- Generated outputs remain free of legacy Cyber-Noir tokens.

Before running the build command, complete the token-validator tombstone and
allowlist-file deletion portion of Task 5. `tokens:build` validates the token
root first, so it must not bypass or temporarily renew the expired file.

Run:

```powershell
pnpm --filter @lumoralingo/ui-tokens test:tokens
pnpm tokens:build
pnpm tokens:check-generated
```

### Task 3: Tokenize The Visual Page Reader Without Changing Behavior

**Files:**

- Modify: `apps/mobile/src/features/visual-reading/ComicReaderScreen.tsx`
- Modify: `apps/mobile/src/features/visual-reading/ComicReaderScreen.ocr.test.tsx`

Replace only static style values:

- `fullscreenCanvas.backgroundColor`
- `fullscreenRoot.backgroundColor`
- `pagedLoadingCanvas.backgroundColor`
- `pageLoadingBackdrop.backgroundColor`

All four use `colorTokens.surface.mediaCanvas`.

Replace the `pageLoadingCard` shadow fields with
`shadowTokens.mediaOverlay`. Keep its background, border, and every non-shadow
property unchanged.

Add stable test IDs only where necessary to inspect resolved styles. Tests must
prove:

- Root/canvas/loading backdrop resolve to `mediaCanvas`.
- Loading card shadow resolves to the exact generated media-overlay shadow.
- Loading overlay appears before image readiness and disappears after load.
- Existing page navigation, control visibility, OCR, and gesture contract tests
  remain unchanged and pass.

Do not map the canvas to `surface.inverse`, import a primitive token, alter image
opacity timing, or touch gesture handlers.

### Task 4: Remove The Remaining Player Alpha Debt

**Files:**

- Modify: `apps/mobile/src/features/player/UnifiedPlayerPanels.tsx`
- Modify: `apps/mobile/src/features/player/unifiedPlayerUtils.tsx`
- Modify: `apps/mobile/src/features/player/UnifiedPlayerPanels.test.tsx`
- Modify: `apps/mobile/src/features/player/UnifiedPlayerPanels.jest.test.tsx`
  or create a focused `unifiedPlayerUtils.jest.test.tsx`

For `UnifiedPlayerPanels.tsx`:

1. Remove the ten `bg-.../xx` and `border-.../xx` color utilities.
2. Keep static spacing, radius, flex, and `border` width classes.
3. Keep `nativeWindFallbacks.primarySoft` and
   `nativeWindFallbacks.infoSoft` as the explicit RN color authority.
4. For the selected bookmark control, use a static opaque base class and let the
   selected RN style override it; do not retain a conditional alpha class.
5. Do not change text, icons, callbacks, disabled behavior, or panel structure.

For `unifiedPlayerUtils.tsx`:

1. Add one module-level `StyleSheet.create(...)` highlighted-word style.
2. Build its background with `rgbaToken(colorTokens.action.primaryBgRgb, 0.1)`
   and its foreground with `colorTokens.text.primary`.
3. Apply that style to the existing nested `Text` without adding wrappers,
   changing keys, or changing tokenization.
4. Remove the final high-risk alpha class.

Tests must prove:

- Primary and info controls retain explicit background and border colors.
- Selected and unselected bookmark states retain their intended resolved styles.
- Highlighted words have an explicit background while non-highlighted text does
  not gain a wrapper or style.
- The source files contain zero high-risk alpha utilities.
- Existing Mask behavior and drawer collapse/expand behavior still pass.

### Task 5: Remove The Allowlist Mechanism And Preserve A Fail-Closed Tombstone

**Files:**

- Delete: `packages/ui-tokens/token-migration-allowlist.json`
- Modify: `packages/ui-tokens/scripts/token-utils.mjs`
- Modify: `packages/ui-tokens/scripts/__tests__/token-pipeline.test.mjs`
- Modify: `apps/mobile/scripts/style-audit.mjs`
- Modify: `apps/mobile/scripts/style-audit.test.mjs`
- Inspect, no change: `scripts/git-hooks/pre-commit-gate.mjs`

Token validation changes:

1. Remove date parsing, entry validation, `expiresAfter`, `removeBy`, ownership,
   pattern, and count semantics.
2. Replace the old parser with a small assertion that rejects the retired file
   if it exists.
3. Replace expired/malformed allowlist tests with one test proving that a
   reintroduced file is rejected regardless of contents.

Mobile audit and pre-commit behavior:

1. Remove allowlist discovery, JSON parsing, path matching, and count lookup.
2. Make high-risk alpha utilities fail directly.
3. Make production hardcoded colors fail directly.
4. Exempt only `*.test.*` and `*.spec.*` from hardcoded-color enforcement.
5. Keep test-only literals in a separate diagnostic report.
6. Update error text so it tells developers to use semantic/component tokens,
   `rgbaToken`, `StyleSheet`, or `nativeWindFallbacks`; never suggest adding an
   allowlist.
7. Keep the retired file path in the pre-commit token-file classifier as a
   tombstone trigger. Reintroducing the path must run the fail-closed validator;
   the classifier does not parse or permit allowlist contents.

Search for retired behavior:

```powershell
rg "expiresAfter|removeBy|validateMigrationAllowlistEntry|getAllowlistedCount|readMigrationAllowlist" packages/ui-tokens apps/mobile/scripts/style-audit.mjs scripts/git-hooks
```

Expected: no migration-allowlist parser or bypass behavior remains. An inert
`allowedCount` field may appear only in the audit test that proves a recreated
allowlist cannot bypass errors.

### Task 6: Update The Permanent Documentation

**Files:**

- Modify: `docs/playbooks/design-tokens-best-practices.md`
- Modify narrowly: `docs/playbooks/mobile-dev-pitfalls.md`

Update the design-token playbook to state:

- Production Mobile hardcoded colors are zero-tolerance.
- High-risk alpha utilities have no bypass.
- Test/spec files may use independent literal expectations.
- The migration allowlist is retired and must not be recreated.
- Debt retirement means replacing the style and running the guard, not changing
  a count or date.

In the Mobile pitfalls playbook, keep the historical symptoms and root causes,
but make the current fix examples point to generated `colorTokens`, `rgbaToken`,
module-level RN `StyleSheet`, and `nativeWindFallbacks` rather than encouraging
new raw production literals.

Do not edit the implemented Token V2 architecture plan or rename ledger; they
remain historical execution records.

### Task 7: Focused Automated Verification

Run token and design-system gates:

```powershell
pnpm --filter @lumoralingo/ui-tokens test:tokens
pnpm tokens:build
pnpm tokens:check-generated
pnpm --filter @lumoralingo/mobile run lint:styles
pnpm lint:design-system
```

Run focused Mobile tests:

```powershell
pnpm --filter @lumoralingo/mobile test scripts/style-audit.test.mjs src/features/player/UnifiedPlayerPanels.test.tsx src/features/visual-reading/ComicReaderScreen.ocr.test.tsx src/features/podcast/downloadsCoverOverlay.test.ts
pnpm --filter @lumoralingo/mobile test:jest src/features/player/UnifiedPlayerPanels.jest.test.tsx src/features/reading/native/NativeParagraphBlock.jest.test.tsx
pnpm --filter @lumoralingo/mobile typecheck
```

Include the new focused Player utility test in the matching Vitest or Jest
command if it is created as a separate file.

Then run the complete matching frontend/mobile gate:

```powershell
pnpm test:ci
```

Finally inspect repository hygiene:

```powershell
git diff --check
git status --short
git diff --stat
```

### Task 8: Android Visual Verification

Automated tests are necessary but insufficient because the historical failures
were runtime style-resolution problems.

#### Player Matrix

Use the existing Mobile Storybook surface:

```txt
Components/Mobile/Player Panels
```

Verify on Android:

- Primary soft action background and border.
- Info soft action background and border.
- Saved and unsaved bookmark states.
- Highlighted and non-highlighted transcript words.
- Disabled action state.
- No black fallback border and no missing/transparent highlight.

#### Visual Reader Matrix

Use the deterministic seeded Comic flow when the local E2E environment is
available:

```powershell
pnpm --filter @lumoralingo/mobile test:e2e:authenticated-real-content
```

Verify manually on the attached Android runtime:

- Initial fullscreen dark canvas.
- Paged image-loading overlay before image readiness.
- Loaded page transition without a light or navy flash.
- Page, width, and scroll modes.
- Controls hidden and shown.
- Previous/next navigation pills.
- PDF fallback reader dark canvas, because it shares the visual-page-reader
  implementation.

The Maestro flow verifies route and content behavior but not exact pixels; a
human visual check is still required. Perform an iOS smoke when an iOS release
runtime is available, but Android is the mandatory sign-off platform for this
migration because the known NativeWind failures occurred there.

## Acceptance Criteria

- `packages/ui-tokens/token-migration-allowlist.json` is deleted.
- No code parses migration entries, dates, owners, patterns, or allowed counts.
- Recreating the retired allowlist file fails token validation immediately.
- `pnpm tokens:validate` is deterministic across calendar dates.
- Mobile production hardcoded-color debt is zero.
- Both allowlisted Player files contain zero high-risk alpha utilities.
- Test-only exact color expectations remain unchanged and are reported
  separately from production debt.
- Visual reader canvas remains exactly `#050505` through a semantic token.
- Loading-card shadow color and geometry remain unchanged through a structured
  shadow token.
- Player soft controls retain explicit RN background and border colors.
- Highlighted Player words retain an explicit background without render-tree or
  per-render style allocation changes.
- No Reading production file changes.
- No comic/PDF gesture, OCR, list, loading-state, or navigation logic changes.
- Generated outputs are fresh and committed.
- Focused tests, Mobile typecheck, `pnpm lint:design-system`, and `pnpm test:ci`
  pass.
- Android visual verification finds no transparent background, black border,
  color flash, or missing highlight regression.

## Implementation And Verification Result

Implemented in `codex/token-allowlist-retirement` without extending the expired
date or adding another bypass:

- Added the exact `mediaCanvas` surface and structured `mediaOverlay` shadow,
  then regenerated the committed token outputs.
- Migrated the remaining Comic and Player production styles while leaving
  Reading production rendering and test literals unchanged.
- Deleted `token-migration-allowlist.json`, removed its parser/count semantics,
  and added a fail-closed validator assertion against file reintroduction. The
  pre-commit classifier retains the path only to trigger that tombstone guard.
- Made the Mobile audit enforce zero production hardcoded colors and direct
  failure for high-risk alpha utilities, with test/spec literals reported
  separately.

Final automated verification:

- `pnpm lint:design-system` passed, including 26 token-pipeline tests and fresh
  generated-output checks.
- Focused Mobile Vitest suites passed: 4 files, 29 tests.
- Focused Mobile Jest suites passed: 3 suites, 21 tests.
- `pnpm --filter @lumoralingo/mobile typecheck` passed.
- `pnpm test:ci` passed: 14/14 Turbo tasks.
- `git diff --check` passed.

Android verification used the attached RMX3478 development runtime loaded from
this worktree:

- The user approved the Player Storybook matrix with explicit primary/info soft
  backgrounds and borders, selected bookmark state, and transcript highlights;
  no transparent style or black fallback border was present.
- The real `Tokyo Ghost` comic exercised controls hidden/shown, Page and Scroll
  modes, Fit Page and Fit Width, previous/next navigation, and page loading. The
  user approved the near-black canvas and loading transition with no light/navy
  flash. The apparent top alignment reported during the check was the expected
  Fit Width scroll layout; switching back to Fit Page restored the full-screen
  centered layout and was confirmed normal.

`test:e2e:authenticated-real-content` could not start because the locally
installed Maestro 2.6.1 CLI hit its Windows `sessions` store self-lock before
executing any flow command. The seeded flow therefore supplied no test result;
the real-content route and interaction matrix above were driven directly on the
same attached Android runtime instead. This is an external local-tooling issue,
not an application assertion failure or a bypass of the visual sign-off.

## Risk Matrix

| Risk                                                 | Without mitigation                    | Planned mitigation                                                              | Residual risk      |
| ---------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------- | ------------------ |
| Player highlight disappears                          | High if alpha class is simply deleted | Add module-level explicit RN style and resolved-style test                      | Low                |
| Info/primary borders render black                    | Medium                                | Keep `border` width plus explicit fallback color                                | Low                |
| Comic canvas changes from near-black to navy         | Medium                                | Exact `mediaCanvas` token; reject `surface.inverse` substitution                | Low                |
| Loading shadow geometry drifts                       | Medium                                | Exact structured shadow token and flattened-style test                          | Low                |
| Reading tests stop detecting color drift             | Medium                                | Preserve literal expectations; test-file-only audit exception                   | Low                |
| Future allowlist recreates calendar blocker          | High                                  | Delete parser and reject the retired file                                       | Very low           |
| Unit tests miss RN runtime styling                   | Medium                                | Mandatory Android Storybook/reader visual matrix                                | Low after sign-off |
| Broad unrelated Mobile restyle increases regressions | Medium                                | Restrict production changes to two Player files and visual reader static styles | Low                |

## Rollback And Failure Policy

- Do not recover from a failing test by restoring or extending the allowlist.
- Do not lower guard strictness for production files.
- If a visual difference appears, fix forward by correcting the semantic token
  or explicit RN style while keeping the zero-debt guard.
- Keep token source and generated output changes in the same commit so they can
  be reviewed or reverted together.
- Do not partially revert generated files by hand.
- A failed Android visual check blocks completion even when unit tests pass.

## Recommended Commit Boundaries

1. `refactor: migrate final mobile token debt`
   - Include the token, Comic, Player, and matching regression tests so the
     commit is independently green under focused checks.
2. `chore: retire token migration allowlist`
   - Include the fail-closed guard, audit-policy tests, deleted allowlist, and
     permanent documentation updates.

Both commits must be green before handoff. Tests may be authored before their
implementation inside the working tree, but do not create a red intermediate
commit and do not extend the expired date.
