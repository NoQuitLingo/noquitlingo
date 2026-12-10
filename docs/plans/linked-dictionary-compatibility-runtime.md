# Linked dictionary viewer — simplified implementation plan

**Current decision:** normal embedded Android WebView, original publisher HTML/CSS/JS,
our popup chrome and a small app-theme stylesheet. The app is unreleased: replace
superseded Android presentation code directly; no legacy renderer branch or migration
framework. Desktop keeps its existing gated WebContentsView and stronger network policy.

This supersedes the denied-process/remote-surface direction described in the historical
[implementation checkpoint](linked-dictionary-runtime-implementation.md) and
[experiments](linked-dictionary-runtime-follow-up.md). Those results remain evidence,
not the current implementation plan.

## Availability decision

Android, iOS 18.4+ native builds, and non-MAS Desktop local dictionaries are enabled
by default. iOS uses a separate scoped WKWebView/Files adapter; see its
[build and ownership contract](../../apps/mobile/modules/local-dictionaries/README.md). This explicit
product decision supersedes the historical disabled-default statements below, not
qualification evidence: catalogs remain `qualified: false` and open acceptance gates
remain open. Existing explicit opt-outs and Desktop engine pins still apply. The
acceptance app identities remain isolated and are not capability flags.

## Simple structure

```text
Existing popup: header / tabs / close / loading
    -> normal embedded WebView (Android)
       original publisher HTML / CSS / JS + app-theme defaults
    -> existing resource handler (explicitly approved resources only)
    -> existing bounded native MDX/MDD reader
    -> original files, read only and in place
```

Open loads one page. Switch/close disposes the previous viewer and its audio.
A small page identity rejects late results; it is not a new session framework.
Native selection, keyboard and ordinary WebView lifecycle remain native.

## Boundaries we keep

- Explicit source/file/directory/MDD assignments; no automatic access to neighboring
  dictionaries. Membership and current source/grant revision are checked before
  resources or cached bytes are delivered. Directory grants include future descendants.
- Original files remain read-only; no upload, corpus copy or extraction directory.
- No app JavaScript bridge, credentials, arbitrary files, shell access, popups,
  downloads or device permissions exposed to publisher code.
- Intercept ordinary requests and deny unknown resources/origins. Keep file/content
  access off and restrictive browser policies. **Android no longer promises absolute
  zero network traffic:** earlier tests showed channels outside HTTP interception.
  This is an explicit product trade-off, not proof those channels became confined.
- The app's `local-only` lookup policy still prevents app-managed online lookup/AI/TTS;
  it is not a claim that publisher JavaScript has a native socket firewall.
- Running cancelled reads retain budget reservations until physical completion.
  Reuse existing work limits; do not create another permissions or scheduling service.
- In-app Mobile follows native-admitted cross-entry taps without confirmation,
  within the same linked source and revision. Entry navigation does not invoke
  a new reading lookup or any app-managed online service. Audio is source-local.
  The confirmation checks below describe the earlier implementation.

## Styling and compatibility

Popup chrome uses the app's existing components/tokens. Inside the WebView use app
background/text/link and font/spacing defaults; preserve publisher DOM, CSS selectors,
icons, special fonts, scripts and charts. Dictionary theme preference remains an
explicit option, not a legacy mode. No dictionary-family conversions or custom
selection UI. Only general MDict entry/sound/file aliases are adapted. Entry sense
fragments are not lookup keys. Missing/slow publisher fonts use fallback text while
loading instead of hiding the definition.

**Dark-mode boundary:** keep Android publisher content on a light surface, including
when app chrome is dark. Injecting inherited white text made original light panels
unreadable in device testing. This deliberately avoids full dark conversion, filters,
or dictionary-specific color rewriting; publisher layouts and explicit colors remain.

Do not make all publisher layouts identical by rewriting their HTML. Do not add
snapshots, live-page caching, prewarming, plugin frameworks, a custom Android
service/process, Binder supervision, or a parallel static compatibility renderer.

## Lookup and performance

```text
Tap word
    -> read configured local sources
    -> bounded parallel lookup (two native reads at a time)
    -> publish each result immediately
    -> display selected entry without waiting for slower dictionaries
```

All enabled ready local dictionaries participate, even if not selected as online
sources. Bounded concurrency avoids launching up to 32 heavyweight native reads at
once. Catalog metadata is protected briefly; independent read-only JNI lookups must
not hold one global lock throughout their execution. Give visible document loading
its own bounded path so it is not queued behind every dictionary lookup.

**User-confirmed target: <500ms from tapping a word to the selected entry being
visible and usable.** Measure cold and warm cases separately and retain misses.
Lookup-return, React commit and native readiness are attribution signals, not a
substitute for visible content. No artificial delays or relaxed correctness checks
to manufacture a passing number. Use source/revision-scoped bounded inert caches
only when profiling justifies them; never cache live publisher execution.

## Implementation and acceptance

1. Replace Android's prepared/sanitized-document bridge with a direct native page
   viewer and general local-resource/alias handling. Remove superseded Android code.
2. Preserve app theme/native controls and bounded page disposal. Test original
   publisher translation/chart/icon/audio behavior, selection and keyboard.
3. Remove native lookup serialization; keep per-source incremental results and
   two-read concurrency. Cover cancellation and changed-source reconciliation.
4. Profile the actual word-tap path on the physical device. Record build identity,
   source set, raw samples, median/max, cold/warm state and visible readiness.
   Fix measured bottlenecks; disclose any remaining >500ms cases.
5. Run scoped tests/typechecks, verify user-visible/native behavior, commit only
   dictionary changes, and build an ARM64 dictionary-preview APK for user testing.
   Preserve unrelated worktree changes and installed app data/signing identity.

No backend schema change. Test builds can enable the existing dictionary acceptance
variant; ordinary release defaults remain unchanged until qualification is reported.

## Implemented checkpoint and measured limits

Implemented the normal native WebView, direct native document/resource loading,
completion-owned read limits, source-grant/revision checks, native selection/keyboard,
page-ID event fencing, and disposal on switch/close/background. Android's old
prepared-document/bridge route is removed. Shared lookup publishes sources separately,
prioritizes a requested source, and runs two local reads concurrently. JNI lookup and
document reads no longer hold the catalog lock for their whole duration. No live-page
cache, prewarming or custom Android process was added.

### Physical Android evidence

RMX3478, Android 16 / API 36, WebView 153.0.8010.36. In-place signed ARM64 debug
acceptance APK with **production-mode JS** (`__DEV__=false`), not a release APK.
An ignored transparent harness forwards the real word-click hook, reader, modal and
native-view events; no fake dictionary responses. Enabled sources: LDOCE6++ En-Cn
V2-19 and Collins COBUILD overhaul V2.30; explicit own-resource grants; existing
indexes retained. Read-only originals were not changed.

Latest native artifact SHA-256:
`b3df57e2ad52cf3139c34b26a5c78bb16809ba204ebd95802a3826ab5c7c308b`.

| LDOCE `apple` measurement                              | Cold process / first WebView (n=1) | Warm reopen, fresh WebView (n=5) |
| ------------------------------------------------------ | ---------------------------------: | -------------------------------: |
| Native touch timestamp → post-ready two-RAF checkpoint |                            1565 ms |       685, 664, 585, 645, 558 ms |
| Median / maximum                                       |                     1565 / 1565 ms |                     645 / 685 ms |
| JS press handler → native visual-ready event           |                            1509 ms |                       533–658 ms |
| Individual concurrent source queries                   |                       121 / 178 ms |                        52–154 ms |

**The <500 ms target is not met.** The native-ready event precedes removal of the
React loading cover; the two-RAF checkpoint is a paint attribution proxy, not proof
that every publisher resource/interaction is ready. Readable definitions and controls
were separately inspected on-device. Do not present these as release-build percentiles
or a complete screen-video latency study. Cold means fresh app process/first WebView,
not cleared app data, indexes, OS file caches, or a reboot. An earlier v2 run measured
1700 ms cold and 585–679 ms warm; do not pool different artifacts.

The cold sample spends ~437 ms before native view mount and ~1072 ms from mount to
native-ready. Source reads overlap and do not wait for the slowest source to publish.
Remaining cost is mainly document/resource validation and WebView startup/paint; no
further reader or security-boundary rewrite is justified by the current small sample.

Observed: correctly sized LDOCE speakers/image/fonts, Word Origin expansion; Collins
first-definition and example translation reveals, native speaker icons, Trends chart;
selection/Copy menu, keyboard entry into an in-memory diagnostic input, scroll and
source switching; trusted `cooking apple` confirmation/lookup; readable light content
under light/dark theme; active native audio released on close; empty WebView target
list after close and rapid close; background returns to closed popup and fresh reopen.
The keyboard probe is not original-corpus form coverage, nor is a native accessibility
tree TalkBack qualification.

Some original assets remain unavailable through the approved source: LDOCE Optima
fonts (fallback used) and Collins `colcobuildoverhaul_config.ini` (visible asset warning).
No original files were synthesized or changed to hide these failures. TalkBack,
rotation/provider matrix, hostile renderer recovery and release-APK timings remain
unqualified. Desktop's earlier compiled-host confinement test remains separate from
final WordInspector/installer qualification. These are test-build results, not release
approval or a guarantee of arbitrary dictionary compatibility.

### Verification and restoration

- Mobile/shared/Web/Desktop typechecks pass.
- Mobile linked-modal/settings: 18 tests; shared dictionary/hooks: 126 tests;
  Web runtime/settings: 13 tests; native Android: 19 tests — pass. The final removal
  of the unused prepared-document cache and static publisher-specific conversions
  replaced those superseded tests; its 46-test focused rerun and shared typecheck pass.
- Desktop local-dictionaries, presentation and bootstrap scripts pass, including
  their native reader/desktop build prerequisites.
- Receipts remain local under `tmp/dictionary-popup-fix/simple-webview/`, including
  raw v2/v4 timing samples, resource reports, APK hashes and scoped test logs.
- Restored the prior same-signer APK and byte-identical catalog; no uninstall/data
  clear. Removed owned harness files, Metro/proxy, video and ADB mappings only;
  preserved unrelated mappings and returned the original app to foreground.
- A cleanup stdin transport timed out; the stopped app's catalog was immediately
  recovered from the verified baseline via an owned temporary file, then hash-checked.
  The failed attempt and recovery receipt are retained rather than hidden.

## Extended physical-device matrix — 2026-10-12

This continuation fixes three reproduced bugs, without changing the renderer
architecture, normal-release gate, resource grants or admission limits:

- Source tabs now align using their measured native positions and content extent,
  not `index * 120`. The selected Webster tab was previously offscreen while its
  definition was visible. The same physical-device reproduction now passes.
- Fragment-only `entry://#...` links remain native in-document jumps. OLCC's
  existing third-section anchor previously did nothing; the original control now
  scrolls to that section. Links to other entries still require app confirmation.
- Missing/unsupported native pronunciation reports optional-media feedback rather
  than “Couldn't load definitions.” The readable entry remains usable. This does
  **not** add a Speex decoder.

### Corpus and functional coverage

Same RMX3478/API36/WebView153, same-signer ARM64 diagnostic APK, production JS
(`__DEV__=false`), real shared word-click hook/reader/modal/native viewer. Fifteen
ready sources were enabled together. This is not packaged-preview acceptance.
Final diagnostic APK SHA-256:
`863e30e9275667dfd81894352b04d36a75bca512cbe1529762e3219e18804b7c`.

| Sources                                      | Observed coverage / limits                                                                                                                                    |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| LDOCE6++, LDOCE5++                           | Definitions, images, native MP3 playback, selection, links; origin/example translation controls. Optional Optima fonts are absent from originals.             |
| Collins Overhaul V2.30                       | Definitions, native MP3, translation reveal, Trends chart, image and entry links. Actual config/switch companions resolve the earlier missing-config warning. |
| Collins CN-HD, EN-HD, CN, EN                 | Definitions/layout, selection and entry links; these entries expose no native sound control.                                                                  |
| Collins Audio, both folder copies            | Readable entries/selection; `.spx` audio remains unsupported, now with non-blocking feedback.                                                                 |
| New Oxford                                   | Static definitions and selection; no applicable sound/entry controls in the tested entries.                                                                   |
| OLCC four-in-one                             | Definitions, selection, term links and repaired in-document section jumps.                                                                                    |
| OALD9, OALD10                                | Definitions, native MP3, translations/origin panels, links; OALD10 image enlargement. OALD9 full-size image hits the existing dimension cap.                  |
| Webster bilingual 2019/v3, Webster bilingual | Definitions, native MP3, selection and entry links; 2019 entry-list expansion. The older publisher CSS hides its entry-list control.                          |
| TLD                                          | Not admitted: 4,362,467 keys exceeds the 1,000,000-key bound. Android rebuild and independent native CLI both reproduce `limit-exceeded`.                     |

- Thirty `apple`/`run` cases across the fifteen ready sources completed document,
  resource/network, JS-exception, CPU-profile and screenshot capture. These use an
  explicitly labelled **same-entry diagnostic reload**, not tap-latency timing.
  No publisher-script exceptions or horizontal overflow were captured.
- Final interaction coverage: selection and native Copy-menu visibility **15/15**;
  background retirement/foreground-closed/fresh reopen **15/15**; source switching
  through all fifteen sources **14 transitions**, with one live target; final close
  leaves no WebView targets. Clipboard content and TalkBack were not tested.
- Native playback was confirmed via new current-process player IDs for **7 sources**;
  **2** Speex sources have expected unsupported feedback; **6** have no applicable
  sound link. Trusted entry confirmation and preferred-source provenance passed for
  **12** sources; the remaining **3** have no applicable link.
- Nine applicable publisher-control checks passed. The older Webster entry counter
  is `display:none` in original CSS, not a failed visible control. OALD9 `run` has
  two matching publisher records; the first shows `ski run`, and the second/main
  record is reachable through the native record selector. No publisher-specific
  ordering rewrite was introduced.
- OALD9's `fullsize/fruit_comp.jpg` exists and decodes as a **2168×1760**, 651,725-byte
  JPEG. Its width exceeds the existing **2048** dimension cap; the thumbnail works.
  LDOCE font failures were independently checked against all source MDD keys and
  loose files: the requested fonts are missing, not incorrectly scoped grants.
- Initial provisional-document capture races, wrapped-link/blank-centre gesture
  errors and the hidden-control attempt are preserved with corrected reruns or
  explicit applicability evidence. They are not counted as renderer defects.

### Performance and verification limits

Quiet, unprofiled native-touch → post-ready two-RAF attribution with all fifteen
sources enabled, fresh WebView per open:

| Source (`apple`) | Warm n | Median / maximum |
| ---------------- | -----: | ---------------: |
| LDOCE6++         |      5 |     831 / 847 ms |
| Collins Overhaul |      5 |     899 / 916 ms |
| OALD9            |      5 |     784 / 967 ms |
| Webster 2019     |      5 |     750 / 777 ms |

Fresh process/first WebView LDOCE6: **1819 ms, n=1**. The **<500 ms target remains
unmet** (0/20 warm samples). These are paint-attribution checkpoints, not complete
interaction-ready or release percentiles, and are not pooled with the earlier
2-source run. Warm time before view mount was 224–335 ms and mount-to-native-ready
419–650 ms. No security-boundary change, live-page cache or prewarming was added to
manufacture a passing result.

Native Perfetto captured a separate profiled three-open sequence: main/JS/render
threads and jank events are visible, but app-symbol attribution is limited. Its
kernel-frame “emulator” boilerplate is inaccurate for this physical device; RSS
movement is not proof of a leak. React commit profiling was unavailable because
the production runtime has no DevTools hook. WebView JS CPU profiles and native
logs were retained; no fatal native/JS crash was found in the captured app log.

Focused verification: **52 mobile modal tests**, **20 actually executed native
unit tests**, mobile typecheck and same-signer native build pass. Device regressions
cover the tab, fragment and optional-audio fixes. Receipts, profiles, failed attempts
and corrected cases are local under `tmp/dictionary-popup-fix/device-matrix/`.

Restoration is complete: verified all **74 copied files / 9,698,806,977 bytes** and
PC originals, unlinked only the added SAF folder and removed its generated indexes,
restored the byte-identical baseline catalog and same-signer APK, removed the owned
corpus/two added companions/helpers/servers/mappings, and returned the normal app
to foreground. Cleanup first stopped on an overly strict empty-directory assertion;
verified-empty owned index directories were then removed and restoration resumed.
Original files, baseline grants, unrelated ADB mappings and app data were preserved.
The earlier preview APK does not contain these continuation fixes.

## Approved large-source, image and Speex expansion

The following supersedes the earlier retained TLD/image/Speex limitations, but
**does not enable normal releases or complete the <500 ms popup target**.

- MDX admission is now **10,000,000 keys**. Persistent-index limits are **512 MiB
  per source**, **4 GiB estimated temporary storage**, and **2 GiB active catalog
  indexes** on both clients. External-sort RAM remains **8 MiB** and the fallback
  in-memory locator remains one million rows / 32 MiB. Larger sources require a
  persistent index; admission is not a guarantee that every source fits every
  other byte/metadata/time bound.
- Real TLD's **4,362,467 keys** built a **137,027,356-byte index**, with untouched
  original SHA-256. Windows native build took **6.837 s**; the physical Android
  ARM64/JNI build took **7.243 s**. Reopened lookups/documents passed on both.
  Desktop's actual catalog also prepared, closed, restored and queried the
  > 64-MiB index successfully. Android's probe used a test-owned read-only file
  > descriptor, not a new SAF/catalog UI qualification.
- Image edges now allow **4096 pixels** while retaining **4 × 1024² pixels per
  frame** and the existing aggregate/frame budgets. This relaxes aspect ratio,
  not maximum per-frame pixel memory. The original **2168×1760** Oxford JPEG
  passes shared admission and Android bitmap decoding (**15,262,720 bytes**).
  A complete publisher-WebView image interaction was not replayed in this pass.
- Scoped `.spx` resources now decode on demand through pinned libspeex 1.2.1 +
  Ogg framing to PCM/WAVE in the existing native helper/JNI. Original files are
  unchanged, no archive-wide extraction or server is involved. Decoder jobs
  retain cancellation, CRC validation, packet/input/output limits and stereo
  reconstruction. See the [native reader contracts](../../packages/native/mdict-reader/README.md#speex-pronunciation).
- Actual Collins samples are **32-kHz stereo Ogg/Speex**. Direct Android
  MediaPlayer rejected the original clip; all three samples subsequently passed
  the new ARM64 JNI decode and MediaPlayer prepared/start/completion callbacks
  on the physical phone, including a cancelled-job rejection. Desktop's scoped
  catalog conversion passes with a redistributable synthetic Speex fixture.
- Focused checks: **21 Rust tests**, Clippy with warnings denied, **21 Android
  JVM tests**, shared media tests, shared/mobile typechecks, five linked-modal
  Jest tests, and the Desktop local-dictionary build/catalog/presentation/bootstrap
  suite pass. An ARM64-only diagnostic APK builds, includes codec notices, and
  all 33 native libraries retain 16-KiB ELF LOAD alignment. It was **not installed**
  and is not a new preview/release qualification.

Evidence is local under `tmp/dictionary-compat-expansion/`. Phone probe copies
were removed after exact inventory/hash verification. No installed app, app data,
SAF grant or port mapping was changed. The original LDOCE font omissions remain
unchanged and continue to use readable fallback text.
