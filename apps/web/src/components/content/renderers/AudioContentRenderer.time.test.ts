import { describe, expect, it } from "vitest";

import { formatTime } from "./audioContentRendererHelpers";

describe("formatTime", () => {
  it("formats short durations as mm:ss", () => {
    expect(formatTime(10)).toBe("0:10");
    expect(formatTime(125)).toBe("2:05");
  });

  it("formats long durations as h:mm:ss", () => {
    expect(formatTime(91840)).toBe("25:30:40");
  });
});
