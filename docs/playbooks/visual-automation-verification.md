---
name: Visual Automation Verification
description: Cross-platform SOP for semantic, visual, and artifact checks on Web and Mobile UI changes.
---

# Visual Automation Verification

Use this playbook for local visual acceptance of Web browser surfaces and native
Mobile screens. It defines the evidence contract; runtime setup and tool-specific
commands stay in the platform playbooks.

This is a review aid, not a CI gate. Promote a stable repeated interaction to
Playwright, Maestro, or another deterministic test.

## Capture Manifest

Keep one explicit manifest for every batch. The manifest is the source of truth
for target selection, assertions, viewport/device settings, waits, and artifact
names. The field names below are illustrative; adapt them to the runner.

```json
{
  "target": "web-route",
  "id": "/library",
  "viewport": "390x844",
  "required": ["navigation:Library", "heading:Books", "link:Audiobooks"],
  "forbidden": ["Sources", "Audio shelf"],
  "output": "web/narrow/books-library.png"
}
```

Keep the manifest explicit and bounded:

- Use stable Story IDs or route URLs, never DOM position.
- Give each artifact a deterministic name.
- Record per-entry waits, animated phases, and interaction probes.
- Preserve successful artifacts and the failed entry when a batch is partial.
- Write screenshots, trees, reports, and contact sheets outside the repository.

## Three Gates

### 1. Target And Semantic State

Before capture, confirm the server/runtime, final URL or Story ID, viewport/device,
and loaded application root. Classify blockers such as login, permission dialog,
developer overlay, redbox, blank/loading surface, wrong route, or stale story.

Assert the state the image is meant to prove:

- required accessible roles, names, and visible text exist;
- removed or forbidden text is absent;
- the expected state is mounted, not merely selected in navigation.

Prefer role/name, accessible labels, visible text, and test IDs. Do not depend on
icon classes, DOM order, arbitrary heading indexes, or hidden fixtures. For native
RN, combine Argent `describe` or component data with visible text or
`content-desc`; UI XML may be incomplete.

### 2. Visual And Diagnostic State

Check stable invariants relevant to the change, using DOM or accessibility bounds
where available:

- controls keep their intended hit area;
- text, artwork, and controls do not overlap or overflow;
- long text wraps inside its container;
- fixed footers and safe-area content remain reachable;
- loading, error, empty, and settled states are distinguishable.

For before/after comparisons, keep the same viewport/device, orientation, scale,
wait, scroll position, and interaction. A contact sheet is an index for coverage,
not a pixel-equivalence claim.

For transient issues, locate the relevant phase using a signal independent of
what you are checking, then inspect consecutive frames in the affected region.

Before declaring the batch healthy, check browser console/runtime errors and
relevant network failures. For native evidence, use the Argent debugger/log
registry or ADB logcat as appropriate. Record only errors introduced by the
current batch and redact tokens, cookies, authorization headers, and token URLs.

### 3. Artifact And Environment State

A successful screenshot command is not sufficient evidence. Verify that:

- every manifest entry has the expected image/tree/report;
- files are non-empty and PNGs have a valid signature and expected dimensions;
- artifact names map unambiguously to target states;
- the summary contains absolute paths, results, and known limitations.

When delivering recordings, verify that the final video decodes completely and
shows the relevant action and its result.

Preserve full-resolution originals; derived contact sheets do not replace them.

### Final Composite And Report

After the individual artifacts pass, create the contact sheet or summary image
in deterministic order and then read the composed image itself. Do not treat a
successful compositor command as visual verification. Check every tile for a
blank or wrong state, missing image, unexpected crop, unreadable label, or
scaling/overlap problem; use the original image when a tile needs detail.

The file/signature/dimension checks above are machine checks and do not require
opening every image. For visual reading, do not open each original by default.
Group images into one or more contact sheets according to the image count,
aspect ratios, available reading size, and label legibility, then read each
composite once. Split an oversized or unreadable sheet instead of shrinking its
tiles. Open an original only when a tile is ambiguous or a defect needs detail.

Validate the composite file and report together. The final report should include
the target and viewport/device matrix, expected versus actual artifact count,
gate results, known limitations, and absolute paths to the original images,
composite image, and summary data.

Restore temporary overlays, preferences, debug settings, and agent-owned
processes before finishing, then check the final environment once more.

## Cross-Platform Pitfalls

- Browser automation (`agent-browser` or an approved DevTools adapter): use one
  orchestration mode per batch, do not nest isolated scripts and batch commands,
  keep batches bounded, and re-check the URL after navigation or tab transitions.
- Pass URLs containing query strings through structured job/batch arguments, not
  shell-interpreted raw arguments.
- Mobile: use Argent first when the RN runtime is visible; keep ADB as the native
  fallback and combine semantic evidence with raw device pixels when needed.
- In MSYS-based shells, set `MSYS_NO_PATHCONV=1` when passing Windows paths to
  ADB and use explicit absolute destinations.
- Use Node for filesystem scans, manifest summaries, and PNG header checks. Avoid
  nested Bash/PowerShell variable expansion for structured validation.
- Do not hide a failed fallback behind a successful wrapper; record the failed
  adapter and the evidence source actually used.

## Handoff

Report the target and viewport/device matrix, gate results, known limitations, and
absolute paths to the original screenshots and summary report. A visual claim
must state any gate that was not applicable rather than silently omitting it.

## Related Playbooks

- [Application Performance Benchmarking](application-performance-benchmarking.md): Timed scenarios, cache profiles, readiness, and performance report semantics.
- [Storybook](storybook.md): Story discovery, channel selection, and Storybook-specific Argent review.
- [Mobile CDP And ADB Debugging](mobile-cdp-adb-debugging.md): Device, Metro, ADB, and native debugging setup.
- [Post-change Verification](post-change-verification.md): When visual verification is required after a code change.
- [Chrome MCP Performance And E2E](chrome-mcp-performance-e2e.md): Performance traces and network bottleneck attribution.
