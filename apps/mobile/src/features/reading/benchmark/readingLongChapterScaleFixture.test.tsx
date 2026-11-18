import React from "react";
import { render } from "@testing-library/react-native/pure";
import { describe, expect, it, vi } from "vitest";

import { NativeParagraphBlock } from "../native/NativeParagraphBlock";
import { normalizeArticleNodes } from "../native/normalizeArticleNodes";
import {
  buildPinnedChunkPlan,
  findPinnedChunkForSentence,
  selectInitialPinnedChunks,
} from "../native/pinnedReadingChunks";
import { buildNativeSentenceTokenSpans } from "../native/renderSentenceTokens";
import type { NativeParagraphNode } from "../native/types";
import {
  createLongChapterScaleArticle,
  createLongChapterScaleDecorations,
  longChapterScaleSentence,
  LONG_CHAPTER_SCALE,
} from "./readingLongChapterScaleFixture";

vi.mock("expo-router", () => ({
  useNavigation: () => ({
    isFocused: () => true,
    addListener: () => () => {},
  }),
}));

type SerializedNode = {
  type: string;
  props: Record<string, unknown>;
  children?: Array<SerializedNode | string> | null;
};

const collectSerializedNodes = (
  value: SerializedNode | SerializedNode[] | string | null,
): SerializedNode[] => {
  if (value === null || typeof value === "string") return [];
  if (Array.isArray(value)) return value.flatMap(collectSerializedNodes);
  return [value, ...(value.children || []).flatMap(collectSerializedNodes)];
};

describe("long-chapter reading scale fixture", () => {
  it("matches the measured Chapter 2 normalization and resume shape", () => {
    const article = createLongChapterScaleArticle();
    const normalized = normalizeArticleNodes(article);
    const sourceParagraphs = article.blocks.filter(
      (block) => block.type === "paragraph",
    );
    const paragraphNodes = normalized.nodes.filter(
      (node) => node.kind === "paragraph",
    );
    const imageNodes = normalized.nodes.filter((node) => node.kind === "image");

    expect(normalized.totalSentenceCount).toBe(
      LONG_CHAPTER_SCALE.sentenceCount,
    );
    expect(sourceParagraphs).toHaveLength(
      LONG_CHAPTER_SCALE.sourceParagraphCount,
    );
    expect(paragraphNodes).toHaveLength(
      LONG_CHAPTER_SCALE.normalizedParagraphCount,
    );
    expect(imageNodes).toHaveLength(LONG_CHAPTER_SCALE.imageCount);
    expect(normalized.nodes).toHaveLength(
      LONG_CHAPTER_SCALE.normalizedNodeCount,
    );

    const plan = buildPinnedChunkPlan(normalized.nodes, {
      maxParagraphsPerChunk: 4,
    });
    const targetChunk = findPinnedChunkForSentence(
      plan,
      LONG_CHAPTER_SCALE.resumeSentenceIndex,
    );
    expect(targetChunk).not.toBeNull();

    const initialChunks = selectInitialPinnedChunks(plan, {
      targetSentenceIndex: LONG_CHAPTER_SCALE.resumeSentenceIndex,
      initialChunkCount: 2,
      afterTargetChunkCount: 1,
    });
    expect(initialChunks).toEqual([targetChunk, (targetChunk as number) + 1]);
    expect(
      initialChunks.reduce(
        (total, chunkIndex) => total + plan.chunks[chunkIndex].sentenceCount,
        0,
      ),
    ).toBeLessThanOrEqual(16);
  });

  it("exercises realistic rich-span and account-decoration cardinalities", () => {
    const normalized = normalizeArticleNodes(createLongChapterScaleArticle());
    const decorations = createLongChapterScaleDecorations();
    let richSpanCount = 0;
    let lookupEligibleSpanCount = 0;

    expect(decorations.knownWords).toHaveLength(
      LONG_CHAPTER_SCALE.knownWordCount,
    );
    expect(decorations.studyWordSet).toHaveLength(
      LONG_CHAPTER_SCALE.studyWordCount,
    );
    expect(decorations.studyPhraseSet).toHaveLength(
      LONG_CHAPTER_SCALE.studyPhraseCount,
    );

    normalized.nodes.forEach((node) => {
      if (node.kind !== "paragraph") return;
      node.sentences.forEach((text) => {
        const spans = buildNativeSentenceTokenSpans({
          text,
          ...decorations,
          preserveWordBoundaries: true,
        });
        richSpanCount += spans.length;
        lookupEligibleSpanCount += spans.filter(
          (span) => span.lookupText,
        ).length;
      });
    });

    expect(richSpanCount).toBe(13_284);
    expect(lookupEligibleSpanCount).toBe(6_642);
  });

  it("bypasses CSS interop inside the token hot path only", () => {
    const decorations = createLongChapterScaleDecorations();
    const node: NativeParagraphNode = {
      kind: "paragraph",
      nodeId: "long-chapter-hot-path",
      blockIndex: 0,
      sentences: [longChapterScaleSentence],
      sentenceStartIndex: LONG_CHAPTER_SCALE.resumeSentenceIndex,
      sentenceEndIndex: LONG_CHAPTER_SCALE.resumeSentenceIndex,
      listKind: "ordered",
      listLevel: 1,
      listIndex: 3,
    };
    const result = render(
      <NativeParagraphBlock
        node={node}
        itemIndex={160}
        {...decorations}
        unclearSentenceMap={{ [LONG_CHAPTER_SCALE.resumeSentenceIndex]: {} }}
        onSentencePress={() => undefined}
      />,
    );

    const serialized = result.toJSON() as
      SerializedNode | SerializedNode[] | null;
    const paragraphRoot = Array.isArray(serialized)
      ? serialized[0]
      : serialized;
    const tokenRow = collectSerializedNodes(serialized).find(
      (entry) =>
        entry.props.testID ===
        `native-token-row-${LONG_CHAPTER_SCALE.resumeSentenceIndex}`,
    );

    // Keep the paragraph shell on its established layout path: bypassing it
    // changes resume-anchor restoration on device. The thousands of token-level
    // primitives inside the sentence are the measured CssInterop hotspot.
    expect(paragraphRoot?.props.cssInterop).toBeUndefined();
    expect(tokenRow?.props.cssInterop).toBe(false);

    const tokenPrimitives = collectSerializedNodes(tokenRow ?? null).filter(
      (entry) => ["Text", "View"].includes(entry.type),
    );
    expect(tokenPrimitives.length).toBeGreaterThan(30);
    expect(
      tokenPrimitives.every((entry) => entry.props.cssInterop === false),
    ).toBe(true);
  });
});
