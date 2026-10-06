import { afterEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { apiGet, apiPost, ApiError } from "@lumoralingo/api";
import { createSqliteLocalDataStorage } from "../sqliteStorage";
import type { LocalReadContext } from "../contracts";
import type { CacheSqlConnection } from "../../clientCache/sqliteStorage";
import { createCacheScope } from "../../clientCache/identity";
import { projectedRecord } from "../records";
import { buildReviewActiveAnalyticsEvent } from "../../utils/reviewActivityTracker";
import { activityRecord } from "./activity";
import {
  aggregateStatisticsDays,
  projectDailyActivity,
  projectStatisticsSnapshot,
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
    receipt_rows: receiptRows,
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
const event = (id: string) =>
  activityRecord({
    delivered: false,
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
    await synchronizeStatistics(ctx, "UTC"); // metadata
    await synchronizeStatistics(ctx, "UTC"); // daily
    await synchronizeStatistics(ctx, "UTC"); // first receipts
    expect(
      (await resource().read(ctx)).data?.totals.study_time.total_seconds,
    ).toBe(250);
    await ctx.commit({ origin: "local", upserts: [event("event:new")] });
    await finish(ctx);
    expect(
      (await resource().read(ctx)).data?.totals.study_time.total_seconds,
    ).toBe(251);
    expect(vi.mocked(apiGet).mock.calls).toHaveLength(2);
    // Delivery status was never changed: exact inclusion, not transport ack,
    // suppresses all 250 already included contributions.
  });

  it("merges milliseconds before flooring and shifts an offline window as partial", async () => {
    const ctx = await context();
    vi.mocked(apiPost).mockResolvedValue(snapshot(undefined, 0, 0, 900));
    await finish(ctx);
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
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-10-05T12:00:00Z"));
    const tomorrow = await resource("2026-10-05").read(ctx);
    expect(tomorrow.complete).toBe(false);
    expect(tomorrow.data?.asOf).toBe(asOf);
    expect(
      tomorrow.data?.detail.daily.some((row) => row.date === "2026-10-05"),
    ).toBe(false);
  });

  it("keeps the active snapshot when a partial acquisition expires", async () => {
    const ctx = await context();
    const first = snapshot();
    vi.mocked(apiPost).mockResolvedValue(first);
    await finish(ctx);
    const next = snapshot("00000000-0000-4000-8000-000000000002", 10, 1);
    vi.mocked(apiPost).mockResolvedValue(next);
    await synchronizeStatistics(ctx, "UTC");
    await synchronizeStatistics(ctx, "UTC");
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
