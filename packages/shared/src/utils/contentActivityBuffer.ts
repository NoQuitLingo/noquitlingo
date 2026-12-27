import type { ContentActivityRequest } from "@noquitlingo/api";
import { getCalendarDateKey, resolveTimeZone } from "@noquitlingo/i18n";
import { newReadingProgressWriteId } from "./readingProgressOutbox";

type ActivityBasis = Omit<
  ContentActivityRequest,
  "event_id" | "local_date" | "active_seconds_delta"
>;

/** Measured time awaiting durable acceptance. A failed/lost response keeps the
 * exact request identity. Position, source and date are frozen before any await. */
export class ContentActivityBuffer {
  private readonly milliseconds = new Map<string, number>();
  private readonly pending: ContentActivityRequest[] = [];
  private flight: Promise<void> | undefined;

  get pendingMilliseconds() {
    return (
      [...this.milliseconds.values()].reduce((sum, value) => sum + value, 0) +
      this.pending.reduce(
        (sum, request) => sum + request.active_seconds_delta * 1000,
        0,
      )
    );
  }

  record(start: number, end: number, timezone = resolveTimeZone()) {
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start)
      return;
    // Trackers bound measurements by the interaction idle deadline. Splitting
    // uses real calendar boundaries, including DST, rather than 24-hour days.
    let cursor = start;
    while (cursor < end) {
      const date = getCalendarDateKey(cursor, timezone);
      let boundary = end;
      if (getCalendarDateKey(end - 1, timezone) !== date) {
        let low = cursor,
          high = end;
        while (high - low > 1) {
          const middle = Math.floor((low + high) / 2);
          if (getCalendarDateKey(middle, timezone) === date) low = middle;
          else high = middle;
        }
        boundary = high;
      }
      this.milliseconds.set(
        date,
        (this.milliseconds.get(date) ?? 0) + boundary - cursor,
      );
      cursor = boundary;
    }
  }

  flush(
    basis: ActivityBasis,
    send: (request: ContentActivityRequest) => Promise<unknown>,
    isCurrent: () => boolean,
  ) {
    if (!isCurrent()) return Promise.resolve();
    for (const [date, milliseconds] of this.milliseconds) {
      let seconds = Math.floor(milliseconds / 1000);
      this.milliseconds.set(date, milliseconds - seconds * 1000);
      while (seconds > 0) {
        const amount = Math.min(300, seconds);
        this.pending.push({
          ...basis,
          event_id: newReadingProgressWriteId(),
          local_date: date,
          active_seconds_delta: amount,
        });
        seconds -= amount;
      }
    }
    if (this.flight) return this.flight;
    const work = (async () => {
      while (this.pending.length && isCurrent()) {
        await send(this.pending[0]);
        // Remove only after success; timeout followed by a late commit is safe
        // because the next attempt carries this same event ID and payload.
        this.pending.shift();
      }
    })().finally(() => {
      if (this.flight === work) this.flight = undefined;
    });
    this.flight = work;
    return work;
  }
}
