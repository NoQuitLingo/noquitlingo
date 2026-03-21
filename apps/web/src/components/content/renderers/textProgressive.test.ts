import { describe, expect, it } from "vitest";

import type { ContentBlock } from "../types";
import { sliceBlocksForVisibleCount } from "./textProgressive";

describe("sliceBlocksForVisibleCount", () => {
  const blocks: ContentBlock[] = [
    {
      type: "heading",
      text: "Section 1",
      level: 2,
    },
    {
      type: "paragraph",
      sentences: ["s1", "s2", "s3", "s4", "s5"],
    },
    {
      type: "image",
      image_path: "img/chapter-1.png",
      caption: "Chapter image",
    },
    {
      type: "paragraph",
      sentences: ["s6", "s7"],
    },
  ];

  it("does not render trailing image before preceding paragraph is fully visible", () => {
    const sliced = sliceBlocksForVisibleCount(blocks, 3);
    expect(sliced.map((block) => block.type)).toEqual(["heading", "paragraph"]);
    expect(sliced[1].sentences).toEqual(["s1", "s2", "s3"]);
  });

  it("renders image once all previous sentences become visible", () => {
    const sliced = sliceBlocksForVisibleCount(blocks, 5);
    expect(sliced.map((block) => block.type)).toEqual([
      "heading",
      "paragraph",
      "image",
    ]);
  });

  it("continues rendering subsequent paragraph with remaining budget", () => {
    const sliced = sliceBlocksForVisibleCount(blocks, 6);
    expect(sliced.map((block) => block.type)).toEqual([
      "heading",
      "paragraph",
      "image",
      "paragraph",
    ]);
    expect(sliced[3].sentences).toEqual(["s6"]);
  });
});
