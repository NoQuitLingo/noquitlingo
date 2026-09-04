import { describe, expect, it } from "vitest";
import {
  buildContributionActivities,
  getResponsiveBlockSize,
  getWeekColumnCount,
} from "./contributionGraph";

describe("buildContributionActivities", () => {
  it("keeps different high-activity days visually distinct", () => {
    const activities = buildContributionActivities({
      displayDays: 3,
      dailyData: [
        { date: "2026-03-10", total: 95 * 60 },
        { date: "2026-03-11", total: 120 * 60 },
        { date: "2026-03-12", total: 180 * 60 },
      ],
      today: new Date("2026-03-12T08:00:00"),
    });

    expect(activities.map((activity) => activity.count)).toEqual([
      95, 120, 180,
    ]);
    expect(activities.map((activity) => activity.level)).toEqual([1, 2, 4]);
  });

  it("builds a complete contiguous day range", () => {
    const activities = buildContributionActivities({
      displayDays: 7,
      dailyData: [
        { date: "2026-03-06", total: 60 },
        { date: "2026-03-09", total: 15 * 60 },
        { date: "2026-03-12", total: 90 * 60 },
      ],
      today: new Date("2026-03-12T08:00:00"),
    });

    expect(activities).toHaveLength(7);
    expect(activities[0]?.date).toBe("2026-03-06");
    expect(activities[6]?.date).toBe("2026-03-12");

    const day0609 = activities.find((cell) => cell.date === "2026-03-09");
    expect(day0609?.count).toBe(15);
    expect(day0609?.level).toBe(2);

    const day0612 = activities.find((cell) => cell.date === "2026-03-12");
    expect(day0612?.count).toBe(90);
    expect(day0612?.level).toBe(4);
  });

  it("keeps historical activity values across fixed display range", () => {
    const activities = buildContributionActivities({
      displayDays: 14,
      dailyData: [
        { date: "2026-03-02", total: 90 * 60 },
        { date: "2026-03-10", total: 45 * 60 },
      ],
      today: new Date("2026-03-12T08:00:00"),
    });

    expect(activities).toHaveLength(14);

    const historicalDay = activities.find((cell) => cell.date === "2026-03-02");
    expect(historicalDay?.count).toBe(90);
    expect(historicalDay?.level).toBe(4);

    const inRange = activities.find((cell) => cell.date === "2026-03-10");
    expect(inRange?.count).toBe(45);
    expect(inRange?.level).toBe(1);
  });
});

describe("getWeekColumnCount", () => {
  it("returns stable week columns for fixed one-year geometry", () => {
    const activities = buildContributionActivities({
      displayDays: 365,
      dailyData: [],
      today: new Date("2026-03-12T08:00:00"),
    });

    const columns = getWeekColumnCount(activities, 1);
    expect(columns).toBeGreaterThanOrEqual(52);
    expect(columns).toBeLessThanOrEqual(53);
  });
});

describe("getResponsiveBlockSize", () => {
  it("clamps tiny widths to minimum size", () => {
    expect(
      getResponsiveBlockSize({
        containerWidth: 360,
        weekColumns: 53,
        blockMargin: 4,
        minSize: 7,
        maxSize: 12,
      }),
    ).toBe(7);
  });

  it("clamps large widths to maximum size", () => {
    expect(
      getResponsiveBlockSize({
        containerWidth: 960,
        weekColumns: 53,
        blockMargin: 4,
        minSize: 7,
        maxSize: 12,
      }),
    ).toBe(12);
  });
});
