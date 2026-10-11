# Mentor review: a general runtime for local dictionaries

**Historical brief:** This is the document reviewed by the mentor before the second experiment round. Its engine, platform-selection and snapshot-first recommendations are superseded by the [mentor follow-up and measured decisions](linked-dictionary-runtime-follow-up.md) and [current implementation plan](linked-dictionary-compatibility-runtime.md). Read the follow-up for the current proposal; retain this brief as review context.

**Historical status at review:** the replacement was not implemented or release-qualified. The strict-offline experiments rejected the ordinary Android HTTPS host. The later [simple viewer decision and implementation](linked-dictionary-compatibility-runtime.md) explicitly relaxes Android's zero-egress guarantee and supersedes that rejection as a product gate. Normal-release gates remain disabled.

## Review request

> We are building an unreleased English-learning app with local MDX/MDD dictionaries on Android and Electron Desktop. Our static renderer breaks publisher interactions and styling. We propose preserving bundled HTML/CSS/JavaScript inside a confined offline runtime, rather than writing dictionary-specific repairs.
>
> Please challenge the architecture, especially the threat model, Android process/surface integration, and dependence on an experimental Chromium network policy. Distinguish evidence from assumptions. Recommend what to keep, change or reject, and identify the smallest additional tests needed before implementation or release. We want a maintainable general solution, not a Collins-specific fix or unnecessary infrastructure.

## 1. Product context and constraints

LumoraLingo is an English-learning app. A learner can select local dictionaries and switch between them in a word-lookup popup. Some dictionaries are effectively small web applications, not just definition text:

- **MDX:** dictionary entries, often containing formatted HTML.
- **MDD:** accompanying resources such as images, audio and fonts.
- **Companion files:** stylesheets, scripts and configuration/data files that may live beside the dictionary. A file named `.ini` can, in practice, be loaded as JavaScript by a publisher.

Relevant architecture:

- Android client: Expo/React Native, with a native local-dictionaries module and WebView rendering.
- Desktop client: Electron.
- Shared TypeScript presentation/lifecycle code and an existing bounded dictionary reader.
- Existing reader/catalog contracts include source revisions, explicit folder/resource access, cancellation and bounded caches.

Constraints to preserve:

1. Original files stay read-only and in place. No whole-dictionary extraction/copy, cloud upload or silent online fallback.
2. Publisher content must not receive app credentials, account stores, arbitrary filesystem access, general native/IPC APIs or unrestricted networking.
3. The main application must retain its normal network access.
4. Close, source/account changes and backgrounding must revoke the viewer's authority and stop its work/audio. Cached data must not resurrect an expired authorization.
5. Preserve the existing popup experience; do not quietly replace Android lookup with a separate full-screen dictionary app.
6. This proposal targets Android and Desktop. Existing structured/online dictionaries keep their renderer. It does not establish iOS or ordinary-browser support.

## 2. User-visible problems and causes

| Problem                                                                | Diagnosis                                                                                                                                                                                                        |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| LDOCE pronunciation icons are too large.                               | Replacing logical image paths with opaque resource IDs breaks publisher selectors such as `img[src*="spkr_"]`, so intended sizing no longer applies.                                                             |
| Clicking the first Collins definition does not reveal its translation. | Publisher scripts implement the interaction, but the static renderer removes them.                                                                                                                               |
| “Trends of apple” does not open.                                       | It needs publisher code to create a canvas chart, manage range selection and collapse the section. A static HTML disclosure cannot reproduce the whole behavior.                                                 |
| Switching dictionaries flashes or shows an incomplete page.            | Document readiness and native painted-surface readiness are different. The host needs a stable transition rather than exposing an empty/default surface during replacement. The proposed fix remains unverified. |

There are already uncommitted static-renderer fixes, including lifecycle/cache improvements and selected Collins DOM conversions. The redesign should preserve general correctness improvements but replace the publisher-specific conversions. It should not discard unrelated work or simply enable scripts in the existing host.

## 3. Before and proposed architecture

### Before

```text
Dictionary HTML + CSS + JavaScript + resources
                       |
                       v
              Static sanitizer
              - removes scripts
              - rewrites resource paths
              - adds selected publisher-specific repairs
                       |
                       v
                  Static viewer
             Broken interactions and selectors
```

### Proposal

```text
Original local dictionary files (read-only)
                       |
                       v
              Existing bounded reader
                       |
                       v
           Lease-scoped local resource host
           Only the selected source + revision
                       |
                       v
          +--------------------------------+
          | Confined publisher runtime     |
          | Original HTML, CSS, local JS   |
          | and admitted local resources   |
          +--------------------------------+
                       |
                       v
               Existing lookup popup

Required boundary:
  no app accounts / general native APIs / arbitrary files / internet
```

The last line is a **required security property**, not a claim that the experiments have already proved it for every channel.

A **lease** is a temporary authorization to display one entry from one dictionary revision. A unique local origin belongs to that lease. Closing or retiring it invalidates subsequent requests, even if the underlying file still exists.

### Shared runtime responsibilities

- Resolve relative/root-relative URLs against logical dictionary paths, preserving CSS selectors and publisher script behavior.
- Serve local dependencies lazily with explicit MIME/encoding and bounded requests/bytes. Do not expose a general filesystem server.
- Preserve IDs, classes, data attributes, handlers and script order. Avoid dictionary-name branches and publisher-specific JavaScript rewriting.
- Resolve recognized MDict resource aliases without granting real `file:` or `content:` access. Unsupported dynamic aliases must fail clearly, not escape the resource boundary.
- Route entry and pronunciation actions through narrow, current-dictionary validation. No generic native bridge.
- Treat publisher messages as untrusted, including any claimed “ready” message. Readiness messages cannot grant privileges.
- Keep caches source/revision-bound and finite. Cache inert data, not live publisher runtimes or reusable expired leases.
- Make missing dependencies and unsupported capabilities visible instead of quietly fetching online resources.

Inline JavaScript support does not automatically imply permission for `eval`, workers, nested frames or arbitrary external navigation. The initial proposal denies those capabilities unless separately justified and qualified. This is a general runtime with an explicit support envelope, not unrestricted browser compatibility.

## 4. Platform candidates

### Android: network-denied native process with an embedded surface

```text
Main app process                         Dictionary-host process
RN popup + account state                 Minimal native bootstrap
Normal networking                       Process INTERNET denied
          |                              Separate WebView data directory
          | narrow native resource/lifecycle contract |
          +------------------------------------------->|
          |<-------- remote rendered surface ----------|
```

Use a dedicated normal application process with manifest-scoped INTERNET denial. A WebView hosted there renders into `SurfaceControlViewHost`; the main UI embeds its remote surface. The main process keeps its own networking.

Important limits:

- This is a **same-UID application process**, not a separate-UID kernel sandbox against arbitrary native-code compromise.
- It must not initialize RN/cloud/account SDKs or receive network-capable file descriptors or a general-purpose network broker.
- The production manifest, process bootstrap and actual WebView network-service ownership need verification.
- An `isolatedProcess` service is not a proven drop-in alternative: its distinct UID creates WebView private-storage initialization problems.
- The prototype's minimum SDK was 30, but only API 36 was tested. Supported Android/provider versions remain a decision.

### Desktop: isolated WebContents/session plus engine-enforced policy

Use a sandboxed WebContents, nonpersistent isolated session, no app preload, Node disabled, context isolation enabled, and denied permissions/downloads/external navigation. Serve resources through a custom local protocol, not a general HTTP/filesystem server.

CSP and resource interception remain useful but are not sufficient network isolation. The candidate adds response-owned `Connection-Allowlist` enforcement, including WebRTC blocking.

**The major risk:** on the tested Electron/Chromium version, this policy was origin-trial gated. It worked only after explicitly enabling `OverrideConnectionAllowlistOriginTrial`. This is an experimental testing override, not a stable API guarantee.

The proposal therefore requires a pinned, qualified engine configuration, host-controlled policy checks before publisher execution, and upgrade regression tests. It must not depend on expiring online origin-trial tokens. If stable enforcement cannot be maintained, stop this Desktop path and evaluate a separately network-denied helper or a qualified newer engine. A proxy or JavaScript API monkey-patch is not an equivalent fallback.

## 5. What was actually tested

These were standalone throwaway hosts, not packaged-app acceptance:

- Physical Android 16 / API 36, WebView **153.0.8010.36**.
- Windows Electron **43.1.0**, Chromium **150.0.7871.47**.
- Network probes used an owned loopback listener, not an external STUN service. STUN is part of WebRTC connection setup; receiving its packets demonstrates traffic outside ordinary HTTP interception.

| Experiment                                              | Observed result                                                                                                                                                                               | What it supports                                                                                                                                                                            |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Original Collins code in both hosts                     | Definition/example translations revealed; Trends rendered; range selection and collapse worked.                                                                                               | Preserving publisher code can restore these interactions without implementing Collins controls ourselves. Translation reveal is the publisher's one-way behavior, not necessarily a toggle. |
| Same LDOCE icon bytes and publisher CSS, different URLs | Natural 39×39px images displayed at 39px with opaque paths; at a 16px font size, logical paths restored 16px red/blue and approximately 11.2px green icons.                                   | The path/selector mismatch is a demonstrated sizing mechanism. This is not full LDOCE or audio-playback acceptance.                                                                         |
| CSP + request restrictions, with/without opaque iframe  | Electron emitted 100 bytes / five STUN packets. Existing Android WebView restrictions also allowed the probe.                                                                                 | Reject ordinary iframe/HTTP isolation as the complete no-network boundary.                                                                                                                  |
| Android INTERNET-denied process                         | IPv4/IPv6 TCP/UDP socket creation all failed with `EPERM`; zero STUN bytes arrived. The main process retained all four socket capabilities. Real taps still operated the embedded dictionary. | Feasibility of process-scoped denial plus interactive remote rendering on this device/provider.                                                                                             |
| Electron policy header under default configuration      | Both custom-protocol and loopback-HTTP variants still emitted STUN, including opaque-frame variants.                                                                                          | Merely adding the header does not activate the policy on this engine.                                                                                                                       |
| Electron explicit feature activation + policy header    | Both transports blocked the probe with `NotAllowedError` and zero bytes; matched CSP-only controls still emitted 100 bytes. Local fetch and publisher interactions continued working.         | A feasible but experimental engine-policy candidate. An HTTP server is not needed to solve this particular issue.                                                                           |

### Limits and failed attempts that matter

- Zero packets from one probe is **not** proof of complete network confinement. DNS, TURN over UDP/TCP/TLS, remote ICE candidates, WebTransport, redirects, alternate schemes, navigation and descendant policy inheritance remain unqualified.
- Android initially displayed the remote surface but did not deliver working touch input. `SurfaceView.setZOrderOnTop(true)` enabled the later successful interactions. RN popup overlays, clipping, accessibility, resize/rotation and nested scrolling are still untested.
- Initial Electron launches failed before measurements; removing inherited `ELECTRON_RUN_AS_NODE` enabled later runs. Some measured runs still logged an internal `sandboxed_renderer` / `startupData.preloadScripts` error. That must be diagnosed before asserting packaged sandbox correctness.
- Initial Desktop responses omitted a charset and displayed garbled characters. Explicit UTF-8 responses corrected that harness issue. Revealing a translation is not sufficient; encoding must also be correct.
- The bounded Collins capture lacked one stylesheet and an image. These tests do not prove complete dependencies, pronunciation playback or broad corpus support.
- No new-runtime switching or cold-start benchmark was completed. Earlier **static-host** observations were approximately 3.2s cold and 0.46–0.63s warm; they are not performance results for this architecture.
- Publisher JavaScript can consume CPU/heap and allocate DOM/canvas resources. Byte/request limits alone do not bound execution; external watchdog/recovery and termination ownership remain design work.

## 6. Proposed no-flash switching

```text
Before:
  Remove old page -> empty/default surface -> new page fills in

Proposal:
  Freeze old visual -> stop old execution/audio
                    -> prepare successor out of view
                    -> host-confirmed first paint
                    -> swap/reveal
```

Retain only a short-lived noninteractive visual, not another running dictionary. Indicate loading so the old visual cannot be mistaken for the newly selected source. Clear it immediately on source/account retirement. Preserve popup chrome and respect reduced-motion preferences.

This is a proposed implementation, not an experimentally verified improvement. Cold startup must be profiled separately; increasing a reveal timeout is not a latency optimization.

## 7. Alternatives and trade-offs

| Option                                                                | Benefit                                                                         | Reason to reject or reconsider                                                                                                                                       |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Keep static rendering and add publisher-specific repairs              | Smaller runtime authority; simpler platform integration.                        | Cannot generally reproduce arbitrary local charts/handlers. Acceptable only if the product deliberately chooses reduced compatibility.                               |
| Enable scripts in the current viewer or rely only on an opaque iframe | Lowest apparent implementation cost.                                            | Insufficient isolation: tested network bypasses remain, and app authority must not be exposed. Not the proposed solution.                                            |
| Confined publisher runtime with platform adapters                     | Preserves behavior across dictionary families; keeps one presentation contract. | Android surface/process complexity and Desktop engine-policy maintenance are substantial. This is the recommended direction to review, not a proven shipping design. |
| Stronger separately sandboxed helper/runtime                          | Potentially clearer process/network boundary.                                   | Additional packaging, updates, IPC, rendering and platform maintenance. No such helper has been qualified here; not an effortless fallback.                          |

## 8. Suggested delivery gates

1. **Resolve architecture risks first:** agree on threat model, supported Android floor/providers, Desktop engine-policy strategy, recovery ownership and acceptable compatibility limits.
2. **Prove the real platform adapters behind disabled gates:** actual RN popup and embedded Desktop host; resource, message, navigation, network, crash and lifecycle boundaries.
3. **Replace the static-specific presentation path:** logical resources, local dependencies, encoding/MIME, narrow actions and source-neutral caches. Preserve existing general correctness fixes.
4. **Implement and measure UX:** paint-confirmed switching, pronunciation, scrolling, theme behavior, close/reopen, cold versus warm timing.
5. **Qualify breadth and failure behavior:** Collins, LDOCE and another distinct dictionary family, plus synthetic publisher-neutral and hostile fixtures. Missing/unsupported platform policy must disable execution, not silently weaken the promise.
6. **Enable releases only after physical/packaged acceptance.** Neither the prototypes nor unit/JVM tests establish this gate.

Licensed dictionary assets used locally must not become tracked fixtures; synthetic fixtures should cover general mechanisms.

## 9. Questions for the mentor

### Blocking architecture questions

1. **Threat model:** Is denying malicious publisher web content access to accounts, arbitrary files and network sufficient, while relying on the browser sandbox against native exploits? Or should this product require a stronger separate-UID/process security boundary from the outset?
2. **Desktop viability:** Is an explicitly enabled experimental Chromium network policy an acceptable pinned dependency? What evidence and upgrade/rollback discipline would make it acceptable, or should we reject it before integration?
3. **Android complexity:** Is a remote WebView surface in a dedicated network-denied process a reasonable fit for an RN popup? What input, accessibility, z-order, lifecycle or provider pitfalls would you test first?
4. **Compatibility envelope:** Which publisher capabilities should be supported initially? Which should produce a clear limitation instead of expanding permissions—for example dynamic `file:` aliases, nested frames, workers or `eval`?

### Design and verification questions

5. Is a temporary source/revision lease plus a logical-path resource host the right module boundary? Are we overlooking ways to read stale/cross-source resources or confuse publisher messages with trusted host actions?
6. What is the smallest convincing confinement test matrix? Which source-reviewed guarantees must complement packet observations, and what must be requalified on engine/provider updates?
7. How should CPU/memory abuse and renderer hangs be contained and recovered without harming the main app?
8. Is the frozen-visual, paint-confirmed switch the right UX/lifecycle approach, or is there a simpler design that avoids flashing without keeping retired content alive?
9. Would you change the delivery sequence to reduce risk or scope? What would make you choose deliberately limited static compatibility instead?

**Requested feedback format:** keep/change/reject for the overall architecture and each platform adapter; the top three blockers; and the next bounded experiments or acceptance criteria that would resolve them.

## Further reading

The brief above is sufficient for an initial review; these links provide detail:

- [Detailed runtime proposal](linked-dictionary-compatibility-runtime.md).
- [Original linked-dictionary plan and existing contracts](linked-local-dictionaries.md) — its static-only presentation direction is superseded by the proposal, not its read-only/catalog/reader contracts.
- [WICG Connection Allowlists explainer](https://github.com/WICG/connection-allowlists).
- [Pinned Chromium 150 runtime feature definitions](https://github.com/chromium/chromium/blob/150.0.7871.47/third_party/blink/renderer/platform/runtime_enabled_features.json5) — search for `ConnectionAllowlist` and `OverrideConnectionAllowlistOriginTrial`.
- [AOSP Android 16 process permission parser](https://github.com/aosp-mirror/platform_frameworks_base/blob/android16-release/core/java/com/android/internal/pm/pkg/component/ParsedProcessUtils.java) and [netd client enforcement](https://android.googlesource.com/platform/system/netd/+/refs/heads/android16-release/client/NetdClient.cpp).

Raw experiment scripts, receipts and private assets remain local-only under `tmp/dictionary-popup-fix/compat-experiments/`; they are not required to understand this brief and will not be present in a fresh clone. No new production runtime or release enablement is implied by this document.
