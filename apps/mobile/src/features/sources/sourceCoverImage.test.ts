import { describe, expect, it } from "vitest";

import { vi } from "vitest";

vi.mock("../../utils/navHelpers", () => ({
  isProtectedAssetUrl: (value?: string) =>
    Boolean(
      value &&
        (value.includes("/api/content/asset") ||
          value.includes("/api/content/cover-asset")),
    ),
}));

import { buildSourceCoverImageSource } from "./sourceCoverImage";

describe("buildSourceCoverImageSource", () => {
  it("returns undefined for missing uris", () => {
    expect(buildSourceCoverImageSource(undefined, null)).toBeUndefined();
  });

  it("returns a plain uri source for public covers", () => {
    expect(
      buildSourceCoverImageSource("https://cdn.example.com/cover.jpg", null),
    ).toEqual({ uri: "https://cdn.example.com/cover.jpg" });
  });

  it("keeps the legacy plain source for protected covers without token", () => {
    expect(
      buildSourceCoverImageSource(
        "http://127.0.0.1:8000/api/content/asset?path=cover.jpg",
        null,
      ),
    ).toEqual({
      uri: "http://127.0.0.1:8000/api/content/asset?path=cover.jpg",
    });
  });

  it("can defer protected covers until an auth token is ready", () => {
    expect(
      buildSourceCoverImageSource(
        "http://127.0.0.1:8000/api/content/asset?path=cover.jpg",
        null,
        { deferProtectedUntilToken: true },
      ),
    ).toBeUndefined();
  });

  it("adds authorization headers and token query for protected covers when token exists", () => {
    expect(
      buildSourceCoverImageSource(
        "http://127.0.0.1:8000/api/content/asset?path=cover.jpg",
        "secret-token",
      ),
    ).toEqual({
      uri: "http://127.0.0.1:8000/api/content/asset?path=cover.jpg&token=secret-token",
      headers: {
        Authorization: "Bearer secret-token",
      },
    });
  });

  it("adds authorization headers and token query for protected cover asset thumbnails", () => {
    expect(
      buildSourceCoverImageSource(
        "http://127.0.0.1:8000/api/content/cover-asset?cover_id=abc&variant=thumb&v=v2",
        "secret-token",
      ),
    ).toEqual({
      uri: "http://127.0.0.1:8000/api/content/cover-asset?cover_id=abc&variant=thumb&v=v2&token=secret-token",
      headers: {
        Authorization: "Bearer secret-token",
      },
    });
  });

  it("does not duplicate existing token query parameters", () => {
    expect(
      buildSourceCoverImageSource(
        "http://127.0.0.1:8000/api/content/asset?path=cover.jpg&token=already-set",
        "secret-token",
      ),
    ).toEqual({
      uri: "http://127.0.0.1:8000/api/content/asset?path=cover.jpg&token=already-set",
      headers: {
        Authorization: "Bearer secret-token",
      },
    });
  });
});
