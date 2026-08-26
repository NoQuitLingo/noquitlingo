import { currentActivityFixture } from "./current-activity-fixtures.mjs";
import {
  createFixtureActivityScenario,
  navigateFixture,
  waitForFact,
} from "./journey-helpers.mjs";

const focusedPrimary = {
  sourceId: "web:unified-player",
  domain: "podcast",
  activity: "studying_media",
};

const intensivePrimary = {
  sourceId: "web:unified-player",
  domain: "podcast",
  activity: "listening",
};

const audiobookLibraryPrimary = {
  sourceId: "web:audiobook-library",
  domain: "audiobook",
  activity: "browsing",
};

const audiobookPlayerPrimary = {
  sourceId: "web:audiobook-player",
  domain: "audiobook",
};

export default createFixtureActivityScenario({
  name: "media-intensive-listening",
  async run(journey) {
    await journey.step({
      id: "open-audiobook-library",
      label: "Open Audiobook library",
      intent: "Verify the deterministic Audiobook catalog route owns activity.",
      expect: {
        capture: "required",
        primary: audiobookLibraryPrimary,
        excludedCompanionSourceIds: ["web:product-journey"],
        coverageGapActive: false,
      },
      async action({ page }) {
        await navigateFixture(page, "/audiobook");
      },
      async waitUntil({ page, waitForPrimary }) {
        await page.waitForURL((url) => url.pathname === "/audiobook");
        await page
          .getByText(currentActivityFixture.audiobook.title, { exact: true })
          .first()
          .waitFor();
        await waitForPrimary(audiobookLibraryPrimary);
        await page.waitForTimeout(500);
        await waitForPrimary(audiobookLibraryPrimary);
      },
    });

    await journey.step({
      id: "open-audiobook-player",
      label: "Open Audiobook player",
      intent: "Verify the canonical Audiobook player route owns media state.",
      expect: {
        capture: "required",
        primary: {
          ...audiobookPlayerPrimary,
          resourceId: `audiobook:${currentActivityFixture.audiobook.id}:0`,
        },
        excludedCompanionSourceIds: ["web:product-journey"],
        coverageGapActive: false,
      },
      async action({ page }) {
        await navigateFixture(
          page,
          `/audiobook/${currentActivityFixture.audiobook.id}?origin=remote`,
        );
      },
      async waitUntil({ page, waitForPrimary }) {
        await page.waitForURL(
          (url) =>
            url.pathname ===
            `/audiobook/${currentActivityFixture.audiobook.id}`,
        );
        await waitForPrimary(audiobookPlayerPrimary);
        await page.waitForTimeout(500);
        await waitForPrimary(audiobookPlayerPrimary);
      },
    });

    await journey.step({
      id: "open-focused-podcast-player",
      label: "Open deterministic media player",
      intent:
        "Publish bounded transcript and playback state from the real player surface.",
      expect: {
        capture: "required",
        primary: {
          ...focusedPrimary,
          resourceId: currentActivityFixture.podcast.episodeId,
        },
        excludedCompanionSourceIds: ["web:product-journey"],
        coverageGapActive: false,
      },
      async action({ page }) {
        await navigateFixture(
          page,
          `/player/podcast/${currentActivityFixture.podcast.episodeId}`,
        );
      },
      async waitUntil({ page, waitForPrimary }) {
        await page
          .getByRole("heading", { name: currentActivityFixture.podcast.title })
          .waitFor();
        await page
          .getByRole("button", { name: "Mark unclear (M)", exact: true })
          .waitFor();
        await waitForPrimary(focusedPrimary);
      },
    });

    await journey.step({
      id: "bookmark-focused-media-sentence",
      label: "Save focused media sentence",
      intent:
        "Publish bookmark only after the local Evidence state accepts it.",
      control: { role: "button", name: "Save sentence (B)" },
      expect: {
        capture: "required",
        primary: focusedPrimary,
        factTypes: ["media.sentence_bookmarked.v1"],
        recentItemTypes: ["media.sentence_bookmarked.v1"],
        maxFactTypeCounts: { "media.sentence_bookmarked.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByRole("button", { name: "Save sentence (B)", exact: true })
          .click();
      },
      async waitUntil({ page, readActivity }) {
        await page
          .getByRole("button", {
            name: "Remove saved sentence (B)",
            exact: true,
          })
          .waitFor();
        await waitForFact(readActivity, "media.sentence_bookmarked.v1");
      },
    });

    await journey.step({
      id: "mark-focused-media-unclear",
      label: "Mark focused media unclear",
      intent:
        "Publish the unclear Evidence after the active sentence is resolved.",
      control: { role: "button", name: "Mark unclear (M)" },
      expect: {
        capture: "required",
        primary: focusedPrimary,
        factTypes: ["media.unclear_marked.v1"],
        recentItemTypes: ["media.unclear_marked.v1"],
        maxFactTypeCounts: { "media.unclear_marked.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByRole("button", { name: "Mark unclear (M)", exact: true })
          .click();
      },
      async waitUntil({ readActivity }) {
        await waitForFact(readActivity, "media.unclear_marked.v1");
      },
    });

    await journey.step({
      id: "show-intensive-transcript",
      label: "Show intensive transcript",
      intent: "Move from Focus to transcript-backed Intensive Listening.",
      control: { role: "button", name: "Intensive" },
      expect: {
        capture: "required",
        primary: intensivePrimary,
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByRole("button", { name: "Intensive", exact: true })
          .click();
      },
      async waitUntil({ page, waitForPrimary }) {
        await page.locator('[data-audio-segment-index="0"]').waitFor();
        await waitForPrimary(intensivePrimary);
      },
    });

    await journey.step({
      id: "replay-active-media-segment",
      label: "Replay active transcript segment",
      intent: "Record replay only after the player applies the segment seek.",
      expect: {
        capture: "required",
        primary: intensivePrimary,
        factTypes: ["media.segment_replayed.v1"],
        recentItemTypes: ["media.segment_replayed.v1"],
        maxFactTypeCounts: { "media.segment_replayed.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .locator('[data-audio-segment-index="0"]')
          .click({ position: { x: 12, y: 12 } });
      },
      async waitUntil({ readActivity }) {
        await waitForFact(readActivity, "media.segment_replayed.v1");
      },
    });

    await journey.step({
      id: "open-media-word-lookup",
      label: "Open media contextual lookup",
      intent: "Capture the clicked term with the active transcript segment.",
      expect: {
        capture: "required",
        primary: focusedPrimary,
        factTypes: ["media.lookup_opened.v1"],
        recentItemTypes: ["media.lookup_opened.v1"],
        maxFactTypeCounts: { "media.lookup_opened.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .locator('[data-audio-segment-index="0"] [data-word="context"]')
          .click();
      },
      async waitUntil({ page, readActivity }) {
        await page.getByRole("dialog", { name: "Lookup context" }).waitFor();
        await waitForFact(readActivity, "media.lookup_opened.v1");
      },
    });
  },
});
