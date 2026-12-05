import {
  useRef,
  useEffect,
  useId,
  useLayoutEffect,
  useCallback,
  useState,
  useMemo,
} from "react";
import type {
  Dispatch,
  MouseEvent,
  ReactNode,
  RefObject,
  SetStateAction,
} from "react";
import { useNavigate } from "react-router-dom";
import type { MessageDescriptor } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { useScrollReaderChrome } from "../../hooks/useScrollReaderChrome";
import { useBottomNoticeClearance } from "../../hooks/useBottomNoticeClearance";
import { CollapsibleReaderChrome } from "./CollapsibleReaderChrome";
import {
  Zap,
  Loader2,
  GraduationCap,
  Highlighter,
  Languages,
  ArrowUp,
  List,
  X,
} from "lucide-react";
import MemoizedSentence from "./MemoizedSentence";
import { BackArrowIcon } from "../ui/DirectionalIcons";
import MemoizedImage from "./MemoizedImage";
import ReadingVirtualizedRenderer, {
  getTopSentenceIndexFromContainer,
  isReadingSentenceVisible,
  scrollReadingReviewTarget,
  type ReadingReviewPosition,
  type ReadingVirtualizedRendererHandle,
} from "./ReadingVirtualizedRenderer";
import PageReadingRenderer, {
  type PageReadingLoadedSection,
} from "./PageReadingRenderer";
import ReadingTocPanel, {
  type ReadingTocItemAction,
  type ReadingTocProgress,
} from "./ReadingTocPanel";
import { resolveReadingClickAction } from "./clickDelegation";
import { useWordWiseShortcut } from "./useWordWiseShortcut";
import { removeLeadingDuplicateTitleHeading } from "./titleDedup";
import { getWebReaderChromeState } from "./readerMode";
import {
  getWebResumePageIndex,
  getWebResumeSentenceIndex,
} from "./resumeLocator";
import { scheduleRestoreSuppressionRelease } from "./restoreSuppression";
import { BATCH_SIZE } from "./constants";
import { rendererRegistry } from "../content";
import type { Collocation, ContentBundle, ReadingTrackerRef } from "../content";
import {
  createReadingLexicalGesture,
  countNavigableEpubTocItems,
  getAdjacentNavigableEpubTocItems,
  isSentenceStudyCapableBundle,
  type EpubTocItem,
} from "@lumoralingo/shared";
import { buildContentImageUrl } from "../../utils/mediaUrl";
import { useReadingPageSections } from "./useReadingPageSections";
import type { SentenceRange } from "./readingNodes";
import { getReaderSourceLabel } from "./readerSourceLabel";
import { useScopedToast } from "../ui/Toast";
import { RetryIconButton } from "../ui/RetryIconButton";
import { ReadingFinale, ReadingFinaleFooter } from "./ReadingFinale";
import { ReadingGuide } from "./ReadingGuide";
import { ReadingMoreMenu } from "./ReadingMoreMenu";
import { useDesktopReadingGuide } from "./useDesktopReadingGuide";
import type { SourceShelfItem } from "@lumoralingo/api";

interface SentenceItem {
  text: string;
}

const EMPTY_COLLOCATIONS: Collocation[] = [];
const SENTENCE_TEXT_SELECTOR = "[data-sentence-text]";

export function collectSentenceElementsFromAddedNodes(
  nodes: Iterable<Node>,
): HTMLElement[] {
  const sentenceElements: HTMLElement[] = [];

  for (const node of nodes) {
    if (!(node instanceof HTMLElement)) {
      continue;
    }

    if (node.matches(SENTENCE_TEXT_SELECTOR)) {
      sentenceElements.push(node);
    }

    sentenceElements.push(
      ...Array.from(node.querySelectorAll<HTMLElement>(SENTENCE_TEXT_SELECTOR)),
    );
  }

  return sentenceElements;
}

interface ReadingArticle extends ContentBundle {
  id: string;
  title: string;
  sentence_count?: number;
  metadata?: Record<string, unknown> & {
    filename?: string;
    content_profile?: string;
    progress_unit?: string;
    toc?: EpubTocItem[];
    capabilities?: { supports_sentence_study?: boolean };
  };
  sentences?: Array<string | SentenceItem>;
  knownWords?: Set<string>;
}

interface ReaderViewProps {
  article: ReadingArticle;
  visibleCount: number;
  setVisibleCount: Dispatch<SetStateAction<number>>;
  showWordlistHighlights: boolean;
  setShowWordlistHighlights: (show: boolean) => void;
  wordbookSize: number;
  selectedWord: string | null;
  onWordClick: (
    word: string,
    sentence: string,
    keyWord?: string,
    sentenceIndex?: number,
  ) => void;
  markerModeEnabled: boolean;
  setMarkerModeEnabled: (enabled: boolean) => void;
  wordWiseEnabled?: boolean;
  onToggleWordWise?: () => void;
  onRetryWordWise?: () => void;
  onQuickHighlight?: (
    word: string,
    sentence: string,
    keyWord?: string,
    sentenceIndex?: number,
  ) => void;
  onMarkKnown?: (word: string) => void;
  onSentenceClick?: (sentence: string, meta?: Record<string, unknown>) => void;
  selectedHelpSentenceIndex?: number | null;
  onSentenceSelect?: (
    sentence: string,
    index: number,
    reveal?: boolean,
  ) => void;
  onBackToLibrary: () => void;
  onBookComplete: () => void;
  onNavigateToSource?: (
    sourceId: string,
    fragment?: string | null,
    depth?: number,
  ) => void;
  onImageClick: (src: string, alt?: string, caption?: string) => void;
  onVisibleSentenceRangeChange?: (range: SentenceRange | null) => void;
  reviewPosition?: ReadingReviewPosition | null;
  trackerRef?: RefObject<ReadingTrackerRef | null>;
  customWordbookBanner?: MessageDescriptor | null;
  onDismissCustomWordbookBanner?: () => void;
  getCollocations?: (sentence: string) => Collocation[];
  loadCollocations?: (sentences: string[]) => void;
  prefetchCollocations?: (sentences: string[]) => void;
  readerHandleRef?: RefObject<ReadingVirtualizedRendererHandle | null>;
  initialTocFragment?: string | null;
  initialTocDepth?: number | null;
  onTocFragmentHandled?: () => void;
  reviewWorkspaceHeader?: ReactNode;
  suppressReadingControls?: boolean;
  desktopReader?: boolean;
  readingGuideReady?: boolean;
  reviewTitle?: string;
  tocProgressBySourceId?: Record<string, ReadingTocProgress>;
  onTocOpen?: () => void;
  onInitialPositionReady?: (articleId: string) => void;
  resumeSentenceIndexOverride?: number | null;
  emphasizedStudyWordSet?: Set<string>;
  emphasizedStudyPhraseSet?: Set<string>;
  interactiveLookupScope?: "all" | "highlighted";
  onPageSectionsExpiryChange?: (expiresAt: number | null) => void;
  terminalBookSection?: boolean;
  finaleBook?: SourceShelfItem | null;
  onFinaleActiveChange?: (active: boolean) => void;
}

/**
 * Reader View - Immersive article reading with word inspection
 */
const ReaderView = ({
  article,
  visibleCount,
  setVisibleCount,
  showWordlistHighlights,
  setShowWordlistHighlights,
  wordbookSize,
  selectedWord,
  onWordClick,
  markerModeEnabled,
  setMarkerModeEnabled,
  wordWiseEnabled = false,
  onToggleWordWise,
  onRetryWordWise,
  onQuickHighlight,
  onMarkKnown,
  onSentenceClick,
  selectedHelpSentenceIndex,
  onSentenceSelect,
  onBackToLibrary,
  onBookComplete,
  onNavigateToSource,
  onImageClick,
  onVisibleSentenceRangeChange,
  reviewPosition,
  trackerRef,
  customWordbookBanner,
  onDismissCustomWordbookBanner,
  // Collocation support
  getCollocations,
  loadCollocations,
  prefetchCollocations,
  readerHandleRef,
  initialTocFragment,
  initialTocDepth,
  onTocFragmentHandled,
  reviewWorkspaceHeader,
  suppressReadingControls = false,
  desktopReader = false,
  readingGuideReady = false,
  reviewTitle,
  tocProgressBySourceId,
  onTocOpen,
  onInitialPositionReady,
  resumeSentenceIndexOverride,
  emphasizedStudyWordSet,
  emphasizedStudyPhraseSet,
  interactiveLookupScope = "all",
  onPageSectionsExpiryChange,
  terminalBookSection = false,
  finaleBook,
  onFinaleActiveChange,
}: ReaderViewProps) => {
  const navigate = useNavigate();
  const { t, formatMessage, formatter } = useI18n();
  const {
    showScopedToast: showSectionNotice,
    dismissScopedToast: clearSectionNotice,
  } = useScopedToast(article.id);
  const backToTopRef = useBottomNoticeClearance(
    "--app-reader-notice-clearance",
    "1.5rem",
  );
  const mainRef = useRef<HTMLElement | null>(null);
  // This acknowledgment is independent of material preparation and Virtuoso's
  // rendered range. Recheck on native browser scroll/layout, and synchronously
  // in Continue's handler through the installed getter.
  useLayoutEffect(() => {
    if (!reviewPosition) return;
    let active = true;
    let frame: number | null = null;
    let lastVisible: boolean | undefined;
    let needsPosition = reviewPosition.target.kind !== "sentence";
    const cancelPosition = () => {
      needsPosition = false;
    };
    reviewPosition.isVisible = () =>
      active &&
      isReadingSentenceVisible(
        mainRef.current,
        reviewPosition.sentenceIndex,
        reviewPosition.target,
      );
    const publish = () => {
      frame = null;
      if (!active) return;
      let visible = reviewPosition.isVisible();
      if (visible) needsPosition = false;
      else if (
        needsPosition &&
        scrollReadingReviewTarget(mainRef.current, reviewPosition)
      )
        visible = reviewPosition.isVisible();
      if (visible) needsPosition = false;
      if (lastVisible !== visible) {
        lastVisible = visible;
        reviewPosition.onVisibilityChange(visible);
      }
    };
    const schedule = () => {
      if (frame === null) frame = window.requestAnimationFrame(publish);
    };
    const observer = new MutationObserver(schedule);
    // Panels and fixed chrome live outside main; their changes can obscure it.
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
    });
    const resize =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(schedule);
    if (mainRef.current) resize?.observe(mainRef.current);
    document.addEventListener("scroll", schedule, true);
    document.addEventListener("visibilitychange", publish);
    window.addEventListener("resize", schedule);
    const main = mainRef.current;
    for (const event of ["wheel", "touchstart", "pointerdown", "keydown"])
      main?.addEventListener(event, cancelPosition);
    schedule();
    return () => {
      active = false;
      reviewPosition.isVisible = () => false;
      reviewPosition.onVisibilityChange(false);
      if (frame !== null) window.cancelAnimationFrame(frame);
      observer.disconnect();
      resize?.disconnect();
      document.removeEventListener("scroll", schedule, true);
      document.removeEventListener("visibilitychange", publish);
      window.removeEventListener("resize", schedule);
      for (const event of ["wheel", "touchstart", "pointerdown", "keydown"])
        main?.removeEventListener(event, cancelPosition);
    };
  }, [reviewPosition]);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const resumedArticleIdRef = useRef<string | null>(null);
  const [showFallbackBackToTop, setShowFallbackBackToTop] = useState(false);
  const [tocOpen, setTocOpen] = useState(false);
  const [visibleSentenceState, setVisibleSentenceState] = useState<{
    articleId: string;
    range: SentenceRange | null;
  }>({ articleId: article.id, range: null });
  const visibleSentenceRange =
    visibleSentenceState.articleId === article.id
      ? visibleSentenceState.range
      : null;
  if (visibleSentenceState.articleId !== article.id) {
    // Retire before the new keyed list mounts, including A -> B -> A when B
    // never publishes. A passive reset can overwrite a fresh layout report.
    setVisibleSentenceState({ articleId: article.id, range: null });
  }

  // Check if we have a new renderer for this content
  const renderer = rendererRegistry.getRendererForBundle(article);
  const sourceLabel = getReaderSourceLabel(article.metadata?.filename);
  const documentRevision =
    typeof article.metadata?.artifact_key === "string"
      ? article.metadata.artifact_key
      : undefined;
  const imageDeliveryUrls = article.metadata?.image_delivery_urls;
  const blocksForDisplay = useMemo(
    () =>
      removeLeadingDuplicateTitleHeading(article.blocks || [], article.title),
    [article.blocks, article.title],
  );
  const readerChromeState = useMemo(
    () =>
      getWebReaderChromeState({
        sentence_count: article.sentence_count,
        blocks: blocksForDisplay,
        metadata: article.metadata,
      }),
    [article.metadata, article.sentence_count, blocksForDisplay],
  );
  const isPageReader = readerChromeState.readerMode === "page";
  const canCloseBook =
    terminalBookSection &&
    !isPageReader &&
    !suppressReadingControls &&
    article.id.startsWith("epub:");
  const reserveReviewChromeSpace =
    Boolean(reviewWorkspaceHeader) || Boolean(onSentenceSelect);
  const hasSentenceResumeOverride = resumeSentenceIndexOverride !== undefined;
  const resumeSentenceIndex = useMemo(
    () =>
      hasSentenceResumeOverride
        ? resumeSentenceIndexOverride
        : getWebResumeSentenceIndex(article.metadata),
    [article.metadata, hasSentenceResumeOverride, resumeSentenceIndexOverride],
  );
  const resumePageIndex = useMemo(
    () =>
      hasSentenceResumeOverride
        ? null
        : getWebResumePageIndex(article.metadata),
    [article.metadata, hasSentenceResumeOverride],
  );
  const notifyInitialPositionReady = useCallback(() => {
    onInitialPositionReady?.(article.id);
  }, [article.id, onInitialPositionReady]);
  const hasInitialResumeTarget = isPageReader
    ? resumePageIndex !== null && resumePageIndex > 0
    : resumeSentenceIndex !== null && resumeSentenceIndex > 0;
  const effectiveHighlightSet = showWordlistHighlights
    ? article.highlightSet
    : undefined;
  const useVirtualRenderer = !isPageReader && blocksForDisplay.length > 0;
  const showBackToTop = useVirtualRenderer
    ? Boolean(visibleSentenceRange && visibleSentenceRange.start > 3)
    : showFallbackBackToTop;
  const allSentences = useMemo(() => {
    const sentences: string[] = [];
    blocksForDisplay.forEach((block) => {
      if (
        (block.type === "paragraph" || block.type === "audio_segment") &&
        Array.isArray(block.sentences)
      ) {
        sentences.push(...block.sentences);
      }
    });
    return sentences;
  }, [blocksForDisplay]);
  const canOpenSentenceStudy =
    !isPageReader && isSentenceStudyCapableBundle(article);
  const tocItems = useMemo(
    () => (Array.isArray(article.metadata?.toc) ? article.metadata.toc : []),
    [article.metadata],
  );
  const tocNavigableCount = useMemo(
    () => countNavigableEpubTocItems(tocItems),
    [tocItems],
  );
  const hasToc = tocItems.length > 0;
  const desktopReading = desktopReader && !suppressReadingControls;
  const canOpenReadingGuide =
    desktopReading &&
    article.source_type === "epub" &&
    readerChromeState.showTextLearningControls;
  const guide = useDesktopReadingGuide({
    articleId: article.id,
    available: canOpenReadingGuide,
    ready:
      readingGuideReady &&
      visibleSentenceRange !== null &&
      !tocOpen &&
      !selectedWord,
    hasContents: hasToc,
  });
  const {
    session: practice,
    target: practiceTarget,
    closeContents,
    closeDefinition,
    dismiss,
  } = guide;
  const toolbarHighlights = practice?.highlightsOn ?? showWordlistHighlights;
  const toolbarMarker = practice?.markerOn ?? markerModeEnabled;
  const toolbarWordWise = practice?.wordWiseOn ?? wordWiseEnabled;
  const practiceContentsOpen = practice?.step === "selectChapter";
  const practiceDefinitionOpen = Boolean(practice?.definitionOpen);
  const practiceSourceIds = ["reading-guide:1", "reading-guide:2"] as const;
  const practiceChapterIndex = practice?.chapter === 2 ? 1 : 0;
  const nextPracticeChapterIndex = practiceChapterIndex === 0 ? 1 : 0;
  const practiceToc = practiceContentsOpen
    ? practiceSourceIds.map((id, index) => ({
        id,
        source_id: id,
        title: t("reading:library.labels.chapterNumber", {
          number: formatter.formatNumber(index + 1),
        }),
      }))
    : null;
  const toolbarTocOpen = practice ? practiceContentsOpen : tocOpen;
  const highlightsDisabled = !practice && wordbookSize === 0;
  const wordbookSetupHint =
    desktopReading && highlightsDisabled && customWordbookBanner
      ? formatMessage(customWordbookBanner)
      : undefined;
  const practiceControlClass = practice
    ? "data-[reading-guide-target]:ring-2 data-[reading-guide-target]:ring-category-reading-border data-[reading-guide-target]:ring-offset-2 data-[reading-guide-target]:ring-offset-surface-canvas"
    : "";
  const guideOpen = Boolean(practice);
  const chrome = useScrollReaderChrome(article.id, tocOpen || guideOpen);
  const headerRef = useRef<HTMLElement>(null);
  const guidePanelRef = useRef<HTMLElement>(null);
  const guidePromptId = useId();
  const moreTrigger = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!practice || practice.definitionOpen) return;
    const target = "[data-reading-guide-target]";
    (
      headerRef.current?.querySelector<HTMLElement>(target) ??
      guidePanelRef.current?.querySelector<HTMLElement>(target)
    )?.focus({ preventScroll: true });
  }, [practice]);
  const dismissGuide = useCallback(() => {
    dismiss();
    moreTrigger.current?.focus({ preventScroll: true });
  }, [dismiss]);
  useEffect(() => {
    if (!guideOpen) return;
    // More handles Escape locally. The practice panels close before the guide.
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (practiceDefinitionOpen) closeDefinition();
      else if (practiceContentsOpen) closeContents();
      else dismissGuide();
    };
    window.addEventListener("keydown", handleEscape);
    return () => window.removeEventListener("keydown", handleEscape);
  }, [
    guideOpen,
    practiceDefinitionOpen,
    practiceContentsOpen,
    closeDefinition,
    closeContents,
    dismissGuide,
  ]);
  const openStudy = () => {
    navigate(`/sentence-study?source_id=${encodeURIComponent(article.id)}`);
  };
  useWordWiseShortcut(
    !isPageReader && !suppressReadingControls && !selectedWord && !practice,
    () => onToggleWordWise?.(),
  );
  const adjacentTocSections = useMemo(
    () => getAdjacentNavigableEpubTocItems(tocItems, article.id),
    [article.id, tocItems],
  );
  // A recovered canvas is one source-bound PAGE, including its own durable
  // bookmark. Crossing its physical edge must hand off the document owner,
  // rather than append a sibling under the entry page's bookmark writer.
  const isPhysicalImagePage =
    isPageReader &&
    blocksForDisplay.some(
      (block) =>
        block.type === "image" &&
        block.semantic_role === "fixed_layout_background",
    );
  const currentPageSection = useMemo<PageReadingLoadedSection>(
    () => ({
      sourceId: article.id,
      title: article.title,
      filename: article.metadata?.filename,
      documentRevision,
      imageDeliveryUrls,
      blocks: blocksForDisplay,
    }),
    [
      article.id,
      article.metadata?.filename,
      article.title,
      blocksForDisplay,
      documentRevision,
      imageDeliveryUrls,
    ],
  );
  const {
    sections: pageSections,
    cached: pageSectionCache,
    previous: previousCachedSection,
    next: nextCachedSection,
    loadAdjacent,
    initialNavigationFailed,
    retryNavigation,
  } = useReadingPageSections({
    root: currentPageSection,
    toc: tocItems,
    enabled: isPageReader,
    physicalNavigation: isPhysicalImagePage,
    onExpiryChange: onPageSectionsExpiryChange,
  });
  const {
    showScopedToast: showNavigationNotice,
    dismissScopedToast: clearNavigationNotice,
  } = useScopedToast(JSON.stringify([article.id, documentRevision]));
  const [navigationAttempt, setNavigationAttempt] = useState(0);
  useEffect(() => {
    if (!initialNavigationFailed) return;
    let current = true;
    showNavigationNotice(
      t("reading:feedback.sectionUnavailable"),
      "error",
      undefined,
      {
        kind: "retry",
        label: t("reading:actions.tryAgain"),
        onClick: () => {
          void retryNavigation().then(() => {
            if (current) setNavigationAttempt((attempt) => attempt + 1);
          });
        },
      },
    );
    return () => {
      current = false;
      clearNavigationNotice();
    };
  }, [
    initialNavigationFailed,
    navigationAttempt,
    retryNavigation,
    showNavigationNotice,
    clearNavigationNotice,
    t,
  ]);

  useEffect(() => {
    if (hasInitialResumeTarget) {
      return;
    }

    let cancelled = false;
    let finalFrame: number | null = null;
    const firstFrame = window.requestAnimationFrame(() => {
      finalFrame = window.requestAnimationFrame(() => {
        if (!cancelled) {
          notifyInitialPositionReady();
        }
      });
    });

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(firstFrame);
      if (finalFrame !== null) {
        window.cancelAnimationFrame(finalFrame);
      }
    };
  }, [article.id, hasInitialResumeTarget, notifyInitialPositionReady]);

  const handleNavigateToSourceId = useCallback(
    (sourceId: string, fragment?: string | null, depth?: number) => {
      if (onNavigateToSource) {
        onNavigateToSource(sourceId, fragment, depth);
        return;
      }
      navigate(`/reading?source_id=${encodeURIComponent(sourceId)}`);
    },
    [navigate, onNavigateToSource],
  );

  const scrollToTocFragment = useCallback(
    (fragment: string, behavior: "auto" | "smooth" = "smooth") => {
      const normalizedFragment = fragment.trim();
      if (!normalizedFragment || !useVirtualRenderer) {
        return false;
      }
      return (
        readerHandleRef?.current?.scrollToFragment(
          normalizedFragment,
          "start",
          behavior,
        ) ?? false
      );
    },
    [readerHandleRef, useVirtualRenderer],
  );

  const loadAdjacentPageSection = useCallback(
    async (direction: "previous" | "next") => {
      const result = await loadAdjacent(direction);
      if (result === "ready") clearSectionNotice();
      if (result === "unavailable") {
        showSectionNotice(
          t("reading:feedback.sectionUnavailable"),
          "error",
          undefined,
          {
            kind: "retry",
            label: t("reading:actions.tryAgain"),
            onClick: () => void loadAdjacentPageSection(direction),
          },
        );
      }
    },
    [clearSectionNotice, loadAdjacent, showSectionNotice, t],
  );

  const previousPageSection = isPageReader
    ? previousCachedSection
    : adjacentTocSections.previous;
  const nextPageSection = isPageReader
    ? nextCachedSection
    : adjacentTocSections.next;

  const handleScrollToTop = useCallback(() => {
    if (useVirtualRenderer) {
      readerHandleRef?.current?.scrollToTop();
      return;
    }

    const container = mainRef.current;
    if (!container) {
      return;
    }
    container.scrollTo({ top: 0, left: 0, behavior: "smooth" });
  }, [readerHandleRef, useVirtualRenderer]);

  const handleTocSelect = useCallback(
    (action: ReadingTocItemAction) => {
      const fragment = action.fragment?.trim() || null;
      if (action.type === "current" || action.sourceId === article.id) {
        if (fragment) {
          const didScroll = scrollToTocFragment(fragment);
          if (!didScroll && action.depth === 0) {
            handleScrollToTop();
          }
          return;
        }
        handleScrollToTop();
        return;
      }
      handleNavigateToSourceId(action.sourceId, fragment, action.depth);
    },
    [
      article.id,
      handleNavigateToSourceId,
      handleScrollToTop,
      scrollToTocFragment,
    ],
  );

  useEffect(() => {
    const fragment = initialTocFragment?.trim();
    if (!fragment || !useVirtualRenderer) {
      return;
    }

    const tryScroll = () => scrollToTocFragment(fragment, "auto");
    if (tryScroll()) {
      onTocFragmentHandled?.();
      return;
    }

    let attempts = 0;
    const timer = window.setInterval(() => {
      attempts += 1;
      const didScroll = tryScroll();
      if (didScroll || attempts >= 20) {
        window.clearInterval(timer);
        if (!didScroll && attempts >= 20 && initialTocDepth === 0) {
          handleScrollToTop();
        }
        onTocFragmentHandled?.();
      }
    }, 120);

    return () => window.clearInterval(timer);
  }, [
    article.id,
    handleScrollToTop,
    initialTocDepth,
    initialTocFragment,
    onTocFragmentHandled,
    scrollToTocFragment,
    useVirtualRenderer,
  ]);

  // Compute total content count (from blocks or legacy sentences)
  const totalContentCount =
    blocksForDisplay.length > 0
      ? blocksForDisplay.reduce(
          (acc, b) =>
            acc + (b.type === "paragraph" ? b.sentences?.length || 0 : 1),
          0,
        )
      : article?.sentences?.length || 0;

  const handleVisibleSentenceRangeChange = useCallback(
    (range: SentenceRange | null) => {
      setVisibleSentenceState((current) =>
        current.articleId === article.id
          ? { articleId: article.id, range }
          : current,
      );
    },
    [article.id],
  );

  useEffect(() => {
    // The virtual list may publish its first range during layout. Resetting
    // in this effect would erase that publication, which is deduplicated by
    // the list until the user scrolls. Ownership above retires old ranges.
    onVisibleSentenceRangeChange?.(visibleSentenceRange);
  }, [onVisibleSentenceRangeChange, visibleSentenceRange]);

  const publishFallbackTopSentenceAnchor = useCallback(() => {
    if (useVirtualRenderer) {
      return;
    }
    if (
      resumeSentenceIndex !== null &&
      resumeSentenceIndex > 0 &&
      resumedArticleIdRef.current !== article.id
    ) {
      return;
    }
    const index = getTopSentenceIndexFromContainer(mainRef.current);
    if (index !== null) {
      trackerRef?.current?.setAnchor({ kind: "sentence", index });
    }
  }, [article.id, resumeSentenceIndex, trackerRef, useVirtualRenderer]);

  // Progressive loading: Intersection Observer to load more sentences
  useEffect(() => {
    if (isPageReader) return;
    if (renderer) return; // Renderer handles its own progressive loading
    if (!article?.sentences && !article?.blocks) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setVisibleCount((prev) =>
            Math.min(prev + BATCH_SIZE, totalContentCount),
          );
        }
      },
      { rootMargin: "200px" },
    );

    if (sentinelRef.current) {
      observer.observe(sentinelRef.current);
    }

    return () => observer.disconnect();
  }, [totalContentCount, setVisibleCount, article, renderer, isPageReader]);

  // Track top semantic sentence anchor for non-virtualized fallback readers.
  useEffect(() => {
    if (!readerChromeState.canUseSentenceTracker) return;
    if (useVirtualRenderer) return;
    if (renderer) return; // Renderer handles its own tracking
    if ((!article?.sentences && !article?.blocks) || !trackerRef?.current)
      return;

    const container = mainRef.current;
    if (!container) return;

    publishFallbackTopSentenceAnchor();
    container.addEventListener("scroll", publishFallbackTopSentenceAnchor, {
      passive: true,
    });

    return () =>
      container.removeEventListener("scroll", publishFallbackTopSentenceAnchor);
  }, [
    visibleCount,
    trackerRef,
    article,
    renderer,
    publishFallbackTopSentenceAnchor,
    readerChromeState.canUseSentenceTracker,
    useVirtualRenderer,
  ]);

  // Collocation loading: Load collocations for visible sentences
  useEffect(() => {
    if (
      !readerChromeState.showTextLearningControls ||
      !useVirtualRenderer ||
      !visibleSentenceRange ||
      !loadCollocations ||
      allSentences.length === 0
    ) {
      return;
    }

    const loadStart = Math.max(0, visibleSentenceRange.start - 6);
    const loadEnd = Math.min(
      allSentences.length - 1,
      visibleSentenceRange.end + 12,
    );
    const prefetchStart = loadEnd + 1;
    const prefetchEnd = Math.min(allSentences.length, prefetchStart + 8);

    loadCollocations(allSentences.slice(loadStart, loadEnd + 1));
    if (prefetchCollocations && prefetchStart < prefetchEnd) {
      prefetchCollocations(allSentences.slice(prefetchStart, prefetchEnd));
    }
  }, [
    allSentences,
    loadCollocations,
    prefetchCollocations,
    readerChromeState.showTextLearningControls,
    useVirtualRenderer,
    visibleSentenceRange,
  ]);

  useEffect(() => {
    if (
      useVirtualRenderer ||
      !readerChromeState.showTextLearningControls ||
      !article?.blocks ||
      !loadCollocations
    ) {
      return;
    }

    // Extract all sentences from blocks
    const allSentences: string[] = [];
    article.blocks.forEach((block) => {
      if (
        (block.type === "paragraph" || block.type === "audio_segment") &&
        block.sentences
      ) {
        allSentences.push(...block.sentences);
      }
    });

    if (!allSentences.length) {
      return;
    }

    // Immediately load collocations for first batch of sentences
    const initialBatch = allSentences.slice(0, 10);
    loadCollocations(initialBatch);

    // Prefetch next batch
    if (prefetchCollocations && allSentences.length > 10) {
      prefetchCollocations(allSentences.slice(10, 20));
    }

    // Set up observer for lazy loading remaining sentences
    const observer = new IntersectionObserver(
      (entries) => {
        const visibleSentences: string[] = [];

        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            const target = entry.target as HTMLElement;
            const sentenceText = target.dataset.sentenceText;
            if (sentenceText) {
              visibleSentences.push(sentenceText);
            }
          }
        });

        if (visibleSentences.length > 0) {
          loadCollocations(visibleSentences);
        }
      },
      { rootMargin: "200px", threshold: 0.1 },
    );

    const observedElements = new WeakSet<Element>();

    const attachSentenceObservers = (sentenceEls: Iterable<HTMLElement>) => {
      let attached = false;
      for (const el of sentenceEls) {
        if (!observedElements.has(el)) {
          observer.observe(el);
          observedElements.add(el);
          attached = true;
        }
      }
      return attached;
    };

    const attachObserversInContainer = () => {
      const container = mainRef.current;
      if (!container) return false;
      const sentenceEls = container.querySelectorAll<HTMLElement>(
        SENTENCE_TEXT_SELECTOR,
      );
      if (!sentenceEls.length) return false;
      return attachSentenceObservers(sentenceEls);
    };

    // Try immediately, then one delayed retry for first paint.
    const attached = attachObserversInContainer();
    const retryTimer = !attached
      ? window.setTimeout(() => {
          attachObserversInContainer();
        }, 120)
      : null;

    // Keep watching only inside the reading container for progressively
    // rendered sentence nodes (no global document observer).
    const container = mainRef.current;
    const mutationObserver =
      container !== null
        ? new MutationObserver((mutations) => {
            mutations.forEach((mutation) => {
              attachSentenceObservers(
                collectSentenceElementsFromAddedNodes(mutation.addedNodes),
              );
            });
          })
        : null;

    if (container && mutationObserver) {
      mutationObserver.observe(container, {
        childList: true,
        subtree: true,
      });
    }

    return () => {
      observer.disconnect();
      mutationObserver?.disconnect();
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
      }
    };
  }, [
    article,
    loadCollocations,
    prefetchCollocations,
    readerChromeState.showTextLearningControls,
    useVirtualRenderer,
  ]);

  useEffect(() => {
    const html = document.documentElement;
    const body = document.body;
    const prevHtmlOverflow = html.style.overflow;
    const prevHtmlOverscroll = html.style.overscrollBehavior;
    const prevBodyOverflow = body.style.overflow;
    const prevBodyOverscroll = body.style.overscrollBehavior;

    if (window.scrollY > 0) {
      window.scrollTo({ top: 0, left: 0, behavior: "auto" });
    }

    html.style.overflow = "hidden";
    html.style.overscrollBehavior = "none";
    body.style.overflow = "hidden";
    body.style.overscrollBehavior = "none";

    return () => {
      html.style.overflow = prevHtmlOverflow;
      html.style.overscrollBehavior = prevHtmlOverscroll;
      body.style.overflow = prevBodyOverflow;
      body.style.overscrollBehavior = prevBodyOverscroll;
    };
  }, []);

  useEffect(() => {
    if (useVirtualRenderer || isPageReader) {
      return;
    }

    const container = mainRef.current;
    if (!container) {
      setShowFallbackBackToTop(false);
      return;
    }

    const updateVisibility = () => {
      const next = container.scrollTop > 260;
      setShowFallbackBackToTop((prev) => (prev === next ? prev : next));
    };

    updateVisibility();
    container.addEventListener("scroll", updateVisibility, { passive: true });

    return () => {
      container.removeEventListener("scroll", updateVisibility);
    };
  }, [article.id, useVirtualRenderer, isPageReader]);

  useEffect(() => {
    if (useVirtualRenderer) {
      return;
    }

    if (resumeSentenceIndex === null) {
      return;
    }

    const resumeIndex = resumeSentenceIndex;
    if (resumeIndex <= 0 || resumedArticleIdRef.current === article.id) {
      return;
    }

    const requiredVisibleCount = Math.min(
      totalContentCount,
      Math.max(BATCH_SIZE, resumeIndex + 1),
    );

    if (requiredVisibleCount > 0) {
      setVisibleCount((prev) => Math.max(prev, requiredVisibleCount));
    }

    trackerRef?.current?.setProgressSuppressed(true);
    let cancelled = false;
    let cleanupRelease: (() => void) | null = null;

    const releaseSuppression = () => {
      cleanupRelease?.();
      cleanupRelease = scheduleRestoreSuppressionRelease(
        trackerRef,
        undefined,
        180,
        () => {
          if (!cancelled) {
            notifyInitialPositionReady();
          }
        },
      );
    };

    const tryScroll = () => {
      const container = mainRef.current;
      const sentenceEl = container?.querySelector<HTMLElement>(
        `[data-sentence-idx="${resumeIndex}"]`,
      );
      if (!sentenceEl) {
        return false;
      }
      sentenceEl.scrollIntoView({ behavior: "auto", block: "center" });
      resumedArticleIdRef.current = article.id;
      releaseSuppression();
      return true;
    };

    if (tryScroll()) {
      return () => {
        cancelled = true;
        cleanupRelease?.();
      };
    }

    let attempts = 0;
    const timer = window.setInterval(() => {
      attempts += 1;
      if (tryScroll() || attempts >= 20) {
        window.clearInterval(timer);
        if (attempts >= 20) {
          resumedArticleIdRef.current = article.id;
          releaseSuppression();
        }
      }
    }, 120);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      cleanupRelease?.();
    };
  }, [
    article.id,
    article.metadata,
    notifyInitialPositionReady,
    resumeSentenceIndex,
    setVisibleCount,
    totalContentCount,
    trackerRef,
    isPageReader,
    useVirtualRenderer,
  ]);

  const lexicalHosts = useRef(new WeakMap<HTMLElement, number>());
  const lexicalHostIndex = useRef(0);
  const lexicalGesture = useMemo(
    () => createReadingLexicalGesture(),
    // Each article/mode owns its pending activations.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [article.id, suppressReadingControls, isPageReader],
  );
  useEffect(() => () => lexicalGesture.cancel(), [lexicalGesture]);

  // Capture at the Reading boundary so virtualized and fallback renderers use
  // one quick-mark gesture, without firing their normal dictionary handlers.
  const handleQuickHighlight = useCallback(
    (event: MouseEvent<HTMLElement>) => {
      if (
        suppressReadingControls ||
        isPageReader ||
        (!onQuickHighlight && !onMarkKnown) ||
        event.button !== 0 ||
        event.altKey ||
        event.shiftKey
      )
        return;
      const target = event.target as HTMLElement;
      if (target.closest("button, a, input, textarea, [data-wordwise-hints]"))
        return;
      const modified = event.ctrlKey || event.metaKey;
      if (!onMarkKnown && !modified) return;
      const selection = window.getSelection();
      if (
        event.detail < 2 &&
        selection &&
        !selection.isCollapsed &&
        selection.toString().trim()
      )
        return;
      const action = resolveReadingClickAction(target, event.currentTarget);
      if (action?.type !== "word") return;
      if (event.detail === 0 && !modified) return; // Keyboard/accessibility lookup.
      event.preventDefault();
      event.stopPropagation();
      const single = () => {
        if (modified && onQuickHighlight) {
          onQuickHighlight(
            action.word,
            action.sentence,
            action.keyWord,
            action.sentenceIndex,
          );
        } else {
          onWordClick(
            action.word,
            action.sentence,
            action.keyWord,
            action.sentenceIndex,
          );
          if (!markerModeEnabled) trackerRef?.current?.onWordClick();
        }
      };
      if (!onMarkKnown) {
        single();
        return;
      }
      if (event.detail > 2) return;
      const host = target.closest<HTMLElement>("[data-word]");
      if (!host) return;
      if (!lexicalHosts.current.has(host)) {
        lexicalHosts.current.set(host, ++lexicalHostIndex.current);
      }
      lexicalGesture.activate({
        key: `${lexicalHosts.current.get(host)}:${action.word}`,
        highlighted: host?.dataset.lexicalHighlight === "true",
        isContinuation: event.detail === 2,
        single,
        markKnown: () => onMarkKnown(action.word),
      });
    },
    [
      isPageReader,
      lexicalGesture,
      markerModeEnabled,
      onMarkKnown,
      onQuickHighlight,
      onWordClick,
      suppressReadingControls,
      trackerRef,
    ],
  );

  // Event delegation: handle clicks on article container
  const handleArticleClick = useCallback(
    (e: MouseEvent<HTMLElement>) => {
      const target = e.target as HTMLElement;

      const action = resolveReadingClickAction(target, e.currentTarget);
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
        if (onSentenceClick) {
          onSentenceClick(action.sentence, {
            unclear_choice: action.unclearChoice,
            sentence_index: action.sentenceIndex,
          });
        }
        return;
      }

      if (action.word.length < 2) return;

      onWordClick(
        action.word,
        action.sentence,
        action.keyWord,
        action.sentenceIndex,
      );

      // Track word click for reading quality (skip in marker mode to avoid
      // per-click write amplification while rapid marking).
      if (!markerModeEnabled && trackerRef?.current) {
        trackerRef.current.onWordClick();
      }
    },
    [
      onWordClick,
      onSentenceClick,
      onSentenceSelect,
      trackerRef,
      markerModeEnabled,
    ],
  );

  // Build elements for rendering - now uses blocks for proper ordering
  const renderContent = () => {
    // Use new blocks structure if available (preserves DOM order)
    if (blocksForDisplay.length > 0) {
      let globalSentenceIndex = 0; // Track global sentence index for reading tracker

      return blocksForDisplay.map((block, blockIdx) => {
        switch (block.type) {
          case "heading": {
            // Dynamic heading level (h1-h4)
            const level = block.level || 2;
            const className =
              level === 1
                ? "text-3xl font-serif text-text-primary mt-10 mb-6"
                : level === 2
                  ? "text-2xl font-serif text-text-primary mt-8 mb-4"
                  : "text-xl font-serif text-text-secondary mt-6 mb-3";
            return (
              <div key={`h-${blockIdx}`} className={className}>
                {block.text}
              </div>
            );
          }

          case "image": {
            if (!block.image_path) return null;
            const imgUrl = buildContentImageUrl(article.id, block.image_path, {
              kind: "epub",
              documentRevision,
              imageDeliveryUrls,
            });
            return (
              <MemoizedImage
                key={`i-${blockIdx}`}
                src={imgUrl}
                alt={block.alt}
                caption={block.caption}
                onImageClick={onImageClick}
              />
            );
          }

          case "paragraph": {
            const paragraphSentences = block.sentences || [];
            const startIdx = globalSentenceIndex;
            globalSentenceIndex += paragraphSentences.length;

            return (
              <div key={`p-${blockIdx}`} className="mb-4">
                {paragraphSentences.map((sentence, sentIdx) => {
                  const globalIdx = startIdx + sentIdx;
                  // Get collocations for this sentence (if loaded)
                  const collocations =
                    getCollocations?.(sentence) || EMPTY_COLLOCATIONS;
                  return (
                    <span
                      key={`s-${globalIdx}`}
                      data-sentence-idx={globalIdx}
                      data-sentence-text={sentence}
                    >
                      <MemoizedSentence
                        text={sentence}
                        sentenceIndex={globalIdx}
                        reviewSelectable={Boolean(onSentenceSelect)}
                        reviewSelected={selectedHelpSentenceIndex === globalIdx}
                        highlightSet={effectiveHighlightSet}
                        studyWordSet={article.studyWordSet}
                        studyPhraseSet={article.studyPhraseSet}
                        emphasizedStudyWordSet={emphasizedStudyWordSet}
                        emphasizedStudyPhraseSet={emphasizedStudyPhraseSet}
                        wordbookPhraseSet={article.wordbookPhraseSet}
                        showHighlights={true}
                        unclearInfo={article.unclearSentenceMap?.[globalIdx]}
                        collocations={collocations}
                        interactiveLookupScope={interactiveLookupScope}
                      />{" "}
                    </span>
                  );
                })}
              </div>
            );
          }

          case "subtitle": {
            return (
              <div
                key={`sub-${blockIdx}`}
                className="text-lg italic text-text-secondary mb-4 font-serif"
              >
                {block.text}
              </div>
            );
          }

          default:
            return null;
        }
      });
    }

    // No blocks available - return empty
    return null;
  };

  return (
    <div className="fixed inset-x-0 bottom-0 top-[var(--lumoralingo-titlebar-height,0px)] flex flex-col overflow-hidden overscroll-none bg-surface-canvas text-text-primary font-mono selection:bg-action-primary-bg selection:text-text-inverse [--reading-more-width:13rem]">
      <ReadingFinale
        key={article.id}
        enabled={
          canCloseBook &&
          (useVirtualRenderer || visibleCount >= totalContentCount)
        }
        item={finaleBook}
        onActiveChange={onFinaleActiveChange}
        onExit={onBookComplete}
      >
        {/* GLOBAL NOISE TEXTURE OVERLAY */}
        <div className="fixed inset-0 opacity-[0.03] pointer-events-none z-50 bg-[url('/noise.svg')]"></div>

        {customWordbookBanner && !desktopReading && (
          <div className="bg-action-primary-bg/10 border-b border-action-primary-bg/30 px-4 py-2 text-xs text-action-primary-bg font-mono">
            <div className="flex items-center justify-center gap-2">
              <span className="text-center">
                {formatMessage(customWordbookBanner)}
              </span>
              {onDismissCustomWordbookBanner && (
                <button
                  type="button"
                  onClick={onDismissCustomWordbookBanner}
                  className="inline-flex h-5 w-5 items-center justify-center rounded border border-action-primary-bg/40 text-action-primary-bg hover:bg-action-primary-bg/15"
                  title={t("reading:actions.dismissWordbookBanner")}
                  aria-label={t("reading:actions.dismissWordbookBanner")}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
        )}

        {/* Toolbar - Industrial Style */}
        <CollapsibleReaderChrome hidden={chrome.hidden}>
          <header
            ref={headerRef}
            className="relative z-[60] min-h-16 border-b border-border/60 flex items-center justify-between px-2 sm:px-4 md:px-8 bg-surface-canvas/80 backdrop-blur-xl shrink-0"
          >
            <button
              onClick={onBackToLibrary}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-card/95 px-2.5 py-1.5 text-[10px] font-bold uppercase tracking-wider text-text-secondary transition hover:bg-surface-raisedHover hover:text-text-primary"
            >
              <BackArrowIcon className="h-3.5 w-3.5" />
              <span>{t("reading:actions.back")}</span>
            </button>

            {suppressReadingControls ? (
              <div className="mx-2 min-w-0 flex-1 text-center">
                <div className="truncate text-xs font-semibold uppercase tracking-[0.18em] text-text-muted">
                  {reviewTitle ?? t("reading:articleReview")}
                </div>
                <div className="mt-0.5 truncate text-sm font-semibold text-text-primary">
                  {article.title}
                </div>
              </div>
            ) : readerChromeState.showTextLearningControls ? (
              <div className="mx-2 min-w-0 flex-1" />
            ) : (
              <div className="mx-2 min-w-0 rounded-xl border border-border bg-surface-card/80 px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-text-muted">
                {t("reading:imagePages")}
              </div>
            )}

            {/* Action Group */}
            <div
              className="ms-auto flex shrink-0 items-center gap-1 sm:gap-2"
              role="group"
              aria-label={t("reading:actions.readerActions")}
            >
              {!suppressReadingControls && (
                <>
                  {readerChromeState.showTextLearningControls && (
                    <div className="flex items-center gap-1 rounded-xl border border-border bg-surface-card/80 p-1">
                      <button
                        onClick={
                          practice
                            ? () => guide.tryControl("highlights")
                            : highlightsDisabled
                              ? undefined
                              : () =>
                                  setShowWordlistHighlights(
                                    !showWordlistHighlights,
                                  )
                        }
                        aria-label={t(
                          "reading:actions.toggleWordbookHighlights",
                        )}
                        aria-pressed={toolbarHighlights}
                        aria-describedby={
                          practiceTarget === "highlights"
                            ? guidePromptId
                            : undefined
                        }
                        disabled={highlightsDisabled && !wordbookSetupHint}
                        aria-disabled={wordbookSetupHint ? true : undefined}
                        data-reading-guide-target={
                          practiceTarget === "highlights" || undefined
                        }
                        className={`rounded-lg p-1.5 transition-all duration-200 ${practiceControlClass} ${
                          highlightsDisabled
                            ? "cursor-not-allowed text-text-muted/50"
                            : toolbarHighlights
                              ? "bg-action-primary-bg/20 text-action-primary-bg shadow-[0_0_10px_rgba(var(--color-action-primary-bg-rgb),0.2)]"
                              : "text-text-muted hover:bg-surface-raisedHover hover:text-text-primary"
                        }`}
                        title={
                          wordbookSetupHint ??
                          t(
                            practice || wordbookSize > 0
                              ? "reading:actions.toggleWordbookHighlights"
                              : "reading:actions.wordbookHighlightsUnavailable",
                          )
                        }
                      >
                        <Zap className="h-3.5 w-3.5 fill-current" />
                      </button>

                      <button
                        onClick={
                          practice
                            ? () => guide.tryControl("marker")
                            : () => setMarkerModeEnabled(!markerModeEnabled)
                        }
                        aria-label={t(
                          toolbarMarker
                            ? "reading:actions.markerModeOn"
                            : "reading:actions.markerModeOff",
                        )}
                        aria-pressed={toolbarMarker}
                        aria-describedby={
                          practiceTarget === "marker"
                            ? guidePromptId
                            : undefined
                        }
                        title={t(
                          toolbarMarker
                            ? "reading:actions.markerModeOn"
                            : "reading:actions.markerModeOff",
                        )}
                        data-reading-guide-target={
                          practiceTarget === "marker" || undefined
                        }
                        className={`rounded-lg p-1.5 transition-all duration-200 ${practiceControlClass} ${
                          toolbarMarker
                            ? "border border-category-reading-border/40 bg-category-reading-bg/20 text-category-reading-fg"
                            : "text-text-muted hover:bg-surface-raisedHover hover:text-text-primary"
                        }`}
                      >
                        <Highlighter className="h-3.5 w-3.5" />
                      </button>
                      <button
                        onClick={
                          practice
                            ? () => guide.tryControl("wordWise")
                            : onToggleWordWise
                        }
                        aria-label={t("reading:wordWise.toggle")}
                        aria-pressed={toolbarWordWise}
                        aria-describedby={
                          practiceTarget === "wordWise"
                            ? guidePromptId
                            : undefined
                        }
                        title={t(
                          practice
                            ? "reading:wordWise.toggle"
                            : "reading:wordWise.shortcut",
                        )}
                        data-reading-guide-target={
                          practiceTarget === "wordWise" || undefined
                        }
                        className={`rounded-lg p-1.5 transition-colors ${practiceControlClass} ${toolbarWordWise ? "bg-category-reading-bg/20 text-category-reading-fg" : "text-text-muted hover:bg-surface-raisedHover hover:text-text-primary"}`}
                      >
                        <Languages className="h-3.5 w-3.5" />
                      </button>
                      {!practice && onRetryWordWise ? (
                        <RetryIconButton
                          label={t("common:actions.retry")}
                          description={t("reading:wordWise.hintUnavailable")}
                          onClick={onRetryWordWise}
                        />
                      ) : null}
                    </div>
                  )}

                  {hasToc && (
                    <button
                      onClick={
                        practice
                          ? () => guide.tryControl("contents")
                          : () => {
                              if (!tocOpen) onTocOpen?.();
                              setTocOpen((open) => !open);
                            }
                      }
                      data-reading-guide-target={
                        practiceTarget === "contents" || undefined
                      }
                      className={`flex items-center gap-1.5 sm:gap-2 px-2 sm:px-3 py-1.5 rounded-lg border transition-all ${practiceControlClass} ${
                        toolbarTocOpen
                          ? "border-action-primary-bg/50 bg-action-primary-bg/15 text-action-primary-bg"
                          : "border-border text-text-secondary hover:text-text-primary hover:bg-surface-raisedHover"
                      }`}
                      title={t("reading:actions.tableOfContents")}
                      aria-describedby={
                        practiceTarget === "contents"
                          ? guidePromptId
                          : undefined
                      }
                      aria-expanded={toolbarTocOpen}
                    >
                      <List className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline text-[10px] font-bold uppercase tracking-wider">
                        {t("reading:toc.abbreviation")}
                      </span>
                      {(practice || tocNavigableCount > 0) && (
                        <span className="hidden md:inline text-[10px] text-text-muted">
                          {formatter.formatNumber(
                            practice ? 2 : tocNavigableCount,
                          )}
                        </span>
                      )}
                    </button>
                  )}

                  {canOpenSentenceStudy && !desktopReader && (
                    <button
                      onClick={openStudy}
                      className="flex items-center gap-1.5 sm:gap-2 px-2 sm:px-3 py-1.5 rounded-lg bg-action-primary-bg text-text-inverse font-medium hover:bg-action-primary-bg/90 shadow-lg shadow-action-primary-bg/20 transition-all active:scale-95"
                      title={t("reading:actions.studyArticle")}
                    >
                      <GraduationCap className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline text-[10px] font-bold uppercase tracking-wider">
                        {t("reading:actions.study")}
                      </span>
                    </button>
                  )}

                  {desktopReader &&
                    (canOpenReadingGuide || canOpenSentenceStudy) && (
                      <ReadingMoreMenu
                        key={article.id}
                        triggerRef={moreTrigger}
                        chromeHidden={chrome.hidden}
                        guidePromptId={
                          practiceTarget === "more" ? guidePromptId : undefined
                        }
                        onShowMenu={
                          practice ? () => guide.tryControl("more") : undefined
                        }
                        onOpenGuide={
                          canOpenReadingGuide
                            ? () => {
                                setTocOpen(false);
                                guide.open();
                              }
                            : undefined
                        }
                        onOpenStudy={
                          canOpenSentenceStudy ? openStudy : undefined
                        }
                      />
                    )}
                </>
              )}
            </div>
          </header>

          {reviewWorkspaceHeader ? (
            <div className="shrink-0 border-b border-border/60 bg-surface-canvas/80 px-4 py-3 backdrop-blur-xl md:px-8">
              {reviewWorkspaceHeader}
            </div>
          ) : null}
        </CollapsibleReaderChrome>

        {practice && (
          <ReadingGuide
            panelRef={guidePanelRef}
            promptId={guidePromptId}
            practice={practice}
            nextChapterTitle={practiceToc?.[nextPracticeChapterIndex]?.title}
            hasStudy={canOpenSentenceStudy}
            onTryPhrase={guide.tryPhrase}
            onMarkKnown={guide.markKnown}
            onCloseDefinition={closeDefinition}
            onDismiss={dismissGuide}
          />
        )}

        {practiceToc && (
          // Keep the sample TOC in the real panel's position, above the inert book.
          <ReadingTocPanel
            toc={practiceToc}
            currentSourceId={practiceSourceIds[practiceChapterIndex]}
            onClose={closeContents}
            onSelectSourceId={({ sourceId }) => {
              guide.selectChapter(sourceId === practiceSourceIds[1] ? 2 : 1);
            }}
            practiceTarget={{
              sourceId: practiceSourceIds[nextPracticeChapterIndex],
              promptId: guidePromptId,
            }}
          />
        )}

        <div
          inert={guideOpen || undefined}
          className="relative flex flex-1 min-h-0 overflow-hidden"
        >
          {tocOpen && (
            <ReadingTocPanel
              toc={tocItems}
              currentSourceId={article.id}
              tocProgressBySourceId={tocProgressBySourceId}
              onClose={() => setTocOpen(false)}
              onSelectSourceId={handleTocSelect}
            />
          )}

          {/* Article Text */}
          <main
            data-reading-scroll-root={useVirtualRenderer ? undefined : true}
            ref={mainRef}
            {...chrome.scrollBindings}
            onClickCapture={handleQuickHighlight}
            onWheelCapture={() => lexicalGesture.cancel()}
            onTouchMoveCapture={() => lexicalGesture.cancel()}
            onPointerCancelCapture={() => lexicalGesture.cancel()}
            style={
              useVirtualRenderer
                ? undefined
                : {
                    paddingTop: "calc(var(--reader-chrome-height, 0px) + 3rem)",
                    scrollPaddingTop: "var(--reader-chrome-height, 0px)",
                  }
            }
            className={
              useVirtualRenderer
                ? "flex-1 min-h-0 overflow-hidden"
                : `flex-1 min-h-0 overflow-y-auto overscroll-y-contain px-4 py-12 scroll-smooth custom-scrollbar md:px-0 ${
                    reserveReviewChromeSpace ? "lg:ps-[20rem]" : ""
                  }`
            }
          >
            {isPageReader ? (
              <>
                <PageReadingRenderer
                  articleId={article.id}
                  title={article.title}
                  filename={article.metadata?.filename}
                  documentRevision={documentRevision}
                  imageDeliveryUrls={imageDeliveryUrls}
                  blocks={blocksForDisplay}
                  sections={pageSections}
                  initialPageIndex={resumePageIndex ?? undefined}
                  trackerRef={trackerRef}
                  onInitialPositionReady={notifyInitialPositionReady}
                  previousSection={
                    previousPageSection
                      ? {
                          title: previousPageSection.item.title,
                          sourceId: previousPageSection.sourceId,
                        }
                      : null
                  }
                  nextSection={
                    nextPageSection
                      ? {
                          title: nextPageSection.item.title,
                          sourceId: nextPageSection.sourceId,
                        }
                      : null
                  }
                  previousLoadedSection={
                    previousPageSection
                      ? pageSectionCache[previousPageSection.sourceId] || null
                      : null
                  }
                  nextLoadedSection={
                    nextPageSection
                      ? pageSectionCache[nextPageSection.sourceId] || null
                      : null
                  }
                  onLoadPreviousSection={
                    isPhysicalImagePage
                      ? undefined
                      : () => loadAdjacentPageSection("previous")
                  }
                  onLoadNextSection={
                    isPhysicalImagePage
                      ? undefined
                      : () => loadAdjacentPageSection("next")
                  }
                  onNavigateToSection={handleNavigateToSourceId}
                  onImageClick={onImageClick}
                />
              </>
            ) : useVirtualRenderer ? (
              <ReadingVirtualizedRenderer
                key={article.id}
                ref={readerHandleRef}
                articleId={article.id}
                title={article.title}
                filename={article.metadata?.filename}
                documentRevision={documentRevision}
                imageDeliveryUrls={imageDeliveryUrls}
                sentenceCount={article.sentence_count}
                blocks={blocksForDisplay}
                highlightSet={effectiveHighlightSet}
                studyWordSet={article.studyWordSet}
                studyPhraseSet={article.studyPhraseSet}
                emphasizedStudyWordSet={emphasizedStudyWordSet}
                emphasizedStudyPhraseSet={emphasizedStudyPhraseSet}
                wordbookPhraseSet={article.wordbookPhraseSet}
                knownWords={article.knownWords}
                selectedWord={selectedWord}
                showHighlights={true}
                getCollocations={getCollocations}
                unclearSentenceMap={article.unclearSentenceMap}
                interactiveLookupScope={interactiveLookupScope}
                initialSentenceIndex={resumeSentenceIndex ?? undefined}
                trackerRef={trackerRef}
                onInitialPositionReady={notifyInitialPositionReady}
                onVisibleSentenceRangeChange={handleVisibleSentenceRangeChange}
                onWordClick={onWordClick}
                onSentenceClick={onSentenceClick}
                selectedHelpSentenceIndex={selectedHelpSentenceIndex}
                onSentenceSelect={onSentenceSelect}
                onImageClick={onImageClick}
                reserveReviewChromeSpace={reserveReviewChromeSpace}
                reviewPosition={reviewPosition}
              />
            ) : (
              <article className="max-w-3xl mx-auto pb-32">
                {/* Article Header - Cyber-Noir Style */}
                <header className="mb-12 px-6">
                  <div className="flex items-center gap-3 mb-6">
                    <span className="px-2 py-0.5 rounded bg-action-primary-bg/20 text-action-primary-bg border border-action-primary-bg/30 text-[10px] font-bold uppercase tracking-widest">
                      {t("reading:modeTitle")}
                    </span>
                    <div className="h-px bg-gradient-to-r from-action-primary-bg/30 to-transparent flex-1"></div>
                  </div>
                  <h1 className="font-serif text-3xl md:text-5xl text-text-primary mb-6 leading-[1.1] tracking-tight">
                    {article.title}
                  </h1>
                  <div className="flex items-center gap-4 text-xs text-text-muted font-mono uppercase tracking-wider border-t border-border/60 pt-6">
                    <span>
                      {t("reading:reader.sentenceCount", {
                        count: article.sentence_count || 0,
                        formattedCount: formatter.formatNumber(
                          article.sentence_count || 0,
                        ),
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

                {/* Content Rendering */}
                {renderer ? (
                  <div className="px-4">
                    {renderer.render({
                      bundle: {
                        ...article,
                        blocks: blocksForDisplay,
                      },
                      highlightSet: effectiveHighlightSet,
                      studyWordSet: article.studyWordSet,
                      studyPhraseSet: article.studyPhraseSet,
                      emphasizedStudyWordSet,
                      emphasizedStudyPhraseSet,
                      knownWords: article.knownWords,
                      showHighlights: true,
                      interactiveLookupScope,
                      getCollocations,
                      unclearSentenceMap: article.unclearSentenceMap,
                      onWordClick,
                      onSentenceClick,
                      onImageClick,
                      trackerRef,
                      visibleCount,
                      metadata: article.metadata,
                    })}
                  </div>
                ) : (
                  <div
                    className="prose prose-lg max-w-none font-serif md:text-xl leading-loose text-text-primary px-4"
                    style={{ contain: "content" }}
                    data-selected-word={selectedWord || ""}
                    onClick={handleArticleClick}
                  >
                    {renderContent()}

                    {/* Sentinel element for Intersection Observer */}
                    {visibleCount < totalContentCount && (
                      <div
                        ref={sentinelRef}
                        className="flex justify-center py-4 text-text-muted"
                      >
                        <Loader2 className="w-5 h-5 animate-spin" />
                        <span className="ms-2 text-xs font-mono">
                          {t("reading:reader.loadingMore")}
                        </span>
                      </div>
                    )}
                  </div>
                )}
                <ReadingFinaleFooter />
              </article>
            )}
          </main>

          {showBackToTop && (
            <button
              ref={backToTopRef}
              onClick={handleScrollToTop}
              className="absolute bottom-4 end-4 md:bottom-6 md:end-8 z-40 inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-surface-card/95 px-3 py-2 text-xs font-bold uppercase tracking-wide text-text-secondary shadow-xl backdrop-blur-sm transition-all duration-200 hover:bg-surface-raisedHover hover:text-text-primary"
              title={t("reading:actions.backToTop")}
            >
              <ArrowUp className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">
                {t("reading:actions.top")}
              </span>
            </button>
          )}
        </div>
      </ReadingFinale>
    </div>
  );
};

export default ReaderView;
