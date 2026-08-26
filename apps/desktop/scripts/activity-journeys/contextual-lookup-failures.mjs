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
  name: "contextual-lookup-failures",
  async run(journey) {
    await journey.step({
      id: "open-failing-lookup-fixture",
      label: "Open lookup failure fixture",
      intent:
        "Create an isolated inspector before overriding only terminal providers.",
      expect: {
        capture: "required",
        primary: readingPrimary,
        factTypes: ["reading.lookup_opened.v1"],
        recentItemTypes: ["reading.lookup_opened.v1"],
        maxFactTypeCounts: { "reading.lookup_opened.v1": 1 },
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
        await page.locator('[data-word="subtle"]').first().click();
      },
      async waitUntil({ page, waitForPrimary, readActivity }) {
        await page.getByRole("dialog", { name: "Lookup subtle" }).waitFor();
        await page
          .getByRole("button", { name: "Generate Visualization", exact: true })
          .waitFor();
        await waitForPrimary(readingPrimary);
        await waitForFact(readActivity, "reading.lookup_opened.v1");
      },
    });

    await journey.step({
      id: "fail-lookup-visualization",
      label: "Fail lookup visualization safely",
      intent: "Keep provider text out of the bounded diagnostic Fact.",
      control: { role: "button", name: "Generate Visualization" },
      expect: {
        capture: "required",
        primary: readingPrimary,
        factTypes: [
          "lookup.visualization_requested.v1",
          "lookup.visualization_failed.v1",
        ],
        recentItemTypes: ["lookup.visualization_requested.v1"],
        forbiddenRecentItemTypes: ["lookup.visualization_failed.v1"],
        maxFactTypeCounts: {
          "lookup.visualization_requested.v1": 1,
          "lookup.visualization_failed.v1": 1,
        },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page.route("**/api/generated-images/generate", async (route) => {
          await route.fulfill({
            status: 503,
            json: { detail: "SECRET_PROVIDER_VISUAL_FAILURE" },
          });
        });
        await page
          .getByRole("button", { name: "Generate Visualization", exact: true })
          .click();
      },
      async waitUntil({ readActivity }) {
        await waitForFact(readActivity, "lookup.visualization_failed.v1");
      },
      assess({ analysis, after }) {
        const fact = analysis.observedFacts.find(
          (item) => item.type === "lookup.visualization_failed.v1",
        );
        const serialized = JSON.stringify({ fact, context: after.context });
        return fact?.payload?.errorCode === "request_failed" &&
          !serialized.includes("SECRET_PROVIDER_VISUAL_FAILURE")
          ? []
          : [
              {
                code: "lookup_visualization_failure_privacy_mismatch",
                detail:
                  "Visualization failure leaked provider text or lost its stable code.",
                actual: fact?.payload ?? null,
                expected: { errorCode: "request_failed" },
              },
            ];
      },
    });

    await journey.step({
      id: "fail-contextual-follow-up",
      label: "Fail contextual follow-up safely",
      intent:
        "Capture content-free submit and failure metadata without question or backend text.",
      control: { role: "button", name: "Send follow-up question" },
      expect: {
        capture: "required",
        primary: readingPrimary,
        factTypes: [
          "contextual_lookup.follow_up_submitted.v1",
          "contextual_lookup.follow_up_failed.v1",
        ],
        recentItemTypes: ["contextual_lookup.follow_up_submitted.v1"],
        forbiddenRecentItemTypes: ["contextual_lookup.follow_up_failed.v1"],
        maxFactTypeCounts: {
          "contextual_lookup.follow_up_submitted.v1": 1,
          "contextual_lookup.follow_up_failed.v1": 1,
        },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page.route(
          "**/api/contextual-lookup/follow-up",
          async (route) => {
            await route.fulfill({
              status: 503,
              json: { detail: "SECRET_PROVIDER_FOLLOW_UP_FAILURE" },
            });
          },
        );
        await page
          .getByLabel("Ask a follow-up question")
          .fill("SECRET_FIXTURE_QUESTION");
        await page.getByLabel("Send follow-up question").click();
      },
      async waitUntil({ readActivity }) {
        await waitForFact(
          readActivity,
          "contextual_lookup.follow_up_failed.v1",
        );
      },
      assess({ analysis, after }) {
        const fact = analysis.observedFacts.find(
          (item) => item.type === "contextual_lookup.follow_up_failed.v1",
        );
        const serialized = JSON.stringify({ fact, context: after.context });
        return fact?.payload?.errorCode === "upstream_error" &&
          !serialized.includes("SECRET_FIXTURE_QUESTION") &&
          !serialized.includes("SECRET_PROVIDER_FOLLOW_UP_FAILURE")
          ? []
          : [
              {
                code: "contextual_follow_up_failure_privacy_mismatch",
                detail:
                  "Follow-up failure leaked content or lost its stable error code.",
                actual: fact?.payload ?? null,
                expected: { errorCode: "upstream_error" },
              },
            ];
      },
    });
  },
});
