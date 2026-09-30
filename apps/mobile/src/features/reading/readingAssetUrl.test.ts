import { describe, expect, it } from "vitest";
import { buildReadingAssetUrl } from "./readingAssetUrl";

describe("buildReadingAssetUrl", () => {
  const revision = "a".repeat(64);
  const delivery = `/api/content/delivery/image/42/images/${"b".repeat(64)}?revision=${revision}`;
  const options = {
    baseUrl: "https://reader.test",
    sourceId: "epub:book@u8:0",
    assetPath: "Images/page.png",
    documentRevision: revision,
    accessToken: "private-token",
  };
  it("selects only the actual sparse advertised original before building the authorized raw URL", () => {
    expect(
      buildReadingAssetUrl({
        ...options,
        imageDeliveryUrls: { "Images/page.png": delivery },
      }),
    ).toBe(delivery);
    expect(
      buildReadingAssetUrl({
        ...options,
        assetPath: "Images/large.png",
        imageDeliveryUrls: { "Images/page.png": delivery },
      }),
    ).toBe(buildReadingAssetUrl({ ...options, assetPath: "Images/large.png" }));
  });
  it.each([
    `${delivery}&token=secret`,
    `https://foreign.test${delivery}`,
    delivery.replace(revision, "c".repeat(64)),
    delivery.replace("/42/", "/book/"),
  ])(
    "ignores an untrusted advertisement without inventing an original URL: %s",
    (invalid) => {
      expect(
        buildReadingAssetUrl({
          ...options,
          imageDeliveryUrls: { "Images/page.png": invalid },
        }),
      ).toBe(buildReadingAssetUrl(options));
    },
  );
  it("binds an EPUB package asset to its exact artifact while preserving authentication", () => {
    const url = new URL(
      buildReadingAssetUrl({
        baseUrl: "https://reader.test",
        sourceId: "epub:book@u8:0",
        assetPath: "Images/page.png",
        documentRevision: "a".repeat(64),
        accessToken: "test-token",
      }),
    );
    expect(url.searchParams.get("document_revision")).toBe("a".repeat(64));
    expect(url.searchParams.get("token")).toBe("test-token");
    expect(url.searchParams.get("path")).toBe("Images/page.png");
  });
  it("builds a canonical content asset url from source_id", () => {
    expect(
      buildReadingAssetUrl({
        baseUrl: "http://127.0.0.1:8000/",
        sourceId: "epub:book-id:7",
        assetPath: "images/cover.jpg",
      }),
    ).toBe(
      "http://127.0.0.1:8000/api/content/asset?source_id=epub%3Abook-id%3A7&path=images%2Fcover.jpg",
    );
  });

  it("adds a token query for protected content assets when an access token exists", () => {
    expect(
      buildReadingAssetUrl({
        baseUrl: "http://127.0.0.1:8000",
        sourceId: "epub:book-id:7",
        assetPath: "images/cover.jpg",
        accessToken: "secret-token",
      }),
    ).toBe(
      "http://127.0.0.1:8000/api/content/asset?source_id=epub%3Abook-id%3A7&path=images%2Fcover.jpg&token=secret-token",
    );
  });

  it("preserves an existing access_token query parameter on absolute urls", () => {
    expect(
      buildReadingAssetUrl({
        baseUrl: "http://127.0.0.1:8000",
        sourceId: "epub:book-id:7",
        assetPath:
          "https://cdn.example.com/api/content/asset?path=cover.jpg&access_token=already-set",
        accessToken: "secret-token",
      }),
    ).toBe(
      "https://cdn.example.com/api/content/asset?path=cover.jpg&access_token=already-set",
    );
  });

  it("preserves existing token or access_token query params on absolute urls", () => {
    expect(
      buildReadingAssetUrl({
        baseUrl: "http://127.0.0.1:8000",
        sourceId: "epub:book-id:7",
        assetPath:
          "https://cdn.example.com/api/content/asset?path=cover.jpg&token=already-set",
        accessToken: "secret-token",
      }),
    ).toBe(
      "https://cdn.example.com/api/content/asset?path=cover.jpg&token=already-set",
    );
  });
});
