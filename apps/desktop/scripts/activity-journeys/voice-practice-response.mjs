import {
  createFixtureActivityScenario,
  navigateFixture,
  waitForFact,
} from "./journey-helpers.mjs";

const voicePrimary = {
  sourceId: "web:voice-practice",
  domain: "voice",
  activity: "practicing",
};

export default createFixtureActivityScenario({
  name: "voice-practice-response",
  async run(journey) {
    await journey.step({
      id: "open-voice-practice",
      label: "Open Voice Practice",
      intent:
        "Publish the ready Voice Practice surface without inventing a response.",
      expect: {
        capture: "required",
        primary: voicePrimary,
        excludedCompanionSourceIds: ["web:product-journey"],
        forbiddenFactTypes: ["voice.practice_response_recorded.v1"],
        coverageGapActive: false,
      },
      async action({ page }) {
        await navigateFixture(page, "/voice");
      },
      async waitUntil({ page, waitForPrimary }) {
        await page
          .getByRole("button", { name: "START SESSION", exact: true })
          .waitFor();
        await waitForPrimary(voicePrimary);
      },
    });

    await journey.step({
      id: "start-voice-practice-session",
      label: "Start Voice Practice session",
      intent:
        "Load deterministic practice content while keeping response Facts absent.",
      control: { role: "button", name: "START SESSION" },
      expect: {
        capture: "required",
        primary: voicePrimary,
        forbiddenFactTypes: ["voice.practice_response_recorded.v1"],
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByRole("button", { name: "START SESSION", exact: true })
          .click();
      },
      async waitUntil({ page, waitForPrimary }) {
        await page.getByRole("button", { name: "HUH?", exact: true }).waitFor();
        await waitForPrimary(voicePrimary);
      },
    });

    await journey.step({
      id: "request-voice-practice-help",
      label: "Request Voice Practice explanation",
      intent:
        "Publish the response only after the Voice Practice API accepts it.",
      control: { role: "button", name: "HUH?" },
      expect: {
        capture: "required",
        primary: voicePrimary,
        factTypes: ["voice.practice_response_recorded.v1"],
        recentItemTypes: ["voice.practice_response_recorded.v1"],
        maxFactTypeCounts: { "voice.practice_response_recorded.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page.getByRole("button", { name: "HUH?", exact: true }).click();
      },
      async waitUntil({ page, readActivity }) {
        await page.getByText("explain_en", { exact: true }).waitFor();
        await waitForFact(readActivity, "voice.practice_response_recorded.v1");
      },
      assess({ analysis }) {
        const fact = analysis.observedFacts.find(
          (item) => item.type === "voice.practice_response_recorded.v1",
        );
        return fact?.payload?.intention === "huh"
          ? []
          : [
              {
                code: "voice_response_intention_mismatch",
                detail:
                  "Voice response Fact did not retain the accepted help intention.",
                actual: fact?.payload?.intention ?? null,
                expected: "huh",
              },
            ];
      },
    });

    await journey.step({
      id: "continue-voice-practice",
      label: "Continue Voice Practice",
      intent: "Capture a distinct accepted continue response.",
      control: { role: "button", name: "GOT IT" },
      expect: {
        capture: "required",
        primary: voicePrimary,
        factTypes: ["voice.practice_response_recorded.v1"],
        recentItemTypes: ["voice.practice_response_recorded.v1"],
        maxFactTypeCounts: { "voice.practice_response_recorded.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page.getByRole("button", { name: "GOT IT", exact: true }).click();
      },
      async waitUntil({ page, readActivity }) {
        await page.getByText("original", { exact: true }).waitFor();
        await waitForFact(readActivity, "voice.practice_response_recorded.v1");
      },
      assess({ analysis }) {
        const fact = analysis.observedFacts.find(
          (item) => item.type === "voice.practice_response_recorded.v1",
        );
        return fact?.payload?.intention === "continue"
          ? []
          : [
              {
                code: "voice_response_intention_mismatch",
                detail:
                  "Voice response Fact did not retain the accepted continue intention.",
                actual: fact?.payload?.intention ?? null,
                expected: "continue",
              },
            ];
      },
    });
  },
});
