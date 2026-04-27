import { describe, expect, it } from "vitest";

import { mergePodcastResumePosition } from "./podcastResumePosition";

describe("mergePodcastResumePosition", () => {
  it("uses the incoming authoritative server position when it is valid", () => {
    expect(mergePodcastResumePosition(183.4, 12)).toBe(12);
    expect(mergePodcastResumePosition(0, 183.4)).toBe(183.4);
    expect(mergePodcastResumePosition(183.4, 0)).toBe(0);
  });

  it("handles invalid values safely", () => {
    expect(mergePodcastResumePosition(NaN, 32)).toBe(32);
    expect(mergePodcastResumePosition(21, Number.NaN)).toBe(21);
  });
});
