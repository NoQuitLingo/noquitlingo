import type { NativeReadingArticle, NativeReadingNode, NormalizedArticleNodes } from "./types";

const normalizeSentences = (sentences?: string[]): string[] =>
  (sentences || []).map((sentence) => sentence.trim()).filter(Boolean);

export const normalizeArticleNodes = (
  article?: NativeReadingArticle | null,
): NormalizedArticleNodes => {
  if (!article?.blocks?.length) {
    return {
      nodes: [],
      sentenceToNodeIndex: {},
      totalSentenceCount: 0,
    };
  }

  const nodes: NativeReadingNode[] = [];
  const sentenceToNodeIndex: Record<number, number> = {};
  let sentenceIndex = 0;

  article.blocks.forEach((block, blockIndex) => {
    if (block.type === "paragraph") {
      const sentences = normalizeSentences(block.sentences);
      if (!sentences.length) {
        return;
      }

      const nodeIndex = nodes.length;
      const sentenceStartIndex = sentenceIndex;
      const sentenceEndIndex = sentenceIndex + sentences.length - 1;

      nodes.push({
        kind: "paragraph",
        nodeId: `paragraph:${blockIndex}`,
        blockIndex,
        sentences,
        sentenceStartIndex,
        sentenceEndIndex,
      });

      for (let index = sentenceStartIndex; index <= sentenceEndIndex; index += 1) {
        sentenceToNodeIndex[index] = nodeIndex;
      }

      sentenceIndex = sentenceEndIndex + 1;
      return;
    }

    if (block.type === "image") {
      nodes.push({
        kind: "image",
        nodeId: `image:${blockIndex}`,
        blockIndex,
        imagePath: block.image_path || "",
        alt: block.alt,
        caption: block.caption,
      });
      return;
    }

    if (block.type === "heading" || block.type === "subtitle") {
      nodes.push({
        kind: block.type,
        nodeId: `${block.type}:${blockIndex}`,
        blockIndex,
        text: block.text || "",
        level: block.level,
      });
    }
  });

  return {
    nodes,
    sentenceToNodeIndex,
    totalSentenceCount: sentenceIndex,
  };
};
