# Mobile Maestro Smoke

This directory contains the native mobile runtime and regression flows for Maestro.

## Current Coverage

Maestro verifies that a development/native build for `com.lumoralingo.practice` can launch through the Expo development-client deep link and exercise anonymous, authenticated, seeded, and isolated mutation boundaries. The default bundle remains state-independent; backend-, fixture-, and mutation-dependent flows stay in separate manual/nightly tiers.

Available flows:

| Flow                                         | Command                                                                  | Coverage                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `smoke.yaml`                                 | `pnpm --filter @lumoralingo/mobile test:e2e:smoke`                       | Native app launch plus deterministic add-account shell assertion. State-independent.                                                                                                                                                                                                                                                                       |
| `auth-smoke.yaml`                            | `pnpm --filter @lumoralingo/mobile test:e2e:auth`                        | Add-account/login shell and connection settings smoke without network login/register success. State-independent.                                                                                                                                                                                                                                           |
| `register-smoke.yaml`                        | `pnpm --filter @lumoralingo/mobile test:e2e:register`                    | Anonymous registration shell smoke. Clears app state, opens the register route, verifies the create-account form, and returns to login without submitting. Not part of `test:e2e` because signed-in users are redirected away from normal auth routes.                                                                                                     |
| `authenticated-smoke.yaml`                   | `pnpm --filter @lumoralingo/mobile test:e2e:authenticated`               | Emulator/CI authenticated runtime smoke. Clears app state, signs in with the dev test account, then checks Settings, Review, Podcast, and Voice shells. Requires backend access and is not part of `test:e2e` yet.                                                                                                                                         |
| `authenticated-auth-routes-smoke.yaml`       | `pnpm --filter @lumoralingo/mobile test:e2e:authenticated-auth-routes`   | Emulator/CI signed-in auth-route guard smoke. Clears app state, signs in, verifies ordinary login/register routes redirect back to Home, and verifies add-account routes remain available for multi-account login. Requires backend access and is not part of `test:e2e` yet.                                                                              |
| `authenticated-content-smoke.yaml`           | `pnpm --filter @lumoralingo/mobile test:e2e:authenticated-content`       | Emulator/CI authenticated content/runtime smoke. Clears app state, signs in with the dev test account, then checks Library, Reading, Audiobook, Comics, and Stats shells without requiring fixture data. Requires backend access and is not part of `test:e2e` yet.                                                                                        |
| `authenticated-dictionary-lookup-smoke.yaml` | `pnpm --filter @lumoralingo/mobile test:e2e:authenticated-dictionary`    | Emulator/CI authenticated dictionary lookup smoke. Clears app state, signs in, searches `example`, and verifies local dictionary source results render. Requires backend dictionary sources and is not part of `test:e2e` yet.                                                                                                                             |
| `authenticated-diagnostics-smoke.yaml`       | `pnpm --filter @lumoralingo/mobile test:e2e:authenticated-diagnostics`   | Emulator/CI authenticated diagnostics smoke. Clears app state, signs in, then checks Review Debug, Memory Curve Debug, Analytics Debug, and Podcast OPML tool shells. Requires backend access and is not part of `test:e2e` yet.                                                                                                                           |
| `authenticated-interactions-smoke.yaml`      | `pnpm --filter @lumoralingo/mobile test:e2e:authenticated-interactions`  | Emulator/CI authenticated lightweight interaction smoke. Clears app state, signs in with the dev test account, then taps fixture-free Podcast tabs, the sentence Review Queue entry, and Settings add-account. Requires backend access and is not part of `test:e2e` yet.                                                                                  |
| `authenticated-learning-smoke.yaml`          | `pnpm --filter @lumoralingo/mobile test:e2e:authenticated-learning`      | Emulator/CI authenticated learning-surface smoke. Clears app state, signs in, then checks Dictionary, Sentence Study entry, Weak Points filters, Voice mode selection, and Voice Lab diagnostics without starting paid/provider actions. Requires backend access and is not part of `test:e2e` yet.                                                        |
| `authenticated-logout-smoke.yaml`            | `pnpm --filter @lumoralingo/mobile test:e2e:authenticated-logout`        | Emulator/CI authenticated logout smoke. Clears app state, signs in, opens Settings, logs out locally, and verifies the auth shell returns. Requires backend access and is not part of `test:e2e` yet.                                                                                                                                                      |
| `authenticated-navigation-smoke.yaml`        | `pnpm --filter @lumoralingo/mobile test:e2e:authenticated-navigation`    | Emulator/CI authenticated tab-navigation smoke. Clears app state, signs in, then taps Home, Library, Review, Stats, and Settings through the bottom tab bar instead of deep links. Requires backend access and is not part of `test:e2e` yet.                                                                                                              |
| `authenticated-player-smoke.yaml`            | `pnpm --filter @lumoralingo/mobile test:e2e:authenticated-player`        | Emulator/CI authenticated unified-player route smoke. Clears app state, signs in, opens podcast and audiobook player deep links, and verifies stable player shell, focus/intensive mode switch, empty-transcript, and missing-content states without playing media or requiring seeded content. Requires backend access and is not part of `test:e2e` yet. |
| `authenticated-settings-smoke.yaml`          | `pnpm --filter @lumoralingo/mobile test:e2e:authenticated-settings`      | Emulator/CI authenticated Settings coverage. Clears app state, signs in, then opens the Settings index and every split settings route through stable screen identifiers. Requires backend access and is not part of `test:e2e` yet.                                                                                                                        |
| `authenticated-i18n-rtl-smoke.yaml`          | `pnpm --filter @lumoralingo/mobile test:e2e:authenticated-i18n`          | Emulator/CI UI-locale acceptance. Normalizes the app to English, switches through the real language picker to Arabic, verifies translated RTL UI after reload, and restores the system-language preference. Requires backend access and a clearable device; not part of `test:e2e`.                                                                        |
| `authenticated-real-content-smoke.yaml`      | `pnpm --filter @lumoralingo/mobile test:e2e:authenticated-real-content`  | Emulator/CI authenticated real-content smoke. Clears app state, signs in with the dev test account, then opens deterministic seeded Reading, Visual Reading, and Audiobook content. Requires an isolated seeded `CONTENT_ROOT`, rebuilt content index, backend access, and is not part of `test:e2e` yet.                                                  |
| `authenticated-epub-css-semantics.yaml`      | `pnpm --filter @lumoralingo/mobile test:e2e:epub-css-semantics`          | Seeded EPUB semantic-CSS acceptance. Verifies canonical visible/hidden text in the reader, then inspects all six resolved native styles through the live React Native DevTools runtime. Requires isolated seeded content, backend access, Metro, Argent, and a clearable emulator/CI device.                                                               |
| `authenticated-real-learning-smoke.yaml`     | `pnpm --filter @lumoralingo/mobile test:e2e:authenticated-real-learning` | Emulator/CI authenticated seeded learning smoke. Clears app state, signs in, opens deterministic seeded Reading content through Sentence Study, and verifies the detail/overview/start surface without recording Clear/Unclear progress. Requires seeded content and backend access; not part of `test:e2e` yet.                                           |
| `authenticated-learning-mutation.yaml`       | `pnpm test:mobile:learning-mutation-e2e`                                 | Isolated PostgreSQL learning-mutation acceptance flow. The controller creates a run-owned database and content root, starts the real Backend, taps Sentence Study **Clear**, verifies Sentence 2 in Mobile, verifies exact persisted progress through the public API, and cleans up. No external provider calls.                                           |
| `authenticated-real-library-smoke.yaml`      | `pnpm --filter @lumoralingo/mobile test:e2e:authenticated-real-library`  | Emulator/CI authenticated seeded Library smoke. Clears app state, signs in, verifies the four Library categories, and opens deterministic Books and Audiobook fixtures through their domain-owned hubs. Requires seeded content and backend access; not part of `test:e2e` yet.                                                                            |
| `authenticated-stats-smoke.yaml`             | `pnpm --filter @lumoralingo/mobile test:e2e:authenticated-stats`         | Emulator/CI authenticated Stats smoke. Clears app state, signs in, checks Stats granularity controls, and verifies the Analytics Events debug link from the Stats screen. Requires backend access and is not part of `test:e2e` yet.                                                                                                                       |
| `reading-smoke.yaml`                         | `pnpm --filter @lumoralingo/mobile test:e2e:reading`                     | Launch smoke plus `lumoralingo://reading` route assertion. State-independent.                                                                                                                                                                                                                                                                              |
| `route-guard-smoke.yaml`                     | `pnpm --filter @lumoralingo/mobile test:e2e:anonymous-routes`            | Anonymous-only deep-link auth guard smoke for podcast tabs/detail/player, review, dictionary, reading/detail, Sentence Study/detail, Weak Points, settings, voice, stats, library/nav, content detail/player routes, diagnostics, design-system redirect, and legacy books redirects. Requires clearable app state, fresh install, or CI emulator.         |
| State-independent flows                      | `pnpm --filter @lumoralingo/mobile test:e2e`                             | Runs `smoke.yaml`, `auth-smoke.yaml`, and `reading-smoke.yaml`.                                                                                                                                                                                                                                                                                            |

This layer does not replace mobile Jest/Vitest behavior tests, mobile route contract tests, Web Playwright smoke tests, or desktop runtime E2E. It intentionally avoids broad product flows until CI has stable native build/device provisioning.

## Prerequisites

- Install Maestro 2.10.0 or newer outside pnpm: https://maestro.mobile.dev/getting-started/installing-maestro. Confirm with `maestro --version`.
- Start an iOS simulator or Android emulator, or connect a physical device.
- Install and launch a development/native build for `com.lumoralingo.practice`.
- Use `pnpm --filter @lumoralingo/mobile android` or `pnpm --filter @lumoralingo/mobile ios` to create a native build when needed.
- Start Metro for the dev client before running Maestro: `pnpm --filter @lumoralingo/mobile start`.
- On Android, ensure Metro is reachable from the device with `adb reverse tcp:8081 tcp:8081`. The package scripts run this automatically and are therefore Android-oriented.
- For `authenticated*.yaml`, start the local backend on port 8000 and ensure Android can reach it with `adb reverse tcp:8000 tcp:8000`; the authenticated package scripts run both the Metro and backend reverses automatically.
- Authenticated flows sign in with the local dev account through the dev-only `maestroLogin=dev-admin` prefill and `login-submit-button`, then submit the real login request. They use `clearState`, so run them only on a clearable emulator or CI device where deleting `com.lumoralingo.practice` app data is expected.
- `authenticated-real-content-smoke.yaml` and `authenticated-epub-css-semantics.yaml` also require deterministic local content seeded into the same backend `CONTENT_ROOT` used by the running server. Use an isolated content root rather than your personal learning library.
- `test:e2e:authenticated-live-library` is a non-destructive live-backend acceptance flow. The device must already be signed in to the target account; the flow does not clear state or store credentials.
- Verify the focused app id is `com.lumoralingo.practice`; the smoke flows do not target Expo Go.
- Physical or wireless Android devices may deny Maestro `clearState` because it calls `pm clear com.lumoralingo.practice`, which requires `android.permission.CLEAR_APP_USER_DATA`. The state-independent local smoke flows do not use `clearState`; keep state reset flows such as `authenticated-smoke.yaml` for a fresh install, clearable emulator, or CI device where app data can be cleared safely.
- The preferred mutation command additionally requires a PostgreSQL role that can create and drop databases. It derives only connection coordinates from `LUMORA_MAESTRO_POSTGRES_URL`, `DATABASE_URL`, or `.env`; it never migrates or mutates the configured database itself.

## Run

```powershell
pnpm --filter @lumoralingo/mobile test:e2e
pnpm --filter @lumoralingo/mobile test:e2e:smoke
pnpm --filter @lumoralingo/mobile test:e2e:auth
pnpm --filter @lumoralingo/mobile test:e2e:register
pnpm --filter @lumoralingo/mobile test:e2e:authenticated
pnpm --filter @lumoralingo/mobile test:e2e:authenticated-auth-routes
pnpm --filter @lumoralingo/mobile test:e2e:authenticated-content
pnpm --filter @lumoralingo/mobile test:e2e:authenticated-dictionary
pnpm --filter @lumoralingo/mobile test:e2e:authenticated-diagnostics
pnpm --filter @lumoralingo/mobile test:e2e:authenticated-interactions
pnpm --filter @lumoralingo/mobile test:e2e:authenticated-learning
pnpm --filter @lumoralingo/mobile test:e2e:authenticated-logout
pnpm --filter @lumoralingo/mobile test:e2e:authenticated-navigation
pnpm --filter @lumoralingo/mobile test:e2e:authenticated-player
pnpm --filter @lumoralingo/mobile test:e2e:authenticated-settings
pnpm --filter @lumoralingo/mobile test:e2e:authenticated-i18n
pnpm --filter @lumoralingo/mobile test:e2e:authenticated-stats
pnpm --filter @lumoralingo/mobile test:e2e:authenticated-real-content
pnpm --filter @lumoralingo/mobile test:e2e:epub-css-semantics
pnpm --filter @lumoralingo/mobile test:e2e:authenticated-real-learning
pnpm --filter @lumoralingo/mobile test:e2e:authenticated-real-library
pnpm --filter @lumoralingo/mobile test:e2e:authenticated-live-library
pnpm test:mobile:learning-mutation-e2e
pnpm --filter @lumoralingo/mobile test:e2e:reading
pnpm --filter @lumoralingo/mobile test:e2e:anonymous-routes
pnpm --filter @lumoralingo/mobile test:e2e:anonymous-regression
pnpm --filter @lumoralingo/mobile test:e2e:authenticated-regression
pnpm --filter @lumoralingo/mobile test:e2e:seeded-regression
pnpm --filter @lumoralingo/mobile test:e2e:mutation-regression
```

Use `pnpm test:mobile:learning-mutation-e2e` for normal mutation acceptance. It provisions and removes the database, account, content index, Backend, and adb mapping automatically. The Mobile-package `test:e2e:learning-mutation` and `test:e2e:mutation-regression` commands run the YAML directly and are only for harness development when an equivalent isolated runtime is already prepared; do not point them at a normal development Backend.

`test:e2e` runs only the state-independent local flows: launch, auth/add-account, and reading. The focused aliases are for local diagnosis and still require the same running Metro server, installed dev client/native app, and connected simulator or device. On iOS-only machines, run Maestro directly after starting Metro, for example `maestro test maestro/smoke.yaml`, because the package scripts invoke Android device preparation and `adb reverse` first.

Regression bundles are intentionally split by dependency:

| Bundle                              | Includes                                                                                                                                                                       | Dependency boundary                                                                                                                                                                  |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `test:e2e:anonymous-regression`     | Default state-independent flows, registration shell, anonymous route guard.                                                                                                    | Metro and a clearable device/emulator for the clear-state flows; no backend.                                                                                                         |
| `test:e2e:authenticated-regression` | Backend-dependent authenticated shell, auth-route, content, dictionary, diagnostics, interactions, learning, logout, navigation, player, settings, Stats, and i18n/RTL smokes. | Metro, backend on `127.0.0.1:8000`, dev account, and a clearable device/emulator; no seeded content requirement.                                                                     |
| `test:e2e:seeded-regression`        | Seeded real content, EPUB CSS semantics, real learning, and real Library flows.                                                                                                | Everything required by authenticated regression plus isolated seeded `CONTENT_ROOT`, rebuilt content index, and an Argent-connected development runtime for native style inspection. |
| `test:e2e:mutation-regression`      | The state-changing Sentence Study Clear flow.                                                                                                                                  | A harness-owned PostgreSQL database, isolated filesystem roots, real Backend, deterministic account/content/cache seed, Metro, and a clearable Android test device.                  |

Every top-level Maestro flow should belong to exactly one of these regression dependency tiers. Reusable subflows live under `maestro/flows/` and are not bundled directly. When adding a new top-level `.yaml`, add the focused package script and place the flow in the matching bundle in the same change so nightly coverage cannot silently drift.

Android package flows that use `inputText` must run `maestro:prepare-device` first. It disables the emulator stylus handwriting surface and selects the deterministic AOSP Latin IME before Maestro text entry. The click-only learning-mutation flow is the intentional exception: its credentials are dev-prefilled and every action is a tap, so requiring a particular installed keyboard would reduce device portability without improving coverage.

Top-level flows reuse `flows/open-dev-client.yaml`; authenticated flows additionally reuse the dev-account login and English-locale normalization subflows. Locale normalization uses stable tab, Settings-screen, and language-picker test IDs plus the visible `English (United States)` option, so translated startup copy does not make the authenticated suite nondeterministic. The i18n/RTL flow restores `Follow system` before it exits.

Regression bundles pass multiple flow files to one `maestro test` invocation instead of starting a new Maestro process for each file. This reduces Android driver restarts during long runs; keep focused scripts separate for diagnosis. The default `test:e2e` bundle follows the same single-process rule.

`authenticated-smoke.yaml`, `authenticated-auth-routes-smoke.yaml`, `authenticated-content-smoke.yaml`, `authenticated-dictionary-lookup-smoke.yaml`, `authenticated-diagnostics-smoke.yaml`, `authenticated-interactions-smoke.yaml`, `authenticated-learning-smoke.yaml`, `authenticated-logout-smoke.yaml`, `authenticated-navigation-smoke.yaml`, `authenticated-player-smoke.yaml`, `authenticated-settings-smoke.yaml`, `authenticated-stats-smoke.yaml`, and `authenticated-i18n-rtl-smoke.yaml` are intentionally excluded from `test:e2e` until they are proven stable on the prepared emulator/CI runtime. They depend on clearable app state, Metro on `127.0.0.1:8081`, backend on `127.0.0.1:8000` through Android reverse, and the dev test account existing in that backend. The auth-route, logout, content, dictionary, diagnostics, learning, navigation, player, settings, stats, and interaction smokes assert stable shells and local control state; they avoid destructive account actions, file import, recording, provider TTS/STT/LLM calls, export/share sheets, and other external-service paths.

## Real Content Seed

`authenticated-real-content-smoke.yaml` is the first real-business-flow mobile E2E layer. It expects the backend to expose deterministic seeded content:

- `Mobile E2E Reading Fixture` as an EPUB under `library/books`, with linked CSS for emphasis, strong, underline, strikethrough, super/subscript, and hidden text.
- `Mobile E2E Comic` as a CBZ under `library/comics`.
- `Mobile E2E Audiobook` under `library/audiobooks`.

Recommended local setup uses an isolated content root so assertions are not affected by a developer's normal library:

```powershell
$env:CONTENT_ROOT = "C:\Users\$env:USERNAME\AppData\Local\Temp\lumoralingo-mobile-e2e-content"
uv run python scripts/seed_mobile_e2e_content.py --content-root $env:CONTENT_ROOT --force
uv run python scripts/rebuild_content_index.py --scope all
```

The same preparation can be run with the helper script:

```powershell
./scripts/prepare_mobile_real_content_e2e.ps1
```

The helper script also rebuilds the shared content index. Start or restart the backend with the same `CONTENT_ROOT` printed by the script before running Maestro; otherwise the app can list seeded Reading content from the rebuilt index while the backend cannot open the EPUB file.

Start the backend with the same `CONTENT_ROOT`, then start Metro and run:

```powershell
pnpm --filter @lumoralingo/mobile test:e2e:authenticated-real-content
pnpm --filter @lumoralingo/mobile test:e2e:epub-css-semantics
pnpm --filter @lumoralingo/mobile test:e2e:authenticated-real-learning
pnpm --filter @lumoralingo/mobile test:e2e:authenticated-real-library
```

The EPUB CSS flow leaves the native reader open and then runs `scripts/verify_mobile_epub_css_semantics.mjs`. The verifier reads resolved styles from the live React Native DevTools fiber tree, checks all six approved semantics, rejects both hidden-text markers, and writes evidence under `.local/e2e-css-evidence/`. This is a local/nightly acceptance gate and requires the dev client to remain attached to Metro; it does not call the production EPUB CSS resolver.

The seed step writes files only; the rebuild step refreshes the local Reading shelf and updates the persistent content index that Reading and Visual Reading use. Audiobook discovery reads the seeded directory directly.

The real-Library smoke verifies that Books, Audiobooks, Podcasts, and Comics share the Library category navigation while retaining their domain-owned hubs. It opens the seeded Book detail and the unified Audiobook library, then checks Podcast and Comic routing. The live-backend flow under `maestro/flows/authenticated-live-library-smoke.yaml` separately verifies that an already-authenticated account can see its RSS-subscribed audiobook without storing credentials in the repository.

Sentence Study detail requests an overview automatically. The real-learning smoke treats the generated overview, the still-generating overview shell, or the completed-session view as acceptable evidence that the seeded article detail route loaded, and intentionally avoids `Clear` / `Unclear` because those persist user learning progress and can make repeated runs stateful. The separate `authenticated-learning-mutation.yaml` flow is allowed to press **Clear** only because `scripts/run_mobile_learning_mutation_e2e.py` gives it a fresh database and account, verifies the write through `GET /api/sentence-study/{source_id}/progress`, and drops that database on every exit path.

`auth-smoke.yaml` opens `lumoralingo://auth/add-account`, which signed-in and anonymous users are both allowed to view. It validates the login/add-account shell and connection settings, but intentionally does not navigate to registration or depend on an anonymous session.

`register-smoke.yaml` is separate because regular auth routes are anonymous-only. A signed-in app state redirects `/auth/register` back to Home, while `/auth/add-account` remains available for multi-account login. Keep register coverage in a clear-state flow and do not add it to the default state-independent `test:e2e` bundle.

`authenticated-auth-routes-smoke.yaml` covers the inverse signed-in auth boundary. Ordinary `/auth/login` and `/auth/register` should redirect away from the auth stack, but `/auth/login?mode=add-account` and `/auth/add-account` must still render the add-account shell so multi-account login remains reachable.

`authenticated-logout-smoke.yaml` covers the local session exit path. It is safe to repeat because it clears app state first, signs in with the dev test account, and only removes the local active session before asserting the login shell.

`authenticated-stats-smoke.yaml` covers Stats controls that do not write user data. It taps Day/Week/Month and the Stats page's Analytics Events debug link, but intentionally avoids Export Learning Trends because native share sheets are OS-controlled and not useful as a stable product regression assertion.

`authenticated-player-smoke.yaml` covers the signed-in unified player routes without requiring media fixtures. Podcast player checks use a synthetic non-numeric content id so the shell can render a deterministic empty transcript and unavailable-audio state without a backend episode lookup. Audiobook player checks use a deliberately missing fixture id and accept the missing-content state. Keep playback controls, session mutations, and seeded audiobook assertions in dedicated fixture-owned flows.

The route guard flow intentionally asserts that unauthenticated protected routes land back on the auth screen. It uses concrete mobile routes such as `review-queue`, `sentence-study`, `weak-points`, `podcast/downloads`, `podcast/opml`, dynamic detail/player routes, and `performance/analytics-debug` rather than web-only route names, and includes `/books` plus `/books/some-file` to cover the legacy redirects to Sentence Study before the auth guard sends anonymous users to login. Dynamic guard checks use synthetic IDs because fixture existence is irrelevant: anonymous users should be redirected before route data loading matters. Run it only on a fresh install, a device/emulator where app state can be cleared, or CI emulator setup that resets state before Maestro starts.

## Gate Policy

The Phase 1 Maestro smoke is manual/nightly only. It is not a required PR gate until CI has a prepared simulator/device and stable native build provisioning.

Current E2E gate split:

| Layer               | Status                                  |
| ------------------- | --------------------------------------- |
| Web Playwright      | Required in `Frontend Mobile Tests` CI. |
| Mobile Maestro      | Manual/nightly only. Not a PR gate.     |
| Desktop runtime E2E | Separate desktop workflow/script.       |

The flow targets the development/native app id from `apps/mobile/app.json`. If only Expo Go is available, use a separate non-required local flow with the Expo Go app id and a `lumoralingo://` deep link; do not replace this native-build smoke with an Expo Go-only flow.

Run Maestro flows sequentially per emulator. Parallel Maestro runs against the same Android device can fight over app state, input, and debug-log files, producing false failures such as `DEADLINE_EXCEEDED` or locked debug artifacts.

Long regression bundles can also hit a transient Maestro Android driver `DEADLINE_EXCEEDED` during text input even when the app is healthy. Before changing product code or selectors, rerun the failed flow by itself; if the isolated flow passes, treat the bundle failure as device/driver instability.

The state-independent local launch smokes use `launchApp` before the Expo dev-client deep link. This keeps the native app in the foreground when a previous clear-state or authenticated run leaves Android on the launcher, while still avoiding `clearState`. After the dev-client link, prefer a deterministic product deep link such as `lumoralingo://auth/add-account` before the route assertion; Android can occasionally sit on a blank dev-client surface even though subsequent product deep links work.

Prefer stable screen titles, section titles, buttons, tabs, and short control labels for assertions. TextInput placeholders and long wrapped helper copy are not consistently exposed as visible text to Maestro across React Native versions and font/layout states; use them only as optional context, not as the proof that a route loaded.

Authenticated login flows open `lumoralingo://auth/add-account?maestroLogin=dev-admin`, wait for `admin@test.com`, and tap `login-submit-button`. Keep the dev-only prefill gated on `__DEV__`; it avoids Android soft-keyboard instability while still submitting the real backend login request. Keep `login-email-input` and `login-password-input` on the mobile login inputs for manual and non-prefill coverage, but do not make regression bundles depend on typing the dev-account credentials through `inputText`.

The shared login flow conditionally disables Expo's floating `Tools` button after authentication. On narrow devices that development-only overlay covers top-right product controls such as Podcast tabs and unified-player session tools, so leaving it enabled produces false taps into the Expo menu instead of the app. The helper skips this step when the current development client does not expose the overlay.

Authenticated clear-state flows should not wait for the default post-dev-client screen before opening the login deep link. After `clearState`, Android may show a blank Expo dev-client transition surface long enough for a first-screen assertion to fail, while `lumoralingo://auth/add-account?maestroLogin=dev-admin` still routes correctly. Reissue the login deep link after optional `Continue`/`Wait`/`Close` prompt taps so a late Expo development menu cannot swallow the first route.

When a section contains the actual control being asserted below the fold, scroll to the control, not just the section heading. On smaller emulator viewports a heading such as `LLM Loop Test` can be visible while its action button is still below the viewport.

Long React Native settings lists may expose offscreen rows in the Maestro hierarchy. If `scrollUntilVisible` reaches a heading but the row assertion still fails, use explicit `swipe` steps through the tall list and assert the final visible row/control.

For seeded Reading detail flows, prefer the visible `BACK|Back` control over a raw hardware `back` command. The reader can keep focus and scroll state inside the detail view, so a hardware back may leave the next list assertion searching from the sentence viewport.

For tab navigation coverage, tap the visible bottom-tab labels and assert the destination page's stable title or short empty/loading state. Avoid asserting Home dashboard counts, random source preview order, or long generated descriptions because they are backend-data dependent and can make a navigation smoke fail for reasons unrelated to routing.

Dictionary lookup coverage should assert stable lookup structure such as the queried word, ready source labels, and part-of-speech/section labels. Avoid asserting exact definition prose or translation text; dictionary artifact updates can legitimately improve wording without breaking the mobile lookup path. Standalone dictionary search passes an empty sentence context, so it should not depend on AI explanation or image generation provider output, but lookup logging can still write lightweight vocabulary history for the dev account.

Android emulator images may show a system handwriting/stylus onboarding sheet or a non-Latin input method when a `TextInput` is focused. If active, Maestro `inputText` can target that system surface, hang, or transliterate a fixture value. Keep `maestro:prepare-device` in package scripts whose flows actually type; those test images must provide `com.android.inputmethod.latin/.LatinIME`. Do not add that dependency to click-only flows. For additional text-entry surfaces, close any visible system `Cancel` action and refocus the intended input before typing.

After `clearState` plus Expo dev-client cold start, Android can briefly show an app-not-responding dialog even when the app has rendered behind it. Keep `Wait` as an optional startup tap in clear-state flows so this transient system dialog does not mask the product screen.
