import { describe, expect, it } from "vitest";

import { vi } from "vitest";

vi.mock("../../utils/navHelpers", () => ({
  isProtectedAssetUrl: (value?: string) => Boolean(value?.includes("/api/content/asset")),
  resolveAssetUrl: (value?: string | null) => value || undefined,
}));

import {
  appendComicAssetRetryParam,
  buildComicImageSource,
  buildMobileContentAssetUrl,
} from "./comicAssetUrl";

describe("mobile comic asset URLs", () => {
  it("builds backend content asset URLs from opaque page paths", () => {
    expect(
      buildMobileContentAssetUrl(
        "comic:comic-id:0",
        "pages/12",
        (value) => `https://api.example.test${value}`,
      ),
    ).toBe(
      "https://api.example.test/api/content/asset?source_id=comic%3Acomic-id%3A0&path=pages%2F12",
    );
  });

  it("adds token fallback and authorization headers for protected comic assets", () => {
    expect(
      buildComicImageSource(
        "https://api.example.test/api/content/asset?source_id=comic%3Acomic-id%3A0&path=pages%2F12",
        "secret-token",
      ),
    ).toEqual({
      uri: "https://api.example.test/api/content/asset?source_id=comic%3Acomic-id%3A0&path=pages%2F12&token=secret-token",
      headers: { Authorization: "Bearer secret-token" },
    });
  });

  it("does not request protected comic assets before an auth token is ready", () => {
    expect(
      buildComicImageSource(
        "https://api.example.test/api/content/asset?source_id=comic%3Acomic-id%3A0&path=pages%2F12",
        null,
      ),
    ).toBeUndefined();
  });

  it("adds a retry nonce without replacing source or path params", () => {
    expect(
      appendComicAssetRetryParam(
        "https://api.example.test/api/content/asset?source_id=comic%3Acomic-id%3A0&path=pages%2F12",
        3,
      ),
    ).toBe(
      "https://api.example.test/api/content/asset?source_id=comic%3Acomic-id%3A0&path=pages%2F12&retry=3",
    );
  });
});
