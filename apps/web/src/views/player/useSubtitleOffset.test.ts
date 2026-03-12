import { describe, expect, it } from "vitest";
import { formatSubtitleOffset } from "./useSubtitleOffset";

describe("formatSubtitleOffset", () => {
  it("formats positive values with plus sign", () => {
    expect(formatSubtitleOffset(1.25)).toBe("+1.3s");
  });

  it("formats negative values with minus sign", () => {
    expect(formatSubtitleOffset(-0.5)).toBe("-0.5s");
  });
});
