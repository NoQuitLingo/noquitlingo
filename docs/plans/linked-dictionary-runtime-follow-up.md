# Dictionary runtime: mentor follow-up and measured decisions

**Status:** Historical platform-selection experiments, **not production acceptance**. The later [implementation checkpoint](linked-dictionary-runtime-implementation.md) records the resource foundation, actual gated Desktop host and Android popup failures. Dependencies were unchanged during the experiments below; the subsequent implementation upgraded Desktop Electron. Normal-release gates remain disabled.

**Current direction:** read the [simplified viewer plan](linked-dictionary-compatibility-runtime.md).
The user chose an ordinary embedded Android WebView and explicitly relaxed the
absolute-zero-network requirement. The denied-process recommendation below is
historical; its measured network and lifecycle results are not retracted. The
[implementation checkpoint](linked-dictionary-runtime-implementation.md) and
[original mentor brief](linked-dictionary-runtime-mentor-review.md) preserve that
history, not the current platform recommendation.

## Executive decision

The mentor's central corrections were right:

1. Keep original publisher HTML/CSS/JavaScript and logical URLs instead of expanding dictionary-specific transformations.
2. Prefer a shipped browser policy over an experimental activation flag.
3. Make **termination**, not just future resource denial, part of every lease.
4. Start switching with stable popup chrome and a theme-matched loading panel, not snapshots.

The new measurements narrow the platform choices:

| Candidate                                                                                       | Follow-up result                                                                                                                                       | Decision                                                                                                                                                             |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stock Electron 44.7.0 / Chromium 152.0.7977.130, isolated session, custom protocol              | Local functionality worked with **deny-all** Connection Allowlist; controlled prohibited transports emitted no bytes. No experimental activation flag. | Preferred Desktop candidate. Qualify it in the actual packaged application next.                                                                                     |
| Ordinary Android WebView 153, dedicated profile, intercepted HTTPS, `response-origin` allowlist | Same-origin WebSocket/preconnect sent TLS; WebTransport sent UDP despite `blockNetworkLoads`.                                                          | Reject **this configuration** as the offline boundary.                                                                                                               |
| Same Android host with an empty connection allowlist                                            | Stopped the WebSocket probe, but also prevented the required local script and fetches.                                                                 | Not a compatible replacement for the required general runtime.                                                                                                       |
| Android INTERNET-denied dictionary process                                                      | Earlier process/socket and original-publisher evidence remains useful.                                                                                 | Conditional next Android candidate, now justified by a measured failure—not chosen merely because publisher scripts exist. Real popup composition remains a blocker. |

This does **not** prove that every possible embedded-WebView design is impossible. It rules out the tested combination of virtual HTTPS, interception, CSP, profiles and Connection Allowlists as a general no-network host. Do not spend time integrating that failed configuration into RN unchanged.

## 1. What changed in the engine assumptions

The current primary sources confirm the mentor's update:

- Chrome's official [announcement](https://developer.chrome.com/blog/connection-allowlist-announcement) states availability beginning with Chromium 152.
- The [approved shipping discussion](https://groups.google.com/a/chromium.org/g/blink-dev/c/rFiZF7fPIv4) explicitly includes Android WebView 152.
- [Electron release metadata](https://releases.electronjs.org/releases.json) lists 44.7.0 with Chromium 152.0.7977.130.

We downloaded the official Windows x64 Electron 44.7.0 archive and verified it against the release's `SHASUMS256.txt`:

```text
eee30dc8fa1f5ea95490e59f44e46ea68dd24c6e93d22facf70fe5c2d4c2665c
```

The measured binary reported the expected versions. No `OverrideConnectionAllowlistOriginTrial`, equivalent activation flag, origin-trial token, or policy monkey-patch was used. The repository's installed Electron and lockfile were left unchanged in this experiment round; they were upgraded in the later implementation checkpoint.

## 2. Android: the allowed-origin problem is real

### Configuration

Physical RMX3478 device, Android 16 / API 36; provider `com.android.webview` **153.0.8010.36**; AndroidX WebKit **1.14.0**.

A fresh, disposable native app hosted an ordinary embedded WebView. `MULTI_PROFILE` was supported; the dictionary profile was assigned before navigation. No app JS/native bridge was installed. File/content access, permissions, popups and external navigation were restricted.

The main document was loaded by `loadUrl()` through `shouldInterceptRequest()`, not `loadDataWithBaseURL()` or a meta tag. Host-owned responses supplied CSP and:

```http
Connection-Allowlist: (response-origin); redirects=block; webrtc=block
```

All ordinary URL requests returned finite local bytes or a local error; `blockNetworkLoads` was enabled. The first publisher script initiated the transport probe. Native listeners outside URL interception observed real loopback TCP/UDP traffic. No external server, global proxy/DNS change or radio change was used.

To make the supposedly local origin observable without contacting a third party, the virtual document origin was `https://127.0.0.1:<owned-port>`. This deliberately provides a reachable endpoint for an origin the policy admits. An unresolvable `.invalid` hostname would conceal the same transport-authority problem, not solve it.

### Measurements

| Probe                                                     | Header  | TCP connections |             UDP bytes | Interpretation                                                 |
| --------------------------------------------------------- | ------- | --------------: | --------------------: | -------------------------------------------------------------- |
| Same-origin WSS                                           | Present |               2 |                     0 | TLS ClientHellos escaped interception.                         |
| Same-origin WSS, positive control                         | Absent  |               2 |                     0 | Probe can generate traffic.                                    |
| Different-origin WSS (`localhost` instead of `127.0.0.1`) | Present |               0 |                     0 | The response policy was effective for the other origin.        |
| Different-origin WSS, positive control                    | Absent  |               2 |                     0 | Same listener was reachable without policy.                    |
| STUN                                                      | Present |               0 |                     0 | Configured ICE servers were stripped.                          |
| STUN, positive control                                    | Absent  |               0 |       100 / 5 packets | Policy-off control reached the UDP listener.                   |
| Same-origin WebTransport                                  | Present |               0 | **7,500 / 6 packets** | Failed handshake still communicated.                           |
| Same-origin preconnect/DNS-prefetch fixture               | Present |               2 |                     0 | Preconnect produced TLS. This is **not** a DNS packet capture. |

The first WSS fixture delivered 1,697 and 1,793 bytes beginning `16 03 01`—TLS handshake records. A `wsError` or WebTransport handshake failure therefore cannot be interpreted as no network communication.

All eight origin-policy/control runs also executed the local script, completed local JSON fetches, returned a local 404 for a missing resource, and painted canvas pixels. The problem was confinement, not simply a broken test page.

### Would deny-all solve it?

We also tested:

```http
Connection-Allowlist: (); redirects=block; webrtc=block
```

The first inline script executed, and the WSS probe emitted no bytes. However, the local script marker was absent and both local fetches failed; the broker recorded only the main-document request. Thus this configuration does not jointly meet the network and dependency-loading requirements.

### Why this is expected

Chromium's [WebSocket policy check](https://chromium.googlesource.com/chromium/src/+/152.0.7977.130/services/network/websocket_factory.cc) normalizes WSS to HTTPS for allowlist matching. Its [network context](https://chromium.googlesource.com/chromium/src/+/152.0.7977.130/services/network/network_context.cc) separately enforces WebTransport, preconnect and host-resolution restrictions. Android interception/cache-only loading is not a general socket firewall.

This is **not** a Connection Allowlist bypass: the policy authorized the target origin. It is a mismatch between an origin allowlist and our stricter requirement, “publisher content cannot cause network communication.”

## 3. Desktop: stock engine plus deny-all is the better candidate

### Configuration and controls

A disposable packaged-shaped host used the verified stock Electron distribution, a dedicated nonpersistent session, registered standard/secure custom protocol, sandbox enabled, context isolation enabled, Node disabled, and no preload. Successful packaged runs reported `app.isPackaged === true` and were launched directly without Playwright's Electron bootstrap.

It is a **throwaway packaged host**, not LumoraLingo's packaged application, installer, or full security audit.

Local URLs used `lumora-dictionary://lease-qualification.invalid/...`. The handler was registered on the dictionary session. Unlike Android's HTTPS interception path, the Electron custom-protocol handler still served dependencies with an empty network allowlist.

| Custom-protocol policy          | TCP connections / bytes | UDP packets / bytes | Local synthetic functionality |
| ------------------------------- | ----------------------: | ------------------: | ----------------------------- |
| Header absent, positive control |               2 / 3,490 |          11 / 7,600 | Worked                        |
| `response-origin`               |                   0 / 0 |               0 / 0 | Worked                        |
| **Empty allowlist `()`**        |               **0 / 0** |           **0 / 0** | **Worked**                    |

The UDP control comprised 100 STUN bytes and 7,500 other transport-probe bytes. The fixture attempted WSS, WebTransport, STUN and preconnect against owned loopback listeners. The policy comparison intentionally let those controlled URLs through CSP so the policy—not a CSP denial—was being measured. A separate stricter configuration with local-only CSP and URL-request denial also passed the compatibility fixture.

Verified together:

- Relative local script loading, including a script served from `settings.ini` with JavaScript MIME.
- Local JSON fetch, local missing-resource 404, CSS and SVG resources.
- Original `src` attributes preserved: equality and prefix selectors sized 39px images to 16px and 11px.
- Inline handler revealing synthetic text; 2D canvas painting.
- CSP denial of `eval` and a blob worker.

Prefer `()` over `response-origin` here: local custom-protocol delivery does not need a network origin exception. In particular, do not add an allowed network hostname just to retain logical paths.

The successful direct packaged runs had empty process stdout/stderr logs and did not reproduce the earlier `sandboxed_renderer` / `startupData.preloadScripts` error. Expected hostile-worker CSP diagnostics were retained in the receipts. This establishes clean startup for this harness; it does **not** identify the exact cause of the earlier harness error or qualify the application's packaging.

## 4. Termination: new evidence, with explicit limits

The lifecycle fixture combined:

1. A running synthetic Web Audio tone.
2. A delayed local resource response.
3. An infinite publisher JavaScript loop.
4. An independently supervised host pulse and a second application-view heartbeat.

No shutdown step asked publisher JavaScript to cooperate.

| Host operation                               | Observation                                                                                                                                                                     |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Android `destroy()` after lease invalidation | Returned in about 11ms in this one run; host/companion kept running; music-active state was false at the two-second post-check.                                                 |
| Android `WebViewRenderProcess.terminate()`   | Returned true; publisher `onRenderProcessGone` arrived about 53ms after retirement began. Companion renderer continued, with a different renderer handle in this configuration. |
| Electron mute + window destruction           | Audio was reported audible before retirement; host mute was applied, destruction was observed, and companion heartbeats continued.                                              |
| Electron mute + forced renderer termination  | Publisher `render-process-gone` was observed about 15ms after retirement began; companion used a different OS renderer PID and continued.                                       |

Both hosts rejected the old delayed response after retirement and produced no `lateDelivered` publisher event. Electron resolved its owned pending response immediately on cancellation. Android's simulated blocking read continued until its delay expired, then rejected delivery. **Stale-result rejection is not physical read cancellation.**

These are single-run observations, not latency budgets. Android's audio-active observation is system-level, correlated with the fixture; it is not a per-lease hardware-output audit. Synthetic Web Audio is not acceptance of every pronunciation codec, blob or native audio alias.

The Android lifecycle test used the ordinary profiled host, **not** the final network-denied process/remote-surface composition. The Desktop test used a companion test renderer, not the actual app shell. Recovery from renderer loss, same-process sharing cases, account/source/background triggers, repeated failures, memory exhaustion and service-process termination still require actual-adapter tests.

## 5. Reader and resource-boundary review

Historical read-only inspection found reasons to preserve the reader, and obligations to strengthen the broker. The later resource-assignment/work-accounting implementation addresses this starting point; the line references below describe the earlier review:

- The native reader checks geometry, reserves memory before allocations and bounds decompression/materialization. `packages/native/mdict-reader/src/lib.rs:81` configures finite limits. They are parser accounting limits, **not** total process/renderer memory limits.
- Current companion discovery is broader than dictionary-specific membership. `apps/desktop/src/main/localDictionaries/catalog.ts:627` and `apps/mobile/modules/local-dictionaries/android/src/main/java/expo/modules/localdictionaries/DictionaryStore.kt:387` admit eligible discovered files under the MDX parent/resource root. At a shared root this can include another dictionary's eligible assets. Containment alone is insufficient.
- Loose script/config/data dependencies are not currently admitted like the proposed runtime requires. Merely extending the filename-extension allowlist would enlarge the overly broad membership set.
- Existing Android resource-cache checks validate source and accessed-file identity before reuse. Preserve that order.
- Revisions use sampled identity/change detection, not immutable multi-file snapshots. Keep operation-time validation, reject detected stale results, and include admitted companions; do not promise detection of every externally concealed same-size edit.
- Some tighter type/aggregate checks occur after extraction. New aggregate/in-flight/repeated-read budgets must account for work and copies, not just final admitted payload sizes.

This was code inspection, not a new execution of reader unit tests or proof of every malicious archive case.

## 6. Revised architecture and switching

```text
BEFORE
Original dictionary -> strip scripts / rewrite URLs / per-dictionary repairs
                    -> static viewer with broken behavior

PROPOSED
Read-only originals
      |
Existing bounded reader
      |
Admitted source resources + revision checks + bounded inert cache
      |
Lease supervisor OUTSIDE publisher execution
      |-- authorize resources/actions
      |-- cancel work and reject stale completions
      |-- stop/mute audio
      `-- destroy execution; confirm termination or escalate
      |
      +-- Desktop: stock qualified Electron
      |            isolated session + custom protocol + deny-all policy
      |
      `-- Android: network-denied process candidate
                   popup surface integration MUST pass before selection

Unsupported/unqualified configuration -> explicit limited static mode
```

```text
SWITCH
Stable popup chrome
      -> theme-matched loading panel
      -> revoke old lease and stop old execution/audio
      -> create successor
      -> host visual-readiness fence
      -> reveal successor OR bounded error/retry

No live old page, screenshot cache, or automatic retry loop required.
```

One shared contract, one evidence-selected adapter per platform. Android fallback composition must not silently replace the existing popup with a separate screen.

## 7. Next implementation slice and remaining release gates

**Current next slice:** the assignments/accounting foundation and initial gated Desktop integration are implemented. Final Desktop popup/installer qualification remains. The Android actual-popup spike exposed selection, surface-recreation and parent-death failures, with TalkBack still untested; resolve and requalify that bounded composition before constructing its full adapter. See the [implementation checkpoint](linked-dictionary-runtime-implementation.md). Same-window overlays cannot simply be repaired with RN `zIndex`.

Stop or use limited static mode if the Android candidate fails close/outside-tap, overlays, clipping, scrolling/dragging, selection, TalkBack, rotation or host recovery. A dialog-themed dictionary Activity would be a deliberate product change, not an invisible technical substitution.

Still required before enablement:

- Actual packaged-app confinement, startup and retirement; no production-host substitution with these probes.
- Controlled DNS, TURN TCP/TLS, remote ICE candidates, navigation/redirect/form/alternate-scheme and descendant-context tests; no claim of complete egress coverage from loopback counts.
- Cross-source/unrelated-file admission, encoded paths, aliases, symlinks/junctions, stale cache/revisions and forged/delayed actions at real broker boundaries.
- Cancellation/termination under all retirement triggers; actual app WebViews/renderers remain usable; bounded retries, no claimed hard per-view memory ceiling.
- Complete Collins, LDOCE and a third-family corpus under final restrictions, including real pronunciation, text encoding and missing dependencies. This round used synthetic assets only; earlier real-corpus evidence was narrower.
- Real popup no-flash/cold/warm measurements, accessibility and the supported Android/provider/Desktop OS matrix, including unsupported-provider fallback.

### Is another mentor review useful?

Yes, but it can be narrowly focused instead of reopening the whole design:

1. **Platform decision:** Is the measured Android allowed-origin failure sufficient justification to proceed to the network-denied-process popup spike, while selecting deny-all custom-protocol Electron?
2. **Resource admission UX:** For ambiguous shared dictionary folders, should we require an explicit dictionary resource set/dedicated subdirectory rather than silently grant all neighboring eligible files? This is a product contract, not merely path normalization.
3. **Android failure policy:** If remote composition cannot preserve the popup/accessibility contract, prefer explicit static mode while investigating alternatives, or explicitly approve a different dictionary UI?

My recommendation is the separate-process popup spike, explicit resource admission, and static fallback—not another custom browser/helper stack or a silent UI change.

## Evidence, reproducibility and cleanup

The synthetic diagnostic hosts used for these experiments have been retired from the source tree. Their sources remain recoverable from Git history; this report preserves the measured outcomes and limitations.

Local raw receipts, logs, verified binary, APK build and source snapshots are under `tmp/dictionary-popup-fix/qualification-round2/`; the earlier publisher experiments remain under `tmp/dictionary-popup-fix/compat-experiments/`. The local results index identifies exact successful and failed runs.

The fresh Android probe was removed only after its installed APK hash matched the ownership receipt; absence was verified. All owned Electron profiles were removed, no round-two Electron processes remained, the original main app was restored, and pre-existing ADB mappings/test setup were preserved. Main/linkeddev/linkedoffline data and original dictionaries were not cleared, rewritten or replaced.

Preserved harness failures include checksum-file parsing/download interruption, one UDP port collision on each host, and a first Electron diagnostic run with an obsolete console-listener signature and `app.isPackaged === false`. Those are **not** passing qualification receipts; corrected successful runs are identified separately.
