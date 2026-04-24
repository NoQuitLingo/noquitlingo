import { describe, expect, it } from "vitest";

import { getStudyTimeTooltipPosition } from "./studyTimeTooltipPosition";

describe("getStudyTimeTooltipPosition", () => {
  it("keeps tooltip fully inside the left and right viewport edges", () => {
    expect(
      getStudyTimeTooltipPosition({
        triggerRect: { left: 0, top: 120, width: 8 },
        viewportWidth: 320,
        viewportHeight: 480,
      }).left,
    ).toBe(82);

    expect(
      getStudyTimeTooltipPosition({
        triggerRect: { left: 312, top: 120, width: 8 },
        viewportWidth: 320,
        viewportHeight: 480,
      }).left,
    ).toBe(238);
  });

  it("keeps tooltip top visible while preserving normal middle placement", () => {
    expect(
      getStudyTimeTooltipPosition({
        triggerRect: { left: 156, top: -16, width: 8 },
        viewportWidth: 320,
        viewportHeight: 480,
      }).top,
    ).toBe(12);

    expect(
      getStudyTimeTooltipPosition({
        triggerRect: { left: 156, top: 120, width: 8 },
        viewportWidth: 320,
        viewportHeight: 480,
      }),
    ).toEqual({ left: 160, top: 96 });
  });
});
