import type { AnalyticsEventRecord } from "@nce/api";

export function toDisplayEvents(
  events: AnalyticsEventRecord[],
): AnalyticsEventRecord[] {
  return [...events].sort(
    (a, b) =>
      new Date(b.occurred_at).getTime() - new Date(a.occurred_at).getTime(),
  );
}
