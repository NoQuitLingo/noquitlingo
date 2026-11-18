/** Canonical device/explicit IANA zone. Invalid explicit zones throw rather than
 * silently assigning data to a different calendar. */
export function resolveTimeZone(timeZone?: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone }).resolvedOptions()
    .timeZone;
}

/** Machine identity (Gregorian YYYY-MM-DD with ASCII digits), not display copy.
 * Keep this independent of the UI locale's calendar and numbering system. */
export function getCalendarDateKey(
  instant: number | Date,
  timeZone: string,
): string {
  const parts = new Intl.DateTimeFormat("en-US-u-ca-gregory-nu-latn", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(instant);
  const get = (type: string) => parts.find((part) => part.type === type)!.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}
