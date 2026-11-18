import type {
  ArticleDetail,
  ContentInlineSpan,
  MathImageCompanion,
  ReadingTextLayout,
} from "@lumoralingo/shared";

export type NativeReadingArticle = ArticleDetail;

interface NativeReadingNodeBase extends ReadingTextLayout {
  nodeId: string;
  blockIndex: number;
  blockId?: string;
  anchorId?: string;
}

export interface NativeHeadingNode extends NativeReadingNodeBase {
  kind: "heading" | "subtitle";
  text: string;
  level?: number;
  inlineSpans?: ContentInlineSpan[];
}

export interface NativeArticleHeaderNode extends NativeReadingNodeBase {
  kind: "article-header";
  title: string;
  metaLine?: string;
}

export interface NativeParagraphNode extends NativeReadingNodeBase {
  kind: "paragraph";
  sentences: string[];
  listKind?: "unordered" | "ordered";
  listLevel?: number;
  listIndex?: number;
  sentenceStartIndex: number;
  sentenceEndIndex: number;
  paragraphChunkIndex?: number;
  paragraphChunkCount?: number;
  /** Source spaces after each sentence of a whole, bounded prose paragraph. */
  flowSeparators?: ("" | " ")[];
  sentenceInlineSpans?: ContentInlineSpan[][];
  mathImage?: MathImageCompanion;
  semanticRole?: string;
  whiteSpace?: "normal" | "pre";
}

export interface NativeNonSentenceNode extends NativeReadingNodeBase {
  kind: "non-sentence";
  text: string;
  inlineSpans?: ContentInlineSpan[];
  mathImage?: MathImageCompanion;
  semanticRole?: string;
  whiteSpace?: "normal" | "pre";
}

export interface NativeHorizontalRuleNode extends NativeReadingNodeBase {
  kind: "horizontal-rule";
}

export interface NativeImageNode extends NativeReadingNodeBase {
  kind: "image";
  pageIndex?: number;
  imageWidth?: number;
  imageHeight?: number;
  imagePath: string;
  alt?: string;
  caption?: string;
  semanticRole?: string;
}

export type NativeReadingNode =
  | NativeArticleHeaderNode
  | NativeHeadingNode
  | NativeParagraphNode
  | NativeImageNode
  | NativeNonSentenceNode
  | NativeHorizontalRuleNode;

export interface NormalizedArticleNodes {
  nodes: NativeReadingNode[];
  sentenceToNodeIndex: Record<number, number>;
  totalSentenceCount: number;
}

export interface SentenceIndexRange {
  startIndex: number;
  endIndex: number;
}

export type ReadingScrollDirection = "up" | "down" | "idle";

export interface ReadingTouchState {
  isScrollActive: boolean;
  isDragging: boolean;
  isMomentum: boolean;
  sinceScrollEndMs: number | null;
  sinceMomentumEndMs: number | null;
  sinceLastScrollEventMs: number | null;
  /**
   * Time since the current drag began. A fresh drag may not have emitted its
   * first scroll event yet, so sinceLastScrollEventMs alone cannot distinguish
   * "drag just started" from "drag flag stuck without scroll events".
   */
  sinceDragStartMs?: number | null;
}

export type NativeReadingBenchmarkEvent =
  | {
      type: "scroll";
      offsetY: number;
      direction: ReadingScrollDirection;
      viewportHeight: number;
      contentHeight: number;
      activeSentenceIndex: number | null;
      eventTimeMs?: number;
    }
  | {
      type: "scroll-activity";
      isScrolling: boolean;
      offsetY: number;
      direction: ReadingScrollDirection;
      lightweightRowsPending: number;
    }
  | {
      type: "viewable-range";
      firstIndex: number;
      lastIndex: number;
      direction: ReadingScrollDirection;
      sentenceStartIndex: number | null;
      sentenceEndIndex: number | null;
    }
  | {
      type: "active-sentence";
      sentenceIndex: number;
      source: "measured" | "viewable-fallback";
      offsetY: number;
    }
  | {
      type: "cell-layout";
      itemIndex: number;
      nodeKind: NativeReadingNode["kind"];
      y: number;
      height: number;
      previousY: number | null;
      previousHeight: number | null;
      deltaY: number | null;
      deltaHeight: number | null;
      sentenceStartIndex: number | null;
      sentenceEndIndex: number | null;
      viewportTop?: number;
      viewportBottom?: number;
      contentHeight?: number;
      activeSentenceIndex?: number | null;
      positionRelativeToViewport?: "above" | "inside" | "below";
    }
  | {
      type: "paragraph-mode";
      itemIndex: number | null;
      sentenceStartIndex: number;
      sentenceEndIndex: number;
      lightweight: boolean;
      sentenceCount?: number;
      isScrolling?: boolean;
    }
  | {
      type: "jump";
      phase: "requested" | "coarse" | "fine" | "adjusted" | "failed";
      sentenceIndex: number;
      itemIndex: number | null;
      offsetY: number | null;
      animated: boolean;
      align: "start" | "center";
    }
  | {
      type: "tap";
      phase:
        | "press-in"
        | "press-out-commit"
        | "press-out-cancel"
        | "commit"
        | "duplicate-suppressed";
      sentenceIndex: number;
      lookupText: string;
      wordIndex: number | null;
      tokenIndex: number | null;
      durationMs: number | null;
      movePx: number | null;
      dragState?: "clear" | "active" | "stale" | null;
      isScrollActive?: boolean | null;
      isDragging: boolean | null;
      isMomentum: boolean | null;
      sinceScrollEndMs: number | null;
      sinceMomentumEndMs: number | null;
      sinceLastScrollEventMs?: number | null;
      eventTimeMs?: number;
      cancelReason?: "moved" | "dragging" | "duration" | "different-token";
    }
  | {
      type: "lookup-handler-start" | "lookup-handler-end";
      sentenceIndex: number;
      lookupText: string;
      handlerDurationMs: number | null;
      isScrollActive?: boolean | null;
      isDragging: boolean | null;
      isMomentum: boolean | null;
      sinceScrollEndMs: number | null;
      sinceMomentumEndMs: number | null;
      sinceLastScrollEventMs?: number | null;
      eventTimeMs?: number;
    }
  | {
      type: "js-heartbeat";
      lagMs: number;
      isScrolling: boolean;
      pendingBackgroundUpdates: number;
      eventTimeMs?: number;
    }
  | {
      type:
        | "background-load-start"
        | "background-load-batch"
        | "background-load-end";
      batchId: number | null;
      sentenceCount: number;
      listenerCount: number;
      pendingBatchCount: number;
      delayMs: number;
      cpuBurnMs: number;
      reason: string;
      eventTimeMs?: number;
    }
  | {
      type: "pinned-chunk-append";
      chunkIndex: number;
      mountedChunkCount: number;
      totalChunkCount: number;
      nodeStartIndex: number;
      nodeEndIndex: number;
      sentenceStartIndex: number | null;
      sentenceEndIndex: number | null;
      sentenceCount: number;
      reason: string;
      eventTimeMs?: number;
    };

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
  | "wordbook-phrase"
  | "vocab"
  | "collocation";

export interface NativeSentenceTokenSpan {
  key: string;
  text: string;
  variant: NativeSentenceTokenVariant;
  lookupText?: string;
  keyWord?: string;
  isWord?: boolean;
  tokenIndex?: number;
  wordIndex?: number;
  /** Stable occurrence anchor shared by every token in a lexical phrase. */
  lookupGroupStart?: number;
  charStart?: number;
  charEnd?: number;
  continuesFromPrevious?: boolean;
  continuesToNext?: boolean;
  layoutContinuesFromPrevious?: boolean;
  layoutContinuesToNext?: boolean;
  inlineSemantics?: string[];
  hardBreak?: boolean;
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
