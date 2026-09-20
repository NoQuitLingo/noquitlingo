import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  loadActivityJourneyCatalog,
  validateActivityJourneyCatalog,
} from "./activity-journey-catalog.mjs";
import {
  findLatestResumableActivityJourneyRun,
  formatActivityJourneyCatalog,
  parseActivityJourneyOrchestratorArgs,
  runActivityJourneyOrchestration,
  selectActivityJourneyScenarios,
} from "./activity-journey-orchestrator-lib.mjs";

const catalog = loadActivityJourneyCatalog();
assert.equal(catalog.domains.length, 9);
assert.equal(catalog.routes.length, 28);
assert.equal(catalog.scenarios.length, 20);
assert.equal(
  catalog.scenarios.filter((scenario) => scenario.status === "implemented")
    .length,
  catalog.scenarios.length,
);
assert.deepEqual(
  new Set(catalog.scenarios.map((scenario) => scenario.domain)),
  new Set(catalog.domains),
);
assert.match(formatActivityJourneyCatalog(catalog), /review\.home-to-sentence/);
assert.throws(
  () =>
    validateActivityJourneyCatalog({
      ...catalog,
      scenarios: [
        ...catalog.scenarios,
        { ...catalog.scenarios[0], id: catalog.scenarios[0].id },
      ],
    }),
  /Duplicate scenario id/,
);

const parsed = parseActivityJourneyOrchestratorArgs([
  "--",
  "--domain",
  "review,media",
  "--scenario",
  "review.home-to-sentence",
  "--include-mutations",
  "--output",
  "out",
]);
assert.deepEqual(parsed.domains, ["review", "media"]);
assert.deepEqual(parsed.scenarioIds, ["review.home-to-sentence"]);
assert.equal(parsed.includeMutations, true);
assert.equal(parsed.outputDir, "out");
assert.equal(parseActivityJourneyOrchestratorArgs([]).all, true);
assert.deepEqual(
  selectActivityJourneyScenarios(catalog, { all: true }).map(
    (scenario) => scenario.id,
  ),
  catalog.scenarios.map((scenario) => scenario.id),
);
const plannedCatalog = validateActivityJourneyCatalog({
  ...catalog,
  scenarios: catalog.scenarios.map((scenario) =>
    scenario.id === "review.sentence-answer-easy"
      ? { ...scenario, status: "planned", module: undefined }
      : scenario,
  ),
});
assert.throws(
  () =>
    selectActivityJourneyScenarios(plannedCatalog, {
      scenarioIds: ["review.sentence-answer-easy"],
    }),
  /not implemented/,
);

const secondScenario = {
  ...catalog.scenarios[0],
  id: "review.second-pilot",
  title: "Second Review pilot",
};
const testCatalog = validateActivityJourneyCatalog({
  ...catalog,
  revision: 99,
  scenarios: [catalog.scenarios[0], secondScenario],
});
const rootDir = mkdtempSync(join(tmpdir(), "activity-orchestrator-test-"));
const runDirectory = join(rootDir, "run-1");
const attempts = new Map();

try {
  const runScenario = async (scenario, options) => {
    const count = (attempts.get(scenario.name) ?? 0) + 1;
    attempts.set(scenario.name, count);
    mkdirSync(options.outputDir, { recursive: true });
    if (scenario.name === "review.second-pilot" && count === 1) {
      throw new Error("synthetic first-attempt failure");
    }
    const report = {
      findings:
        scenario.name === "review.home-to-sentence"
          ? [{ scope: "step", code: "synthetic_finding" }]
          : [],
    };
    writeFileSync(
      join(options.outputDir, "report.json"),
      `${JSON.stringify(report)}\n`,
      "utf8",
    );
    return report;
  };
  const loadScenario = async (scenario) => ({ name: scenario.id });

  const first = await runActivityJourneyOrchestration({
    catalog: testCatalog,
    options: { all: true, outputDir: runDirectory },
    runScenario,
    loadScenario,
  });
  assert.equal(first.ledger.successful, false);
  assert.equal(
    first.ledger.scenarios["review.home-to-sentence"].status,
    "completed_with_findings",
  );
  assert.equal(first.ledger.scenarios["review.second-pilot"].status, "failed");
  assert.equal(findLatestResumableActivityJourneyRun(rootDir), runDirectory);

  const resumed = await runActivityJourneyOrchestration({
    catalog: testCatalog,
    options: { resume: true, resumePath: runDirectory },
    runScenario,
    loadScenario,
  });
  assert.equal(resumed.ledger.successful, true);
  assert.equal(
    resumed.ledger.scenarios["review.home-to-sentence"].attempts,
    1,
    "successful scenarios must be skipped on resume",
  );
  assert.equal(resumed.ledger.scenarios["review.second-pilot"].attempts, 2);
  assert.equal(
    resumed.ledger.scenarios["review.second-pilot"].status,
    "completed",
  );
  assert.equal(findLatestResumableActivityJourneyRun(rootDir), null);

  const persisted = JSON.parse(
    readFileSync(join(runDirectory, "ledger.json"), "utf8"),
  );
  assert.equal(persisted.finished, true);
  assert.equal(persisted.successful, true);
} finally {
  rmSync(rootDir, { recursive: true, force: true });
}

process.stdout.write("Desktop Activity Journey Orchestrator tests passed.\n");
