import { describe, expect, it } from "vitest";

import type { NativeReadingNode } from "./types";
import {
  buildPinnedChunkPlan,
  collectPinnedChunkSentences,
  findPinnedChunkForSentence,
  selectInitialPinnedChunks,
} from "./pinnedReadingChunks";

const paragraph = (
  nodeId: string,
  blockIndex: number,
  sentenceStartIndex: number,
  sentenceCount: number,
): NativeReadingNode => ({
  kind: "paragraph",
  nodeId,
  blockIndex,
  sentences: Array.from(
    { length: sentenceCount },
    (_, index) => `Sentence ${sentenceStartIndex + index}.`,
  ),
  sentenceStartIndex,
  sentenceEndIndex: sentenceStartIndex + sentenceCount - 1,
});

const nodes: NativeReadingNode[] = [
  {
    kind: "article-header",
    nodeId: "header",
    blockIndex: -1,
    title: "Benchmark",
  },
  paragraph("p0", 0, 0, 2),
  paragraph("p1", 1, 2, 2),
  paragraph("p2", 2, 4, 2),
  paragraph("p3", 3, 6, 2),
  paragraph("p4", 4, 8, 2),
  { kind: "heading", nodeId: "h1", blockIndex: 5, text: "Part Two" },
  paragraph("p5", 6, 10, 2),
];

describe("pinnedReadingChunks", () => {
  it("splits normalized nodes into deterministic paragraph chunks", () => {
    const plan = buildPinnedChunkPlan(nodes, { maxParagraphsPerChunk: 2 });

    expect(plan.totalNodeCount).toBe(nodes.length);
    expect(plan.totalSentenceCount).toBe(12);
    expect(plan.chunks).toEqual([
      expect.objectContaining({
        chunkIndex: 0,
        nodeStartIndex: 0,
        nodeEndIndex: 2,
        paragraphCount: 2,
        sentenceStartIndex: 0,
        sentenceEndIndex: 3,
      }),
      expect.objectContaining({
        chunkIndex: 1,
        nodeStartIndex: 3,
        nodeEndIndex: 4,
        paragraphCount: 2,
        sentenceStartIndex: 4,
        sentenceEndIndex: 7,
      }),
      expect.objectContaining({
        chunkIndex: 2,
        nodeStartIndex: 5,
        nodeEndIndex: 7,
        paragraphCount: 2,
        sentenceStartIndex: 8,
        sentenceEndIndex: 11,
      }),
    ]);
  });

  it("finds the chunk that contains a resume sentence", () => {
    const plan = buildPinnedChunkPlan(nodes, { maxParagraphsPerChunk: 2 });

    expect(findPinnedChunkForSentence(plan, 0)).toBe(0);
    expect(findPinnedChunkForSentence(plan, 7)).toBe(1);
    expect(findPinnedChunkForSentence(plan, 11)).toBe(2);
    expect(findPinnedChunkForSentence(plan, 99)).toBeNull();
  });

  it("selects initial chunks from the resume target forward", () => {
    const plan = buildPinnedChunkPlan(nodes, { maxParagraphsPerChunk: 2 });

    expect(
      selectInitialPinnedChunks(plan, {
        targetSentenceIndex: 8,
        afterTargetChunkCount: 0,
      }),
    ).toEqual([2]);
    expect(
      selectInitialPinnedChunks(plan, {
        targetSentenceIndex: 4,
        afterTargetChunkCount: 1,
      }),
    ).toEqual([1, 2]);
    expect(selectInitialPinnedChunks(plan, { initialChunkCount: 2 })).toEqual([
      0,
      1,
    ]);
  });

  it("collects sentences for pre-append preparation", () => {
    const plan = buildPinnedChunkPlan(nodes, { maxParagraphsPerChunk: 2 });

    expect(collectPinnedChunkSentences(plan.chunks[1])).toEqual([
      "Sentence 4.",
      "Sentence 5.",
      "Sentence 6.",
      "Sentence 7.",
    ]);
  });
});
