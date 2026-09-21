import { describe, expect, it, vi } from "vitest";

import {
  resolveLargeCoverImageUrl,
  resolveListCoverImageUrl,
} from "./coverResource";
import { resolveCoverImageUrl } from "./mediaUrl";

vi.mock("./mediaUrl", () => ({
  resolveCoverImageUrl: vi.fn((value: unknown) =>
    typeof value === "string" && value.trim()
      ? `resolved:${value.trim()}`
      : undefined,
  ),
}));

describe("resolveListCoverImageUrl", () => {
  it("prefers structured thumbnails, then flat thumbnails, then legacy covers", () => {
    expect(
      resolveListCoverImageUrl({
        cover: { thumbnail_url: " /structured.webp " },
        thumbnail_url: "/flat.webp",
        cover_url: "/original.jpg",
      }),
    ).toBe("resolved:/structured.webp");

    expect(
      resolveListCoverImageUrl({
        cover: { thumbnail_url: " " },
        thumbnail_url: " /flat.webp ",
        cover_url: "/original.jpg",
      }),
    ).toBe("resolved:/flat.webp");

    expect(
      resolveListCoverImageUrl({
        cover: { thumbnail_url: "" },
        thumbnail_url: "\t",
        cover_url: " /original.jpg ",
      }),
    ).toBe("resolved:/original.jpg");
  });

  it("prefers podcast artwork thumbnails before legacy feed images", () => {
    expect(
      resolveListCoverImageUrl({
        artwork: {
          thumbnail_url: "/api/podcast/feed/1/artwork?variant=thumb",
          image_url: "/api/podcast/feed/1/artwork",
        },
        cover: { thumbnail_url: "/legacy-cover-thumb.jpg" },
        image_url: "https://cdn.example.com/original.jpg",
      }),
    ).toBe("resolved:/api/podcast/feed/1/artwork?variant=thumb");
  });

  it("falls back to structured artwork images before direct artwork URLs", () => {
    expect(
      resolveListCoverImageUrl({
        artwork: {
          thumbnail_url: " ",
          image_url: "/api/podcast/episode/2/artwork",
        },
        artwork_url: "https://cdn.example.com/search-artwork.jpg",
      }),
    ).toBe("resolved:/api/podcast/episode/2/artwork");
  });

  it("returns undefined when every candidate is empty or missing", () => {
    expect(
      resolveListCoverImageUrl({
        cover: { thumbnail_url: " " },
        thumbnail_url: "",
        cover_url: null,
      }),
    ).toBeUndefined();
  });

  it("does not resolve inline data image candidates for list covers", () => {
    vi.mocked(resolveCoverImageUrl).mockClear();

    expect(
      resolveListCoverImageUrl({
        cover_url: "data:image/jpeg;base64,abc",
      }),
    ).toBeUndefined();

    expect(resolveCoverImageUrl).not.toHaveBeenCalled();
  });

  it("uses the shared audiobook cover field when no thumbnail is available", () => {
    expect(
      resolveListCoverImageUrl({
        cover_image_url: " /api/content/audiobook/books/rss-book/cover ",
      }),
    ).toBe("resolved:/api/content/audiobook/books/rss-book/cover");
  });

  it("delegates the selected candidate to resolveCoverImageUrl", () => {
    vi.mocked(resolveCoverImageUrl).mockClear();

    resolveListCoverImageUrl({ thumbnail_url: "/thumb.webp" });

    expect(resolveCoverImageUrl).toHaveBeenCalledWith("/thumb.webp");
  });
});

describe("resolveLargeCoverImageUrl", () => {
  it("prefers full cover artwork before thumbnails for large review covers", () => {
    expect(
      resolveLargeCoverImageUrl({
        cover: {
          thumbnail_url: "/api/content/asset?source_id=book:1&path=cover-thumb",
          image_url: "/api/content/asset?source_id=book:1&path=cover",
        },
        thumbnail_url: "/flat-thumb.jpg",
        cover_url: "/fallback-cover.jpg",
      }),
    ).toBe("resolved:/api/content/asset?source_id=book:1&path=cover");

    expect(
      resolveLargeCoverImageUrl({
        thumbnail_url: "/api/podcast/episode/9/artwork?variant=thumb",
        image_url: "https://cdn.example.com/podcast-full.jpg",
      }),
    ).toBe("resolved:https://cdn.example.com/podcast-full.jpg");
  });

  it("uses the shared audiobook cover field for full-size surfaces", () => {
    expect(
      resolveLargeCoverImageUrl({
        cover_image_url: " /api/content/audiobook/books/rss-book/cover ",
      }),
    ).toBe("resolved:/api/content/audiobook/books/rss-book/cover");
  });

  it("falls back to thumbnails when no full-size cover exists", () => {
    expect(
      resolveLargeCoverImageUrl({
        thumbnail_url: " /thumb.webp ",
      }),
    ).toBe("resolved:/thumb.webp");
  });
});
