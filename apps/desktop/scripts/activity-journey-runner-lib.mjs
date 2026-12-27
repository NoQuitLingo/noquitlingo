import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { _electron as electron } from "playwright";

import { diffActivityStates } from "./context-contract-harness.mjs";
import { getElectronTestSandboxArgs } from "./electron-runtime-lib.mjs";
import {
  sanitizeDiagnosticText,
  sanitizeDiagnosticUrl,
} from "./route-performance-probe-lib.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const workspaceRoot = resolve(scriptDir, "..", "..", "..");
const defaultMainEntry = resolve(scriptDir, "..", "out", "main", "index.js");
const DEFAULT_APP_URL = "http://127.0.0.1:5173";
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_UPDATES = 500;
const sensitiveArtifactKey =
  /(?:authorization|cookie|credential|email|password|refresh.?token|access.?token|id.?token|secret)/i;

function sleep(ms) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

function fingerprint(value) {
  return JSON.stringify(value ?? null);
}

function roundMs(value) {
  return Math.round(value * 10) / 10;
}

export function safeArtifactName(value) {
  return String(value)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

function assertLoopbackUrl(url) {
  assert(
    url.protocol === "http:" || url.protocol === "https:",
    "Activity Journey app URL must use HTTP(S)",
  );
  assert(
    ["127.0.0.1", "localhost", "::1", "[::1]"].includes(url.hostname),
    "Activity Journey Runner refuses non-loopback URLs",
  );
}

export function createSafeElectronEnvironment(
  extraEnvironment = {},
  secrets = [],
) {
  const inherited = { ...process.env };
  for (const [key, value] of Object.entries(inherited)) {
    if (
      sensitiveArtifactKey.test(key) ||
      secrets.some((secret) => secret && String(value).includes(secret))
    ) {
      delete inherited[key];
    }
  }
  for (const [key, value] of Object.entries(extraEnvironment)) {
    assert(
      !sensitiveArtifactKey.test(key) &&
        !secrets.some((secret) => secret && String(value).includes(secret)),
      `Activity Journey launchEnv must not contain credentials: ${key}`,
    );
  }
  return { ...inherited, ...extraEnvironment };
}

export function redactActivityArtifact(value, options = {}) {
  const secrets = (options.secrets ?? [])
    .filter((secret) => typeof secret === "string" && secret.length > 0)
    .sort((left, right) => right.length - left.length);

  const redactString = (input) => {
    let result = sanitizeDiagnosticText(input);
    for (const secret of secrets) {
      result = result.split(secret).join("<redacted>");
    }
    return result;
  };

  const visit = (input, key = "") => {
    if (sensitiveArtifactKey.test(key)) return "<redacted>";
    if (typeof input === "string") return redactString(input);
    if (Array.isArray(input)) return input.map((item) => visit(item));
    if (input && typeof input === "object") {
      return Object.fromEntries(
        Object.entries(input).map(([childKey, childValue]) => [
          childKey,
          visit(childValue, childKey),
        ]),
      );
    }
    return input;
  };

  return visit(value);
}

function writeSafeJson(path, value, secrets) {
  const redacted = redactActivityArtifact(value, { secrets });
  const serialized = `${JSON.stringify(redacted, null, 2)}\n`;
  for (const secret of secrets) {
    assert(
      !secret || !serialized.includes(secret),
      `Activity Journey artifact leaked a configured credential: ${path}`,
    );
  }
  writeFileSync(path, serialized, "utf8");
}

function compactPrimary(activity) {
  if (!activity) return null;
  const state = activity.state;
  return {
    sourceId: activity.source?.sourceId ?? null,
    domain: activity.domain ?? null,
    activity: activity.activity ?? null,
    title: activity.title ?? null,
    resourceType: activity.resource?.type ?? null,
    resourceId: activity.resource?.id ?? null,
    stateType: state?.type ?? null,
    stateKind: state?.kind ?? null,
    stateView: state?.view ?? null,
    reviewPhase: state?.review?.phase ?? null,
    isPlaying: state?.playback?.isPlaying ?? null,
  };
}

function compactCompanions(activities) {
  return (activities ?? []).map((activity) => compactPrimary(activity));
}

function compactSources(sources) {
  return (sources ?? []).map((source) => ({
    ownerId: source.ownerId,
    role: source.role,
    attention: source.attention,
    domain: source.contribution?.domain,
    activity: source.contribution?.activity,
    resourceId: source.contribution?.resource?.id,
  }));
}

function compactNarration(narration) {
  if (!narration) return null;
  return {
    kind: narration.kind,
    message: narration.message,
    priority: narration.priority,
    sourceRefs: narration.sourceRefs,
  };
}

function pushUniqueTransition(target, value, snapshotIndex) {
  const previous = target.at(-1)?.value;
  if (target.length === 0 || fingerprint(previous) !== fingerprint(value)) {
    target.push({ snapshotIndex, value });
  }
}

export function analyzeActivityCapture(
  before,
  updates,
  after,
  captureMetadata = {},
) {
  const snapshots = [before, ...(updates ?? []), after].filter(Boolean);
  const initialFactIds = new Set(
    (before?.recentFacts ?? []).map((fact) => fact.id),
  );
  const initialRecentIds = new Set(
    (before?.context?.recent ?? []).map((item) => item.id),
  );
  const observedFacts = new Map();
  const observedRecentItems = new Map();
  const primaryTransitions = [];
  const companionTransitions = [];
  const sourceTransitions = [];
  const narrationTransitions = [];
  const coverageGapTransitions = [];
  let semanticContextChanged = false;
  let coverageGapChanged = false;
  let diagnosticsChanged = false;

  snapshots.forEach((snapshot, snapshotIndex) => {
    for (const fact of snapshot.recentFacts ?? []) {
      if (!initialFactIds.has(fact.id)) observedFacts.set(fact.id, fact);
    }
    for (const item of snapshot.context?.recent ?? []) {
      if (!initialRecentIds.has(item.id))
        observedRecentItems.set(item.id, item);
    }

    pushUniqueTransition(
      primaryTransitions,
      compactPrimary(snapshot.context?.ongoing?.primary),
      snapshotIndex,
    );
    pushUniqueTransition(
      companionTransitions,
      compactCompanions(snapshot.context?.ongoing?.companions),
      snapshotIndex,
    );
    pushUniqueTransition(
      sourceTransitions,
      compactSources(snapshot.sources),
      snapshotIndex,
    );
    pushUniqueTransition(
      narrationTransitions,
      compactNarration(snapshot.narration),
      snapshotIndex,
    );
    pushUniqueTransition(
      coverageGapTransitions,
      snapshot.coverageGap ?? null,
      snapshotIndex,
    );

    if (snapshotIndex > 0) {
      const delta = diffActivityStates(before, snapshot);
      semanticContextChanged ||=
        delta.primaryChanged ||
        delta.companionsChanged ||
        delta.sourcesChanged ||
        delta.newFacts.length > 0 ||
        delta.newRecentItems.length > 0;
      coverageGapChanged ||= delta.coverageGapChanged;
      diagnosticsChanged ||=
        fingerprint(before?.diagnostics) !== fingerprint(snapshot.diagnostics);
    }
  });

  const facts = [...observedFacts.values()];
  const recentItems = [...observedRecentItems.values()];
  const factTypeCounts = Object.fromEntries(
    [...new Set(facts.map((fact) => fact.type))].map((type) => [
      type,
      facts.filter((fact) => fact.type === type).length,
    ]),
  );
  const narrationChanged = narrationTransitions.length > 1;
  const confirmedActivity = facts.length > 0 || recentItems.length > 0;
  const contextCaptured = semanticContextChanged || confirmedActivity;
  const classification = confirmedActivity
    ? "confirmed_activity"
    : semanticContextChanged
      ? "ongoing_activity"
      : coverageGapChanged || diagnosticsChanged
        ? "diagnostic_only"
        : narrationChanged
          ? "narration_only"
          : "none";

  return {
    classification,
    contextCaptured,
    updateCount: updates?.length ?? 0,
    droppedUpdateCount: captureMetadata.droppedUpdateCount ?? 0,
    totalObservedUpdateCount:
      captureMetadata.totalObservedUpdateCount ?? updates?.length ?? 0,
    observedFacts: facts,
    observedRecentItems: recentItems,
    factTypeCounts,
    duplicateFactTypes: Object.entries(factTypeCounts)
      .filter(([, count]) => count > 1)
      .map(([type, count]) => ({ type, count })),
    primaryTransitions,
    companionTransitions,
    sourceTransitions,
    narrationTransitions,
    coverageGapTransitions,
    coverageGapChanged,
    diagnosticsChanged,
    finalDelta: diffActivityStates(before, after),
  };
}

function expectationFinding(code, detail, actual, expected) {
  return { code, detail, actual, expected };
}

export function evaluateActivityExpectation(expectation, after, analysis) {
  const expected = expectation ?? {};
  const findings = [];
  const capture = expected.capture ?? "observe";

  if (capture === "required" && !analysis.contextCaptured) {
    findings.push(
      expectationFinding(
        "context_capture_missing",
        "The interaction did not produce an observable Current Activity change.",
        analysis.classification,
        "ongoing or confirmed Current Activity",
      ),
    );
  }
  if (capture === "none" && analysis.contextCaptured) {
    findings.push(
      expectationFinding(
        "unexpected_context_capture",
        "The interaction produced Current Activity although none was expected.",
        analysis.classification,
        "none",
      ),
    );
  }

  const primary = after?.context?.ongoing?.primary;
  for (const [field, actual] of [
    ["sourceId", primary?.source?.sourceId],
    ["domain", primary?.domain],
    ["activity", primary?.activity],
    ["resourceId", primary?.resource?.id],
  ]) {
    if (
      expected.primary?.[field] !== undefined &&
      actual !== expected.primary[field]
    ) {
      findings.push(
        expectationFinding(
          `primary_${field}_mismatch`,
          `Final primary ${field} did not match.`,
          actual ?? null,
          expected.primary[field],
        ),
      );
    }
  }

  const observedFactTypes = new Set(
    analysis.observedFacts.map((fact) => fact.type),
  );
  for (const type of expected.factTypes ?? []) {
    if (!observedFactTypes.has(type)) {
      findings.push(
        expectationFinding(
          "fact_type_missing",
          `Expected Fact was not observed: ${type}`,
          [...observedFactTypes],
          type,
        ),
      );
    }
  }
  for (const type of expected.forbiddenFactTypes ?? []) {
    if (observedFactTypes.has(type)) {
      findings.push(
        expectationFinding(
          "forbidden_fact_type_observed",
          `Forbidden Fact was observed: ${type}`,
          [...observedFactTypes],
          `without ${type}`,
        ),
      );
    }
  }

  const observedRecentTypes = new Set(
    analysis.observedRecentItems.map((item) => item.type),
  );
  for (const type of expected.recentItemTypes ?? []) {
    if (!observedRecentTypes.has(type)) {
      findings.push(
        expectationFinding(
          "recent_type_missing",
          `Expected Recent Activity type was not observed: ${type}`,
          [...observedRecentTypes],
          type,
        ),
      );
    }
  }
  for (const type of expected.forbiddenRecentItemTypes ?? []) {
    if (observedRecentTypes.has(type)) {
      findings.push(
        expectationFinding(
          "forbidden_recent_type_observed",
          `Forbidden Recent Activity type was observed: ${type}`,
          [...observedRecentTypes],
          `without ${type}`,
        ),
      );
    }
  }

  for (const [type, maximum] of Object.entries(
    expected.maxFactTypeCounts ?? {},
  )) {
    const actual = analysis.factTypeCounts[type] ?? 0;
    if (actual > maximum) {
      findings.push(
        expectationFinding(
          "fact_type_count_exceeded",
          `Fact type ${type} was observed more than ${maximum} time(s).`,
          actual,
          maximum,
        ),
      );
    }
  }

  const companionSourceIds = new Set(
    (after?.context?.ongoing?.companions ?? []).map(
      (activity) => activity.source?.sourceId,
    ),
  );
  for (const sourceId of expected.excludedCompanionSourceIds ?? []) {
    if (companionSourceIds.has(sourceId)) {
      findings.push(
        expectationFinding(
          "excluded_companion_present",
          `Excluded companion source is visible: ${sourceId}`,
          [...companionSourceIds],
          `without ${sourceId}`,
        ),
      );
    }
  }

  if (
    expected.narrationSourceId !== undefined &&
    !after?.narration?.sourceRefs?.includes(expected.narrationSourceId)
  ) {
    findings.push(
      expectationFinding(
        "narration_source_mismatch",
        "Final narration did not reference the expected activity source.",
        after?.narration?.sourceRefs ?? [],
        expected.narrationSourceId,
      ),
    );
  }

  if (
    expected.coverageGapActive !== undefined &&
    after?.coverageGap?.active !== expected.coverageGapActive
  ) {
    findings.push(
      expectationFinding(
        "coverage_gap_mismatch",
        "Coverage gap state did not match.",
        after?.coverageGap?.active,
        expected.coverageGapActive,
      ),
    );
  }

  return findings;
}

export async function inventoryInteractiveControls(page, maxControls = 300) {
  return page
    .locator(
      [
        "button",
        "a[href]",
        "input",
        "select",
        "textarea",
        "[role='button']",
        "[role='link']",
        "[role='tab']",
        "[role='menuitem']",
        "[role='switch']",
        "[role='checkbox']",
        "[role='radio']",
        "[contenteditable='true']",
      ].join(","),
    )
    .evaluateAll((elements, limit) => {
      const normalize = (value) =>
        String(value ?? "")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 180);
      const labelledByText = (element) =>
        normalize(
          (element.getAttribute("aria-labelledby") || "")
            .split(/\s+/)
            .filter(Boolean)
            .map((id) => document.getElementById(id)?.textContent || "")
            .join(" "),
        );
      const labelText = (element) =>
        normalize(
          "labels" in element && element.labels
            ? [...element.labels].map((label) => label.textContent).join(" ")
            : "",
        );
      const rows = [];
      const seen = new Set();

      for (const element of elements) {
        if (!(element instanceof HTMLElement) || seen.has(element)) continue;
        seen.add(element);
        const style = getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        if (
          element.hidden ||
          style.display === "none" ||
          style.visibility === "hidden" ||
          rect.width <= 0 ||
          rect.height <= 0
        ) {
          continue;
        }

        const role =
          element.getAttribute("role") ||
          (element instanceof HTMLAnchorElement
            ? "link"
            : element instanceof HTMLButtonElement
              ? "button"
              : element instanceof HTMLInputElement
                ? element.type || "input"
                : element.tagName.toLowerCase());
        const name =
          normalize(element.getAttribute("aria-label")) ||
          labelledByText(element) ||
          labelText(element) ||
          normalize(element.textContent) ||
          normalize(element.getAttribute("title")) ||
          normalize(element.getAttribute("alt")) ||
          normalize(element.getAttribute("placeholder"));
        const href =
          element instanceof HTMLAnchorElement
            ? element.getAttribute("href")
            : undefined;
        const disabled =
          "disabled" in element
            ? Boolean(element.disabled)
            : element.getAttribute("aria-disabled") === "true";
        const checked =
          "checked" in element
            ? Boolean(element.checked)
            : element.getAttribute("aria-checked") || undefined;
        const destructiveCandidate =
          /\b(delete|remove|reset|clear all|sign out|logout|unsubscribe|purchase|pay|publish|close window|quit|exit)\b|删除|移除|清空|重置|退出登录|注销|购买|支付|关闭窗口|退出/i.test(
            name,
          );

        rows.push({
          index: rows.length,
          role,
          name,
          tag: element.tagName.toLowerCase(),
          type: element.getAttribute("type") || undefined,
          href,
          disabled,
          checked,
          testId: element.getAttribute("data-testid") || undefined,
          destructiveCandidate,
        });
        if (rows.length >= limit) break;
      }
      return rows;
    }, maxControls);
}

function findDeclaredControl(controls, declaredControl) {
  if (!declaredControl) return null;
  return controls.find(
    (control) =>
      (declaredControl.role === undefined ||
        control.role === declaredControl.role) &&
      (declaredControl.name === undefined ||
        control.name === declaredControl.name) &&
      (declaredControl.href === undefined ||
        control.href === declaredControl.href),
  );
}

async function readRenderedInspector(inspector) {
  return inspector.evaluate(() => {
    const text = (selector) =>
      document.querySelector(selector)?.textContent?.trim() || "";
    return {
      ongoing: text("#ongoing"),
      recent: text("#recent"),
      bubble: text("#bubble"),
      coverage: text("#coverage"),
      producers: text("#producers"),
      sources: text("#sources"),
      recentDetails: text("#recent-details"),
      facts: text("#facts"),
      diagnostics: text("#diagnostics"),
      panelText: text("#panel"),
    };
  });
}

async function setInspectorView(inspector, { advanced }) {
  await inspector.evaluate((openAdvanced) => {
    const panel = document.querySelector("#panel");
    if (panel?.hasAttribute("hidden")) {
      document.querySelector("#lumen")?.click();
    }
    const details = document.querySelector("details.advanced");
    if (details instanceof HTMLDetailsElement) details.open = openAdvanced;
  }, advanced);
  await inspector.waitForFunction((openAdvanced) => {
    const panelOpen =
      document.querySelector("#panel")?.hasAttribute("hidden") === false;
    const details = document.querySelector("details.advanced");
    return (
      panelOpen &&
      details instanceof HTMLDetailsElement &&
      details.open === openAdvanced
    );
  }, advanced);
}

async function captureInspectorScreenshots(inspector, stepDir) {
  await setInspectorView(inspector, { advanced: false });
  await inspector.screenshot({
    path: join(stepDir, "inspector-default.png"),
    omitBackground: true,
  });
  await setInspectorView(inspector, { advanced: true });
  await inspector.screenshot({
    path: join(stepDir, "inspector-advanced.png"),
    omitBackground: true,
  });
}

function createInspectorRecorder(inspector, maxUpdates) {
  let started = false;
  return {
    async start() {
      if (started) return;
      await inspector.evaluate((limit) => {
        window.__noQuitLingoActivityJourneyUnsubscribe?.();
        window.__noQuitLingoActivityJourneyUpdates = [];
        window.__noQuitLingoActivityJourneyDroppedUpdates = 0;
        window.__noQuitLingoActivityJourneyTotalUpdates = 0;
        window.__noQuitLingoActivityJourneyUnsubscribe =
          window.noQuitLingoContextInspector.subscribe((state) => {
            const updates = window.__noQuitLingoActivityJourneyUpdates ?? [];
            updates.push(state);
            window.__noQuitLingoActivityJourneyTotalUpdates =
              (window.__noQuitLingoActivityJourneyTotalUpdates ?? 0) + 1;
            if (updates.length > limit) {
              const overflow = updates.length - limit;
              updates.splice(0, overflow);
              window.__noQuitLingoActivityJourneyDroppedUpdates =
                (window.__noQuitLingoActivityJourneyDroppedUpdates ?? 0) +
                overflow;
            }
            window.__noQuitLingoActivityJourneyUpdates = updates;
          });
      }, maxUpdates);
      started = true;
    },
    read: () =>
      inspector.evaluate(() => window.noQuitLingoContextInspector.getState()),
    reset: () =>
      inspector.evaluate(() => {
        window.__noQuitLingoActivityJourneyUpdates = [];
        window.__noQuitLingoActivityJourneyDroppedUpdates = 0;
        window.__noQuitLingoActivityJourneyTotalUpdates = 0;
      }),
    readCapture: () =>
      inspector.evaluate(() => ({
        updates: window.__noQuitLingoActivityJourneyUpdates ?? [],
        droppedUpdateCount:
          window.__noQuitLingoActivityJourneyDroppedUpdates ?? 0,
        totalObservedUpdateCount:
          window.__noQuitLingoActivityJourneyTotalUpdates ?? 0,
      })),
    async stop() {
      if (!started) return;
      await inspector
        .evaluate(() => {
          window.__noQuitLingoActivityJourneyUnsubscribe?.();
          delete window.__noQuitLingoActivityJourneyUnsubscribe;
          delete window.__noQuitLingoActivityJourneyUpdates;
          delete window.__noQuitLingoActivityJourneyDroppedUpdates;
          delete window.__noQuitLingoActivityJourneyTotalUpdates;
        })
        .catch(() => undefined);
      started = false;
    },
  };
}

async function waitForRecorderQuiet(
  recorder,
  { minimumWaitMs = 300, quietMs = 250, timeoutMs = 3_000 } = {},
) {
  const startedAt = Date.now();
  let lastChangeAt = startedAt;
  let previousTotal = -1;
  let capture = {
    updates: [],
    droppedUpdateCount: 0,
    totalObservedUpdateCount: 0,
  };

  while (Date.now() - startedAt <= timeoutMs) {
    capture = await recorder.readCapture();
    if (capture.totalObservedUpdateCount !== previousTotal) {
      previousTotal = capture.totalObservedUpdateCount;
      lastChangeAt = Date.now();
    }
    if (
      Date.now() - startedAt >= minimumWaitMs &&
      Date.now() - lastChangeAt >= quietMs
    ) {
      return {
        timedOut: false,
        updateCount: capture.updates.length,
        droppedUpdateCount: capture.droppedUpdateCount,
        totalObservedUpdateCount: capture.totalObservedUpdateCount,
      };
    }
    await sleep(50);
  }
  return {
    timedOut: true,
    updateCount: capture.updates.length,
    droppedUpdateCount: capture.droppedUpdateCount,
    totalObservedUpdateCount: capture.totalObservedUpdateCount,
  };
}

async function waitForWindows(electronApp, appOrigin, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const windows = electronApp.windows();
    const inspector = windows.find((page) =>
      page.url().includes("context-inspector"),
    );
    const page = windows.find(
      (candidate) =>
        candidate !== inspector && candidate.url().startsWith(appOrigin),
    );
    if (page && inspector) return { page, inspector };
    await sleep(100);
  }
  throw new Error(
    `Expected app and Inspector windows; saw ${electronApp
      .windows()
      .map((page) => page.url())
      .join(", ")}`,
  );
}

async function printDesktopLog(userDataDir, secrets) {
  const logPath = join(userDataDir, "logs", "desktop-main.log");
  if (!existsSync(logPath)) return;
  let log = sanitizeDiagnosticText(readFileSync(logPath, "utf8"));
  for (const secret of secrets) {
    log = log.split(secret).join("<redacted>");
  }
  process.stderr.write("--- Desktop Activity Journey log ---\n");
  process.stderr.write(log);
  process.stderr.write("--- end Desktop Activity Journey log ---\n");
}

function validateScenario(scenario) {
  assert(scenario && typeof scenario === "object", "Scenario is required");
  assert.equal(typeof scenario.name, "string", "Scenario name is required");
  assert.equal(typeof scenario.run, "function", "Scenario run() is required");
}

function summarizeStep(step) {
  return {
    id: step.id,
    label: step.label,
    intent: step.intent,
    control: step.control,
    status: step.status,
    durationMs: step.durationMs,
    urlBefore: step.page.before.url,
    urlAfter: step.page.after.url,
    classification: step.activity.analysis.classification,
    updateCount: step.activity.analysis.updateCount,
    droppedUpdateCount: step.activity.analysis.droppedUpdateCount,
    totalObservedUpdateCount: step.activity.analysis.totalObservedUpdateCount,
    primaryAfter: compactPrimary(
      step.activity.after?.context?.ongoing?.primary,
    ),
    newFactTypes: step.activity.analysis.observedFacts.map((fact) => fact.type),
    newRecentTypes: step.activity.analysis.observedRecentItems.map(
      (item) => item.type,
    ),
    controls: {
      beforeCount: step.page.before.controls.length,
      afterCount: step.page.after.controls.length,
      destructiveCandidatesBefore: step.page.before.controls.filter(
        (control) => control.destructiveCandidate,
      ).length,
    },
    findings: step.findings,
    artifacts: step.artifacts,
  };
}

function createReadme(report) {
  const rows = report.steps
    .map(
      (step) =>
        `| ${step.id} | ${step.status} | ${step.classification} | ${step.findings.length} |`,
    )
    .join("\n");
  return (
    `# Desktop Activity Journey — ${report.name}\n\n` +
    `- Completed: **${report.completed ? "yes" : "no"}**\n` +
    `- Steps: ${report.steps.length}\n` +
    `- Findings: ${report.findings.length}\n` +
    `- App: \`${report.appUrl}\`\n\n` +
    `| Step | Status | Context capture | Findings |\n` +
    `| --- | --- | --- | --- |\n` +
    `${rows || "| — | — | — | — |"}\n\n` +
    `Each step directory contains the complete bounded Inspector before/after state, subscription updates, rendered Inspector text, a control inventory, and app/default/advanced screenshots.\n`
  );
}

export async function runDesktopActivityJourney(scenario, options = {}) {
  validateScenario(scenario);
  const timeoutMs = Number(
    options.timeoutMs ?? scenario.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  );
  const appOriginUrl = new URL(
    options.appUrl ??
      scenario.appUrl ??
      process.env.NOQUITLINGO_ACTIVITY_APP_URL ??
      DEFAULT_APP_URL,
  );
  assertLoopbackUrl(appOriginUrl);
  const startUrl = new URL(scenario.startPath ?? "/login", appOriginUrl);
  assertLoopbackUrl(startUrl);

  const mainEntry = resolve(
    options.mainEntry ?? scenario.mainEntry ?? defaultMainEntry,
  );
  assert(existsSync(mainEntry), `Desktop build is missing: ${mainEntry}`);
  const healthResponse = await fetch(startUrl);
  assert.equal(
    healthResponse.ok,
    true,
    `Local Web app is unavailable at ${startUrl.origin}`,
  );

  const runStamp = new Date().toISOString().replaceAll(":", "-");
  const artifactDir = resolve(
    options.outputDir ??
      process.env.NOQUITLINGO_ACTIVITY_OUTPUT ??
      join(
        workspaceRoot,
        ".tmp",
        "desktop-activity-journeys",
        safeArtifactName(scenario.name),
        runStamp,
      ),
  );
  mkdirSync(artifactDir, { recursive: true });

  const credentials = {
    email: options.email ?? process.env.NOQUITLINGO_ACTIVITY_EMAIL ?? null,
    password:
      options.password ?? process.env.NOQUITLINGO_ACTIVITY_PASSWORD ?? null,
  };
  if (scenario.credentialsRequired) {
    assert(
      credentials.email && credentials.password,
      "Set NOQUITLINGO_ACTIVITY_EMAIL and NOQUITLINGO_ACTIVITY_PASSWORD for this scenario",
    );
  }
  const secrets = [credentials.email, credentials.password].filter(Boolean);
  const userDataDir = mkdtempSync(
    join(tmpdir(), `noquitlingo-activity-${safeArtifactName(scenario.name)}-`),
  );
  const appDataDir = join(userDataDir, "app-data");
  const report = {
    schemaVersion: 1,
    name: scenario.name,
    generatedAt: new Date().toISOString(),
    appUrl: sanitizeDiagnosticUrl(startUrl.href),
    artifactDir,
    completed: false,
    steps: [],
    findings: [],
    error: null,
  };
  let electronApp;
  let recorder;
  let runError;
  const stepIds = new Set();

  const persistReport = () => {
    writeSafeJson(join(artifactDir, "report.json"), report, secrets);
    writeFileSync(join(artifactDir, "README.md"), createReadme(report), "utf8");
  };

  try {
    electronApp = await electron.launch({
      args: [
        ...getElectronTestSandboxArgs(),
        "--disable-dev-shm-usage",
        `--user-data-dir=${userDataDir}`,
        mainEntry,
      ],
      env: {
        ...createSafeElectronEnvironment(scenario.launchEnv, secrets),
        NOQUITLINGO_DESKTOP_WEB_URL: startUrl.href,
        NOQUITLINGO_DESKTOP_BACKEND_MODE: "off",
        NOQUITLINGO_DESKTOP_DICTIONARY_MODE: "off",
        NOQUITLINGO_DESKTOP_AUTO_UPDATE: "false",
        NOQUITLINGO_DESKTOP_TRAY: "false",
        NOQUITLINGO_DESKTOP_ALLOW_MULTI_INSTANCE: "true",
        NOQUITLINGO_DESKTOP_DISABLE_HARDWARE_ACCELERATION: "true",
        NOQUITLINGO_DESKTOP_CONTEXT_INSPECTOR: "true",
        NOQUITLINGO_DESKTOP_USER_DATA_DIR: userDataDir,
        NOQUITLINGO_DESKTOP_APP_DATA_DIR: appDataDir,
      },
    });

    const { page, inspector } = await waitForWindows(
      electronApp,
      startUrl.origin,
      timeoutMs,
    );
    await page.waitForFunction(
      () => Boolean(window.noQuitLingoDesktop),
      undefined,
      {
        timeout: timeoutMs,
      },
    );
    await inspector.waitForFunction(
      () => Boolean(window.noQuitLingoContextInspector),
      undefined,
      { timeout: timeoutMs },
    );

    const runtime = await page.evaluate(async () => ({
      info: await window.noQuitLingoDesktop?.getRuntimeInfo?.(),
      appData: await window.noQuitLingoDesktop?.getSystemPath?.("appData"),
    }));
    assert(runtime.info, "Desktop runtime info is unavailable");
    assert(runtime.appData, "Desktop app-data path is unavailable");
    assert.equal(runtime.info.appUrl, startUrl.href);
    assert.equal(
      resolve(runtime.appData).toLowerCase(),
      resolve(appDataDir).toLowerCase(),
      "Desktop app-data isolation is not active",
    );

    await scenario.bootstrap?.({
      page,
      inspector,
      credentials,
      artifactDir,
    });

    const runtimeSettings = {
      desktopRuntimeMode: "cloud",
      backendBaseUrl: "",
      backendOverrideEnabled: false,
      cloudSyncEnabled: true,
      localMergeRequired: false,
      ...scenario.desktopSettings,
    };
    const settingsSaved = await page.evaluate(async (settings) => {
      localStorage.setItem("user_settings", JSON.stringify(settings));
      return (
        window.noQuitLingoDesktop?.saveSettingsSnapshot?.(settings) ?? false
      );
    }, runtimeSettings);
    assert.equal(
      settingsSaved,
      true,
      "Unable to seed Desktop runtime settings",
    );
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(
      () => Boolean(window.noQuitLingoDesktop),
      undefined,
      {
        timeout: timeoutMs,
      },
    );

    recorder = createInspectorRecorder(
      inspector,
      Number(scenario.maxCapturedUpdates ?? DEFAULT_MAX_UPDATES),
    );
    await recorder.start();
    await setInspectorView(inspector, { advanced: true });

    const waitForPrimary = (expected, waitTimeoutMs = timeoutMs) =>
      inspector.waitForFunction(
        async (criteria) => {
          const state = await window.noQuitLingoContextInspector.getState();
          const primary = state.context.ongoing.primary;
          return (
            (criteria.sourceId === undefined ||
              primary?.source.sourceId === criteria.sourceId) &&
            (criteria.domain === undefined ||
              primary?.domain === criteria.domain) &&
            (criteria.activity === undefined ||
              primary?.activity === criteria.activity)
          );
        },
        expected,
        { timeout: waitTimeoutMs },
      );

    const journey = {
      page,
      inspector,
      credentials,
      artifactDir,
      readActivity: recorder.read,
      inventoryControls: () => inventoryInteractiveControls(page),
      waitForPrimary,
      addFinding(finding) {
        report.findings.push({ scope: "run", ...finding });
        persistReport();
      },
      async step(definition) {
        assert.equal(typeof definition?.id, "string", "Step id is required");
        assert.equal(
          typeof definition.action,
          "function",
          `${definition.id}: action() is required`,
        );
        assert.equal(
          typeof definition.waitUntil,
          "function",
          `${definition.id}: deterministic waitUntil() is required`,
        );
        assert(
          !stepIds.has(definition.id),
          `Duplicate step id: ${definition.id}`,
        );
        stepIds.add(definition.id);

        const ordinal = report.steps.length + 1;
        const directoryName = `${String(ordinal).padStart(3, "0")}-${safeArtifactName(definition.id)}`;
        const stepDir = join(artifactDir, directoryName);
        mkdirSync(stepDir, { recursive: true });
        const startedAt = new Date().toISOString();
        const startedPerformance = performance.now();
        const beforePage = {
          url: sanitizeDiagnosticUrl(page.url()),
          title: await page.title(),
          controls: await inventoryInteractiveControls(page),
        };
        const before = await recorder.read();
        const renderedBefore = await readRenderedInspector(inspector);
        await recorder.reset();

        const preflightFindings = [];
        const declaredControl = findDeclaredControl(
          beforePage.controls,
          definition.control,
        );
        if (definition.control && !declaredControl) {
          preflightFindings.push({
            code: "declared_control_not_in_inventory",
            detail:
              "The scenario's declared control was not present in the visible pre-action inventory.",
            actual: null,
            expected: definition.control,
          });
        }

        let actionError = null;
        let waitError = null;
        if (
          declaredControl?.destructiveCandidate &&
          definition.allowDestructive !== true
        ) {
          actionError = new Error(
            `Refusing destructive candidate without allowDestructive: ${declaredControl.role} ${declaredControl.name}`,
          );
        } else {
          try {
            await definition.action(journey);
          } catch (error) {
            actionError = error;
          }
        }
        if (!actionError) {
          try {
            await definition.waitUntil(journey);
          } catch (error) {
            waitError = error;
          }
        }
        const settle = await waitForRecorderQuiet(recorder, definition.settle);
        const after = await recorder.read();
        const capture = await recorder.readCapture();
        const updates = capture.updates;
        const renderedAfter = await readRenderedInspector(inspector);
        const afterPage = {
          url: sanitizeDiagnosticUrl(page.url()),
          title: await page.title(),
          controls: await inventoryInteractiveControls(page),
        };
        const analysis = analyzeActivityCapture(
          before,
          updates,
          after,
          capture,
        );
        const findings = [
          ...preflightFindings,
          ...evaluateActivityExpectation(definition.expect, after, analysis),
        ];
        if (settle.timedOut) {
          findings.push({
            code: "activity_updates_did_not_settle",
            detail:
              "Inspector updates did not become quiet within the step settle timeout.",
            actual: settle,
            expected: "quiet update stream",
          });
        }
        if (capture.droppedUpdateCount > 0) {
          findings.push({
            code: "activity_update_capture_truncated",
            detail:
              "The bounded step recorder dropped older Inspector subscription updates.",
            actual: capture.droppedUpdateCount,
            expected: 0,
          });
        }
        if (actionError) {
          findings.push({
            code: "action_failed",
            detail: actionError.message,
          });
        }
        if (waitError) {
          findings.push({
            code: "readiness_failed",
            detail: waitError.message,
          });
        }
        if (definition.assess) {
          const customFindings =
            (await definition.assess({
              before,
              after,
              updates,
              analysis,
              page,
              inspector,
            })) ?? [];
          findings.push(...customFindings);
        }

        await page.screenshot({
          path: join(stepDir, "app.png"),
          mask: [
            page.locator(
              "input[type='password'], input[type='email'], [data-sensitive='true']",
            ),
          ],
          maskColor: "#000000",
        });
        await captureInspectorScreenshots(inspector, stepDir);

        const status = actionError
          ? "action_failed"
          : waitError
            ? "readiness_failed"
            : findings.length > 0
              ? "finding"
              : analysis.contextCaptured
                ? "captured"
                : "no_context_change";
        const payload = {
          schemaVersion: 1,
          id: definition.id,
          label: definition.label ?? definition.id,
          intent: definition.intent ?? null,
          control: definition.control ?? null,
          startedAt,
          durationMs: roundMs(performance.now() - startedPerformance),
          status,
          findings,
          page: { before: beforePage, after: afterPage },
          activity: {
            before,
            after,
            updates,
            analysis,
            renderedBefore,
            renderedAfter,
          },
          artifacts: {
            directory: directoryName,
            detail: `${directoryName}/step.json`,
            appScreenshot: `${directoryName}/app.png`,
            inspectorDefaultScreenshot: `${directoryName}/inspector-default.png`,
            inspectorAdvancedScreenshot: `${directoryName}/inspector-advanced.png`,
          },
        };
        writeSafeJson(join(stepDir, "step.json"), payload, secrets);
        const summary = summarizeStep(payload);
        report.steps.push(summary);
        for (const finding of findings) {
          report.findings.push({ scope: definition.id, ...finding });
        }
        persistReport();

        process.stdout.write(
          `[${String(ordinal).padStart(3, "0")}] ${definition.id}: ${status} (${analysis.classification}, ${updates.length} updates, ${findings.length} findings)\n`,
        );

        if (
          (actionError ||
            waitError ||
            (definition.strict === true && findings.length > 0)) &&
          definition.continueOnError !== true
        ) {
          throw (
            actionError ??
            waitError ??
            new Error(
              `${definition.id} produced ${findings.length} strict finding(s)`,
            )
          );
        }
        return summary;
      },
    };

    await scenario.prepare?.(journey);
    await scenario.run(journey);
    report.completed = true;
    persistReport();
    process.stdout.write(
      `Desktop Activity Journey completed: ${report.steps.length} steps, ${report.findings.length} findings.\nArtifacts: ${artifactDir}\n`,
    );
    return report;
  } catch (error) {
    runError = error;
    report.error = {
      name: error.name,
      message: sanitizeDiagnosticText(error.message),
      stack: sanitizeDiagnosticText(error.stack ?? ""),
    };
    persistReport();
    throw error;
  } finally {
    await recorder?.stop();
    if (runError) await printDesktopLog(userDataDir, secrets);
    await electronApp?.close().catch(() => undefined);
    rmSync(userDataDir, { recursive: true, force: true });
  }
}
