import { currentActivityFixture } from "./current-activity-fixtures.mjs";
import {
  createFixtureActivityScenario,
  navigateFixture,
  waitForFact,
} from "./journey-helpers.mjs";

export default createFixtureActivityScenario({
  name: "comic-library-lookup",
  async run(journey) {
    await journey.step({
      id: "open-comic-library",
      label: "Open deterministic Comic library",
      intent: "Load a safe local visual-reading catalog.",
      expect: {
        capture: "required",
        primary: {
          sourceId: "web:comic-library",
          domain: "comic",
          activity: "browsing",
        },
        excludedCompanionSourceIds: ["web:product-journey"],
        coverageGapActive: false,
      },
      async action({ page }) {
        await navigateFixture(page, "/comic");
      },
      async waitUntil({ page, waitForPrimary }) {
        await page
          .getByRole("button", {
            name: new RegExp(currentActivityFixture.comic.title),
          })
          .waitFor();
        await waitForPrimary({
          sourceId: "web:comic-library",
          domain: "comic",
          activity: "browsing",
        });
      },
    });

    await journey.step({
      id: "open-comic-library-item",
      label: "Open Comic library item",
      intent:
        "Publish item-open only when real navigation to the reader occurs.",
      expect: {
        capture: "required",
        primary: {
          sourceId: "web:comic-reader",
          domain: "comic",
          activity: "reading_visual_content",
          resourceId: currentActivityFixture.comic.sourceId,
        },
        factTypes: ["library.item_opened.v1"],
        recentItemTypes: ["library.item_opened.v1"],
        maxFactTypeCounts: { "library.item_opened.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByRole("button", {
            name: new RegExp(currentActivityFixture.comic.title),
          })
          .click();
      },
      async waitUntil({ page, waitForPrimary, readActivity }) {
        await page.waitForURL(
          (url) => url.pathname === `/comic/${currentActivityFixture.comic.id}`,
        );
        await page
          .getByRole("button", { name: /OCR (On|Scan)/, exact: true })
          .waitFor();
        await waitForPrimary({
          sourceId: "web:comic-reader",
          domain: "comic",
          activity: "reading_visual_content",
        });
        await waitForFact(readActivity, "library.item_opened.v1");
      },
    });

    await journey.step({
      id: "open-comic-ocr-region",
      label: "Open bounded Comic OCR region",
      intent: "Expose only the authoritative OCR region as a token chooser.",
      expect: {
        capture: "none",
        primary: {
          sourceId: "web:comic-reader",
          domain: "comic",
          activity: "reading_visual_content",
        },
        coverageGapActive: false,
      },
      async action({ page }) {
        const region = page.getByRole("button", {
          name: "OCR region Context clues matter",
          exact: true,
        });
        if (!(await region.isVisible().catch(() => false))) {
          const ocrControl = page.getByRole("button", {
            name: /OCR (Scan|Off)/,
            exact: true,
          });
          if (await ocrControl.isVisible().catch(() => false)) {
            await ocrControl.click();
          }
        }
        await region.click();
      },
      async waitUntil({ page, waitForPrimary }) {
        await page.getByTestId("comic-ocr-text-panel").waitFor();
        await page
          .getByRole("button", { name: "Context", exact: true })
          .waitFor();
        await waitForPrimary({
          sourceId: "web:comic-reader",
          domain: "comic",
          activity: "reading_visual_content",
        });
      },
    });

    await journey.step({
      id: "open-comic-ocr-lookup",
      label: "Open Comic OCR lookup",
      intent: "Capture the selected OCR token, page, and bounded region only.",
      control: { role: "button", name: "Context" },
      expect: {
        capture: "required",
        primary: {
          sourceId: "web:comic-reader",
          domain: "comic",
          activity: "reading_visual_content",
        },
        factTypes: ["comic.lookup_opened.v1"],
        recentItemTypes: ["comic.lookup_opened.v1"],
        maxFactTypeCounts: { "comic.lookup_opened.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByTestId("comic-ocr-text-panel")
          .getByRole("button", { name: "Context", exact: true })
          .click();
      },
      async waitUntil({ page, readActivity }) {
        await page.getByRole("dialog", { name: "Lookup Context" }).waitFor();
        await waitForFact(readActivity, "comic.lookup_opened.v1");
      },
    });
  },
});
