import { memo, useEffect, useState } from "react";
import { Platform } from "react-native";
import { authFetch } from "@noquitlingo/api";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  usePerformanceStatsWarmup,
  usePerformanceSwipeRangesWarmup,
  type PerformanceReadRuntime,
  useReviewBrowseWarmup,
  useStatisticsCalendar,
} from "@noquitlingo/shared";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import { SavedLibraryEntryWarmup } from "./SavedLibraryEntryWarmup";

function SwipeRangesWarmup({ runtime }: { runtime: PerformanceReadRuntime }) {
  usePerformanceSwipeRangesWarmup(runtime);
  return null;
}

function SavedTabQueries({
  prepareMissingStats,
}: {
  prepareMissingStats: boolean;
}) {
  const { locale } = useI18n();
  const calendar = useStatisticsCalendar();
  const cache = getMobileClientCache();
  useReviewBrowseWarmup({ cache, browseView: "books" });
  const runtime = { cache, request: authFetch, calendar, locale };
  usePerformanceStatsWarmup(runtime, {
    prepareMissingReport: Platform.OS === "android" && prepareMissingStats,
  });
  return Platform.OS === "android" ? (
    <SwipeRangesWarmup runtime={runtime} />
  ) : null;
}

/** Library uses the admitted startup window for local-only reads. Review/Stats
 * still wait for Home's usable data and an idle turn; no native UI is mounted. */
export const SavedTabQueriesWarmup = memo(function SavedTabQueriesWarmup({
  secondaryReady = true,
}: {
  /** A hidden Home may restore saved tabs, but must yield optional acquisition. */
  secondaryReady?: boolean | "local-only";
}) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!secondaryReady || ready) return;
    let current = true;
    const admit = () => {
      if (current) setReady(true);
    };
    if (typeof requestIdleCallback === "function") {
      const handle = requestIdleCallback(admit);
      return () => {
        current = false;
        cancelIdleCallback(handle);
      };
    }
    const handle = setTimeout(admit, 0);
    return () => {
      current = false;
      clearTimeout(handle);
    };
  }, [secondaryReady, ready]);
  return (
    <>
      <SavedLibraryEntryWarmup />
      {ready ? (
        <SavedTabQueries prepareMissingStats={secondaryReady === true} />
      ) : null}
    </>
  );
});
