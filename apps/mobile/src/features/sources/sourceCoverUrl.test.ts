import { describe, expect, it, vi } from "vitest";

vi.mock("../../utils/navHelpers", () => ({
  resolveAssetUrl: (value?: string | null) => {
    const trimmed = (value || "").trim();
    if (!trimmed) {
      return undefined;
    }
    if (/^[a-z][a-z\d+.-]*:/i.test(trimmed)) {
      return trimmed;
    }
    if (trimmed.startsWith("/")) {
      return `http://127.0.0.1:8000${trimmed}`;
    }
    return `http://127.0.0.1:8000/${trimmed}`;
  },
}));

import {
  resolveSourceLargeCoverUrl,
  resolveSourceCoverUrl,
  resolveSourceListCoverUrl,
} from "./sourceCoverUrl";

describe("resolveSourceCoverUrl", () => {
  it("returns undefined for blank values", () => {
    expect(resolveSourceCoverUrl(undefined)).toBeUndefined();
    expect(resolveSourceCoverUrl("   ")).toBeUndefined();
  });

  it("preserves absolute http urls", () => {
    expect(resolveSourceCoverUrl("https://cdn.example.com/cover.jpg")).toBe(
      "https://cdn.example.com/cover.jpg",
    );
  });

  it("rejects data urls for list covers", () => {
    const dataUrl = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD";
    expect(resolveSourceCoverUrl(dataUrl)).toBeUndefined();
  });

  it("resolves root-relative backend assets", () => {
    expect(resolveSourceCoverUrl("/api/content/asset?path=cover.jpg")).toBe(
      "http://127.0.0.1:8000/api/content/asset?path=cover.jpg",
    );
  });

  it("resolves plain relative asset paths", () => {
    expect(resolveSourceCoverUrl("covers/demo.jpg")).toBe(
      "http://127.0.0.1:8000/covers/demo.jpg",
    );
  });

  it("prefers structured list thumbnails over flat thumbnails and legacy cover urls", () => {
    expect(
      resolveSourceListCoverUrl({
        cover_url: "/api/content/asset?path=cover",
        thumbnail_url: "/api/content/asset?path=flat-thumb",
        cover: {
          thumbnail_url: "/api/content/asset?path=cover-thumb",
          image_url: "/api/content/asset?path=cover",
        },
      }),
    ).toBe("http://127.0.0.1:8000/api/content/asset?path=cover-thumb");
  });

  it("falls back to flat list thumbnails when structured thumbnails are blank", () => {
    expect(
      resolveSourceListCoverUrl({
        cover_url: "/api/content/asset?path=cover",
        thumbnail_url: "/api/content/asset?path=flat-thumb",
        cover: {
          thumbnail_url: "   ",
          image_url: "/api/content/asset?path=cover",
        },
      }),
    ).toBe("http://127.0.0.1:8000/api/content/asset?path=flat-thumb");
  });

  it("falls back to cover urls when thumbnail fields are missing", () => {
    expect(
      resolveSourceListCoverUrl({
        cover_url: "/api/content/asset?path=cover",
        cover: null,
      }),
    ).toBe("http://127.0.0.1:8000/api/content/asset?path=cover");
  });

  it("resolves audiobook cover_image_url through the shared cover path", () => {
    const audiobook = {
      cover_image_url: "/api/content/audiobook/books/rss-book/cover",
    };
    expect(resolveSourceListCoverUrl(audiobook)).toBe(
      "http://127.0.0.1:8000/api/content/audiobook/books/rss-book/cover",
    );
    expect(resolveSourceLargeCoverUrl(audiobook)).toBe(
      "http://127.0.0.1:8000/api/content/audiobook/books/rss-book/cover",
    );
  });

  it("prefers full-size artwork before thumbnails for large cover displays", () => {
    expect(
      resolveSourceLargeCoverUrl({
        cover_url: "/api/content/asset?path=fallback-cover",
        thumbnail_url: "/api/content/asset?path=flat-thumb",
        cover: {
          thumbnail_url: "/api/content/asset?path=cover-thumb",
          image_url: "/api/content/asset?path=cover",
        },
      }),
    ).toBe("http://127.0.0.1:8000/api/content/asset?path=cover");
  });

  it("uses thumbnails as the large-cover fallback", () => {
    expect(
      resolveSourceLargeCoverUrl({
        thumbnail_url: "/api/content/asset?path=flat-thumb",
      }),
    ).toBe("http://127.0.0.1:8000/api/content/asset?path=flat-thumb");
  });
});
