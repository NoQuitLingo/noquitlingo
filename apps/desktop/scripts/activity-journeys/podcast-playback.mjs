import { currentActivityFixture } from "./current-activity-fixtures.mjs";
import {
  createFixtureActivityScenario,
  navigateFixture,
  waitForFact,
} from "./journey-helpers.mjs";

const libraryPrimary = {
  sourceId: "web:podcast-library",
  domain: "podcast",
  activity: "browsing",
};

function desktopPlayer(page) {
  return page.getByTestId("desktop-podcast-player-bar");
}

async function openPodcastSurface(
  journey,
  { id, label, path, sourceId, activity = "browsing" },
) {
  const expected = { sourceId, domain: "podcast", activity };
  await journey.step({
    id,
    label,
    intent: `Verify ${label} publishes route-owned Podcast activity.`,
    expect: {
      capture: "required",
      primary: expected,
      excludedCompanionSourceIds: ["web:product-journey"],
      coverageGapActive: false,
    },
    async action({ page }) {
      await navigateFixture(page, path);
    },
    async waitUntil({ page, waitForPrimary }) {
      const pathname = new URL(path, page.url()).pathname;
      await page.waitForURL((url) => url.pathname === pathname);
      await waitForPrimary(expected);
      await page.waitForTimeout(500);
      await waitForPrimary(expected);
    },
  });
}

export default createFixtureActivityScenario({
  name: "podcast-playback",
  async run(journey) {
    await openPodcastSurface(journey, {
      id: "open-podcast-search",
      label: "Podcast search",
      path: "/podcast/search",
      sourceId: "web:podcast-search",
      activity: "searching",
    });
    await openPodcastSurface(journey, {
      id: "open-podcast-feed",
      label: "Podcast feed",
      path: `/podcast/feed/${currentActivityFixture.podcast.feedId}`,
      sourceId: "web:podcast-feed",
    });
    await openPodcastSurface(journey, {
      id: "open-podcast-downloads",
      label: "Podcast downloads",
      path: "/podcast/downloads",
      sourceId: "web:podcast-downloads",
    });
    await openPodcastSurface(journey, {
      id: "open-podcast-favorites",
      label: "Podcast favorites",
      path: "/podcast/favorites",
      sourceId: "web:podcast-favorites",
    });
    await openPodcastSurface(journey, {
      id: "open-podcast-playlists",
      label: "Podcast playlists",
      path: "/podcast/playlists",
      sourceId: "web:podcast-playlists",
    });
    await openPodcastSurface(journey, {
      id: "open-podcast-playlist",
      label: "Podcast playlist",
      path: `/podcast/playlist/${currentActivityFixture.podcast.playlistId}`,
      sourceId: "web:podcast-playlist",
    });

    await journey.step({
      id: "open-podcast-library-fixture",
      label: "Open Podcast library",
      intent: "Load a deterministic Continue Listening entry.",
      expect: {
        capture: "required",
        primary: libraryPrimary,
        excludedCompanionSourceIds: ["web:product-journey"],
        coverageGapActive: false,
      },
      async action({ page }) {
        await navigateFixture(page, "/podcast");
      },
      async waitUntil({ page, waitForPrimary }) {
        await page.waitForURL((url) => url.pathname === "/podcast");
        await page
          .getByRole("button", {
            name: new RegExp(`^${currentActivityFixture.podcast.title}`),
          })
          .waitFor();
        await waitForPrimary(libraryPrimary);
      },
    });

    await journey.step({
      id: "start-podcast-playback",
      label: "Resume Podcast playback",
      intent: "Publish playback start only from the playing callback.",
      expect: {
        capture: "required",
        primary: libraryPrimary,
        factTypes: ["podcast.playback_started.v1"],
        recentItemTypes: ["podcast.playback_started.v1"],
        maxFactTypeCounts: { "podcast.playback_started.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByRole("button", {
            name: new RegExp(`^${currentActivityFixture.podcast.title}`),
          })
          .click();
      },
      async waitUntil({ page, readActivity }) {
        await desktopPlayer(page)
          .getByRole("button", { name: "Pause podcast", exact: true })
          .waitFor();
        await waitForFact(readActivity, "podcast.playback_started.v1");
      },
      assess({ after }) {
        const companionIds = (after.context?.ongoing?.companions ?? []).map(
          (activity) => activity.source?.sourceId,
        );
        return companionIds.includes("web:podcast-provider")
          ? []
          : [
              {
                code: "podcast_companion_missing",
                detail:
                  "Active background Podcast was not retained as a real companion.",
                actual: companionIds,
                expected: ["web:podcast-provider"],
              },
            ];
      },
    });

    await journey.step({
      id: "pause-podcast-playback",
      label: "Pause Podcast playback",
      intent: "Publish pause only from the media authority callback.",
      control: { role: "button", name: "Pause podcast" },
      expect: {
        capture: "required",
        primary: libraryPrimary,
        factTypes: ["podcast.playback_paused.v1"],
        recentItemTypes: ["podcast.playback_paused.v1"],
        maxFactTypeCounts: { "podcast.playback_paused.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await desktopPlayer(page)
          .getByRole("button", { name: "Pause podcast", exact: true })
          .click();
      },
      async waitUntil({ page, readActivity }) {
        await desktopPlayer(page)
          .getByRole("button", { name: "Play podcast", exact: true })
          .waitFor();
        await waitForFact(readActivity, "podcast.playback_paused.v1");
      },
    });

    await journey.step({
      id: "resume-podcast-playback",
      label: "Resume paused Podcast",
      intent:
        "Confirm a second real playing transition without weakening exact counts.",
      control: { role: "button", name: "Play podcast" },
      expect: {
        capture: "required",
        primary: libraryPrimary,
        factTypes: ["podcast.playback_started.v1"],
        recentItemTypes: ["podcast.playback_started.v1"],
        maxFactTypeCounts: { "podcast.playback_started.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await desktopPlayer(page)
          .getByRole("button", { name: "Play podcast", exact: true })
          .click();
      },
      async waitUntil({ page, readActivity }) {
        await desktopPlayer(page)
          .getByRole("button", { name: "Pause podcast", exact: true })
          .waitFor();
        await waitForFact(readActivity, "podcast.playback_started.v1");
      },
    });

    await journey.step({
      id: "open-podcast-rate-controls",
      label: "Open Podcast playback speed controls",
      intent: "Expose the real rate controls without inventing a rate change.",
      control: { role: "button", name: "Playback speed 1.0x" },
      expect: {
        capture: "observe",
        primary: libraryPrimary,
        forbiddenFactTypes: ["podcast.playback_rate_changed.v1"],
        forbiddenRecentItemTypes: ["podcast.playback_rate_changed.v1"],
        coverageGapActive: false,
      },
      async action({ page }) {
        await desktopPlayer(page)
          .getByRole("button", { name: "Playback speed 1.0x", exact: true })
          .click();
      },
      async waitUntil({ page }) {
        await desktopPlayer(page)
          .getByRole("button", { name: "Increase playback speed", exact: true })
          .waitFor();
      },
    });

    await journey.step({
      id: "change-podcast-rate",
      label: "Increase Podcast playback speed",
      intent:
        "Record the playback rate actually applied to the audio authority.",
      control: { role: "button", name: "Increase playback speed" },
      expect: {
        capture: "required",
        primary: libraryPrimary,
        factTypes: ["podcast.playback_rate_changed.v1"],
        recentItemTypes: ["podcast.playback_rate_changed.v1"],
        maxFactTypeCounts: { "podcast.playback_rate_changed.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await desktopPlayer(page)
          .getByRole("button", { name: "Increase playback speed", exact: true })
          .click();
      },
      async waitUntil({ page, readActivity }) {
        await desktopPlayer(page).getByText("1.1x", { exact: true }).waitFor();
        await waitForFact(readActivity, "podcast.playback_rate_changed.v1");
      },
    });

    await journey.step({
      id: "rewind-podcast-playback",
      label: "Rewind Podcast playback",
      intent:
        "Publish rewind only after the skip changes the authoritative playhead.",
      control: { role: "button", name: "Back 5s" },
      expect: {
        capture: "required",
        primary: libraryPrimary,
        factTypes: ["media.playback_rewound.v1"],
        recentItemTypes: ["media.playback_rewound.v1"],
        maxFactTypeCounts: { "media.playback_rewound.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await desktopPlayer(page)
          .getByRole("button", { name: "Back 5s", exact: true })
          .click();
      },
      async waitUntil({ readActivity }) {
        await waitForFact(readActivity, "media.playback_rewound.v1");
      },
    });

    await journey.step({
      id: "activate-podcast-live-captions",
      label: "Activate Podcast Live CC",
      intent:
        "Publish activation only after the deterministic caption runtime listens.",
      control: { role: "button", name: "Live CC" },
      expect: {
        capture: "required",
        primary: libraryPrimary,
        factTypes: ["podcast.live_captions_activated.v1"],
        recentItemTypes: ["podcast.live_captions_activated.v1"],
        maxFactTypeCounts: { "podcast.live_captions_activated.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await desktopPlayer(page)
          .getByRole("button", { name: "Live CC", exact: true })
          .click();
      },
      async waitUntil({ page, readActivity }) {
        await desktopPlayer(page)
          .getByRole("button", { name: "Turn off Live CC", exact: true })
          .waitFor();
        await waitForFact(readActivity, "podcast.live_captions_activated.v1");
      },
    });

    await journey.step({
      id: "pause-podcast-with-live-captions",
      label: "Pause Podcast with Live CC",
      intent:
        "Capture both authoritative playback and caption pause transitions.",
      control: { role: "button", name: "Pause podcast" },
      expect: {
        capture: "required",
        primary: libraryPrimary,
        factTypes: [
          "podcast.playback_paused.v1",
          "podcast.live_captions_paused.v1",
        ],
        recentItemTypes: [
          "podcast.playback_paused.v1",
          "podcast.live_captions_paused.v1",
        ],
        maxFactTypeCounts: {
          "podcast.playback_paused.v1": 1,
          "podcast.live_captions_paused.v1": 1,
        },
        coverageGapActive: false,
      },
      async action({ page }) {
        await desktopPlayer(page)
          .getByRole("button", { name: "Pause podcast", exact: true })
          .click();
      },
      async waitUntil({ page, readActivity }) {
        await desktopPlayer(page)
          .getByRole("button", { name: "Play podcast", exact: true })
          .waitFor();
        await waitForFact(readActivity, "podcast.live_captions_paused.v1");
      },
    });

    await journey.step({
      id: "resume-podcast-with-live-captions",
      label: "Resume Podcast with Live CC",
      intent: "Re-activate captions only after playback resumes.",
      control: { role: "button", name: "Play podcast" },
      expect: {
        capture: "required",
        primary: libraryPrimary,
        factTypes: [
          "podcast.playback_started.v1",
          "podcast.live_captions_activated.v1",
        ],
        recentItemTypes: [
          "podcast.playback_started.v1",
          "podcast.live_captions_activated.v1",
        ],
        maxFactTypeCounts: {
          "podcast.playback_started.v1": 1,
          "podcast.live_captions_activated.v1": 1,
        },
        coverageGapActive: false,
      },
      async action({ page }) {
        await desktopPlayer(page)
          .getByRole("button", { name: "Play podcast", exact: true })
          .click();
      },
      async waitUntil({ page, readActivity }) {
        await desktopPlayer(page)
          .getByRole("button", { name: "Pause podcast", exact: true })
          .waitFor();
        await waitForFact(readActivity, "podcast.live_captions_activated.v1");
      },
    });

    await journey.step({
      id: "deactivate-podcast-live-captions",
      label: "Deactivate Podcast Live CC",
      intent: "Publish shutdown only after the caption source returns to idle.",
      control: { role: "button", name: "Turn off Live CC" },
      expect: {
        capture: "required",
        primary: libraryPrimary,
        factTypes: ["podcast.live_captions_deactivated.v1"],
        recentItemTypes: ["podcast.live_captions_deactivated.v1"],
        maxFactTypeCounts: { "podcast.live_captions_deactivated.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await desktopPlayer(page)
          .getByRole("button", { name: "Turn off Live CC", exact: true })
          .click();
      },
      async waitUntil({ page, readActivity }) {
        await desktopPlayer(page)
          .getByRole("button", { name: "Live CC", exact: true })
          .waitFor();
        await waitForFact(readActivity, "podcast.live_captions_deactivated.v1");
      },
    });

    await journey.step({
      id: "complete-podcast-playback",
      label: "Complete Podcast playback",
      intent:
        "Use the deterministic ended callback as the completion authority.",
      expect: {
        capture: "required",
        primary: libraryPrimary,
        factTypes: ["podcast.playback_completed.v1"],
        recentItemTypes: ["podcast.playback_completed.v1"],
        maxFactTypeCounts: { "podcast.playback_completed.v1": 1 },
        forbiddenFactTypes: ["podcast.playback_paused.v1"],
        coverageGapActive: false,
      },
      async action({ page }) {
        await page.evaluate(() => {
          const audio = window.__LL_ACTIVITY_FIXTURE_AUDIO__;
          if (!audio) throw new Error("Fixture Podcast audio is unavailable.");
          audio.currentTime = audio.duration;
          audio.ended = true;
          audio.dispatchEvent(new Event("ended"));
        });
      },
      async waitUntil({ readActivity }) {
        await waitForFact(readActivity, "podcast.playback_completed.v1");
      },
    });
  },
});
