import {
  fixtureUnhandledFindings,
  installCurrentActivityJourneyFixtures,
} from "./current-activity-fixtures.mjs";

export async function navigateFixture(page, path) {
  const target = new URL(path, page.url());
  if (target.origin !== new URL(page.url()).origin) {
    throw new Error("Fixture navigation must remain on the current app origin");
  }
  await page.evaluate((nextPath) => {
    window.history.pushState({}, "", nextPath);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }, `${target.pathname}${target.search}${target.hash}`);
}

export function createFixtureActivityScenario(definition) {
  let fixtureState = null;
  return {
    startPath: "/login",
    credentialsRequired: false,
    ...definition,
    async bootstrap(journey) {
      fixtureState = await installCurrentActivityJourneyFixtures(journey.page);
      await definition.bootstrap?.(journey);
    },
    async prepare(journey) {
      await definition.prepare?.(journey);
    },
    async run(journey) {
      let findings;
      try {
        await definition.run(journey);
      } finally {
        findings = fixtureUnhandledFindings(fixtureState);
        for (const finding of findings) journey.addFinding(finding);
      }
      if (definition.strictFixtures && findings.length > 0) {
        throw new Error(
          `Unhandled deterministic fixture API requests: ${findings.length}`,
        );
      }
    },
  };
}

export async function waitForFact(readActivity, type, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const state = await readActivity();
    if (state.recentFacts?.some((fact) => fact.type === type)) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for Current Activity Fact ${type}`);
}

export async function waitForRecentItem(
  readActivity,
  type,
  timeoutMs = 10_000,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const state = await readActivity();
    if (state.context?.recent?.some((item) => item.type === type)) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for Recent Activity ${type}`);
}
