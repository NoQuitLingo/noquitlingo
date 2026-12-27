import { currentActivityFixture } from "./current-activity-fixtures.mjs";
import {
  createFixtureActivityScenario,
  navigateFixture,
  waitForFact,
} from "./journey-helpers.mjs";

export default createFixtureActivityScenario({
  name: "podcast-caption-failure",
  async run(journey) {
    await journey.step({
      id: "start-caption-failure-podcast",
      label: "Start Podcast for caption failure",
      intent:
        "Create an isolated playback authority before exercising the failure branch.",
      expect: {
        capture: "required",
        primary: {
          sourceId: "web:podcast-library",
          domain: "podcast",
          activity: "browsing",
        },
        factTypes: ["podcast.playback_started.v1"],
        recentItemTypes: ["podcast.playback_started.v1"],
        maxFactTypeCounts: { "podcast.playback_started.v1": 1 },
        excludedCompanionSourceIds: ["web:product-journey"],
        coverageGapActive: false,
      },
      async action({ page }) {
        await navigateFixture(page, "/podcast");
        await page
          .getByRole("button", {
            name: new RegExp(currentActivityFixture.podcast.title),
          })
          .click();
      },
      async waitUntil({ page, readActivity }) {
        await page
          .getByTestId("desktop-podcast-player-bar")
          .getByRole("button", { name: "Live CC", exact: true })
          .waitFor();
        await waitForFact(readActivity, "podcast.playback_started.v1");
      },
    });

    await journey.step({
      id: "fail-podcast-live-captions",
      label: "Fail Podcast Live CC safely",
      intent:
        "Record a content-free diagnostic without leaking the provider error.",
      control: { role: "button", name: "Live CC" },
      expect: {
        capture: "required",
        factTypes: ["podcast.live_captions_failed.v1"],
        maxFactTypeCounts: { "podcast.live_captions_failed.v1": 1 },
        forbiddenRecentItemTypes: ["podcast.live_captions_failed.v1"],
        coverageGapActive: false,
      },
      async action({ page }) {
        await page.evaluate(() => {
          window.__NOQUITLINGO_ACTIVITY_FIXTURE_CAPTION_FAILURE__ = true;
        });
        await page
          .getByTestId("desktop-podcast-player-bar")
          .getByRole("button", { name: "Live CC", exact: true })
          .click();
      },
      async waitUntil({ readActivity }) {
        await waitForFact(readActivity, "podcast.live_captions_failed.v1");
      },
      assess({ analysis, after }) {
        const fact = analysis.observedFacts.find(
          (item) => item.type === "podcast.live_captions_failed.v1",
        );
        const serialized = JSON.stringify({ fact, context: after.context });
        const leaksProviderMessage = serialized.includes(
          "Realtime caption server unavailable",
        );
        return fact?.payload?.errorCode === "caption_runtime_failed" &&
          !leaksProviderMessage
          ? []
          : [
              {
                code: "podcast_caption_failure_privacy_mismatch",
                detail:
                  "Caption failure must remain content-free and use the stable error code.",
                actual: fact?.payload ?? null,
                expected: { errorCode: "caption_runtime_failed" },
              },
            ];
      },
    });
  },
});
