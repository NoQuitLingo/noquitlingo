import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
} from "react";

export type PdfReaderMode = "page" | "scroll";

type UsePdfContinuousNavigationOptions = {
  sourceId: string | null;
  scopeKey: string | null;
  thumbnailsReady: boolean;
  progressReady: boolean;
  saveProgress: (pageIndex: number) => Promise<unknown>;
  documentRevision: string | null;
  pageCount: number;
  pageIndex: number;
  onPageIndexChange: (pageIndex: number) => void;
  scrollLayoutReady: boolean;
  readerViewportWidth: number;
  renderedPageWidth: number;
  hasActiveSelection: boolean;
  toolsMenuOpen: boolean;
};

const PDF_GUTTER_MIN_SPACE = 96;
const PDF_GUTTER_DRAG_THRESHOLD = 12;
const PDF_SCROLL_RENDER_RADIUS = 3;
const PDF_THUMBNAIL_RENDER_RADIUS = 4;
const PDF_THUMBNAIL_LOAD_LIMIT = 2;
type ThumbnailStatus = "pending" | "loading" | "settled" | "failed";
const createThumbnailQueue = (identity: string) => ({
  identity,
  owner: {},
  pages: new Map<number, ThumbnailStatus>(),
});
const PDF_READER_MODE_STORAGE_KEY = "lumoralingo.pdf.readerMode";

const readStoredPdfReaderMode = (): PdfReaderMode => {
  if (typeof window === "undefined") return "page";
  return window.localStorage.getItem(PDF_READER_MODE_STORAGE_KEY) === "scroll"
    ? "scroll"
    : "page";
};

const clampPageIndex = (value: number, pageCount: number) => {
  if (pageCount <= 0) return 0;
  return Math.min(Math.max(0, value), pageCount - 1);
};

/** Stop automatic positioning on the first input, even if it didn't turn a
 * page. Scroll events themselves can come from restoring the bookmark. */
export function usePdfResumeGuard(identity: string | null) {
  const interrupted = useRef(false);
  useLayoutEffect(() => {
    interrupted.current = false;
    const interrupt = () => {
      interrupted.current = true;
    };
    const inputs = [
      "pointerdown",
      "touchstart",
      "wheel",
      "keydown",
      "click",
      "selectstart",
    ];
    for (const type of inputs)
      window.addEventListener(type, interrupt, {
        capture: true,
        passive: true,
      });
    return () => {
      for (const type of inputs)
        window.removeEventListener(type, interrupt, true);
    };
  }, [identity]);
  return interrupted;
}

export const usePdfContinuousNavigation = ({
  sourceId,
  scopeKey,
  thumbnailsReady,
  progressReady,
  saveProgress,
  documentRevision,
  pageCount,
  pageIndex,
  onPageIndexChange,
  scrollLayoutReady,
  readerViewportWidth,
  renderedPageWidth,
  hasActiveSelection,
  toolsMenuOpen,
}: UsePdfContinuousNavigationOptions) => {
  const readerViewportRef = useRef<HTMLElement | null>(null);
  const thumbnailNavRef = useRef<HTMLElement | null>(null);
  const pageGutterPointerRef = useRef<{ x: number; y: number } | null>(null);
  const scrollPageElementsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const scrollPageVisibilityRef = useRef<Map<number, number>>(new Map());
  const thumbnailElementsRef = useRef<Map<number, HTMLButtonElement>>(
    new Map(),
  );
  const resumeInterruptedRef = usePdfResumeGuard(scopeKey);
  const scrollInputRef = useRef(false);
  const scrollAlignedRef = useRef(false);
  const scrollSyncFrameRef = useRef<number | null>(null);
  const pageIndexRef = useRef(pageIndex);
  const pendingPageRef = useRef<{
    page: number;
    scopeKey: string | null;
  } | null>(null);
  const [savingProgress, setSavingProgress] = useState(false);
  const [readerMode, setReaderMode] = useState<PdfReaderMode>(() =>
    readStoredPdfReaderMode(),
  );
  const thumbnailIdentity = JSON.stringify([
    scopeKey,
    sourceId,
    documentRevision,
    pageCount,
  ]);
  const [thumbnailQueue, setThumbnailQueue] = useState(() =>
    createThumbnailQueue(thumbnailIdentity),
  );
  // Reset before commit: an old admitted index must never get a new scope's src.
  if (thumbnailQueue.identity !== thumbnailIdentity) {
    setThumbnailQueue(createThumbnailQueue(thumbnailIdentity));
  }
  const thumbnailOwner = thumbnailQueue.owner;

  useLayoutEffect(() => {
    pageIndexRef.current = pageIndex;
  }, [pageIndex]);

  const goToPage = useCallback(
    async (nextIndex: number) => {
      if (!sourceId || !documentRevision || pageCount <= 0) return;
      resumeInterruptedRef.current = true;
      const boundedIndex = clampPageIndex(nextIndex, pageCount);
      if (boundedIndex === pageIndexRef.current) return;
      pageIndexRef.current = boundedIndex;
      pendingPageRef.current = { page: boundedIndex, scopeKey };
      onPageIndexChange(boundedIndex);
    },
    [
      documentRevision,
      onPageIndexChange,
      pageCount,
      scopeKey,
      sourceId,
      resumeInterruptedRef,
    ],
  );

  useEffect(() => {
    const pending = pendingPageRef.current;
    if (!pending) return;
    if (pending.scopeKey !== scopeKey) {
      pendingPageRef.current = null;
      return;
    }
    // The preceding page being readable authorizes nothing about the target.
    if (!progressReady || pending.page !== pageIndex) return;
    pendingPageRef.current = null;
    setSavingProgress(true);
    void saveProgress(pageIndex)
      .catch(() => {
        /* Reader exposes local-save recovery. */
      })
      .finally(() => setSavingProgress(false));
  }, [pageIndex, progressReady, saveProgress, scopeKey]);

  const scrollPageIndexes = useMemo(
    () => Array.from({ length: pageCount }, (_, index) => index),
    [pageCount],
  );

  const shouldRenderThumbnailImage = useCallback(
    (thumbnailIndex: number) =>
      thumbnailQueue.identity === thumbnailIdentity &&
      (thumbnailQueue.pages.get(thumbnailIndex) === "loading" ||
        thumbnailQueue.pages.get(thumbnailIndex) === "settled"),
    [thumbnailIdentity, thumbnailQueue],
  );

  const settleThumbnailImage = useCallback(
    (thumbnailIndex: number, status: "settled" | "failed" = "settled") => {
      setThumbnailQueue((previous) => {
        if (
          previous.owner !== thumbnailOwner ||
          previous.pages.get(thumbnailIndex) !== "loading"
        )
          return previous;
        const pages = new Map(previous.pages);
        // A failure releases the slot without leaving a broken image or
        // retrying every time its page scrolls back into view.
        pages.set(thumbnailIndex, status);
        return { ...previous, pages };
      });
    },
    [thumbnailOwner],
  );

  const shouldMountScrollPage = useCallback(
    (scrollPageIndex: number) =>
      Math.abs(scrollPageIndex - pageIndex) <= PDF_SCROLL_RENDER_RADIUS,
    [pageIndex],
  );

  const requestThumbnailWindows = useCallback(
    (indexes: number[]) => {
      setThumbnailQueue((previous) => {
        if (previous.owner !== thumbnailOwner) return previous;
        const pages = new Map(previous.pages);
        for (const thumbnailIndex of indexes) {
          if (
            !Number.isInteger(thumbnailIndex) ||
            thumbnailIndex < 0 ||
            thumbnailIndex >= pageCount
          )
            continue;
          const start = Math.max(
            0,
            thumbnailIndex - PDF_THUMBNAIL_RENDER_RADIUS,
          );
          const end = Math.min(
            pageCount - 1,
            thumbnailIndex + PDF_THUMBNAIL_RENDER_RADIUS,
          );
          for (let index = start; index <= end; index += 1) {
            if (!pages.has(index)) pages.set(index, "pending");
          }
        }
        return pages.size === previous.pages.size
          ? previous
          : { ...previous, pages };
      });
    },
    [pageCount, thumbnailOwner],
  );

  useEffect(() => {
    requestThumbnailWindows([pageIndex]);
  }, [pageIndex, requestThumbnailWindows]);

  useEffect(() => {
    if (!thumbnailsReady || !scopeKey || !sourceId || !documentRevision) return;
    setThumbnailQueue((previous) => {
      if (previous.owner !== thumbnailOwner) return previous;
      let available = PDF_THUMBNAIL_LOAD_LIMIT;
      previous.pages.forEach((status) => {
        if (status === "loading") available -= 1;
      });
      if (available <= 0) return previous;
      const pending = [...previous.pages.keys()]
        .filter((index) => previous.pages.get(index) === "pending")
        .sort(
          (left, right) =>
            Math.abs(left - pageIndex) - Math.abs(right - pageIndex),
        );
      if (pending.length === 0) return previous;
      const pages = new Map(previous.pages);
      pending
        .slice(0, available)
        .forEach((index) => pages.set(index, "loading"));
      return { ...previous, pages };
    });
  }, [
    documentRevision,
    pageIndex,
    scopeKey,
    sourceId,
    thumbnailOwner,
    thumbnailQueue,
    thumbnailsReady,
  ]);

  const syncScrollPageFromLayout = useCallback(() => {
    const root = readerViewportRef.current;
    if (readerMode !== "scroll" || !root || pageCount <= 0) return;

    const rootRect = root.getBoundingClientRect();
    let bestIndex = pageIndexRef.current;
    let bestVisibleHeight = 0;
    let bestDistance = Number.POSITIVE_INFINITY;
    const rootCenter = rootRect.top + rootRect.height / 2;

    let low = 0;
    let high = pageCount - 1;
    let firstPotentiallyVisibleIndex = pageCount;
    while (low <= high) {
      const middleIndex = Math.floor((low + high) / 2);
      const middleElement = scrollPageElementsRef.current.get(middleIndex);
      if (!middleElement) break;
      const middleRect = middleElement.getBoundingClientRect();
      if (middleRect.bottom >= rootRect.top) {
        firstPotentiallyVisibleIndex = middleIndex;
        high = middleIndex - 1;
      } else {
        low = middleIndex + 1;
      }
    }

    for (
      let candidateIndex = firstPotentiallyVisibleIndex;
      candidateIndex < pageCount;
      candidateIndex += 1
    ) {
      const element = scrollPageElementsRef.current.get(candidateIndex);
      if (!element) break;
      const rect = element.getBoundingClientRect();
      if (rect.top >= rootRect.bottom) break;
      const visibleHeight = Math.max(
        0,
        Math.min(rect.bottom, rootRect.bottom) -
          Math.max(rect.top, rootRect.top),
      );
      if (visibleHeight <= 0) continue;
      const candidateCenter = rect.top + rect.height / 2;
      const distance = Math.abs(candidateCenter - rootCenter);
      if (
        visibleHeight > bestVisibleHeight ||
        (visibleHeight === bestVisibleHeight && distance < bestDistance)
      ) {
        bestIndex = candidateIndex;
        bestVisibleHeight = visibleHeight;
        bestDistance = distance;
      }
    }

    if (bestIndex !== pageIndexRef.current) void goToPage(bestIndex);
  }, [goToPage, pageCount, readerMode]);

  useEffect(() => {
    const root = readerViewportRef.current;
    if (readerMode !== "scroll" || !root) return undefined;

    const handleScroll = () => {
      if (!scrollInputRef.current || scrollSyncFrameRef.current !== null)
        return;
      scrollSyncFrameRef.current = window.requestAnimationFrame(() => {
        scrollSyncFrameRef.current = null;
        if (scrollInputRef.current) syncScrollPageFromLayout();
      });
    };

    root.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      root.removeEventListener("scroll", handleScroll);
      if (scrollSyncFrameRef.current !== null) {
        window.cancelAnimationFrame(scrollSyncFrameRef.current);
        scrollSyncFrameRef.current = null;
      }
    };
  }, [readerMode, syncScrollPageFromLayout]);

  useEffect(() => {
    const root = readerViewportRef.current;
    if (
      readerMode !== "scroll" ||
      !root ||
      typeof IntersectionObserver === "undefined"
    ) {
      return undefined;
    }
    const visibility = scrollPageVisibilityRef.current;
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          const rawIndex =
            entry.target instanceof HTMLElement
              ? entry.target.dataset.pdfScrollPageIndex
              : undefined;
          if (rawIndex === undefined) return;
          const entryIndex = Number.parseInt(rawIndex, 10);
          if (!Number.isFinite(entryIndex)) return;
          if (entry.isIntersecting) {
            visibility.set(entryIndex, entry.intersectionRatio);
          } else {
            visibility.delete(entryIndex);
          }
        });

        let nextIndex = pageIndexRef.current;
        let bestIntersectionRatio = 0;
        visibility.forEach((intersectionRatio, candidateIndex) => {
          if (intersectionRatio > bestIntersectionRatio) {
            nextIndex = candidateIndex;
            bestIntersectionRatio = intersectionRatio;
          }
        });
        if (scrollInputRef.current && nextIndex !== pageIndexRef.current)
          void goToPage(nextIndex);
      },
      {
        root,
        threshold: [0.1, 0.25, 0.5, 0.75, 0.9],
      },
    );
    scrollPageElementsRef.current.forEach((element) =>
      observer.observe(element),
    );
    return () => {
      observer.disconnect();
      visibility.clear();
    };
  }, [goToPage, readerMode]);

  useEffect(() => {
    const root = thumbnailNavRef.current;
    if (
      !root ||
      pageCount <= 0 ||
      typeof IntersectionObserver === "undefined"
    ) {
      return undefined;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const visibleIndexes = entries.flatMap((entry) => {
          if (!entry.isIntersecting || !(entry.target instanceof HTMLElement)) {
            return [];
          }
          const rawIndex = entry.target.dataset.pdfThumbnailIndex;
          const thumbnailIndex = Number.parseInt(rawIndex || "", 10);
          return Number.isFinite(thumbnailIndex) ? [thumbnailIndex] : [];
        });
        if (visibleIndexes.length === 0) return;

        requestThumbnailWindows(visibleIndexes);
      },
      {
        root,
        rootMargin: "240px 0px",
        threshold: 0.01,
      },
    );
    thumbnailElementsRef.current.forEach((element) =>
      observer.observe(element),
    );
    return () => observer.disconnect();
  }, [pageCount, requestThumbnailWindows]);

  useEffect(() => {
    thumbnailElementsRef.current
      .get(pageIndex)
      ?.scrollIntoView({ block: "nearest" });
  }, [pageIndex]);

  const jumpToPageFromPanel = useCallback(
    (nextIndex: number) => {
      const boundedIndex = clampPageIndex(nextIndex, pageCount);
      if (readerMode === "scroll") {
        scrollInputRef.current = false;
        scrollPageElementsRef.current
          .get(boundedIndex)
          ?.scrollIntoView({ block: "start", behavior: "smooth" });
      }
      void goToPage(boundedIndex);
    },
    [goToPage, pageCount, readerMode],
  );

  const selectReaderMode = useCallback((nextMode: PdfReaderMode) => {
    setReaderMode(nextMode);
    window.localStorage.setItem(PDF_READER_MODE_STORAGE_KEY, nextMode);
  }, []);

  const canUsePageGutters = useMemo(() => {
    const selectionText = window.getSelection()?.toString().trim();
    if (
      pageCount <= 1 ||
      hasActiveSelection ||
      selectionText ||
      toolsMenuOpen
    ) {
      return false;
    }
    if (!readerViewportWidth || !renderedPageWidth) return true;
    if (renderedPageWidth > readerViewportWidth + 1) return false;
    return readerViewportWidth - renderedPageWidth >= PDF_GUTTER_MIN_SPACE;
  }, [
    hasActiveSelection,
    pageCount,
    readerViewportWidth,
    renderedPageWidth,
    toolsMenuOpen,
  ]);

  const handleGutterPointerDown = useCallback(
    (event: PointerEvent<HTMLButtonElement>) => {
      pageGutterPointerRef.current = { x: event.clientX, y: event.clientY };
    },
    [],
  );

  const handleGutterPointerUp = useCallback(
    (event: PointerEvent<HTMLButtonElement>, direction: -1 | 1) => {
      const start = pageGutterPointerRef.current;
      pageGutterPointerRef.current = null;
      if (!start || !canUsePageGutters) return;
      const deltaX = Math.abs(event.clientX - start.x);
      const deltaY = Math.abs(event.clientY - start.y);
      if (Math.max(deltaX, deltaY) > PDF_GUTTER_DRAG_THRESHOLD) return;
      void goToPage(pageIndex + direction);
    },
    [canUsePageGutters, goToPage, pageIndex],
  );

  const clearGutterPointer = useCallback(() => {
    pageGutterPointerRef.current = null;
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      const tagName = target?.tagName?.toLowerCase();
      if (
        tagName === "input" ||
        tagName === "textarea" ||
        tagName === "select" ||
        target?.isContentEditable
      ) {
        return;
      }
      if (hasActiveSelection || window.getSelection()?.toString().trim()) {
        return;
      }
      if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key))
        scrollInputRef.current = true;
      if (
        event.key === "ArrowRight" ||
        event.key === "PageDown" ||
        (event.key === " " && !event.shiftKey)
      ) {
        event.preventDefault();
        void goToPage(pageIndex + 1);
      } else if (
        event.key === "ArrowLeft" ||
        event.key === "PageUp" ||
        (event.key === " " && event.shiftKey)
      ) {
        event.preventDefault();
        void goToPage(pageIndex - 1);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [goToPage, hasActiveSelection, pageIndex]);

  // Viewport observations during a local or live restore are not navigation.
  // Only a gesture in the viewport (or a scroll key) can start writing pages.
  useLayoutEffect(() => {
    scrollInputRef.current = false;
    scrollAlignedRef.current = false;
    const root = readerViewportRef.current;
    if (readerMode !== "scroll" || !root) return;
    const begin = () => {
      scrollInputRef.current = true;
    };
    const gestures = ["pointerdown", "touchstart", "wheel"];
    for (const type of gestures)
      root.addEventListener(type, begin, { capture: true, passive: true });
    return () => {
      for (const type of gestures) root.removeEventListener(type, begin, true);
    };
  }, [readerMode, scopeKey, scrollLayoutReady]);

  useLayoutEffect(() => {
    if (
      readerMode !== "scroll" ||
      !scrollLayoutReady ||
      pageCount <= 0 ||
      scrollInputRef.current ||
      (scrollAlignedRef.current && resumeInterruptedRef.current)
    )
      return;
    const target = scrollPageElementsRef.current.get(
      clampPageIndex(pageIndex, pageCount),
    );
    if (!target) return;
    scrollAlignedRef.current = true;
    target.scrollIntoView({ block: "start" });
  }, [
    pageCount,
    pageIndex,
    readerMode,
    resumeInterruptedRef,
    scopeKey,
    scrollLayoutReady,
  ]);

  const registerReaderViewport = useCallback((element: HTMLElement | null) => {
    readerViewportRef.current = element;
  }, []);

  const registerThumbnailNav = useCallback((element: HTMLElement | null) => {
    thumbnailNavRef.current = element;
  }, []);

  const registerScrollPage = useCallback(
    (page: number, element: HTMLDivElement | null) => {
      if (element) scrollPageElementsRef.current.set(page, element);
      else scrollPageElementsRef.current.delete(page);
    },
    [],
  );

  const registerThumbnail = useCallback(
    (page: number, element: HTMLButtonElement | null) => {
      if (element) thumbnailElementsRef.current.set(page, element);
      else thumbnailElementsRef.current.delete(page);
    },
    [],
  );

  return {
    data: {
      readerMode,
      savingProgress,
      scrollPageIndexes,
      canUsePageGutters,
    },
    refs: {
      readerViewportRef,
      resumeInterruptedRef,
    },
    actions: {
      goToPage,
      jumpToPageFromPanel,
      selectReaderMode,
      shouldRenderThumbnailImage,
      settleThumbnailImage,
      shouldMountScrollPage,
      handleGutterPointerDown,
      handleGutterPointerUp,
      clearGutterPointer,
      registerReaderViewport,
      registerThumbnailNav,
      registerScrollPage,
      registerThumbnail,
    },
  };
};
