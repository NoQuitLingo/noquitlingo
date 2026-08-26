import {
  createFixtureActivityScenario,
  navigateFixture,
  waitForFact,
} from "./journey-helpers.mjs";

const reviewPrimary = {
  sourceId: "web:podcast-review",
  domain: "review",
  activity: "reviewing_podcast",
};

export default createFixtureActivityScenario({
  name: "podcast-review-session",
  async run(journey) {
    await journey.step({
      id: "open-podcast-review-hub",
      label: "Open Podcast Review mode",
      intent:
        "Resolve a deterministic due Podcast Review item from Review Hub.",
      expect: {
        capture: "required",
        primary: {
          sourceId: "web:review-hub",
          domain: "review",
          activity: "choosing_review",
        },
        excludedCompanionSourceIds: ["web:product-journey"],
        coverageGapActive: false,
      },
      async action({ page }) {
        await navigateFixture(page, "/review?tab=podcast");
      },
      async waitUntil({ page, waitForPrimary }) {
        await page.waitForURL(
          (url) =>
            url.pathname === "/review" &&
            url.searchParams.get("tab") === "podcast",
        );
        await page
          .getByRole("link", { name: "Continue podcast review", exact: true })
          .waitFor();
        await waitForPrimary({
          sourceId: "web:review-hub",
          domain: "review",
          activity: "choosing_review",
        });
      },
    });

    await journey.step({
      id: "start-podcast-review",
      label: "Start Podcast Review session",
      intent:
        "Publish session start after the fixture content-review authority creates the session.",
      control: { role: "link", name: "Continue podcast review" },
      expect: {
        capture: "required",
        primary: reviewPrimary,
        factTypes: ["review.session_started.v1"],
        recentItemTypes: ["review.session_started.v1"],
        maxFactTypeCounts: { "review.session_started.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByRole("link", { name: "Continue podcast review", exact: true })
          .click();
      },
      async waitUntil({ page, waitForPrimary, readActivity }) {
        await page.waitForURL((url) => url.pathname === "/review/podcast/7301");
        await page
          .getByRole("button", { name: "Still unclear", exact: true })
          .waitFor();
        await waitForPrimary(reviewPrimary);
        await waitForFact(readActivity, "review.session_started.v1");
      },
    });

    await journey.step({
      id: "reveal-podcast-review-context",
      label: "Reveal the review sentence",
      intent: "Record the first hidden-to-visible transcript transition.",
      expect: {
        capture: "required",
        primary: reviewPrimary,
        factTypes: ["review.context_revealed.v1"],
        recentItemTypes: ["review.context_revealed.v1"],
        maxFactTypeCounts: { "review.context_revealed.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByRole("button", {
            name: /Context audio opens with a useful sentence\./,
          })
          .click();
      },
      async waitUntil({ readActivity }) {
        await waitForFact(readActivity, "review.context_revealed.v1");
      },
    });

    await journey.step({
      id: "mark-podcast-still-unclear",
      label: "Mark the segment still unclear",
      intent:
        "Record the response and replay only after the player accepts the applied seek.",
      control: { role: "button", name: "Still unclear" },
      expect: {
        capture: "required",
        primary: reviewPrimary,
        factTypes: ["review.response_recorded.v1", "media.segment_replayed.v1"],
        recentItemTypes: [
          "review.response_recorded.v1",
          "media.segment_replayed.v1",
        ],
        maxFactTypeCounts: {
          "review.response_recorded.v1": 1,
          "media.segment_replayed.v1": 1,
        },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByRole("button", { name: "Still unclear", exact: true })
          .click();
      },
      async waitUntil({ readActivity }) {
        await waitForFact(readActivity, "media.segment_replayed.v1");
      },
    });

    for (const [stepId, expectedProgress] of [
      ["advance-first-podcast-signal", "2 / 2"],
      ["advance-final-podcast-signal", null],
    ]) {
      await journey.step({
        id: stepId,
        label:
          expectedProgress === null
            ? "Finish the final Podcast signal"
            : "Advance to the next Podcast signal",
        intent: "Record the accepted response and resulting queue movement.",
        control: { role: "button", name: "Got it, next" },
        expect: {
          capture: "required",
          primary: reviewPrimary,
          factTypes: ["review.response_recorded.v1", "review.item_advanced.v1"],
          recentItemTypes: [
            "review.response_recorded.v1",
            "review.item_advanced.v1",
          ],
          maxFactTypeCounts: {
            "review.response_recorded.v1": 1,
            "review.item_advanced.v1": 1,
          },
          coverageGapActive: false,
        },
        async action({ page }) {
          await page
            .getByRole("button", { name: "Got it, next", exact: true })
            .click();
        },
        async waitUntil({ page, readActivity }) {
          await waitForFact(readActivity, "review.item_advanced.v1");
          if (expectedProgress) {
            await page.getByText(expectedProgress, { exact: true }).waitFor();
          } else {
            await page
              .getByRole("button", { name: "Complete Review", exact: true })
              .waitFor();
          }
        },
      });
    }

    await journey.step({
      id: "complete-podcast-review",
      label: "Complete Podcast Review",
      intent:
        "Publish terminal completion only after the fixture content-review authority accepts it.",
      control: { role: "button", name: "Complete Review" },
      expect: {
        capture: "required",
        factTypes: ["review.session_completed.v1"],
        recentItemTypes: ["review.session_completed.v1"],
        maxFactTypeCounts: { "review.session_completed.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByRole("button", { name: "Complete Review", exact: true })
          .click();
      },
      async waitUntil({ page, readActivity }) {
        await waitForFact(readActivity, "review.session_completed.v1");
        await page.waitForURL(
          (url) =>
            url.pathname === "/review" &&
            url.searchParams.get("tab") === "podcast",
        );
      },
    });
  },
});
