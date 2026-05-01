import { describe, expect, it } from "vitest";

import {
  countNavigableEpubTocItems,
  findActiveEpubTocItem,
  flattenEpubToc,
  getAdjacentNavigableEpubTocItems,
  type EpubTocItem,
} from "./epubToc";

describe("epubToc helpers", () => {
  const toc: EpubTocItem[] = [
    {
      id: "part-1",
      title: "Part 1",
      children: [
        { id: "chapter-1", title: "Chapter 1", source_id: "epub:book:0" },
        { id: "chapter-2", title: "Chapter 2", source_id: "epub:book:1" },
      ],
    },
    { id: "appendix", title: "Appendix" },
  ];

  it("flattens nested TOC items with depth and parent ids", () => {
    expect(
      flattenEpubToc(toc).map(({ item, depth, parentIds }) => ({
        id: item.id,
        depth,
        parentIds,
      })),
    ).toEqual([
      { id: "part-1", depth: 0, parentIds: [] },
      { id: "chapter-1", depth: 1, parentIds: ["part-1"] },
      { id: "chapter-2", depth: 1, parentIds: ["part-1"] },
      { id: "appendix", depth: 0, parentIds: [] },
    ]);
  });

  it("finds the active TOC item by source id", () => {
    expect(findActiveEpubTocItem(toc, "epub:book:1")?.id).toBe("chapter-2");
    expect(findActiveEpubTocItem(toc, "epub:book:missing")).toBeNull();
  });

  it("counts only entries that can navigate to source ids", () => {
    expect(countNavigableEpubTocItems(toc)).toBe(2);
  });

  it("finds previous and next navigable TOC items around the active source", () => {
    expect(getAdjacentNavigableEpubTocItems(toc, "epub:book:1")).toEqual({
      previous: { item: toc[0].children?.[0], sourceId: "epub:book:0" },
      next: null,
    });
    expect(getAdjacentNavigableEpubTocItems(toc, "epub:book:0")).toEqual({
      previous: null,
      next: { item: toc[0].children?.[1], sourceId: "epub:book:1" },
    });
    expect(getAdjacentNavigableEpubTocItems(toc, "epub:book:missing")).toEqual({
      previous: null,
      next: null,
    });
  });
});
