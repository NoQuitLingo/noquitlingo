import {
  DEFAULT_LEARNING_LANGUAGE,
  isLearningLanguage,
  type LearningLanguage,
} from "@lumoralingo/language-core";
import { CacheReadError } from "../errors";
import { resolveTimeZone } from "@lumoralingo/i18n";
import { fetchConditionalCacheJson } from "../conditionalJson";
import type { CacheResource } from "../types";
import { cacheSafeResourceUrl, type NavigationRequest } from "./navigation";
import type { PerformanceGranularity } from "../../utils/performanceGranularity";

type Row = Record<string, unknown>;
const invalid = (): never => {
  throw new CacheReadError("invalid-response");
};
const row = (value: unknown): Row =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Row)
    : invalid();
const number = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : invalid();
const string = (value: unknown): string =>
  typeof value === "string" ? value : invalid();
const date = (value: unknown): string => {
  const result = string(value);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(result) ||
    !Number.isFinite(Date.parse(result)) ||
    new Date(result).toISOString().slice(0, 10) !== result
  )
    invalid();
  return result;
};
const optionalNumbers = (input: Row, keys: readonly string[]) =>
  Object.fromEntries(
    keys
      .filter((key) => input[key] != null)
      .map((key) => [key, number(input[key])]),
  );
const summaryKinds = [
  "sentence_study",
  "reading",
  "voice",
  "sentence_review",
  "article_review",
  "review",
  "podcast",
  "visual_reading",
  "youtube",
];
const periodKinds = [...summaryKinds, "podcast_normal", "podcast_intensive"];

export interface PerformanceData {
  study_time: {
    total_minutes: number;
    total_seconds?: number;
    breakdown?: Record<string, number>;
  };
  reading_stats: {
    total_words: number;
    articles_count: number;
    sessions_count?: number;
    breakdown?: Record<string, number>;
  };
}
export interface ProfileData {
  learning_language: LearningLanguage;
  total_sentences_studied: number;
  clear_count: number;
  unclear_count: number;
  clear_rate: number;
  vocab_gap_count: number;
  grammar_gap_count: number;
  meaning_gap_count: number;
  collocation_gap_count: number;
}
export interface StatisticsPeriod {
  date: string;
  label?: string;
  period_start?: string;
  period_end?: string;
  total: number;
  reading: number;
  sentence_study: number;
  voice: number;
  visual_reading?: number;
  youtube?: number;
  sentence_review?: number;
  article_review?: number;
  review?: number;
  podcast?: number;
  podcast_normal?: number;
  podcast_intensive?: number;
}
export interface StatisticsDetail {
  daily: StatisticsPeriod[];
  total_seconds?: number;
  podcast_channels: Array<{
    feed_id: number;
    title: string;
    image_url: string | null;
    total_seconds: number;
    total_minutes: number;
  }>;
  meta: { resolved_timezone?: string; granularity?: PerformanceGranularity };
}

export function projectPerformanceTotals(value: unknown): PerformanceData {
  const input = row(value),
    study = row(input.study_time),
    reading = row(input.reading_stats);
  return {
    study_time: {
      total_minutes: number(study.total_minutes),
      ...optionalNumbers(study, ["total_seconds"]),
      ...(study.breakdown != null
        ? { breakdown: optionalNumbers(row(study.breakdown), summaryKinds) }
        : {}),
    },
    reading_stats: {
      total_words: number(reading.total_words),
      articles_count: number(reading.articles_count),
      ...optionalNumbers(reading, ["sessions_count"]),
      ...(reading.breakdown != null
        ? {
            breakdown: optionalNumbers(row(reading.breakdown), [
              "reading_mode",
              "sentence_study",
              "visual_reading_seconds",
              "visual_reading_pages",
              "visual_reading_sources",
            ]),
          }
        : {}),
    },
  };
}
export function projectPerformanceProfile(
  value: unknown,
  learningLanguage: LearningLanguage = DEFAULT_LEARNING_LANGUAGE,
): ProfileData {
  const input = row(value);
  if (
    !isLearningLanguage(learningLanguage) ||
    input.learning_language !== learningLanguage
  )
    invalid();
  const result = Object.fromEntries(
    [
      "total_sentences_studied",
      "clear_count",
      "unclear_count",
      "clear_rate",
      "vocab_gap_count",
      "grammar_gap_count",
      "meaning_gap_count",
      "collocation_gap_count",
    ].map((key) => [key, number(input[key])]),
  ) as Omit<ProfileData, "learning_language">;
  if (result.clear_rate > 1) invalid();
  return { learning_language: learningLanguage, ...result };
}
export function projectStatisticsDetail(value: unknown): StatisticsDetail {
  const input = row(value),
    meta = input.meta == null ? {} : row(input.meta);
  if (meta.db_error === true) throw new CacheReadError("unavailable");
  if (meta.db_error != null && typeof meta.db_error !== "boolean") invalid();
  if (!Array.isArray(input.daily) || !Array.isArray(input.podcast_channels))
    invalid();
  const daily = (input.daily as unknown[]).map((value) => {
    const item = row(value);
    return {
      date: date(item.date),
      total: number(item.total),
      reading: number(item.reading),
      sentence_study: number(item.sentence_study),
      voice: number(item.voice),
      ...optionalNumbers(item, periodKinds),
      ...(item.label != null ? { label: string(item.label) } : {}),
      ...(item.period_start != null
        ? { period_start: date(item.period_start) }
        : {}),
      ...(item.period_end != null ? { period_end: date(item.period_end) } : {}),
    };
  });
  if (
    daily.length > 366 ||
    new Set(daily.map((item) => item.date)).size !== daily.length
  )
    invalid();
  const granularity = meta.granularity;
  if (
    granularity != null &&
    !["day", "week", "month"].includes(string(granularity))
  )
    invalid();
  return {
    daily,
    ...optionalNumbers(input, ["total_seconds"]),
    podcast_channels: (input.podcast_channels as unknown[]).map((value) => {
      const item = row(value),
        id = number(item.feed_id);
      if (!Number.isSafeInteger(id) || id < 1) invalid();
      return {
        feed_id: id,
        title: string(item.title),
        image_url: cacheSafeResourceUrl(item.image_url),
        total_seconds: number(item.total_seconds),
        total_minutes: number(item.total_minutes),
      };
    }),
    meta: {
      ...(meta.resolved_timezone != null
        ? { resolved_timezone: string(meta.resolved_timezone) }
        : {}),
      ...(granularity != null
        ? { granularity: granularity as PerformanceGranularity }
        : {}),
    },
  };
}
function resource<T>(
  request: NavigationRequest,
  id: string,
  parameters: CacheResource<T>["parameters"],
  path: string,
  project: (value: unknown) => T,
): CacheResource<T> {
  return {
    domain: "statistics",
    representation: `statistics-${id}-v${id === "profile" ? 2 : 1}`,
    id,
    parameters,
    validate: (value): value is T => {
      try {
        return JSON.stringify(project(value)) === JSON.stringify(value);
      } catch {
        return false;
      }
    },
    fetch: ({ signal, validators }) =>
      fetchConditionalCacheJson({
        signal,
        validators,
        request: (init) => request(path, init),
        project,
      }),
  };
}
export interface StatisticsWindow {
  days: number;
  granularity: PerformanceGranularity;
  dateKey: string;
}
function windowParams(options: StatisticsWindow) {
  if (
    !Number.isInteger(options.days) ||
    options.days < 7 ||
    options.days > 365 ||
    !["day", "week", "month"].includes(options.granularity)
  )
    invalid();
  date(options.dateKey);
  return new URLSearchParams({
    days: String(options.days),
    granularity: options.granularity,
  });
}
export function performanceTotalsResource(
  request: NavigationRequest,
  options: StatisticsWindow,
) {
  const params = windowParams(options);
  return resource(
    request,
    "totals",
    { ...options, timezone: "UTC" },
    `/api/performance?${params}`,
    projectPerformanceTotals,
  );
}
export function performanceProfileResource(
  request: NavigationRequest,
  learningLanguage: LearningLanguage = DEFAULT_LEARNING_LANGUAGE,
) {
  if (!isLearningLanguage(learningLanguage)) invalid();
  const params = new URLSearchParams({ learning_language: learningLanguage });
  return resource(
    request,
    "profile",
    { learningLanguage },
    `/api/sentence-study/profile?${params}`,
    (value) => projectPerformanceProfile(value, learningLanguage),
  );
}
export function statisticsDetailResource(
  request: NavigationRequest,
  options: StatisticsWindow & { timezone: string; locale: string },
) {
  const params = windowParams(options);
  // Reject an invalid zone before it can be cached under a misleading identity.
  try {
    resolveTimeZone(options.timezone);
  } catch {
    invalid();
  }
  params.set("tz", options.timezone);
  return resource(
    request,
    "detail",
    { ...options },
    `/api/performance/study-time?${params}`,
    (value) => {
      const result = projectStatisticsDetail(value);
      if (
        (result.meta.resolved_timezone != null &&
          result.meta.resolved_timezone !== options.timezone) ||
        (result.meta.granularity != null &&
          result.meta.granularity !== options.granularity)
      )
        invalid();
      return result;
    },
  );
}
