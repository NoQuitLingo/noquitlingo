import { describe, expect, it } from "vitest";

import { shouldResumeAfterSourceSwap } from "@nce/shared";

describe("shouldResumeAfterSourceSwap", () => {
  it("resumes when the previous source was actively playing", () => {
    expect(shouldResumeAfterSourceSwap(true, false)).toBe(true);
  });

  it("does not resume when previous source was paused", () => {
    expect(shouldResumeAfterSourceSwap(false, false)).toBe(false);
  });

  it("keeps explicit autoPlay behavior", () => {
    expect(shouldResumeAfterSourceSwap(false, true)).toBe(true);
  });
});
