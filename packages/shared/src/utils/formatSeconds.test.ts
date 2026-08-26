import { describe, expect, it } from "vitest";
import { formatSeconds } from "./formatSeconds";

describe("formatSeconds", () => {
  it("formats zero seconds as 0m", () => {
    expect(formatSeconds(0)).toBe("0m");
  });

  it("formats positive values under 60 seconds as seconds", () => {
    expect(formatSeconds(1)).toBe("1s");
    expect(formatSeconds(30)).toBe("30s");
    expect(formatSeconds(59)).toBe("59s");
  });

  it("formats values from 60 seconds to under 1 hour as minutes", () => {
    expect(formatSeconds(60)).toBe("1m");
    expect(formatSeconds(120)).toBe("2m");
    expect(formatSeconds(3599)).toBe("59m");
  });

  it("formats values >= 1 hour as hours + minutes", () => {
    expect(formatSeconds(3600)).toBe("1h 0m");
    expect(formatSeconds(3660)).toBe("1h 1m");
    expect(formatSeconds(5400)).toBe("1h 30m");
    expect(formatSeconds(7200)).toBe("2h 0m");
    expect(formatSeconds(180000)).toBe("50h 0m"); // 3000 minutes
  });

  it("rounds input to nearest integer", () => {
    expect(formatSeconds(59.4)).toBe("59s");
    expect(formatSeconds(59.5)).toBe("1m");
    expect(formatSeconds(59.6)).toBe("1m");
  });

  it("clamps invalid and negative values to 0", () => {
    expect(formatSeconds(-1)).toBe("0m");
    expect(formatSeconds(-100)).toBe("0m");
    expect(formatSeconds(Number.NaN)).toBe("0m");
    expect(formatSeconds(Number.POSITIVE_INFINITY)).toBe("0m");
  });
});
