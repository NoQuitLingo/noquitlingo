import { describe, expect, it } from "vitest";

import { DOWNLOAD_COVER_OVERLAY_COLOR } from "./downloadsCoverOverlay";

describe("DOWNLOAD_COVER_OVERLAY_COLOR", () => {
  it("keeps downloaded episode cover art visibly bright", () => {
    expect(DOWNLOAD_COVER_OVERLAY_COLOR).toBe("rgba(28, 28, 30, 0.12)");
  });
});
