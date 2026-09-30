import { describe, expect, it } from "vitest";

import { vi } from "vitest";

vi.mock("../../utils/navHelpers", () => ({
  isProtectedAssetUrl: (value?: string) =>
    Boolean(value?.includes("/api/content/asset")),
  resolveAssetUrl: (value?: string | null) => value || undefined,
}));

import {
  appendComicAssetRetryParam,
  buildComicImageSource,
  buildCachedPageImageSource,
  buildMobileContentAssetUrl,
} from "./comicAssetUrl";

describe("mobile comic asset URLs", () => {
  const revision = `sha256:${"a".repeat(64)}`;
  const delivery = `/api/content/delivery/image/42/pages/12?${new URLSearchParams({ revision })}`;
  it("uses the actual advertised original without tokens, headers or retry query mutations", () => {
    const uri = buildMobileContentAssetUrl("comic:book:0", "pages/12", {
      documentRevision: revision,
      imageDeliveryUrls: { "pages/12": delivery },
    });
    expect(uri).toBe(delivery);
    expect(appendComicAssetRetryParam(uri, 5)).toBe(delivery);
    expect(buildCachedPageImageSource(uri, "secret-token")).toEqual({
      uri: delivery,
    });
    expect(buildCachedPageImageSource(uri, null)).toEqual({ uri: delivery });
  });
  it("preserves unknown/large raw pages and PDF assets instead of synthesizing delivery URLs", () => {
    for (const [sourceId, path] of [
      ["comic:book:0", "pages/99"],
      ["pdf:book:0", "pages/12"],
    ]) {
      expect(
        buildMobileContentAssetUrl(sourceId, path, {
          documentRevision: revision,
          imageDeliveryUrls: { "pages/12": delivery },
        }),
      ).toBe(
        buildMobileContentAssetUrl(sourceId, path, {
          documentRevision: revision,
        }),
      );
    }
  });
  it.each([
    `${delivery}&retry=1`,
    `${delivery}&access_token=secret`,
    `https://foreign.test${delivery}`,
    delivery.replace("/pages/12", "/pages/13"),
    delivery.replace("a".repeat(64), "b".repeat(64)),
  ])(
    "ignores invalid sparse hints while leaving raw authorization unchanged: %s",
    (invalid) => {
      expect(
        buildMobileContentAssetUrl("comic:book:0", "pages/12", {
          documentRevision: revision,
          imageDeliveryUrls: { "pages/12": invalid },
        }),
      ).toBe(
        buildMobileContentAssetUrl("comic:book:0", "pages/12", {
          documentRevision: revision,
        }),
      );
    },
  );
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

  it("revision-binds PDF page assets without changing comic URLs", () => {
    const documentRevision = `sha256:${"a".repeat(64)}`;
    expect(
      buildMobileContentAssetUrl("pdf:book:0", "pages/3", {
        documentRevision,
      }),
    ).toBe(
      `/api/content/asset?source_id=pdf%3Abook%3A0&path=pages%2F3&document_revision=${encodeURIComponent(documentRevision)}`,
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

  it("allows a scoped page-cache lookup before the direct-image token is ready", () => {
    const uri =
      "https://api.example.test/api/content/asset?source_id=comic%3Acomic-id%3A0&path=pages%2F12";
    expect(buildCachedPageImageSource(uri, null)).toEqual({ uri });
    expect(buildCachedPageImageSource(undefined, null)).toBeUndefined();
    expect(buildCachedPageImageSource(uri, "fresh-token")).toEqual(
      buildComicImageSource(uri, "fresh-token"),
    );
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
