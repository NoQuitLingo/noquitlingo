import { describe, expect, it } from "vitest";

import { createReadingPreviewNavigationTiming } from "./previewNavigationTiming";

describe("createReadingPreviewNavigationTiming", () => {
  it("captures cold-runtime and route-entry timing without route or source data", () => {
    let now = 1_000;
    const timing = createReadingPreviewNavigationTiming({
      enabled: true,
      now: () => now,
    });

    now = 1_750;
    timing.mark("continue_card");
    now = 2_100;

    expect(timing.consume()).toEqual({
      trigger: "continue_card",
      navigationToSessionMs: 350,
      jsRuntimeToNavigationMs: 750,
      jsRuntimeToSessionMs: 1_100,
    });
    expect(timing.consume()).toBeNull();
  });

  it("drops disabled and stale markers", () => {
    let now = 10;
    const disabled = createReadingPreviewNavigationTiming({
      enabled: false,
      now: () => now,
    });
    disabled.mark("nav");
    expect(disabled.consume()).toBeNull();

    const stale = createReadingPreviewNavigationTiming({
      enabled: true,
      maxAgeMs: 100,
      now: () => now,
    });
    stale.mark("continue_card");
    now = 111;
    expect(stale.consume()).toBeNull();
  });
});
