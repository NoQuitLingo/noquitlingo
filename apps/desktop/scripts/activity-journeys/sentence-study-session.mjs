import { currentActivityFixture } from "./current-activity-fixtures.mjs";
import {
  createFixtureActivityScenario,
  navigateFixture,
  waitForFact,
} from "./journey-helpers.mjs";

const studyPrimary = {
  sourceId: "web:sentence-study",
  domain: "sentence_study",
  activity: "studying_sentence",
};

export default createFixtureActivityScenario({
  name: "sentence-study-session",
  async run(journey) {
    await journey.step({
      id: "start-sentence-study-fixture",
      label: "Start deterministic Sentence Study",
      intent:
        "Resume at sentence 2 so context, undo, help, and completion are reachable.",
      expect: {
        capture: "required",
        primary: studyPrimary,
        factTypes: ["sentence_study.session_started.v1"],
        recentItemTypes: ["sentence_study.session_started.v1"],
        maxFactTypeCounts: { "sentence_study.session_started.v1": 1 },
        excludedCompanionSourceIds: ["web:product-journey"],
        coverageGapActive: false,
      },
      async action({ page }) {
        await navigateFixture(
          page,
          `/sentence-study?source_id=${encodeURIComponent(
            currentActivityFixture.reading.sourceId,
          )}&sentence=1`,
        );
      },
      async waitUntil({ page, waitForPrimary, readActivity }) {
        await page.getByText("2 / 3", { exact: true }).waitFor();
        await page
          .getByRole("button", { name: "Got it", exact: true })
          .waitFor();
        await waitForPrimary(studyPrimary);
        await waitForFact(readActivity, "sentence_study.session_started.v1");
      },
    });

    await journey.step({
      id: "open-sentence-study-lookup",
      label: "Open lookup from Sentence Study",
      intent: "Capture the selected term against the active study sentence.",
      expect: {
        capture: "required",
        primary: studyPrimary,
        factTypes: ["sentence_study.lookup_opened.v1"],
        recentItemTypes: ["sentence_study.lookup_opened.v1"],
        maxFactTypeCounts: { "sentence_study.lookup_opened.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page.locator('[data-word="context"]').first().click();
      },
      async waitUntil({ page, readActivity }) {
        await page.getByRole("dialog", { name: "Lookup context" }).waitFor();
        await waitForFact(readActivity, "sentence_study.lookup_opened.v1");
      },
    });

    await journey.step({
      id: "close-sentence-study-lookup",
      label: "Close Sentence Study lookup",
      intent:
        "Return to the study session without fabricating a semantic action.",
      expect: {
        capture: "required",
        primary: studyPrimary,
        forbiddenFactTypes: ["sentence_study.lookup_closed.v1"],
        coverageGapActive: false,
      },
      async action({ page }) {
        await page.keyboard.press("Escape");
      },
      async waitUntil({ page }) {
        await page.getByRole("dialog", { name: "Lookup context" }).waitFor({
          state: "detached",
        });
      },
    });

    await journey.step({
      id: "reveal-sentence-study-context",
      label: "Reveal previous sentence context",
      intent: "Capture only the hidden-to-visible context transition.",
      control: { role: "button", name: "Context" },
      expect: {
        capture: "required",
        primary: studyPrimary,
        factTypes: ["sentence_study.context_revealed.v1"],
        recentItemTypes: ["sentence_study.context_revealed.v1"],
        maxFactTypeCounts: { "sentence_study.context_revealed.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByRole("button", { name: "Context", exact: true })
          .click();
      },
      async waitUntil({ page, readActivity }) {
        await page.getByText("Previous sentence", { exact: true }).waitFor();
        await waitForFact(readActivity, "sentence_study.context_revealed.v1");
      },
    });

    await journey.step({
      id: "advance-clear-study-sentence",
      label: "Advance an understood sentence",
      intent: "Record the accepted response and resulting item transition.",
      control: { role: "button", name: "Got it" },
      expect: {
        capture: "required",
        primary: studyPrimary,
        factTypes: [
          "sentence_study.response_recorded.v1",
          "sentence_study.item_advanced.v1",
        ],
        recentItemTypes: [
          "sentence_study.response_recorded.v1",
          "sentence_study.item_advanced.v1",
        ],
        maxFactTypeCounts: {
          "sentence_study.response_recorded.v1": 1,
          "sentence_study.item_advanced.v1": 1,
        },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page.getByRole("button", { name: "Got it", exact: true }).click();
      },
      async waitUntil({ page, readActivity }) {
        await page.getByText("3 / 3", { exact: true }).waitFor();
        await waitForFact(readActivity, "sentence_study.item_advanced.v1");
      },
    });

    await journey.step({
      id: "undo-sentence-study-advance",
      label: "Undo Sentence Study advance",
      intent:
        "Record the actual destination when revisiting the previous item.",
      control: { role: "button", name: "Undo" },
      expect: {
        capture: "required",
        primary: studyPrimary,
        factTypes: ["sentence_study.item_revisited.v1"],
        recentItemTypes: ["sentence_study.item_revisited.v1"],
        maxFactTypeCounts: { "sentence_study.item_revisited.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page.getByRole("button", { name: "Undo", exact: true }).click();
      },
      async waitUntil({ page, readActivity }) {
        await page.getByText("2 / 3", { exact: true }).waitFor();
        await waitForFact(readActivity, "sentence_study.item_revisited.v1");
      },
    });

    await journey.step({
      id: "request-sentence-study-help",
      label: "Open Sentence Study help",
      intent: "Record a help request without recording an answer or advancing.",
      control: { role: "button", name: "Don’t get it" },
      expect: {
        capture: "required",
        primary: studyPrimary,
        factTypes: ["sentence_study.assistance_requested.v1"],
        recentItemTypes: ["sentence_study.assistance_requested.v1"],
        maxFactTypeCounts: { "sentence_study.assistance_requested.v1": 1 },
        forbiddenFactTypes: [
          "sentence_study.response_recorded.v1",
          "sentence_study.item_advanced.v1",
        ],
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByRole("button", { name: "Don’t get it", exact: true })
          .click();
      },
      async waitUntil({ page, readActivity }) {
        const help = page.getByRole("dialog", { name: "Sentence help" });
        await help.getByText("A short, deterministic explanation.").waitFor();
        await waitForFact(
          readActivity,
          "sentence_study.assistance_requested.v1",
        );
      },
    });

    await journey.step({
      id: "deepen-sentence-study-help",
      label: "Switch to Deep dive",
      intent: "Capture the requested mode without fabricating another answer.",
      control: { role: "button", name: "Deep dive" },
      expect: {
        capture: "required",
        primary: studyPrimary,
        factTypes: ["sentence_study.assistance_requested.v1"],
        recentItemTypes: ["sentence_study.assistance_requested.v1"],
        maxFactTypeCounts: { "sentence_study.assistance_requested.v1": 1 },
        forbiddenFactTypes: [
          "sentence_study.response_recorded.v1",
          "sentence_study.item_advanced.v1",
        ],
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByRole("dialog", { name: "Sentence help" })
          .getByRole("button", { name: "Deep dive" })
          .click();
      },
      async waitUntil({ page, readActivity }) {
        const help = page.getByRole("dialog", { name: "Sentence help" });
        await help.getByText("A short, deterministic explanation.").waitFor();
        await help
          .getByRole("button", { name: "Deep dive" })
          .waitFor({ state: "detached" });
        await waitForFact(
          readActivity,
          "sentence_study.assistance_requested.v1",
        );
      },
    });

    await journey.step({
      id: "accept-sentence-study-help",
      label: "Advance after using help",
      intent: "Advance only after the assisted response is recorded.",
      control: { role: "button", name: "Got it" },
      expect: {
        capture: "required",
        primary: studyPrimary,
        factTypes: [
          "sentence_study.response_recorded.v1",
          "sentence_study.item_advanced.v1",
        ],
        recentItemTypes: [
          "sentence_study.response_recorded.v1",
          "sentence_study.item_advanced.v1",
        ],
        maxFactTypeCounts: {
          "sentence_study.response_recorded.v1": 1,
          "sentence_study.item_advanced.v1": 1,
        },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByRole("dialog", { name: "Sentence help" })
          .getByRole("button", { name: "Close", exact: true })
          .click();
        await page.getByRole("button", { name: "Got it", exact: true }).click();
      },
      async waitUntil({ page, readActivity }) {
        await page.getByText("3 / 3", { exact: true }).waitFor();
        await page
          .getByRole("button", { name: "Got it", exact: true })
          .waitFor();
        await waitForFact(readActivity, "sentence_study.item_advanced.v1");
      },
    });

    await journey.step({
      id: "complete-sentence-study-session",
      label: "Complete Sentence Study session",
      intent:
        "Publish completion exactly once after the final accepted response.",
      control: { role: "button", name: "Got it" },
      expect: {
        capture: "required",
        factTypes: [
          "sentence_study.response_recorded.v1",
          "sentence_study.item_advanced.v1",
          "sentence_study.session_completed.v1",
        ],
        recentItemTypes: [
          "sentence_study.response_recorded.v1",
          "sentence_study.item_advanced.v1",
          "sentence_study.session_completed.v1",
        ],
        maxFactTypeCounts: {
          "sentence_study.response_recorded.v1": 1,
          "sentence_study.item_advanced.v1": 1,
          "sentence_study.session_completed.v1": 1,
        },
        forbiddenFactTypes: ["sentence_study.session_exited.v1"],
        coverageGapActive: false,
      },
      async action({ page }) {
        await page.getByRole("button", { name: "Got it", exact: true }).click();
      },
      async waitUntil({ page, readActivity }) {
        await page
          .getByRole("heading", { name: currentActivityFixture.reading.title })
          .waitFor();
        await waitForFact(readActivity, "sentence_study.session_completed.v1");
      },
    });
  },
});
