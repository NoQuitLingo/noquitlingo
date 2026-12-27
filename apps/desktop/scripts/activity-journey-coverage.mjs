import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

import { redactActivityArtifact } from "./activity-journey-runner-lib.mjs";

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function statusCount(items) {
  return Object.fromEntries(
    [...new Set(items.map((item) => item.status))]
      .sort()
      .map((status) => [
        status,
        items.filter((item) => item.status === status).length,
      ]),
  );
}

function scenarioCoverageStatus(scenario, ledgerEntry) {
  if (!ledgerEntry) {
    if (scenario.status === "planned") return "planned";
    if (scenario.status === "blocked") return "blocked";
    return "not_selected";
  }
  if (ledgerEntry.status === "completed") return "covered";
  if (ledgerEntry.status === "completed_with_findings") return "finding";
  return ledgerEntry.status;
}

const statusPriority = [
  "failed",
  "finding",
  "covered",
  "running",
  "pending",
  "blocked",
  "planned",
  "not_selected",
  "unplanned",
];

function combineStatuses(statuses) {
  if (statuses.length === 0) return "unplanned";
  for (const status of statusPriority) {
    if (statuses.includes(status)) return status;
  }
  return statuses[0];
}

function stepCoverageStatus(step, expectedCapture) {
  if (!step) return "not_run";
  if (step.status === "captured") return "covered";
  if (step.status === "finding") return "finding";
  if (step.status === "no_context_change") {
    return expectedCapture === "none" ? "covered" : "no_context_change";
  }
  if (step.status === "action_failed" || step.status === "readiness_failed") {
    return "failed";
  }
  return step.status;
}

function safeReadScenarioReport(entry, runDirectory) {
  if (!entry?.artifactDir) return null;
  const runRoot = `${resolve(runDirectory)}${sep}`;
  const artifactDir = resolve(entry.artifactDir);
  assert(
    artifactDir === resolve(runDirectory) || artifactDir.startsWith(runRoot),
    `Scenario artifact escaped orchestration directory: ${artifactDir}`,
  );
  const reportPath = join(artifactDir, "report.json");
  return existsSync(reportPath) ? readJson(reportPath) : null;
}

function safeReadStepDetail(entry, reportStep, runDirectory) {
  if (!entry?.artifactDir || !reportStep?.artifacts?.detail) return null;
  const artifactRoot = resolve(entry.artifactDir);
  const detailPath = resolve(artifactRoot, reportStep.artifacts.detail);
  assert(
    detailPath.startsWith(`${artifactRoot}${sep}`),
    `Step artifact escaped scenario directory: ${detailPath}`,
  );
  const runRoot = `${resolve(runDirectory)}${sep}`;
  assert(
    detailPath.startsWith(runRoot),
    `Step artifact escaped orchestration directory: ${detailPath}`,
  );
  return existsSync(detailPath) ? readJson(detailPath) : null;
}

function routeMatchesPath(routePath, pathname) {
  const routeSegments = routePath.split("/").filter(Boolean);
  const pathSegments = pathname.split("/").filter(Boolean);
  if (routeSegments.length !== pathSegments.length) return false;
  return routeSegments.every(
    (segment, index) =>
      segment.startsWith(":") || segment === pathSegments[index],
  );
}

function routeIdForUrl(routes, rawUrl) {
  try {
    const pathname = new URL(rawUrl).pathname;
    return routes.find((route) => routeMatchesPath(route.path, pathname))?.id;
  } catch {
    return undefined;
  }
}

function controlKey(control) {
  return [control.role ?? "", control.name ?? "", control.href ?? ""].join("|");
}

function declaredControlMatches(observed, declared) {
  if (!declared) return false;
  return (
    (declared.role === undefined || observed.role === declared.role) &&
    (declared.name === undefined || observed.name === declared.name) &&
    (declared.href === undefined || observed.href === declared.href)
  );
}

function collectRuntimeEvidence(catalog, ledger, runDirectory) {
  const reports = new Map();
  const stepDetails = new Map();
  const observedControlsByRoute = new Map();
  const routeStepStatuses = new Map();
  const observedPrimarySourceIds = new Set();
  const observedDomains = new Set();
  const observedFactTypes = new Set();
  const observedRecentTypes = new Set();

  for (const scenarioId of ledger.selectedScenarioIds) {
    const entry = ledger.scenarios[scenarioId];
    const report = safeReadScenarioReport(entry, runDirectory);
    if (!report) continue;
    reports.set(scenarioId, report);
    const details = new Map();

    for (const step of report.steps ?? []) {
      if (step.primaryAfter?.sourceId) {
        observedPrimarySourceIds.add(step.primaryAfter.sourceId);
      }
      if (step.primaryAfter?.domain)
        observedDomains.add(step.primaryAfter.domain);
      for (const type of step.newFactTypes ?? []) observedFactTypes.add(type);
      for (const type of step.newRecentTypes ?? [])
        observedRecentTypes.add(type);

      const detail = safeReadStepDetail(entry, step, runDirectory);
      if (!detail) continue;
      details.set(step.id, detail);
      for (const pageSide of ["before", "after"]) {
        const page = detail.page?.[pageSide];
        const routeId = routeIdForUrl(catalog.routes, page?.url);
        if (!routeId) continue;
        const routeStatuses = routeStepStatuses.get(routeId) ?? new Map();
        routeStatuses.set(
          `${scenarioId}:${step.id}`,
          stepCoverageStatus(step, "required"),
        );
        routeStepStatuses.set(routeId, routeStatuses);
        const routeControls = observedControlsByRoute.get(routeId) ?? new Map();
        for (const control of page.controls ?? []) {
          const key = controlKey(control);
          const existing = routeControls.get(key) ?? {
            ...control,
            key,
            seenCount: 0,
            exercisedBy: [],
          };
          existing.seenCount += 1;
          if (
            pageSide === "before" &&
            declaredControlMatches(control, step.control) &&
            !existing.exercisedBy.includes(`${scenarioId}:${step.id}`)
          ) {
            existing.exercisedBy.push(`${scenarioId}:${step.id}`);
          }
          routeControls.set(key, existing);
        }
        observedControlsByRoute.set(routeId, routeControls);
      }
    }
    stepDetails.set(scenarioId, details);
  }

  return {
    reports,
    stepDetails,
    observedControlsByRoute,
    routeStepStatuses,
    observedPrimarySourceIds,
    observedDomains,
    observedFactTypes,
    observedRecentTypes,
  };
}

function expectedContextRows(catalog, key, observedSet) {
  const expected = new Map();
  for (const scenario of catalog.scenarios) {
    for (const value of scenario.expectedContext?.[key] ?? []) {
      const row = expected.get(value) ?? {
        value,
        scenarioIds: [],
        implementedScenarioIds: [],
      };
      row.scenarioIds.push(scenario.id);
      if (scenario.status === "implemented") {
        row.implementedScenarioIds.push(scenario.id);
      }
      expected.set(value, row);
    }
  }
  return [...expected.values()].map((row) => ({
    ...row,
    observed: observedSet.has(row.value),
    status: observedSet.has(row.value)
      ? "covered"
      : row.implementedScenarioIds.length > 0
        ? "missing"
        : "planned",
  }));
}

export function buildActivityJourneyCoverage({
  catalog,
  ledger,
  runDirectory,
}) {
  const evidence = collectRuntimeEvidence(catalog, ledger, runDirectory);
  const scenarios = catalog.scenarios.map((scenario) => {
    const ledgerEntry = ledger.scenarios[scenario.id];
    const report = evidence.reports.get(scenario.id);
    return {
      id: scenario.id,
      title: scenario.title,
      domain: scenario.domain,
      implementation: scenario.status,
      risk: scenario.risk,
      mutation: scenario.mutation,
      resetPolicy: scenario.resetPolicy,
      selected: ledger.selectedScenarioIds.includes(scenario.id),
      status: scenarioCoverageStatus(scenario, ledgerEntry),
      attempts: ledgerEntry?.attempts ?? 0,
      findingCount: ledgerEntry?.findingCount ?? 0,
      stepCount: report?.steps?.length ?? 0,
      routes: scenario.routes,
    };
  });

  const domains = catalog.domains.map((domain) => {
    const domainScenarios = scenarios.filter(
      (scenario) => scenario.domain === domain,
    );
    return {
      domain,
      status: combineStatuses(
        domainScenarios.map((scenario) => scenario.status),
      ),
      scenarioIds: domainScenarios.map((scenario) => scenario.id),
      observed: evidence.observedDomains.has(domain),
    };
  });

  const routes = catalog.routes.map((route) => {
    const linkedScenarios = scenarios.filter((scenario) =>
      scenario.routes.includes(route.id),
    );
    const runtimeStatuses = [
      ...(evidence.routeStepStatuses.get(route.id)?.values() ?? []),
    ];
    return {
      id: route.id,
      path: route.path,
      productDomain: route.domain,
      journey: route.journey,
      detailSourceId: route.detailSourceId ?? null,
      status:
        runtimeStatuses.length > 0
          ? combineStatuses(runtimeStatuses)
          : linkedScenarios.some((scenario) => scenario.selected)
            ? "not_run"
            : combineStatuses(
                linkedScenarios.map((scenario) => scenario.status),
              ),
      scenarioIds: linkedScenarios.map((scenario) => scenario.id),
    };
  });

  const states = catalog.scenarios.flatMap((scenario) => {
    const report = evidence.reports.get(scenario.id);
    const reportSteps = new Map(
      (report?.steps ?? []).map((step) => [step.id, step]),
    );
    const scenarioStatus = scenarios.find(
      (row) => row.id === scenario.id,
    )?.status;
    return (scenario.states ?? []).map((state) => ({
      id: state.id,
      scenarioId: scenario.id,
      domain: scenario.domain,
      routeId: state.routeId,
      stepId: state.stepId ?? null,
      status: state.stepId
        ? stepCoverageStatus(reportSteps.get(state.stepId), "required")
        : scenarioStatus,
    }));
  });

  const plannedControls = catalog.scenarios.flatMap((scenario) => {
    const report = evidence.reports.get(scenario.id);
    const reportSteps = new Map(
      (report?.steps ?? []).map((step) => [step.id, step]),
    );
    return (scenario.controls ?? []).map((control) => ({
      ...control,
      scenarioId: scenario.id,
      domain: scenario.domain,
      status: stepCoverageStatus(
        reportSteps.get(control.stepId),
        control.expectedCapture,
      ),
    }));
  });

  const observedControls = [...evidence.observedControlsByRoute.entries()].map(
    ([routeId, controls]) => {
      const rows = [...controls.values()].sort((left, right) =>
        left.key.localeCompare(right.key),
      );
      return {
        routeId,
        observedCount: rows.length,
        exercisedCount: rows.filter((control) => control.exercisedBy.length > 0)
          .length,
        skippedRiskCount: rows.filter(
          (control) =>
            control.destructiveCandidate && control.exercisedBy.length === 0,
        ).length,
        unexercisedCount: rows.filter(
          (control) =>
            !control.destructiveCandidate && control.exercisedBy.length === 0,
        ).length,
        controls: rows.map((control) => ({
          ...control,
          status:
            control.exercisedBy.length > 0
              ? "covered"
              : control.destructiveCandidate
                ? "skipped_risk"
                : "observed_unplanned",
        })),
      };
    },
  );

  const context = {
    primarySourceIds: expectedContextRows(
      catalog,
      "primarySourceIds",
      evidence.observedPrimarySourceIds,
    ),
    factTypes: expectedContextRows(
      catalog,
      "factTypes",
      evidence.observedFactTypes,
    ),
    recentTypes: expectedContextRows(
      catalog,
      "recentTypes",
      evidence.observedRecentTypes,
    ),
    observed: {
      domains: [...evidence.observedDomains].sort(),
      primarySourceIds: [...evidence.observedPrimarySourceIds].sort(),
      factTypes: [...evidence.observedFactTypes].sort(),
      recentTypes: [...evidence.observedRecentTypes].sort(),
    },
  };

  return {
    schemaVersion: 1,
    catalogRevision: catalog.revision,
    runId: ledger.runId,
    generatedAt: new Date().toISOString(),
    finished: ledger.finished,
    successful: ledger.successful,
    summary: {
      domains: { total: domains.length, byStatus: statusCount(domains) },
      routes: { total: routes.length, byStatus: statusCount(routes) },
      scenarios: { total: scenarios.length, byStatus: statusCount(scenarios) },
      states: { total: states.length, byStatus: statusCount(states) },
      plannedControls: {
        total: plannedControls.length,
        byStatus: statusCount(plannedControls),
      },
      observedControls: {
        total: observedControls.reduce(
          (total, route) => total + route.observedCount,
          0,
        ),
        exercised: observedControls.reduce(
          (total, route) => total + route.exercisedCount,
          0,
        ),
        skippedRisk: observedControls.reduce(
          (total, route) => total + route.skippedRiskCount,
          0,
        ),
        unexercised: observedControls.reduce(
          (total, route) => total + route.unexercisedCount,
          0,
        ),
      },
      findings: Object.values(ledger.scenarios).reduce(
        (total, scenario) => total + (scenario.findingCount ?? 0),
        0,
      ),
    },
    domains,
    routes,
    scenarios,
    states,
    controls: { planned: plannedControls, observedByRoute: observedControls },
    context,
  };
}

function coverageMarkdown(coverage) {
  const summaryRow = (name, section) =>
    `| ${name} | ${section.total} | ${Object.entries(section.byStatus ?? {})
      .map(([status, count]) => `${status}=${count}`)
      .join(", ")} |`;
  const scenarioRows = coverage.scenarios
    .map(
      (scenario) =>
        `| ${scenario.id} | ${scenario.domain} | ${scenario.implementation} | ${scenario.status} | ${scenario.findingCount} |`,
    )
    .join("\n");
  return (
    `# Desktop Activity Journey Coverage\n\n` +
    `- Run: \`${coverage.runId}\`\n` +
    `- Finished: **${coverage.finished ? "yes" : "no"}**\n` +
    `- Successful: **${coverage.successful === null ? "pending" : coverage.successful ? "yes" : "no"}**\n` +
    `- Findings: ${coverage.summary.findings}\n\n` +
    `## Coverage Summary\n\n` +
    `| Layer | Total | Status |\n| --- | ---: | --- |\n` +
    `${summaryRow("Domains", coverage.summary.domains)}\n` +
    `${summaryRow("Routes", coverage.summary.routes)}\n` +
    `${summaryRow("Scenarios", coverage.summary.scenarios)}\n` +
    `${summaryRow("States", coverage.summary.states)}\n` +
    `${summaryRow("Planned controls", coverage.summary.plannedControls)}\n\n` +
    `Observed controls: ${coverage.summary.observedControls.total}; exercised=${coverage.summary.observedControls.exercised}, skipped-risk=${coverage.summary.observedControls.skippedRisk}, unexercised=${coverage.summary.observedControls.unexercised}.\n\n` +
    `## Scenarios\n\n` +
    `| Scenario | Domain | Implementation | Runtime | Findings |\n` +
    `| --- | --- | --- | --- | ---: |\n` +
    `${scenarioRows || "| — | — | — | — | — |"}\n`
  );
}

function writeAtomic(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  const temporaryPath = `${path}.tmp`;
  writeFileSync(temporaryPath, content, "utf8");
  renameSync(temporaryPath, path);
}

export function writeActivityJourneyCoverage({
  catalog,
  ledger,
  runDirectory,
}) {
  const coverage = buildActivityJourneyCoverage({
    catalog,
    ledger,
    runDirectory,
  });
  const secrets = [
    process.env.NOQUITLINGO_ACTIVITY_EMAIL,
    process.env.NOQUITLINGO_ACTIVITY_PASSWORD,
  ].filter(Boolean);
  const redacted = redactActivityArtifact(coverage, { secrets });
  writeAtomic(
    join(runDirectory, "coverage.json"),
    `${JSON.stringify(redacted, null, 2)}\n`,
  );
  writeAtomic(join(runDirectory, "COVERAGE.md"), coverageMarkdown(redacted));
  return redacted;
}
