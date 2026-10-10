# Linked local dictionaries — Windows P5 continuation

**P5 is incomplete. Normal releases remain disabled and catalogs remain `qualified: false`.**

This continues [the implementation plan](linked-local-dictionaries.md) and the
[Mac handoff](2026-10-09-linked-local-dictionaries-continuation.md). P1–P4 authored
implementation is not equivalent to all phase exit criteria or release acceptance.

## Scope and repository ownership

- Work ran in an independent Windows clone, `C:/workspace/lumoralingo-mdict-p5`, not a
  git worktree. The primary `C:/work/lumoralingo` checkout, its `dev`, index and
  115 pre-existing untracked P0 files were preserved.
- Imported eight feature commits end at `76de8b5d`; their original Mac base is
  `d19c34bf`, which is not an ancestor of current local `dev`. Replay only those
  eight commits plus the Windows fixes, not the two superseded baseline commits.
- Replay target: `feat/linked-local-dictionaries-windows-p5`, based on local `dev`
  at `ddd1063e6af9d37f64a92d63b5a467b850d8be2e`. Final replay verification is
  recorded separately below. No push, PR, merge or deployment.
- First-stage Android: RMX3478, Android 16/API 36, serial `8fc6a211`; only the
  approved `com.lumoralingo.practice.linkeddev` development variant was updated.
  That stage performed no reboot or radio/timeout change. The subsequent
  [bundled Android stage](#bundled-android-acceptance-subsequent-stage) used a
  fresh isolated variant and the explicitly approved reboot/offline journey.
  Existing apps/data/signing keys were not cleared, uninstalled or replaced.

## Confirmed defects and corrections

| Real feedback                                              | Correction and regression                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Windows native folder linking failed with `fsync`/`EPERM`  | Catalog staging is written and synced through the same writable, exclusive-create handle; originals remain read-only. Existing Node/native catalog gate and real Electron link passed.                                                                                                                                                                                                                                                                                                                                               |
| Actual built Web Reading failed with React #185            | Missing account dictionary-selection hydration repeatedly allocated `[]`. Clear a stale nonempty selection once, retaining empty-array identity thereafter. Existing GlobalProvider regression and minimized/full Electron Reading passed; no Virtuoso source patch or generated-bundle probe remains.                                                                                                                                                                                                                               |
| Images worked but the Windows iframe bridge/audio did not  | HTML parsing normalized CRLF while CSP hashed raw checkout bytes. Canonicalize the app-authored bridge to LF before hashing and embedding on both hosts. Strict CSP is retained. Forced-CRLF parsed-script regression, real Chromium audio and native WebView audio passed.                                                                                                                                                                                                                                                          |
| Android source title displayed `null`                      | Accept an actual nonblank JSON string, otherwise use the filename. JVM regression passed; refreshing the real SAF folder displayed the correct title without changing installation/revision/enabled state.                                                                                                                                                                                                                                                                                                                           |
| Local-only Reading automatically invoked cloud TTS         | Platform wrappers now fail closed while a supported catalog is pending, under local-only policy, or when an enabled device source could own the popup. Reading and Web player automatic-audio callers obey this guard. Normal remote-only pronunciation remains covered by positive tests. Actual phone pass-through TTS observation and built/packaged Electron journeys ran with `autoPronounce: true`.                                                                                                                            |
| Real `US`/`A` taps arrived at the native reader lowercased | NativeSentence retains normalized highlight/mastery/gesture keys but restores the original occurrence's dictionary query, including phrase case. Mounted sentence/paragraph/renderer regressions passed; physical `US/us` and `A/a` displayed distinct LDOCE entries with backend stopped.                                                                                                                                                                                                                                           |
| Windows `test:ci` reported stale generated i18n            | Pin generated catalogs/loaders to LF in `.gitattributes`; run the repository generator. Generated content matched the committed blobs. No global Git setting or dependency version changed.                                                                                                                                                                                                                                                                                                                                          |
| Android index build returned `read-failed`                 | Actual enforcing SELinux AVCs identify the final hard-link publication, not source parsing. Android now uses atomic `renameat2(NOREPLACE)` through already-locked rustix 1.1.5; Windows/Mac retain hard links. There is no check-then-overwrite fallback. Existing healthy-index byte-preservation regression and host/Android Clippy passed. The rebuilt production module successfully published a 7,328,988-byte index; an app-process restart retained it and a previously unqueried native word was found with backend stopped. |

The development-client loading obstacle was removed by a Windows-owned loopback
Metro and narrowly owned USB reverse mappings. After editing JS, a bytecode-option
Metro graph served old unguarded code while the plain-JS graph was current. Restarting
only the owned Metro process, then checking the exact requested bundle and resetting
JS, resolved this stale verification artifact. A reload alone was insufficient.

## Verification receipts

All receipts are ignored under `tmp/linked-dictionaries-windows-p5/`. Earlier red
receipts are preserved; none is retroactively described as passing.

- `latest-frontend-gates/`: untouched-timeout focused Jest 38 tests passed; full
  `pnpm test:ci` passed 17/17 tasks, **all 17 freshly executed**, 399.157 seconds;
  Web/Mobile typechecks passed. This preceded the final native-query case patch.
- `native-case-regression-red/` and `native-case-fixed/`: actual mounted renderer
  red evidence and follow-up. Sentence/paragraph focused gate passed 45 tests.
  Existing callback expectations now require original surfaces, while normalized
  token IDs and learning keys remain unchanged.
- `final-case-ci/`: latest frontend `pnpm test:ci` passed 17/17 tasks, **13 cached,
  four fresh**, 107.072 seconds. Source byte manifests matched before/after.
  The earlier case-expectation failure is retained in `latest-case-gates/`.
- `final-authored-gates/`: Desktop typecheck, catalog/presentation/compiled sandbox,
  native workspace tests/Clippy, actual Electron smoke and runtime/Context Inspector
  E2E passed. Its earlier i18n CI failure is retained.
- `latest-case-gates/desktop-auto-audio/`: current normal Web production build and
  actual Electron/Reading folder link/enable, decoded image, actual Chromium
  `playing` event, internal US link, Escape, process restart/unseen native query,
  and unlink/original hashes passed. No forbidden dictionary/TTS/usages/history/AI
  endpoint was called by that fixture journey.
- `windows-package/`, `packaged-runtime/`, `packaged-latest-auto-audio/`: normal
  electron-builder Windows x64 unsigned directory package and the same real native
  journey passed; latest journey enabled automatic pronunciation. Packaging reused
  local pinned Electron 43.1.0 and published nothing.
- `android-native-windows/`: Kotlin/JVM gate passed 11 tests and the isolated arm64
  APK built; earlier missing cache/target and bounded cold CMake timeout receipts
  remain red. APK was upgraded with `install -r` only after matching identity/cert.
- `android-runtime/fresh-metro-current-source/`: real production Expo SAF catalog,
  readonly persisted permission, popup case/body, MDD images, actual native
  MediaPlayer start, limited CSP/request/spoofed-message denial probes, and audio/
  WebView retirement on background passed with backend stopped after Reading loaded.
  Pass-through observers did not substitute fake playback or fake successful calls.
- `android-index-publication-gates/`: native workspace test/host Clippy/Android
  Clippy/scoped rustfmt gates passed after the publication fix. APK/native runtime
  evidence passed: final offline Gradle build exited 0 in 123.36 seconds. Rust was
  freshly compiled; Kotlin/JVM tasks were up-to-date, with 11 cached passing test
  results. Final APK SHA-256 is
  `a763cfa5667d864347c1b6ae2f8ad67872534dedfd28da2cda7b448e3d16f760`;
  native library is `992a91324482cb602d89b75a30baee2fb0a71bbec0c1a6e0a591aa619805880d`.
  The unchanged debug certificate matched the installed variant. The final APK was
  upgraded without data clearing; `android-runtime/index-fixed-device/` records
  actual index publication, indexed lookup, process restart/unseen query and indexed
  Reading image/native-audio plus zero automatic-TTS observations. Cargo.lock package
  versions/sources/checksums remained identical for all 68 packages.

### What these journeys do not prove

The packaged Windows native boundary was tested using an external controlled API
fixture and current built Web assets. The package contained native helper/bridge/
notices, but backend resources were only README/launch scripts. This is **not** a
complete bundled-Web/backend installer or cold-offline release acceptance.

The first-stage phone used separately served debug JS from Metro. With the fixture
API stopped, an already-loaded Reading scene could look up native words/media, but
its cold Reading fixture load reported `Book unavailable`. That failed receipt
remains unchanged. The subsequent bundled stage below established a genuine
naturally populated Reading cache and passed the approved reboot/offline journey;
no manually forced cache or fake successful API was used.

Privacy evidence is specifically automatic TTS suppression and the listed popup
API/request-denial subset. The fixture observed other pre-existing app/background
requests, including content/activity traffic; complete analytics/sync/account privacy
attribution is still required. Desktop's existing outer-app Google Fonts requests
were blocked and recorded separately; they are not dictionary-frame requests, and
we do not claim zero network attempts from the entire app.

## Measurements and original-file ownership

The approved external-storage LDOCE source totals 1,473,950,498 bytes; its MDX/MDD/CSS
remain outside app storage and the repository. The real persisted permission has
`mode=0x1`, `persisted=0x1` (read only), despite the provider offering additional bits.
The separate P0 app's existing grant was preserved.

Observed measurements are exploratory, not a controlled release benchmark:

- Current Desktop fixture popup token-to-decoded-body: 378.1 ms; restarted-process
  unseen native query: 72.6 ms. Each is **one sample**, OS filesystem cache retained.
- Android 12 serial native `apple` metadata lookups before indexing: nearest-rank
  P50 330.9 ms, P95 442.7 ms. These are not full popup/render latency or cold storage.
- The first rebuild failed at publication. The following 12 samples must be called
  **after a failed rebuild**, not indexed lookup: P50 363.1 ms, P95 466.6 ms.
- Eight debug-app resource snapshots recorded roughly 1.45–1.50 GB RSS. Attribution,
  release-mode baseline and continuously sampled peak remain unresolved. A corrected
  single app FD snapshot counted 294; earlier shell-pipeline FD samples were invalid
  and are retained only as rejected receipts.
- Successful native index publication: 690.0 ms, one sample, OS cache retained;
  derived index 7,328,988 bytes, private dictionary area approximately 7,179 KiB.
  Twelve indexed metadata lookups: nearest-rank P50 178.6 ms, P95 302.0 ms.
  A new app process restored the index/enabled preference and found `resilience`
  in 248.2 ms (one sample), with backend stopped and without a prior lookup of that
  word in this journey. This is not an Android reboot or full cold Reading pass.
- After native Remove-from-app confirmation, catalog folders/sources were empty,
  derived indexes were gone, and all three original filenames/checksums matched.
  Final receipts are `android-runtime/final-cleanup/`.

No source-side writes, full MDX/MDD copy or bulk MDD extraction were introduced.
Private-file snapshots and checksums establish the observed catalog/index footprint
and unchanged originals, not a complete syscall/provider I/O trace. Windows chmod
checks do not substitute for a Windows DACL read-only-directory qualification.

## Cleanup and remaining acceptance

Cleanup passed in `android-runtime/final-cleanup/cleanup.json`: only the owned
Metro/API processes and TCP 52620/64808 reverse mappings and owned WebView forwards
were stopped/removed. Shared Argent mapping and unrelated listeners were untouched.
Original P0 foreground was restored; Wi-Fi/data/airplane/timeout remained
`1/0/0/1800000`. Existing packages and the updated isolated variant remain installed.
The fixture account/session/tokens were locally retired without remote logout;
five original MMKV values were restored exactly and the exact fixture analytics
queue removed. A newly generated app cache-retirement marker was preserved instead
of wiping unrelated app data; exact whole-app byte restoration is not claimed.

Release blockers still include packaged Mac/Linux/MAS and other-target qualification,
complete cold-offline Desktop acceptance, provider/grant/replacement/cancellation/
security/account/privacy matrices, audio-transcript popup journeys, controlled
large-entry/resource P50/P95 and resource-peak/descriptor/disk attribution, Windows
DACL/write-trace coverage, and shipping legal clearance. The subsequent bundled
Android stage also records misleading background-retirement recovery feedback.
TLD was not transferred;
keep the 1,000,000-row admission limit unchanged. Do not mark the plan checklist complete
or enable normal releases on the strength of these bounded Windows/phone receipts.

## Integration replay

Replay completed on `feat/linked-local-dictionaries-windows-p5`, starting from
local `dev` snapshot `ddd1063e6af9d37f64a92d63b5a467b850d8be2e`. The verified source
freeze is `98c5726658ceee7aa099a7e027cdccb7b157cbb8`; subsequent handoff commits
change documentation only. The eight original feature commits and Windows fix
were replayed in order; the two superseded Mac baseline commits were not replayed.

| Original commit | Replayed commit | Scope                                |
| --------------- | --------------- | ------------------------------------ |
| `3a4390dbe`     | `e2366f773`     | P0 native foundation                 |
| `fd0f3ab71`     | `792e056a7`     | Desktop catalog/indexes              |
| `cf9be3add`     | `b30ffa79b`     | Android SAF/catalog                  |
| `e1668792d`     | `71276097a`     | Progressive lookup/local-only        |
| `d8935b5a1`     | `94af74d4b`     | Presentation/native hosts            |
| `47b6a98fd`     | `a0b189165`     | Existing popup/settings integration  |
| `b563c46e2`     | `5eaaab891`     | Electron readiness/sandbox           |
| `76de8b5db`     | `6c1680dd1`     | Original blocked-P5 handoff          |
| `4d78ef3bd`     | `98c572665`     | Verified Windows/Android corrections |

There were no conflicts. Parent review of the five overlapping paths preserved
newer `dev`'s verified-account-owner admission/rollback, retained requested-book
directory loading, player audio-ref ownership, and thin dictionary-route guidance.
`git range-diff` matched eight patches exactly; the popup/settings integration
patch differed only in context around that preserved playbook guidance. Mapping,
range-diff, reviewed diffs and the primary checkout baseline are recorded in
`dev-replay-preflight/`.

Final source-freeze gates:

- `dev-replay-gates/frontend-normalized/`: `pnpm test:ci` exited 0 in 386.659 s,
  **17/17 tasks, zero cached**; all tasks freshly executed. Before/after bytes of
  5,591 authored files matched and the source tree stayed clean.
- The first CI run in `dev-replay-gates/frontend/` stopped at a generated i18n
  check: an unchanged message-key file retained CRLF checkout bytes. The pinned
  repository generator and `check:generated` passed; all 18 generated outputs
  then matched HEAD raw bytes. No generated content, assertion, timeout or global
  Git setting changed. The first red receipt remains preserved.
- `dev-replay-gates/desktop-corrected/`: Desktop typecheck (7.171 s), native
  helper/Electron build plus catalog/presentation/compiled-bootstrap gates
  (23.971 s), Web production build (25.174 s), and actual Electron Reading journey
  with automatic pronunciation enabled (7.369 s) all exited 0. Image decoding,
  real Chromium MDD audio, US navigation/Escape, restarted-process unseen lookup
  and unlink/original hashes passed. Owned fixture/profile directories were
  removed; before/after authored bytes and HEAD matched. An earlier malformed
  validation wrapper in `desktop/` ran no application gate and is retained as
  infrastructure-failure evidence, not an application-test failure.

At the original replay freeze `98c572665`, the native reader, Android production
module, shared presentation and dependency lock were byte-identical Git trees to
the earlier verified Windows fix. Its receipts were retained for those unchanged
subsystems, without a fresh replay phone/reboot/packaged-offline acceptance claim.
The subsequent bundled stage below records new identity/presentation changes and
fresh physical-phone evidence, still not full P5 qualification. The newer `dev`
frozen managed-EPUB sidecar test is also preserved; the controlled dictionary
fixture does not cover it.

The default whole-import `git diff --check` reports CRLF endings in the original
P0 Windows Gradle wrapper/upstream MIT license and final blank lines in two P0
notice copies. Those four artifacts are byte-identical to the original imported
commit and are deliberately preserved. The Windows-fix/handoff scope and all
other imported files pass the whitespace check; this is not a claim that the
unfiltered whole-import check passes. Exact commands, warnings and the four
limited exclusions are recorded in `dev-replay-gates/whitespace/`.

The branch was imported by fetching its ref only into the primary repository,
without checkout/reset/merge. `dev`, index and all 115 untracked P0 filenames and
bytes matched `dev-replay-preflight/primary-before.json`; the final verification
receipt is `dev-replay-preflight/final-integration.json`. The original imported
feature ref and independent source branch were preserved. The untracked files may obstruct a
future checkout/merge; reconcile them explicitly rather than removing them.
Normal releases remain disabled, catalogs remain `qualified: false`, and the
remaining P5 acceptance task stays open. No push, PR, merge or deployment.

## Bundled Android acceptance (subsequent stage)

**The Android cold-offline functional blocker is resolved for this tested device;
full P5 and release qualification are not complete.** Earlier development-client,
fixture, build and test failures remain preserved, not retroactively marked green.

### Genuine packaged offline journey

- Added a separately gated `com.lumoralingo.practice.linkedoffline` identity with
  scheme `lumoralingo-linkedoffline`. It requires both
  `LUMORALINGO_LINKED_DICTIONARIES_ACCEPTANCE=1` and
  `LUMORALINGO_LINKED_DICTIONARIES_ACCEPTANCE_VARIANT=offline`; the selector alone
  leaves the normal identity and dictionary capability disabled. Existing normal,
  P0, audit and linkeddev apps/data were preserved.
- Built and installed an arm64, non-debuggable, embedded-JS acceptance APK with the
  existing debug certificate. This is not a signed shipping-release qualification.
  No Metro/CDP or manually injected auth/cache was used in this journey.
- Ran an owned loopback backend with fresh SQLite/home/content and an ordinary
  registered account/JWT. Uploaded a tiny redistributable EPUB through the actual
  managed-upload API; signed in on the phone through normal UI, opened the real
  Library/Reading journey and allowed natural foreground cache population.
- Linked the existing external MDX/MDD/CSS through the real SAF picker and enabled
  the source. The actual catalog reported 1,473,950,498 original bytes and a
  7,328,988-byte derived index. Originals were not replaced or transferred again.
- Stopped both owned backend/relay processes and removed only the owned API USB
  reverse. With Wi-Fi disabled, mobile data already disabled and no active default
  network, performed one explicitly approved physical reboot. The verified boot ID
  changed from `e177feca-435b-4d13-b97e-e13915c66afd` to
  `e0a75487-30f1-42e4-99e1-4dc4bbb0c23d`; user 0 was unlocked.
- The persisted SAF permission survived with read-only `mode=0x1`,
  `persisted=0x1`. The bundled app reopened naturally cached Reading and found
  previously unqueried `apple` and `apricot` entries. Decoded local apple imagery
  appeared, and native media-service evidence correlated app client PID 4313 with
  13,248 delivered AudioTrack frames and completion/reset. Neither an audibility
  nor precise image/font loading-time claim is made.

Receipts: `bundled-android/backend/after-sync/` and
`bundled-android/device/{cold-offline-result,reboot-result,offline-audio-evidence}.json`.
The first screenshot preceded asynchronous font/image readiness. Later decoded
resources refuted the initial resource-failure inference; widely separated
observations do not establish loading latency.

### Contrast correction and fresh APK verification

Actual App Theme retained low-contrast publisher descendant colors on a dark
background. Source foreground and solid-background declarations now retain their
original colors as protected custom-property fallbacks. App Theme supplies the
host palette; Preserve Colors leaves those variables unset. Inline/ID
`!important` declarations are covered without resetting icon fonts/content or
background images. Both hosts reject old prepared-policy versions and use
`linked-html-2`.

The first incremental APK rebuilt Kotlin but reused old JS: its bundle SHA exactly
matched the earlier artifact and contained only policy 1. It was rejected before
installation. Forcing only `:app:createBundleReleaseJsAndAssets --rerun-tasks`, then
assembling normally, produced verified policy-2 bytes. Keep this freshness check
when shared workspace code lies outside Gradle's default mobile input root.

- Current tested APK SHA-256:
  `af3fad8cb6d4d4b5dae35e320d044d7525a70994b6dbea73bcdeec200e7e0cb4`.
- Embedded JS SHA-256:
  `684552ef5287f4a2d8f67e9d44f6865563dffe6cdf6c5bbc59c1c0c1a3e7de3a`;
  policy 2 and host-palette markers present, policy 1 absent.
- Native reader SHA-256 remains
  `992a91324482cb602d89b75a30baee2fb0a71bbec0c1a6e0a591aa619805880d`.
- Signer certificate SHA-256 remains
  `fac61745dc0903786fb9ede62a962b399f7348f0bb6f899b8332667591033b9c`.
  The exact previous owned APK was verified before upgrading only linkedoffline
  with `install -r`; no data clearing or replacement of another variant occurred.

Fresh verification passed:

- Shared local-dictionary tests: 47; Shared typecheck; app-config identity tests: 5.
- Actual sandboxed Chromium computed colors: dark App Theme, Preserve Colors,
  light App Theme and live return to dark; source inline-important colors, icon
  font family and decoded scoped fixture image covered. No Node/preload access.
- Android release Kotlin/JVM: 12 tests, no failures/errors/skips; both compilation
  and tests executed. Final JS rebundling and assembly exited 0.
- Actual offline phone App Theme/Preserve Colors restored the intended contrasting
  versus publisher palette, retained decoded imagery and played local audio.
  The updated app client PID 5041 again delivered 13,248 frames. Native light-theme
  UI is not claimed from the Chromium light-theme test.
- `pnpm test:ci`: 17/17 tasks freshly successful, zero cached, 393.534 s.
  Its first run timed out in an unchanged StatsScreen test at the existing 5,000 ms
  limit. The exact focused suite passed 31 tests and the unchanged full rerun
  passed; the first red remains preserved and its cause is undetermined. No
  assertion, timeout, quarantine or dependency change was used.
- Desktop typecheck/build, catalog/presentation/compiled-bootstrap gates, Web
  production build and the actual Electron Reading/native image/audio/internal
  link/restart/unlink journey passed. This remains controlled-API fixture evidence,
  not a complete cold-offline Windows installer/backend qualification.

Receipts are under `bundled-android/theme-fix/`: `focused-rerun/`,
`computed-chromium/`, `android-release/` (stale-JS red), `android-current-bundle/`,
`device/`, `final-integration/` (CI red) and `final-integration-retry/`.
All 5,592 integration-manifest entries matched before/after validation.

Source commits are `384395140` (isolated bundled acceptance identity) and
`7b0c4291c` (palette correction). Their seven authored files retain the exact
validated working-tree bytes; commit receipts are in `bundled-android/commits/`.
The branch still starts from unchanged local dev snapshot `ddd1063e6` and remains
for a later reviewed local merge, not a push/PR or release enablement.

### Bounded resources, lifecycle and cleanup

After CPU-heavy gates finished, recorded 100 release main-process memory snapshots
at nominal two-second intervals spanning 198.172 s and ten real popup open/close
cycles. Sampled maxima were PSS 418,858 KiB, RSS 592,760 KiB and native-heap PSS
96,810 KiB; observed WebViews were 0/1 and the final Reading snapshot had zero.
These are **sampled main-process observations**, not continuous/renderer-inclusive
peaks or proof of no leak. The live native-heap parser returned null on adb CRLF;
derived values were recovered from preserved raw receipts with explicit newline
normalization, without altering the raw samples.

Release sandbox access to `/proc/PID/fd` was denied. No root, run-as or debugging
bypass was attempted, and no descriptor count is claimed. Complete private write/
disk attribution, precise cold/warm/render/resource P50/P95 and large outliers
remain unverified. Actual `US/us`, `A/a`, `Resilience` and `sanctuary` popup bodies
were also observed; one early cycle-9 snapshot exposed no WebView content and is
not counted as decoded-resource readiness.

Backgrounding retired the native WebView (count zero). On resume, modal chrome
remained with misleading “source changed” recovery feedback despite no source
replacement; ordinary Try again recreated the actual entry without refreshing
its folder. This wording/recovery UX remains an open P5 follow-up, not a proven
account-switch or full lifecycle/privacy pass. The earlier wrapper's assumption
that all popup chrome must disappear is retained as rejected harness evidence.

Actual Remove-from-app emptied the catalog and released linkedoffline's persisted
SAF grant while preserving the separate P0 grant. All three case-sensitive original
filenames and SHA-256s matched before/after; there were no added hidden source files.
Private-index deletion was not independently traced in this non-debuggable app.

Cleanup passed: the owned account was logged out normally, the owned variant was
force-stopped, backend/relay/sampler were stopped, and the exact temporary Argent
secret block was removed without affecting unrelated bytes. Wi-Fi returned to 1;
mobile data/airplane/timeout remained `0/0/1800000`. Original P0 foreground was
verified via Android 16's supported resumed-activity fields. Argent's unrelated
screen-sharing reverse was preserved. All existing apps and the new variant remain
installed; no app-data clear, uninstall, original-file deletion or extra corpus
transfer occurred. Exact whole-app byte restoration is not claimed.

Receipts: `bundled-android/resource-observations/derived-result.json`,
`bundled-android/scoped-lifecycle/result.json` and
`bundled-android/cleanup/result.json`. Infrastructure/navigation/path-normalization
reds are preserved separately rather than silently overwritten.

**Remaining:** the release blockers above, especially full descriptor/disk/performance
qualification, account/provider/replacement/privacy/security and audio-transcript
matrices, the background-recovery UX, packaged other targets and legal clearance.
Normal releases remain disabled; catalogs remain `qualified: false`; do not mark
the plan checklist or P5 complete.

### Latest local branch import

The continuation commits were imported into primary branch ref
`feat/linked-local-dictionaries-windows-p5` by local ref-only fetch, without
checkout, rebase, merge, push, PR or deployment. Primary `dev` remained
`ddd1063e6af9d37f64a92d63b5a467b850d8be2e`; branch/HEAD/index/status and all 5,402
tracked working-tree file hashes matched before/after.

This latest preflight enumerated zero standard untracked files, unlike the earlier
115-file historical baseline. Those earlier loose P0 paths are currently absent;
this continuation performed no primary file deletion or reconstruction. The P0
implementation is retained in the feature commits and independent F clone. Do not
interpret the historical preservation receipt as a new claim that those loose
files still exist. Current snapshots and the explicit historical-path availability
check are under `bundled-android/primary-import/`.
