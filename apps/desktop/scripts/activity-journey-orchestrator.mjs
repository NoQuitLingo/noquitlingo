import { loadActivityJourneyCatalog } from "./activity-journey-catalog.mjs";
import { writeActivityJourneyCoverage } from "./activity-journey-coverage.mjs";
import {
  formatActivityJourneyCatalog,
  parseActivityJourneyOrchestratorArgs,
  runActivityJourneyOrchestration,
} from "./activity-journey-orchestrator-lib.mjs";

const help = `Desktop Activity Journey Orchestrator

Usage:
  node scripts/activity-journey-orchestrator.mjs [options]

Options:
  --all                     Run every implemented safe scenario (default)
  --domain <domain>         Run implemented scenarios in a domain; repeatable
  --scenario <id>           Run one implemented scenario; repeatable
  --include-mutations       Include implemented account-mutating scenarios
  --resume [run-directory]  Resume the latest or selected incomplete run
  --output <directory>      Select a new run directory or resume directory
  --list                    Print the catalog without launching Electron
  --help                    Show this help
`;

const options = parseActivityJourneyOrchestratorArgs(process.argv.slice(2));
const catalog = loadActivityJourneyCatalog();

if (options.help) {
  process.stdout.write(help);
} else if (options.list) {
  process.stdout.write(formatActivityJourneyCatalog(catalog));
} else {
  runActivityJourneyOrchestration({
    catalog,
    options,
    onProgress: writeActivityJourneyCoverage,
  })
    .then(({ ledger, runDirectory }) => {
      process.stdout.write(
        `Activity Journey orchestration finished: ${ledger.selectedScenarioIds.length} scenarios, successful=${ledger.successful}.\nArtifacts: ${runDirectory}\n`,
      );
      if (!ledger.successful) process.exitCode = 1;
    })
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
}
