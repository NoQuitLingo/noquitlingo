import type {
  NativeReadingArticle,
  NativeReadingNode,
  NormalizedArticleNodes,
} from "./types";
import { formatReadingMetaLine } from "../readingHeader";

const normalizeSentences = (sentences?: string[]): string[] =>
  (sentences || []).map((sentence) => sentence.trim()).filter(Boolean);

const PARAGRAPH_SENTENCES_PER_NODE = 2;

const normalizeHeadingText = (value: string): string =>
  value.trim().toLowerCase().replace(/\s+/g, " ");

const isDuplicateTitleHeading = (
  blockText: string | undefined,
  articleTitle: string | undefined,
  headingIndex: number,
): boolean => {
  if (headingIndex !== 0) {
    return false;
  }

  const normalizedBlock = normalizeHeadingText(blockText || "");
  const normalizedTitle = normalizeHeadingText(articleTitle || "");
  return Boolean(
    normalizedBlock && normalizedTitle && normalizedBlock === normalizedTitle,
  );
};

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
  let headingIndex = 0;

  const title = article.title?.trim();
  if (title) {
    const metaLine = formatReadingMetaLine({
      filename: article.metadata?.filename,
      sentenceCount: article.sentence_count,
      wordCount: article.word_count,
    });

    nodes.push({
      kind: "article-header",
      nodeId: "article-header",
      blockIndex: -1,
      title,
      metaLine,
    });
  }

  article.blocks.forEach((block, blockIndex) => {
    if (block.type === "paragraph") {
      const sentences = normalizeSentences(block.sentences);
      if (!sentences.length) {
        return;
      }

      const chunkCount = Math.ceil(sentences.length / PARAGRAPH_SENTENCES_PER_NODE);
      for (let chunkIndex = 0; chunkIndex < chunkCount; chunkIndex += 1) {
        const chunkStart = chunkIndex * PARAGRAPH_SENTENCES_PER_NODE;
        const chunkSentences = sentences.slice(
          chunkStart,
          chunkStart + PARAGRAPH_SENTENCES_PER_NODE,
        );
        const nodeIndex = nodes.length;
        const sentenceStartIndex = sentenceIndex + chunkStart;
        const sentenceEndIndex = sentenceStartIndex + chunkSentences.length - 1;

        nodes.push({
          kind: "paragraph",
          nodeId:
            chunkCount === 1
              ? `paragraph:${blockIndex}`
              : `paragraph:${blockIndex}:${chunkIndex}`,
          blockIndex,
          blockId: block.block_id,
          anchorId: block.anchor_id,
          sentences: chunkSentences,
          listKind: block.list_kind,
          listLevel: block.list_level,
          listIndex: block.list_index,
          sentenceStartIndex,
          sentenceEndIndex,
          paragraphChunkIndex: chunkIndex,
          paragraphChunkCount: chunkCount,
        });

        for (
          let index = sentenceStartIndex;
          index <= sentenceEndIndex;
          index += 1
        ) {
          sentenceToNodeIndex[index] = nodeIndex;
        }
      }

      sentenceIndex += sentences.length;
      return;
    }

    if (block.type === "image") {
      nodes.push({
        kind: "image",
        nodeId: `image:${blockIndex}`,
        blockIndex,
        blockId: block.block_id,
        anchorId: block.anchor_id,
        pageIndex: block.page_index,
        imageWidth: block.image_width,
        imageHeight: block.image_height,
        imagePath: block.image_path || "",
        alt: block.alt,
        caption: block.caption,
      });
      return;
    }

    if (block.type === "heading" || block.type === "subtitle") {
      if (block.type === "heading") {
        const duplicateTitleHeading = isDuplicateTitleHeading(
          block.text,
          article.title,
          headingIndex,
        );
        headingIndex += 1;
        if (duplicateTitleHeading) {
          return;
        }
      }

      nodes.push({
        kind: block.type,
        nodeId: `${block.type}:${blockIndex}`,
        blockIndex,
        blockId: block.block_id,
        anchorId: block.anchor_id,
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
