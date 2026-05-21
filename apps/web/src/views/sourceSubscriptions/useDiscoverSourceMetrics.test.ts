import { describe, expect, it, vi } from "vitest";

import { parseDiscoverSourceCoverCandidates } from "./useDiscoverSourceMetrics";
import { resolveListCoverImageUrl } from "../../utils/coverResource";

vi.mock("../../utils/coverResource", () => ({
  resolveListCoverImageUrl: vi.fn((value: unknown) => {
    const item = value as {
      cover?: { thumbnail_url?: string | null } | null;
      thumbnail_url?: string | null;
      cover_url?: string | null;
    };
    const candidate =
      item.cover?.thumbnail_url?.trim() ||
      item.thumbnail_url?.trim() ||
      item.cover_url?.trim() ||
      "";
    return candidate ? `resolved:${candidate}` : undefined;
  }),
}));

describe("parseDiscoverSourceCoverCandidates", () => {
  it("parses remote payload covers using structured thumbnail, flat thumbnail, then cover url priority", () => {
    expect(
      parseDiscoverSourceCoverCandidates({
        items: [
          {
            cover: { thumbnail_url: " /structured.webp " },
            thumbnail_url: "/flat.webp",
            cover_url: "/original.jpg",
          },
          {
            cover: { thumbnail_url: "" },
            thumbnail_url: " /flat-2.webp ",
            cover_url: "/original-2.jpg",
          },
          {
            cover: { thumbnail_url: " " },
            thumbnail_url: "\t",
            cover_url: " /original-3.jpg ",
          },
        ],
      }),
    ).toEqual([
      "resolved:/structured.webp",
      "resolved:/flat-2.webp",
      "resolved:/original-3.jpg",
    ]);
  });

  it("delegates payload entries to the shared list cover resolver", () => {
    vi.mocked(resolveListCoverImageUrl).mockClear();

    parseDiscoverSourceCoverCandidates({ books: [{ thumbnail_url: "/book.webp" }] });

    expect(resolveListCoverImageUrl).toHaveBeenCalledWith({
      thumbnail_url: "/book.webp",
    });
  });
});
