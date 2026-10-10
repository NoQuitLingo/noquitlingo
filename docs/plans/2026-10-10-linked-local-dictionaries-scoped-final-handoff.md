# Linked local dictionaries — five-item scoped continuation handoff

## Subsequent continuation outcome

The continuation after this stop point is now recorded in [Scoped continuation results](2026-10-10-linked-local-dictionaries-scoped-final-results.md). The user-selected ordinary-account packaged Windows cold-offline route passed; the separate LocalProfile failure is retained. Focused Android safety/privacy, light-theme/transcript, and large-source sanity checks are recorded with explicit coverage limits, and owned cleanup is complete. Normal releases remain disabled, catalogs remain `qualified: false`, and full original P5 is not complete.

The remaining sections preserve the original handoff's historical stop point and instructions, not the current running-service or credential state. Its owned temporary credentials, mappings, processes, and Windows user-data profiles have since been retired; do not reuse the old PIDs or assume its private files still exist.

## Stop point and user intent

The user approved **five pragmatic tasks**, explicitly rejecting over-engineering:

1. Fix misleading dictionary-popup feedback after Android background/resume.
2. Verify a genuine packaged Windows cold-offline Reading/dictionary journey.
3. Check a small failure/privacy checklist: revoked access, dictionary replacement using disposable files, interrupted indexing, logout/account switch, and no automatic dictionary/TTS word transmission under local-only policy.
4. Two actual Android UI spot checks: light-theme readability/images and lookup from an existing podcast/audiobook transcript.
5. Basic large-dictionary/large-entry responsiveness and repeated-popup memory sanity, not a formal benchmark campaign.

Task 1 is complete. Task 2 has a genuine package built, but its actual journey is **not yet run**. Tasks 3–5 remain pending.

The user then requested an immediate handoff because context compaction failed: retrieve the subagent result and write this document **without any other tool use**. Accordingly, no further checks, cleanup, formatting, commit, branch import, or task-status changes were performed after that request. This document is freshly written and not yet whitespace/link/formatter verified.

**Normal releases remain disabled; catalogs remain `qualified: false`. Full original P5 is not complete. No push, PR, merge, deployment, dependency upgrade, or git worktree was performed.**

## Repository ownership

Work in the independent clone:

- `C:/workspace/lumoralingo-mdict-p5`
- Branch: `feat/linked-local-dictionaries-windows-p5`
- HEAD at start of this continuation: `e2cc87edccceb7399511167a7d7bc009d6408ca5`
- Base local dev: `ddd1063e6af9d37f64a92d63b5a467b850d8be2e`

Do not switch or reset the primary checkout:

- `C:/work/lumoralingo` is on `dev` at the base above.
- At this continuation's preflight it had a user modification to `docs/plans/2026-10-08-all-client-local-first-runtime-audit.md`.
- Preserve that modification, the primary index, all working files, and any newer concurrent changes.
- Baseline of primary HEAD/dev/feature ref/index/status and hashes of all 5,402 tracked files: `tmp/linked-dictionaries-windows-p5/scoped-final/primary-before.json` in F.
- No new feature commits or ref import were made in this continuation.

The last confirmed F Git status before this handoff had exactly two modified tracked source files:

- `packages/shared/src/hooks/useDictionaryPresentation.ts`
- `packages/shared/src/hooks/useDictionaryPresentation.test.tsx`

This handoff is an additional new file. Builds reported zero tracked-file drift; ignored build/evidence files are expected.

Root constraints still apply: no implementation delegated to subagents without explicit user permission, no worktrees, preserve dirty user work, and keep verification change-scoped. Subagents here only located code or ran parent-owned build/validation scripts; they did not edit application code.

## Completed: small background/resume fix

### Cause and change

Android correctly retires its presentation capability/WebView on background:

- `apps/mobile/modules/local-dictionaries/android/src/main/java/expo/modules/localdictionaries/LocalDictionariesModule.kt`: `OnActivityEntersBackground` → `presentations.setForeground(false)`.
- `DictionaryPresentation.kt`: closes admission, rotates epoch, cancels presentation work, stops audio and retires the view.
- `LocalDictionaryView.kt`: emits a capability-bound `retired` event and destroys the WebView.

The native event has no retirement reason. The shared hook previously mapped **every** `retired` event to `source-changed`, producing false advice to refresh a folder.

The small shared-hook change treats `close` and `retired` alike:

- Clear presentation state/URL and any pending external-link confirmation.
- Retire/cancel the owned presentation.
- Invoke the existing `onClose` callback, dismissing the popup.
- Do not invent a source-change error.

Actual source revision/permission failures continue through the existing catalog checks and controlled recovery codes. No new lifecycle framework, protocol field, native-module change, or locale catalog was introduced.

Regression added to the existing hook test: a valid `retired` event closes the popup, removes the URL, reports no source-change code, closes the host capability, and ignores a subsequent stale action. Existing real source-replacement recovery test remains green.

### Focused verification

Run in F:

```bash
pnpm --filter @lumoralingo/shared test src/hooks/useDictionaryPresentation.test.tsx
pnpm --filter @lumoralingo/shared test src/hooks/useDictionaryPresentation.test.tsx src/localDictionaries/reader.test.ts src/localDictionaries/presentation/page.test.ts
pnpm --filter @lumoralingo/shared typecheck
```

- First regression run failed as intended: close callback received zero calls; retained in `scoped-final/resume/red.log`.
- Following focused run: **21 tests passed** across three files, including genuine replacement recovery.
- Shared typecheck passed.
- `git diff --check` passed for the then-current two-file change.
- Do not rerun the full frontend suite by default solely for this narrow fix. A full final gate may be justified if later work broadens source changes; previous rounds already ran full CI, but those are not fresh verification of this change.

### Fresh embedded Android APK

Parent-owned script:

`tmp/linked-dictionaries-windows-p5/scoped-final/resume/build-android.py`

Validator agent `97c2c394-d840-4f6` completed it successfully:

- Forced `:app:createBundleReleaseJsAndAssets --rerun-tasks` to avoid stale shared-workspace JS.
- Assembled the existing isolated arm64 release with offline Gradle and one worker.
- Bundle stage approximately 278 seconds; assembly approximately 383 seconds.
- All 5,592 tracked-file hashes matched before/after both stages.
- Only expected two source files remained dirty.

Installed only the owned `com.lumoralingo.practice.linkedoffline` variant using `adb install -r`, after pulling/verifying the exact installed old APK and matching signer. No data clear or other-variant replacement.

| Artifact                    | SHA-256                                                            |
| --------------------------- | ------------------------------------------------------------------ |
| New APK                     | `ecdcf55d0abf2de810c7f84929ef61a733e2c63784d63b2ab214a8e0ba5c909a` |
| New embedded JS             | `9678cbeb242db6e7bfd1741912c3b492d5352b6733039d5a837931b511d44b2c` |
| Native reader, unchanged    | `992a91324482cb602d89b75a30baee2fb0a71bbec0c1a6e0a591aa619805880d` |
| Matching signer certificate | `fac61745dc0903786fb9ede62a962b399f7348f0bb6f899b8332667591033b9c` |
| Exact installed old APK     | `af3fad8cb6d4d4b5dae35e320d044d7525a70994b6dbea73bcdeec200e7e0cb4` |

New artifact: `apps/mobile/android/app/build/outputs/apk/release/app-release.apk`.
Receipts, logs, installed-old backup and signature/badging evidence: `scoped-final/resume/android/`.

Build environment retained the existing separately gated identity:

- `LUMORALINGO_LINKED_DICTIONARIES_ACCEPTANCE=1`
- `LUMORALINGO_LINKED_DICTIONARIES_ACCEPTANCE_VARIANT=offline`
- Embedded default `EXPO_PUBLIC_API_BASE_URL=http://127.0.0.1:18891`
- `JAVA_HOME=D:/Program Files/Microsoft/jdk-17.0.17.10-hotspot`
- `ANDROID_HOME=C:/Users/operator/AppData/Local/Android/Sdk`

**The current normally selected UI account uses port 18893, not that embedded default.** See test-origin correction below.

### Physical phone result

Device: RMX3478, Android 16/API 36, serial `8fc6a211`.

On the rebuilt embedded release, using ordinary authenticated Reading and the real linked LDOCE files:

1. Opened actual `apple` entry in the normal dictionary modal.
2. Main-process native memory dump counted **one WebView**.
3. Pressed Home; background memory dump counted **zero WebViews**.
4. Foregrounded the same app; Reading was visible, popup dismissed, no false source-change feedback.
5. Tapped `apple` again; the actual definition and a new WebView returned **without folder refresh**.

Authoritative success receipts:

- `scoped-final/resume/result.json`
- `scoped-final/resume/unique-origin-popup.txt`
- `scoped-final/resume/unique-origin-resume.txt`
- `scoped-final/resume/unique-origin-reopened.txt`
- `scoped-final/resume/unique-memory-popup.txt`
- `scoped-final/resume/unique-memory-background.txt`

Earlier non-unique attempts and harness errors are not passing evidence.

## Important live environment: cleanup has NOT run

### Owned host processes

These were alive at the last observation. **Verify command line and ownership before stopping a PID; PIDs can be reused. Do not kill by port/name alone.**

| Process               | Last recorded PID | Listener / purpose                                                                         |
| --------------------- | ----------------- | ------------------------------------------------------------------------------------------ |
| Owned Uvicorn backend | `3928`            | Host `127.0.0.1:18890`, F `.venv/Scripts/python.exe`, factory `app.app_factory:create_app` |
| Owned Node relay      | `22028`           | Host `127.0.0.1:18893` → real backend 18890                                                |

Ownership records:

- `scoped-final/backend/owned-process.json`
- `scoped-final/backend/relay-process.json`
- Relay script: `scoped-final/backend/relay-owned.mjs`

Earlier relays PIDs `20580` and `30524` were stopped with ownership checks. Do not stop those PIDs again.

The new backend owns fresh SQLite/content/home under `scoped-final/backend/runtime/`. It was started with a sanitized environment, registration enabled, dictionary query mode local, TTS and OCR disabled, and refresh/prewarm disabled. No production or shared backend was mutated.

The relay is pass-through only, not a fake API. It records endpoint/method/status/timing, not headers, credentials, selected words, definitions or source paths. A temporary Reading observer additionally records booleans comparing the requested source to the owned source and an exact token string; different login-issued tokens can legitimately make `authMatchesOwned` false. Do not interpret that boolean as proof of another account.

### Device and mappings

- Last active foreground: owned `com.lumoralingo.practice.linkedoffline`, actual `apple` popup reopened after the successful resume check.
- App remains installed and signed in; do not clear/uninstall.
- Owned reverse currently added: `tcp:18893 → tcp:18893`.
- Owned earlier `tcp:18891` reverse was removed during origin correction.
- Preserve unrelated shared mapping: `localabstract:screen-sharing-agent-59982 → tcp:59982` (recorded as `UsbFfs` transport).
- No owned WebView debug forward was added in this continuation.
- No physical reboot was performed in this continuation.

Baseline radios/timeout, unchanged by this continuation so far:

```text
wifi_on=1
mobile_data=0
airplane_mode_on=0
screen_off_timeout=1800000
```

Initial foreground to restore at final cleanup:

`com.lumoralingo.mdictp0/.MainActivity`

Device/reverse/forward/package/activity/settings baseline receipts are under `scoped-final/baseline-*`.

### Secrets and accounts: exact scoped cleanup required

There are **live local-only diagnostic credentials**, never put them in conversation or tracked docs.

Private files under `scoped-final/backend/` include:

- `owned-env.private.json` — new instance environment/random key.
- `test-account.private.json` — ordinary account and returned login tokens.
- `second-account.private.json` — second ordinary account for the pending account-switch check.
- `argent-block.private.bin` — exact temporary block appended to the primary's ignored secrets file.

Temporary block is appended to:

`C:/work/lumoralingo/.argent/secrets.env`

It starts with `# owned scoped P5 checks begin` and ends with `# owned scoped P5 checks end`. Names:

- `ARGENT_SECRET_SCOPED_P5_EMAIL`
- `ARGENT_SECRET_SCOPED_P5_PASSWORD`
- `ARGENT_SECRET_SCOPED_P5_SECOND_EMAIL`
- `ARGENT_SECRET_SCOPED_P5_SECOND_PASSWORD`

Baseline path/existence/byte length/SHA-256: `scoped-final/backend/argent-secret-baseline.json`.

On cleanup, remove **only the exact block bytes** after checking one occurrence; verify unrelated bytes against the baseline, or preserve/report any concurrent additions rather than overwriting them. If file did not exist initially and the remainder is empty, handle that baseline explicitly. Retire/remove only these owned private credential files after normal logout and finished tests. Never sweep all `.argent` secrets or app data.

## Test setup, prior failures and verified correction

Parent-created ignored setup scripts:

- `scoped-final/preflight.py` — primary tracked/index/status and device baseline.
- `scoped-final/setup-backend.py` — reuses the earlier real-backend launch/upload sequence into a fresh state root, registers two ordinary accounts, starts a pass-through relay, appends the exact secret block.
- `scoped-final/type-owned.py` — slower native key-event fallback for owned email/password input, no clipboard or auth/cache injection.
- `scoped-final/observe-reading.py` — earlier relay observer/restart; **do not rerun blindly**, its original port assumptions predate the correction.

Do not rerun setup: duplicate-owner/account/secret safeguards intentionally fail; processes/accounts already exist.

### Reused-origin problem

Initial setup reused earlier test origin `http://127.0.0.1:18891` with a newly created database/user ID. Retained client account/cache/navigation state from the previous test instance then issued historical managed-book IDs. A correct Reading initially appeared but later showed `Book unavailable`; relay recorded both expected-source success and different-source 404 requests. The expected new source was separately verified via real authenticated API as 200.

Correction used an unused **new client origin `http://127.0.0.1:18893`**, forwarding to the same owned backend 18890. Chose it through normal Self-hosted sign-in options and signed in normally. No manual cache/auth seeding or app-data clearing. The successful resume/reopen sequence used this new origin. Record: `scoped-final/backend/origin-correction.json`.

Lesson: when recreating a diagnostic server's database while preserving client data, use a unique backend origin; stable `(backend,user)` identity must not silently be reused for a different test instance.

### Typing and UI evidence pitfalls

- Burst Argent/ADB credential typing dropped characters in the controlled RN input and caused one real `/api/auth/login` 422. Slower per-character native typing then succeeded. This was not fixed by weakening validation or injecting a token.
- `type-owned.py email` types the first account into the currently focused field; Android Enter focuses password; `type-owned.py password` then Enter submits. `--second` selects the second account. It clears/selects the focused field and prints only counts, not credentials.
- Argent secret placeholders were configured, but a successful typing-tool response alone did not prove that every character remained in the input.
- `mcp__argent` results contain image blocks. Do **not** `text(result)` on the whole object: it serializes image base64 and floods context. Print only text blocks; use the image helper for images.
- For authoritative UI snapshots, call `describe`, parse the JSON text block's `description`, and save that value. Some earlier automatic-after-action/harness snapshots were not reliable; the `unique-origin-*` snapshots use explicit describe and are authoritative.
- Current harness failure/partial receipts are retained; do not relabel earlier `Book unavailable`, typing 422, premature readiness or wrapper errors as passing.

### Real content and phone originals

Tiny redistributable EPUB was uploaded through the real managed API, then opened normally through Library → book details → Reading → chapter. Natural cache population, no fake successful requests.

Backend receipts:

- `scoped-final/backend/population-result.json`
- `managed-upload.json`, `owned-catalog.json`, `owned-units.json`
- `ordinary-http-events.json`, `relay-events.jsonl`
- `expected-reading-core.json`

Owned current item/source:

```text
item_id: managed-6afd3782-e2ce-4434-8692-fd6d325ffec6
source_id: epub:managed-6afd3782-e2ce-4434-8692-fd6d325ffec6@u8:0
```

Source text includes apple, US/us, A/a, apricot, Resilience and sanctuary.

Linked phone folder: `/sdcard/Download/LumoraMdictP0/`. Only read it; do not replace/delete originals or transfer another private corpus.

| Original                   | SHA-256 before this continuation's link                            |
| -------------------------- | ------------------------------------------------------------------ |
| `LDOCE6++ En-Cn V2-19.mdx` | `d5c77423436f08bdd6e275bc5f25b4fac0a1f2c3f74193295c19360e103f287d` |
| `LDOCE6++ En-Cn V2-19.mdd` | `6d4a00cd21df667f4e3dc4164d1b37ea063fbb011fbbe80e54b69009b64a4113` |
| `ldoce6ec.css`             | `6bdbdb04f1f6c8a5656738c952d965fac9fafcb4f56cc673f38e79dfd4bd8575` |

Receipt: `scoped-final/resume/originals-before.txt`. Final after-hashes have not yet been taken.

Linked through the real SAF picker and enabled in the native catalog. Observed at linking: originals 1,473,950,498 bytes; index 0 bytes. This continuation has not explicitly rebuilt the index. Catalog is app-profile owned; switching accounts must not unlink it. P0's separate grant must remain untouched.

## In progress: genuine Windows packaged offline journey

### Build result — complete, not runtime acceptance

Validator `c398d23e-b434-401` completed the parent-owned build script successfully. Its full result was retrieved immediately before writing this handoff.

Script:

`tmp/linked-dictionaries-windows-p5/scoped-final/windows/build.py`

It ran only:

1. Desktop typecheck: exit 0, ~13.8 s.
2. Desktop build: exit 0, ~15.6 s.
3. Native helper build: exit 0, ~5.9 s.
4. Normal `build:sidecar:backend`: exit 0, ~452.7 s. Builds actual Web production assets, freezes backend and dictionary service using isolated locked runtime dependencies, includes Web inside the backend executable, and probes bundled Windows SQLite.
5. Normal electron-builder Windows directory package: exit 0, ~28.3 s, `--publish never`, pinned local Electron 43.1.0 distribution.

No source drift across all five snapshots (5,592 files). Parent read `build-result.json`; agent reported no source/build-script edits, app launch, publishing, retries or unrelated suites.

Frozen SQLite evidence: 3.53.4, `release_eligible: true`, WAL, synchronous FULL, foreign keys, 200 concurrent updates, zero foreign-key violations, quick_check `ok`. Embedded Web/PDF worker contract passed.

Package root:

`C:/workspace/lumoralingo-mdict-p5/tmp/linked-dictionaries-windows-p5/scoped-final/windows/package/win-unpacked`

| Relative artifact                                      | Bytes     | SHA-256                                                            |
| ------------------------------------------------------ | --------- | ------------------------------------------------------------------ |
| `LumoraLingo.exe`                                      | 225449472 | `1de809db8dd39c6f2d457ca56d6fa9281ce6881c0f0cbd6363b4e2e670de480c` |
| `resources/backend/lumoralingo-backend.exe`            | 96136836  | `038733c712da9c2f36fe7edb3f57a39461e58a48996bf424b74154eb3e80e83f` |
| `resources/backend/lumoralingo-dictionary-service.exe` | 73603807  | `807be8fb071446a219403be51fe78fb924f8751b31be843619ac9a1d39c57120` |
| `resources/mdict/win32/x64/mdict-host.exe`             | 891392    | `1bf912f4b50fd05ebf198f8a70393284b81cbb0e4310a3f9d9f85f1a8a44b85b` |
| `resources/app.asar`                                   | 36790399  | `77e4814ad0bdeb5da297c6be7c54c6ec9fba206ece0e2e6614b4dc207c83116d` |

All logs/receipts/manifests are under `scoped-final/windows/`. This package is unsigned and not installed; no OS protocol/login-item registration was changed.

### Next action / minimal route to test

No Windows journey script has been authored or executed yet. Reuse existing mechanisms, not a new framework:

- `apps/desktop/scripts/local-recovery.e2e.mjs` demonstrates launching the **actual packaged executable**, isolated userData/appData, normal sidecars, real local profile and real managed EPUB upload.
- `apps/desktop/.tmp/linked-dictionary-runtime.mjs` demonstrates actual native dictionary/Reading/iframe image/audio/internal-link interaction and original integrity. **Its API/auth fixtures and external Web server must NOT be used as evidence for the new genuine offline gate.** Reuse only its UI/media observation patterns.
- `packages/native/mdict-reader/src/bin/mdict-fixture.rs` is the existing redistributable MDX/MDD/CSS generator; release binary exists at `packages/native/mdict-reader/target/release/mdict-fixture.exe`.
- Existing fixture has `apple` (image, local WAV, US entry link), `unseen` (distinct offline entry/image), case variants and duplicates. A tiny real EPUB containing `apple` and `unseen` can exercise actual Reading word taps. This is a real native reader over synthetic authored dictionary files, not licensed-corpus Windows qualification; report scope accurately. Large dictionary sanity can use the already permitted phone corpus in task 5.

Recommended attempt (a proposal, **not proven**):

1. Launch the new packaged app in an isolated persistent profile and unique loopback origin, with normal frozen sidecar and local-only runtime. Use actual `getLocalProfile` and managed upload API as in existing recovery E2E, or an ordinary account on a real owned backend. Do not seed auth/caches manually.
2. Open actual Library → Reading and let content and production service-worker shell cache naturally populate.
3. Link a disposable authored dictionary through normal UI; only the native folder chooser may be deterministically supplied by automation, as existing E2E does. Enable source/local-only lookup; verify actual image/audio and originals.
4. Close the app normally, confirming the owned frozen sidecar stops. Restart the same packaged profile/origin with `LUMORALINGO_DESKTOP_BACKEND_MODE=off` and dictionary sidecar off, without any test HTTP server. Attempt actual cached Reading and a previously unqueried word. Confirm backend listener is absent and images/audio remain local.
5. Unlink and compare every original byte/name. Keep normal release flags off.

Relevant runtime facts already inspected:

- Complete packaged SPA assets live **inside frozen backend**, not Desktop `out/renderer`.
- `apps/web/src/lib/browserAssets.ts` registers `/sw.js` in production, including Desktop; registration alone is not proof of offline assets. Await actual active/controller/precache readiness before terminating backend.
- `apps/desktop/src/main/managedBackend.ts` `startIfNeeded` skips starting/probing a service for `off` or `external` mode.
- `apps/desktop/src/main/index.ts` `loadWindowUrl` still loads the configured URL, retries failure, then presents recovery. Natural service-worker shell restoration may support cold backend-stopped launch; **this has not been proved**.
- If cold backend-stopped launch fails because the shell is served by Python and assets are unavailable, preserve the actual failure and ask about the boundary. Do not silently redefine “backend stopped” as “network disconnected with local backend running,” or build a new static server architecture without a concrete decision.
- `scripts/desktop_sidecar_backend.py` honors `LUMORALINGO_DESKTOP_BACKEND_HOST`/`PORT`, calls freeze_support before importing Uvicorn/application.

Isolation defaults to retain:

```text
LUMORALINGO_DESKTOP_USER_DATA_DIR=<owned persistent test root>
LUMORALINGO_DESKTOP_APP_DATA_DIR=<same owned test root>
LUMORALINGO_DESKTOP_PROTOCOL_REGISTRATION=false
LUMORALINGO_DESKTOP_AUTO_UPDATE=false
LUMORALINGO_DESKTOP_TRAY=false
LUMORALINGO_DESKTOP_ALLOW_MULTI_INSTANCE=true
LUMORALINGO_DESKTOP_DISABLE_HARDWARE_ACCELERATION=true
LUMORALINGO_LINKED_DICTIONARIES_EXPERIMENTAL=1
```

Keep Electron's sandbox/context isolation/Node restrictions; never add `--no-sandbox` on Windows. For warm real sidecar use `LUMORALINGO_DESKTOP_BACKEND_MODE=sidecar`, unique host/port/health URL and `LUMORALINGO_DESKTOP_WEB_URL` matching its real embedded app. The existing recovery harness initializes `desktopRuntimeMode: local-only` in an owned settings file; that is machine preference setup, not fake auth or manual cache seeding. Do not inherit unrelated backend secrets/environment.

## Pending: focused safety/privacy checklist

Keep it small; prefer existing coverage plus actual narrowly chosen runtime cases. Do not repeat the full provider/security matrix.

Useful existing coverage located by read-only agent:

- `packages/shared/src/hooks/useDictionaryPresentation.test.tsx`: real catalog replacement recovery, controlled document errors, cancellation/late publication and late begin cleanup.
- `packages/shared/src/localDictionaries/reader.test.ts`: replacement generation ignores old completion; account transition clears visible owner without unlinking installations. Some of this already ran in the 21-test fix gate; avoid redundant reruns unless needed.
- `packages/shared/src/hooks/useDeviceDictionaryCatalog.test.tsx`: controlled `permission-required` response.
- `packages/native/mdict-reader/tests/persistent_index.rs`: `cancellation_and_source_replacement_never_trust_or_publish_stale_artifacts`.
- `apps/desktop/scripts/local-dictionary-presentation.test.mjs`: cached text-only presentation reuse detects actual external replacement without an intervening reader/asset request.
- `apps/desktop/scripts/local-dictionaries.test.mjs`: optional resource replacement, cancellation, unlink and original integrity.
- Android `PresentationAdmissionTest.kt`: background gate, post-install/pre-response cancellation, account/source/close/detach invalidation. Previous APK native code is unchanged; JVM tests not freshly rerun in this continuation.

Native failure flow owners:

- `DictionaryStore.kt` `checkIdentity`, `authorizePresentation`, `verifyPresentationSource`, `cancelAll`.
- SecurityException maps to permission-required, source invalidation retires presentations and emits catalog change.
- `LocalDictionariesModule.kt` explicit `retire` calls store cancellation.

Physical persisted-grant revocation is **not** already established by those mocks/gate tests. Use a disposable synthetic source/grant if testing it; do not revoke P0's existing grant, move/remove the licensed LDOCE folder, or clear all app permissions. Replacement/cancellation likewise use disposable authored files.

Second local account is registered but has not yet been used. Ordinary Add Account / switch / logout UI should clear active popup/learning owner but preserve device catalog. Record actual behavior; the completed background test is not an account/privacy pass.

For no dictionary/TTS word transmission, use actual requests/observations under local-only policy, not only a backend disabled-provider configuration. The relay already observes actual endpoint attempts. Attribute unrelated existing content/activity/analytics traffic rather than claiming whole-app zero network. Do not collect unredacted tokens or licensed definition bodies into telemetry artifacts.

## Pending: Android UI spot checks

Neither has been completed in this continuation:

1. Switch to light mode through normal Preferences, open real dictionary entry and check readable contrasting text and decoded image; restore theme afterward.
2. Use actual podcast/audiobook transcript word tap to open the existing modal, verify definition and close/navigation. Reading already works; this is a caller-entry spot check, not new UI or a broad matrix.

A minimal authentic transcript fixture can use owned redistributable audio/subtitles imported through actual audiobook upload APIs; no fixture API responses, no cloud ASR needed. That fixture has **not** been created. Consult existing upload/audiobook contracts before choosing format. Do not invoke production providers or transfer another licensed corpus.

Known routes/controls:

- `lumoralingo-linkedoffline://settings/device-dictionaries`
- `lumoralingo-linkedoffline://settings/account`
- `apps/mobile/app/settings/preferences.tsx`
- Settings main account Add Account and Log out are `settings-account-add` and `settings-account-logout`.

A deep-link/back-stack attempt during reused-origin setup reached a stale Reading ID. Prefer normal Library navigation with current item identity and a clean runtime; preserve failures, do not equate a successful open-url call with correct foreground content.

## Pending: basic performance sanity

Use the existing 1.47 GB external LDOCE files already linked on the phone. Pick an actual long entry and repeated popup open/close cycles. Check responsiveness and obvious sustained memory growth, with other CPU-heavy builds finished. Native `dumpsys meminfo` and WebView counts suffice for this pragmatic scope.

No new sampler/profiler framework or exhaustive percentile/FD/syscall tracing. Do not claim no leak from a few samples or hide native/renderer attribution limitations. Earlier broad P5 sampled observations remain only diagnostic. No new performance samples for task 5 were collected here beyond the one-open/background WebView lifecycle counts.

## Tasks and next sequence

Ephemeral todo IDs at stop:

| ID  | State       | Task                                                                          |
| --- | ----------- | ----------------------------------------------------------------------------- |
| 34  | completed   | Confirm continuation state and test setup                                     |
| 35  | completed   | Fix background-resume recovery feedback                                       |
| 36  | in_progress | Verify packaged Windows cold-offline journey — package built, journey pending |
| 37  | pending     | Check focused failure and privacy cases                                       |
| 38  | pending     | Check Android light mode and transcript lookup                                |
| 39  | pending     | Check basic large-dictionary performance                                      |
| 40  | pending     | Clean up and record scoped handoff                                            |

Exactly one task in_progress at a time. Do not complete a task while its required gate is failing or partial. Existing broad P5 tasks/checklist remain open; these five items intentionally narrow initial Windows/Android acceptance rather than pretending to fulfill every original P5 matrix.

Before resuming, re-read this handoff, root instructions, and the relevant maintained playbooks. Verify live owned-process/device/repo state without exposing private files. Do not rerun already completed expensive builds if their source/artifact hashes still match.

After the remaining work:

- Restore only owned mappings/processes/preferences, normally log out owned sessions, force-stop owned variant, and restore original P0 foreground.
- Release only owned linked registrations/grants while preserving P0 grant; confirm three original names/SHA-256s and no extra hidden source files.
- Remove the exact temporary secret block and owned private credentials; preserve unrelated secrets and user data.
- Compare primary baseline responsibly: preserve/report legitimate concurrent user edits rather than assuming byte equality is mandatory after others work there.
- Inspect final diff, run minimal appropriate focused checks, format/check this handoff within intended scope, audit reusable learnings.
- Commit/import a local feature ref only if continuing the previously approved local-save workflow; never checkout/reset primary dev, push, merge, PR, or enable releases without approval.

## Guidance read / agent results

Skills loaded this continuation (do not reload unnecessarily): `diagnosing-bugs`, `vercel-react-native-skills`, `native-data-fetching`. `notify` was already loaded in retained earlier history. No code-review/workflow skill invoked, no multi-agent workflow run.

Relevant maintained guidance consulted includes post-change verification, frontend/mobile testing, Desktop runtime/release and E2E automation, mobile debugging/architecture, visual verification, internationalization, managed content upload and podcast architecture. Some large reads were output-truncated; re-read relevant sections before changing an untouched subsystem. Root/app agent constraints apply. This task does not require new backend models or OpenAPI changes.

Local learnings previously present:

- `docs/local/self-evolution/native-file-transport.md`
- `docs/local/self-evolution/git-workflows.md`

Reusable new candidate: unique diagnostic backend origins when databases/users are recreated while client data persists; record locally only after verifying against current behavior. No self-evolution note was added yet, and tracked playbook promotion requires asking.

Read-only locator agents, completed:

- `e701d456-378b-4c3`: lifecycle/source recovery and existing safety-test locations.
- `b07f9e1d-8cc2-483`: genuine Windows packaging/cache path; identified old package lacked frozen backend/Web.

Validator agents, completed and results retrieved:

- `97c2c394-d840-4f6`: fresh Android bundle/assembly.
- `c398d23e-b434-401`: genuine Windows frozen build/package; final result retrieved immediately before writing this document.

No background agent remains running at this stop point. The two owned backend/relay processes are separate and still require cleanup.

Argent reported 0.28.0 available (current observed 0.27.0); note stored in task 34 metadata. Do not update without explicit informed consent. At handoff the latest harness prompt removed the advertised MCP-server section, so rediscover availability rather than assuming Argent tools remain callable; ADB is still the native fallback.

## Related plans

- [Windows P5 continuation and earlier receipts](2026-10-09-linked-local-dictionaries-windows-p5.md)
- [Original linked-local-dictionaries specification](linked-local-dictionaries.md)

This handoff does not supersede the broader legal/platform/release limitations recorded there.
