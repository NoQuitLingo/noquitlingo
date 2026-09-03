import { createTestI18nRuntime } from "@lumoralingo/i18n/testing";
import { beforeAll, describe, expect, it } from "vitest";

import {
  buildEnrichedEpubToc,
  countNavigableEpubTocItems,
  findActiveEpubTocItem,
  flattenEpubToc,
  getAdjacentNavigableEpubTocItems,
  groupEpubUnitsByToc,
  type EpubTocItem,
  type EpubTocLocalization,
} from "./epubToc";

let localization: EpubTocLocalization;

beforeAll(async () => {
  const runtime = await createTestI18nRuntime("en-US");
  localization = {
    formatter: runtime.formatter,
    t: runtime.t.bind(runtime),
  };
});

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

  it("treats TOC fragments for the same source as one navigable section", () => {
    const tocWithFragmentHeadings: EpubTocItem[] = [
      {
        id: "chapter-1-heading-1",
        title: "Chapter 1 heading 1",
        source_id: "epub:book@u7:0",
        fragment: "heading-1",
      },
      {
        id: "chapter-1-heading-2",
        title: "Chapter 1 heading 2",
        source_id: "epub:book@u7:0",
        fragment: "heading-2",
      },
      {
        id: "chapter-1-heading-3",
        title: "Chapter 1 heading 3",
        source_id: "epub:book@u7:0",
        fragment: "heading-3",
      },
      {
        id: "chapter-2",
        title: "Chapter 2",
        source_id: "epub:book@u7:1",
      },
    ];

    expect(
      getAdjacentNavigableEpubTocItems(
        tocWithFragmentHeadings,
        "epub:book@u7:0",
      ),
    ).toEqual({
      previous: null,
      next: {
        item: tocWithFragmentHeadings[3],
        sourceId: "epub:book@u7:1",
      },
    });
    expect(
      getAdjacentNavigableEpubTocItems(
        tocWithFragmentHeadings,
        "epub:book@u7:1",
      ),
    ).toEqual({
      previous: {
        item: tocWithFragmentHeadings[0],
        sourceId: "epub:book@u7:0",
      },
      next: null,
    });
  });

  it("nests parsed reading units under the official TOC section that covers their index range", () => {
    const officialToc: EpubTocItem[] = [
      {
        id: "official-what-is-economics",
        title: "What is Economics?",
        source_id: "epub:book@u2:3",
        chapter_index: 3,
      },
      {
        id: "official-trade-offs",
        title: "Trade-Offs and Opportunity Cost",
        source_id: "epub:book@u2:8",
        chapter_index: 8,
      },
    ];
    const units = [
      { index: 1, title: "Title Page", source_id: "epub:book@u2:1" },
      { index: 3, title: "WHAT IS ECONOMICS?", source_id: "epub:book@u2:3" },
      { index: 4, title: "STUDYING SCARCITY", source_id: "epub:book@u2:4" },
      { index: 5, title: "MICROECONOMICS", source_id: "epub:book@u2:5" },
      {
        index: 8,
        title: "TRADE-OFFS AND OPPORTUNITY COST",
        source_id: "epub:book@u2:8",
      },
      {
        index: 9,
        title: "CONSIDERING OPPORTUNITY COST",
        source_id: "epub:book@u2:9",
      },
    ];

    const enriched = buildEnrichedEpubToc(officialToc, units, localization);

    expect(enriched.map((item) => item.title)).toEqual([
      "Front matter",
      "What is Economics?",
      "Trade-Offs and Opportunity Cost",
    ]);
    expect(enriched[0]?.children?.map((item) => item.title)).toEqual([
      "Title Page",
    ]);
    expect(enriched[1]?.children?.map((item) => item.title)).toEqual([
      "STUDYING SCARCITY",
      "MICROECONOMICS",
    ]);
    expect(enriched[2]?.children?.map((item) => item.title)).toEqual([
      "CONSIDERING OPPORTUNITY COST",
    ]);
    expect(countNavigableEpubTocItems(enriched)).toBe(6);
  });

  it("groups parsed units for the outer reading list using official TOC ranges", () => {
    const officialToc: EpubTocItem[] = [
      {
        id: "official-what-is-economics",
        title: "What is Economics?",
        source_id: "epub:book@u2:3",
        chapter_index: 3,
      },
      {
        id: "official-trade-offs",
        title: "Trade-Offs and Opportunity Cost",
        source_id: "epub:book@u2:8",
        chapter_index: 8,
      },
    ];
    const units = [
      { index: 1, title: "Title Page", source_id: "epub:book@u2:1" },
      { index: 3, title: "WHAT IS ECONOMICS?", source_id: "epub:book@u2:3" },
      { index: 4, title: "STUDYING SCARCITY", source_id: "epub:book@u2:4" },
      {
        index: 8,
        title: "TRADE-OFFS AND OPPORTUNITY COST",
        source_id: "epub:book@u2:8",
      },
    ];

    expect(
      groupEpubUnitsByToc(officialToc, units, localization).map((group) => ({
        title: group.title,
        unitTitles: group.units.map((unit) => unit.title),
      })),
    ).toEqual([
      { title: "Front matter", unitTitles: ["Title Page"] },
      {
        title: "What is Economics?",
        unitTitles: ["WHAT IS ECONOMICS?", "STUDYING SCARCITY"],
      },
      {
        title: "Trade-Offs and Opportunity Cost",
        unitTitles: ["TRADE-OFFS AND OPPORTUNITY COST"],
      },
    ]);
  });
});
