import {
  getMathImageCompanion,
  getSourceTextLayout,
  type ContentBlock,
} from "@noquitlingo/shared";
import type {
  NativeReadingArticle,
  NativeReadingNode,
  NormalizedArticleNodes,
} from "./types";
import {
  formatReadingMetaLine,
  type ReadingMetaLocalization,
} from "../readingHeader";
import { buildNativeBlockSentenceInlineSpans } from "./inlineSemantics";

const AUTHORED_SPACING_RE =
  /[\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/u;

const normalizeSentences = (sentences?: string[]): string[] =>
  (sentences || [])
    // Non-ASCII spaces include their authored separator run. Trimming even a
    // neighboring ASCII space changes that run and its inline offsets.
    .map((sentence) =>
      AUTHORED_SPACING_RE.test(sentence) ? sentence : sentence.trim(),
    )
    .filter(Boolean);

const PARAGRAPH_SENTENCES_PER_NODE = 2;
// Keep a single cell bounded by both token work and per-sentence behavior.
const MAX_FLOW_PARAGRAPH_LENGTH = 512;
const MAX_FLOW_PARAGRAPH_SENTENCES = 8;

function getFlowSeparators(block: ContentBlock, sentences: string[]) {
  const { text } = block;
  if (
    !text ||
    sentences.length < 2 ||
    sentences.length > MAX_FLOW_PARAGRAPH_SENTENCES ||
    text.length > MAX_FLOW_PARAGRAPH_LENGTH ||
    block.list_kind ||
    block.semantic_role ||
    block.white_space === "pre" ||
    block.inline_spans?.some((span) => span.kind === "hard_break") ||
    /[\r\n\u2028\u2029]/u.test(text)
  ) {
    return undefined;
  }

  // Match the original passage, not a guessed join that can insert spaces or
  // put non-sentence text in the wrong place. Unusual gaps keep the old layout.
  const separators: ("" | " ")[] = [];
  let cursor = 0;
  for (const [index, sentence] of sentences.entries()) {
    if (!text.startsWith(sentence, cursor)) return undefined;
    cursor += sentence.length;
    const separator =
      index < sentences.length - 1 && text[cursor] === " " ? " " : "";
    separators.push(separator);
    cursor += separator.length;
  }
  return cursor === text.length ? separators : undefined;
}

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
  {
    continuousProse = false,
    localization,
  }: {
    continuousProse?: boolean;
    localization?: ReadingMetaLocalization;
  } = {},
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
      localization,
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
      const mathImage = getMathImageCompanion(block);
      if (!sentences.length) {
        if (block.text) {
          nodes.push({
            kind: "non-sentence",
            nodeId: `non-sentence:${blockIndex}`,
            blockIndex,
            blockId: block.block_id,
            anchorId: block.anchor_id,
            text: block.text,
            ...getSourceTextLayout(block),
            inlineSpans: block.inline_spans,
            ...(mathImage ? { mathImage } : {}),
            semanticRole: block.semantic_role,
            whiteSpace: block.white_space,
          });
        }
        return;
      }

      const sentenceInlineSpans = buildNativeBlockSentenceInlineSpans(block);
      const flowSeparators =
        continuousProse && !mathImage
          ? getFlowSeparators(block, sentences)
          : undefined;
      const chunkSize = flowSeparators
        ? sentences.length
        : PARAGRAPH_SENTENCES_PER_NODE;
      const chunkCount = Math.ceil(sentences.length / chunkSize);
      for (let chunkIndex = 0; chunkIndex < chunkCount; chunkIndex += 1) {
        const chunkStart = chunkIndex * chunkSize;
        const chunkSentences = sentences.slice(
          chunkStart,
          chunkStart + chunkSize,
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
          ...getSourceTextLayout(block, chunkIndex === 0),
          listKind: block.list_kind,
          listLevel: block.list_level,
          listIndex: block.list_index,
          sentenceStartIndex,
          sentenceEndIndex,
          paragraphChunkIndex: chunkIndex,
          paragraphChunkCount: chunkCount,
          ...(flowSeparators ? { flowSeparators } : {}),
          sentenceInlineSpans: chunkSentences.map(
            (_sentence, offset) =>
              sentenceInlineSpans[chunkStart + offset] || [],
          ),
          ...(mathImage && chunkIndex === chunkCount - 1 ? { mathImage } : {}),
          semanticRole: block.semantic_role,
          whiteSpace: block.white_space,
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

    if (block.type === "horizontal_rule") {
      nodes.push({
        kind: "horizontal-rule",
        nodeId: `horizontal-rule:${blockIndex}`,
        blockIndex,
        blockId: block.block_id,
        anchorId: block.anchor_id,
      });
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
        semanticRole: block.semantic_role,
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
          const header = nodes.find((node) => node.kind === "article-header");
          if (header) Object.assign(header, getSourceTextLayout(block));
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
        ...getSourceTextLayout(block),
        level: block.level,
        inlineSpans: block.inline_spans,
      });
    }
  });

  return {
    nodes,
    sentenceToNodeIndex,
    totalSentenceCount: sentenceIndex,
  };
};
