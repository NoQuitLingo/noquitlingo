import { describe, expect, it } from "vitest";

import {
  getDeferredCollocationLoadDelayMs,
  shouldAutoPlayUnifiedPlayer,
  WORD_INSPECTOR_SHELL_CLASSNAME,
} from "./UnifiedPlayerView";

describe("UnifiedPlayerView word inspector layering", () => {
  it("keeps the inspector shell above the study basket drawer", () => {
    expect(WORD_INSPECTOR_SHELL_CLASSNAME).toContain("z-[70]");
    expect(WORD_INSPECTOR_SHELL_CLASSNAME).not.toContain("z-30");
  });
});

describe("getDeferredCollocationLoadDelayMs", () => {
  it("returns the remaining delay while a study basket jump grace period is active", () => {
    expect(getDeferredCollocationLoadDelayMs(1000, 720)).toBe(280);
  });

  it("returns zero once the grace period has elapsed", () => {
    expect(getDeferredCollocationLoadDelayMs(1000, 1200)).toBe(0);
  });
});

describe("shouldAutoPlayUnifiedPlayer", () => {
  it("auto-plays podcast intensive resume links from continue cards", () => {
    expect(
      shouldAutoPlayUnifiedPlayer({
        sourceType: "podcast",
        autoplay: "1",
        resume: "1",
      }),
    ).toBe(true);
  });

  it("does not auto-play ordinary podcast player opens", () => {
    expect(
      shouldAutoPlayUnifiedPlayer({
        sourceType: "podcast",
        autoplay: null,
        resume: null,
      }),
    ).toBe(false);
  });
});
