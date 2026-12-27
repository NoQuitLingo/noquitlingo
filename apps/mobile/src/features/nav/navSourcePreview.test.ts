import { describe, expect, it } from "vitest";
import { pickRandomPreviewSources } from "@noquitlingo/shared";

describe("pickRandomPreviewSources", () => {
  it("samples three distinct preview covers using the supplied random source", () => {
    const sources = [
      {
        id: "reading-1",
        itemId: "book-a",
        title: "Alpha Reader",
        coverImage: "https://example.com/a.jpg",
      },
      {
        id: "reading-4",
        itemId: "book-d",
        title: "Delta Reader",
        coverImage: undefined,
      },
      {
        id: "reading-2",
        itemId: "book-b",
        title: "Beta Reader",
        coverImage: "https://example.com/b.jpg",
      },
      {
        id: "reading-3",
        itemId: "book-c",
        title: "Gamma Reader",
        coverImage: "https://example.com/c.jpg",
      },
    ];

    const sequence = [0.9, 0.1, 0.7];
    let index = 0;
    const random = () => sequence[index++] ?? 0;

    expect(
      pickRandomPreviewSources(sources, 3, random).map((item) => item.itemId),
    ).toEqual(["book-c", "book-a", "book-b"]);
  });
});
