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

import { loadActivityJourneyCatalog } from "./activity-journey-catalog.mjs";
import {
  buildActivityJourneyCoverage,
  writeActivityJourneyCoverage,
} from "./activity-journey-coverage.mjs";

const catalog = loadActivityJourneyCatalog();
const scenario = catalog.scenarios.find(
  (candidate) => candidate.id === "podcast.playback",
);
assert(scenario);
const runDirectory = mkdtempSync(join(tmpdir(), "activity-coverage-test-"));
const artifactDir = join(runDirectory, "scenarios", scenario.id);
mkdirSync(artifactDir, { recursive: true });

const routeUrls = {
  "open-podcast-library-fixture": [
    "http://127.0.0.1:5173/login",
    "http://127.0.0.1:5173/podcast",
  ],
  "pause-podcast-playback": [
    "http://127.0.0.1:5173/podcast",
    "http://127.0.0.1:5173/podcast",
  ],
  "change-podcast-rate": [
    "http://127.0.0.1:5173/podcast",
    "http://127.0.0.1:5173/podcast",
  ],
  "rewind-podcast-playback": [
    "http://127.0.0.1:5173/podcast",
    "http://127.0.0.1:5173/podcast",
  ],
  "activate-podcast-live-captions": [
    "http://127.0.0.1:5173/podcast",
    "http://127.0.0.1:5173/podcast",
  ],
};
const podcastPrimary = {
  sourceId: "web:podcast-library",
  domain: "podcast",
};

try {
  const stepDefinitions = [
    {
      stepId: "open-podcast-library-fixture",
      expectedCapture: "required",
    },
    ...scenario.controls,
  ];
  const steps = stepDefinitions.map((control, index) => {
    const directory = `${String(index + 1).padStart(3, "0")}-${control.stepId}`;
    const stepDir = join(artifactDir, directory);
    mkdirSync(stepDir, { recursive: true });
    const [urlBefore, urlAfter] = routeUrls[control.stepId];
    const observedControl = control.role
      ? {
          role: control.role,
          name: control.name,
          href: control.href,
          destructiveCandidate: false,
        }
      : null;
    const detail = {
      id: control.stepId,
      control,
      page: {
        before: {
          url: urlBefore,
          controls: [
            ...(observedControl ? [observedControl] : []),
            {
              role: "button",
              name: "Close window",
              destructiveCandidate: true,
            },
          ],
        },
        after: { url: urlAfter, controls: [] },
      },
      activity: { before: {}, after: {}, updates: [] },
    };
    writeFileSync(
      join(stepDir, "step.json"),
      `${JSON.stringify(detail)}\n`,
      "utf8",
    );
    const confirmed = control.stepId === "activate-podcast-live-captions";
    return {
      id: control.stepId,
      status: confirmed ? "finding" : "captured",
      control,
      primaryAfter: podcastPrimary,
      newFactTypes: confirmed ? ["podcast.live_captions_activated.v1"] : [],
      newRecentTypes: confirmed ? ["podcast.live_captions_activated.v1"] : [],
      findings: confirmed ? [{ code: "synthetic_finding" }] : [],
      artifacts: { detail: `${directory}/step.json` },
    };
  });
  writeFileSync(
    join(artifactDir, "report.json"),
    `${JSON.stringify({ completed: true, findings: [{ code: "synthetic_finding" }], steps })}\n`,
    "utf8",
  );

  const ledger = {
    runId: "coverage-test",
    finished: true,
    successful: true,
    selectedScenarioIds: [scenario.id],
    scenarios: {
      [scenario.id]: {
        id: scenario.id,
        status: "completed_with_findings",
        attempts: 1,
        artifactDir,
        findingCount: 1,
      },
    },
  };
  const coverage = buildActivityJourneyCoverage({
    catalog,
    ledger,
    runDirectory,
  });
  assert.equal(coverage.summary.domains.total, 9);
  assert.equal(
    coverage.domains.find((domain) => domain.domain === "podcast").status,
    "finding",
  );
  assert.equal(
    coverage.routes.find((route) => route.id === "podcast.library").status,
    "finding",
  );
  assert.equal(
    coverage.routes.find((route) => route.id === "account.login").status,
    "covered",
    "A later scenario finding must not contaminate earlier route coverage",
  );
  assert.equal(
    coverage.routes.find((route) => route.id === "podcast.search").status,
    "not_run",
    "A linked scenario must not cover a route without route-local evidence",
  );
  const catalogControlCount = catalog.scenarios.reduce(
    (total, candidate) => total + candidate.controls.length,
    0,
  );
  assert.equal(coverage.summary.plannedControls.total, catalogControlCount);
  assert.deepEqual(coverage.summary.plannedControls.byStatus, {
    covered: 3,
    finding: 1,
    not_run: catalogControlCount - scenario.controls.length,
  });
  assert.equal(
    coverage.context.factTypes.find(
      (fact) => fact.value === "podcast.live_captions_activated.v1",
    ).status,
    "covered",
  );
  assert.equal(
    coverage.context.recentTypes.find(
      (fact) => fact.value === "podcast.live_captions_activated.v1",
    ).status,
    "covered",
  );
  assert(coverage.summary.observedControls.exercised >= 5);
  assert(coverage.summary.observedControls.skippedRisk >= 1);

  writeActivityJourneyCoverage({ catalog, ledger, runDirectory });
  const persisted = JSON.parse(
    readFileSync(join(runDirectory, "coverage.json"), "utf8"),
  );
  assert.equal(persisted.runId, "coverage-test");
  assert.match(
    readFileSync(join(runDirectory, "COVERAGE.md"), "utf8"),
    /Desktop Activity Journey Coverage/,
  );
} finally {
  rmSync(runDirectory, { recursive: true, force: true });
}

process.stdout.write("Desktop Activity Journey Coverage tests passed.\n");
