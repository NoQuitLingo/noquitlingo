import { describe, expect, it } from "vitest";

import { getMobilePlayerModeLabel } from "./mobilePlayerLabels";

describe("mobile unified player labels", () => {
  it("uses web-aligned podcast intensive listening labels", () => {
    expect(getMobilePlayerModeLabel("podcast", false)).toBe(
      "Intensive Listening",
    );
    expect(getMobilePlayerModeLabel("podcast", true)).toBe("Focus Listening");
  });

  it("keeps audiobook labels source-specific", () => {
    expect(getMobilePlayerModeLabel("audiobook", false)).toBe("Audiobook");
    expect(getMobilePlayerModeLabel("audiobook", true)).toBe("Audiobook");
  });
});
