import { describe, expect, it } from "vitest";

import {
  coverOverlayActionButtonClass,
  coverOverlayActionMenuButtonClass,
} from "./coverActionStyles";

describe("cover action styles", () => {
  it("uses the Source Library translucent cover action treatment", () => {
    expect(coverOverlayActionButtonClass).toContain("bg-surface-inverse/65");
    expect(coverOverlayActionButtonClass).toContain("backdrop-blur-sm");
    expect(coverOverlayActionButtonClass).toContain("rounded-full");

    expect(coverOverlayActionMenuButtonClass).toContain("bg-surface-inverse/65");
    expect(coverOverlayActionMenuButtonClass).toContain("backdrop-blur-sm");
    expect(coverOverlayActionMenuButtonClass).toContain("rounded-full");
    expect(coverOverlayActionMenuButtonClass).not.toContain("bg-surface-card/95");
  });
});
