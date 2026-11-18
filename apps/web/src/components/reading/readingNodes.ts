import {
  getMathImageCompanion,
  getSourceTextLayout,
  type ReadingTextLayout,
  type MathImageCompanion,
} from "@lumoralingo/shared";
import type { ContentBlock, ContentInlineSpan } from "../content/types";
import { getSentenceInlineSpans } from "../content/shared/richText";

export type ReadingNode = ReadingTextLayout &
  (
    | {
        kind: "heading";
        nodeId: string;
        blockIndex: number;
        blockId?: string;
        anchorId?: string;
        sourceFragment?: string;
        text: string;
        level?: number;
        inlineSpans?: ContentInlineSpan[];
      }
    | {
        kind: "subtitle";
        nodeId: string;
        blockIndex: number;
        blockId?: string;
        anchorId?: string;
        sourceFragment?: string;
        text: string;
      }
    | {
        kind: "image";
        nodeId: string;
        blockIndex: number;
        blockId?: string;
        anchorId?: string;
        sourceFragment?: string;
        pageIndex?: number;
        imageWidth?: number;
        imageHeight?: number;
        imagePath: string;
        alt?: string;
        caption?: string;
      }
    | {
        kind: "paragraph";
        nodeId: string;
        blockIndex: number;
        blockId?: string;
        anchorId?: string;
        sourceFragment?: string;
        sentences: string[];
        listKind?: "unordered" | "ordered";
        listLevel?: number;
        listIndex?: number;
        showListMarker: boolean;
        paragraphContinues?: boolean;
        sentenceStartIndex: number;
        sentenceEndIndex: number;
        sentenceInlineSpans: ContentInlineSpan[][];
        mathImage?: MathImageCompanion;
        semanticRole?: string;
        whiteSpace?: "normal" | "pre";
      }
    | {
        kind: "non_sentence";
        nodeId: string;
        blockIndex: number;
        blockId?: string;
        anchorId?: string;
        sourceFragment?: string;
        text: string;
        inlineSpans?: ContentInlineSpan[];
        mathImage?: MathImageCompanion;
        semanticRole?: string;
        whiteSpace?: "normal" | "pre";
      }
    | {
        kind: "horizontal_rule";
        nodeId: string;
        blockIndex: number;
        blockId?: string;
        anchorId?: string;
        sourceFragment?: string;
      }
  );

export interface NormalizedReadingNodes {
  nodes: ReadingNode[];
  sentenceToNodeIndex: Record<number, number>;
  totalSentenceCount: number;
}

export function normalizeFragmentKey(
  fragment: string | null | undefined,
): string | null {
  const trimmed = fragment?.trim().replace(/^#/, "");
  if (!trimmed) {
    return null;
  }
  try {
    return decodeURIComponent(trimmed);
  } catch {
    return trimmed;
  }
}

export function getNodeIndexForFragment(
  nodes: ReadingNode[],
  fragment: string | null | undefined,
): number | null {
  const targetKey = normalizeFragmentKey(fragment);
  if (!targetKey) {
    return null;
  }

  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index];
    const candidates = [
      node.sourceFragment,
      node.blockId,
      node.anchorId?.split("#").at(-1),
    ];
    if (
      candidates.some(
        (candidate) => normalizeFragmentKey(candidate) === targetKey,
      )
    ) {
      return index;
    }
  }

  return null;
}

const MAX_SENTENCES_PER_PARAGRAPH_NODE = 3;
const AUTHORED_SPACING_RE =
  /[\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/u;

const normalizeSentences = (sentences?: string[]): string[] =>
  (sentences || [])
    // Keep complete authored separator runs containing non-ASCII spaces.
    .map((sentence) =>
      AUTHORED_SPACING_RE.test(sentence) ? sentence : sentence.trim(),
    )
    .filter(Boolean);

export function normalizeReadingNodes(
  blocks: ContentBlock[] = [],
): NormalizedReadingNodes {
  const nodes: ReadingNode[] = [];
  const sentenceToNodeIndex: Record<number, number> = {};
  let sentenceIndex = 0;

  blocks.forEach((block, blockIndex) => {
    if (block.type === "paragraph" || block.type === "audio_segment") {
      const sentences = normalizeSentences(block.sentences);
      const mathImage = getMathImageCompanion(block);
      if (!sentences.length) {
        if (block.text) {
          nodes.push({
            kind: "non_sentence",
            nodeId: `non-sentence:${blockIndex}`,
            blockIndex,
            blockId: block.block_id,
            anchorId: block.anchor_id,
            sourceFragment: block.source_fragment,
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

      for (
        let localStart = 0;
        localStart < sentences.length;
        localStart += MAX_SENTENCES_PER_PARAGRAPH_NODE
      ) {
        const chunk = sentences.slice(
          localStart,
          localStart + MAX_SENTENCES_PER_PARAGRAPH_NODE,
        );
        const nodeIndex = nodes.length;
        const sentenceStartIndex = sentenceIndex + localStart;
        const sentenceEndIndex = sentenceStartIndex + chunk.length - 1;

        nodes.push({
          kind: "paragraph",
          nodeId: `paragraph:${blockIndex}:${localStart}`,
          blockIndex,
          blockId: block.block_id,
          anchorId: block.anchor_id,
          sourceFragment: block.source_fragment,
          sentences: chunk,
          ...getSourceTextLayout(block, localStart === 0),
          listKind: block.list_kind,
          listLevel: block.list_level,
          listIndex: block.list_index,
          showListMarker: localStart === 0,
          paragraphContinues: localStart + chunk.length < sentences.length,
          sentenceStartIndex,
          sentenceEndIndex,
          sentenceInlineSpans: chunk.map((_sentence, offset) =>
            getSentenceInlineSpans(block, localStart + offset),
          ),
          ...(mathImage && localStart + chunk.length === sentences.length
            ? { mathImage }
            : {}),
          semanticRole: block.semantic_role,
          whiteSpace: block.white_space,
        });

        for (
          let index = sentenceStartIndex;
          index <= sentenceEndIndex;
          index++
        ) {
          sentenceToNodeIndex[index] = nodeIndex;
        }
      }

      sentenceIndex += sentences.length;
      return;
    }

    if (block.type === "heading") {
      nodes.push({
        kind: "heading",
        nodeId: `heading:${blockIndex}`,
        blockIndex,
        blockId: block.block_id,
        anchorId: block.anchor_id,
        sourceFragment: block.source_fragment,
        text: block.text || "",
        ...getSourceTextLayout(block),
        level: block.level,
        inlineSpans: block.inline_spans,
      });
      return;
    }

    if (block.type === "subtitle") {
      nodes.push({
        kind: "subtitle",
        nodeId: `subtitle:${blockIndex}`,
        blockIndex,
        blockId: block.block_id,
        anchorId: block.anchor_id,
        sourceFragment: block.source_fragment,
        text: block.text || "",
        ...getSourceTextLayout(block),
      });
      return;
    }

    if (block.type === "horizontal_rule") {
      nodes.push({
        kind: "horizontal_rule",
        nodeId: `horizontal-rule:${blockIndex}`,
        blockIndex,
        blockId: block.block_id,
        anchorId: block.anchor_id,
        sourceFragment: block.source_fragment,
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
        sourceFragment: block.source_fragment,
        pageIndex: block.page_index,
        imageWidth: block.image_width,
        imageHeight: block.image_height,
        imagePath: block.image_path || "",
        alt: block.alt,
        caption: block.caption,
      });
    }
  });

  return {
    nodes,
    sentenceToNodeIndex,
    totalSentenceCount: sentenceIndex,
  };
}

export interface SentenceRange {
  start: number;
  end: number;
}

export function getSentenceRangeForNodes(
  nodes: ReadingNode[],
  startNodeIndex: number,
  endNodeIndex: number,
): SentenceRange | null {
  const safeStart = Math.max(0, Math.floor(startNodeIndex));
  const safeEnd = Math.min(nodes.length - 1, Math.floor(endNodeIndex));
  if (safeStart > safeEnd) {
    return null;
  }

  let start: number | null = null;
  let end: number | null = null;

  for (let index = safeStart; index <= safeEnd; index++) {
    const node = nodes[index];
    if (!node || node.kind !== "paragraph") {
      continue;
    }
    start =
      start === null
        ? node.sentenceStartIndex
        : Math.min(start, node.sentenceStartIndex);
    end =
      end === null
        ? node.sentenceEndIndex
        : Math.max(end, node.sentenceEndIndex);
  }

  return start === null || end === null ? null : { start, end };
}
