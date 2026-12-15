import { expect, test, type Page } from "@playwright/test";
import { readCommittedLocalData } from "./helpers/retainedContent";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
} from "./helpers/apiMock";

async function persistedFeedPages(page: Page) {
  const { records, checkpoints } = await readCommittedLocalData(page);
  if (
    !checkpoints.some(
      (row) => row.id === JSON.stringify(["podcast:feed", 2, "", "all"]),
    )
  )
    return [];
  return [0, 50].flatMap((offset) => {
    const row = records.find(
      (row) =>
        row.collection === "podcast-episodes" && row.id === String(offset + 1),
    );
    return row ? [{ offset, title: row.value.title }] : [];
  });
}

test("the actual podcast feed restores before network, replaces paged tails and clears denied data", async ({
  page,
}) => {
  await page.clock.install();
  await installAuthenticatedSession(page);
  let phase: "warm" | "validating" | "updated" | "denied" = "warm";
  let release!: () => void;
  const barrier = new Promise<void>((done) => {
    release = done;
  });
  const calls: Array<{ phase: string; offset: number; etag?: string }> = [];
  let jobsReads = 0;
  await installStrictApiMock(page, "podcast feed cache", async (route, url) => {
    if (url.pathname === "/api/podcast/feed/2") {
      const offset = Number(url.searchParams.get("offset") ?? 0);
      calls.push({
        phase,
        offset,
        etag: route.request().headers()["if-none-match"],
      });
      if (phase === "validating") await barrier;
      if (phase === "denied") {
        await route.fulfill({ status: 403, json: {} });
        return true;
      }
      expect(route.request().method()).toBe("GET");
      const label = phase === "warm" ? "Cached" : "Updated";
      const total = phase === "warm" ? 72 : 73;
      await route.fulfill({
        headers: { ETag: phase === "warm" ? '"feed-v1"' : '"feed-v2"' },
        json: {
          feed: {
            id: 2,
            title: "Cached Fixture Feed",
            rss_url: "https://feed.test/rss?token=private",
          },
          is_subscribed: true,
          total_episodes: total,
          episodes: Array.from(
            { length: Math.min(50, total - offset) },
            (_, index) => ({
              id: offset + index + 1,
              guid: `episode-${offset + index}`,
              published_at: new Date(
                Date.UTC(2026, 8, 8) - (offset + index) * 60_000,
              ).toISOString(),
              title: `${label} episode ${offset + index}`,
              audio_url: "https://provider.test/audio?signature=private",
              duration_seconds: 100,
              file_size: 1000,
              position_seconds: 100,
              progress_percent: 100,
              is_finished: true,
              transcript_status: "missing",
            }),
          ),
        },
      });
      return true;
    }
    if (url.pathname === "/api/podcast/transcription-jobs/batch") {
      jobsReads++;
      if (phase === "validating") await barrier;
      await route.fulfill({ json: { jobs: {} } });
      return true;
    }
    if (url.pathname === "/api/podcast/favorites/ids") {
      await route.fulfill({ json: { episode_ids: [] } });
      return true;
    }
    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
    return fulfillNavBootstrapRoute(route, url);
  });
  await page.goto("/podcast/feed/2");
  await expect(
    page.getByRole("heading", { name: "Cached episode 0", exact: true }),
  ).toBeVisible();
  await expect.poll(() => calls.length).toBe(1);
  await expect.poll(() => jobsReads).toBe(1);
  // UI publication intentionally precedes optional persistence. This restart
  // scenario needs a durable head before pagination, then durable pages before
  // fastForward fires storage deadlines and reload destroys the old owner.
  await expect
    .poll(() => persistedFeedPages(page))
    .toEqual([{ offset: 0, title: "Cached episode 0" }]);
  await page.getByRole("button", { name: /Load more/i }).click();
  await expect(
    page.getByRole("heading", { name: "Cached episode 50", exact: true }),
  ).toBeAttached();
  await expect
    .poll(() => persistedFeedPages(page))
    .toEqual([
      { offset: 0, title: "Cached episode 0" },
      { offset: 50, title: "Cached episode 50" },
    ]);
  await page.clock.fastForward(16 * 60_000);
  phase = "validating";
  try {
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect
      .poll(() => calls.filter((call) => call.phase === "validating").length)
      .toBe(1);
    const first = page.getByRole("heading", {
      name: "Cached episode 0",
      exact: true,
    });
    await expect(first).toBeVisible();
    // Completion is an account-scoped durable historical fact, not a leased
    // playback/scheduling grant. Normal ingestion saved finished=true; held
    // refresh must not invent an unfinished state or hide that saved fact.
    await expect(first).toContainClass("text-text-muted");
    await expect(
      page.getByRole("button", { name: "Play", exact: true }).first(),
    ).toHaveAccessibleDescription("Completed");
    await expect(
      page.getByRole("button", { name: "Subscribe", exact: true }),
    ).toHaveCount(0);
    const validating = calls.filter((call) => call.phase === "validating");
    // Durable completion remains display-only while live authority is held.
    // Validators are optional: network may start before disk restoration.
    // Any validator that is sent must belong to the retained representation.
    expect(
      validating.every(
        (call) => call.etag === undefined || call.etag === '"feed-v1"',
      ),
    ).toBe(true);
  } finally {
    phase = "updated";
    release();
  }
  await expect(
    page.getByRole("heading", { name: "Updated episode 0", exact: true }),
  ).toBeVisible();
  // Saved tail facts are not deleted merely because a refreshed offset head
  // omits them. The changed total permits actual acquisition of the final page.
  await expect
    .poll(() => persistedFeedPages(page))
    .toEqual([
      { offset: 0, title: "Updated episode 0" },
      { offset: 50, title: "Cached episode 50" },
    ]);
  await page.getByRole("button", { name: /Load more/i }).click();
  await expect(
    page.getByRole("heading", { name: "Cached episode 50", exact: true }),
  ).toBeAttached();
  await page.getByRole("button", { name: /Load more/i }).click();
  await expect(
    page.getByRole("heading", { name: "Updated episode 72", exact: true }),
  ).toBeAttached();
  await expect(
    page.getByRole("heading", { name: "Cached episode 50", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Updated episode 50", exact: true }),
  ).toBeAttached();
  expect(
    calls
      .filter((call) => call.phase === "updated" && call.offset === 50)
      .every((call) => !call.etag),
  ).toBe(true);
  // Only state is stale: its denial must retire the still-fresh catalog too.
  await expect
    .poll(() => persistedFeedPages(page))
    .toEqual([
      { offset: 0, title: "Updated episode 0" },
      { offset: 50, title: "Updated episode 50" },
    ]);
  await page.clock.fastForward(6_000);
  phase = "denied";
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(
    page.getByRole("button", { name: "Try again", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Updated episode 0", exact: true }),
  ).toHaveCount(0);
  const deniedReads = calls.filter((call) => call.phase === "denied").length;
  await page.clock.fastForward(5_000);
  expect(calls.filter((call) => call.phase === "denied")).toHaveLength(
    deniedReads,
  );
});
