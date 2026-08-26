import {
  createFixtureActivityScenario,
  navigateFixture,
  waitForFact,
} from "./journey-helpers.mjs";

export default createFixtureActivityScenario({
  name: "article-review-session",
  async run(journey) {
    await journey.step({
      id: "open-article-review-hub",
      label: "Open Article Review mode",
      intent:
        "Resolve the deterministic due Article Review item from Review Hub.",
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
        await navigateFixture(page, "/review?tab=reading");
      },
      async waitUntil({ page, waitForPrimary }) {
        await page.waitForURL(
          (url) =>
            url.pathname === "/review" &&
            url.searchParams.get("tab") === "reading",
        );
        await page
          .getByRole("link", { name: "Continue article review", exact: true })
          .waitFor();
        await waitForPrimary({
          sourceId: "web:review-hub",
          domain: "review",
          activity: "choosing_review",
        });
      },
    });

    await journey.step({
      id: "start-article-review",
      label: "Start Article Review session",
      intent:
        "Confirm the Reading Review authority before publishing the active review session.",
      control: { role: "link", name: "Continue article review" },
      expect: {
        capture: "required",
        primary: {
          sourceId: "web:reading-mode",
          domain: "reading",
          activity: "reading",
        },
        factTypes: ["review.session_started.v1"],
        recentItemTypes: ["review.session_started.v1"],
        maxFactTypeCounts: { "review.session_started.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByRole("link", { name: "Continue article review", exact: true })
          .click();
      },
      async waitUntil({ page, waitForPrimary, readActivity }) {
        await page.waitForURL(
          (url) =>
            url.pathname === "/reading" &&
            url.searchParams.get("review_mode") === "content_review",
        );
        await page.getByText(/Review session #8201 is active/).waitFor();
        await waitForPrimary({
          sourceId: "web:reading-mode",
          domain: "reading",
          activity: "reading",
        });
        await waitForFact(readActivity, "review.session_started.v1");
      },
    });

    await journey.step({
      id: "complete-article-review",
      label: "Complete Article Review session",
      intent:
        "Publish terminal completion only after the fixture review authority accepts it.",
      control: { role: "button", name: "Complete & Next" },
      expect: {
        capture: "required",
        factTypes: ["review.session_completed.v1"],
        recentItemTypes: ["review.session_completed.v1"],
        maxFactTypeCounts: { "review.session_completed.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByRole("button", { name: "Complete & Next", exact: true })
          .click();
      },
      async waitUntil({ page, readActivity }) {
        await waitForFact(readActivity, "review.session_completed.v1");
        await page.waitForURL(
          (url) =>
            url.pathname === "/review" &&
            url.searchParams.get("tab") === "reading",
        );
      },
    });
  },
});
