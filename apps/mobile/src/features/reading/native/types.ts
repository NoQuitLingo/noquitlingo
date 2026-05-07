import type { ArticleDetail } from "@lumoralingo/shared";

export type NativeReadingArticle = ArticleDetail;

interface NativeReadingNodeBase {
  nodeId: string;
  blockIndex: number;
  blockId?: string;
  anchorId?: string;
}

export interface NativeHeadingNode extends NativeReadingNodeBase {
  kind: "heading" | "subtitle";
  text: string;
  level?: number;
}

export interface NativeArticleHeaderNode extends NativeReadingNodeBase {
  kind: "article-header";
  title: string;
  metaLine?: string;
}

export interface NativeParagraphNode extends NativeReadingNodeBase {
  kind: "paragraph";
  sentences: string[];
  sentenceStartIndex: number;
  sentenceEndIndex: number;
  paragraphChunkIndex?: number;
  paragraphChunkCount?: number;
}

export interface NativeImageNode extends NativeReadingNodeBase {
  kind: "image";
  pageIndex?: number;
  imageWidth?: number;
  imageHeight?: number;
  imagePath: string;
  alt?: string;
  caption?: string;
}

export type NativeReadingNode =
  | NativeArticleHeaderNode
  | NativeHeadingNode
  | NativeParagraphNode
  | NativeImageNode;

export interface NormalizedArticleNodes {
  nodes: NativeReadingNode[];
  sentenceToNodeIndex: Record<number, number>;
  totalSentenceCount: number;
}

export interface SentenceAnchorEntry {
  itemIndex: number;
  offsetWithinItem?: number;
  height?: number;
}

export interface SentenceAnchorRegistry {
  anchors: Map<number, SentenceAnchorEntry>;
}

export type NativeSentenceTokenVariant =
  | "plain"
  | "word"
  | "study-word"
  | "study-phrase"
  | "vocab"
  | "collocation";

export interface NativeSentenceTokenSpan {
  key: string;
  text: string;
  variant: NativeSentenceTokenVariant;
  lookupText?: string;
  continuesFromPrevious?: boolean;
  continuesToNext?: boolean;
}

export type SentenceScrollPlan =
  | {
      kind: "coarse";
      sentenceIndex: number;
      itemIndex: number;
      requiresMeasurement: true;
    }
  | {
      kind: "fine";
      sentenceIndex: number;
      itemIndex: number;
      offsetWithinItem: number;
      height?: number;
      requiresMeasurement: false;
    };
