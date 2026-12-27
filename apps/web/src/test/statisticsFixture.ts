import { getCalendarDateKey, resolveTimeZone } from "@noquitlingo/i18n";
import {
  synchronizeStatistics,
  statisticsLocalResource,
  type DailyActivity,
} from "@noquitlingo/shared/local-data";
import type { WebLocalFixture } from "./localDataFixture";

export const statisticsZone = () => resolveTimeZone();
export const statisticsDate = () =>
  getCalendarDateKey(Date.now(), statisticsZone());
let snapshotSequence = 0;
export const statisticsReceipts = ["committed-podcast-evidence"];
export function statisticsReceiptPage(path: string) {
  const id = path.match(/\/snapshots\/([^/]+)\/receipts/)?.[1];
  if (!id) throw new Error(`Unexpected statistics page: ${path}`);
  return { snapshot_id: id, event_ids: statisticsReceipts, next_offset: null };
}
export function statisticsSnapshot(
  input: {
    minutes?: number;
    daily?: Array<Partial<DailyActivity> & { date: string }>;
    candidates?: string[];
  } = {},
) {
  const end = statisticsDate();
  const daily = input.daily ?? [
    { date: end, reading: 300, sentence_study: 200, voice: 100 },
  ];
  const totals = {
    study_time: {
      total_minutes: input.minutes ?? 90,
      total_seconds: (input.minutes ?? 90) * 60,
    },
    reading_stats: { total_words: 1250, articles_count: 3 },
  };
  return {
    snapshot_id: `00000000-0000-4000-8000-${String(++snapshotSequence).padStart(12, "0")}`,
    as_of: new Date(Date.now()).toISOString(),
    timezone: statisticsZone(),
    units: "seconds-review-milliseconds",
    week_start: "monday",
    content_date_semantics: "recorded-local-date",
    event_date_semantics: "requested-timezone",
    coverage_start: "2025-10-01",
    coverage_end: end,
    daily,
    feed_rows: 0,
    receipt_rows: 0,
    included_event_ids: (input.candidates ?? []).filter((id) =>
      statisticsReceipts.includes(id),
    ),
    candidate_event_count: input.candidates?.length ?? 0,
    windows: [30, 84, 365].map((days) => ({
      days,
      start_inclusive: "2025-10-01",
      end_inclusive: end,
      feed_start_inclusive: "2025-10-01",
      boundary_through: "2025-10-01",
      boundary_days: [],
      sentence_review_ms: 0,
      article_review_ms: 0,
      totals,
    })),
  };
}
/** Drain the real immutable snapshot acquisition, including publication pointer. */
export async function prepareStatistics(fixture: WebLocalFixture) {
  const available = fixture.runtime.canSynchronize();
  fixture.runtime.setAvailable(true);
  const resource = {
    ...statisticsLocalResource({
      timezone: statisticsZone(),
      dateKey: statisticsDate(),
      days: 365,
      granularity: "day",
    }),
    async synchronize(context: Parameters<typeof synchronizeStatistics>[0]) {
      while (await synchronizeStatistics(context, statisticsZone())) {
        /* actual immutable acquisition */
      }
    },
  };
  // A mounted observer may already own the first bounded acquisition flight.
  // Join it, then drain the real owner until the publication pointer is readable.
  do {
    await fixture.runtime.synchronize(resource, true);
  } while (!(await resource.read(await fixture.runtime.context())).data);
  fixture.runtime.setAvailable(available);
}
