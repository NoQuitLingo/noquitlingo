import { memo, useEffect, useState } from "react";
import { authFetch } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  usePerformanceStatsWarmup,
  useReviewHubWarmup,
  useStatisticsCalendar,
} from "@lumoralingo/shared";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import { SavedLibraryEntryWarmup } from "./SavedLibraryEntryWarmup";

function SavedTabQueries() {
  const { locale } = useI18n();
  const calendar = useStatisticsCalendar();
  const cache = getMobileClientCache();
  useReviewHubWarmup({ cache, request: authFetch, locale });
  usePerformanceStatsWarmup({
    cache,
    request: authFetch,
    calendar,
    locale,
  });
  return <SavedLibraryEntryWarmup />;
}

/** Home must have usable data first. Restore saved tab queries in an idle turn,
 * not inside auth/navigation or the Home first-paint database queue. No UI mounts. */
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
