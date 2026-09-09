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
  let releaseTooltipModule = () => {};
  let tooltipModulePending = false;
  let tooltipModuleBarrier = Promise.resolve();
  const holdTooltipModule = () => {
    tooltipModulePending = true;
    tooltipModuleBarrier = new Promise<void>((resolve) => {
      releaseTooltipModule = resolve;
    });
  };
  // This is the real lazy chunk URL observed in the Vite browser trace. Routing
  // disables HTTP cache, so reloads cannot bypass this gate with a cached module.
  await page.route(
    /\/node_modules\/\.vite\/deps\/Tooltip-[^/?]+\.js(?:\?.*)?$/,
    async (route) => {
      await tooltipModuleBarrier;
      await route.continue();
    },
  );
  const expectAnnualMinutes = async (duration: string) => {
    const day = page.locator(
      '.react-activity-calendar [data-date="2026-09-08"]',
    );
    if (tooltipModulePending) {
      // The real calendar first renders a non-interactive SVG Suspense fallback.
      // Wait for that exact node's replacement, not an arbitrary load delay.
      const fallback = await day.elementHandle();
      expect(fallback).not.toBeNull();
      releaseTooltipModule();
      tooltipModulePending = false;
      await fallback!.waitForElementState("hidden");
      expect(await fallback!.evaluate((element) => element.isConnected)).toBe(
        false,
      );
      await fallback!.dispose();
    }
    await day.hover();
    await expect(page.getByRole("tooltip")).toContainText(duration);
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
  holdTooltipModule();
  try {
    await page.goto("/performance", { waitUntil: "domcontentloaded" });
    await expect(page.getByText("1h 30m", { exact: true })).toBeVisible();
    await expect(page.getByText("80%", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "View study details for Saved period" }),
    ).toBeVisible();
    await expectAnnualMinutes("10m");
    await page.clock.fastForward(61_000);
    phase = "held";
    holdTooltipModule();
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
    await expect(
      page.getByText("Your previous insights are still shown.", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(page.getByText("2h", { exact: true })).toBeVisible();
    await expect(page.getByText("private backend diagnostic")).toHaveCount(0);
    phase = "recovered";
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    await expect(page.getByText("3h", { exact: true })).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
  } finally {
    releaseTooltipModule();
  }
});
