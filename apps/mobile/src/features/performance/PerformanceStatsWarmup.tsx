import { memo, useEffect, useState } from "react";
import { authFetch } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  usePerformanceStatsWarmup,
  useStatisticsCalendar,
} from "@lumoralingo/shared";
import { getMobileClientCache } from "../../lib/mobileClientCache";

function SavedStatisticsQueries() {
  const { locale } = useI18n();
  const calendar = useStatisticsCalendar();
  usePerformanceStatsWarmup({
    cache: getMobileClientCache(),
    request: authFetch,
    calendar,
    locale,
  });
  return null;
}

/** Home must have usable data first. Restore saved Stats in an idle turn, not
 * inside auth/navigation or the Home first-paint database queue. No UI mounts. */
export const PerformanceStatsWarmup = memo(function PerformanceStatsWarmup() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (typeof requestIdleCallback === "function") {
      const handle = requestIdleCallback(() => setReady(true));
      return () => cancelIdleCallback(handle);
    }
    const handle = setTimeout(() => setReady(true), 0);
    return () => clearTimeout(handle);
  }, []);
  return ready ? <SavedStatisticsQueries /> : null;
});
