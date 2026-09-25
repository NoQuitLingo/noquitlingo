import { expect, test } from "@playwright/test";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
} from "./helpers/apiMock";

test.use({ timezoneId: "UTC" });

test("statistics survives restart, renders all four saved representations before validation, updates independently and retries transient failures", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-09-08T12:00:00Z") });
  await installAuthenticatedSession(page);
  let phase = "cold";
  const requests: Array<{ phase: string; lane: string; etag?: string }> = [];
  const expectAnnualMinutes = async (duration: string) => {
    const day = page.locator(
      '.react-activity-calendar [data-date="2026-09-08"]',
    );
    // Calendar details are now owned by the app, not a third-party lazy Tooltip
    // chunk. Assert interactive restored data while the HTTP barriers stay held.
    await expect(day).toHaveAttribute("role", "button");
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await day.hover();
    await expect(page.getByRole("tooltip")).toContainText(duration);
    await expect(day).toHaveAttribute("aria-describedby", /.+/);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await page.getByText("Learning Activity", { exact: true }).hover();
  };
  let releaseTotals!: () => void, releaseRest!: () => void;
  const totalsBarrier = new Promise<void>((resolve) => {
    releaseTotals = resolve;
  });
  const restBarrier = new Promise<void>((resolve) => {
    releaseRest = resolve;
  });
  await installStrictApiMock(page, "statistics cache", async (route, url) => {
    if (
      url.pathname === "/api/performance" ||
      url.pathname === "/api/performance/study-time" ||
      url.pathname === "/api/sentence-study/profile"
    ) {
      const lane = url.pathname.endsWith("profile")
        ? "profile"
        : url.pathname.endsWith("study-time")
          ? url.searchParams.get("days") === "365"
            ? "year"
            : "detail"
          : "totals";
      const requestedPhase = phase;
      requests.push({
        phase,
        lane,
        etag: route.request().headers()["if-none-match"],
      });
      if (phase === "held")
        await (lane === "totals" ? totalsBarrier : restBarrier);
      if (requestedPhase === "error") {
        await route.fulfill({
          status: 503,
          json: { detail: "private backend diagnostic" },
        });
        return true;
      }
      const cold = requestedPhase === "cold";
      const minutes = cold ? 90 : requestedPhase === "recovered" ? 180 : 120;
      const json =
        lane === "totals"
          ? {
              study_time: {
                total_minutes: minutes,
                total_seconds: minutes * 60,
              },
              reading_stats: { total_words: 1250, articles_count: 3 },
            }
          : lane === "profile"
            ? {
                total_sentences_studied: 10,
                clear_count: cold ? 8 : 9,
                unclear_count: cold ? 2 : 1,
                clear_rate: cold ? 0.8 : 0.9,
                vocab_gap_count: 1,
                grammar_gap_count: 0,
                meaning_gap_count: 0,
                collocation_gap_count: 0,
              }
            : {
                daily: [
                  {
                    date: "2026-09-08",
                    label: cold ? "Saved period" : "Updated period",
                    total: cold ? 600 : 1200,
                    reading: cold ? 300 : 900,
                    sentence_study: 200,
                    voice: 100,
                  },
                ],
                total_seconds: cold ? 600 : 1200,
                podcast_channels: [],
                meta: {
                  resolved_timezone: url.searchParams.get("tz"),
                  granularity: url.searchParams.get("granularity"),
                },
              };
      await route.fulfill({
        json,
        headers: { ETag: cold ? '"stats-v1"' : '"stats-v2"' },
      });
      return true;
    }
    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
    return fulfillNavBootstrapRoute(route, url);
  });
  try {
    await page.goto("/performance", { waitUntil: "domcontentloaded" });
    await expect(page.getByText("1h 30m", { exact: true })).toBeVisible();
    await expect(page.getByText("80%", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "View study details for Saved period" }),
    ).toBeVisible();
    await expectAnnualMinutes("10m");
    // Painted data precedes the optional disk commit. Establish the restart
    // precondition before advancing the storage deadline or reloading.
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const db = await new Promise<IDBDatabase>((resolve, reject) => {
            const request = indexedDB.open("lumoralingo-client-read-cache");
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
          });
          try {
            const rows = await new Promise<
              Array<{ domain: string; etag?: string }>
            >((resolve, reject) => {
              const request = db
                .transaction("entries", "readonly")
                .objectStore("entries")
                .getAll();
              request.onsuccess = () => resolve(request.result);
              request.onerror = () => reject(request.error);
            });
            return rows.filter(
              (row) => row.domain === "statistics" && row.etag === '"stats-v1"',
            ).length;
          } finally {
            db.close();
          }
        }),
      )
      .toBe(4);
    await page.clock.fastForward(61_000);
    phase = "held";
    try {
      await page.reload({ waitUntil: "domcontentloaded" });
      await expect
        .poll(() => requests.filter((item) => item.phase === "held").length)
        .toBe(4);
      expect(
        requests
          .filter((item) => item.phase === "held")
          .map((item) => item.etag),
      ).toEqual(Array(4).fill('"stats-v1"'));
      await expect(page.getByText("1h 30m", { exact: true })).toBeVisible();
      await expect(page.getByText("80%", { exact: true })).toBeVisible();
      await expect(
        page.getByRole("button", {
          name: "View study details for Saved period",
        }),
      ).toBeVisible();
      await expectAnnualMinutes("10m");
      releaseTotals();
      await expect(page.getByText("2h", { exact: true })).toBeVisible();
      await expect(page.getByText("80%", { exact: true })).toBeVisible();
    } finally {
      releaseTotals();
      releaseRest();
    }
    await expect(page.getByText("90%", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("button", {
        name: "View study details for Updated period",
      }),
    ).toBeVisible();
    await expectAnnualMinutes("20m");
    await page.clock.fastForward(61_000);
    phase = "error";
    await page.reload();
    await expect
      .poll(() => requests.filter((item) => item.phase === "error").length)
      .toBe(4);
    await expect(
      page.getByText("Your previous insights are still shown.", {
        exact: true,
      }),
    ).toHaveCount(0);
    await expect(page.getByRole("alert")).toHaveCount(0);
    await page
      .getByRole("button", { name: "Refresh learning insights", exact: true })
      .click();
    await expect(page.getByRole("status")).toHaveText(
      "Couldn't update your stats.",
    );
    await page.clock.fastForward(5_000);
    await expect(page.getByRole("status")).toHaveCount(0);
    await expect(page.getByText("2h", { exact: true })).toBeVisible();
    await expect(page.getByText("private backend diagnostic")).toHaveCount(0);
    phase = "recovered";
    await page
      .getByRole("button", { name: "Refresh learning insights", exact: true })
      .click();
    await expect(page.getByText("3h", { exact: true })).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
  } finally {
    releaseTotals();
    releaseRest();
  }
});
