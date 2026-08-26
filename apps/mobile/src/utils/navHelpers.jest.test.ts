jest.mock("../lib/platform-init", () => ({
  getApiBaseUrl: () => "https://api.test",
}));

import { isProtectedAssetUrl } from "./navHelpers";

describe("isProtectedAssetUrl under Jest", () => {
  it("treats content assets as protected", () => {
    expect(isProtectedAssetUrl("https://api.test/api/content/asset?path=cover")).toBe(
      true,
    );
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
