import { describe, expect, it } from "vitest";

import { createLocaleFormatter } from "./index";

describe("locale formatter", () => {
  it("formats instants with an explicit timezone", () => {
    const formatter = createLocaleFormatter("en-US");
    expect(
      formatter.formatInstant("2026-09-02T23:30:00Z", {
        dateStyle: "medium",
        timeZone: "America/Los_Angeles",
      }),
    ).toBe("Sep 2, 2026");
  });

  it("does not shift calendar-only dates across timezones", () => {
    const english = createLocaleFormatter("en-US");
    const chinese = createLocaleFormatter("zh-CN");

    expect(english.formatCalendarDate("2026-09-02")).toContain("2026");
    expect(english.formatCalendarDate("2026-09-02")).toContain("2");
    expect(chinese.formatCalendarDate("2026-09-02")).toBe("2026年9月2日");
    expect(english.formatCalendarDate("2026-02-30")).toBe("");
  });

  it("formats numbers, durations, file sizes, and lists", () => {
    const formatter = createLocaleFormatter("en-US");

    expect(formatter.formatNumber(12345.6)).toBe("12,345.6");
    expect(formatter.formatDuration(3720)).toContain("1 hr");
    expect(formatter.formatDuration(3720)).toContain("2 min");
    expect(formatter.formatFileSize(1536)).toBe("1.5 KB");
    expect(formatter.formatList(["A", "B", "C"])).toBe("A, B, and C");
  });

  it("truncates seconds and formats zero in minutes at minute precision", () => {
    const formatter = createLocaleFormatter("en-US");
    const options = { smallestUnit: "minute", unitDisplay: "narrow" } as const;

    expect(formatter.formatDuration(0, options)).toBe("0m");
    expect(formatter.formatDuration(59.9, options)).toBe("0m");
    expect(formatter.formatDuration(2039, options)).toBe("33m");
    expect(formatter.formatDuration(3659, options)).toBe("1h");
  });

  it("falls back when Intl.ListFormat is unavailable", () => {
    const descriptor = Object.getOwnPropertyDescriptor(Intl, "ListFormat");
    Object.defineProperty(Intl, "ListFormat", {
      configurable: true,
      value: undefined,
    });

    try {
      const formatter = createLocaleFormatter("id-ID");
      expect(
        formatter.formatList(["A", "B", "C"], {
          style: "short",
          type: "disjunction",
        }),
      ).toBe("A, B, atau C");
      expect(formatter.formatDuration(3720)).not.toBe("");
    } finally {
      if (descriptor) {
        Object.defineProperty(Intl, "ListFormat", descriptor);
      } else {
        Reflect.deleteProperty(Intl, "ListFormat");
      }
    }
  });

  it("returns an empty value for invalid user-facing inputs", () => {
    const formatter = createLocaleFormatter("en-US");

    expect(formatter.formatInstant("not-a-date")).toBe("");
    expect(formatter.formatNumber(Number.NaN)).toBe("");
    expect(formatter.formatDuration(-1)).toBe("");
    expect(formatter.formatFileSize(Number.POSITIVE_INFINITY)).toBe("");
  });
});
