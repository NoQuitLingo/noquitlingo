import { memo, useEffect, useState } from "react";
import {
  usePerformanceStatsWarmup,
  useReviewBrowseWarmup,
  useStatisticsCalendar,
} from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";
import { authFetch } from "../../api/auth";
import {
  getWebClientCache,
  getWebClientReadQueryClient,
} from "../../lib/webClientCache";

function SavedTabQueries() {
  const { locale } = useI18n();
  const calendar = useStatisticsCalendar();
  const cache = getWebClientCache();
  const queryClient = getWebClientReadQueryClient();
  useReviewBrowseWarmup({ cache, queryClient, readingBrowseView: "books" });
  usePerformanceStatsWarmup({
    cache,
    queryClient,
    request: authFetch,
    calendar,
    locale,
  });
  return null;
}

/** Match Mobile's saved Review/Stats warming after Home is usable. No page UI,
 * inventory HTTP or material preparation; reuse the pages' actual QueryClient. */
export const SavedTabQueriesWarmup = memo(function SavedTabQueriesWarmup() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (typeof requestIdleCallback === "function") {
      const handle = requestIdleCallback(() => setReady(true));
      return () => cancelIdleCallback(handle);
    }
    const handle = setTimeout(() => setReady(true), 0);
    return () => clearTimeout(handle);
  }, []);
  return ready ? <SavedTabQueries /> : null;
});
