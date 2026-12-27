import {
  apiGet,
  apiPost,
  apiPut,
  ApiError,
  RequestTimeoutError,
  runWithRequestDeadline,
} from "@noquitlingo/api";
import { getCalendarDateKey, resolveTimeZone } from "@noquitlingo/i18n";
import {
  enabledLanguages,
  isLearningLanguage,
  type LearningLanguage,
} from "@noquitlingo/language-core";
import {
  projectPerformanceTotals,
  type PerformanceData,
  type StatisticsDetail,
  type StatisticsPeriod,
} from "../../clientCache/resources/statistics";
import { cacheSafeResourceUrl } from "../../clientCache/resources/navigation";
import type { PerformanceGranularity } from "../../utils/performanceGranularity";
import {
  LocalDataError,
  type LocalReadContext,
  type LocalResource,
  type LocalCursor,
  type LocalCheckpoint,
} from "../contracts";
import {
  projectedRecord,
  readRecord,
  readRecords,
  readLocalWindow,
} from "../records";
import type { LocalDataRuntime } from "../runtime";
import type { SavedActivity } from "./activity";
import type { SavedReviewActivity } from "./reviewActivity";
import type { SavedPodcastEpisode } from "./podcast";
import type { CachedPodcastFeed } from "../../clientCache/resources/podcastCatalog";
import { roundHalfEven } from "./podcastActivity";
import { defineFeatureData } from "../registry";
import { newReadingProgressWriteId } from "../../utils/readingProgressOutbox";
import { ACTIVITY_REVISION_CHECKPOINT } from "../changes";

export const statisticsData = defineFeatureData({
  id: "statistics",
  preparation: {
    mode: "coordinated",
    owner: "registerStatisticsPreparation",
    detail:
      "Acquire bounded immutable daily/feed/inclusion pages, then publish the complete snapshot and prune superseded artifacts.",
  },
  resources: [
    {
      id: "daily",
      policy: "synced-records",
      owner: "statistics-daily",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
    },
    {
      id: "daily-feeds",
      policy: "synced-records",
      owner: "statistics-daily",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
    },
    {
      id: "profile",
      policy: "synced-records",
      owner: "statistics-profile",
      representation: 2,
      platforms: ["mobile", "desktop", "browser"],
    },
  ],
  commands: [],
});
/** Immutable acquisition expiry is local preparation state, not an admission
 * response. It never revokes access to an already published report. */
export class StatisticsSnapshotExpiredError extends Error {
  readonly status = 410;
  constructor() {
    super("Statistics snapshot expired");
    this.name = "StatisticsSnapshotExpiredError";
  }
}
const fields = [
  "reading",
  "sentence_study",
  "voice",
  "visual_reading",
  "youtube",
  "podcast_normal",
  "podcast_intensive",
  "podcast",
  "sentence_review_ms",
  "article_review_ms",
  "podcast_review_ms",
] as const;
const reviewKinds = ["sentence", "article", "podcast"] as const;
export type DailyActivity = { date: string } & Record<
  (typeof fields)[number],
  number
>;
interface DailyFeed {
  date: string;
  feed_id: number;
  title: string;
  image_url: string | null;
  normal_seconds: number;
  intensive_seconds: number;
}
interface WindowContract {
  days: number;
  start_inclusive: string;
  end_inclusive: string;
  feed_start_inclusive: string;
  boundary_through: string;
  boundary_days: DailyActivity[];
  sentence_review_ms: number;
  article_review_ms: number;
  podcast_review_ms?: number;
  totals: PerformanceData;
}
export interface StatisticsLearningSummary {
  learning_language: LearningLanguage;
  mastered_words: number;
  mastered_phrases: number;
  looked_up_words: number;
  looked_up_phrases: number;
  proficiency_score: number | null;
  reading_speed_wpm: number | null;
  average_stability_days: number | null;
  due_reviews: number;
}

export interface StatisticsSnapshot {
  snapshot_id: string;
  learning_summaries: StatisticsLearningSummary[];
  as_of: string;
  timezone: string;
  coverage_start: string;
  coverage_end: string;
  daily: DailyActivity[];
  windows: WindowContract[];
  receipt_rows: number;
  feed_rows: number;
  included_event_ids?: string[];
  candidate_event_count: number;
}
interface AcquisitionSnapshot extends StatisticsSnapshot {
  reconciliation: {
    active: string | null;
    activity: string | null;
    refresh: string | null;
    carry: boolean;
  };
}
const object = (input: unknown): Record<string, unknown> => {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new LocalDataError("invalid-data");
  return input as Record<string, unknown>;
};
const string = (input: unknown): string => {
  if (typeof input !== "string" || input.length > 4096)
    throw new LocalDataError("invalid-data");
  return input;
};
const number = (input: unknown): number => {
  if (!Number.isSafeInteger(input) || Number(input) < 0)
    throw new LocalDataError("invalid-data");
  return Number(input);
};
const date = (input: unknown): string => {
  const value = string(input);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    throw new LocalDataError("invalid-data");
  return value;
};
const array = (input: unknown, maximum: number): unknown[] => {
  if (!Array.isArray(input) || input.length > maximum)
    throw new LocalDataError("invalid-data");
  return input;
};
export const projectDailyActivity = (input: unknown): DailyActivity => {
  const row = object(input);
  return {
    date: date(row.date),
    ...Object.fromEntries(
      fields.map((field) => [field, number(row[field] ?? 0)]),
    ),
  } as DailyActivity;
};
function optionalMeasurement(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
    throw new LocalDataError("invalid-data");
  return value;
}

// One account-wide acquisition freezes all languages. Never add together
// different vocabularies, or reconcile a live review count as activity time.
function learningSummaries(input: unknown): StatisticsLearningSummary[] {
  const seen = new Set<LearningLanguage>();
  return array(input, enabledLanguages.length).map((value) => {
    const row = object(value);
    const language = row.learning_language;
    if (!isLearningLanguage(language) || seen.has(language))
      throw new LocalDataError("invalid-data");
    seen.add(language);
    return {
      learning_language: language,
      mastered_words: number(row.mastered_words),
      mastered_phrases: number(row.mastered_phrases),
      looked_up_words: number(row.looked_up_words),
      looked_up_phrases: number(row.looked_up_phrases),
      proficiency_score: optionalMeasurement(row.proficiency_score),
      reading_speed_wpm:
        row.reading_speed_wpm === null ? null : number(row.reading_speed_wpm),
      average_stability_days: optionalMeasurement(row.average_stability_days),
      due_reviews: number(row.due_reviews),
    };
  });
}

export function projectStatisticsSnapshot(input: unknown): StatisticsSnapshot {
  const row = object(input);
  if (
    row.units !== "seconds-review-milliseconds" ||
    row.week_start !== "monday" ||
    row.content_date_semantics !== "recorded-local-date" ||
    row.event_date_semantics !== "requested-timezone"
  )
    throw new LocalDataError("invalid-data");
  const windows = array(row.windows, 3).map((input): WindowContract => {
    const row = object(input),
      days = number(row.days);
    if (![30, 84, 365].includes(days)) throw new LocalDataError("invalid-data");
    return {
      days,
      start_inclusive: date(row.start_inclusive),
      end_inclusive: date(row.end_inclusive),
      feed_start_inclusive: date(row.feed_start_inclusive),
      boundary_through: date(row.boundary_through),
      boundary_days: array(row.boundary_days, 2).map(projectDailyActivity),
      sentence_review_ms: number(row.sentence_review_ms),
      article_review_ms: number(row.article_review_ms),
      podcast_review_ms: number(row.podcast_review_ms ?? 0),
      totals: projectPerformanceTotals(row.totals),
    };
  });
  if (new Set(windows.map((window) => window.days)).size !== 3)
    throw new LocalDataError("invalid-data");
  const id = string(row.snapshot_id);
  if (
    !/^[a-f0-9-]{36}$/.test(id) ||
    !Number.isFinite(Date.parse(string(row.as_of)))
  )
    throw new LocalDataError("invalid-data");
  return {
    snapshot_id: id,
    learning_summaries: learningSummaries(
      row.learning_summaries === undefined ? [] : row.learning_summaries,
    ),
    as_of: string(row.as_of),
    timezone: string(row.timezone),
    coverage_start: date(row.coverage_start),
    coverage_end: date(row.coverage_end),
    daily: array(row.daily, 368).map(projectDailyActivity),
    windows,
    receipt_rows: number(row.receipt_rows),
    feed_rows: number(row.feed_rows),
    candidate_event_count: number(row.candidate_event_count),
    ...(row.included_event_ids == null
      ? {}
      : {
          included_event_ids: array(row.included_event_ids, 1000).map(
            (input) => {
              const id = string(input);
              if (!/^[a-zA-Z0-9:_.-]{1,200}$/.test(id))
                throw new LocalDataError("invalid-data");
              return id;
            },
          ),
        }),
  };
}
function projectFeed(input: unknown): DailyFeed {
  const row = object(input);
  return {
    date: date(row.date),
    feed_id: number(row.feed_id),
    title: string(row.title),
    image_url: cacheSafeResourceUrl(row.image_url),
    normal_seconds: number(row.normal_seconds),
    intensive_seconds: number(row.intensive_seconds),
  };
}
const activeId = (zone: string) => `statistics:active:${zone}`;
const pendingId = (zone: string) => `statistics:pending:${zone}`;
const metaId = (id: string) => `statistics:metadata:${id}`;
const refreshId = "statistics:refresh-request";
// Bump when staged snapshot metadata or its resume cursor changes incompatibly.
const STATISTICS_ACQUISITION_VERSION = 2;
export const STATISTICS_FOCUS_REFRESH_MS = 5 * 60_000;
const STATISTICS_BACKGROUND_REFRESH_MS = 30 * 60_000;

// Preserve the HTTP 410 cause across restart; activity conflicts also clear
// the pending snapshot but remain eligible for the next acquisition turn.
function statisticsAcquisitionExpired(pending: LocalCheckpoint | null) {
  return (
    pending?.coverage === "complete" &&
    pending.snapshot === null &&
    (pending.cursor as { expired?: boolean } | null)?.expired === true
  );
}

function statisticsExpiredRetryDue(pending: LocalCheckpoint | null) {
  return pending && statisticsAcquisitionExpired(pending)
    ? pending.synchronizedAt + STATISTICS_BACKGROUND_REFRESH_MS
    : 0;
}

/** Mutation hints survive restart but never manufacture successful freshness. */
export async function requestStatisticsRefresh(
  runtime: LocalDataRuntime,
  scope: string,
) {
  const context = await runtime.context();
  if (context.scope !== scope) return;
  await context.commit({
    origin: "remote",
    checkpoint: {
      id: refreshId,
      recipe: 1,
      cursor: null,
      coverage: "complete",
      snapshot: newReadingProgressWriteId(),
      synchronizedAt: Date.now(),
    },
  });
  runtime.requestRefresh(["statistics"]);
}

async function statisticsRefreshDue(
  context: LocalReadContext,
  zone: string,
  background: boolean,
) {
  const active = await context.checkpoint(activeId(zone));
  if (!active?.snapshot) return 0;
  const snapshot = (
    await readRecord(context, "resource-snapshots", metaId(active.snapshot))
  )?.value as unknown as StatisticsSnapshot | undefined;
  if (
    !snapshot ||
    snapshot.coverage_end !== getCalendarDateKey(Date.now(), zone)
  )
    return 0;
  const requested = await context.checkpoint(refreshId);
  const activity = await context.checkpoint(ACTIVITY_REVISION_CHECKPOINT);
  const saved = active.cursor as
    { refresh?: string | null; activity?: string | null } | undefined;
  const dirty =
    (requested?.snapshot ?? null) !== (saved?.refresh ?? null) ||
    (activity?.snapshot ?? null) !== (saved?.activity ?? null);
  if (active.synchronizedAt > Date.now()) return 0;
  return (
    active.synchronizedAt +
    (background && !dirty
      ? STATISTICS_BACKGROUND_REFRESH_MS
      : STATISTICS_FOCUS_REFRESH_MS)
  );
}
export async function localActivities(context: LocalReadContext) {
  const records: Array<SavedActivity | SavedReviewActivity> = [];
  let after: LocalCursor | undefined;
  do {
    const page = await context.query({
      collection: "activity-events",
      limit: 200,
      after,
    });
    records.push(
      ...page.records.map(
        (row) => row.value as unknown as SavedActivity | SavedReviewActivity,
      ),
    );
    after = page.next ?? undefined;
  } while (after);
  return records;
}
async function acquireStatisticsSnapshot(
  context: LocalReadContext,
  zone: string,
  remoteDeadline: () => number,
): Promise<AcquisitionSnapshot> {
  const active = await context.checkpoint(activeId(zone));
  const activity = await context.checkpoint(ACTIVITY_REVISION_CHECKPOINT);
  const refresh = await context.checkpoint(refreshId);
  const events = await localActivities(context);
  const ids = events.map((event) =>
    "kind" in event ? event.event.dedupe_key : event.request.event_id,
  );
  const confirmed = new Set(
    active?.snapshot
      ? (
          await readRecords(
            context,
            "statistics-inclusions",
            ids.map((id) => `${active.snapshot}:${id}`),
          )
        ).map((row) => (row.value as { eventId: string }).eventId)
      : [],
  );
  const candidates = ids.filter((id) => !confirmed.has(id));
  let source:
    | { candidate_event_ids: string[] }
    | {
        candidate_set_id: string;
        candidate_event_count: number;
      };
  if (candidates.length <= 1000) {
    source = { candidate_event_ids: candidates };
  } else {
    let candidateSetId: string | undefined;
    for (let offset = 0; offset < candidates.length; offset += 1000) {
      const body = {
        offset,
        event_ids: candidates.slice(offset, offset + 1000),
      };
      const response = object(
        await runWithRequestDeadline(
          (signal) =>
            candidateSetId
              ? apiPut(`/api/performance/candidates/${candidateSetId}`, body, {
                  signal,
                })
              : apiPost("/api/performance/candidates", body, { signal }),
          remoteDeadline(),
          context.signal,
        ),
      );
      const id = string(response.candidate_set_id);
      if (
        !/^[a-f0-9-]{36}$/.test(id) ||
        (candidateSetId !== undefined && candidateSetId !== id) ||
        response.event_count !== Math.min(offset + 1000, candidates.length)
      )
        throw new LocalDataError("invalid-data");
      candidateSetId = id;
    }
    source = {
      candidate_set_id: candidateSetId!,
      candidate_event_count: candidates.length,
    };
  }
  const snapshot = projectStatisticsSnapshot(
    await runWithRequestDeadline(
      (signal) =>
        apiPost(
          "/api/performance/snapshots",
          { timezone: zone, ...source },
          { signal },
        ),
      remoteDeadline(),
      context.signal,
    ),
  );
  if (
    snapshot.timezone !== zone ||
    snapshot.candidate_event_count !== candidates.length ||
    snapshot.receipt_rows > candidates.length ||
    (candidates.length <= 1000
      ? snapshot.included_event_ids === undefined || snapshot.receipt_rows !== 0
      : snapshot.included_event_ids !== undefined)
  )
    throw new LocalDataError("invalid-data");
  if (snapshot.included_event_ids) {
    const allowed = new Set(candidates);
    if (
      snapshot.included_event_ids.some((id) => !allowed.has(id)) ||
      new Set(snapshot.included_event_ids).size !==
        snapshot.included_event_ids.length
    )
      throw new LocalDataError("invalid-data");
  }
  if (active?.snapshot) {
    const previous = (
      await readRecord(context, "resource-snapshots", metaId(active.snapshot))
    )?.value as unknown as StatisticsSnapshot | undefined;
    if (!previous || Date.parse(snapshot.as_of) < Date.parse(previous.as_of))
      throw new LocalDataError("conflict");
  }
  return {
    ...snapshot,
    reconciliation: {
      active: active?.snapshot ?? null,
      activity: activity?.snapshot ?? null,
      refresh: refresh?.snapshot ?? null,
      carry: confirmed.size > 0,
    },
  };
}

export async function synchronizeStatistics(
  context: LocalReadContext,
  zone: string,
  requestDeadlineMs = 15_000,
): Promise<boolean> {
  const startedAt = performance.now();
  const remoteDeadline = () => {
    // Storage waits consume acquisition time, but an already-started native
    // transaction is never raced, cancelled or abandoned by this deadline.
    const remaining = requestDeadlineMs - (performance.now() - startedAt);
    if (!(remaining > 0)) throw new RequestTimeoutError();
    return Math.min(15_000, remaining);
  };
  const pending = await context.checkpoint(pendingId(zone));
  let id = (pending?.cursor as { id?: string } | undefined)?.id;
  let snapshot =
    id && pending?.recipe === STATISTICS_ACQUISITION_VERSION
      ? ((await readRecord(context, "resource-snapshots", metaId(id)))
          ?.value as unknown as AcquisitionSnapshot | undefined)
      : undefined;
  let carriedAfter = (
    pending?.cursor as { carriedAfter?: LocalCursor } | undefined
  )?.carriedAfter;
  let carried =
    (pending?.cursor as { carried?: boolean } | undefined)?.carried ?? false;
  let dailyOffset = Number(
    (pending?.cursor as { dailyOffset?: number } | undefined)?.dailyOffset ?? 0,
  );
  let offset = Number(
    (pending?.cursor as { offset?: number } | undefined)?.offset ?? 0,
  );
  let receipts = Number(
    (pending?.cursor as { receipts?: number } | undefined)?.receipts ?? 0,
  );
  if (!snapshot || pending?.coverage === "complete") {
    snapshot = await acquireStatisticsSnapshot(context, zone, remoteDeadline);
    id = snapshot.snapshot_id;
    dailyOffset = 0;
    offset = 0;
    receipts = 0;
    carriedAfter = undefined;
    carried = !snapshot.reconciliation.carry;
    // Save metadata first so an interrupted acquisition remains discoverable by
    // the cleanup owner. Every subsequent call commits only one bounded page.
    await context.commit({
      origin: "remote",
      ifCheckpoint: [
        { id: pendingId(zone), snapshot: pending?.snapshot ?? null },
        { id: activeId(zone), snapshot: snapshot.reconciliation.active },
        {
          id: ACTIVITY_REVISION_CHECKPOINT,
          snapshot: snapshot.reconciliation.activity,
        },
      ],
      upserts: [
        projectedRecord("resource-snapshots", metaId(id), snapshot, {
          parent: "statistics",
          order: snapshot.as_of,
        }),
      ],
      checkpoint: {
        id: pendingId(zone),
        recipe: STATISTICS_ACQUISITION_VERSION,
        cursor: { id, dailyOffset, offset, receipts, carried },
        coverage: "partial",
        snapshot: id,
        synchronizedAt: Date.now(),
      },
    });
    return true;
  }
  const active = await context.checkpoint(activeId(zone));
  if (active?.snapshot === id) {
    await context.commit({
      origin: "remote",
      ifCheckpoint: { id: pendingId(zone), snapshot: id! },
      checkpoint: { ...pending!, coverage: "complete" },
    });
    return false;
  }
  const activity = await context.checkpoint(ACTIVITY_REVISION_CHECKPOINT);
  if (
    (active?.snapshot ?? null) !== snapshot.reconciliation.active ||
    (activity?.snapshot ?? null) !== snapshot.reconciliation.activity
  ) {
    await context.commit({
      origin: "remote",
      ifCheckpoint: { id: pendingId(zone), snapshot: id! },
      checkpoint: {
        ...pending!,
        cursor: null,
        snapshot: null,
        coverage: "complete",
      },
    });
    throw new LocalDataError("conflict");
  }
  const fences = [
    { id: pendingId(zone), snapshot: id! },
    { id: activeId(zone), snapshot: snapshot.reconciliation.active },
    {
      id: ACTIVITY_REVISION_CHECKPOINT,
      snapshot: snapshot.reconciliation.activity,
    },
  ];
  const checkpoint = () => ({
    id: pendingId(zone),
    recipe: STATISTICS_ACQUISITION_VERSION,
    cursor: {
      id: id!,
      dailyOffset,
      offset,
      receipts,
      carried,
      ...(carriedAfter ? { carriedAfter: { ...carriedAfter } } : {}),
    },
    coverage: "partial" as const,
    snapshot: id!,
    synchronizedAt: Date.now(),
  });
  try {
    if (!carried) {
      const page = await context.query({
        collection: "statistics-inclusions",
        parent: snapshot.reconciliation.active!,
        limit: 200,
        after: carriedAfter,
      });
      const ids = page.records.map(
        (row) => (row.value as { eventId: string }).eventId,
      );
      const present = new Set(
        (await readRecords(context, "activity-events", ids)).map(
          (row) => row.id,
        ),
      );
      carriedAfter = page.next ?? undefined;
      carried = page.next === null;
      await context.commit({
        origin: "remote",
        ifCheckpoint: fences,
        upserts: ids
          .filter((eventId) => present.has(eventId))
          .map((eventId) =>
            projectedRecord(
              "statistics-inclusions",
              `${id}:${eventId}`,
              { eventId },
              { parent: id!, order: "" },
            ),
          ),
        checkpoint: checkpoint(),
      });
      return true;
    }
    if (dailyOffset < snapshot.daily.length) {
      const rows = snapshot.daily.slice(dailyOffset, dailyOffset + 200);
      dailyOffset += rows.length;
      await context.commit({
        origin: "remote",
        ifCheckpoint: fences,
        upserts: rows.map((row) =>
          projectedRecord("statistics-days", `${id}:${row.date}`, row, {
            parent: id,
            order: row.date,
          }),
        ),
        checkpoint: checkpoint(),
      });
      return true;
    }
    if (offset < snapshot.feed_rows) {
      const response = object(
        await runWithRequestDeadline(
          (signal) =>
            apiGet(
              `/api/performance/snapshots/${id}/feeds?offset=${offset}&limit=200`,
              { signal },
            ),
          remoteDeadline(),
          context.signal,
        ),
      );
      if (response.snapshot_id !== id) throw new LocalDataError("invalid-data");
      const rows = array(response.rows, 200).map(projectFeed);
      const next = offset + rows.length;
      if (
        !rows.length ||
        next > snapshot.feed_rows ||
        response.next_offset !== (next < snapshot.feed_rows ? next : null)
      )
        throw new LocalDataError("invalid-data");
      offset = next;
      await context.commit({
        origin: "remote",
        ifCheckpoint: fences,
        upserts: rows.map((row) =>
          projectedRecord(
            "statistics-feeds",
            `${id}:${row.date}:${row.feed_id}`,
            row,
            { parent: id, order: `${row.date}:${row.feed_id}` },
          ),
        ),
        checkpoint: checkpoint(),
      });
      return true;
    }
    const receiptTotal =
      snapshot.included_event_ids?.length ?? snapshot.receipt_rows;
    if (receipts < receiptTotal) {
      const response = snapshot.included_event_ids
        ? {
            snapshot_id: id,
            event_ids: snapshot.included_event_ids.slice(
              receipts,
              receipts + 200,
            ),
            next_offset: receipts + 200 < receiptTotal ? receipts + 200 : null,
          }
        : object(
            await runWithRequestDeadline(
              (signal) =>
                apiGet(
                  `/api/performance/snapshots/${id}/receipts?offset=${receipts}&limit=200`,
                  { signal },
                ),
              remoteDeadline(),
              context.signal,
            ),
          );
      if (response.snapshot_id !== id) throw new LocalDataError("invalid-data");
      const ids = array(response.event_ids, 200).map((input) => {
        const id = string(input);
        if (!/^[a-zA-Z0-9:_.-]{1,200}$/.test(id))
          throw new LocalDataError("invalid-data");
        return id;
      });
      const next = receipts + ids.length;
      if (
        !ids.length ||
        next > receiptTotal ||
        response.next_offset !== (next < receiptTotal ? next : null)
      )
        throw new LocalDataError("invalid-data");
      if (
        (await readRecords(context, "activity-events", ids)).length !==
        ids.length
      )
        throw new LocalDataError("invalid-data");
      receipts = next;
      await context.commit({
        origin: "remote",
        ifCheckpoint: fences,
        upserts: ids.map((eventId) =>
          projectedRecord(
            "statistics-inclusions",
            `${id}:${eventId}`,
            { eventId },
            // Membership needs only the ID tie-breaker, not another long key.
            { parent: id, order: "" },
          ),
        ),
        checkpoint: checkpoint(),
      });
      return true;
    }
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 410) throw error;
    await context.commit({
      origin: "remote",
      ifCheckpoint: { id: pendingId(zone), snapshot: id! },
      checkpoint: {
        ...checkpoint(),
        cursor: { expired: true },
        coverage: "complete",
        snapshot: null,
      },
    });
    return true;
  }
  // Publication is a single committed pointer. A crash during preparation keeps
  // both the previous aggregates and their exact inclusion set readable.
  await context.commit({
    origin: "remote",
    ifCheckpoint: fences,
    checkpoint: {
      id: activeId(zone),
      recipe: 1,
      cursor: {
        id: id!,
        refresh: snapshot.reconciliation.refresh,
        activity: snapshot.reconciliation.activity,
      },
      coverage: "complete",
      snapshot: id!,
      synchronizedAt: Date.now(),
    },
  });
  try {
    await context.commit({
      origin: "remote",
      ifCheckpoint: { id: pendingId(zone), snapshot: id! },
      checkpoint: { ...checkpoint(), coverage: "complete" },
    });
  } catch (error) {
    // A peer may already have reserved the next acquisition after publication.
    if (!(error instanceof LocalDataError) || error.code !== "conflict")
      throw error;
  }
  return false;
}

function blank(day: string): DailyActivity {
  return {
    date: day,
    ...Object.fromEntries(fields.map((field) => [field, 0])),
  } as DailyActivity;
}
const toDate = (value: Date) => value.toISOString().slice(0, 10);
/** Same Monday/week/month boundaries and millisecond-before-rounding review
 * rule as performance_aggregations.py. Stored numerical identity has no locale. */
export function aggregateStatisticsDays(
  rows: DailyActivity[],
  granularity: PerformanceGranularity,
): StatisticsPeriod[] {
  const groups = new Map<
    string,
    DailyActivity & { period_end?: string; label?: string }
  >();
  for (const row of rows) {
    const start = new Date(`${row.date}T12:00:00Z`),
      end = new Date(start);
    if (granularity === "week") {
      start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
      end.setTime(start.getTime());
      end.setUTCDate(end.getUTCDate() + 6);
    }
    if (granularity === "month") {
      start.setUTCDate(1);
      end.setUTCMonth(end.getUTCMonth() + 1, 0);
    }
    const key = toDate(start),
      value = groups.get(key) ?? {
        ...blank(key),
        ...(granularity === "day"
          ? {}
          : {
              period_end: toDate(end),
              label: granularity === "month" ? key.slice(0, 7) : key,
            }),
      };
    for (const field of fields) value[field] += row[field] ?? 0;
    groups.set(key, value);
  }
  return [...groups.values()]
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    .map((value) => {
      const {
        sentence_review_ms,
        article_review_ms,
        podcast_review_ms,
        ...rest
      } = value;
      const sentence_review = Math.floor(sentence_review_ms / 1000),
        article_review = Math.floor(article_review_ms / 1000);
      const review =
        sentence_review + article_review + Math.floor(podcast_review_ms / 1000);
      return {
        ...rest,
        ...(value.period_end ? { period_start: value.date } : {}),
        sentence_review,
        article_review,
        review,
        total:
          value.reading +
          value.sentence_study +
          value.voice +
          value.visual_reading +
          value.youtube +
          value.podcast +
          review,
      };
    });
}
async function readStableStatistics<T>(
  context: LocalReadContext,
  checkpointId: string,
  read: (active: LocalCheckpoint | null) => Promise<T>,
): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = await context.checkpoint(checkpointId);
    const result = await read(before);
    const after = await context.checkpoint(checkpointId);
    // A superseded snapshot may be collected between any two awaited reads.
    // Never publish a mixture of its totals and a partially removed inclusion
    // set. Account retirement is fenced separately by the read context.
    if (before?.snapshot === after?.snapshot) return result;
  }
  throw new LocalDataError("conflict");
}
export function statisticsLocalResource(options: {
  timezone: string;
  days: number;
  granularity: PerformanceGranularity;
  dateKey: string;
  /** An optional warmup can yield between durable pages. A screen joining
   * its flight checks publication and resumes from the same checkpoint. */
  continuePreparation?: () => boolean;
}): LocalResource<{
  detail: StatisticsDetail;
  totals: PerformanceData;
  learningSummaries: StatisticsLearningSummary[];
  activeDays: number;
  asOf: string;
}> {
  const id = activeId(options.timezone);
  return {
    feature: "statistics",
    id,
    refreshMs: STATISTICS_FOCUS_REFRESH_MS,
    checkpoints: [id],
    queryKey: JSON.stringify([
      id,
      options.days,
      options.granularity,
      options.dateKey,
    ]),
    collections: [
      "statistics-days",
      "statistics-feeds",
      "statistics-inclusions",
      "activity-events",
      "resource-snapshots",
    ],
    shouldReread(change) {
      // Other features' summaries share this collection, not this read model.
      // Keep active-pointer publication and unknown/journal effects observable.
      if (
        !change.checkpoints?.includes(id) &&
        change.records &&
        change.collections.every(
          (collection) => collection === "resource-snapshots",
        ) &&
        !change.records.some(
          (record) =>
            record.collection === "resource-snapshots" &&
            (record.id.startsWith("statistics:metadata:") ||
              record.id === `statistics:admission:${options.timezone}`),
        )
      )
        return false;
      // Staging and collection cannot change the active report. Reprojecting
      // for every batch only competes with acquisition/maintenance.
      return !(
        (change.checkpoints?.includes(pendingId(options.timezone)) ||
          change.checkpoints?.includes("statistics:cleanup")) &&
        !change.checkpoints.includes(id) &&
        change.collections.every((collection) =>
          [
            "statistics-days",
            "statistics-feeds",
            "statistics-inclusions",
            "resource-snapshots",
          ].includes(collection),
        )
      );
    },
    async read(context) {
      return readStableStatistics(context, id, async (active) => {
        const cursor = active?.cursor as { id: string } | undefined;
        const snapshot = cursor
          ? ((
              await readRecord(context, "resource-snapshots", metaId(cursor.id))
            )?.value as unknown as StatisticsSnapshot | undefined)
          : undefined;
        if (!snapshot || !cursor) return { complete: false };
        const window = snapshot.windows.find(
          (window) => window.days === options.days,
        );
        if (!window) return { complete: false };
        const shifted = options.dateKey !== snapshot.coverage_end;
        const cutoff =
          (shifted ? Date.now() : Date.parse(snapshot.as_of)) -
          options.days * 86400000;
        const feedStart = shifted
          ? new Date(cutoff).toISOString().slice(0, 10)
          : window.feed_start_inclusive;
        const instantStart = getCalendarDateKey(cutoff, options.timezone);
        // The validated immutable metadata already contains these exact daily
        // rows. Only the active pointer admits them, after every page commits.
        const days = new Map<string, DailyActivity>();
        for (const saved of snapshot.daily) {
          if (saved.date > options.dateKey) continue;
          if (!shifted) {
            if (
              saved.date > window.boundary_through &&
              saved.date <= window.end_inclusive
            )
              days.set(saved.date, { ...saved });
            continue;
          }
          if (saved.date < feedStart && saved.date < instantStart) continue;
          const row = { ...saved };
          if (row.date < feedStart) {
            for (const field of [
              "reading",
              "sentence_study",
              "visual_reading",
              "youtube",
              "podcast_normal",
              "podcast_intensive",
              "podcast",
            ] as const)
              row[field] = 0;
          }
          // Daily totals cannot recover a new rolling timestamp boundary. Keep
          // only known interior Voice/Review data and mark this window partial.
          // Missing boundary/new-day history is never asserted to be zero.
          if (row.date <= instantStart) {
            row.voice = 0;
            for (const kind of reviewKinds) row[`${kind}_review_ms`] = 0;
          }
          days.set(row.date, row);
        }
        if (!shifted)
          for (const row of window.boundary_days)
            days.set(row.date, { ...row });
        const totals = JSON.parse(
          JSON.stringify(window.totals),
        ) as PerformanceData;
        const serverReview = {
          sentence: window.sentence_review_ms,
          article: window.article_review_ms,
          podcast: window.podcast_review_ms ?? 0,
        };
        if (shifted) {
          const raw = blank(options.dateKey);
          for (const row of days.values())
            for (const field of fields) raw[field] += row[field] ?? 0;
          for (const kind of reviewKinds)
            serverReview[kind] = raw[`${kind}_review_ms`];
          const sentence_review = Math.floor(serverReview.sentence / 1000),
            article_review = Math.floor(serverReview.article / 1000);
          const breakdown = {
            reading: raw.reading,
            sentence_study: raw.sentence_study,
            visual_reading: raw.visual_reading,
            youtube: raw.youtube,
            voice: raw.voice,
            podcast: raw.podcast,
            sentence_review,
            article_review,
            review:
              sentence_review +
              article_review +
              Math.floor(serverReview.podcast / 1000),
          };
          const total =
            raw.reading +
            raw.sentence_study +
            raw.visual_reading +
            raw.youtube +
            raw.voice +
            raw.podcast +
            breakdown.review;
          totals.study_time = {
            total_seconds: total,
            total_minutes: roundHalfEven(total / 60),
            breakdown,
          };
        }
        const events = await localActivities(context);
        const included = new Set(
          (
            await readRecords(
              context,
              "statistics-inclusions",
              events.map(
                (event) =>
                  `${cursor.id}:${"kind" in event ? event.event.dedupe_key : event.request.event_id}`,
              ),
            )
          ).map((row) => (row.value as { eventId: string }).eventId),
        );
        const pendingPodcast = new Map<string, number>();
        const reviewMilliseconds = { sentence: 0, article: 0, podcast: 0 };
        for (const event of events) {
          if ("kind" in event) {
            if (included.has(event.event.dedupe_key)) continue;
            const instant = Date.parse(event.event.occurred_at);
            if (instant < cutoff) continue;
            const date = getCalendarDateKey(instant, options.timezone);
            if (date > options.dateKey) continue;
            const row = days.get(date) ?? blank(date);
            const reviewKind = event.event.attributes.review_kind;
            const kind =
              reviewKind === "podcast_clip"
                ? "podcast"
                : reviewKind === "article"
                  ? "article"
                  : "sentence";
            const field = `${kind}_review_ms` as const;
            row[field] = (row[field] ?? 0) + event.event.duration_ms;
            reviewMilliseconds[kind] += event.event.duration_ms;
            days.set(date, row);
            continue;
          }
          if (included.has(event.request.event_id)) continue;
          const request = event.request;
          const field =
            request.source_type === "comic" ? "visual_reading" : request.mode;
          const podcast =
            field === "podcast_normal" || field === "podcast_intensive";
          for (const contribution of event.contributions ?? [
            { date: request.local_date, seconds: request.active_seconds_delta },
          ]) {
            if (
              contribution.date < feedStart ||
              contribution.date > options.dateKey
            )
              continue;
            const row = days.get(contribution.date) ?? blank(contribution.date);
            row[field] += contribution.seconds;
            if (podcast) {
              row.podcast += contribution.seconds;
              pendingPodcast.set(
                request.source_id,
                (pendingPodcast.get(request.source_id) ?? 0) +
                  contribution.seconds,
              );
            }
            days.set(row.date, row);
            totals.study_time.total_seconds =
              (totals.study_time.total_seconds ?? 0) + contribution.seconds;
            totals.study_time.breakdown ??= {};
            const category = podcast ? "podcast" : field;
            totals.study_time.breakdown[category] =
              (totals.study_time.breakdown[category] ?? 0) +
              contribution.seconds;
          }
        }
        for (const kind of reviewKinds) {
          const serverMilliseconds = serverReview[kind];
          const seconds =
            Math.floor((serverMilliseconds + reviewMilliseconds[kind]) / 1000) -
            Math.floor(serverMilliseconds / 1000);
          totals.study_time.total_seconds =
            (totals.study_time.total_seconds ?? 0) + seconds;
          totals.study_time.breakdown ??= {};
          if (kind !== "podcast") {
            const field = `${kind}_review`;
            totals.study_time.breakdown[field] =
              (totals.study_time.breakdown[field] ?? 0) + seconds;
          }
          totals.study_time.breakdown.review =
            (totals.study_time.breakdown.review ?? 0) + seconds;
        }
        totals.study_time.total_minutes = roundHalfEven(
          (totals.study_time.total_seconds ?? 0) / 60,
        );
        const feeds = (
          await readLocalWindow(
            context,
            {
              collection: "statistics-feeds",
              parent: cursor.id,
              // Feed order is `YYYY-MM-DD:feedId`: the bare start date is
              // strictly before every row on that date, including the first.
              after: { order: feedStart, id: cursor.id },
            },
            snapshot.feed_rows,
          )
        ).records.map((row) => row.value as unknown as DailyFeed);
        const channels = new Map<
          number,
          StatisticsDetail["podcast_channels"][number]
        >();
        for (const row of feeds) {
          if (row.date < feedStart || row.date > options.dateKey) continue;
          const previous = channels.get(row.feed_id) ?? {
            feed_id: row.feed_id,
            title: row.title,
            image_url: row.image_url,
            total_seconds: 0,
            total_minutes: 0,
          };
          previous.total_seconds += row.normal_seconds + row.intensive_seconds;
          channels.set(row.feed_id, previous);
        }
        const episodes = (
          await readRecords(context, "podcast-episodes", [
            ...pendingPodcast.keys(),
          ])
        ).map((row) => row.value as unknown as SavedPodcastEpisode);
        const feedMetadata = new Map(
          (
            await readRecords(
              context,
              "podcast-feeds",
              episodes.map((episode) => String(episode.feed_id)),
            )
          ).map((row) => [row.id, row.value as unknown as CachedPodcastFeed]),
        );
        for (const episode of episodes) {
          const feed = feedMetadata.get(String(episode.feed_id));
          if (!feed) continue; // Unknown channel metadata is not a zero total.
          const channel = channels.get(feed.id) ?? {
            feed_id: feed.id,
            title: feed.title,
            image_url: feed.image_url ?? null,
            total_seconds: 0,
            total_minutes: 0,
          };
          channel.total_seconds += pendingPodcast.get(String(episode.id)) ?? 0;
          channels.set(feed.id, channel);
        }
        const rows = [...days.values()];
        // Match the heatmap's positive daily study-time definition before
        // grouping: active weeks/months are not active days.
        const calendarDays = aggregateStatisticsDays(rows, "day");
        const activeDays = calendarDays.filter((row) => row.total > 0).length;
        const daily =
          options.granularity === "day"
            ? calendarDays
            : aggregateStatisticsDays(rows, options.granularity);
        return {
          data: {
            totals,
            learningSummaries: snapshot.learning_summaries ?? [],
            activeDays,
            asOf: snapshot.as_of,
            detail: {
              daily,
              total_seconds: daily.reduce((sum, row) => sum + row.total, 0),
              podcast_channels: [...channels.values()]
                .sort(
                  (a, b) =>
                    b.total_seconds - a.total_seconds || a.feed_id - b.feed_id,
                )
                .slice(0, 10)
                .map((row) => ({
                  ...row,
                  total_minutes: roundHalfEven(row.total_seconds / 60),
                })),
              meta: {
                resolved_timezone: options.timezone,
                granularity: options.granularity,
              },
            },
          },
          complete: options.dateKey === snapshot.coverage_end,
        };
      });
    },
    async isSynchronizationComplete(context) {
      const pending = await context.checkpoint(pendingId(options.timezone));
      if (statisticsAcquisitionExpired(pending)) {
        if (context.refreshRequested) return false;
        throw new StatisticsSnapshotExpiredError();
      }
      const active = await context.checkpoint(id);
      // The active pointer is the publication receipt; the trailing preparation
      // checkpoint may still be committing after every required page is durable.
      if (
        !active?.snapshot ||
        (pending && pending.snapshot !== active.snapshot)
      )
        return false;
      const snapshot = (
        await readRecord(context, "resource-snapshots", metaId(active.snapshot))
      )?.value as unknown as StatisticsSnapshot | undefined;
      return (
        snapshot?.coverage_end === options.dateKey &&
        (await statisticsRefreshDue(context, options.timezone, false)) >
          Date.now()
      );
    },
    synchronize: async (context) => {
      const startedAt = performance.now();
      const initial = await context.checkpoint(pendingId(options.timezone));
      if (
        !context.refreshRequested &&
        initial?.coverage !== "partial" &&
        (await statisticsRefreshDue(context, options.timezone, false)) >
          Date.now()
      )
        return;
      let conflicts = 0;
      let restartedExpired = statisticsAcquisitionExpired(initial);
      while (options.continuePreparation?.() !== false) {
        // Bound acquisition between completed pages, not the lifetime of actual
        // native commits. Partial pages retain their original resumable cursor.
        const remaining = 30_000 - (performance.now() - startedAt);
        if (!(remaining > 0)) throw new RequestTimeoutError();
        let more: boolean;
        try {
          more = await synchronizeStatistics(
            context,
            options.timezone,
            remaining,
          );
        } catch (error) {
          if (
            error instanceof LocalDataError &&
            error.code === "conflict" &&
            conflicts++ < 2
          )
            continue;
          throw error;
        }
        if (!more) return;
        const pending = await context.checkpoint(pendingId(options.timezone));
        // One explicit gesture may replace an expired resumable acquisition.
        // Background/focus work never retries it, and a second expiry stops
        // within the same original deadline rather than creating a POST loop.
        if (statisticsAcquisitionExpired(pending)) {
          if (context.refreshRequested && !restartedExpired) {
            restartedExpired = true;
            continue;
          }
          throw new StatisticsSnapshotExpiredError();
        }
      }
    },
  };
}
export async function pruneStatisticsSnapshots(
  context: LocalReadContext,
): Promise<boolean> {
  const saved = await context.checkpoint("statistics:cleanup");
  let after =
    (saved?.cursor as { order: string; id: string } | null | undefined) ??
    undefined;
  const checkpoint = (cursor?: LocalCursor) => ({
    id: "statistics:cleanup",
    recipe: 1,
    cursor: cursor ? { order: cursor.order, id: cursor.id } : null,
    coverage: "partial" as const,
    snapshot: null,
    synchronizedAt: Date.now(),
  });
  const metadata = await context.query({
    collection: "resource-snapshots",
    parent: "statistics",
    limit: 200,
    after,
  });
  for (const row of metadata.records) {
    const snapshot = row.value as unknown as StatisticsSnapshot;
    const next = { order: row.order, id: row.id };
    // Age is only a collection delay, not a reader lease. Report projection
    // revalidates publication; contributions and operations are never evicted.
    if (Date.now() - Date.parse(snapshot.as_of) < 10 * 60_000) {
      after = next;
      continue;
    }
    const active = await context.checkpoint(activeId(snapshot.timezone));
    const pending = await context.checkpoint(pendingId(snapshot.timezone));
    if (
      active?.snapshot === snapshot.snapshot_id ||
      (pending?.coverage === "partial" &&
        pending.snapshot === snapshot.snapshot_id)
    ) {
      after = next;
      continue;
    }
    const ifCheckpoint = {
      id: activeId(snapshot.timezone),
      snapshot: active?.snapshot ?? null,
    };
    for (const collection of [
      "statistics-days",
      "statistics-feeds",
      "statistics-inclusions",
    ] as const) {
      const page = await context.query({
        collection,
        parent: snapshot.snapshot_id,
        limit: 200,
      });
      if (page.records.length) {
        await context.commit({
          origin: "remote",
          ifCheckpoint,
          removals: page.records.map(({ id }) => ({ collection, id })),
          // Resume this snapshot until its children are gone, even after restart.
          checkpoint: checkpoint(after),
        });
        return true;
      }
    }
    await context.commit({
      origin: "remote",
      ifCheckpoint,
      removals: [{ collection: row.collection, id: row.id }],
      checkpoint: checkpoint(next),
    });
    return true;
  }
  // Protected first-page rows must not hide eligible snapshots further on.
  // Reset at the end so later passes reconsider newly superseded/aged rows.
  if (metadata.next || saved?.cursor)
    await context.commit({
      origin: "remote",
      checkpoint: checkpoint(metadata.next ?? undefined),
    });
  return metadata.next !== null;
}
export function registerStatisticsPreparation(runtime: LocalDataRuntime) {
  const removeCleanup = runtime.registerRecipe({
    id: "statistics:cleanup",
    feature: "statistics",
    kind: "metadata",
    localOnly: true,
    run: pruneStatisticsSnapshots,
  });
  const removeHistory = runtime.registerRecipe({
    id: "statistics:history",
    feature: "statistics",
    kind: "metadata",
    refreshMs: STATISTICS_BACKGROUND_REFRESH_MS,
    run: async (context) => {
      const zone = resolveTimeZone();
      const resource = statisticsLocalResource({
        timezone: zone,
        days: 365,
        granularity: "month",
        dateKey: getCalendarDateKey(Date.now(), zone),
      });
      const pending = await context.checkpoint(pendingId(zone));
      const retryAt = statisticsExpiredRetryDue(pending);
      if (retryAt > Date.now()) return { nextRunAt: retryAt };
      const due = await statisticsRefreshDue(context, zone, true);
      if (pending?.coverage !== "partial" && due > Date.now())
        return { nextRunAt: due };
      let more = false;
      await runtime.synchronize(
        {
          ...resource,
          isSynchronizationComplete: undefined,
          synchronize: async (ctx) => {
            more = await synchronizeStatistics(ctx, zone);
          },
        },
        true,
      );
      const expiredRetryAt = statisticsExpiredRetryDue(
        await context.checkpoint(pendingId(zone)),
      );
      if (expiredRetryAt > Date.now()) return { nextRunAt: expiredRetryAt };
      return more
        ? true
        : { nextRunAt: await statisticsRefreshDue(context, zone, true) };
    },
  });
  const removePublicationObserver = runtime.subscribe((change) => {
    if (change?.checkpoints?.some((id) => id.startsWith("statistics:active:")))
      runtime.wakeRecipe("statistics:cleanup");
  });
  return () => {
    removePublicationObserver();
    removeCleanup();
    removeHistory();
  };
}
