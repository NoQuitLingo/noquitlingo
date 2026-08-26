import {
  createFixtureActivityScenario,
  navigateFixture,
  waitForFact,
} from "./journey-helpers.mjs";

const reviewPrimary = {
  sourceId: "web:sentence-review",
  domain: "review",
  activity: "reviewing",
};

export default createFixtureActivityScenario({
  name: "sentence-review-exit",
  async run(journey) {
    await journey.step({
      id: "start-exitable-sentence-review",
      label: "Start unfinished Sentence Review",
      intent: "Create one isolated unfinished Review session.",
      expect: {
        capture: "required",
        primary: reviewPrimary,
        factTypes: ["review.session_started.v1"],
        recentItemTypes: ["review.session_started.v1"],
        maxFactTypeCounts: { "review.session_started.v1": 1 },
        excludedCompanionSourceIds: ["web:product-journey"],
        coverageGapActive: false,
      },
      async action({ page }) {
        await navigateFixture(page, "/review/sentences");
      },
      async waitUntil({ page, waitForPrimary, readActivity }) {
        await page
          .getByRole("button", { name: "Forgot", exact: true })
          .waitFor();
        await waitForPrimary(reviewPrimary);
        await waitForFact(readActivity, "review.session_started.v1");
      },
    });

    await journey.step({
      id: "exit-unfinished-sentence-review",
      label: "Exit unfinished Sentence Review",
      intent: "Publish a single terminal exit and no false completion.",
      expect: {
        capture: "required",
        primary: {
          sourceId: "web:review-hub",
          domain: "review",
          activity: "choosing_review",
        },
        factTypes: ["review.session_exited.v1"],
        recentItemTypes: ["review.session_exited.v1"],
        maxFactTypeCounts: { "review.session_exited.v1": 1 },
        forbiddenFactTypes: ["review.session_completed.v1"],
        coverageGapActive: false,
      },
      async action({ page }) {
        await navigateFixture(page, "/review");
      },
      async waitUntil({ page, waitForPrimary, readActivity }) {
        await page
          .getByRole("link", {
            name: "Continue sentence review",
            exact: true,
          })
          .waitFor();
        await waitForPrimary({
          sourceId: "web:review-hub",
          domain: "review",
          activity: "choosing_review",
        });
        await waitForFact(readActivity, "review.session_exited.v1");
      },
    });
  },
});
