import { describe, expect, it } from "vitest";

import {
  shouldReloadAudioSource,
  shouldResumeAfterSourceSwap,
} from "@lumoralingo/shared";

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

describe("shouldReloadAudioSource", () => {
  it("does not reload when browser absolute src equals relative audioUrl", () => {
    expect(
      shouldReloadAudioSource(
        "http://localhost:5173/api/content/audiobook/The%20Corroding/audio",
        "/api/content/audiobook/The%20Corroding/audio",
      ),
    ).toBe(false);
  });

  it("reloads when the target source changes", () => {
    expect(
      shouldReloadAudioSource(
        "http://localhost:5173/api/content/audiobook/The%20Corroding/audio",
        "/api/content/audiobook/The%20Corroding/audio?track=1",
      ),
    ).toBe(true);
  });
});
