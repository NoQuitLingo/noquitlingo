jest.mock("../lib/platform-init", () => {
  throw new Error(
    "Asset helpers must not import app bootstrap (require cycle)",
  );
});

import { authService } from "@lumoralingo/api";
import { isProtectedAssetUrl, resolveAssetUrl } from "./navHelpers";

describe("asset helpers without app bootstrap", () => {
  it("resolves assets against the current API origin after a backend change", () => {
    const original = authService.getBaseUrl();
    try {
      authService.setBaseUrl("https://api.test");
      expect(resolveAssetUrl("/api/content/asset?path=cover")).toBe(
        "https://api.test/api/content/asset?path=cover",
      );
      authService.setBaseUrl("https://second.test/service/");
      expect(resolveAssetUrl("image.png")).toBe(
        "https://second.test/service/image.png",
      );
      expect(resolveAssetUrl("file:///cover.png")).toBe("file:///cover.png");
    } finally {
      authService.setBaseUrl(original);
    }
  });
  it("treats content assets as protected", () => {
    expect(
      isProtectedAssetUrl("https://api.test/api/content/asset?path=cover"),
    ).toBe(true);
  });

  it("does not mark public podcast artwork routes as protected", () => {
    expect(
      isProtectedAssetUrl(
        "https://api.test/api/podcast/feed/1/artwork?variant=thumb",
      ),
    ).toBe(false);
    expect(isProtectedAssetUrl("https://cdn.example.com/artwork.jpg")).toBe(
      false,
    );
  });
});
