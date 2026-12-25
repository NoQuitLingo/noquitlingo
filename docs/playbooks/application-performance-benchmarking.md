---
name: Application Performance Benchmarking
description: Cross-platform SOP for measuring user-visible latency, request cost, cache behavior, and causal performance changes on Web, Mobile, and Desktop.
---

# Application Performance Benchmarking

Use this playbook when diagnosing or comparing interactive performance on Web,
Mobile, or Desktop. It defines the measurement contract; platform-specific tool
commands remain in the linked playbooks.

## 1. Define The Scenario Before Measuring

Keep these scenarios separate because they answer different questions:

| Scenario                                  | Measures                                                      | Reporting rule                                         |
| ----------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------ |
| Real user journey                         | The supported path from a user action to usable content       | Primary product metric                                 |
| Direct route or reload                    | Route/runtime work without preceding native or app navigation | Component diagnosis only                               |
| Synthetic navigation or resource blocking | One suspected cost or dependency                              | Label as diagnostic; never present as the real journey |

Start the clock at the user action named in the report, such as tapping a Continue
card. Do not silently replace it with route navigation or reload. For a dedicated
WebView, verify the native screen/component, WebView target, and final URL; forcing
the WebView to a route that the native navigation policy would reject is not a
valid mobile journey.

Freeze the entry opportunity, required visible targets (including clipped items),
readiness rule, threshold, repetition count and exclusion rules before the first
acceptance attempt. Identify repeated artwork by surface and position as well as
resource identity. A changed layout or target set requires a prospectively approved
new cohort; retain the old results under their original contract. Stop on unexplained
input, identity or observation drift rather than replacing attempts until they pass.
A valid slow run is a negative result, not an exclusion.

## 2. Record An Identity Manifest

Every comparison must identify enough state to reproduce and interpret it:

- Git commit and build kind (`dev`, `preview`, or `release`).
- Device/OS and browser, WebView, or Electron version.
- App/Web origin and actual API backend origin.
- Account alias or fixture identity without credentials.
- Source/content ID plus immutable asset revision and byte length when relevant.
- Entry path, timed action, readiness signal, post-ready observation window, and
  cache profile.

Before comparing environments or implementations, assert that the backend,
account scope, and asset revision are the intended ones. A valid frontend route
pointing at the wrong backend invalidates the comparison. Redact tokens, cookies,
authorization headers, signed query values, and personal account data from all
artifacts.

For a packaged client, bind the installed artifact and embedded bundle to the
actual app and shared-package inputs using hashes and a source map or build
manifest. Record dirty overlays and any generated-file exclusions explicitly.
A successful build or matching Git label alone cannot detect an up-to-date bundle
task that missed a shared-package edit. Reuse an existing artifact only after this
source check; otherwise rebuild on the authorized host. Keep the original capture
receipts immutable when later commits or documentation changes occur.

## 3. Use A User-Visible Readiness Signal

Wait for a route-owned semantic result, not `networkidle`, a loading flag, or the
existence of an empty placeholder. Examples include visible interactive content,
playback readiness, or a Canvas with rendered pixels. A Canvas node existing in
the DOM is not proof that it has painted.

Continue collecting requests and runtime activity for 2–5 seconds after readiness.
Report separately:

```text
user action
  ├─ before ready: critical-path latency, requests, and bytes
  └─ after ready: bounded background work, fan-out, and bytes
```

This separation catches adjacent-page prefetch, thumbnail loading, lazy data, and
other work that may not delay the first paint but can still consume bandwidth,
CPU, or memory and interfere with the next interaction.

Declare the observer schedule too. Inspect tool behavior before connecting:
a status query can initialize a debugger, profiler or screen-sharing transport.
For minimally observed release acceptance, defer intrusive queries and exports
until the primary window ends; collect attribution separately and disclose its
instrumentation. An input-command acknowledgement does not establish application
success; verify the scenario's expected observable outcome.

### Frame-Derived Readiness

Retain the last incomplete and first complete original frames, their clock/PTS
mapping, the entire input-command bracket and clock-alignment uncertainty. Inspect
the actual required content: a changed placeholder or display callback is not
artwork. Report a conservative interval instead of invented millisecond precision.
Hash/independent-decode checks establish image integrity, not that every frame was
visually reviewed; state both coverage limits separately. A sparse encoded tail
or later screenshot cannot prove continuous visual persistence over an unrecorded
part of the observation window.

## 4. Define Cache Profiles Explicitly

“Cold” and “warm” are not sufficient descriptions. State which layers were reset
or retained:

1. App/browser/WebView process and Electron profile.
2. Browser HTTP memory/disk cache.
3. Service Worker `CacheStorage`.
4. Derived media/page asset cache.
5. Frontend build or development-server module cache.
6. Backend process, filesystem, provider, and generated-asset cache.
7. Network connection/DNS/TLS reuse.

Clearing the browser HTTP cache does not clear Service Worker `CacheStorage`.
Clearing all origin storage may also delete authentication and change the tested
journey. Prefer isolated profiles or targeted cache operations, and document the
exact operation for every cache profile. Run cold and warm cases separately and
record the run order because prefetch from one run can warm later resources.

## 5. Measure Latency And Cost Separately

A performance change can reduce cost without moving the local ready time. Always
report the relevant dimensions independently:

- action-to-ready latency;
- requests and encoded bytes before ready;
- requests and encoded bytes during the post-ready window;
- resource classes and cache hits;
- main-thread/worker CPU, memory, frames, or jank when those are part of the claim.

Do not use local low-latency results to dismiss a large byte reduction or predict
remote WAN latency. Conversely, lower total bytes do not prove a faster critical
path unless the readiness measurement moves.

Publish every raw sample and its disposition. For point measurements, include
p50 and maximum; for interval measurements, retain both endpoints and compare a
predeclared threshold against the conservative upper endpoint. A fixed small
cohort can pass that workload's acceptance budget: report its count and worst
headroom, not a stable p95, SLA or cold-cache guarantee. Population percentile
claims require adequate controlled sampling. Remote-account or production-network
runs are diagnostic and should not become required PR gates.

Development clients and development servers are useful for request-shape and
attribution work, but their startup, bundle, memory, and frame metrics do not
represent Preview/Release builds. Re-run release-facing claims on the matching
build type.

## 6. Use Causal A/B Probes Carefully

Change one suspected variable while preserving the identity manifest and cache
profile. CDP URL blocking can answer questions such as “does this non-critical
asset compete with readiness?”, but a blocked-resource result is diagnostic
evidence, not a shippable solution.

When classifying requests or blocking a resource family, parse the URL and query
parameters structurally. Substring matching can merge similarly named assets or
block the wrong endpoint. Update benchmark classifiers whenever an asset path or
protocol version changes.

Follow the last required visible target through metadata, mount, resource lookup,
queue admission, native execution, JS delivery, source assignment and paint.
A long promise wait is not pure SQL/network time. Clip competing work to the
relevant interval and account for overlaps rather than summing nested timings or
all covers. Predict which boundary an intervention should move, then check the
end-to-end result. Less work without an earlier endpoint is a cost improvement,
not proof of latency savings. Passing a revised workload with the same binary
is new workload evidence, not an additional code optimization.

## 7. Interpret Network Events Semantically

Do not equate every CDP `loadingFailed` event with a product failure:

- A client may abort an initial `200` capability probe before issuing `206` Range
  requests.
- A cache revalidation ending in `304` may appear aborted in some CDP views.
- DevTools-blocked requests may have an empty `errorText` and only a
  `blockedReason`.
- CDP `encodedDataLength` can include transfer overhead and is not the same metric
  as response-body byte length.

Classify a request using URL, method, status, Range headers, cache flags,
`blockedReason`, and the final user-visible outcome. Compare byte measurements
only when they use the same definition.

## 8. Handoff Checklist

A reusable benchmark report states:

- the real and diagnostic scenarios, without mixing their conclusions;
- the complete identity manifest and cache profiles;
- raw samples or intervals, their dispositions, applicable summaries and count;
- readiness definition and post-ready observation duration;
- critical-path versus background request/byte totals;
- causal evidence for each bottleneck claim;
- limitations such as dev-build overhead or remote-network variance.

Check relevant functional guardrails separately: retained returns, later-item
reachability, sibling views and access withdrawal must still work. Warm functional
checks do not add timing samples. Record product results, evidence-admission
failures and environment restoration as distinct outcomes.

Restore temporary keep-awake settings, URL blocking, cache/debug flags, profiles,
and agent-owned processes after collection. An explicit request to leave a verified
app open is a separate manual-testing handoff; follow
[Manual Testing Handoff](post-change-verification.md#manual-testing-handoff).

## Local Android Startup Attribution

Use `EXPO_PUBLIC_STARTUP_TIMELINE=true` only for an explicitly instrumented release
build. `startupTimeline.ts` emits at most 64 allowlisted, content-free local logcat
markers; it does not upload or persist telemetry. Entry/bootstrap, auth admission,
route focus/selection, metadata commits, shell layout and artwork keep their own
observation points. Ordinary builds leave the flag unset.

`NOQUITLINGO_CACHE_E2E_STARTUP=1` adds `am start -W`, sanitized process-scoped markers and
one same-process Home/Books return to the native cache journey. This diagnostic
extension can fail separately after the cache assertions; preserve that distinction.
Use a fresh output path. An immediate-exit case records observed retention and
bounded network fallback, not a promise that unacknowledged writes survived.
Never silently retry a measured journey.

Use device timestamps for native/JS ordering; host UI observations include bridge
and automation overhead and may use a different wall clock. Android initial-display
time is not usable-content time. React commit/layout and splash API completion are
not pixel paint or `reportFullyDrawn`; verify actual metadata and actions through
native UI separately. No screenshot is needed unless visual evidence is requested.

## Related Playbooks

### Opt-In Web Home Client-Cache Diagnostic

`apps/web/benchmarks/client-cache-home.benchmark.ts` is separate from ordinary
Playwright/Vitest discovery. Run it on an otherwise idle host, not alongside
`pnpm test:ci`, builds, or device suites:

```powershell
$env:NOQUITLINGO_WEB_E2E_PORT='5197'
$env:NOQUITLINGO_WEB_E2E_REUSE_SERVER='1'
pnpm --dir apps/web exec node ../../scripts/run-playwright.mjs test --config playwright.benchmark.config.ts --workers=1 --retries=0
```

Reuse the named dev server only when it is already running with the intended
source revision. The benchmark owns fresh isolated browser contexts, not the
user's browser data. Each of three rounds measures cold Home, a synthetic
same-runtime return, and document reload with persistent storage retained. All
mocked API responses, including auth, have a fixed 1.5-second delay; HTTP cache is
disabled and Service Workers are blocked. A page reload is **not** browser-process
restart, and this diagnostic is **not** PWA/native/production acceptance.

Ready requires the visible shelf and resume title, a decoded visible shelf image
with positive intrinsic size, and two animation frames. Raw samples include a
three-second post-ready window, request initiation/completion times, decoded API
body bytes separated from CDP encoded bytes, cache-index payload usage, exact
fixture scope verification, Git HEAD/dirty marker, browser/OS, and fixture hashes.
The report is `.local/benchmarks/home-cache/benchmark.json` and a
Playwright attachment. It reports three raw values, median, and maximum, with no
timing threshold added to CI. The one-source/tiny-raster fixture verifies the
local-read critical-path mechanism, not large-library throughput or release gains.

- [Chrome MCP Performance And E2E](chrome-mcp-performance-e2e.md)
- [Desktop E2E Automation](desktop-e2e-automation.md)
- [Mobile CDP And ADB Debugging](mobile-cdp-adb-debugging.md)
- [Mobile Reading Benchmark ADB](mobile-reading-benchmark-adb.md)
- [Visual Automation Verification](visual-automation-verification.md)
