import {
  createFixtureActivityScenario,
  navigateFixture,
  waitForFact,
} from "./journey-helpers.mjs";

const primary = {
  sourceId: "web:sentence-review",
  domain: "review",
  activity: "reviewing",
};

export default createFixtureActivityScenario({
  name: "sentence-review-assistance",
  async run(journey) {
    await journey.step({
      id: "open-sentence-review",
      label: "Open deterministic Sentence Review",
      intent: "Start an isolated fixture-backed assistance journey.",
      expect: {
        capture: "required",
        primary,
        factTypes: ["review.session_started.v1"],
        recentItemTypes: ["review.session_started.v1"],
        maxFactTypeCounts: { "review.session_started.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await navigateFixture(page, "/review/sentences");
      },
      async waitUntil({ page, waitForPrimary, readActivity }) {
        await page.waitForURL((url) => url.pathname === "/review/sentences");
        await page
          .getByRole("button", { name: "Context", exact: true })
          .waitFor();
        await waitForPrimary(primary);
        await waitForFact(readActivity, "review.session_started.v1");
      },
    });

    await journey.step({
      id: "reveal-review-context",
      label: "Reveal source context",
      intent: "Capture only the hidden-to-visible context transition.",
      control: { role: "button", name: "Context" },
      expect: {
        capture: "required",
        primary,
        factTypes: ["review.context_revealed.v1"],
        recentItemTypes: ["review.context_revealed.v1"],
        maxFactTypeCounts: { "review.context_revealed.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByRole("button", { name: "Context", exact: true })
          .click();
      },
      async waitUntil({ page, readActivity }) {
        await page.getByText("A previous fixture sentence.").waitFor();
        await waitForFact(readActivity, "review.context_revealed.v1");
      },
    });

    await journey.step({
      id: "play-review-audio",
      label: "Play the review sentence",
      intent: "Record audio only after authenticated TTS playback starts.",
      control: { role: "button", name: "Play Audio" },
      expect: {
        capture: "required",
        primary,
        factTypes: ["review.audio_played.v1"],
        recentItemTypes: ["review.audio_played.v1"],
        maxFactTypeCounts: { "review.audio_played.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page.getByTitle("Play Audio").click();
      },
      async waitUntil({ readActivity }) {
        await waitForFact(readActivity, "review.audio_played.v1");
      },
    });

    await journey.step({
      id: "open-review-lookup",
      label: "Open lookup from the review target",
      intent:
        "Persist Forgot at the authority boundary before exposing answer-revealing lookup content.",
      expect: {
        capture: "required",
        primary,
        factTypes: ["review.response_recorded.v1", "review.lookup_opened.v1"],
        recentItemTypes: [
          "review.response_recorded.v1",
          "review.lookup_opened.v1",
        ],
        maxFactTypeCounts: {
          "review.response_recorded.v1": 1,
          "review.lookup_opened.v1": 1,
        },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page.locator('[data-word="subtle"]').first().click();
      },
      async waitUntil({ page, readActivity }) {
        await page.getByRole("dialog", { name: "Lookup subtle" }).waitFor();
        await waitForFact(readActivity, "review.lookup_opened.v1");
      },
    });

    await journey.step({
      id: "close-review-lookup",
      label: "Close lookup",
      intent: "Close transient lookup UI without inventing a confirmed action.",
      expect: {
        capture: "required",
        primary,
        forbiddenFactTypes: ["review.lookup_opened.v1"],
        forbiddenRecentItemTypes: ["review.lookup_opened.v1"],
        coverageGapActive: false,
      },
      async action({ page }) {
        await page.keyboard.press("Escape");
      },
      async waitUntil({ page }) {
        await page
          .getByRole("dialog", { name: "Lookup subtle" })
          .waitFor({ state: "hidden" });
      },
    });

    await journey.step({
      id: "request-review-help",
      label: "Request Review assistance",
      intent:
        "Enter the real assistance state without repeating the accepted Forgot response.",
      control: { role: "button", name: "Forgot" },
      expect: {
        capture: "required",
        primary,
        factTypes: ["review.help_requested.v1"],
        recentItemTypes: ["review.help_requested.v1"],
        maxFactTypeCounts: {
          "review.help_requested.v1": 1,
          "review.response_recorded.v1": 0,
        },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page.getByRole("button", { name: "Forgot", exact: true }).click();
      },
      async waitUntil({ page, readActivity }) {
        await page.getByText("A short, deterministic explanation.").waitFor();
        await waitForFact(readActivity, "review.help_requested.v1");
      },
    });

    await journey.step({
      id: "skip-review-help",
      label: "Continue past assistance",
      intent:
        "Record one help skip and the resulting confirmed queue movement.",
      control: { role: "button", name: "Continue" },
      expect: {
        capture: "required",
        primary,
        factTypes: ["review.help_skipped.v1", "review.item_advanced.v1"],
        recentItemTypes: ["review.help_skipped.v1", "review.item_advanced.v1"],
        maxFactTypeCounts: { "review.help_skipped.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByRole("button", { name: "Continue", exact: true })
          .click();
      },
      async waitUntil({ page, readActivity }) {
        await waitForFact(readActivity, "review.help_skipped.v1");
        await page
          .getByRole("button", { name: "Remembered", exact: true })
          .waitFor();
      },
    });
  },
});
