import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

import { runDesktopActivityJourney } from "./activity-journey-runner-lib.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const requestedScenario =
  process.argv[2] || "activity-journeys/home-review-sentence.mjs";
const scenarioPathCandidates = [
  resolve(process.cwd(), requestedScenario),
  resolve(scriptDir, requestedScenario),
];
const scenarioPath = scenarioPathCandidates.find((candidate) =>
  existsSync(candidate),
);
assert(
  scenarioPath,
  `Activity Journey scenario not found: ${requestedScenario}`,
);

const scenarioModule = await import(pathToFileURL(scenarioPath).href);
const scenario = scenarioModule.default;

runDesktopActivityJourney(scenario).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
