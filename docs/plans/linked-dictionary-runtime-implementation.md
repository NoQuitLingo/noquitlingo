# Dictionary runtime: historical implementation checkpoint

> **Superseded Android direction.** The current [simplified viewer plan](linked-dictionary-compatibility-runtime.md)
> uses a normal embedded WebView, not the denied-process repair path below. This
> checkpoint records the previous experiments. It is not the current Android
> implementation or a release/privacy guarantee. The user subsequently authorized
> implementation, profiling, a scoped commit and a test APK.

**Status: partial implementation, not release-qualified.** Resource assignments and
completion-owned work accounting are implemented. The gated Desktop host has passed
an actual-application integration harness. The Android remote-surface spike builds
and runs inside the real popup, but **does not pass its composition/lifecycle gate**.
No complete Android publisher adapter, normal-release enablement, commit or deployment
is implied by this checkpoint.

Read the [design](linked-dictionary-compatibility-runtime.md) for contracts and the
[earlier follow-up](linked-dictionary-runtime-follow-up.md) for platform-selection
experiments. This checkpoint supersedes their older implementation-status wording,
not their experimental results or remaining security obligations.

## What is implemented

```text
Read-only original MDX/MDD and loose resources
    -> existing bounded native reader/catalog
    -> explicit per-source file/directory/MDD assignments
    -> source + grant revision checks, bounded work and inert caches
    -> supervisor outside publisher execution
         |
         +-- Desktop: gated sandboxed WebContentsView
         |     no preload/Node; isolated nonpersistent session
         |     fresh origin; local protocol; empty Connection Allowlist
         |
         `-- Android: current script-disabled renderer
               denied-process remote popup is a TEST ONLY candidate
               full adapter blocked on composition/lifecycle/accessibility

Retirement: authority revoked != execution stopped != resource work drained
```

- Discovery does not grant resource authority. Setup explicitly assigns existing
  files, MDD archives or directories; directory grants include future descendants.
  Legacy catalogs do not silently inherit broad neighboring-file access. Both
  native catalogs and the existing static path enforce membership before reuse.
- Grant revisions reject stale saves/delivery and retire affected work. The existing
  read-only reader and valid MDX indexes are retained. Source revisions remain
  sampled/metadata change detection, not immutable multi-file snapshots.
- Shared/native budgets bound queued/active work and reservations. Cancelling a
  running operation does not return its capacity before actual completion. Desktop
  runtime streams retain their reservation through delivery/cancellation.
- Web/Mobile resource-assignment editors and all 15 locale dictionaries are wired.
- Shared runtime contracts and format-level entry/audio aliases preserve ordinary
  publisher DOM/URL attributes. `runtimeDocument.ts` is **not a sanitizer**; the
  native host and browser policy provide the boundary. Existing static correctness
  fixes remain until a qualified runtime replaces their purpose.

## Desktop: actual host integration passed, final popup still unqualified

The dependency/lockfile now pin **Electron 44.7.0 / Chromium 152.0.7977.130**. Both
`LUMORALINGO_LINKED_DICTIONARIES_EXPERIMENTAL=1` and
`LUMORALINGO_DICTIONARY_RUNTIME_EXPERIMENTAL=1`, the exact engine, and a non-MAS
configuration are required. Defaults remain off; no policy-activation override.

`apps/desktop/scripts/dictionary-runtime.e2e.mjs` exercised the compiled application
main/preload/IPC/catalog and embedded `WebContentsView`, using a temporary profile
and synthetic trusted popup chrome:

| Boundary              | Measured result                                                                                                                                                                                                 |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Publisher behavior    | Local `.ini` script and JSON fetch, inline translation reveal and canvas worked; missing dependency returned 404. Original equality/prefix selectors produced 16px/11px icons from a natural 39px image.        |
| Application isolation | Publisher `require` and `lumoraDesktop` were undefined; standards mode retained.                                                                                                                                |
| Local actions/audio   | Entry suggestion reached trusted chrome; it does not automatically start an online lookup. Admitted MDD WAV produced Chromium `kPlay`, `kPlaying`, `kEnded`.                                                    |
| Retirement            | Source replacement retired the old view. Trusted close during an infinite loop and automatic watchdog retirement both left the main heartbeat running.                                                          |
| Controlled networking | Protected listeners recorded 0 TCP connections / 0 UDP bytes; authorized-main controls recorded 2 TCP connections / 7,500 UDP bytes. This application run did not independently establish STUN or DNS coverage. |

Integration corrected consolidated pre-ready scheme registration, role-correct
MIME for extensionless/`.ini` scripts, and local format actions under deny-all
navigation policy. These are general host concerns, not dictionary-family repairs.

This is **not** final WordInspector visual/accessibility acceptance, an installer
run, full original-corpus compatibility, every retirement trigger, every networking
channel, or a hard browser-memory ceiling. Expected CSP errors, deliberate 404s and
handled action-URL `ERR_ABORTED` diagnostics are retained; it was not a zero-error
console run.

## Android: actual-popup spike outcome

Physical RMX3478, Android 16 / API 36, WebView **153.0.8010.36**. The third build
passed after two Java compile repairs. The installed spike APK SHA-256 was:

```text
4323f50d17ae93dccbbb2443eccf49b988b412b992d48bc3a9de3077466f4907
```

The existing test package was updated in place only after package, certificate,
compiled/merged manifest and installed-byte verification. Its private
`:dictionary_popup_probe` process denied INTERNET and skipped RN/Expo bootstrap.
A `SurfaceControlViewHost`/`SurfaceView.setZOrderOnTop(true)` pair displayed a finite
local fixture. The production `DictionaryModal` was unchanged; a test-only Metro
resolver substituted its device body. This bypassed the real dictionary
reader/resource broker. The Online tab was a layout fixture, not service acceptance.

### Observed passes

- Local `.ini` script, JSON fetch and native visual-readiness callback; physical
  translation reveal, canvas painting and range dragging.
- Keyboard entry independently confirmed as `popup` in the DOM and native tree;
  body viewport resized from 499 to 235 CSS pixels. Scrolling reached the final
  paragraph while header/footer stayed usable.
- Publisher A → B → Online switching, rapid tab taps, close/reopen, and a neutral
  loading panel that **detached** the surface rather than trying to cover a live
  topmost surface. Native accessibility hierarchy included WebView controls.
- All four native IPv4/IPv6 TCP/UDP socket probes failed with EPERM. WSS and
  WebTransport attempted the same owned loopback origin. Ten-second listener
  counters stayed at the authorized main-app control baseline: **1 TCP connection /
  17 UDP bytes**, with no additional publisher-probe traffic. This is neither DNS
  capture nor a complete egress matrix; listeners were time-bounded.
- With native audio already started, an infinite publisher-script loop was closed
  by trusted chrome. The old audio player stopped/released, host and renderer
  disappeared, and the main heartbeat continued (333 → 336).
- With audio started and the remote native UI thread deliberately hung, outside-tap
  dismissal remained usable. The main supervisor killed only the verified owned
  host after its 750ms escalation deadline; audio released, both processes were
  gone, the main heartbeat continued (365 → 369), and reopening worked.

### Blocking failures and missing coverage

1. **Text selection/menu failed.** Argent and ADB long presses produced no visible
   selection/menu; a subsequent DOM selection read was empty. Android API36 source
   shows direct `ViewRootImpl.startActionModeForChild()` returns null. Pinned
   [Chromium selection code](https://chromium.googlesource.com/chromium/src/+/153.0.8010.36/content/public/android/java/src/org/chromium/content/browser/selection/SelectionPopupControllerImpl.java#710)
   clears selection when floating action-mode creation fails. Missing action-mode
   hosting is a source-backed hypothesis, **not yet a device-proven root cause**.
2. **Background/surface recreation failed.** Home retired the old host. Returning
   left stable chrome with a blank body; close/reopen recovered. The spike treats
   `surfaceDestroyed()` as permanent disposal and lacks successor/error-state
   handling for that surviving native view.
3. **Parent death during a hung host failed.** Killing only the verified main test
   process left its hung remote host, renderer and started audio player alive at a
   5.29-second observation. The test explicitly killed the verified orphan afterward
   and confirmed audio release. Cooperative service destruction and a timer in the
   dead parent are insufficient; this spike has no independent parent-death guard.
4. **TalkBack is untested.** It is not installed/enabled on this device. An exposed
   native tree is not screen-reader qualification. No accessibility service was
   installed or enabled. Portrait was retained; keyboard resizing is not rotation
   coverage. Other Android/provider combinations, arbitrary clipping/masks and
   same-window overlays remain unqualified.

The configuration therefore **must not become the complete Android adapter yet**.
These are failures of this minimal composition, not proof that every remote
WebView design is impossible. Keep the existing script-disabled path and explicit
limitations; do not introduce a separate Activity/UI or relax networking silently.

A bounded next experiment can instrument the pass-through action-mode result, then
try service-local window/decor hosting if justified; link parent Binder death to
termination independently of the remote UI thread; and separate surface loss from
permanent view disposal. None of those repairs is implemented or qualified here.
Re-run the failing cases and use a TalkBack-capable device before proceeding.

## Verification and cleanup

Earlier implementation receipts remain applicable to unchanged product code:
shared assignment/work-budget/catalog/hook tests (12), Web settings behavior (11),
Mobile settings Jest (14), native dictionary tests (20), shared runtime (2) and Web
runtime-body behavior (2); Shared/Web/Mobile/Desktop typechecks, i18n lint, Desktop
build, catalog/static-presentation/bootstrap/local-media protocol checks. The
continuation added the successful experimental APK build and the **mixed-result**
physical acceptance above; it did not rerun every broad suite or turn failures green.

The spike's before-APK was restored with same-package/same-signer `install -r` and
installed hash verification. Generated MainApplication/manifest and the original
ignored harness were restored only after matching owned-edit hashes. Test Java and
resolver/body copies and the hash-verified stale generated spike APK were removed
(the evidence APK remains under `tmp/`). Verified owned Metro/proxy processes and only
ADB mappings 18906/18907/18908 were removed; unrelated screen-sharing mappings,
orientation/accessibility settings and main app data were preserved. The original
main app was independently observed in the foreground. Original dictionaries and
older owned corpus/setup artifacts were not deleted; this is not whole-session
artifact cleanup.

Local receipts (ignored, not dependencies of this design record):

- `tmp/dictionary-popup-fix/desktop-runtime-e2e-final.log` and `desktop-runtime-host-final.log`.
- `tmp/dictionary-popup-fix/resource-ui-validation/` and `runtime-integration-validation/`.
- `tmp/dictionary-popup-fix/android-popup/`: build, install/restoration receipts,
  popup/runtime logs, DOM/native-tree observations, audio ledgers and parent-death evidence.
- Visual manifest/contact sheet: `F:/Temp/dictionary-popup-acceptance/manifest.json`
  and `contact.png` (six inspected states). Argent returned 856×1912 images despite
  a full-scale request on a 1080×2412 display; these are not physical-resolution
  baselines. Keyboard/body bounds and failures also have native/DOM evidence.

Remaining release gates still include final Desktop popup/installer acceptance,
complete resource/action/revision/retirement attacks, controlled DNS and alternate
transports, real Collins/LDOCE/third-family corpus and pronunciation/encoding
coverage, cold/warm no-flash measurements, accessibility, and the supported OS/
provider matrix. No normal-release gate was enabled.
