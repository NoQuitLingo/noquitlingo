import { describe, expect, it } from "vitest";

import { mergePodcastResumePosition } from "./podcastResumePosition";

describe("mergePodcastResumePosition", () => {
  it("keeps the larger resume position to avoid race downgrades", () => {
    expect(mergePodcastResumePosition(183.4, 0)).toBe(183.4);
    expect(mergePodcastResumePosition(0, 183.4)).toBe(183.4);
  });

  it("handles invalid values safely", () => {
    expect(mergePodcastResumePosition(NaN, 32)).toBe(32);
    expect(mergePodcastResumePosition(21, Number.NaN)).toBe(21);
  });
});
