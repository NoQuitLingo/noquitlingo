import { afterEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { apiGet, apiPost, ApiError } from "@lumoralingo/api";
import { createSqliteLocalDataStorage } from "../sqliteStorage";
import type { LocalReadContext } from "../contracts";
import type { CacheSqlConnection } from "../../clientCache/sqliteStorage";
import { createCacheScope } from "../../clientCache/identity";
import { projectedRecord, readRecord } from "../records";
import { buildReviewActiveAnalyticsEvent } from "../../utils/reviewActivityTracker";
import { activityRecord } from "./activity";
import {
  aggregateStatisticsDays,
  projectDailyActivity,
  projectStatisticsSnapshot,
  pruneStatisticsSnapshots,
  statisticsLocalResource,
  synchronizeStatistics,
} from "./statistics";

vi.mock("@lumoralingo/api", async (original) => ({
  ...(await original<typeof import("@lumoralingo/api")>()),
  apiGet: vi.fn(),
  apiPost: vi.fn(),
}));
const databases: DatabaseSync[] = [];
afterEach(() => {
  databases.splice(0).forEach((db) => db.close());
  vi.restoreAllMocks();
  vi.mocked(apiGet).mockReset();
  vi.mocked(apiPost).mockReset();
});
async function context(): Promise<LocalReadContext> {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  const sql: CacheSqlConnection = {
    async run(query, values = []) {
      db.prepare(query).run(...values);
    },
    async all<T>(query: string, values = []) {
      return db.prepare(query).all(...values) as T[];
    },
  };
  const storage = await createSqliteLocalDataStorage({
    ...sql,
    async transaction(work) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = await work(sql);
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  });
  const scope = createCacheScope("https://backend.test", "account"),
    generation = await storage.admit(scope);
  return {
    scope,
    signal: new AbortController().signal,
    query: (query) => storage.query(scope, query),
    checkpoint: (id) => storage.checkpoint(scope, id),
    commit: (batch) => storage.apply(scope, generation, batch),
  };
}
const asOf = "2026-10-04T12:00:00Z";
function snapshot(
  id = "00000000-0000-4000-8000-000000000001",
  reading = 0,
  receiptRows = 0,
  reviewMs = 0,
) {
  return {
    snapshot_id: id,
    as_of: asOf,
    timezone: "UTC",
    units: "seconds-review-milliseconds",
    week_start: "monday",
    content_date_semantics: "recorded-local-date",
    event_date_semantics: "requested-timezone",
    coverage_start: "2025-10-04",
    coverage_end: "2026-10-04",
    receipt_rows: 0,
    included_event_ids:
      receiptRows === 1
        ? ["event:one"]
        : Array.from({ length: receiptRows }, (_, i) => `event:${i}`),
    candidate_event_count: receiptRows,
    feed_rows: 0,
    daily: [
      projectDailyActivity({
        date: "2026-10-04",
        reading,
        sentence_review_ms: reviewMs,
      }),
    ],
    windows: [30, 84, 365].map((days) => {
      const start = new Date(Date.parse(asOf) - days * 86400000)
        .toISOString()
        .slice(0, 10);
      return {
        days,
        start_inclusive: start,
        end_inclusive: "2026-10-04",
        feed_start_inclusive: start,
        boundary_through: start,
        boundary_days: [],
        sentence_review_ms: reviewMs,
        article_review_ms: 0,
        totals: {
          study_time: {
            total_seconds: reading + Math.floor(reviewMs / 1000),
            total_minutes: 0,
            breakdown: {
              reading,
              sentence_review: Math.floor(reviewMs / 1000),
              review: Math.floor(reviewMs / 1000),
            },
          },
          reading_stats: { total_words: 0, articles_count: 0 },
        },
      };
    }),
  };
}
const resource = (dateKey = "2026-10-04") =>
  statisticsLocalResource({
    timezone: "UTC",
    days: 30,
    granularity: "day",
    dateKey,
  });
async function finish(ctx: LocalReadContext) {
  // A test timeout exposes accidental non-termination; no hidden page cap.
  while (await synchronizeStatistics(ctx, "UTC")) {
    /* Resume bounded pages. */
  }
}
const event = (id: string, delivered = false) =>
  activityRecord({
    delivered,
    request: {
      event_id: id,
      source_type: "epub",
      source_id: "book:unit",
      mode: "reading",
      local_date: "2026-10-04",
      active_seconds_delta: 1,
    },
  });

describe("statistics snapshot publication", () => {
  it("publishes one validated learning summary per language without changing activity totals", async () => {
    const ctx = await context();
    const summary = {
      learning_language: "en",
      mastered_words: 4,
      mastered_phrases: 2,
      looked_up_words: 8,
      looked_up_phrases: 1,
      proficiency_score: 0.8,
      reading_speed_wpm: null,
      average_stability_days: 1.7,
      due_reviews: 5,
    };
    const report = {
      ...snapshot(undefined, 60),
      learning_summaries: [{ ...summary, private: "not persisted" }],
    };
    vi.mocked(apiPost).mockResolvedValue(report);
    await finish(ctx);
    const { data } = await resource().read(ctx);
    expect(data?.learningSummaries).toEqual([summary]);
    expect(data?.totals.study_time.total_seconds).toBe(60);
    for (const invalid of [
      [summary, summary],
      [{ ...summary, learning_language: "und" }],
      [{ ...summary, due_reviews: -1 }],
    ])
      expect(() =>
        projectStatisticsSnapshot({ ...report, learning_summaries: invalid }),
      ).toThrow();
  });

  it("counts distinct active dates within each window before grouping weeks or months", async () => {
    const ctx = await context();
    const report = snapshot();
    report.daily = [
      projectDailyActivity({ date: "2025-09-30", reading: 60 }),
      projectDailyActivity({ date: "2025-10-05", sentence_study: 60 }),
      projectDailyActivity({ date: "2026-08-01", youtube: 60 }),
      projectDailyActivity({ date: "2026-10-01", reading: 60, voice: 60 }),
      projectDailyActivity({
        date: "2026-10-02",
        podcast_normal: 60,
        podcast: 60,
      }),
      projectDailyActivity({ date: "2026-10-03", article_review_ms: 1000 }),
      projectDailyActivity({ date: "2026-10-04" }),
      projectDailyActivity({ date: "2026-10-05", reading: 60 }),
    ];
    vi.mocked(apiPost).mockResolvedValue(report);
    await finish(ctx);
    for (const [days, granularity, expected] of [
      [30, "day", 3],
      [84, "week", 4],
      [365, "month", 5],
    ] as const) {
      const result = await statisticsLocalResource({
        timezone: "UTC",
        dateKey: "2026-10-04",
        days,
        granularity,
      }).read(ctx);
      expect(result.data?.activeDays).toBe(expected);
    }
    await ctx.commit({
      origin: "local",
      upserts: [event("event:same-day"), event("event:another-session")],
    });
    expect((await resource().read(ctx)).data?.activeDays).toBe(4);
  });

  it("reads only the selected feed window and reuses the published daily payload", async () => {
    const ctx = await context();
    const report = { ...snapshot(undefined, 120), feed_rows: 3 };
    vi.mocked(apiPost).mockResolvedValue(report);
    vi.mocked(apiGet).mockResolvedValue({
      snapshot_id: report.snapshot_id,
      next_offset: null,
      rows: ["2026-09-03", "2026-09-04", "2026-10-04"].map((date) => ({
        date,
        feed_id: 1,
        title: "Test",
        image_url: null,
        normal_seconds: 30,
        intensive_seconds: 0,
      })),
    });
    await finish(ctx);
    const read = { days: 0, feeds: 0 };
    const result = await resource().read({
      ...ctx,
      async query(input) {
        const page = await ctx.query(input);
        if (input.collection === "statistics-days")
          read.days += page.records.length;
        if (input.collection === "statistics-feeds")
          read.feeds += page.records.length;
        return page;
      },
    });
    expect(result.data?.detail.total_seconds).toBe(120);
    expect(result.data?.detail.podcast_channels[0]?.total_seconds).toBe(60);
    expect(read).toEqual({ days: 0, feeds: 2 });
  });

  it("rebuilds an outdated acquisition without losing the published report or local activity", async () => {
    const ctx = await context();
    const first = snapshot();
    vi.mocked(apiPost).mockResolvedValue(first);
    await finish(ctx);
    const abandonedId = "00000000-0000-4000-8000-000000000002";
    const pendingActivity = event("event:pending");
    const outdated = {
      id: "statistics:pending:UTC",
      recipe: 1,
      cursor: { id: abandonedId },
      coverage: "partial" as const,
      snapshot: abandonedId,
      synchronizedAt: Date.parse(asOf),
    };
    await ctx.commit({
      origin: "local",
      upserts: [
        pendingActivity,
        projectedRecord(
          "resource-snapshots",
          `statistics:metadata:${abandonedId}`,
          { obsolete: true },
          { parent: "statistics", order: asOf },
        ),
      ],
      checkpoint: outdated,
    });

    vi.mocked(apiPost).mockRejectedValue(new ApiError(503, "unavailable"));
    await expect(synchronizeStatistics(ctx, "UTC")).rejects.toMatchObject({
      status: 503,
    });
    expect(await ctx.checkpoint("statistics:pending:UTC")).toEqual(outdated);

    const next = snapshot("00000000-0000-4000-8000-000000000003");
    vi.mocked(apiPost).mockResolvedValue({
      ...next,
      candidate_event_count: 1,
      daily: [projectDailyActivity({ date: "2026-10-04", youtube: 566 })],
      windows: next.windows.map((window) => ({
        ...window,
        totals: {
          ...window.totals,
          study_time: {
            total_seconds: 566,
            total_minutes: 9,
            breakdown: { youtube: 566 },
          },
        },
      })),
    });
    await synchronizeStatistics(ctx, "UTC"); // Reserve fresh staging metadata.
    expect((await ctx.checkpoint("statistics:active:UTC"))?.snapshot).toBe(
      first.snapshot_id,
    );
    expect(await ctx.checkpoint("statistics:pending:UTC")).toMatchObject({
      recipe: 2,
      snapshot: next.snapshot_id,
      coverage: "partial",
    });
    expect(
      (await resource().read(ctx)).data?.totals.study_time.total_seconds,
    ).toBe(1);
    await finish(ctx);

    const result = await resource().read(ctx);
    expect(result.data?.detail.daily[0]).toMatchObject({
      youtube: 566,
      reading: 1,
      total: 567,
    });
    expect(
      (await readRecord(ctx, "activity-events", pendingActivity.id))?.value,
    ).toEqual(pendingActivity.value);
  });

  it("resumes cleanup past a full protected/young page and drains children before metadata", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse(asOf) + 20 * 60_000);
    const ctx = await context();
    const retained = ["UTC", "Asia/Tokyo"].flatMap((timezone) =>
      ["active", "pending"].map((kind) => ({
        id: `${timezone}:${kind}`,
        timezone,
        kind,
      })),
    );
    const firstPage = [
      ...Array.from({ length: 196 }, (_, i) =>
        projectedRecord(
          "resource-snapshots",
          `statistics:metadata:young:${i}`,
          {
            snapshot_id: `young:${i}`,
            timezone: "UTC",
            as_of: new Date(Date.now()).toISOString(),
          },
          { parent: "statistics", order: "a" },
        ),
      ),
      ...retained.map(({ id, timezone }) =>
        projectedRecord(
          "resource-snapshots",
          `statistics:metadata:${id}`,
          { snapshot_id: id, timezone, as_of: asOf },
          { parent: "statistics", order: "a" },
        ),
      ),
    ];
    await ctx.commit({ origin: "remote", upserts: firstPage });
    for (const { id, timezone, kind } of retained)
      await ctx.commit({
        origin: "remote",
        upserts: [
          projectedRecord(
            "statistics-inclusions",
            `${id}:event`,
            { eventId: "event" },
            { parent: id, order: "" },
          ),
        ],
        checkpoint: {
          id: `statistics:${kind}:${timezone}`,
          recipe: 1,
          cursor: { id },
          coverage: kind === "pending" ? "partial" : "complete",
          snapshot: id,
          synchronizedAt: Date.now(),
        },
      });
    await ctx.commit({
      origin: "remote",
      upserts: [
        projectedRecord(
          "resource-snapshots",
          "statistics:metadata:obsolete",
          { snapshot_id: "obsolete", timezone: "UTC", as_of: asOf },
          { parent: "statistics", order: "z" },
        ),
      ],
    });
    for (let start = 0; start < 201; start += 200)
      await ctx.commit({
        origin: "remote",
        upserts: Array.from({ length: Math.min(200, 201 - start) }, (_, i) =>
          projectedRecord(
            "statistics-inclusions",
            `obsolete:${start + i}`,
            { eventId: String(start + i) },
            { parent: "obsolete", order: "" },
          ),
        ),
      });

    expect(await pruneStatisticsSnapshots(ctx)).toBe(true);
    expect(await ctx.checkpoint("statistics:cleanup")).toMatchObject({
      cursor: { order: "a", id: expect.any(String) },
    });
    // The persisted cursor resumes beyond all 200 protected/young rows, but a
    // deletion turn still leaves the 201st child and its discoverable metadata.
    expect(await pruneStatisticsSnapshots(ctx)).toBe(true);
    expect(
      (
        await ctx.query({
          collection: "statistics-inclusions",
          parent: "obsolete",
          limit: 200,
        })
      ).records,
    ).toHaveLength(1);
    expect(
      await readRecord(
        ctx,
        "resource-snapshots",
        "statistics:metadata:obsolete",
      ),
    ).toBeDefined();
    expect(await pruneStatisticsSnapshots(ctx)).toBe(true);
    expect(
      await readRecord(
        ctx,
        "resource-snapshots",
        "statistics:metadata:obsolete",
      ),
    ).toBeDefined();
    while (await pruneStatisticsSnapshots(ctx)) {
      /* Resume until both children and metadata are collected. */
    }
    const metadata = await ctx.query({
      collection: "resource-snapshots",
      parent: "statistics",
      limit: 200,
    });
    expect(metadata.next).toBeNull();
    expect(metadata.records.map((row) => row.id).sort()).toEqual(
      firstPage.map((row) => row.id).sort(),
    );
    const inclusions = await ctx.query({
      collection: "statistics-inclusions",
      limit: 200,
    });
    expect(inclusions.records.map((row) => row.id).sort()).toEqual(
      retained.map(({ id }) => `${id}:event`).sort(),
    );
  });

  it("retries a projection when publication collects its old inclusions without double-counting acknowledged activity", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse(asOf) + 20 * 60_000);
    const ctx = await context();
    const first = "00000000-0000-4000-8000-000000000001";
    const second = "00000000-0000-4000-8000-000000000002";
    await ctx.commit({ origin: "local", upserts: [event("event:one", true)] });
    vi.mocked(apiPost).mockResolvedValue(snapshot(first, 10, 1));
    vi.mocked(apiGet).mockResolvedValue({
      snapshot_id: first,
      event_ids: ["event:one"],
      next_offset: null,
    });
    await finish(ctx);
    const query = ctx.query;
    let replaced = false;
    ctx.query = async (input) => {
      if (input.collection === "statistics-inclusions" && !replaced) {
        replaced = true;
        vi.mocked(apiPost).mockResolvedValue(snapshot(second, 20));
        vi.mocked(apiGet).mockResolvedValue({
          snapshot_id: second,
          event_ids: ["event:one"],
          next_offset: null,
        });
        await finish(ctx);
        while (await pruneStatisticsSnapshots(ctx)) {
          /* Collect the old report while its inclusion lookup is suspended. */
        }
        const collected = await query(input);
        expect(collected.records).toEqual([]);
        return collected;
      }
      return query(input);
    };
    const result = await resource().read(ctx);
    expect(result.complete).toBe(true);
    expect(result.data?.totals.study_time.total_seconds).toBe(20);
  });

  it("keeps the previous snapshot until every inclusion page commits, including >200 receipts", async () => {
    const ctx = await context();
    vi.mocked(apiPost).mockResolvedValue(snapshot());
    await finish(ctx);
    for (let start = 0; start < 250; start += 100)
      await ctx.commit({
        origin: "local",
        upserts: Array.from(
          { length: Math.min(100, 250 - start) },
          (_, index) => event(`event:${start + index}`),
        ),
      });
    const id = "00000000-0000-4000-8000-000000000002";
    vi.mocked(apiPost).mockResolvedValue(snapshot(id, 250, 250));
    vi.mocked(apiGet).mockImplementation(async (url) => {
      const offset = Number(
        new URL(String(url), "https://backend.test").searchParams.get("offset"),
      );
      return {
        snapshot_id: id,
        event_ids: Array.from(
          { length: Math.min(200, 250 - offset) },
          (_, index) => `event:${offset + index}`,
        ),
        next_offset: offset === 0 ? 200 : null,
      } as never;
    });
    do {
      await synchronizeStatistics(ctx, "UTC");
    } while (
      (
        (await ctx.checkpoint("statistics:pending:UTC"))?.cursor as {
          receipts?: number;
        }
      )?.receipts !== 200
    );
    expect(
      (await resource().read(ctx)).data?.totals.study_time.total_seconds,
    ).toBe(250);
    await finish(ctx);
    await ctx.commit({ origin: "local", upserts: [event("event:new")] });
    expect(
      (await resource().read(ctx)).data?.totals.study_time.total_seconds,
    ).toBe(251);
    expect(vi.mocked(apiGet).mock.calls).toHaveLength(0);
    // Delivery status was never changed: exact inclusion, not transport ack,
    // suppresses all 250 already included contributions.
  });

  it("merges milliseconds before flooring and shifts an offline window as partial", async () => {
    const ctx = await context();
    vi.mocked(apiPost).mockResolvedValue(snapshot(undefined, 0, 0, 900));
    await finish(ctx);
    expect((await resource().read(ctx)).data?.activeDays).toBe(0);
    const delta = buildReviewActiveAnalyticsEvent(
      {
        eventVersion: 2,
        sessionId: "review",
        sequence: 1,
        dedupeKey: "review-active-v2:review:1",
        durationMs: 200,
        reviewKind: "sentence",
        reviewMode: "due",
        reviewItemId: "item",
        sourceType: "epub",
        sourceId: "book",
        reason: "heartbeat",
        occurredAt: asOf,
        foreground: true,
        idle: false,
      },
      "web",
    );
    await ctx.commit({
      origin: "local",
      upserts: [
        projectedRecord("activity-events", delta.dedupe_key, {
          kind: "review",
          event: delta,
          delivered: true,
        }),
      ],
    });
    const current = await resource().read(ctx);
    expect(current.data?.totals.study_time.total_seconds).toBe(1);
    expect(current.data?.detail.daily[0].sentence_review).toBe(1);
    expect(current.data?.activeDays).toBe(1);
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-10-05T12:00:00Z"));
    const tomorrow = await resource("2026-10-05").read(ctx);
    expect(tomorrow.complete).toBe(false);
    expect(tomorrow.data?.asOf).toBe(asOf);
    expect(tomorrow.data?.activeDays).toBe(1);
    expect(
      tomorrow.data?.detail.daily.some((row) => row.date === "2026-10-05"),
    ).toBe(false);
  });

  it("keeps the active snapshot when a partial acquisition expires", async () => {
    const ctx = await context();
    const first = snapshot();
    vi.mocked(apiPost).mockResolvedValue(first);
    await finish(ctx);
    const next = {
      ...snapshot("00000000-0000-4000-8000-000000000002", 10),
      feed_rows: 1,
    };
    vi.mocked(apiPost).mockResolvedValue(next);
    await synchronizeStatistics(ctx, "UTC"); // metadata
    await synchronizeStatistics(ctx, "UTC"); // daily
    vi.mocked(apiGet).mockRejectedValue(new ApiError(410, "expired"));
    await synchronizeStatistics(ctx, "UTC");
    expect((await ctx.checkpoint("statistics:active:UTC"))?.snapshot).toBe(
      first.snapshot_id,
    );
    expect(
      (await resource().read(ctx)).data?.totals.study_time.total_seconds,
    ).toBe(0);
  });

  it("rejects invalid dates and preserves all category and week rounding semantics", () => {
    expect(() =>
      projectStatisticsSnapshot({ ...snapshot(), coverage_end: "2026-02-31" }),
    ).toThrow();
    const rows = [
      projectDailyActivity({
        date: "2026-10-03",
        reading: 1,
        sentence_study: 2,
        visual_reading: 3,
        youtube: 4,
        voice: 5,
        podcast_normal: 6,
        podcast_intensive: 7,
        podcast: 13,
        sentence_review_ms: 600,
        article_review_ms: 800,
      }),
      projectDailyActivity({
        date: "2026-10-04",
        sentence_review_ms: 600,
        article_review_ms: 800,
      }),
    ];
    expect(aggregateStatisticsDays(rows, "week")[0]).toMatchObject({
      period_start: "2026-09-28",
      period_end: "2026-10-04",
      sentence_review: 1,
      article_review: 1,
      review: 2,
      total: 30,
    });
  });
});
