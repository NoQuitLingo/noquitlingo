import { describe, expect, it, vi } from "vitest";

vi.mock("../lib/platform-init", () => ({
  getApiBaseUrl: () => "https://api.test",
}));

import { isProtectedAssetUrl } from "./navHelpers";

describe("isProtectedAssetUrl", () => {
  it("treats content assets and cover asset thumbnails as protected", () => {
    expect(isProtectedAssetUrl("https://api.test/api/content/asset?path=cover")).toBe(
      true,
    );
    expect(
      isProtectedAssetUrl(
        "https://api.test/api/content/cover-asset?cover_id=abc&variant=thumb&v=v1",
      ),
    ).toBe(true);
  });

  it("does not mark public podcast artwork routes as protected", () => {
    expect(
      isProtectedAssetUrl(
        "https://api.test/api/podcast/feed/1/artwork?variant=thumb",
      ),
    ).toBe(false);
    expect(isProtectedAssetUrl("https://cdn.example.com/artwork.jpg")).toBe(false);
  });
});
