import { currentActivityFixture } from "./current-activity-fixtures.mjs";
import {
  createFixtureActivityScenario,
  navigateFixture,
  waitForFact,
} from "./journey-helpers.mjs";

const readingPrimary = {
  sourceId: "web:reading-mode",
  domain: "reading",
  activity: "reading",
};

export default createFixtureActivityScenario({
  name: "reading-assistance",
  async run(journey) {
    await journey.step({
      id: "open-source-library",
      label: "Open Source library",
      intent:
        "Verify the source catalog route publishes bounded library state.",
      expect: {
        capture: "required",
        primary: {
          sourceId: "web:source-library",
          domain: "library",
          activity: "browsing",
        },
        coverageGapActive: false,
      },
      async action({ page }) {
        await navigateFixture(page, "/sources");
      },
      async waitUntil({ page, waitForPrimary }) {
        await page.waitForURL((url) => url.pathname === "/sources");
        const expected = {
          sourceId: "web:source-library",
          domain: "library",
          activity: "browsing",
        };
        await waitForPrimary(expected);
        await page.waitForTimeout(500);
        await waitForPrimary(expected);
      },
    });

    await journey.step({
      id: "open-reading-assistance-fixture",
      label: "Open Reading assistance fixture",
      intent: "Load an article with one authoritative unclear sentence marker.",
      expect: {
        capture: "required",
        primary: readingPrimary,
        excludedCompanionSourceIds: ["web:product-journey"],
        coverageGapActive: false,
      },
      async action({ page }) {
        await navigateFixture(
          page,
          `/reading?source_id=${encodeURIComponent(
            currentActivityFixture.reading.sourceId,
          )}`,
        );
      },
      async waitUntil({ page, waitForPrimary }) {
        await page.locator('[data-unclear-sentence="true"]').first().waitFor();
        await waitForPrimary(readingPrimary);
      },
    });

    await journey.step({
      id: "open-reading-sentence-assistance",
      label: "Open sentence assistance",
      intent:
        "Record assistance only after the sentence inspector really opens.",
      expect: {
        capture: "required",
        primary: readingPrimary,
        factTypes: ["reading.assistance_requested.v1"],
        recentItemTypes: ["reading.assistance_requested.v1"],
        maxFactTypeCounts: { "reading.assistance_requested.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .locator('[data-unclear-sentence="true"]')
          .first()
          .evaluate((element) => element.click());
      },
      async waitUntil({ page, readActivity }) {
        await page
          .getByRole("button", { name: "Stage 1", exact: true })
          .waitFor();
        await page.getByText("A short, deterministic explanation.").waitFor();
        await waitForFact(readActivity, "reading.assistance_requested.v1");
      },
      assess({ analysis }) {
        const fact = analysis.observedFacts.find(
          (item) => item.type === "reading.assistance_requested.v1",
        );
        return fact?.payload?.trigger === "inspector_opened"
          ? []
          : [
              {
                code: "reading_assistance_trigger_mismatch",
                detail:
                  "Initial Reading assistance Fact used the wrong trigger.",
                actual: fact?.payload?.trigger ?? null,
                expected: "inspector_opened",
              },
            ];
      },
    });

    await journey.step({
      id: "select-reading-assistance-stage",
      label: "Select Reading assistance stage 2",
      intent: "Record only the applied assistance stage transition.",
      control: { role: "button", name: "Stage 2" },
      expect: {
        capture: "required",
        primary: readingPrimary,
        factTypes: ["reading.assistance_requested.v1"],
        recentItemTypes: ["reading.assistance_requested.v1"],
        maxFactTypeCounts: { "reading.assistance_requested.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByRole("button", { name: "Stage 2", exact: true })
          .click();
      },
      async waitUntil({ page, readActivity }) {
        await page.getByText("Detailed Breakdown", { exact: true }).waitFor();
        await page.getByText("A short, deterministic explanation.").waitFor();
        await waitForFact(readActivity, "reading.assistance_requested.v1");
      },
      assess({ analysis }) {
        const fact = analysis.observedFacts.find(
          (item) => item.type === "reading.assistance_requested.v1",
        );
        return fact?.payload?.stage === 2 &&
          fact?.payload?.trigger === "stage_selected"
          ? []
          : [
              {
                code: "reading_assistance_stage_mismatch",
                detail:
                  "Reading assistance Fact did not retain stage 2 selection.",
                actual: fact?.payload ?? null,
                expected: { stage: 2, trigger: "stage_selected" },
              },
            ];
      },
    });
  },
});
