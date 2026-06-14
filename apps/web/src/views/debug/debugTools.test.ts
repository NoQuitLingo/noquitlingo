import { describe, expect, it } from "vitest";

import { getVisibleDebugTools, type DebugTool } from "./debugTools";

describe("debugTools", () => {
  it("shows all debug tools in development", () => {
    expect(
      getVisibleDebugTools(true).map((tool: DebugTool) => tool.path),
    ).toEqual([
      "/debug/review-schedule",
      "/debug/memory-curve",
      "/debug/analytics-tracker",
      "/debug/voxtral-realtime",
      "/debug/voice-lab",
      "/debug/practice",
    ]);
  });

  it("hides development-only tool links outside development", () => {
    expect(getVisibleDebugTools(false)).toEqual([]);
  });
});
