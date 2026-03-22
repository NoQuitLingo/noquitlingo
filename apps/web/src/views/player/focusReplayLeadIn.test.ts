import { describe, expect, it } from "vitest";

import {
  DEFAULT_FOCUS_CUE_DURATION_MS,
  DEFAULT_FOCUS_REPLAY_PAUSE_AFTER_SEEK_MS,
  getFocusReplayLeadInMs,
} from "./focusReplayLeadIn";

describe("getFocusReplayLeadInMs", () => {
  it("returns post-seek pause duration only", () => {
    expect(getFocusReplayLeadInMs()).toBe(
      DEFAULT_FOCUS_REPLAY_PAUSE_AFTER_SEEK_MS,
    );
  });

  it("ignores cue length when computing replay pause", () => {
    expect(getFocusReplayLeadInMs(DEFAULT_FOCUS_CUE_DURATION_MS, 700)).toBe(
      700,
    );
  });

  it("clamps invalid pause values to non-negative integers", () => {
    expect(getFocusReplayLeadInMs(DEFAULT_FOCUS_CUE_DURATION_MS, -99)).toBe(0);
  });
});
