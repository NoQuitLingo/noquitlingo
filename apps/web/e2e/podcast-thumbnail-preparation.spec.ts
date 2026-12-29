import { expect, test } from "@playwright/test";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
} from "./helpers/apiMock";
import { readCommittedLocalData } from "./helpers/retainedContent";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6pGQAAAAASUVORK5CYII=",
  "base64",
);
// Out of publication order, with the oldest item well below the viewport.
const ages = [3, 7, 1, 6, 2, 5, 4, 8, 9, 10, 11, 12, 13, 14, 15];
const feeds = [7, 8].map((id) => ({
  id,
  title: `Preparation show ${id}`,
  author: "Fixture host",
  episode_count: ages.length,
  image_url: `https://covers.test/show-${id}.png`,
  rss_url: `https://feeds.test/${id}.xml`,
}));
const episodes = (feedId: number, updated: boolean) =>
  (updated ? [0, ...ages] : ages).map((age) => ({
    id: feedId * 100 + age,
    guid: `episode-${feedId}-${age}`,
    title: `Preparation episode ${feedId}-${age}`,
    published_at: new Date(Date.UTC(2026, 0, 20 - age)).toISOString(),
    image_url: `https://covers.test/episode-${feedId}-${age}.png`,
    audio_url: `https://audio.test/${feedId}-${age}.mp3`,
    file_size: 1_000_000,
    duration_seconds: 100,
  }));
const expected = feeds.flatMap((feed) => [
  feed.image_url,
  ...[1, 2, 3, 4, 5].map(
    (age) => `https://covers.test/episode-${feed.id}-${age}.png`,
  ),
]);

test("prepares the show cover and five newest episode thumbnails, loading older ones on scroll", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.clock.install();
  await installAuthenticatedSession(page);
  let updated = false;
  const imageRequests: string[] = [];
  await page.route("https://covers.test/**", async (route) => {
    imageRequests.push(route.request().url());
    await route.fulfill({
      status: 200,
      body: png,
      contentType: "image/png",
      headers: { "access-control-allow-origin": "*" },
    });
  });
  await installStrictApiMock(
    page,
    "podcast thumbnail preparation",
    async (route, url) => {
      if (url.pathname === "/api/podcast/feeds") {
        await route.fulfill({ json: updated ? feeds.slice(0, 1) : feeds });
        return true;
      }
      if (url.pathname === "/api/podcast/transcription-jobs/batch") {
        await route.fulfill({ json: { jobs: {} } });
        return true;
      }
      const match = /^\/api\/podcast\/feed\/(7|8)$/.exec(url.pathname);
      if (match) {
        const feed = feeds.find((item) => item.id === Number(match[1]))!;
        const offset = Number(url.searchParams.get("offset") ?? 0);
        const items = episodes(feed.id, updated && feed.id === 7);
        await route.fulfill({
          json: {
            feed,
            is_subscribed: !updated || feed.id === 7,
            total_episodes: items.length,
            episodes: items.slice(offset, offset + 50),
          },
        });
        return true;
      }
      if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
      return fulfillNavBootstrapRoute(route, url);
    },
  );

  // Home has empty podcast previews and recent history; no episode cells mount.
  await page.goto("/nav");
  const prepared = async () => {
    const { checkpoints } = await readCommittedLocalData(page);
    return checkpoints.filter(
      (row) =>
        row.id.startsWith("library:thumbnail:") && row.coverage === "complete",
    ).length;
  };
  await expect.poll(prepared, { timeout: 75_000 }).toBe(expected.length);
  await expect(page.getByText(/Preparation episode/)).toHaveCount(0);
  expect([...imageRequests].sort()).toEqual([...expected].sort());

  // During the next sync one show gets a new episode and the other is removed.
  // Old records stay on disk; they must not turn into another download sweep.
  updated = true;
  imageRequests.length = 0;
  await page.clock.fastForward(31 * 60_000);
  await expect.poll(prepared, { timeout: 25_000 }).toBe(expected.length + 1);
  await expect
    .poll(async () => {
      const { checkpoints } = await readCommittedLocalData(page);
      return checkpoints.find((row) => row.id === "podcast:subscriptions")
        ?.cursor.ids;
    })
    .toEqual(["7"]);
  expect(imageRequests).toEqual(["https://covers.test/episode-7-0.png"]);

  // A new document must display the saved bytes without another image request.
  imageRequests.length = 0;
  await page.goto("/podcast/feed/7");
  const artwork = page
    .getByRole("button", { name: "Play", exact: true })
    .locator("img");
  await expect(artwork.first()).toHaveAttribute(
    "data-client-media-state",
    "ready",
  );
  await expect(artwork.first()).toHaveAttribute(
    "data-client-media-source",
    "local",
  );
  expect(imageRequests).not.toContain("https://covers.test/episode-7-0.png");
  expect(imageRequests.filter((url) => expected.includes(url))).toEqual([]);

  // The oldest row was not prepared. Scrolling still loads it on demand.
  const oldest = "https://covers.test/episode-7-15.png";
  expect(imageRequests).not.toContain(oldest);
  await page
    .getByRole("heading", { name: "Preparation episode 7-15" })
    .scrollIntoViewIfNeeded();
  await expect(artwork.last()).toHaveAttribute(
    "data-client-media-state",
    "ready",
  );
  expect(imageRequests).toContain(oldest);
});
