import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  redactActivityArtifact,
  runDesktopActivityJourney,
  safeArtifactName,
} from "./activity-journey-runner-lib.mjs";
import { sanitizeDiagnosticText } from "./route-performance-probe-lib.mjs";
import { resolveActivityJourneyScenarioModule } from "./activity-journey-catalog.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const workspaceRoot = resolve(scriptDir, "..", "..", "..");
const defaultOrchestrationRoot = join(
  workspaceRoot,
  ".tmp",
  "desktop-activity-orchestrations",
);
const terminalScenarioStatuses = new Set([
  "completed",
  "completed_with_findings",
]);

function nowIso() {
  return new Date().toISOString();
}

function runStamp() {
  return nowIso().replaceAll(":", "-");
}

function writeJsonAtomic(path, value, secrets = []) {
  mkdirSync(dirname(path), { recursive: true });
  const temporaryPath = `${path}.tmp`;
  const redacted = redactActivityArtifact(value, { secrets });
  writeFileSync(
    temporaryPath,
    `${JSON.stringify(redacted, null, 2)}\n`,
    "utf8",
  );
  renameSync(temporaryPath, path);
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function normalizeList(values) {
  return [
    ...new Set((values ?? []).flatMap((value) => String(value).split(","))),
  ]
    .map((value) => value.trim())
    .filter(Boolean);
}

export function parseActivityJourneyOrchestratorArgs(argv) {
  const options = {
    all: false,
    domains: [],
    scenarioIds: [],
    includeMutations: false,
    list: false,
    help: false,
    resume: false,
    resumePath: null,
    outputDir: null,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--") continue;
    if (argument === "--all") options.all = true;
    else if (argument === "--include-mutations") {
      options.includeMutations = true;
    } else if (argument === "--list") options.list = true;
    else if (argument === "--help" || argument === "-h") options.help = true;
    else if (argument === "--domain") {
      const value = argv[++index];
      assert(value && !value.startsWith("--"), "--domain requires a value");
      options.domains.push(value);
    } else if (argument === "--scenario") {
      const value = argv[++index];
      assert(value && !value.startsWith("--"), "--scenario requires a value");
      options.scenarioIds.push(value);
    } else if (argument === "--output") {
      const value = argv[++index];
      assert(value && !value.startsWith("--"), "--output requires a value");
      options.outputDir = value;
    } else if (argument === "--resume") {
      options.resume = true;
      const candidate = argv[index + 1];
      if (candidate && !candidate.startsWith("--")) {
        options.resumePath = candidate;
        index += 1;
      }
    } else {
      throw new Error(`Unknown Activity Journey option: ${argument}`);
    }
  }

  options.domains = normalizeList(options.domains);
  options.scenarioIds = normalizeList(options.scenarioIds);
  if (
    !options.all &&
    options.domains.length === 0 &&
    options.scenarioIds.length === 0
  ) {
    options.all = true;
  }
  return options;
}

export function selectActivityJourneyScenarios(catalog, options = {}) {
  const domains = new Set(normalizeList(options.domains));
  const scenarioIds = new Set(normalizeList(options.scenarioIds));
  const knownDomains = new Set(catalog.domains);
  const knownScenarioIds = new Set(
    catalog.scenarios.map((scenario) => scenario.id),
  );

  for (const domain of domains) {
    assert(knownDomains.has(domain), `Unknown journey domain: ${domain}`);
  }
  for (const scenarioId of scenarioIds) {
    assert(
      knownScenarioIds.has(scenarioId),
      `Unknown journey scenario: ${scenarioId}`,
    );
  }

  const selected = catalog.scenarios.filter((scenario) => {
    if (scenarioIds.has(scenario.id)) return true;
    if (domains.has(scenario.domain)) return true;
    return options.all === true;
  });

  const explicitlySelected = selected.filter((scenario) =>
    scenarioIds.has(scenario.id),
  );
  for (const scenario of explicitlySelected) {
    assert.equal(
      scenario.status,
      "implemented",
      `Journey scenario is not implemented: ${scenario.id}`,
    );
  }

  const runnable = selected.filter((scenario) => {
    if (scenario.status !== "implemented") return false;
    if (scenario.risk === "safe") return true;
    if (scenario.risk === "mutating") return options.includeMutations === true;
    return false;
  });

  for (const scenario of explicitlySelected) {
    if (scenario.risk === "mutating" && options.includeMutations !== true) {
      throw new Error(
        `${scenario.id} mutates account state; pass --include-mutations`,
      );
    }
    if (scenario.risk === "destructive" || scenario.risk === "external") {
      throw new Error(
        `${scenario.id} risk ${scenario.risk} cannot be orchestrated automatically`,
      );
    }
  }

  assert(runnable.length > 0, "No implemented safe journey scenarios matched");
  return runnable;
}

export function formatActivityJourneyCatalog(catalog) {
  const lines = [
    `Activity Journey Catalog v${catalog.revision}: ${catalog.domains.length} domains, ${catalog.routes.length} routes, ${catalog.scenarios.length} scenarios`,
    "",
  ];
  for (const domain of catalog.domains) {
    lines.push(`${domain}:`);
    const scenarios = catalog.scenarios.filter(
      (scenario) => scenario.domain === domain,
    );
    if (scenarios.length === 0) {
      lines.push("  - (no scenarios yet)");
      continue;
    }
    for (const scenario of scenarios) {
      lines.push(
        `  - ${scenario.id} [${scenario.status}/${scenario.risk}] ${scenario.title}`,
      );
    }
  }
  return `${lines.join("\n")}\n`;
}

function createScenarioLedgerEntry(scenario) {
  return {
    id: scenario.id,
    domain: scenario.domain,
    risk: scenario.risk,
    status: "pending",
    attempts: 0,
    startedAt: null,
    completedAt: null,
    artifactDir: null,
    findingCount: 0,
    findings: [],
    error: null,
  };
}

export function createActivityJourneyLedger(catalog, scenarios, filters) {
  const generatedAt = nowIso();
  return {
    schemaVersion: 1,
    catalogRevision: catalog.revision,
    runId: `activity-journeys-${generatedAt.replaceAll(":", "-")}`,
    startedAt: generatedAt,
    updatedAt: generatedAt,
    completedAt: null,
    finished: false,
    successful: null,
    filters: {
      all: filters.all === true,
      domains: normalizeList(filters.domains),
      scenarioIds: normalizeList(filters.scenarioIds),
      includeMutations: filters.includeMutations === true,
    },
    selectedScenarioIds: scenarios.map((scenario) => scenario.id),
    scenarios: Object.fromEntries(
      scenarios.map((scenario) => [
        scenario.id,
        createScenarioLedgerEntry(scenario),
      ]),
    ),
  };
}

function hasResumableWork(ledger) {
  return ledger.selectedScenarioIds.some(
    (scenarioId) =>
      !terminalScenarioStatuses.has(ledger.scenarios[scenarioId]?.status),
  );
}

export function findLatestResumableActivityJourneyRun(
  rootDir = defaultOrchestrationRoot,
) {
  if (!existsSync(rootDir)) return null;
  const candidates = readdirSync(rootDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(rootDir, entry.name))
    .sort((left, right) => right.localeCompare(left));
  for (const candidate of candidates) {
    const ledgerPath = join(candidate, "ledger.json");
    if (!existsSync(ledgerPath)) continue;
    try {
      const ledger = readJson(ledgerPath);
      if (hasResumableWork(ledger)) return candidate;
    } catch {
      // Ignore malformed historical diagnostics and continue searching.
    }
  }
  return null;
}

function resolveRunDirectory(options) {
  if (options.resume) {
    const resumePath = options.resumePath
      ? resolve(options.resumePath)
      : options.outputDir
        ? resolve(options.outputDir)
        : findLatestResumableActivityJourneyRun(
            options.orchestrationRoot ?? defaultOrchestrationRoot,
          );
    assert(resumePath, "No resumable Activity Journey run was found");
    assert(
      existsSync(join(resumePath, "ledger.json")),
      `Resume ledger is missing: ${resumePath}`,
    );
    return resumePath;
  }
  return resolve(
    options.outputDir ??
      join(options.orchestrationRoot ?? defaultOrchestrationRoot, runStamp()),
  );
}

async function defaultScenarioLoader(scenario) {
  const moduleUrl = resolveActivityJourneyScenarioModule(scenario);
  const scenarioModule = await import(moduleUrl);
  assert(scenarioModule.default, `${scenario.id}: missing default export`);
  return scenarioModule.default;
}

function scenarioOutputDirectory(runDirectory, scenarioId) {
  return join(runDirectory, "scenarios", safeArtifactName(scenarioId));
}

function sanitizeError(error) {
  return {
    name: error?.name ?? "Error",
    message: sanitizeDiagnosticText(error?.message ?? String(error)),
    stack: sanitizeDiagnosticText(error?.stack ?? ""),
  };
}

export async function runActivityJourneyOrchestration({
  catalog,
  options = {},
  runScenario = runDesktopActivityJourney,
  loadScenario = defaultScenarioLoader,
  onProgress,
}) {
  const runDirectory = resolveRunDirectory(options);
  mkdirSync(runDirectory, { recursive: true });
  const ledgerPath = join(runDirectory, "ledger.json");
  const credentials = [
    process.env.NOQUITLINGO_ACTIVITY_EMAIL,
    process.env.NOQUITLINGO_ACTIVITY_PASSWORD,
  ].filter(Boolean);

  let scenarios;
  let ledger;
  if (options.resume) {
    ledger = readJson(ledgerPath);
    assert.equal(ledger.schemaVersion, 1, "Unsupported journey ledger");
    assert.equal(
      ledger.catalogRevision,
      catalog.revision,
      "Journey catalog changed; start a new orchestration run",
    );
    const scenarioMap = new Map(
      catalog.scenarios.map((scenario) => [scenario.id, scenario]),
    );
    scenarios = ledger.selectedScenarioIds.map((scenarioId) => {
      const scenario = scenarioMap.get(scenarioId);
      assert(scenario, `Resume scenario is no longer cataloged: ${scenarioId}`);
      assert.equal(
        scenario.status,
        "implemented",
        `Resume scenario is no longer implemented: ${scenarioId}`,
      );
      return scenario;
    });
    ledger.finished = false;
    ledger.successful = null;
    ledger.completedAt = null;
  } else {
    scenarios = selectActivityJourneyScenarios(catalog, options);
    ledger = createActivityJourneyLedger(catalog, scenarios, options);
  }

  const persist = () => {
    ledger.updatedAt = nowIso();
    writeJsonAtomic(ledgerPath, ledger, credentials);
    onProgress?.({ catalog, ledger, runDirectory });
  };
  persist();

  for (const scenario of scenarios) {
    const entry = ledger.scenarios[scenario.id];
    if (terminalScenarioStatuses.has(entry.status)) {
      process.stdout.write(`[skip] ${scenario.id}: ${entry.status}\n`);
      continue;
    }

    const artifactDir = scenarioOutputDirectory(runDirectory, scenario.id);
    rmSync(artifactDir, { recursive: true, force: true });
    entry.status = "running";
    entry.attempts += 1;
    entry.startedAt = nowIso();
    entry.completedAt = null;
    entry.artifactDir = artifactDir;
    entry.findingCount = 0;
    entry.findings = [];
    entry.error = null;
    persist();

    try {
      const journeyScenario = await loadScenario(scenario);
      const report = await runScenario(journeyScenario, {
        outputDir: artifactDir,
      });
      entry.status =
        report.findings.length > 0 ? "completed_with_findings" : "completed";
      entry.findingCount = report.findings.length;
      entry.findings = report.findings;
      entry.completedAt = nowIso();
      process.stdout.write(
        `[done] ${scenario.id}: ${entry.status} (${entry.findingCount} findings)\n`,
      );
    } catch (error) {
      entry.status = "failed";
      entry.error = sanitizeError(error);
      entry.completedAt = nowIso();
      process.stderr.write(`[failed] ${scenario.id}: ${entry.error.message}\n`);
    }
    persist();
  }

  ledger.finished = true;
  ledger.successful = ledger.selectedScenarioIds.every((scenarioId) =>
    terminalScenarioStatuses.has(ledger.scenarios[scenarioId].status),
  );
  ledger.completedAt = nowIso();
  persist();
  return { ledger, runDirectory, ledgerPath };
}

export const activityJourneyOrchestrationDefaults = {
  rootDir: defaultOrchestrationRoot,
};
