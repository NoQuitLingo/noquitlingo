import { expect, test, type Page } from "@playwright/test";
import { readCommittedLocalData } from "./helpers/retainedContent";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
} from "./helpers/apiMock";
import { reloadWithControlledCacheRestoration } from "./helpers/clientCache";

async function expectPersistedStats(
  page: Page,
  snapshotId: string,
  clearCount: number,
) {
  await expect
    .poll(async () => {
      const local = await readCommittedLocalData(page);
      const active = local.checkpoints.find(
        (row) => row.id === "statistics:active:UTC",
      );
      const metadata = local.records.find(
        (row) =>
          row.collection === "resource-snapshots" &&
          row.id === `statistics:metadata:${snapshotId}`,
      );
      const profile = local.records.find(
        (row) =>
          row.collection === "resource-snapshots" &&
          row.id.includes("statistics-profile-v1"),
      );
      return {
        snapshot: active?.snapshot,
        coverage: active?.coverage,
        windows: metadata?.value.windows
          .map((window: { days: number }) => window.days)
          .sort((a: number, b: number) => a - b),
        days: local.records.filter(
          (row) =>
            row.collection === "statistics-days" && row.parent === snapshotId,
        ).length,
        inclusions: local.records
          .filter(
            (row) =>
              row.collection === "statistics-inclusions" &&
              row.parent === snapshotId,
          )
          .map((row) => row.value.eventId),
        clearCount: profile?.value.clear_count,
      };
    })
    .toEqual({
      snapshot: snapshotId,
      coverage: "complete",
      windows: [30, 84, 365],
      days: 1,
      inclusions: ["fixture-recorded-activity"],
      clearCount,
    });
}

test.use({ timezoneId: "UTC" });

test("statistics survives restart, renders all four saved representations before validation, updates independently and retries transient failures", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-09-08T12:00:00Z") });
  await installAuthenticatedSession(page);
  let phase = "cold";
  let sequence = 0;
  const requests: Array<{ phase: string; lane: string }> = [];
  const snapshots = new Map<string, { phase: string; total: number }>();
  let releaseTotals!: () => void, releaseRest!: () => void;
  const totalsBarrier = new Promise<void>((resolve) => {
    releaseTotals = resolve;
  });
  const restBarrier = new Promise<void>((resolve) => {
    releaseRest = resolve;
  });
  const annualDay = page.locator(
    '.react-activity-calendar [data-date="2026-09-08"]',
  );
  const detailDay = page.getByRole("button", {
    name: /^View study details for /,
  });
  const expectAnnualMinutes = async (duration: string) => {
    await expect(annualDay).toHaveAttribute("role", "button");
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await annualDay.hover();
    await expect(page.getByRole("tooltip")).toContainText(duration);
    await expect(annualDay).toHaveAttribute("aria-describedby", /.+/);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await page.getByText("Learning Activity", { exact: true }).hover();
  };
  await installStrictApiMock(
    page,
    "statistics committed snapshots",
    async (route, url) => {
      if (url.pathname === "/api/performance/snapshots") {
        expect(route.request().method()).toBe("POST");
        expect(route.request().postDataJSON()).toEqual({ timezone: "UTC" });
        const acquiredPhase = phase;
        requests.push({ phase, lane: "snapshot" });
        if (acquiredPhase === "held") await totalsBarrier;
        if (acquiredPhase === "error") {
          await route.fulfill({
            status: 503,
            json: { detail: "private backend diagnostic" },
          });
          return true;
        }
        const cold = acquiredPhase === "cold";
        const minutes = cold ? 90 : acquiredPhase === "recovered" ? 180 : 120;
        const total = cold ? 600 : 1200;
        const id = `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`;
        snapshots.set(id, { phase: acquiredPhase, total });
        const totals = {
          study_time: { total_minutes: minutes, total_seconds: minutes * 60 },
          reading_stats: { total_words: 1250, articles_count: 3 },
        };
        await route.fulfill({
          headers: { "Cache-Control": "no-store" },
          json: {
            snapshot_id: id,
            as_of: "2026-09-08T12:00:00Z",
            timezone: "UTC",
            units: "seconds-review-milliseconds",
            week_start: "monday",
            content_date_semantics: "recorded-local-date",
            event_date_semantics: "requested-timezone",
            coverage_start: "2025-09-09",
            coverage_end: "2026-09-08",
            daily: [
              {
                date: "2026-09-08",
                reading: total - 300,
                sentence_study: 200,
                voice: 100,
              },
            ],
            feed_rows: 0,
            receipt_rows: 1,
            windows: [30, 84, 365].map((days) => ({
              days,
              start_inclusive: "2025-09-09",
              end_inclusive: "2026-09-08",
              feed_start_inclusive: "2025-09-09",
              boundary_through: "2025-09-09",
              boundary_days: [],
              sentence_review_ms: 0,
              article_review_ms: 0,
              totals,
            })),
          },
        });
        return true;
      }
      const receipts = url.pathname.match(
        /^\/api\/performance\/snapshots\/([a-f0-9-]{36})\/receipts$/,
      );
      if (receipts) {
        expect(route.request().method()).toBe("GET");
        expect(url.searchParams.get("offset")).toBe("0");
        expect(url.searchParams.get("limit")).toBe("200");
        const snapshot = snapshots.get(receipts[1]);
        expect(snapshot).toBeDefined();
        requests.push({ phase: snapshot!.phase, lane: "receipts" });
        await route.fulfill({
          json: {
            snapshot_id: receipts[1],
            event_ids: ["fixture-recorded-activity"],
            next_offset: null,
          },
        });
        return true;
      }
      if (url.pathname === "/api/sentence-study/profile") {
        expect(route.request().method()).toBe("GET");
        const acquiredPhase = phase;
        requests.push({ phase, lane: "profile" });
        if (acquiredPhase === "held") await restBarrier;
        if (acquiredPhase === "error") {
          await route.fulfill({
            status: 503,
            json: { detail: "private backend diagnostic" },
          });
          return true;
        }
        const cold = acquiredPhase === "cold";
        await route.fulfill({
          json: {
            total_sentences_studied: 10,
            clear_count: cold ? 8 : 9,
            unclear_count: cold ? 2 : 1,
            clear_rate: cold ? 0.8 : 0.9,
            vocab_gap_count: 1,
            grammar_gap_count: 0,
            meaning_gap_count: 0,
            collocation_gap_count: 0,
          },
        });
        return true;
      }
      if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
      return fulfillNavBootstrapRoute(route, url);
    },
  );
  try {
    await page.goto("/performance", { waitUntil: "domcontentloaded" });
    await expect(page.getByText("1h 30m", { exact: true })).toBeVisible();
    await expect(page.getByText("80%", { exact: true })).toBeVisible();
    await expect(detailDay).toBeVisible();
    await expectAnnualMinutes("10m");
    // Establish the committed active snapshot and independent profile before
    // aging/restart; four rendered views no longer mean four disposable rows.
    await expect
      .poll(async () => {
        const local = await readCommittedLocalData(page);
        return {
          active: local.checkpoints.filter(
            (row) =>
              row.id === "statistics:active:UTC" && row.coverage === "complete",
          ).length,
          days: local.records.filter(
            (row) => row.collection === "statistics-days",
          ).length,
          inclusions: local.records.filter(
            (row) => row.collection === "statistics-inclusions",
          ).length,
          profile: local.records.filter(
            (row) =>
              row.collection === "resource-snapshots" &&
              row.id.includes("statistics-profile-v1"),
          ).length,
        };
      })
      .toEqual({ active: 1, days: 1, inclusions: 1, profile: 1 });
    await expectPersistedStats(page, "00000000-0000-4000-8000-000000000001", 8);
    await page.clock.fastForward(61_000);
    phase = "held";
    try {
      await reloadWithControlledCacheRestoration(
        page,
        () =>
          requests
            .filter((item) => item.phase === "held")
            .map((item) => item.lane)
            .sort(),
        ["profile", "snapshot"],
      );
      await expect
        .poll(() =>
          requests
            .filter((item) => item.phase === "held")
            .map((item) => item.lane)
            .sort(),
        )
        .toEqual(["profile", "snapshot"]);
      await expect(page.getByText("1h 30m", { exact: true })).toBeVisible();
      await expect(page.getByText("80%", { exact: true })).toBeVisible();
      await expect(detailDay).toBeVisible();
      await expectAnnualMinutes("10m");
      const before = (await readCommittedLocalData(page)).checkpoints.find(
        (row) => row.id === "statistics:active:UTC",
      )!;
      // Restore never republishes or renews a snapshot before acquisition commits.
      expect(before.snapshot).toBe("00000000-0000-4000-8000-000000000001");
      releaseTotals();
      await expect(page.getByText("2h", { exact: true })).toBeVisible();
      await expect(page.getByText("80%", { exact: true })).toBeVisible();
      // The numerical windows are one atomic snapshot, while profile remains an
      // independent owner. Neither waits for the other's held validation.
      await expectAnnualMinutes("20m");
    } finally {
      releaseTotals();
      releaseRest();
    }
    await expect(page.getByText("90%", { exact: true })).toBeVisible();
    await expect(detailDay).toBeVisible();
    await expectAnnualMinutes("20m");
    await expectPersistedStats(page, "00000000-0000-4000-8000-000000000002", 9);
    await page.clock.fastForward(61_000);
    phase = "error";
    await page.reload();
    await expect
      .poll(() =>
        requests
          .filter((item) => item.phase === "error")
          .map((item) => item.lane)
          .sort(),
      )
      .toEqual(["profile", "snapshot"]);
    await expect(
      page.getByText("Your previous insights are still shown.", {
        exact: true,
      }),
    ).toHaveCount(0);
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(
      page.getByRole("button", {
        name: "Refresh learning insights",
        exact: true,
      }),
    ).toHaveCount(0);
    await expect(page.getByText("Couldn't update your stats.")).toHaveCount(0);
    await expect(page.getByText("2h", { exact: true })).toBeVisible();
    await expect(page.getByText("90%", { exact: true })).toBeVisible();
    await expect(page.getByText("private backend diagnostic")).toHaveCount(0);
    await expectPersistedStats(page, "00000000-0000-4000-8000-000000000002", 9);
    phase = "recovered";
    await page.reload();
    await expect
      .poll(() =>
        requests
          .filter(
            (item) => item.phase === "recovered" && item.lane !== "receipts",
          )
          .map((item) => item.lane)
          .sort(),
      )
      .toEqual(["profile", "snapshot"]);
    await expect(page.getByText("3h", { exact: true })).toBeVisible();
    await expectPersistedStats(page, "00000000-0000-4000-8000-000000000003", 9);
    await expect(page.getByRole("alert")).toHaveCount(0);
  } finally {
    releaseTotals();
    releaseRest();
  }
});
