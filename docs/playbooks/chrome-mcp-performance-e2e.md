# Chrome MCP Performance And E2E Playbook

Use [Application Performance Benchmarking](application-performance-benchmarking.md) for scenario identity, cache profiles, user-visible readiness, sampling, and report semantics. This playbook owns Chrome DevTools-specific capture and attribution.

## 1. Open Target Page

- Use `chrome-devtools_navigate_page` to open the target URL.
- If redirected to login, use `chrome-devtools_take_snapshot` to find fields, then `chrome-devtools_fill_form` and `chrome-devtools_click` to sign in.
- Use `chrome-devtools_wait_for` to wait for stable page text.
- Use `chrome-devtools_take_snapshot` to confirm the expected page state.

## 2. Check Current State

- Use `chrome-devtools_list_console_messages` to check `error`, `warn`, and `issue` messages.
- Use `chrome-devtools_list_network_requests` to confirm requests are being captured.
- Record the final URL from the page snapshot or script evaluation.

## 3. Capture Performance Trace

- Use `chrome-devtools_performance_start_trace` with:
  - `reload: true`
  - `autoStop: true`
  - `filePath`: a file under `$env:TEMP\noquitlingo`
- Record the saved trace path.

## 4. Read Trace Insights

- Use `chrome-devtools_performance_analyze_insight` for:
  - `LCPBreakdown`
  - `LCPDiscovery`
  - `NetworkDependencyTree`
  - `RenderBlocking`
  - `DOMSize`
  - `CLSCulprits`
  - `ThirdParties`
  - `Cache`
- Keep only relevant values: `FCP`, `LCP`, `CLS`, `TTFB`, LCP element, critical request chain, long layout, blocking resources, cache issues.

## 5. Read Network Data

- Use `chrome-devtools_list_network_requests` for all requests.
- Use `chrome-devtools_list_network_requests` with `resourceTypes: ["xhr", "fetch"]` for API calls.
- Use `chrome-devtools_get_network_request` for key API details.
- Before reporting, redact `Authorization`, cookies, refresh tokens, and URL `token=` values.

## 6. Fill Missing Browser Context

- Use `chrome-devtools_evaluate_script` when DevTools tools do not directly provide the needed aggregate data.

```js
() => ({
  url: location.href,
  title: document.title,
  navigation: performance.getEntriesByType("navigation")[0],
  paints: performance.getEntriesByType("paint"),
  resources: performance.getEntriesByType("resource").map((entry) => ({
    name: entry.name.replace(/([?&]token=)[^&]+/g, "$1<redacted>"),
    type: entry.initiatorType,
    startTime: Math.round(entry.startTime),
    duration: Math.round(entry.duration),
    transferSize: entry.transferSize,
    encodedBodySize: entry.encodedBodySize,
    decodedBodySize: entry.decodedBodySize,
  })),
  measures: performance.getEntriesByType("measure"),
});
```

## 7. Attribute The Bottleneck

- Classify the issue as one of: API delay, late resource discovery, slow download, main-thread blocking, layout cost, cache issue, third-party cost.
- Attach one piece of evidence to each conclusion: trace insight, network request, performance entry, or console message.
- Do not propose fixes without evidence.

## 8. Verify E2E Flow

- Use Chrome MCP tools to run the user path step by step.
- After each step, use `chrome-devtools_wait_for` or `chrome-devtools_take_snapshot` to verify page state.
- Use `chrome-devtools_list_network_requests` to verify key API status codes.
- Use `chrome-devtools_list_console_messages` to confirm no new errors.
- Convert stable repeated flows into Playwright E2E tests.

## 9. Promote Repeated Performance Flows

Use Chrome MCP for discovery and attribution. When the same Desktop route needs repeated timing, account setup, request correlation, or a regression budget, promote the flow to a scenario for the generic Electron route probe documented in `desktop-e2e-automation.md`.

- Chrome MCP answers why a route is slow with traces, waterfalls, and interactive inspection.
- The route probe answers whether a known semantic journey remains within an expected envelope across repeated runs.
- Scenarios wait for route-owned visible readiness markers, not `networkidle`.
- Remote account scenarios remain diagnostic; only controlled fixtures should enforce CI budgets.

```powershell
pnpm --filter @noquitlingo/desktop diagnose:route-performance -- scripts/<scenario>.mjs
```

Retain the generated JSON report when comparing before and after behavior. It includes summary percentiles and a sanitized request timeline, including requests that began before the measured action.
