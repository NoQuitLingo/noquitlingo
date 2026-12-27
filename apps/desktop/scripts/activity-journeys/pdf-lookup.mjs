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

async function selectFirstPdfText(page) {
  const textSpan = page.locator(".noquitlingo-pdf-text-layer span").first();
  await textSpan.waitFor();
  await textSpan.evaluate((span) => {
    const textNode = Array.from(span.childNodes).find(
      (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
    );
    if (!textNode) throw new Error("Fixture PDF text node is unavailable.");
    const range = document.createRange();
    range.selectNodeContents(textNode);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    const rect = span.getBoundingClientRect();
    span.dispatchEvent(
      new MouseEvent("mouseup", {
        bubbles: true,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
      }),
    );
  });
  await page.getByRole("toolbar", { name: "PDF selection actions" }).waitFor();
}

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
          .locator(".noquitlingo-pdf-text-layer span")
          .first()
          .waitFor({ timeout: 15_000 });
        await waitForPrimary(pdfPrimary);
        await page.waitForTimeout(500);
        await waitForPrimary(pdfPrimary);
      },
    });

    await journey.step({
      id: "select-pdf-text-for-lookup",
      label: "Select deterministic PDF text",
      intent: "Prepare a bounded PDF selection for an accepted action.",
      expect: {
        capture: "required",
        primary: pdfPrimary,
        coverageGapActive: false,
      },
      async action({ page }) {
        await selectFirstPdfText(page);
      },
      async waitUntil({ page, waitForPrimary }) {
        await page
          .getByRole("button", { name: "Lookup", exact: true })
          .waitFor();
        await waitForPrimary(pdfPrimary);
      },
    });

    await journey.step({
      id: "open-pdf-text-lookup",
      label: "Open PDF text lookup",
      intent: "Capture only the selected text token and bounded page context.",
      control: { role: "button", name: "Lookup" },
      expect: {
        capture: "required",
        primary: pdfPrimary,
        factTypes: ["pdf.lookup_opened.v1"],
        recentItemTypes: ["pdf.lookup_opened.v1"],
        maxFactTypeCounts: { "pdf.lookup_opened.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page.getByRole("button", { name: "Lookup", exact: true }).click();
      },
      async waitUntil({ page, readActivity }) {
        await page.getByRole("dialog", { name: "Lookup Context" }).waitFor();
        await waitForFact(readActivity, "pdf.lookup_opened.v1");
      },
    });

    await journey.step({
      id: "select-pdf-text-for-highlight",
      label: "Select PDF text for Highlight",
      intent: "Prepare a bounded selection for an accepted action.",
      expect: {
        capture: "required",
        primary: pdfPrimary,
        coverageGapActive: false,
      },
      async action({ page }) {
        await page.keyboard.press("Escape");
        await selectFirstPdfText(page);
      },
      async waitUntil({ page, waitForPrimary }) {
        await page
          .getByRole("button", { name: "Highlight Yellow", exact: true })
          .waitFor();
        await waitForPrimary(pdfPrimary);
      },
    });

    await journey.step({
      id: "create-pdf-highlight",
      label: "Create persisted PDF highlight",
      intent:
        "Publish creation only after the annotation response is accepted.",
      control: { role: "button", name: "Highlight Yellow" },
      expect: {
        capture: "required",
        primary: pdfPrimary,
        factTypes: ["pdf.highlight_created.v1"],
        recentItemTypes: ["pdf.highlight_created.v1"],
        maxFactTypeCounts: { "pdf.highlight_created.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByRole("button", { name: "Highlight Yellow", exact: true })
          .click();
      },
      async waitUntil({ page, readActivity }) {
        await page
          .getByRole("toolbar", { name: "PDF selection actions" })
          .waitFor({ state: "detached" });
        await waitForFact(readActivity, "pdf.highlight_created.v1");
      },
    });

    await journey.step({
      id: "open-pdf-highlight-actions",
      label: "Open PDF Highlight actions",
      intent:
        "Expose the persisted Highlight controls without claiming deletion.",
      expect: {
        capture: "none",
        primary: pdfPrimary,
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByRole("button", { name: "Highlights", exact: true })
          .click();
      },
      async waitUntil({ page, waitForPrimary }) {
        await page
          .getByRole("button", { name: "Delete highlight 1", exact: true })
          .waitFor();
        await waitForPrimary(pdfPrimary);
      },
    });

    await journey.step({
      id: "remove-pdf-highlight",
      label: "Remove persisted PDF highlight",
      intent: "Publish removal only after the accepted annotation deletion.",
      control: { role: "button", name: "Delete highlight 1" },
      allowDestructive: true,
      expect: {
        capture: "required",
        primary: pdfPrimary,
        factTypes: ["pdf.highlight_removed.v1"],
        recentItemTypes: ["pdf.highlight_removed.v1"],
        maxFactTypeCounts: { "pdf.highlight_removed.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByRole("button", { name: "Delete highlight 1", exact: true })
          .click();
        await page
          .getByRole("button", {
            name: "Confirm delete highlight 1",
            exact: true,
          })
          .click();
      },
      async waitUntil({ readActivity }) {
        await waitForFact(readActivity, "pdf.highlight_removed.v1");
      },
    });
  },
});
