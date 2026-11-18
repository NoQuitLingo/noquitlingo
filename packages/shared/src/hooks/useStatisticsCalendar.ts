import { useEffect, useState } from "react";
import { focusManager, onlineManager } from "@tanstack/react-query";
import { getCalendarDateKey, resolveTimeZone } from "@lumoralingo/i18n";

export function getStatisticsCalendar(now = Date.now(), timezone?: string) {
  let zone: string;
  try {
    zone = resolveTimeZone(timezone);
  } catch {
    zone = "UTC";
  }
  return {
    timezone: zone,
    dateKey: getCalendarDateKey(now, zone),
    utcDateKey: new Date(now).toISOString().slice(0, 10),
  };
}

/** Date/OS timezone changes retire the old window; foreground catches suspended
 * native timers immediately. No network polling is added for unchanged calendars. */
export function useStatisticsCalendar(timezone?: string) {
  const [calendar, setCalendar] = useState(() =>
    getStatisticsCalendar(Date.now(), timezone),
  );
  useEffect(() => {
    const refresh = () => {
      const next = getStatisticsCalendar(Date.now(), timezone);
      setCalendar((current) =>
        JSON.stringify(current) === JSON.stringify(next) ? current : next,
      );
    };
    refresh();
    const timer = setInterval(() => {
      if (focusManager.isFocused()) refresh();
    }, 30_000);
    const offFocus = focusManager.subscribe((focused) => {
      if (focused) refresh();
    });
    const offOnline = onlineManager.subscribe((online) => {
      if (online) refresh();
    });
    return () => {
      clearInterval(timer);
      offFocus();
      offOnline();
    };
  }, [timezone]);
  return calendar;
}
