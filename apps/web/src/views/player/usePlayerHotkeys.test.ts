import { describe, expect, it } from "vitest";

import { getPlayerArrowSeekDelta, getPlayerSKeyAction } from "./usePlayerHotkeys";

describe("getPlayerSKeyAction", () => {
  it("uses save in Focus Listening mode", () => {
    expect(
      getPlayerSKeyAction({
        key: "s",
        ctrlKey: false,
        focusListening: true,
      }),
    ).toBe("save-current-sentence");
  });

  it("keeps quick jump for intensive mode", () => {
    expect(
      getPlayerSKeyAction({
        key: "s",
        ctrlKey: false,
        focusListening: false,
      }),
    ).toBe("quick-jump");
  });

  it("keeps Ctrl+Enter as quick jump even in Focus Listening", () => {
    expect(
      getPlayerSKeyAction({
        key: "Enter",
        ctrlKey: true,
        focusListening: true,
      }),
    ).toBe("quick-jump");
  });
});

describe("getPlayerArrowSeekDelta", () => {
  it("maps horizontal arrows to two-second seek deltas", () => {
    expect(getPlayerArrowSeekDelta("ArrowLeft")).toBe(-2);
    expect(getPlayerArrowSeekDelta("ArrowRight")).toBe(2);
  });

  it("ignores non-horizontal arrow keys", () => {
    expect(getPlayerArrowSeekDelta("ArrowUp")).toBeNull();
    expect(getPlayerArrowSeekDelta("ArrowDown")).toBeNull();
  });
});
