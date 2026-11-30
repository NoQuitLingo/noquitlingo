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
  name: "reading-contextual-lookup",
  async run(journey) {
    await journey.step({
      id: "open-reading-fixture",
      label: "Open deterministic Reading",
      intent: "Publish bounded article and visible sentence context.",
      expect: {
        capture: "required",
        primary: {
          ...readingPrimary,
          resourceId: currentActivityFixture.reading.sourceId,
        },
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
        await page
          .getByRole("heading", { name: currentActivityFixture.reading.title })
          .waitFor();
        await page.locator('[data-word="subtle"]').first().waitFor();
        await waitForPrimary(readingPrimary);
      },
    });

    await journey.step({
      id: "open-reading-lookup",
      label: "Open contextual lookup",
      intent:
        "Capture the selected term and sentence from a real Reading token.",
      expect: {
        capture: "required",
        primary: readingPrimary,
        factTypes: ["reading.lookup_opened.v1"],
        recentItemTypes: ["reading.lookup_opened.v1"],
        maxFactTypeCounts: { "reading.lookup_opened.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page.locator('[data-word="subtle"]').first().click();
      },
      async waitUntil({ page, readActivity }) {
        await page.getByRole("dialog", { name: "Lookup subtle" }).waitFor();
        await page.getByText("A short, deterministic explanation.").waitFor();
        await waitForFact(readActivity, "reading.lookup_opened.v1");
      },
    });

    await journey.step({
      id: "play-lookup-pronunciation",
      label: "Play lookup pronunciation",
      intent: "Record the explicit lookup-term pronunciation request.",
      control: { role: "button", name: "Play pronunciation" },
      expect: {
        capture: "required",
        primary: readingPrimary,
        factTypes: ["lookup.pronunciation_requested.v1"],
        recentItemTypes: ["lookup.pronunciation_requested.v1"],
        maxFactTypeCounts: { "lookup.pronunciation_requested.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page.getByTitle("Play pronunciation").click();
      },
      async waitUntil({ readActivity }) {
        await waitForFact(readActivity, "lookup.pronunciation_requested.v1");
      },
    });

    await journey.step({
      id: "select-related-lookup-term",
      label: "Select a related lookup term",
      intent:
        "Retain related-term provenance while starting the nested lookup.",
      control: { role: "button", name: "Look up nuanced" },
      expect: {
        capture: "required",
        primary: readingPrimary,
        factTypes: ["lookup.related_term_selected.v1"],
        recentItemTypes: ["lookup.related_term_selected.v1"],
        maxFactTypeCounts: { "lookup.related_term_selected.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByRole("button", { name: "Look up nuanced", exact: true })
          .click();
      },
      async waitUntil({ page, readActivity }) {
        await page.getByRole("dialog", { name: "Lookup nuanced" }).waitFor();
        await waitForFact(readActivity, "lookup.related_term_selected.v1");
      },
      assess({ analysis }) {
        const fact = analysis.observedFacts.find(
          (item) => item.type === "lookup.related_term_selected.v1",
        );
        return fact?.payload?.selectedTerm === "nuanced"
          ? []
          : [
              {
                code: "lookup_related_term_mismatch",
                detail: "Related-term Fact did not retain the selected term.",
                actual: fact?.payload?.selectedTerm ?? null,
                expected: "nuanced",
              },
            ];
      },
    });

    for (const [stepId, name, expectedSection] of [
      ["view-lookup-usages", /Usages \(/, "usages"],
      ["view-lookup-history", /History \(/, "history"],
    ]) {
      await journey.step({
        id: stepId,
        label: `View lookup ${expectedSection}`,
        intent: "Record only an actual inspector section transition.",
        expect: {
          capture: "required",
          primary: readingPrimary,
          factTypes: ["lookup.section_viewed.v1"],
          recentItemTypes: ["lookup.section_viewed.v1"],
          maxFactTypeCounts: { "lookup.section_viewed.v1": 1 },
          coverageGapActive: false,
        },
        async action({ page }) {
          await page.getByRole("button", { name }).click();
        },
        async waitUntil({ page, readActivity }) {
          await waitForFact(readActivity, "lookup.section_viewed.v1");
          await page
            .getByText(
              expectedSection === "usages" ? "Other Usages" : "Lookup History",
              { exact: true },
            )
            .waitFor();
        },
        assess({ analysis }) {
          const fact = analysis.observedFacts.find(
            (item) => item.type === "lookup.section_viewed.v1",
          );
          return fact?.payload?.section === expectedSection
            ? []
            : [
                {
                  code: "lookup_section_mismatch",
                  detail: "Lookup section Fact did not retain the applied tab.",
                  actual: fact?.payload?.section ?? null,
                  expected: expectedSection,
                },
              ];
        },
      });
    }

    await journey.step({
      id: "select-simple-explanation",
      label: "Select a simpler explanation",
      intent:
        "Record the style that was actually applied to the explanation request.",
      control: { role: "button", name: "Simplify" },
      expect: {
        capture: "required",
        primary: readingPrimary,
        factTypes: ["lookup.explanation_style_selected.v1"],
        recentItemTypes: ["lookup.explanation_style_selected.v1"],
        maxFactTypeCounts: { "lookup.explanation_style_selected.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByRole("button", { name: "Simplify", exact: true })
          .click();
      },
      async waitUntil({ page, readActivity }) {
        await waitForFact(readActivity, "lookup.explanation_style_selected.v1");
        await page.getByText("A short, deterministic explanation.").waitFor();
      },
    });

    await journey.step({
      id: "generate-lookup-visualization",
      label: "Generate lookup visualization",
      intent:
        "Distinguish the explicit visualization request from the successful terminal response.",
      control: { role: "button", name: "Generate Visualization" },
      expect: {
        capture: "required",
        primary: readingPrimary,
        factTypes: [
          "lookup.visualization_requested.v1",
          "lookup.visualization_completed.v1",
        ],
        recentItemTypes: [
          "lookup.visualization_requested.v1",
          "lookup.visualization_completed.v1",
        ],
        maxFactTypeCounts: {
          "lookup.visualization_requested.v1": 1,
          "lookup.visualization_completed.v1": 1,
        },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByRole("button", { name: "Generate Visualization", exact: true })
          .click();
      },
      async waitUntil({ page, readActivity }) {
        await waitForFact(readActivity, "lookup.visualization_completed.v1");
        await page.getByAltText("AI visualization for nuanced").waitFor();
      },
    });

    await journey.step({
      id: "submit-lookup-follow-up",
      label: "Submit a contextual follow-up",
      intent:
        "Capture content-free submit and completion Facts while the frozen question stays out of Current Activity.",
      control: { role: "button", name: "Send follow-up question" },
      expect: {
        capture: "required",
        primary: readingPrimary,
        factTypes: [
          "contextual_lookup.follow_up_submitted.v1",
          "contextual_lookup.follow_up_completed.v1",
        ],
        recentItemTypes: [
          "contextual_lookup.follow_up_submitted.v1",
          "contextual_lookup.follow_up_completed.v1",
        ],
        maxFactTypeCounts: {
          "contextual_lookup.follow_up_submitted.v1": 1,
          "contextual_lookup.follow_up_completed.v1": 1,
        },
        coverageGapActive: false,
      },
      async action({ page }) {
        const composer = page.getByLabel("Ask a follow-up question");
        await composer.fill("What tone does this fixture have?");
        await page.getByLabel("Send follow-up question").click();
      },
      async waitUntil({ readActivity }) {
        await waitForFact(
          readActivity,
          "contextual_lookup.follow_up_completed.v1",
        );
      },
      assess({ analysis, after }) {
        const serialized = JSON.stringify({
          facts: analysis.observedFacts,
          context: after.context,
        });
        return serialized.includes("What tone does this fixture have?")
          ? [
              {
                code: "lookup_question_leaked_to_activity",
                detail: "Follow-up question text leaked into Current Activity.",
                actual: "question text present",
                expected: "content-free follow-up metadata",
              },
            ]
          : [];
      },
    });

    await journey.step({
      id: "enroll-lookup-review",
      label: "Add lookup term to Review",
      intent:
        "Publish enrollment only after the fixture Review mutation is accepted.",
      control: { role: "button", name: "Add to Review" },
      expect: {
        capture: "required",
        primary: readingPrimary,
        factTypes: ["vocabulary.review_enrolled.v1"],
        recentItemTypes: ["vocabulary.review_enrolled.v1"],
        maxFactTypeCounts: { "vocabulary.review_enrolled.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByRole("button", { name: "Add to Review", exact: true })
          .click();
      },
      async waitUntil({ page, readActivity }) {
        await waitForFact(readActivity, "vocabulary.review_enrolled.v1");
        await page
          .getByRole("dialog", { name: "Lookup nuanced" })
          .getByRole("button", { name: "Mark Known", exact: true })
          .waitFor();
      },
    });

    await journey.step({
      id: "mark-lookup-known",
      label: "Mark lookup term known",
      intent:
        "Publish mastery change only after the fixture mutation is accepted.",
      control: { role: "button", name: "Mark Known" },
      expect: {
        capture: "required",
        primary: readingPrimary,
        factTypes: ["vocabulary.mastery_changed.v1"],
        recentItemTypes: ["vocabulary.mastery_changed.v1"],
        maxFactTypeCounts: { "vocabulary.mastery_changed.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByRole("button", { name: "Mark Known", exact: true })
          .click();
      },
      async waitUntil({ page, readActivity }) {
        await waitForFact(readActivity, "vocabulary.mastery_changed.v1");
        await page
          .getByRole("dialog", { name: "Lookup nuanced" })
          .getByRole("button", { name: "Add to Review", exact: true })
          .waitFor();
      },
    });
  },
});
