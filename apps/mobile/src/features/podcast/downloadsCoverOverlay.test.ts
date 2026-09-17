import { describe, expect, it } from "vitest";

import { downloadCoverOverlayColorsByTheme } from "./downloadsCoverOverlay";

describe("downloadCoverOverlayColorsByTheme", () => {
  it("uses the active theme accent for the subtle cover overlay", () => {
    expect(downloadCoverOverlayColorsByTheme.light).toBe(
      "rgba(23, 23, 23, 0.12)",
    );
    expect(downloadCoverOverlayColorsByTheme.dark).toBe(
      "rgba(229, 229, 229, 0.12)",
    );
  });
});
