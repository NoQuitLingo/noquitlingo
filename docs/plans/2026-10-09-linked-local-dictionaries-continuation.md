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

## Remaining acceptance boundaries

P2–P5 are still in progress. No arbitrary publisher HTML may be mounted until
the maintained inert HTML/CSS policy and dedicated native hosts are verified.
Physical production-module checks, packaged Desktop checks, complete popup and
V2 regression gates, grant/replacement/security matrices and controlled
performance samples must be recorded separately. Windows/Linux/MAS and other
unavailable targets must not be represented as qualified by a Mac build.
