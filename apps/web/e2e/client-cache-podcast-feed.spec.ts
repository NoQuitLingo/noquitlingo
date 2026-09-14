import { expect, test, type Page } from "@playwright/test";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
} from "./helpers/apiMock";

async function persistedFeedPages(page: Page) {
  return page.evaluate(async () => {
    const name = "lumoralingo-client-read-cache";
    if (!(await indexedDB.databases()).some((db) => db.name === name))
      return [];
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error("Cache snapshot unavailable"));
    });
    try {
      const request = db
        .transaction("entries", "readonly")
        .objectStore("entries")
        .getAll();
      const rows = await new Promise<typeof request.result>(
        (resolve, reject) => {
          request.onsuccess = () => resolve(request.result);
          request.onerror = () =>
            reject(new Error("Cache snapshot unavailable"));
        },
      );
      return rows
        .filter((row) => row.domain === "podcast-catalog")
        .map((row) => JSON.parse(row.payload))
        .filter(
          (value) => value.feed?.id === 2 && Array.isArray(value.episodes),
        )
        .map((value) => ({
          offset: value.offset,
          title: value.episodes[0]?.title,
        }))
        .sort((a, b) => a.offset - b.offset);
    } finally {
      db.close();
    }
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
      const label = phase === "warm" ? "Cached" : "Updated";
      await route.fulfill({
        headers: { ETag: phase === "warm" ? '"feed-v1"' : '"feed-v2"' },
        json: {
          feed: {
            id: 2,
            title: "Cached Fixture Feed",
            rss_url: "https://feed.test/rss?token=private",
          },
          is_subscribed: true,
          total_episodes: 72,
          episodes: Array.from(
            { length: Math.min(50, 72 - offset) },
            (_, index) => ({
              id: (phase === "warm" ? 0 : 1000) + offset + index + 1,
              guid: `episode-${offset + index}`,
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
  await expect.poll(() => calls.length).toBe(2);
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
      .toBe(2);
    const first = page.getByRole("heading", {
      name: "Cached episode 0",
      exact: true,
    });
    await expect(first).toBeVisible();
    await expect(first).not.toHaveClass(/line-through/);
    await expect(
      page.getByRole("button", { name: "Subscribe", exact: true }),
    ).toHaveCount(0);
    const validating = calls.filter((call) => call.phase === "validating");
    // A newly mounted owner must not display expired progress. Validators are
    // optional: network may start before the bounded disk head start finishes.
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
  await expect(
    page.getByRole("heading", { name: "Cached episode 50", exact: true }),
  ).toHaveCount(0);
  await expect
    .poll(() => persistedFeedPages(page))
    .toEqual([{ offset: 0, title: "Updated episode 0" }]);
  await page.getByRole("button", { name: /Load more/i }).click();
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
