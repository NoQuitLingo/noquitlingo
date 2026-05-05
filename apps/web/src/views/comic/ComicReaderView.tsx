import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ChevronLeft, ChevronRight, RotateCcw } from "lucide-react";
import { notifyContentProgressChanged } from "@lumoralingo/shared";

import {
  getComicBundle,
  getComicProgress,
  postComicActivity,
  putComicProgress,
  type ComicBundle,
} from "../../api/comic";
import { buildContentAssetUrl } from "../../utils/mediaUrl";
import { navigateBackOr } from "../../utils/navigation";
import {
  COMIC_READER_ROOT_CLASS,
  COMIC_SCROLL_IMAGE_FILL_CLASS,
  formatComicPageLabel,
  getAdjacentComicPageIndexes,
  getBoundedComicPageIndex,
  getComicPageAspectRatio,
  getComicPageIndexFromScrollPosition,
  getComicPageIndexesToLoad,
  getComicReaderModeStorageKey,
  getComicSourceId,
  getComicScrollTargetTop,
  getInitialComicReaderMode,
  shouldFlushComicProgress,
  type ComicScrollPageMetric,
  type ComicReaderMode,
} from "./comicReaderState";

const IDLE_THRESHOLD_MS = 30_000;
const PROGRESS_DEBOUNCE_MS = 900;
const ACTIVITY_FLUSH_INTERVAL_MS = 30_000;
const SCROLL_IMAGE_LOAD_BEFORE = 6;
const SCROLL_IMAGE_LOAD_AFTER = 14;
const SCROLL_IMAGE_RETAIN_BEFORE = 10;
const SCROLL_IMAGE_RETAIN_AFTER = 22;

type FitMode = "page" | "width";

interface ComicPage {
  index: number;
  assetPath: string;
  width?: number | null;
  height?: number | null;
  alt?: string | null;
}

const addRetryParam = (url: string, retryKey: number) => {
  if (retryKey <= 0) return url;
  try {
    const parsed = new URL(url);
    parsed.searchParams.set("retry", String(retryKey));
    return parsed.toString();
  } catch {
    const separator = url.includes("?") ? "&" : "?";
    return `${url}${separator}retry=${retryKey}`;
  }
};

const normalizeComicPages = (bundle: ComicBundle): ComicPage[] => {
  const blockPages = (bundle.blocks || [])
    .filter((block) => block.type === "image" && block.image_path)
    .map((block, fallbackIndex) => ({
      index:
        typeof block.page_index === "number" && Number.isFinite(block.page_index)
          ? block.page_index
          : fallbackIndex,
      assetPath: String(block.image_path),
      width: block.image_width,
      height: block.image_height,
      alt: block.alt,
    }));

  if (blockPages.length > 0) {
    return blockPages.sort((a, b) => a.index - b.index);
  }

  return (bundle.metadata?.page_refs || [])
    .filter((page) => page.asset_path)
    .map((page, fallbackIndex) => ({
      index:
        typeof page.index === "number" && Number.isFinite(page.index)
          ? page.index
          : fallbackIndex,
      assetPath: String(page.asset_path),
      width: page.width,
      height: page.height,
      alt: `Page ${fallbackIndex + 1}`,
    }))
    .sort((a, b) => a.index - b.index);
};

export default function ComicReaderView() {
  const navigate = useNavigate();
  const { itemId = "" } = useParams();
  const sourceId = useMemo(() => getComicSourceId(itemId), [itemId]);
  const readerModeStorageKey = useMemo(
    () => getComicReaderModeStorageKey(itemId),
    [itemId],
  );

  const [bundle, setBundle] = useState<ComicBundle | null>(null);
  const [pages, setPages] = useState<ComicPage[]>([]);
  const [currentPage, setCurrentPage] = useState(0);
  const [readerMode, setReaderMode] = useState<ComicReaderMode>("paged");
  const [scrollLoadedPageIndexes, setScrollLoadedPageIndexes] = useState<
    Set<number>
  >(new Set());
  const [scrollImageReadyPageIndexes, setScrollImageReadyPageIndexes] =
    useState<Set<number>>(new Set());
  const [fitMode, setFitMode] = useState<FitMode>("page");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [imageError, setImageError] = useState(false);
  const [imageRetryKey, setImageRetryKey] = useState(0);

  const currentPageRef = useRef(0);
  const readerModeRef = useRef<ComicReaderMode>("paged");
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const scrollPageRefs = useRef<Array<HTMLDivElement | null>>([]);
  const scrollPageMetricsRef = useRef<ComicScrollPageMetric[]>([]);
  const scrollRafRef = useRef<number | null>(null);
  const progressHydratedRef = useRef(false);
  const dirtyProgressRef = useRef(false);
  const progressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastInteractionAtRef = useRef<number | null>(null);
  const pendingActivityMsRef = useRef(0);
  const activityTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const pageCount = pages.length;

  useEffect(() => {
    currentPageRef.current = currentPage;
  }, [currentPage]);

  useEffect(() => {
    readerModeRef.current = readerMode;
  }, [readerMode]);

  useEffect(() => {
    scrollPageRefs.current = scrollPageRefs.current.slice(0, pages.length);
    scrollPageMetricsRef.current = [];
  }, [pages.length]);

  useEffect(() => {
    setScrollImageReadyPageIndexes((readyIndexes) => {
      const retainedReadyIndexes = Array.from(readyIndexes).filter((index) =>
        scrollLoadedPageIndexes.has(index),
      );
      if (
        retainedReadyIndexes.length === readyIndexes.size &&
        retainedReadyIndexes.every((index) => readyIndexes.has(index))
      ) {
        return readyIndexes;
      }
      return new Set(retainedReadyIndexes);
    });
  }, [scrollLoadedPageIndexes]);

  const recordInteraction = useCallback(() => {
    const now = Date.now();
    const previous = lastInteractionAtRef.current;
    if (previous !== null) {
      const elapsed = now - previous;
      if (elapsed > 0 && elapsed <= IDLE_THRESHOLD_MS) {
        pendingActivityMsRef.current += elapsed;
      }
    }
    lastInteractionAtRef.current = now;
  }, []);

  const flushActivity = useCallback(async () => {
    const seconds = Math.min(
      300,
      Math.floor(pendingActivityMsRef.current / 1000),
    );
    if (seconds <= 0) return;
    pendingActivityMsRef.current = Math.max(
      0,
      pendingActivityMsRef.current - seconds * 1000,
    );
    try {
      await postComicActivity(sourceId, seconds);
    } catch (err) {
      pendingActivityMsRef.current += seconds * 1000;
      console.error("[ComicReader] Activity save failed", err);
    }
  }, [sourceId]);

  const flushProgress = useCallback(
    async (pageIndex = currentPageRef.current, _force = false) => {
      if (
        !shouldFlushComicProgress({
          isHydrated: progressHydratedRef.current,
          hasDirtyProgress: dirtyProgressRef.current,
        })
      ) {
        return;
      }
      if (progressTimerRef.current) {
        clearTimeout(progressTimerRef.current);
        progressTimerRef.current = null;
      }
      dirtyProgressRef.current = false;
      try {
        await putComicProgress(sourceId, pageIndex);
        notifyContentProgressChanged({
          sourceType: "comic",
          contentId: itemId,
          sourceId,
          status: "progress",
          origin: "web",
        });
      } catch (err) {
        dirtyProgressRef.current = true;
        console.error("[ComicReader] Progress save failed", err);
      }
    },
    [itemId, sourceId],
  );

  const scheduleProgressSave = useCallback(
    (pageIndex: number) => {
      dirtyProgressRef.current = true;
      if (progressTimerRef.current) {
        clearTimeout(progressTimerRef.current);
      }
      progressTimerRef.current = setTimeout(() => {
        void flushProgress(pageIndex);
      }, PROGRESS_DEBOUNCE_MS);
    },
    [flushProgress],
  );

  const expandScrollLoadedPages = useCallback(
    (centerIndex: number) => {
      setScrollLoadedPageIndexes((previous) => {
        const nextIndexes = getComicPageIndexesToLoad({
          currentIndex: centerIndex,
          pageCount: pages.length,
          before: SCROLL_IMAGE_LOAD_BEFORE,
          after: SCROLL_IMAGE_LOAD_AFTER,
          retainBefore: SCROLL_IMAGE_RETAIN_BEFORE,
          retainAfter: SCROLL_IMAGE_RETAIN_AFTER,
          alreadyLoadedIndexes: Array.from(previous),
        });
        if (
          nextIndexes.length === previous.size &&
          nextIndexes.every((index) => previous.has(index))
        ) {
          return previous;
        }
        return new Set(nextIndexes);
      });
    },
    [pages.length],
  );

  const refreshScrollPageMetrics = useCallback(() => {
    const metrics = scrollPageRefs.current
      .map((element, index) => {
        if (!element || element.offsetHeight <= 0) return null;
        return {
          index,
          offsetTop: element.offsetTop,
          height: element.offsetHeight,
        };
      })
      .filter((metric): metric is ComicScrollPageMetric => Boolean(metric));
    scrollPageMetricsRef.current = metrics;
    return metrics;
  }, []);

  const scrollToPage = useCallback(
    (pageIndex: number, behavior: ScrollBehavior = "smooth") => {
      const container = scrollContainerRef.current;
      const boundedIndex = getBoundedComicPageIndex(pageIndex, pages.length);
      const target = scrollPageRefs.current[boundedIndex];
      if (!container || !target) return;

      const metrics =
        scrollPageMetricsRef.current.length === pages.length
          ? scrollPageMetricsRef.current
          : refreshScrollPageMetrics();
      const targetTop = getComicScrollTargetTop({
        pageIndex: boundedIndex,
        pageCount: pages.length,
        pages: metrics,
        fallbackOffsetTop: target.offsetTop,
      });
      container.scrollTo({ top: targetTop, behavior });
    },
    [pages.length, refreshScrollPageMetrics],
  );

  const updatePageFromScroll = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container || readerModeRef.current !== "scroll") return;

    const metrics =
      scrollPageMetricsRef.current.length === pages.length
        ? scrollPageMetricsRef.current
        : refreshScrollPageMetrics();

    const nextPage = getBoundedComicPageIndex(
      getComicPageIndexFromScrollPosition({
        scrollTop: container.scrollTop,
        viewportHeight: container.clientHeight,
        pages: metrics,
        fallbackIndex: currentPageRef.current,
      }),
      pages.length,
    );

    if (nextPage === currentPageRef.current) return;
    currentPageRef.current = nextPage;
    setCurrentPage(nextPage);
    expandScrollLoadedPages(nextPage);
    recordInteraction();
    scheduleProgressSave(nextPage);
  }, [
    expandScrollLoadedPages,
    pages.length,
    recordInteraction,
    refreshScrollPageMetrics,
    scheduleProgressSave,
  ]);

  const handleScroll = useCallback(() => {
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = null;
      updatePageFromScroll();
    });
  }, [updatePageFromScroll]);

  const goToPage = useCallback(
    (nextIndex: number) => {
      const bounded = getBoundedComicPageIndex(nextIndex, pages.length);
      if (bounded === currentPageRef.current && !imageError) return;
      setCurrentPage(bounded);
      currentPageRef.current = bounded;
      expandScrollLoadedPages(bounded);
      setImageError(false);
      setImageRetryKey(0);
      recordInteraction();
      scheduleProgressSave(bounded);
      if (readerModeRef.current === "scroll") {
        scrollToPage(bounded);
      }
    },
    [
      expandScrollLoadedPages,
      imageError,
      pages.length,
      recordInteraction,
      scheduleProgressSave,
      scrollToPage,
    ],
  );

  const changeReaderMode = useCallback(
    (nextMode: ComicReaderMode) => {
      readerModeRef.current = nextMode;
      setReaderMode(nextMode);
      setImageError(false);
      try {
        window.localStorage.setItem(readerModeStorageKey, nextMode);
      } catch {
        // Reader mode preference is best-effort; progress remains server-backed.
      }
      recordInteraction();
      if (nextMode === "scroll") {
        expandScrollLoadedPages(currentPageRef.current);
        window.requestAnimationFrame(() => scrollToPage(currentPageRef.current, "auto"));
      }
    },
    [expandScrollLoadedPages, readerModeStorageKey, recordInteraction, scrollToPage],
  );

  const changeFitMode = useCallback(
    (nextMode: FitMode) => {
      setFitMode(nextMode);
      recordInteraction();
    },
    [recordInteraction],
  );

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setBundle(null);
    setPages([]);
    setReaderMode("paged");
    readerModeRef.current = "paged";
    setScrollLoadedPageIndexes(new Set());
    setScrollImageReadyPageIndexes(new Set());
    setImageError(false);
    setImageRetryKey(0);
    scrollPageRefs.current = [];
    scrollPageMetricsRef.current = [];
    progressHydratedRef.current = false;
    dirtyProgressRef.current = false;
    currentPageRef.current = 0;
    lastInteractionAtRef.current = null;
    pendingActivityMsRef.current = 0;

    void (async () => {
      try {
        const [bundlePayload, progressPayload] = await Promise.all([
          getComicBundle(sourceId),
          getComicProgress(sourceId).catch(() => null),
        ]);
        if (cancelled) return;
        const normalizedPages = normalizeComicPages(bundlePayload);
        const savedIndex =
          progressPayload?.anchor?.kind === "page"
            ? progressPayload.anchor.index
            : 0;
        const startIndex = getBoundedComicPageIndex(
          savedIndex,
          normalizedPages.length,
        );
        let persistedReaderMode: string | null = null;
        try {
          persistedReaderMode = window.localStorage.getItem(readerModeStorageKey);
        } catch {
          persistedReaderMode = null;
        }
        const initialReaderMode = getInitialComicReaderMode({
          pages: normalizedPages,
          persistedMode: persistedReaderMode,
        });
        setBundle(bundlePayload);
        setPages(normalizedPages);
        setReaderMode(initialReaderMode);
        setScrollLoadedPageIndexes(
          new Set(
            initialReaderMode === "scroll"
              ? getComicPageIndexesToLoad({
                  currentIndex: startIndex,
                  pageCount: normalizedPages.length,
                  before: SCROLL_IMAGE_LOAD_BEFORE,
                  after: SCROLL_IMAGE_LOAD_AFTER,
                  retainBefore: SCROLL_IMAGE_RETAIN_BEFORE,
                  retainAfter: SCROLL_IMAGE_RETAIN_AFTER,
                })
              : [],
          ),
        );
        setCurrentPage(startIndex);
        currentPageRef.current = startIndex;
        readerModeRef.current = initialReaderMode;
        progressHydratedRef.current = true;
      } catch (err: unknown) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Comic could not be opened");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    activityTimerRef.current = setInterval(() => {
      void flushActivity();
    }, ACTIVITY_FLUSH_INTERVAL_MS);

    return () => {
      cancelled = true;
      if (progressTimerRef.current) {
        clearTimeout(progressTimerRef.current);
        progressTimerRef.current = null;
      }
      if (activityTimerRef.current) {
        clearInterval(activityTimerRef.current);
        activityTimerRef.current = null;
      }
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
      void flushProgress(currentPageRef.current, true);
      void flushActivity();
    };
  }, [flushActivity, flushProgress, readerModeStorageKey, sourceId]);

  useEffect(() => {
    const handlePageHide = () => {
      void flushProgress(currentPageRef.current, true);
      void flushActivity();
    };
    window.addEventListener("pagehide", handlePageHide);
    document.addEventListener("visibilitychange", handlePageHide);
    return () => {
      window.removeEventListener("pagehide", handlePageHide);
      document.removeEventListener("visibilitychange", handlePageHide);
    };
  }, [flushActivity, flushProgress]);

  useEffect(() => {
    if (loading || readerMode !== "scroll" || pageCount <= 0) return;
    const frame = window.requestAnimationFrame(() => {
      refreshScrollPageMetrics();
      scrollToPage(currentPageRef.current, "auto");
      updatePageFromScroll();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [
    loading,
    pageCount,
    readerMode,
    refreshScrollPageMetrics,
    scrollToPage,
    updatePageFromScroll,
  ]);

  useEffect(() => {
    if (readerMode !== "scroll") return;
    const frame = window.requestAnimationFrame(() => {
      refreshScrollPageMetrics();
      updatePageFromScroll();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [
    readerMode,
    refreshScrollPageMetrics,
    scrollLoadedPageIndexes,
    updatePageFromScroll,
  ]);

  useEffect(() => {
    if (readerMode !== "scroll") return;
    const handleResize = () => {
      scrollPageMetricsRef.current = [];
      window.requestAnimationFrame(() => {
        refreshScrollPageMetrics();
        updatePageFromScroll();
      });
    };
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, [readerMode, refreshScrollPageMetrics, updatePageFromScroll]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      const tagName = target?.tagName?.toLowerCase();
      if (tagName === "input" || tagName === "textarea" || target?.isContentEditable) {
        return;
      }
      if (event.key === "ArrowRight" || (event.key === " " && !event.shiftKey)) {
        event.preventDefault();
        goToPage(currentPageRef.current + 1);
      } else if (event.key === "ArrowLeft" || (event.key === " " && event.shiftKey)) {
        event.preventDefault();
        goToPage(currentPageRef.current - 1);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [goToPage]);

  const currentPageData = pages[currentPage];
  const currentImageUrl = currentPageData
    ? addRetryParam(buildContentAssetUrl(sourceId, currentPageData.assetPath), imageRetryKey)
    : "";
  const adjacentPages = getAdjacentComicPageIndexes(currentPage, pageCount)
    .filter((index) => index !== currentPage)
    .map((index) => pages[index])
    .filter((page): page is ComicPage => Boolean(page));
  const pageLabel = formatComicPageLabel(currentPage, pageCount);
  const progressPercent = pageCount > 0 ? ((currentPage + 1) / pageCount) * 100 : 0;

  return (
    <div className={COMIC_READER_ROOT_CLASS}>
      <header className="z-40 flex h-14 shrink-0 items-center justify-between gap-3 border-b border-border-default bg-bg-base/90 px-3 backdrop-blur-xl sm:h-16 sm:px-5">
        <button
          type="button"
          onClick={() => navigateBackOr(navigate, "/nav?collection=visual-reading")}
          className="inline-flex items-center gap-1.5 rounded-full border border-border bg-bg-surface px-3 py-1.5 text-xs font-bold uppercase tracking-wider text-text-secondary shadow-sm transition hover:bg-bg-elevated hover:text-text-primary sm:px-4"
        >
          <ChevronLeft className="h-4 w-4" />
          Back
        </button>

        <div className="min-w-0 flex-1 text-center">
          <p className="truncate text-sm font-bold text-text-primary sm:text-base">
            {bundle?.title || "Visual Reading"}
          </p>
          <p className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">
            {loading ? "Loading" : pageLabel}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => changeReaderMode(readerMode === "scroll" ? "paged" : "scroll")}
            className="rounded-full border border-border-default bg-bg-surface px-3 py-1.5 text-[11px] font-bold uppercase tracking-wider text-text-secondary shadow-sm transition hover:bg-bg-elevated hover:text-text-primary sm:hidden"
          >
            {readerMode === "scroll" ? "Scroll" : "Page"}
          </button>

          <div className="hidden items-center gap-1 rounded-full border border-border-default bg-bg-surface p-1 sm:flex">
            <button
              type="button"
              onClick={() => changeReaderMode("paged")}
              className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                readerMode === "paged"
                  ? "bg-accent-primary text-text-inverse"
                  : "text-text-muted hover:text-text-primary"
              }`}
            >
              Paged
            </button>
            <button
              type="button"
              onClick={() => changeReaderMode("scroll")}
              className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                readerMode === "scroll"
                  ? "bg-accent-primary text-text-inverse"
                  : "text-text-muted hover:text-text-primary"
              }`}
            >
              Scroll
            </button>
          </div>

          {readerMode === "paged" ? (
            <div className="hidden items-center gap-1 rounded-full border border-border-default bg-bg-surface p-1 lg:flex">
              <button
                type="button"
                onClick={() => changeFitMode("page")}
                className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                  fitMode === "page"
                    ? "bg-accent-primary text-text-inverse"
                    : "text-text-muted hover:text-text-primary"
                }`}
              >
                Fit page
              </button>
              <button
                type="button"
                onClick={() => changeFitMode("width")}
                className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                  fitMode === "width"
                    ? "bg-accent-primary text-text-inverse"
                    : "text-text-muted hover:text-text-primary"
                }`}
              >
                Fit width
              </button>
            </div>
          ) : null}
        </div>
      </header>

      <main className="relative flex-1 min-h-0 overflow-hidden">
        <div className="absolute inset-0 pointer-events-none bg-gradient-to-b from-bg-elevated via-bg-surface to-bg-base" />
        <div className="absolute inset-x-4 top-4 bottom-4 overflow-hidden rounded-[1.75rem] border border-border-default bg-bg-surface/90 shadow-2xl backdrop-blur-xl sm:inset-x-6 sm:top-5 sm:bottom-5 sm:rounded-[2rem]">
          {loading ? (
            <div className="flex h-full items-center justify-center">
              <div className="w-full max-w-sm animate-pulse rounded-[1.5rem] border border-border-default bg-bg-elevated p-6">
                <div className="mx-auto aspect-[2/3] w-44 rounded-xl bg-bg-surface" />
                <div className="mx-auto mt-4 h-3 w-36 rounded-full bg-bg-surface" />
              </div>
            </div>
          ) : error ? (
            <div className="flex h-full items-center justify-center px-5">
              <div className="max-w-md text-center">
                <p className="text-lg font-bold text-text-primary">
                  Comic could not be opened
                </p>
                <p className="mt-2 text-sm text-text-muted">{error}</p>
                <button
                  type="button"
                  onClick={() => navigate("/comic")}
                  className="mt-5 rounded-full bg-accent-primary px-4 py-2 text-sm font-semibold text-text-inverse"
                >
                  Back to Visual Reading
                </button>
              </div>
            </div>
          ) : pageCount === 0 || !currentPageData ? (
            <div className="flex h-full items-center justify-center px-5">
              <div className="max-w-md text-center">
                <p className="text-lg font-bold text-text-primary">
                  Unreadable archive
                </p>
                <p className="mt-2 text-sm text-text-muted">
                  LumoraLingo found this comic, but it does not contain readable image pages.
                </p>
              </div>
            </div>
          ) : readerMode === "scroll" ? (
            <div className="relative h-full w-full bg-bg-base">
              <div
                ref={scrollContainerRef}
                onScroll={handleScroll}
                className="h-full w-full overflow-y-auto overflow-x-hidden overscroll-y-contain"
              >
                <div className="mx-auto w-full max-w-5xl bg-bg-base leading-none">
                  {pages.map((page, index) => {
                    const shouldLoadImage = scrollLoadedPageIndexes.has(index);
                    const isImageReady = scrollImageReadyPageIndexes.has(index);
                    const placeholder = (
                      <div
                        aria-hidden="true"
                        className={
                          shouldLoadImage && !isImageReady
                            ? "absolute inset-0 animate-pulse bg-bg-elevated"
                            : "absolute inset-0 bg-bg-base"
                        }
                      />
                    );
                    return (
                      <div
                        key={page.assetPath}
                        ref={(element) => {
                          scrollPageRefs.current[index] = element;
                        }}
                        className="m-0 p-0 leading-none"
                      >
                        {shouldLoadImage ? (
                          <div
                            className="relative w-full overflow-hidden bg-bg-base"
                            style={{ aspectRatio: getComicPageAspectRatio(page) }}
                          >
                            {!isImageReady ? placeholder : null}
                            <img
                              src={buildContentAssetUrl(sourceId, page.assetPath)}
                              alt={page.alt || formatComicPageLabel(index, pageCount)}
                              width={page.width || undefined}
                              height={page.height || undefined}
                              draggable={false}
                              decoding="async"
                              loading={Math.abs(index - currentPage) <= 2 ? "eager" : "lazy"}
                              onLoad={() => {
                                setScrollImageReadyPageIndexes((readyIndexes) => {
                                  if (readyIndexes.has(index)) return readyIndexes;
                                  const nextReadyIndexes = new Set(readyIndexes);
                                  nextReadyIndexes.add(index);
                                  return nextReadyIndexes;
                                });
                                if (!page.width || !page.height) {
                                  refreshScrollPageMetrics();
                                }
                                handleScroll();
                              }}
                              className={`${COMIC_SCROLL_IMAGE_FILL_CLASS} ${
                                isImageReady ? "opacity-100" : "opacity-0"
                              }`}
                            />
                          </div>
                        ) : (
                          <div
                            className="relative w-full bg-bg-base"
                            style={{ aspectRatio: getComicPageAspectRatio(page) }}
                          >
                            {placeholder}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="pointer-events-none absolute inset-x-4 bottom-4 z-30 flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => goToPage(currentPage - 1)}
                  disabled={currentPage <= 0}
                  className="pointer-events-auto inline-flex h-10 w-10 items-center justify-center rounded-full border border-border-default bg-bg-base/90 text-text-primary shadow-lg backdrop-blur-xl transition hover:bg-bg-elevated disabled:opacity-35"
                >
                  <ChevronLeft className="h-5 w-5" />
                </button>
                <div className="pointer-events-auto min-w-[132px] rounded-full border border-border-default bg-bg-base/90 px-3 py-2 text-center shadow-lg backdrop-blur-xl">
                  <p className="text-xs font-bold text-text-primary">{pageLabel}</p>
                  <div className="mt-1 h-1 overflow-hidden rounded-full bg-bg-elevated">
                    <div
                      className="h-full rounded-full bg-accent-primary"
                      style={{ width: `${progressPercent}%` }}
                    />
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => goToPage(currentPage + 1)}
                  disabled={currentPage >= pageCount - 1}
                  className="pointer-events-auto inline-flex h-10 w-10 items-center justify-center rounded-full border border-border-default bg-bg-base/90 text-text-primary shadow-lg backdrop-blur-xl transition hover:bg-bg-elevated disabled:opacity-35"
                >
                  <ChevronRight className="h-5 w-5" />
                </button>
              </div>
            </div>
          ) : (
            <div className="relative h-full w-full overflow-auto p-3 sm:p-5">
              <button
                type="button"
                aria-label="Previous page"
                onClick={() => goToPage(currentPage - 1)}
                disabled={currentPage <= 0}
                className="absolute left-0 top-0 z-20 h-full w-1/3 cursor-w-resize disabled:cursor-default"
              />
              <button
                type="button"
                aria-label="Next page"
                onClick={() => goToPage(currentPage + 1)}
                disabled={currentPage >= pageCount - 1}
                className="absolute right-0 top-0 z-20 h-full w-1/3 cursor-e-resize disabled:cursor-default"
              />

              <div className="relative z-10 flex min-h-full items-center justify-center">
                {imageError ? (
                  <div className="rounded-2xl border border-border-default bg-bg-elevated p-6 text-center shadow-xl">
                    <p className="text-sm font-bold text-text-primary">
                      Page image failed to load
                    </p>
                    <p className="mt-1 text-xs text-text-muted">{pageLabel}</p>
                    <button
                      type="button"
                      onClick={() => {
                        setImageError(false);
                        setImageRetryKey((value) => value + 1);
                        recordInteraction();
                      }}
                      className="mt-4 inline-flex items-center gap-2 rounded-full bg-accent-primary px-4 py-2 text-sm font-semibold text-text-inverse"
                    >
                      <RotateCcw className="h-4 w-4" />
                      Retry page
                    </button>
                  </div>
                ) : (
                  <img
                    key={`${currentPageData.assetPath}:${imageRetryKey}`}
                    src={currentImageUrl}
                    alt={currentPageData.alt || pageLabel}
                    draggable={false}
                    decoding="async"
                    onError={() => setImageError(true)}
                    className={
                      fitMode === "width"
                        ? "mx-auto h-auto w-full max-w-5xl rounded-lg bg-bg-base object-contain shadow-2xl"
                        : "mx-auto max-h-[calc(100dvh-9.5rem-var(--lumoralingo-titlebar-height,0px))] max-w-full rounded-lg bg-bg-base object-contain shadow-2xl"
                    }
                  />
                )}
              </div>

              <div className="pointer-events-none absolute inset-x-4 bottom-4 z-30 flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => goToPage(currentPage - 1)}
                  disabled={currentPage <= 0}
                  className="pointer-events-auto inline-flex h-10 w-10 items-center justify-center rounded-full border border-border-default bg-bg-base/90 text-text-primary shadow-lg backdrop-blur-xl transition hover:bg-bg-elevated disabled:opacity-35"
                >
                  <ChevronLeft className="h-5 w-5" />
                </button>
                <div className="pointer-events-auto min-w-[132px] rounded-full border border-border-default bg-bg-base/90 px-3 py-2 text-center shadow-lg backdrop-blur-xl">
                  <p className="text-xs font-bold text-text-primary">{pageLabel}</p>
                  <div className="mt-1 h-1 overflow-hidden rounded-full bg-bg-elevated">
                    <div
                      className="h-full rounded-full bg-accent-primary"
                      style={{ width: `${progressPercent}%` }}
                    />
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => goToPage(currentPage + 1)}
                  disabled={currentPage >= pageCount - 1}
                  className="pointer-events-auto inline-flex h-10 w-10 items-center justify-center rounded-full border border-border-default bg-bg-base/90 text-text-primary shadow-lg backdrop-blur-xl transition hover:bg-bg-elevated disabled:opacity-35"
                >
                  <ChevronRight className="h-5 w-5" />
                </button>
              </div>

              <div aria-hidden="true" className="hidden">
                {adjacentPages.map((page) => (
                  <img
                    key={page.assetPath}
                    src={buildContentAssetUrl(sourceId, page.assetPath)}
                    alt=""
                    decoding="async"
                  />
                ))}
              </div>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
