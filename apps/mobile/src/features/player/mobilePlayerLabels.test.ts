import { describe, expect, it } from "vitest";

import { getMobilePlayerModeLabel } from "./mobilePlayerLabels";

describe("mobile unified player labels", () => {
  it("uses one Podcast intensive-listening label", () => {
    expect(getMobilePlayerModeLabel("podcast")).toBe("Intensive Listening");
  });

  it("keeps audiobook labels source-specific", () => {
    expect(getMobilePlayerModeLabel("audiobook")).toBe("Audiobook");
  });
});
