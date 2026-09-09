import { describe, expect, it } from "vitest";
import { buildReadingAssetUrl } from "./readingAssetUrl";

describe("buildReadingAssetUrl", () => {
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
