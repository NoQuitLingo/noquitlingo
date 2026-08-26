import { currentActivityFixture } from "./current-activity-fixtures.mjs";
import {
  createFixtureActivityScenario,
  navigateFixture,
  waitForFact,
} from "./journey-helpers.mjs";

const pdfPrimary = {
  sourceId: "web:pdf-reader",
  domain: "pdf",
  activity: "reading_visual_content",
};

export default createFixtureActivityScenario({
  name: "pdf-lookup",
  async run(journey) {
    await journey.step({
      id: "open-mobile-pdf-reader-fixture",
      label: "Open deterministic mobile PDF reader",
      intent:
        "Verify the mobile-layout PDF route publishes bounded visual state.",
      expect: {
        capture: "required",
        primary: {
          sourceId: "web:mobile-pdf-reader",
          domain: "pdf",
          activity: "reading_pdf",
          resourceId: currentActivityFixture.pdf.sourceId,
        },
        excludedCompanionSourceIds: ["web:product-journey"],
        coverageGapActive: false,
      },
      async action({ page }) {
        await navigateFixture(
          page,
          `/mobile-pdf/${currentActivityFixture.pdf.id}`,
        );
      },
      async waitUntil({ page, waitForPrimary }) {
        await page.waitForURL(
          (url) =>
            url.pathname === `/mobile-pdf/${currentActivityFixture.pdf.id}`,
        );
        const expected = {
          sourceId: "web:mobile-pdf-reader",
          domain: "pdf",
          activity: "reading_pdf",
        };
        await waitForPrimary(expected);
        await page.waitForTimeout(500);
        await waitForPrimary(expected);
      },
    });

    await journey.step({
      id: "open-pdf-reader-fixture",
      label: "Open deterministic PDF reader",
      intent: "Publish one bounded visual page and its text layer.",
      expect: {
        capture: "required",
        primary: {
          ...pdfPrimary,
          resourceId: currentActivityFixture.pdf.sourceId,
        },
        excludedCompanionSourceIds: ["web:product-journey"],
        coverageGapActive: false,
      },
      async action({ page }) {
        await navigateFixture(page, `/pdf/${currentActivityFixture.pdf.id}`);
      },
      async waitUntil({ page, waitForPrimary }) {
        await page
          .getByRole("heading", { name: currentActivityFixture.pdf.title })
          .waitFor();
        await page
          .getByRole("button", { name: "Context", exact: true })
          .waitFor({ timeout: 15_000 });
        await waitForPrimary(pdfPrimary);
      },
    });

    await journey.step({
      id: "open-pdf-text-lookup",
      label: "Open PDF text lookup",
      intent: "Capture only the selected text token and bounded page context.",
      control: { role: "button", name: "Context" },
      expect: {
        capture: "required",
        primary: pdfPrimary,
        factTypes: ["pdf.lookup_opened.v1"],
        recentItemTypes: ["pdf.lookup_opened.v1"],
        maxFactTypeCounts: { "pdf.lookup_opened.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByRole("button", { name: "Context", exact: true })
          .click();
      },
      async waitUntil({ page, readActivity }) {
        await page.getByRole("dialog", { name: "Lookup Context" }).waitFor();
        await waitForFact(readActivity, "pdf.lookup_opened.v1");
      },
    });
  },
});
