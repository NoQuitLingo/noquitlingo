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
  return null;
}

/** Library uses the admitted startup window for local-only reads. Review/Stats
 * still wait for Home's usable data and an idle turn; no native UI is mounted. */
export const SavedTabQueriesWarmup = memo(function SavedTabQueriesWarmup({
  secondaryReady = true,
}: {
  secondaryReady?: boolean;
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
      {ready ? <SavedTabQueries /> : null}
    </>
  );
});
