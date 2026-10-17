import { memo, useEffect, useState } from "react";
import {
  usePerformanceStatsWarmup,
  useStatisticsCalendar,
} from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";
import { authFetch } from "../../api/auth";
import {
  getWebClientCache,
  getWebClientReadQueryClient,
} from "../../lib/webClientCache";

function SavedStatsQueries() {
  const { locale } = useI18n();
  const calendar = useStatisticsCalendar();
  usePerformanceStatsWarmup({
    cache: getWebClientCache(),
    queryClient: getWebClientReadQueryClient(),
    request: authFetch,
    calendar,
    locale,
  });
  return null;
}

/** Restore saved queries after Home is usable, without mounting charts or
 * acquiring remote statistics. Share the Stats page's actual QueryClient. */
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
  return ready ? <SavedStatsQueries /> : null;
});
