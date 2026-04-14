import { describe, expect, it } from "vitest";

import { getPlayerSKeyAction } from "./usePlayerHotkeys";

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
