import { describe, expect, it } from "vitest";

import type { AnalyticsEventRecord } from "@lumoralingo/api";

import { toDisplayEvents } from "./analyticsTrackerDebugUtils";

describe("analyticsTrackerDebugUtils", () => {
  it("sorts event records by occurred_at descending", () => {
    const events: AnalyticsEventRecord[] = [
      {
        id: 1,
        event_name: "older",
        module: "reading",
        action: "click",
        source: "web",
        dedupe_key: "d1",
        occurred_at: "2026-03-09T10:00:00.000Z",
        received_at: "2026-03-09T10:00:01.000Z",
      },
      {
        id: 2,
        event_name: "newer",
        module: "reading",
        action: "start",
        source: "web",
        dedupe_key: "d2",
        occurred_at: "2026-03-09T11:00:00.000Z",
        received_at: "2026-03-09T11:00:01.000Z",
      },
    ];

    const displayEvents = toDisplayEvents(events);
    expect(displayEvents[0]?.event_name).toBe("newer");
    expect(displayEvents[1]?.event_name).toBe("older");
  });
});
