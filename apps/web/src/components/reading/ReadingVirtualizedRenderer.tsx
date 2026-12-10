import React, {
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { Virtuoso, type ListRange, type VirtuosoHandle } from "react-virtuoso";
import { useI18n } from "@lumoralingo/i18n/react";
import { ReadingFinaleFooter } from "./ReadingFinale";
import {
  canonicalizeLexicalText,
  ReadingWordWiseContext,
  resolveReadingReviewTarget,
  type ReadingReviewTarget,
} from "@lumoralingo/shared";

import type {
  Collocation,
  ContentBlock,
  ReadingTrackerRef,
  UnclearSentenceInfo,
} from "../content/types";
import { SentenceBlock } from "../content/shared";
import { renderInlineTextRange } from "../content/shared/richText";
import {
  getReadingSentenceStyle,
  getReadingTextStyle,
} from "../content/shared/sourceTextLayout";
import { buildContentImageUrl } from "../../utils/mediaUrl";
import MemoizedImage from "./MemoizedImage";
import { MathImageCompanion } from "./MathImageCompanion";
import { resolveReadingClickAction } from "./clickDelegation";
import { scheduleRestoreSuppressionRelease } from "./restoreSuppression";
import { getReaderSourceLabel } from "./readerSourceLabel";
import {
  getNodeIndexForFragment,
  getSentenceRangeForNodes,
  normalizeReadingNodes,
  type ReadingNode,
  type SentenceRange,
} from "./readingNodes";

// One visit to an exact review target/material/cycle. The reader installs a
// live geometry check; rendered/overscan ranges never authorize completion.
export interface ReadingReviewPosition {
  sentenceIndex: number;
  target: ReadingReviewTarget;
  isVisible: () => boolean;
  onVisibilityChange: (visible: boolean) => void;
}

// Read the actual text leaves rather than a data-word wrapper: a phrase can
// wrap across lines and semantic markup can split even a single word.
function getReadingReviewRange(
  sentence: HTMLElement,
  target: ReadingReviewTarget,
): Range | null {
  if (!target.range) return null;
  const leaves: { node: Text; start: number; end: number }[] = [];
  let text = "";
  const walker = document.createTreeWalker(
    sentence,
    NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
    {
      acceptNode(node) {
        if (
          node instanceof Element &&
          node.matches("button,[data-wordwise-hints]")
        )
          return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    },
  );
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node instanceof Text) {
      leaves.push({ node, start: text.length, end: text.length + node.length });
      text += node.data;
    } else if (node instanceof HTMLBRElement) text += "\n";
  }
  if (
    canonicalizeLexicalText(text) !==
    canonicalizeLexicalText(target.sentenceText)
  )
    return null;
  const occurrence = resolveReadingReviewTarget(
    text,
    target.kind,
    target.text,
  ).range;
  if (!occurrence) return null;
  const first = leaves.find(
    (leaf) => leaf.start <= occurrence.start && leaf.end > occurrence.start,
  );
  const last = leaves.find(
    (leaf) => leaf.start < occurrence.end && leaf.end >= occurrence.end,
  );
  if (!first || !last) return null;
  const range = document.createRange();
  range.setStart(first.node, occurrence.start - first.start);
  range.setEnd(last.node, occurrence.end - last.start);
  return range;
}

export function scrollReadingReviewTarget(
  container: HTMLElement | null,
  position: Pick<ReadingReviewPosition, "sentenceIndex" | "target">,
): boolean {
  const sentence = container?.querySelector<HTMLElement>(
    `[data-sentence-idx="${position.sentenceIndex}"]`,
  );
  if (!sentence || position.target.kind === "sentence") return false;
  const range = getReadingReviewRange(sentence, position.target);
  if (
    !range ||
    !Array.from(range.getClientRects()).some((rect) => rect.height > 0)
  )
    return false;
  for (
    let parent = sentence.parentElement;
    parent;
    parent = parent.parentElement
  ) {
    if (!/(auto|scroll)/.test(window.getComputedStyle(parent).overflowY))
      continue;
    const rect = range.getBoundingClientRect();
    const viewport = parent.getBoundingClientRect();
    const top = Math.max(0, viewport.top + parent.clientTop);
    const bottom = Math.min(
      window.innerHeight,
      viewport.top + parent.clientTop + parent.clientHeight,
    );
    if (bottom <= top) continue;
    parent.scrollTo({
      top: parent.scrollTop + (rect.top + rect.bottom - top - bottom) / 2,
      behavior: "instant",
    });
    return true;
  }
  return false;
}

export function isReadingSentenceVisible(
  container: HTMLElement | null,
  sentenceIndex: number,
  reviewTarget?: ReadingReviewTarget,
): boolean {
  const target = container?.querySelector<HTMLElement>(
    `[data-sentence-idx="${sentenceIndex}"]`,
  );
  if (!target || !target.isConnected || document.visibilityState === "hidden")
    return false;

  const lexical = reviewTarget && reviewTarget.kind !== "sentence";
  const range = lexical ? getReadingReviewRange(target, reviewTarget) : null;
  if (lexical && !range) return false;
  const rects = Array.from(
    range ? range.getClientRects() : target.getClientRects(),
  ).filter((rect) => rect.height > 0 && rect.width > 0);
  if (!rects.length) return false;
  let top = 0;
  let left = 0;
  let bottom = window.innerHeight;
  let right = window.innerWidth;
  // Virtuoso's overscan can mount the target beyond an overflow-hidden parent.
  // Intersect every clipping ancestor, not just the browser viewport.
  for (let node = target.parentElement; node; node = node.parentElement) {
    const style = window.getComputedStyle(node);
    if (style.visibility === "hidden" || style.display === "none") return false;
    const rect = node.getBoundingClientRect();
    if (/(auto|scroll|hidden|clip)/.test(style.overflowY)) {
      top = Math.max(top, rect.top + node.clientTop);
      bottom = Math.min(bottom, rect.top + node.clientTop + node.clientHeight);
    }
    if (/(auto|scroll|hidden|clip)/.test(style.overflowX)) {
      left = Math.max(left, rect.left + node.clientLeft);
      right = Math.min(right, rect.left + node.clientLeft + node.clientWidth);
    }
  }
  if (bottom <= top || right <= left) return false;
  const visible = (rect: DOMRect) => {
    const visibleTop = Math.max(top, rect.top);
    const visibleBottom = Math.min(bottom, rect.bottom);
    const visibleLeft = Math.max(left, rect.left);
    const visibleRight = Math.min(right, rect.right);
    if (
      rect.height <= 0 ||
      visibleBottom - visibleTop < Math.min(rect.height, bottom - top) / 2 ||
      visibleRight <= visibleLeft ||
      (lexical &&
        (rect.top < top - 1 ||
          rect.bottom > bottom + 1 ||
          rect.left < left - 1 ||
          rect.right > right + 1))
    )
      return false;
    // Fixed reader chrome, the review dock and open panels can obscure a
    // geometrically intersecting sentence. Hit testing excludes those too.
    const hit = document.elementFromPoint?.(
      (visibleLeft + visibleRight) / 2,
      (visibleTop + visibleBottom) / 2,
    );
    return Boolean(hit && (hit === target || target.contains(hit)));
  };
  return lexical ? rects.every(visible) : rects.some(visible);
}

export interface ReadingVirtualizedRendererHandle {
  scrollToSentence: (
    sentenceIndex: number,
    align?: "start" | "center" | "end",
    behavior?: "auto" | "smooth",
  ) => void;
  scrollToTop: () => void;
  scrollToFragment: (
    fragment: string,
    align?: "start" | "center" | "end",
    behavior?: "auto" | "smooth",
  ) => boolean;
}

interface ReadingVirtualizedRendererProps {
  articleId: string;
  title: string;
  filename?: string;
  documentRevision?: string;
  imageDeliveryUrls?: unknown;
  sentenceCount?: number;
  blocks: ContentBlock[];
  highlightSet?: Set<string>;
  studyWordSet?: Set<string>;
  studyPhraseSet?: Set<string>;
  emphasizedStudyWordSet?: Set<string>;
  emphasizedStudyPhraseSet?: Set<string>;
  wordbookPhraseSet?: Set<string>;
  knownWords?: Set<string>;
  selectedWord?: string | null;
  showHighlights?: boolean;
  interactiveLookupScope?: "all" | "highlighted";
  getCollocations?: (sentence: string) => Collocation[];
  unclearSentenceMap?: Record<number, UnclearSentenceInfo>;
  initialSentenceIndex?: number;
  trackerRef?: React.RefObject<ReadingTrackerRef | null>;
  onInitialPositionReady?: () => void;
  onVisibleSentenceRangeChange?: (range: SentenceRange | null) => void;
  onWordClick: (
    word: string,
    sentence: string,
    keyWord?: string,
    sentenceIndex?: number,
  ) => void;
  onSentenceClick?: (sentence: string, meta?: Record<string, unknown>) => void;
  selectedHelpSentenceIndex?: number | null;
  onSentenceSelect?: (
    sentence: string,
    index: number,
    reveal?: boolean,
  ) => void;
  onImageClick: (src: string, alt?: string, caption?: string) => void;
  reserveReviewChromeSpace?: boolean;
  reviewPosition?: ReadingReviewPosition | null;
}

const EMPTY_COLLOCATIONS: Collocation[] = [];

const clampSentenceIndex = (value: number | undefined): number => {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.floor(value || 0));
};

const getHeadingClassName = (level?: number): string => {
  if (level === 1) {
    return "text-3xl font-serif text-text-primary mt-10 mb-6";
  }
  if (level === 2) {
    return "text-2xl font-serif text-text-primary mt-8 mb-4";
  }
  return "text-xl font-serif text-text-secondary mt-6 mb-3";
};

export function getTopSentenceIndexFromContainer(
  container: HTMLElement | null,
): number | null {
  if (!container) return null;

  const containerRect = container.getBoundingClientRect();
  const scrollRemaining =
    container.scrollHeight - container.scrollTop - container.clientHeight;
  const hasViewport = container.clientHeight > 0;
  const hasContent = container.scrollHeight > 0;
  const isScrollable = container.scrollHeight > container.clientHeight + 1;
  const isScrolledToBottom =
    hasViewport && isScrollable && scrollRemaining <= 2;
  const isCompleteNoScroll = hasViewport && hasContent && !isScrollable;
  const elements = Array.from(
    container.querySelectorAll<HTMLElement>("[data-sentence-idx]"),
  );
  let firstAtOrBelowTop: { index: number; top: number } | null = null;
  let lastBeforeTop: { index: number; top: number } | null = null;
  let lastVisible: { index: number; bottom: number } | null = null;

  for (const element of elements) {
    const index = Number.parseInt(element.dataset.sentenceIdx || "", 10);
    if (!Number.isFinite(index)) continue;

    const rect = element.getBoundingClientRect();
    if (rect.bottom <= containerRect.top || rect.top >= containerRect.bottom) {
      continue;
    }

    if (!lastVisible || rect.bottom > lastVisible.bottom) {
      lastVisible = { index, bottom: rect.bottom };
    }

    if (rect.top >= containerRect.top) {
      if (!firstAtOrBelowTop || rect.top < firstAtOrBelowTop.top) {
        firstAtOrBelowTop = { index, top: rect.top };
      }
      continue;
    }

    if (!lastBeforeTop || rect.top > lastBeforeTop.top) {
      lastBeforeTop = { index, top: rect.top };
    }
  }

  if (isScrolledToBottom || isCompleteNoScroll) {
    return (
      lastVisible?.index ??
      firstAtOrBelowTop?.index ??
      lastBeforeTop?.index ??
      null
    );
  }

  return firstAtOrBelowTop?.index ?? lastBeforeTop?.index ?? null;
}

export function attachScrollAnchorPublisher(
  scroller: HTMLElement | null,
  publish: () => void,
  onNavigation?: () => void,
) {
  if (!scroller) {
    return () => {};
  }

  const keyboardNavigation = (event: KeyboardEvent) => {
    if (
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      ![
        "ArrowUp",
        "ArrowDown",
        "PageUp",
        "PageDown",
        "Home",
        "End",
        " ",
      ].includes(event.key) ||
      (event.target instanceof HTMLElement &&
        event.target.closest(
          "input, textarea, select, button, [contenteditable=true]",
        ))
    )
      return;
    onNavigation?.();
  };
  const scrollbarNavigation = (event: PointerEvent) => {
    if (event.button !== 0 || event.target !== scroller) return;
    const left = scroller.getBoundingClientRect().left + scroller.clientLeft;
    if (event.clientX < left || event.clientX >= left + scroller.clientWidth) {
      onNavigation?.();
    }
  };
  scroller.addEventListener("scroll", publish, { passive: true });
  if (onNavigation) {
    scroller.addEventListener("wheel", onNavigation, { passive: true });
    scroller.addEventListener("touchmove", onNavigation, { passive: true });
    scroller.addEventListener("keydown", keyboardNavigation);
    scroller.addEventListener("pointerdown", scrollbarNavigation);
  }
  return () => {
    scroller.removeEventListener("scroll", publish);
    if (onNavigation) {
      scroller.removeEventListener("wheel", onNavigation);
      scroller.removeEventListener("touchmove", onNavigation);
      scroller.removeEventListener("keydown", keyboardNavigation);
      scroller.removeEventListener("pointerdown", scrollbarNavigation);
    }
  };
}

const ArticleHeader = ({
  title,
  sentenceCount,
  filename,
}: {
  title: string;
  sentenceCount?: number;
  filename?: string;
}) => {
  const { t, formatter } = useI18n();
  const sourceLabel = getReaderSourceLabel(filename);
  const count = sentenceCount || 0;

  return (
    <header className="mx-auto mb-12 max-w-3xl px-10 pt-[calc(var(--reader-chrome-height,0px)+3rem)]">
      <div className="flex items-center gap-3 mb-6">
        <span className="px-2 py-0.5 rounded bg-action-primary-bg/20 text-action-primary-bg border border-action-primary-bg/30 text-[10px] font-bold uppercase tracking-widest">
          {t("reading:modeTitle")}
        </span>
        <div className="h-px bg-gradient-to-r from-action-primary-bg/30 to-transparent flex-1" />
      </div>
      <h1 className="font-serif text-3xl md:text-5xl text-text-primary mb-6 leading-[1.1] tracking-tight">
        {title}
      </h1>
      <div className="flex items-center gap-4 text-xs text-text-muted font-mono uppercase tracking-wider border-t border-border/60 pt-6">
        <span>
          {t("reading:reader.sentenceCount", {
            count,
            formattedCount: formatter.formatNumber(count),
          })}
        </span>
        {sourceLabel && (
          <>
            <span className="text-text-muted/40">/</span>
            <span>{sourceLabel}</span>
          </>
        )}
      </div>
    </header>
  );
};

const Footer = () => (
  <>
    <ReadingFinaleFooter />
    <div className="h-32" />
  </>
);

const ReadingVirtualizedRenderer = forwardRef<
  ReadingVirtualizedRendererHandle,
  ReadingVirtualizedRendererProps
>(function ReadingVirtualizedRenderer(
  {
    articleId,
    title,
    filename,
    documentRevision,
    imageDeliveryUrls,
    sentenceCount,
    blocks,
    highlightSet,
    studyWordSet,
    studyPhraseSet,
    emphasizedStudyWordSet,
    emphasizedStudyPhraseSet,
    wordbookPhraseSet,
    knownWords,
    selectedWord,
    showHighlights = true,
    interactiveLookupScope = "all",
    getCollocations,
    unclearSentenceMap = {},
    initialSentenceIndex,
    trackerRef,
    onInitialPositionReady,
    onVisibleSentenceRangeChange,
    onWordClick,
    onSentenceClick,
    selectedHelpSentenceIndex,
    onSentenceSelect,
    onImageClick,
    reserveReviewChromeSpace = false,
    reviewPosition,
  },
  ref,
) {
  const wordWiseParagraphClass = useContext(ReadingWordWiseContext)
    ? "reading-wordwise-paragraph"
    : "";
  const virtuosoRef = useRef<VirtuosoHandle | null>(null);
  const jumpGenerationRef = useRef(0);
  const reviewPositionRef = useRef(reviewPosition);
  useLayoutEffect(() => {
    reviewPositionRef.current = reviewPosition;
  }, [reviewPosition]);
  const activeStudySets = useMemo(() => {
    const target = reviewPosition?.target;
    const wordSet = new Set(studyWordSet);
    const phraseSet = new Set(studyPhraseSet);
    if (target?.range) {
      // Position by the visible source span, but keep lookup/help bound to the
      // target's logical query when the source contains inert punctuation.
      const text = target.text.toLowerCase();
      (target.kind === "word" ? wordSet : phraseSet).add(text);
    }
    return { wordSet, phraseSet };
  }, [reviewPosition, studyWordSet, studyPhraseSet]);
  const scrollerElementRef = useRef<HTMLElement | null>(null);
  const scrollerCleanupRef = useRef<(() => void) | null>(null);
  const lastRangeKeyRef = useRef<string>("");
  const normalized = useMemo(() => normalizeReadingNodes(blocks), [blocks]);
  const initialNodeIndex =
    normalized.sentenceToNodeIndex[clampSentenceIndex(initialSentenceIndex)] ||
    0;
  const restoreActiveRef = useRef(clampSentenceIndex(initialSentenceIndex) > 0);
  // A centered restore exposes earlier sentences. Layout and programmatic
  // scroll events must not turn those into a new durable bookmark on exit.
  const hasNavigatedRef = useRef(
    clampSentenceIndex(initialSentenceIndex) === 0,
  );
  const allowNavigation = useCallback(() => {
    hasNavigatedRef.current = true;
  }, []);

  const handleClick = useCallback(
    (event: React.MouseEvent<HTMLElement>) => {
      const target = event.target as HTMLElement;
      const action = resolveReadingClickAction(target, event.currentTarget);
      if (!action) return;

      if (action.type === "sentence") {
        if (action.select && action.sentenceIndex !== undefined) {
          onSentenceSelect?.(
            action.sentence,
            action.sentenceIndex,
            action.help,
          );
          return;
        }
        onSentenceClick?.(action.sentence, {
          unclear_choice: action.unclearChoice,
          sentence_index: action.sentenceIndex,
        });
        return;
      }

      if (action.word.length < 2) return;

      onWordClick(
        action.word,
        action.sentence,
        action.keyWord,
        action.sentenceIndex,
      );
      trackerRef?.current?.onWordClick();
    },
    [onSentenceClick, onSentenceSelect, onWordClick, trackerRef],
  );

  const publishVisibleRange = useCallback(
    (range: SentenceRange | null) => {
      const key = range ? `${range.start}:${range.end}` : "null";
      if (lastRangeKeyRef.current === key) {
        return;
      }
      lastRangeKeyRef.current = key;
      onVisibleSentenceRangeChange?.(range);
    },
    [onVisibleSentenceRangeChange],
  );

  const publishTopSentenceAnchor = useCallback(() => {
    if (restoreActiveRef.current || !hasNavigatedRef.current) {
      return;
    }
    const index = getTopSentenceIndexFromContainer(scrollerElementRef.current);
    if (index !== null) {
      trackerRef?.current?.setAnchor({ kind: "sentence", index });
    }
  }, [trackerRef]);

  const scheduleTopSentenceAnchorPublish = useCallback(() => {
    window.requestAnimationFrame(publishTopSentenceAnchor);
  }, [publishTopSentenceAnchor]);

  const setScrollerElement = useCallback(
    (node: HTMLElement | Window | null) => {
      const element = node instanceof HTMLElement ? node : null;
      if (scrollerElementRef.current === element) {
        return;
      }

      scrollerCleanupRef.current?.();
      scrollerCleanupRef.current = null;
      scrollerElementRef.current = element;
      scrollerCleanupRef.current = attachScrollAnchorPublisher(
        element,
        scheduleTopSentenceAnchorPublish,
        allowNavigation,
      );
    },
    [allowNavigation, scheduleTopSentenceAnchorPublish],
  );

  const suppressProgressDuringRestore = useCallback(() => {
    restoreActiveRef.current = true;
    trackerRef?.current?.setProgressSuppressed(true);
  }, [trackerRef]);

  const publishRangeForListRange = useCallback(
    (range: ListRange) => {
      publishVisibleRange(
        getSentenceRangeForNodes(
          normalized.nodes,
          range.startIndex,
          range.endIndex,
        ),
      );
      scheduleTopSentenceAnchorPublish();
    },
    [normalized.nodes, publishVisibleRange, scheduleTopSentenceAnchorPublish],
  );

  const handleRangeChanged = useCallback(
    (range: ListRange) => {
      publishRangeForListRange(range);
    },
    [publishRangeForListRange],
  );

  const centerRenderedSentence = useCallback(
    (
      sentenceIndex: number,
      align: "start" | "center" | "end",
      behavior: "auto" | "smooth",
    ) => {
      const generation = jumpGenerationRef.current;
      const selector = `[data-sentence-idx="${sentenceIndex}"]`;
      const scrollRenderedTarget = () => {
        if (generation !== jumpGenerationRef.current) return;
        const position = reviewPositionRef.current;
        if (
          position?.sentenceIndex === sentenceIndex &&
          position.target.kind !== "sentence"
        ) {
          scrollReadingReviewTarget(scrollerElementRef.current, position);
          return;
        }
        const target =
          scrollerElementRef.current?.querySelector<HTMLElement>(selector);
        target?.scrollIntoView({ block: align, behavior });
      };

      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(scrollRenderedTarget);
      });
    },
    [],
  );

  const scrollToSentence = useCallback(
    (
      sentenceIndex: number,
      align: "start" | "center" | "end" = "center",
      behavior: "auto" | "smooth" = "smooth",
    ) => {
      jumpGenerationRef.current += 1;
      const safeIndex = clampSentenceIndex(sentenceIndex);
      const nodeIndex = normalized.sentenceToNodeIndex[safeIndex];
      if (nodeIndex === undefined) {
        return;
      }
      virtuosoRef.current?.scrollToIndex({
        index: nodeIndex,
        align,
        behavior,
      });
      centerRenderedSentence(safeIndex, align, behavior);
    },
    [centerRenderedSentence, normalized.sentenceToNodeIndex],
  );

  const scrollToFragment = useCallback(
    (
      fragment: string,
      align: "start" | "center" | "end" = "start",
      behavior: "auto" | "smooth" = "smooth",
    ) => {
      const nodeIndex = getNodeIndexForFragment(normalized.nodes, fragment);
      if (nodeIndex === null || !virtuosoRef.current) {
        return false;
      }
      jumpGenerationRef.current += 1;
      virtuosoRef.current.scrollToIndex({
        index: nodeIndex,
        align,
        behavior,
      });
      return true;
    },
    [normalized.nodes],
  );

  useEffect(() => {
    const resumeIndex = clampSentenceIndex(initialSentenceIndex);
    if (resumeIndex <= 0) {
      return;
    }

    let cancelled = false;
    suppressProgressDuringRestore();
    const frame = window.requestAnimationFrame(() => {
      scrollToSentence(resumeIndex, "center", "auto");
    });
    const cleanupRestore = scheduleRestoreSuppressionRelease(
      trackerRef,
      undefined,
      180,
      () => {
        restoreActiveRef.current = false;
        if (!cancelled) {
          scheduleTopSentenceAnchorPublish();
          onInitialPositionReady?.();
        }
      },
    );

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frame);
      cleanupRestore();
    };
  }, [
    articleId,
    initialSentenceIndex,
    onInitialPositionReady,
    scheduleTopSentenceAnchorPublish,
    scrollToSentence,
    suppressProgressDuringRestore,
    trackerRef,
  ]);

  useEffect(() => {
    return () => {
      jumpGenerationRef.current += 1;
      scrollerCleanupRef.current?.();
      scrollerCleanupRef.current = null;
    };
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      scrollToSentence: (...args) => {
        allowNavigation();
        scrollToSentence(...args);
      },
      scrollToTop: () => {
        jumpGenerationRef.current += 1;
        allowNavigation();
        virtuosoRef.current?.scrollToIndex({
          index: 0,
          align: "start",
          behavior: "smooth",
        });
      },
      scrollToFragment: (...args) => {
        const navigated = scrollToFragment(...args);
        if (navigated) allowNavigation();
        return navigated;
      },
    }),
    [allowNavigation, scrollToFragment, scrollToSentence],
  );

  const renderNode = useCallback(
    (node: ReadingNode) => {
      const sourceStyle = getReadingTextStyle(
        node,
        "semanticRole" in node ? node.semanticRole : undefined,
      );
      const mathImage =
        (node.kind === "paragraph" || node.kind === "non_sentence") &&
        node.mathImage ? (
          <MathImageCompanion
            companion={node.mathImage}
            sourceId={articleId}
            documentRevision={documentRevision}
            imageDeliveryUrls={imageDeliveryUrls}
          />
        ) : null;
      if (node.kind === "heading") {
        return (
          <div className={getHeadingClassName(node.level)} style={sourceStyle}>
            {renderInlineTextRange(
              node.text,
              node.inlineSpans,
              0,
              node.text.length,
              node.nodeId,
            )}
          </div>
        );
      }

      if (node.kind === "subtitle") {
        return (
          <div
            className="text-lg italic text-text-secondary mb-4 font-serif"
            style={sourceStyle}
          >
            {node.text}
          </div>
        );
      }

      if (node.kind === "horizontal_rule") {
        return <hr className="my-8 border-border/70" />;
      }

      if (node.kind === "non_sentence") {
        const content = renderInlineTextRange(
          node.text,
          node.inlineSpans,
          0,
          node.text.length,
          node.nodeId,
        );
        if (node.whiteSpace === "pre" || node.semanticRole === "preformatted") {
          return (
            <>
              <pre
                className="my-4 overflow-x-auto whitespace-pre-wrap rounded bg-surface-elevated p-4 font-mono text-sm leading-relaxed"
                style={sourceStyle}
              >
                {content}
              </pre>
              {mathImage}
            </>
          );
        }
        if (node.semanticRole === "blockquote") {
          return (
            <blockquote
              className="my-4 border-s-2 border-border text-text-secondary"
              style={sourceStyle}
            >
              {content}
            </blockquote>
          );
        }
        return (
          <div className="mb-4" style={sourceStyle}>
            {content}
            {mathImage}
          </div>
        );
      }

      if (node.kind === "image") {
        if (!node.imagePath) return null;
        const imgUrl = buildContentImageUrl(articleId, node.imagePath, {
          kind: "epub",
          documentRevision,
          imageDeliveryUrls,
        });
        return (
          <MemoizedImage
            src={imgUrl}
            alt={node.alt}
            caption={node.caption}
            onImageClick={onImageClick}
          />
        );
      }

      const sentenceContent = node.sentences.map((sentence, sentenceOffset) => {
        const sentenceIndex = node.sentenceStartIndex + sentenceOffset;
        const collocations = getCollocations?.(sentence) || EMPTY_COLLOCATIONS;
        return (
          <span
            key={`s-${sentenceIndex}`}
            data-sentence-idx={sentenceIndex}
            data-sentence-text={sentence}
            style={getReadingSentenceStyle(node, sentenceOffset)}
          >
            <SentenceBlock
              inline
              text={sentence}
              sentenceIndex={sentenceIndex}
              reviewSelectable={Boolean(onSentenceSelect)}
              reviewSelected={selectedHelpSentenceIndex === sentenceIndex}
              highlightSet={highlightSet}
              studyWordSet={
                reviewPosition?.sentenceIndex === sentenceIndex
                  ? activeStudySets.wordSet
                  : studyWordSet
              }
              studyPhraseSet={
                reviewPosition?.sentenceIndex === sentenceIndex
                  ? activeStudySets.phraseSet
                  : studyPhraseSet
              }
              emphasizedStudyWordSet={emphasizedStudyWordSet}
              emphasizedStudyPhraseSet={emphasizedStudyPhraseSet}
              wordbookPhraseSet={wordbookPhraseSet}
              knownWords={knownWords}
              showHighlights={showHighlights}
              collocations={collocations}
              interactiveLookupScope={interactiveLookupScope}
              unclearInfo={unclearSentenceMap[sentenceIndex]}
              compactSpacing={Boolean(node.listKind)}
              inlineSpans={node.sentenceInlineSpans[sentenceOffset]}
            />
            {/[\s\u0085]$/u.test(sentence) ? null : " "}
          </span>
        );
      });

      if (node.listKind) {
        const listLevel = Math.min(Math.max(node.listLevel || 0, 0), 6);
        const marker =
          node.listKind === "ordered" ? `${node.listIndex ?? 1}.` : "\u2022";
        return (
          <div
            data-list-kind={node.listKind}
            data-list-level={listLevel}
            className={`${node.paragraphContinues ? "mb-0" : "mb-1"} flex items-start`}
            style={{ paddingInlineStart: `${listLevel * 1.5}rem` }}
            onClick={handleClick}
          >
            <span
              aria-hidden="true"
              className="w-7 shrink-0 select-none text-text-secondary"
            >
              {node.showListMarker ? marker : ""}
            </span>
            <div
              className={`min-w-0 flex-1 ${wordWiseParagraphClass}`}
              style={sourceStyle}
            >
              {sentenceContent}
              {mathImage}
            </div>
          </div>
        );
      }

      const paragraphClassName =
        node.semanticRole === "blockquote"
          ? "mb-4 border-s-2 border-border text-text-secondary"
          : node.semanticRole === "table_cell" ||
              node.semanticRole === "table_header"
            ? "mb-2 border border-border/60 px-3 py-2"
            : "mb-4";
      return (
        <div
          className={`${paragraphClassName} ${wordWiseParagraphClass} ${node.paragraphContinues ? "!mb-0" : ""}`}
          style={sourceStyle}
          onClick={handleClick}
        >
          {sentenceContent}
          {mathImage}
        </div>
      );
    },
    [
      articleId,
      activeStudySets,
      reviewPosition,
      documentRevision,
      imageDeliveryUrls,
      emphasizedStudyPhraseSet,
      emphasizedStudyWordSet,
      getCollocations,
      handleClick,
      highlightSet,
      interactiveLookupScope,
      knownWords,
      onImageClick,
      onSentenceSelect,
      selectedHelpSentenceIndex,
      showHighlights,
      studyPhraseSet,
      wordbookPhraseSet,
      studyWordSet,
      unclearSentenceMap,
      wordWiseParagraphClass,
    ],
  );

  const components = useMemo(
    () => ({
      Header: () => (
        <ArticleHeader
          title={title}
          sentenceCount={sentenceCount}
          filename={filename}
        />
      ),
      Footer,
    }),
    [filename, sentenceCount, title],
  );

  if (normalized.nodes.length === 0) {
    return null;
  }

  return (
    <div
      className={
        reserveReviewChromeSpace
          ? "h-full px-4 box-border pb-[calc(var(--app-mobile-bottom-nav-height,0px)+6rem+env(safe-area-inset-bottom,0px))] lg:pb-0 lg:ps-[20rem]"
          : "h-full px-4"
      }
    >
      <Virtuoso
        data-reading-scroll-root
        ref={virtuosoRef}
        scrollerRef={setScrollerElement}
        className="h-full overflow-y-auto overflow-x-hidden overscroll-y-contain custom-scrollbar"
        totalCount={normalized.nodes.length}
        computeItemKey={(index) => normalized.nodes[index]?.nodeId || index}
        defaultItemHeight={96}
        overscan={{ main: 720, reverse: 480 }}
        increaseViewportBy={{ top: 420, bottom: 640 }}
        initialTopMostItemIndex={
          clampSentenceIndex(initialSentenceIndex) > 0
            ? { index: initialNodeIndex, align: "center" }
            : 0
        }
        rangeChanged={handleRangeChanged}
        components={components}
        itemContent={(index) => {
          const node = normalized.nodes[index];
          return (
            <div
              dir="ltr"
              className="prose prose-lg max-w-3xl font-serif md:text-xl leading-loose text-text-primary px-6 mx-auto"
              style={{ contain: "content" }}
              data-selected-word={selectedWord || ""}
              data-block-id={node?.blockId}
              data-anchor-id={node?.anchorId}
              data-source-fragment={node?.sourceFragment}
            >
              {node ? renderNode(node) : null}
            </div>
          );
        }}
      />
    </div>
  );
});

export default ReadingVirtualizedRenderer;
