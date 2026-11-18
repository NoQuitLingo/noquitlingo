import React from "react";
import { act, create } from "react-test-renderer";
import { focusManager } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getStatisticsCalendar,
  useStatisticsCalendar,
} from "./useStatisticsCalendar";
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => {
  vi.useRealTimers();
  focusManager.setFocused(undefined);
});
describe("statistics calendar ownership", () => {
  it("keeps local and UTC dates separate across midnight and DST", () => {
    const before = getStatisticsCalendar(
      Date.parse("2026-09-08T06:59:59Z"),
      "America/Los_Angeles",
    );
    const after = getStatisticsCalendar(
      Date.parse("2026-09-08T07:00:00Z"),
      "America/Los_Angeles",
    );
    expect(before).toMatchObject({
      dateKey: "2026-09-07",
      utcDateKey: "2026-09-08",
    });
    expect(after.dateKey).toBe("2026-09-08");
    expect(
      getStatisticsCalendar(
        Date.parse("2026-11-01T09:30:00Z"),
        "America/Los_Angeles",
      ).dateKey,
    ).toBe("2026-11-01");
    expect(getStatisticsCalendar(0, "invalid").timezone).toBe("UTC");
  });
  it("updates a mounted date while focused and catches suspended native timers on foreground", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-08T23:59:50Z"));
    let value!: ReturnType<typeof useStatisticsCalendar>;
    function Harness({ zone }: { zone: string }) {
      value = useStatisticsCalendar(zone);
      return null;
    }
    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(<Harness zone="UTC" />);
    });
    try {
      await act(async () => {
        vi.advanceTimersByTime(30_000);
      });
      expect(value.dateKey).toBe("2026-09-09");
      await act(async () => {
        focusManager.setFocused(false);
        vi.setSystemTime(new Date("2026-09-10T10:00:00Z"));
      });
      expect(value.dateKey).toBe("2026-09-09");
      await act(async () => {
        focusManager.setFocused(true);
      });
      expect(value.dateKey).toBe("2026-09-10");
      await act(async () => {
        renderer.update(<Harness zone="Pacific/Honolulu" />);
      });
      expect(value.timezone).toBe("Pacific/Honolulu");
    } finally {
      await act(async () => {
        renderer.unmount();
      });
    }
  });
});
