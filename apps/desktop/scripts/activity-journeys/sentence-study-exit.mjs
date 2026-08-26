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
  name: "sentence-study-exit",
  async run(journey) {
    await journey.step({
      id: "start-exitable-sentence-study",
      label: "Start unfinished Sentence Study",
      intent:
        "Create an isolated unfinished session for the manual-exit branch.",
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
          )}`,
        );
      },
      async waitUntil({ page, waitForPrimary, readActivity }) {
        await page.getByText("1 / 3", { exact: true }).waitFor();
        await page.getByRole("button", { name: "Exit", exact: true }).waitFor();
        await waitForPrimary(studyPrimary);
        await waitForFact(readActivity, "sentence_study.session_started.v1");
      },
    });

    await journey.step({
      id: "exit-unfinished-sentence-study",
      label: "Exit unfinished Sentence Study",
      intent:
        "Publish one terminal exit without fabricating session completion.",
      control: { role: "button", name: "Exit" },
      allowDestructive: true,
      expect: {
        capture: "required",
        factTypes: ["sentence_study.session_exited.v1"],
        recentItemTypes: ["sentence_study.session_exited.v1"],
        maxFactTypeCounts: { "sentence_study.session_exited.v1": 1 },
        forbiddenFactTypes: ["sentence_study.session_completed.v1"],
        coverageGapActive: false,
      },
      async action({ page }) {
        await page.getByRole("button", { name: "Exit", exact: true }).click();
      },
      async waitUntil({ page, readActivity }) {
        await page
          .getByRole("button", { name: "Exit", exact: true })
          .waitFor({ state: "detached" });
        await waitForFact(readActivity, "sentence_study.session_exited.v1");
      },
    });
  },
});
