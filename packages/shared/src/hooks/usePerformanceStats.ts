import { useCallback } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiGet } from "@lumoralingo/api";
import type { PerformanceGranularity } from "../utils/performanceGranularity";

export interface PerformanceData {
  study_time: {
    total_seconds?: number;
    total_minutes: number;
    daily_avg: number;
    history: Record<string, number>;
    breakdown?: {
      youtube?: number;
      sentence_review?: number;
      article_review?: number;
      review?: number;
      [key: string]: number | undefined;
    };
  };
  reading_stats: {
    total_words: number;
    articles_count: number;
    breakdown?: {
      visual_reading_seconds?: number;
      visual_reading_pages?: number;
      visual_reading_sources?: number;
    };
  };
}

export interface ProfileData {
  total_sentences_studied: number;
  clear_count: number;
  unclear_count: number;
  clear_rate: number;
  vocab_gap_count: number;
  grammar_gap_count: number;
  meaning_gap_count: number;
  collocation_gap_count: number;
  recommendation: string | null;
  insights: string[];
}

export function usePerformanceStats(
  days: number = 30,
  granularity: PerformanceGranularity = "day",
) {
  const query = useQuery({
    queryKey: ["performance", days, granularity],
    queryFn: async ({ signal }): Promise<PerformanceData> =>
      (await apiGet(
        `/api/performance?days=${days}&granularity=${granularity}`,
        { signal },
      )) as PerformanceData,
  });
  const profileQuery = useQuery({
    queryKey: ["performance", "profile"],
    queryFn: ({ signal }): Promise<ProfileData | null> =>
      apiGet("/api/sentence-study/profile", { signal }).catch(() => null),
  });
  const refetchStats = query.refetch;
  const refetchProfile = profileQuery.refetch;
  const refetch = useCallback(
    () =>
      Promise.all([
        refetchStats({ cancelRefetch: false }),
        refetchProfile({ cancelRefetch: false }),
      ]),
    [refetchProfile, refetchStats],
  );

  return {
    stats: query.data,
    profile: profileQuery.data,
    isLoading: query.isLoading || profileQuery.isLoading,
    error: query.error ? (query.error as Error).message : null,
    refetch,
  };
}

// Utils
export const formatDuration = (minutes: number) => {
  if (minutes < 60) return `${Math.round(minutes)}m`;
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return `${h}h ${m}m`;
};

export const formatWordCount = (count: number) => {
  if (count < 1000) return count.toString();
  if (count < 10000) return `${(count / 1000).toFixed(1)}k`;
  return `${Math.round(count / 1000)}k`;
};
