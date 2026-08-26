import { currentActivityFixture } from "./current-activity-fixtures.mjs";
import {
  createFixtureActivityScenario,
  navigateFixture,
  waitForFact,
} from "./journey-helpers.mjs";

const feedPrimary = {
  sourceId: "web:podcast-feed",
  domain: "podcast",
  activity: "browsing",
};
const playlistsPrimary = {
  sourceId: "web:podcast-playlists",
  domain: "podcast",
  activity: "browsing",
};
const playlistPrimary = {
  sourceId: "web:podcast-playlist",
  domain: "podcast",
  activity: "browsing",
};

const visibleTitledButton = (page, title) =>
  page.locator(`button[title="${title}"]:visible`).first();

export default createFixtureActivityScenario({
  name: "podcast-semantic-mutations",
  async run(journey) {
    await journey.step({
      id: "open-podcast-feed-mutations",
      label: "Open Podcast feed mutations",
      intent: "Load one deterministic Episode and unsubscribed Feed.",
      expect: {
        capture: "required",
        primary: feedPrimary,
        excludedCompanionSourceIds: ["web:product-journey"],
        coverageGapActive: false,
      },
      async action({ page }) {
        await navigateFixture(
          page,
          `/podcast/feed/${currentActivityFixture.podcast.feedId}`,
        );
      },
      async waitUntil({ page, waitForPrimary }) {
        await page
          .getByRole("button", { name: "Subscribe", exact: true })
          .waitFor();
        await visibleTitledButton(page, "Add to favorites").waitFor();
        await waitForPrimary(feedPrimary);
      },
    });

    await journey.step({
      id: "subscribe-podcast-feed",
      label: "Subscribe to Podcast feed",
      intent: "Publish the exact Feed only after the subscription is accepted.",
      control: { role: "button", name: "Subscribe" },
      expect: {
        capture: "required",
        primary: feedPrimary,
        factTypes: ["podcast.feed_subscribed.v1"],
        recentItemTypes: ["podcast.feed_subscribed.v1"],
        maxFactTypeCounts: { "podcast.feed_subscribed.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByRole("button", { name: "Subscribe", exact: true })
          .click();
      },
      async waitUntil({ page, readActivity }) {
        await page
          .getByRole("button", { name: "Subscribe", exact: true })
          .waitFor({
            state: "detached",
          });
        await waitForFact(readActivity, "podcast.feed_subscribed.v1");
      },
    });

    await journey.step({
      id: "favorite-podcast-episode",
      label: "Favorite Podcast episode",
      intent: "Publish the accepted Favorite outcome with the exact Episode.",
      control: { role: "button", name: "Add to favorites" },
      expect: {
        capture: "required",
        primary: feedPrimary,
        factTypes: ["podcast.favorite_added.v1"],
        recentItemTypes: ["podcast.favorite_added.v1"],
        maxFactTypeCounts: { "podcast.favorite_added.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await visibleTitledButton(page, "Add to favorites").click();
      },
      async waitUntil({ page, readActivity }) {
        await visibleTitledButton(page, "Remove from favorites").waitFor();
        await waitForFact(readActivity, "podcast.favorite_added.v1");
      },
    });

    await journey.step({
      id: "unfavorite-podcast-episode",
      label: "Remove Podcast favorite",
      intent: "Publish removal only after the server accepts it.",
      control: { role: "button", name: "Remove from favorites" },
      allowDestructive: true,
      expect: {
        capture: "required",
        primary: feedPrimary,
        factTypes: ["podcast.favorite_removed.v1"],
        recentItemTypes: ["podcast.favorite_removed.v1"],
        maxFactTypeCounts: { "podcast.favorite_removed.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await visibleTitledButton(page, "Remove from favorites").click();
      },
      async waitUntil({ page, readActivity }) {
        await visibleTitledButton(page, "Add to favorites").waitFor();
        await waitForFact(readActivity, "podcast.favorite_removed.v1");
      },
    });

    await journey.step({
      id: "add-podcast-episode-to-playlist",
      label: "Add Podcast episode to Playlist",
      intent: "Retain both Episode and destination Playlist identifiers.",
      control: { role: "button", name: "Add to playlist" },
      expect: {
        capture: "required",
        primary: feedPrimary,
        factTypes: ["podcast.episode_added_to_playlist.v1"],
        recentItemTypes: ["podcast.episode_added_to_playlist.v1"],
        maxFactTypeCounts: { "podcast.episode_added_to_playlist.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await visibleTitledButton(page, "Add to playlist").click();
        const dialog = page.getByRole("dialog", { name: "Add to Playlist" });
        await dialog.waitFor();
        await dialog.getByRole("button", { name: /Fixture playlist/ }).click();
      },
      async waitUntil({ page, readActivity }) {
        await page.getByRole("dialog", { name: "Add to Playlist" }).waitFor({
          state: "detached",
        });
        await waitForFact(readActivity, "podcast.episode_added_to_playlist.v1");
      },
    });

    await journey.step({
      id: "open-podcast-playlist-mutations",
      label: "Open Podcast Playlist mutations",
      intent: "Load a deterministic two-Episode Playlist.",
      expect: {
        capture: "required",
        primary: playlistPrimary,
        coverageGapActive: false,
      },
      async action({ page }) {
        await navigateFixture(
          page,
          `/podcast/playlist/${currentActivityFixture.podcast.playlistId}`,
        );
      },
      async waitUntil({ page, waitForPrimary }) {
        await page
          .getByRole("button", {
            name: `Reorder ${currentActivityFixture.podcast.title}`,
          })
          .waitFor();
        await page
          .getByRole("button", {
            name: `Reorder ${currentActivityFixture.podcast.secondTitle}`,
          })
          .waitFor();
        await waitForPrimary(playlistPrimary);
      },
    });

    await journey.step({
      id: "reorder-podcast-playlist",
      label: "Reorder Podcast Playlist",
      intent: "Publish the accepted before and final Episode positions.",
      control: {
        role: "button",
        name: `Reorder ${currentActivityFixture.podcast.title}`,
      },
      expect: {
        capture: "required",
        primary: playlistPrimary,
        factTypes: ["podcast.playlist_reordered.v1"],
        recentItemTypes: ["podcast.playlist_reordered.v1"],
        maxFactTypeCounts: { "podcast.playlist_reordered.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        const source = page.getByRole("button", {
          name: `Reorder ${currentActivityFixture.podcast.title}`,
        });
        const target = page.getByRole("button", {
          name: `Reorder ${currentActivityFixture.podcast.secondTitle}`,
        });
        const sourceBox = await source.boundingBox();
        const targetBox = await target.boundingBox();
        if (!sourceBox || !targetBox) {
          throw new Error("Podcast Playlist reorder controls are unavailable.");
        }
        await page.mouse.move(
          sourceBox.x + sourceBox.width / 2,
          sourceBox.y + sourceBox.height / 2,
        );
        await page.mouse.down();
        await page.mouse.move(
          sourceBox.x + sourceBox.width / 2,
          sourceBox.y + sourceBox.height / 2 + 12,
          { steps: 4 },
        );
        await page.mouse.move(
          targetBox.x + targetBox.width / 2,
          targetBox.y + targetBox.height,
          { steps: 12 },
        );
        await page.mouse.up();
      },
      async waitUntil({ readActivity }) {
        await waitForFact(readActivity, "podcast.playlist_reordered.v1");
      },
    });

    await journey.step({
      id: "remove-podcast-episode-from-playlist",
      label: "Remove Podcast episode from Playlist",
      intent: "Publish removal only after the persisted Playlist returns.",
      control: {
        role: "button",
        name: `Remove ${currentActivityFixture.podcast.title}`,
      },
      allowDestructive: true,
      expect: {
        capture: "required",
        primary: playlistPrimary,
        factTypes: ["podcast.episode_removed_from_playlist.v1"],
        recentItemTypes: ["podcast.episode_removed_from_playlist.v1"],
        maxFactTypeCounts: { "podcast.episode_removed_from_playlist.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByRole("button", {
            name: `Remove ${currentActivityFixture.podcast.title}`,
          })
          .click();
      },
      async waitUntil({ page, readActivity }) {
        await page
          .getByRole("button", {
            name: `Remove ${currentActivityFixture.podcast.title}`,
          })
          .waitFor({ state: "detached" });
        await waitForFact(
          readActivity,
          "podcast.episode_removed_from_playlist.v1",
        );
      },
    });

    await journey.step({
      id: "open-podcast-playlist-management",
      label: "Open Podcast Playlist management",
      intent: "Load persisted Playlist management controls.",
      expect: {
        capture: "required",
        primary: playlistsPrimary,
        coverageGapActive: false,
      },
      async action({ page }) {
        await navigateFixture(page, "/podcast/playlists");
      },
      async waitUntil({ page, waitForPrimary }) {
        await page.getByRole("button", { name: "New Playlist" }).waitFor();
        await page
          .getByRole("button", { name: "Rename playlist Fixture playlist" })
          .waitFor();
        await waitForPrimary(playlistsPrimary);
      },
    });

    await journey.step({
      id: "rename-podcast-playlist",
      label: "Rename Podcast Playlist",
      intent: "Publish the final persisted Playlist name.",
      control: { role: "button", name: "Rename playlist Fixture playlist" },
      expect: {
        capture: "required",
        primary: playlistsPrimary,
        factTypes: ["podcast.playlist_renamed.v1"],
        recentItemTypes: ["podcast.playlist_renamed.v1"],
        maxFactTypeCounts: { "podcast.playlist_renamed.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByRole("button", { name: "Open playlist Fixture playlist" })
          .hover();
        await page
          .getByRole("button", { name: "Rename playlist Fixture playlist" })
          .click();
        const input = page.getByRole("textbox", {
          name: "Playlist name for Fixture playlist",
        });
        await input.fill("Renamed fixture playlist");
        await page
          .getByRole("button", {
            name: "Confirm rename playlist Fixture playlist",
          })
          .click();
      },
      async waitUntil({ page, readActivity }) {
        await page
          .getByRole("button", {
            name: "Rename playlist Renamed fixture playlist",
          })
          .waitFor();
        await waitForFact(readActivity, "podcast.playlist_renamed.v1");
      },
    });

    await journey.step({
      id: "create-podcast-playlist",
      label: "Create Podcast Playlist",
      intent: "Publish creation only from the persisted Playlist response.",
      control: { role: "button", name: "New Playlist" },
      expect: {
        capture: "required",
        primary: playlistPrimary,
        factTypes: ["podcast.playlist_created.v1"],
        recentItemTypes: ["podcast.playlist_created.v1"],
        maxFactTypeCounts: { "podcast.playlist_created.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page.getByRole("button", { name: "New Playlist" }).click();
        const dialog = page.getByRole("dialog", { name: "Create Playlist" });
        await dialog.getByPlaceholder("Playlist name").fill("Created fixture");
        await dialog
          .getByRole("button", { name: "Create", exact: true })
          .click();
      },
      async waitUntil({ page, readActivity }) {
        await page.waitForURL(
          (url) =>
            url.pathname ===
            `/podcast/playlist/${currentActivityFixture.podcast.playlistId}`,
        );
        await waitForFact(readActivity, "podcast.playlist_created.v1");
      },
    });

    await journey.step({
      id: "return-podcast-playlist-management",
      label: "Return to Podcast Playlist management",
      intent: "Expose the persisted Playlist deletion control.",
      expect: {
        capture: "required",
        primary: playlistsPrimary,
        coverageGapActive: false,
      },
      async action({ page }) {
        await navigateFixture(page, "/podcast/playlists");
      },
      async waitUntil({ page, waitForPrimary }) {
        await page
          .getByRole("button", { name: "Delete playlist Fixture playlist" })
          .waitFor();
        await waitForPrimary(playlistsPrimary);
      },
    });

    await journey.step({
      id: "delete-podcast-playlist",
      label: "Delete Podcast Playlist",
      intent: "Publish deletion only after server acceptance.",
      control: { role: "button", name: "Delete playlist Fixture playlist" },
      allowDestructive: true,
      expect: {
        capture: "required",
        primary: playlistsPrimary,
        factTypes: ["podcast.playlist_deleted.v1"],
        recentItemTypes: ["podcast.playlist_deleted.v1"],
        maxFactTypeCounts: { "podcast.playlist_deleted.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        const deleteButton = page.getByRole("button", {
          name: "Delete playlist Fixture playlist",
        });
        await deleteButton.waitFor();
        await deleteButton.click();
        await page
          .getByRole("button", {
            name: "Confirm delete playlist Fixture playlist",
          })
          .click();
      },
      async waitUntil({ page, readActivity, waitForPrimary }) {
        await waitForPrimary(playlistsPrimary);
        await page.getByText("No playlists yet").waitFor();
        await waitForFact(readActivity, "podcast.playlist_deleted.v1");
      },
    });

    await journey.step({
      id: "open-podcast-unsubscribe-actions",
      label: "Open Podcast unsubscribe actions",
      intent: "Expose the accepted Feed removal control from the Library.",
      expect: {
        capture: "required",
        primary: {
          sourceId: "web:podcast-library",
          domain: "podcast",
          activity: "browsing",
        },
        coverageGapActive: false,
      },
      async action({ page }) {
        await navigateFixture(page, "/podcast");
        await page
          .getByRole("button", {
            name: "Podcast options for Current Activity Feed",
          })
          .click();
      },
      async waitUntil({ page, waitForPrimary }) {
        await page
          .getByRole("menuitem", {
            name: "Unsubscribe from Current Activity Feed",
          })
          .waitFor();
        await waitForPrimary({
          sourceId: "web:podcast-library",
          domain: "podcast",
          activity: "browsing",
        });
      },
    });

    await journey.step({
      id: "unsubscribe-podcast-feed",
      label: "Unsubscribe from Podcast feed",
      intent: "Publish the exact Feed only after accepted unsubscription.",
      control: {
        role: "menuitem",
        name: "Unsubscribe from Current Activity Feed",
      },
      allowDestructive: true,
      expect: {
        capture: "required",
        primary: {
          sourceId: "web:podcast-library",
          domain: "podcast",
          activity: "browsing",
        },
        factTypes: ["podcast.feed_unsubscribed.v1"],
        recentItemTypes: ["podcast.feed_unsubscribed.v1"],
        maxFactTypeCounts: { "podcast.feed_unsubscribed.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByRole("menuitem", {
            name: "Unsubscribe from Current Activity Feed",
          })
          .click();
        const dialog = page.getByRole("dialog", {
          name: "Unsubscribe Podcast",
        });
        await dialog
          .getByRole("button", { name: "Unsubscribe", exact: true })
          .click();
      },
      async waitUntil({ readActivity }) {
        await waitForFact(readActivity, "podcast.feed_unsubscribed.v1");
      },
    });
  },
});
