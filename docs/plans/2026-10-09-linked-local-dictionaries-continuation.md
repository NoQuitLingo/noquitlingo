# Linked local dictionaries — continuation evidence

This continues the [active plan](linked-local-dictionaries.md) and preserves the
[P0 qualification boundaries](2026-10-08-linked-local-dictionaries-p0.md).
The feature remains **disabled by default and not release-qualified**.

## User-approved scope

- Work only on the local `feat/linked-local-dictionaries` branch; no push, PR,
  merge, deployment or Windows checkout changes.
- Physical Android acceptance may use the explicitly separate
  `com.lumoralingo.practice.linkeddev` development variant. Preserve existing
  apps, data and signing keys. **Do not reboot**: the user reports that USB
  reboots require manual intervention. Production-module reboot persistence is
  consequently an unverified acceptance gate, not a pass inherited from P0.
- TLD is not transferred. Keep sources over 1,000,000 rows unavailable. Synthetic
  and approved LDOCE index evidence does not qualify the absent TLD corpus.

## P0 foundation

Inspected and committed separately as `3a4390dbec90385e505dc78499ff2e88663aa7cc`.
Rechecked 285 native tests (3 existing upstream private-corpus tests ignored),
host/Android Clippy, wrapper formatting, scoped Ruff and authored Prettier.
Raw generated legal notices and upstream CRLF remain unchanged.
Receipts: `tmp/linked-dictionaries-continuation/p0-gates/` (ignored).

## P1 progress (not a phase acceptance claim)

- Shared closed IPC contracts, bounded discovery/pairing and partial-scan
  absence rules. Defaults keep newly linked sources disabled.
- Desktop picker registration with host-private locators, original-file
  identity samples, independent source states, serialized bounded disposable
  Rust helpers, opaque physical-record references, catalog persistence,
  refresh/reconnect/enable/order/theme/unlink and cancellation.
- Native persistent indexes use upstream `build_key_index` and `open_key_index`;
  no second parser/index. Exact-case/duplicate/redirect lookup uses the index
  without initializing a global locator. Key-only preflight bounds scratch,
  sort memory is 8 MiB, index output is at most 64 MiB and scratch upper bound is
  512 MiB. App catalog publishes a complete immutable artifact only after the
  complete source generation is rechecked. These are bounds, not measured RSS.
- Production Android Expo SAF/JNI module compiles against the application's
  installed NDK 27.1.12297006. The arm64 Rust library, Kotlin/Java compilation
  and two closed-schema native JVM tests pass. It uses READ-only system tree
  grants, seekable regular PFDs, private/no-backup registrations, bounded jobs,
  cancellation and derived-index ownership/rollback. This is not physical-device
  acceptance. The isolated variant does not change normal app identity/signing.
- Android build receipts: `tmp/linked-dictionaries-continuation/p1-android-build/`.
  The final successful run is `root-ndk-recheck.log` / `.exit` / `-timing.log`.
  Earlier configuration and Maven HTTP failures are preserved. A one-run ignored
  Gradle init uses Google's Maven Central mirror and Plugin Portal markers; no
  project dependency/toolchain versions or global Gradle settings were changed.

Current focused receipts: `tmp/linked-dictionaries-continuation/p1-gates/`.
The Desktop synthetic original-file test exercises read-only directory access,
restart/unseen lookup, exact case, duplicate records, redirects, source-bound
index reuse, optional CSS replacement retirement, MDD retrieval, cancellation,
strict request/path validation and unlink byte integrity. This is a Node/native
boundary test, **not an Electron GUI or packaged-app acceptance run**.

## P2 progress (not popup/release acceptance)

The shared reader injection now composes independent device and remote owners.
Device results publish per source, preserve original-case queries and carry opaque
HTML document references; remote cache expiry/denial cannot remove them. Explicit
empty selection is distinct from unset defaults. Local-only policy suppresses
shared automatic AI/prefetch/history logging/telemetry and device IDs stay out of
remote dispatch and AI provenance. Platform adapters use the local catalog outside
account-synced settings. Popup-owned usages/history/TTS and HTML integration are
still P3/P4 work, not covered by shared tests.

Evidence: 65 focused tests, 2,929 full shared tests and three additional mounted
catalog view-model tests passed; all four shared/Web/Mobile/Desktop typechecks
passed. The stable matching broad `pnpm test:ci` gate passed **17/17 tasks**
(exit 0, 154 seconds, no source changes during the run). Its receipt is
`tmp/linked-dictionaries-continuation/p2-gates/stable-p2-test-ci.result.json`.
Earlier hard-coded technical-locale ordering, changed empty/default selection
expectations, unit seams and a concurrent test-typing failure are retained as red
receipts. The passing rerun does not retroactively turn them into passes.

## P3 progress (hosts unmounted; not viewer/release acceptance)

- Pinned parse5 7.3.0 and css-tree 3.2.1 use inert tree/AST preparation with
  explicit HTML/CSS node/depth/byte/asset/link/import limits. No source HTML is
  inserted into a live DOM during preparation. Narrow upstream CSS entry points
  avoid the full engine's Node-only grammar-data filesystem imports.
- Publisher scripts/handlers/forms/foreign namespaces and unexpected schemes
  are removed. Logical filenames decode once, scoped assets/links have opaque
  IDs, fragment IDs are collision-free, CSS identifiers are decoded, and import
  roots/cycles/relative paths and strict srcset descriptors are tested.
- Resolved themes and a packaged app-authored CSP-hashed bridge feed dedicated
  Desktop protocol and Android WebViewAssetLoader hosts. Unknown requests have
  local blocked responses, not network fallback. Raster/font/audio MIME and
  per-presentation resource budgets are separate from measured process memory.
- Host review found and corrected cached-page identity omission, Android
  admission-after-background races and view-handoff retirement. Queued native
  requests carry lifecycle tickets captured at admission; current-source checks
  do not depend on document-reference retention after publication.
- 34 shared presentation tests pass. The post-fix frozen `pnpm test:ci` gate
  passed **17/17 tasks** (exit 0, 150.566 seconds; 7 cached, 10 executed) and
  Desktop typecheck passed (exit 0, 6.968 seconds). Package logs report 8,933
  passing tests including cached results, with 2,966 in the shared suite.
  Before/after source manifests match. Receipt:
  `p3-gates/full-ci/20261009T111643Z-0a23ec97/receipt.json`.
- `pnpm --filter @lumoralingo/desktop test:local-dictionaries` passes the original
  catalog check and new Node/native scoped protocol check (read-only originals,
  GIF/WAV/Range, closed links, denied URLs/methods/capabilities, theme updates,
  retirement, cached text-only replacement detection, unlink/integrity).
- Android arm64 module compilation and eight JVM tests pass after lifecycle
  fixes. Receipts: `p3-gates/android-presentation/run-20261009T110721Z-UvQBfp/`.
  No APK installation or device operation occurred in these compile checks.
- Evidence is under `tmp/linked-dictionaries-continuation/p3-gates/` (ignored).
  Earlier srcset/test-fixture and bundled JSON-module failures remain separate
  red receipts. Node/JVM tests do not prove Electron/WebView rendering, actual
  offline fonts/audio, spoofed-message handling on a device, or target packaging.
  The existing popup has not yet mounted any publisher content.

## P4 integration (experimental; runtime acceptance still pending)

- Pure shared presentation/duplicate-entry view models prepare the active record,
  publish only capability-scoped URLs, cancel owned requests and close late
  successful sessions. Duplicate pages retain one bounded reference page; scroll
  state retains at most 32 installation/revision/document keys.
- Existing Web `WordInspector` and Android `DictionaryModal` mount one active
  HTML/native viewer. Inactive structured-tab retention remains bounded; hidden
  HTML tabs do not retain viewers. Desktop uses `sandbox="allow-scripts"` without
  same-origin privileges and checks both frame source and opaque message origin.
  Android binds the dedicated optional Expo native view, outside the outer modal
  ScrollView. Theme commands do not reread records or reset owned scroll state.
- Entry actions preserve original case, reading context and UI-only source
  provenance. External HTTP(S) actions require confirmation. Local-only/unresolved
  policy fences popup history/usages/images/cloud audio/context explanation; active
  device tabs never offer cloud pronunciation, even with selected-online policy.
- Device folder settings are independent of remote auth/discovery/import gates
  and account-synced preferences. The exact native-capability-scoped recovery route
  is accessible without remote authentication; general settings remain protected.
  Link/refresh/reconnect/unlink/enable/order/index/theme/policy and controlled
  recovery copy are localized in all 15 supported UI locales.
- Online selection distinguishes unset legacy/default empty arrays from explicit
  empty intent using existing preference journal timestamps/pending changes and a
  nonsynced local marker. The last source can be disabled; unavailable configured
  IDs survive edits. Unmount flushes pending intent, and local drafts do not revert
  to defaults before the account journal acknowledges them. No server schema or
  synchronization payload field was added.
- Independent popup review found a post-installation Android cancellation gap:
  cancellation could suppress a successful begin response while retaining its
  unpublished capability. Both native completion boundaries now discard only the
  exact undelivered lease. Successful delivery and newer leases are preserved;
  mutable native work uses identity-based ownership. A JVM regression covers this
  delivery guard. The review was static, not physical-device acceptance.
- Focused pre-freeze checks passed: 66 shared tests, 7 Web selection tests,
  5 Web popup/device-settings UI tests, 27 Mobile popup/settings/auth-route tests,
  4 Mobile preference-projection tests and Shared/Web/Mobile typechecks. New
  late-publication/URL-denial and online-policy pronunciation regressions were
  added afterward and still require the final frozen-tree gate.
- The first frozen full gate failed on render-time scroll-ref access in Web.
  Stable, bounded scroll maps now use state ownership. The next lint layer caught
  a direct Web generated-TS token import; the Web adapter now resolves semantic
  generated CSS in a layout effect, including pre-root-attribute theme changes.
  Tests inject the actual generated CSS, not hard-coded colors. Corrected Web
  lint/typecheck and seven popup/settings UI tests pass; Mobile lint also passes.
  The second frozen frontend run reached Mobile and found a direct native-alert
  contract violation in folder removal. It now uses the existing scoped native
  confirmation owner, with abort on screen departure; three mounted cancellation/
  confirmation tests and the native-dialog usage guard pass. Earlier red gates
  are retained; the complete corrected frozen frontend gate is still required.
- Android production-module compilation and nine JVM tests pass (zero failures,
  errors or skips). The existing isolated configuration builds an arm64 debug APK:
  `com.lumoralingo.practice.linkeddev`, 111,264,379 bytes, SHA-256
  `59480191ad875c6d1c2a6aa2b56b1ed39aac6f16269c260c8469c4d9fb4b866a`.
  Assembly passed in 624 seconds with SDK automatic installation disabled; only
  installed platform 36/build-tools 36.0.0/NDK 27.1.12297006/CMake 3.22.1 were used.
  No installation/device operation occurred in these checks. Native sources were
  unchanged; parent-announced frontend ref corrections do not enter this debug
  APK's separately served JS bundle. Receipts: `p4-gates/android-app/`.
  Available disk is now approximately 6.45 GiB; monitor before packaging.
- Receipts, including corrected test-seam/selection expectation/type, CSS fixture
  loader and lint failures, remain under `tmp/linked-dictionaries-continuation/p4-gates/`. A `.test.tsx`
  filename supplied to the Web UI gate was not selected by its behavior-only
  config; actual popup coverage uses `.behavior.test.tsx`. Green exit codes from
  the earlier mismatched command are not claimed as that coverage.

### Final frozen P4 fast gate

`pnpm test:ci` passed **17/17 tasks** (exit 0, 50.225 seconds; 13 cached,
4 executed). Logs report **8,960 passing tests**, including cached suites:
Shared 2,976; Web unit 1,593/UI 1,013; Mobile Vitest 2,028/Jest 998;
API 252; i18n 63; tokens 37. Both Mobile test logs and lint/typecheck logs
were updated, not inherited from the red run. Desktop typecheck passed
(exit 0, 7.761 seconds). All 5,581 tracked/nonignored authored paths matched
before/after, manifest SHA-256
`39712bbbafb9038518b950bf74d0213549af66accddfe75ee4321a29ec8dd159`.
Final receipts are at `tmp/p4-gates/frozen-full/20261009T130306Z-abb23e58/`.
The two prior frozen red receipts remain under `p4-gates/frozen-full/`;
for the second receipt use `actual-package-task-logs/`, not its failed recursive
archive. Desktop Node/native catalog/presentation gates passed on both earlier
frozen P4 runs. These are verified implementation milestones, not P4/P5 physical
or packaged exit-criteria passes.

## P5 runtime findings and Desktop bootstrap correction

Actual Electron gates exposed two defects that fast/type/Node checks missed:
session-backed dictionary protocol registration ran before `app.whenReady`,
and the sandbox preload read unavailable `process.env`. The first smoke run
failed in the compiled-preload VM; the first E2E launcher timed out after the
session-readiness exception. Those red receipts remain under
`tmp/linked-dictionaries-continuation/p5-gates/desktop-regressions/`.

Protocol registration now follows app readiness while scheme privileges remain
pre-ready. Main supplies the experimental/non-MAS capability through a sandbox
argument; preload no longer relies on environment access. The new compiled
sandbox/bootstrap test, native catalog and presentation checks passed. Desktop
typecheck, **actual Electron smoke**, runtime E2E and Context Inspector E2E all
passed (exit 0; 15.6/12.2/20.7 seconds respectively). Receipts and monitored
unchanged source hashes:
`p5-gates/desktop-bootstrap-final/20261009T065518-validator/` beneath the
continuation evidence directory. These baseline runtime passes do not establish
a linked-dictionary popup journey or packaged release acceptance.

The separate real-Web/Reading fixture progressed through actual native folder
link/enable after completing isolated Desktop setup and awaiting asynchronous
controls. Its current Reading attempt remains **red** with React error #185;
fixture compatibility and the mounted render loop are being investigated.
Earlier timeout, setup and asynchronous-control failures are preserved, not
represented as passes. The full-stack receipt is
`p5-gates/desktop-runtime-full-stack/runtime-report.json`.

The approved separate Android variant was installed without overwriting existing
apps. The user's Windows loopback SSH relay is running; both Windows and phone
HTTP health checks reach Mac Metro (`packager-status:running`). Mac Metro's
IPv6-only localhost listener is reached through a narrowly owned IPv4-loopback
stream relay, not LAN exposure. The development client still fails to load the
project; there is **no physical production-module popup/media acceptance pass**.
No reboot, grant revocation, original-file alteration or existing-app data
clear has occurred. Networking, installation and failed loading receipts remain
under `p5-gates/android-runtime/`. Test-owned Metro and IPv4 stream-relay sessions were stopped after matching exact
executables, command arguments and PGIDs. Only the owned `tcp:8081 → tcp:18081`
ADB reverse mapping was removed after verifying its destination. P0 foreground
was restored; Wi-Fi/data/airplane/timeout remain `1/0/0/1800000`, and all three
existing packages plus the approved isolated variant remain installed. No app
data was cleared or app uninstalled. Cleanup receipts are
`p5-gates/android-runtime/{cleanup.json,restored-foreground.txt,owned-services-after.txt}`.
The user's Windows SSH terminal was not stopped; it can now be closed manually.

## Final authored-source verification and blocked handoff

The Desktop correction is committed as
`b563c46e21a8e09917ce9ab9e8c62c7331951457`. A final `pnpm test:ci` rerun passed
(exit 0, **17/17 tasks all cached**; no freshly executed suite count is claimed).
The current Android JS export passed (exit 0; 82 files, a 17 MB Hermes bundle),
including the final native-confirmation JS correction. Neither establishes that
the physical app loaded that JS. All 5,582 tracked/nonignored authored files
matched before/after, SHA-256
`972590443eba1309b46eb97fcce6e8b4ad767b32e98dfc9e252e7b6cb4fc7e0f`.
Receipts: `p5-gates/final-authored-gates/20261009T143050Z-9fad9a54/`;
current export: `p5-gates/final-current-android-export/`.

A diagnostic Virtuoso prop-identity stabilization did **not** resolve the real
Reading error. It was fully reverted; the authored tree was clean at final
validation. No speculative virtual-renderer change is included. The exact
repeating dependency remains unconfirmed; the confirmed full-stack locus is
Virtuoso's prop-publication stream, before a dictionary token lookup. A final
Web production build on the restored source passed:
`p5-gates/final-current-web-build.log`. Every failed runtime attempt remains red.

**P5 is blocked, not complete.** Production-module popup/media/lifecycle and
privacy/offline matrices could not run past Android project loading; the
existing Reading popup journey could not run past its render loop. Native bounds
are not CPU/RSS/peak-disk/decoder or multi-sample latency evidence. Packaged Mac
acceptance was not attempted after these failures; available disk remained about
6.1 GiB, with no unrelated caches/data removed. No push, PR, merge, deployment,
Windows checkout access or signing-key transfer occurred.

## Remaining acceptance boundaries

P1–P5 production acceptance remains incomplete. Experimental popups mount only
inert, policy-prepared content through dedicated native hosts; normal releases
remain disabled. Physical production-module checks, packaged Desktop checks,
complete popup/V2 regressions, grant/replacement/security
matrices and controlled performance samples must be recorded separately.
Windows/Linux/MAS and other unavailable targets must not be represented as
qualified by a Mac build.
