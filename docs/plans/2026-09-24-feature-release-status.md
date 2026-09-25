# Shared Feature Release Status: Comics as the First Integration

Status: Implemented. Verification results are recorded below.

## Goal and Decisions

Use a small mechanism to control exposure of features that are not ready for general release. Web, Mobile, and Desktop use the same availability rule for navigation, Home, direct routes, and page mounting.

The product has not launched, so these rules can be established before the first release without compatibility branches for older clients, a phased migration, or parallel policies. Existing development and internal-test data must be preserved. Beta features default to off in every build; internal testers opt in through Settings. Different defaults for different builds can be added later if there is a concrete need.

**Beta is a release status.** The current requirement needs only `hidden / beta / public`, without separate models for maturity, audience eligibility, permissions, or remote policy.

| Release status | Beta features off       | Beta features on                                             |
| -------------- | ----------------------- | ------------------------------------------------------------ |
| `hidden`       | Hidden and inaccessible | Hidden and inaccessible                                      |
| `beta`         | Hidden and inaccessible | Visible and available, with a Beta label on category entries |
| `public`       | Visible and available   | Visible and available                                        |

The Beta setting is one global client preference stored on the current device. It expresses the user's willingness to try features still under testing. It does not represent an account permission and requires neither server authorization nor synchronization across devices.

Comics starts as `beta`: it is hidden by default on every client, and users and internal testers can enable it in Settings. Set it to `hidden` if a release must keep Comics inaccessible even when the user has enabled Beta features.

## Architecture Before This Change

| Existing location                                                                   | Relevant behavior                                                                                                                                      |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `apps/web/src/App.tsx`                                                              | `/comic` and `/comic/:itemId` had authentication guards only. The independent `VITE_AUI_ENABLED` flag did not provide a shared product feature policy. |
| `apps/web/src/components/library/LibraryCategoryNav.tsx`                            | Books, Audiobooks, and Comics formed a fixed category list.                                                                                            |
| `apps/web/src/views/NavDashboard.tsx`                                               | Home categories, previews, Continue items, and setup actions could all lead to Comics.                                                                 |
| `apps/mobile/app/(tabs)/library.tsx`                                                | `mountAllPages` mounted all three categories in advance. Hiding a category label alone would still mount Comic Library and fetch its data.             |
| `apps/mobile/app/comic/index.tsx` and `[itemId].tsx`                                | Independent file routes mounted comic screens directly. `/library?category=comics` also selected the category.                                         |
| `apps/mobile/src/features/nav/screens/NavScreen.tsx`                                | Home previews, Continue items, and setup actions included Comics.                                                                                      |
| `packages/shared/src/hooks/useNavigationReadModel.ts`                               | Both clients already shared Home data reads, while some display assembly remained in each client.                                                      |
| `apps/web/src/context/GlobalContext.tsx` and `packages/store/src/modules/settings/` | Existing Web and Mobile settings persistence could store the local Beta preference.                                                                    |
| `apps/desktop/scripts/build-sidecar-backend.mjs`                                    | Packaging builds `@lumoralingo/web` and includes the Web output in the sidecar, allowing Desktop product UI to reuse the Web rule.                     |
| `apps/mobile/eas.json`                                                              | Development, preview, and production builds already existed. All use the same initial Beta default, so no EAS configuration change is needed.          |

Product classification is already defined: Books contains EPUB and PDF, while Comics contains comics and image stories. Home's `visual-reading` collection key is an older internal identifier whose displayed title is already Comics. It is no longer a shared category for PDF and comics. The backend Home projection places PDF under `reading`, and PDF Continue items also use `source_collection_id="reading"`.

The normal Mobile PDF route uses `features/pdf-webview/WebViewPdfReaderScreen`. It falls back to `/pdf-visual/[itemId]` only when that reader is unavailable. The fallback imports `PdfReaderScreen` from `features/visual-reading/ComicReaderScreen.tsx`. This is renderer reuse; PDF still belongs to Books. Release status applies to Comics product entry points. It requires no refactoring of that shared implementation and must not disable an entire directory based on its old name.

## Minimal Implementation

### 1. Shared Status Table and Pure Rule

The status table and availability rule live in `packages/shared/src/featureRelease.ts`, exported through `@lumoralingo/shared/feature-release`. Initially, only Comics is registered; other existing features remain available.

```ts
type FeatureReleaseStatus = "hidden" | "beta" | "public";
type FeatureId = "comics";

export const featureReleaseStatus: Readonly<
  Record<FeatureId, FeatureReleaseStatus>
> = {
  comics: "beta",
};

export function isFeatureEnabled(
  feature: FeatureId,
  betaEnabled: boolean,
): boolean {
  const status = featureReleaseStatus[feature];
  return status === "public" || (status === "beta" && betaEnabled === true);
}
```

Callers need only the feature ID and current Beta preference. Each platform uses a thin `useFeatureEnabled("comics")` adapter to read its existing settings and invoke the pure rule. The shared function does not access Vite, Expo, the DOM, or native storage.

Navigation metadata may add an optional `feature: "comics"` field to filter registered features consistently. Routes use the same rule. Avoid independent writable `visible`, `enabled`, and `isBeta` fields.

### 2. Reuse Settings Storage and Default to Off

Settings adds a "Try Beta features" toggle. When it is off, all `beta` features disappear from normal product entry points. There is no separate list of hidden features. When enabled, visible Beta category entries carry a label.

- Add one boolean preference, `betaFeaturesEnabled`, defaulting to `false`. Missing or invalid persisted values also normalize to `false`.
- Local development, internal preview, and production builds share this default. Internal testers opt in once; normal app restarts preserve the choice.
- No nullable "follow build default" value or precedence rule between build type and user choice is needed.
- Do not flash Beta content before local settings restore. Direct Beta routes wait for local settings readiness before allowing access or redirecting. `hidden` and `public` resolve immediately. This requires no network wait or additional application-wide startup gate.
- Reuse Web GlobalContext and the Mobile settings store as device preference owners. Do not add the setting to the server preference synchronization allowlist. Account changes on the same device retain the Beta choice; content continues to follow existing account isolation.

The initial implementation adds no Vite or Expo environment variables and changes neither EAS nor Desktop packaging. Client builds contain the shared status table. Before a release, the table determines whether Comics is `hidden`, `beta`, or `public`. The local Beta toggle takes effect immediately; changes to the status table take effect with a new client artifact.

If frequent reinstalls of internal preview builds later justify enabling Beta automatically, add a build default separately. Deferring that convenience keeps the current scope small; it is not a restriction imposed by the product's unreleased status.

### 3. Complete Comics Integration

| Surface                                                       | Behavior                                                                                                                                                                                                                                        |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web Library categories, Mobile category navigation, and Pager | Remove the Comics category and its page when unavailable. Preserve stable keys and component state for the remaining categories.                                                                                                                |
| Web `/comic` and `/comic/:itemId`                             | Check availability before mounting the comic page. Replace the route with `/library` when unavailable. Retain existing authentication guards.                                                                                                   |
| Mobile `/comic` and `/comic/[itemId]`                         | Protect both file routes with `FeatureRoute` and replace with Books when unavailable.                                                                                                                                                           |
| Mobile `/library?category=comics`                             | Normalize an unavailable category request to Books. Return safely to Books if a setting change makes the active category unavailable.                                                                                                           |
| Home on both clients                                          | Filter Comics categories, previews, Continue cards, and setup actions before computing visible counts, groups, empty states, and truncation.                                                                                                    |
| Comic Library / Reader data reads and tasks                   | Keep unavailable screens unmounted, preventing new comic catalog reads, cover prefetching, and OCR discovery. Stop subscriptions or scheduling for independently running comic polls through their domain owner. Equivalent PDF work continues. |
| Turning Beta off while enabled                                | Remove visible entry points immediately and exit protected screens. Preserve the domain's normal progress-saving cleanup.                                                                                                                       |

Connect the backend collection ID `visual-reading`, content type `comic`, and client feature ID `comics` through a few explicit mappings. Avoid scattered path guesses or substring checks. Existing fallback routing continues to handle unknown routes.

Home caches the raw backend projection, and `projectNavigationSummary` requires the complete four-category shape. Apply feature filtering in the display projection after reading the cache. Keep the `visual-reading` field in cached objects and keep release policy out of cache validators. Re-enabling Beta can reuse valid cached data.

Continue has an existing API limitation: the backend truncates the combined list before client filtering, so the visible list may contain fewer than five cards. Accept the shorter list initially. If a future requirement guarantees five visible cards, add an explicit backend filtering contract; repeatedly increasing the request limit cannot guarantee that result.

Hiding Comics does not delete comic files, caches, reading progress, notes, or historical learning facts, and does not change historical aggregate statistics.

## Scope and Tradeoffs

The initial change provides **client feature exposure control**: a status table, an availability rule, one preference, and integration with client entry points and routes.

- No database tables, configuration endpoints, administration UI, rollout percentages, or user allowlists are added.
- Existing content capabilities, such as OCR support, remain separate. Actual use must still satisfy existing capability and authentication requirements.
- This mechanism does not guarantee removal of feature code from APKs, Desktop packages, or Web bundles. Page availability and dependency pruning are separate concerns, especially because PDF reuses part of the comic reader implementation.
- The client setting does not enforce backend API authorization. A future requirement to deny API access must be enforced by the backend.
- Existing dedicated AUI, Storybook, and diagnostics switches remain outside this first integration. They can adopt the mechanism later if they share the same product semantics.

## Implementation and Validation

The implementation covers these steps:

1. Add the shared status table and rule, then connect the local Beta boolean with a default of off.
2. Integrate navigation, Home, and Comics routes on both clients; inspect Mobile Pager mounting and background work.
3. Add Beta settings and label copy to the existing production-language catalogs.
4. Update the Web navigation and Mobile architecture playbooks: filter categories by release status and pass only available pages to `mountAllPages`.
5. Run the complete frontend / Mobile gate for the change. First-release acceptance must also exercise default hiding and explicit opt-in in actual release artifacts.

Required behavior:

- By default, Home, Library, setup actions, Continue items, and direct links do not expose Comics.
- Enabling Beta makes Comics available in the same client; disabling it hides Comics again. The Beta toggle cannot enable a feature whose status is `hidden`.
- Tests use Home response fixtures containing both comics and PDF, together with existing cached data, so coverage does not depend on an empty library.
- Hidden Mobile categories do not mount, fetch catalogs, or discover new OCR work. Removing a category dynamically preserves the positions of the remaining pages.
- Fresh installs default to off. Both saved choices survive restart, with no content flash or premature redirect during settings restoration.
- PDF reading, Books, and Audiobooks remain unaffected by Comics status.
- Comic progress remains available after Beta is re-enabled.

## Implementation Record

- Shared release table and Home display projection: `packages/shared/src/featureRelease.ts`. Raw cached data remains intact. Continue filtering uses `source_type="comic"` and preserves PDF.
- Settings storage: Web `GlobalContext` and Mobile `packages/store`. `betaFeaturesEnabled` defaults to false, accepts only true as enabled, and is excluded from server preference synchronization. Settings and Beta category labels cover all 15 production languages.
- Both clients use `useFeatureEnabled` and `FeatureRoute` for page integration. Mobile Beta routes wait for local settings hydration. Desktop uses the same Web implementation.
- Mobile Pager mounts only available categories, realigns physical page positions when categories change, preserves the remaining categories' component state, and supports RTL.
- Both clients retire only comic OCR observation and polling, rejecting late observations after retirement. PDF polling continues. Accepted backend tasks, content, and reading progress are preserved.
- Coverage includes the release status matrix, cache filtering, settings restoration, direct access, disabling during use, Mobile mounting and RTL paging, and PDF OCR preservation. Browser test `e2e/feature-release.spec.ts` uses the actual settings control to verify off, on, restoration after reload, and off again.

The full browser suite also exposed an existing account admission defect after registration: automatic login did not bind the target account, leaving Home waiting for cache admission. `RegisterPage` now reuses the existing login account attempt, activation, and failure rollback flow; the registration E2E verifies it. Existing reader and playlist tests were aligned with current UI and API behavior. The statistics cache restart test explicitly waits for disk commits. No failing tests were skipped.

The commit hook's endpoint audit also found a direct origin read in Home's audiobook Continue handler. The handler now uses the existing `getRuntimeOrigin()` helper; the endpoint audit and all 34 Home behavior tests passed after that correction.

Verification results:

- `pnpm test:ci:full`: passed. All 16 fast-gate tasks succeeded, including shared/Web/Mobile tests, type checks, and lint. Browser E2E: 113 passed, 23 skipped under existing repository conditions, and no failures. This change added no skips.
- `pnpm --filter @lumoralingo/web build`: production build passed.
- `pnpm --filter @lumoralingo/mobile exec expo export --platform android --output-dir <temporary-directory>`: Android production JS / Hermes bundle export passed.
- All 15 locale catalogs, generated message types, and product-copy checks passed. Changed files passed Prettier and `git diff --check`.
- The local development backend's `/api/verify/health` returned HTTP 200 with `healthy`; the database was reachable.

Before release, verify default hiding, explicit opt-in, and preference persistence after restart using actual APK, iOS, and Desktop installation artifacts. Production JS builds and component/E2E tests do not replace acceptance testing of installed applications on devices.
