import { describe, expect, it } from "vitest";
import { getCalendarDateKey, resolveTimeZone } from "./calendar";

describe("calendar machine identities", () => {
  it("resolves the current zone and rejects an invalid explicit zone", () => {
    expect(resolveTimeZone()).toBeTruthy();
    expect(resolveTimeZone("Etc/UTC")).toBe("UTC");
    expect(resolveTimeZone("Asia/Shanghai")).toBe("Asia/Shanghai");
    expect(() => resolveTimeZone("Invalid/Zone")).toThrow(RangeError);
  });
  it("uses Gregorian ASCII dates at local midnight and across DST", () => {
    const midnight = Date.parse("2026-09-08T16:00:00Z");
    expect(getCalendarDateKey(midnight - 1, "Asia/Shanghai")).toBe(
      "2026-09-08",
    );
    expect(getCalendarDateKey(midnight, "Asia/Shanghai")).toBe("2026-09-09");
    expect(getCalendarDateKey(midnight, "UTC")).toBe("2026-09-08");
    expect(
      getCalendarDateKey(
        new Date("2026-03-08T09:59:59Z"),
        "America/Los_Angeles",
      ),
    ).toBe("2026-03-08");
    expect(
      getCalendarDateKey(
        new Date("2026-03-08T10:00:00Z"),
        "America/Los_Angeles",
      ),
    ).toBe("2026-03-08");
    expect(() => getCalendarDateKey(NaN, "UTC")).toThrow(RangeError);
  });
});
