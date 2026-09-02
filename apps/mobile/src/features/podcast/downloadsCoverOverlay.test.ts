import { describe, expect, it } from "vitest";

import { downloadCoverOverlayColorsByTheme } from "./downloadsCoverOverlay";

describe("downloadCoverOverlayColorsByTheme", () => {
  it("uses the active theme accent for the subtle cover overlay", () => {
    expect(downloadCoverOverlayColorsByTheme.light).toBe(
      "rgba(28, 28, 30, 0.12)",
    );
    expect(downloadCoverOverlayColorsByTheme.dark).toBe(
      "rgba(249, 250, 251, 0.12)",
    );
  });
});
