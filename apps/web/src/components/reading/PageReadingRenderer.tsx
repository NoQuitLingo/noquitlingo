import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import type { CSSProperties, RefObject } from "react";
import { ImageOff, RotateCcw } from "lucide-react";
import { useI18n } from "@lumoralingo/i18n/react";
import { ReadingWordWiseContext } from "@lumoralingo/shared";

import type { ContentBlock, ReadingTrackerRef } from "../content/types";
import { TextContentRenderer } from "../content/renderers/TextContentRenderer";
import {
  buildContentImageUrl,
  isOriginalImageDeliverySource,
} from "../../utils/mediaUrl";
import OriginalReaderImage from "../OriginalReaderImage";
import { scheduleRestoreSuppressionRelease } from "./restoreSuppression";
import { getReaderSourceLabel } from "./readerSourceLabel";

interface PageReadingRendererProps {
  articleId: string;
  title: string;
  filename?: string;
  documentRevision?: string;
  imageDeliveryUrls?: unknown;
  blocks: ContentBlock[];
  sections?: PageReadingLoadedSection[];
  initialPageIndex?: number;
  trackerRef?: RefObject<ReadingTrackerRef | null>;
  onInitialPositionReady?: () => void;
  previousSection?: PageReadingSectionLink | null;
  nextSection?: PageReadingSectionLink | null;
  previousLoadedSection?: PageReadingPreloadSection | null;
  nextLoadedSection?: PageReadingPreloadSection | null;
  onNavigateToSection?: (sourceId: string) => void;
  onLoadPreviousSection?: () => void | Promise<void>;
  onLoadNextSection?: () => void | Promise<void>;
  onImageClick: (src: string, alt?: string, caption?: string) => void;
}

interface PageReadingSectionLink {
  title: string;
  sourceId: string;
}

export interface PageReadingLoadedSection {
  sourceId: string;
  title: string;
  filename?: string;
  documentRevision?: string;
  imageDeliveryUrls?: unknown;
  blocks: ContentBlock[];
}

export interface PageReadingPreloadSection {
  sourceId: string;
  documentRevision?: string;
  imageDeliveryUrls?: unknown;
  blocks: ContentBlock[];
}

interface PageImageEntry {
  section: PageReadingLoadedSection;
  block: ContentBlock;
  sectionDenseIndex: number;
  globalDenseIndex: number;
  flowBlocks?: ContentBlock[];
}

const pageFlowRenderer = new TextContentRenderer();

export interface PageReadingRendererHandle {
  jumpToPage: (pageIndex: number) => void;
}

function getImageAspectRatio(block: ContentBlock): CSSProperties | undefined {
  const width = Number(block.image_width ?? 0);
  const height = Number(block.image_height ?? 0);
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return undefined;
  }
  return { aspectRatio: width / height };
}

interface RecoverablePageImageProps {
  src: string;
  alt: string;
  pageIndex: number;
  aspectRatio?: CSSProperties;
  eager: boolean;
  caption?: string;
  onOpen: (src: string, alt?: string, caption?: string) => void;
}

function RecoverablePageImage({
  src,
  alt,
  pageIndex,
  aspectRatio,
  eager,
  caption,
  onOpen,
}: RecoverablePageImageProps) {
  const { t, formatter } = useI18n();
  const formattedPage = formatter.formatNumber(pageIndex + 1);

  return (
    <OriginalReaderImage
      src={src}
      alt={alt}
      caption={caption}
      onImageClick={onOpen}
      className="mx-auto h-auto max-h-[calc(100dvh-10rem)] w-full object-contain"
      style={aspectRatio}
      loading={eager ? "eager" : "lazy"}
    >
      {({ image, unavailable, retry, open }) =>
        unavailable ? (
          <div
            role="status"
            className="flex min-h-56 w-full flex-col items-center justify-center rounded-xl bg-surface-canvas px-5 py-8 text-center"
          >
            <ImageOff aria-hidden="true" className="h-7 w-7 text-text-muted" />
            <p className="mt-2 text-sm font-medium text-text-primary">
              {t("reading:pageReader.imageLoadFailed")}
            </p>
            <button
              type="button"
              onClick={retry}
              className="mt-3 inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm font-semibold text-text-secondary transition-colors hover:bg-surface-raisedHover hover:text-text-primary"
            >
              <RotateCcw aria-hidden="true" className="h-4 w-4" />
              {t("reading:pageReader.tryImageAgain")}
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="block w-full overflow-hidden rounded-xl bg-surface-canvas text-start"
            onClick={open}
            aria-label={t("reading:pageReader.openPage", {
              page: formattedPage,
            })}
          >
            {image}
          </button>
        )
      }
    </OriginalReaderImage>
  );
}

function getImageBlocks(blocks: ContentBlock[]): ContentBlock[] {
  return blocks.filter(
    (block) => block.type === "image" && Boolean(block.image_path),
  );
}

function getProgressPageIndex(block: ContentBlock, denseIndex: number): number {
  return block.page_index ?? denseIndex;
}

function clampDensePageIndex(pageIndex: number, totalPages: number): number {
  if (totalPages <= 0) {
    return 0;
  }
  if (!Number.isFinite(pageIndex)) {
    return 0;
  }
  return Math.min(Math.max(Math.floor(pageIndex), 0), totalPages - 1);
}

function getInitialDensePageIndex(
  imageBlocks: ContentBlock[],
  initialPageIndex?: number,
): number {
  if (!Number.isFinite(initialPageIndex)) {
    return 0;
  }

  const targetIndex = Math.floor(initialPageIndex || 0);
  const explicitIndex = imageBlocks.findIndex(
    (block, denseIndex) =>
      getProgressPageIndex(block, denseIndex) === targetIndex,
  );
  return explicitIndex >= 0
    ? explicitIndex
    : clampDensePageIndex(targetIndex, imageBlocks.length);
}

export function getAdjacentPageAssetUrls(
  articleId: string,
  blocks: ContentBlock[],
  densePageIndex: number,
  options: {
    documentRevision?: string;
    imageDeliveryUrls?: unknown;
    previousSection?: PageReadingPreloadSection | null;
    nextSection?: PageReadingPreloadSection | null;
  } = {},
): string[] {
  const imageBlocks = getImageBlocks(blocks);
  const sameSectionUrls = [densePageIndex - 1, densePageIndex + 1]
    .filter((index) => index >= 0 && index < imageBlocks.length)
    .map((index) => imageBlocks[index]?.image_path || "")
    .filter((path) => path.length > 0)
    .map((path) =>
      buildContentImageUrl(articleId, path, {
        kind: "epub",
        documentRevision: options.documentRevision,
        imageDeliveryUrls: options.imageDeliveryUrls,
      }),
    );

  const previousImageBlocks = options.previousSection
    ? getImageBlocks(options.previousSection.blocks)
    : [];
  const nextImageBlocks = options.nextSection
    ? getImageBlocks(options.nextSection.blocks)
    : [];
  const previousBoundaryPath = previousImageBlocks.at(-1)?.image_path;
  const nextBoundaryPath = nextImageBlocks[0]?.image_path;
  const boundaryUrls = [
    previousBoundaryPath && options.previousSection
      ? buildContentImageUrl(
          options.previousSection.sourceId,
          previousBoundaryPath,
          {
            kind: "epub",
            documentRevision: options.previousSection.documentRevision,
            imageDeliveryUrls: options.previousSection.imageDeliveryUrls,
          },
        )
      : null,
    nextBoundaryPath && options.nextSection
      ? buildContentImageUrl(options.nextSection.sourceId, nextBoundaryPath, {
          kind: "epub",
          documentRevision: options.nextSection.documentRevision,
          imageDeliveryUrls: options.nextSection.imageDeliveryUrls,
        })
      : null,
  ].filter((url): url is string => Boolean(url));

  return [...sameSectionUrls, ...boundaryUrls];
}

export function getTopPageIndexFromContainer(
  container: HTMLElement | null,
): number | null {
  if (!container) return null;

  const containerRect = container.getBoundingClientRect();
  const elements = Array.from(
    container.querySelectorAll<HTMLElement>("[data-page-index]"),
  );
  let firstAtOrBelowTop: { index: number; top: number } | null = null;
  let lastBeforeTop: { index: number; top: number } | null = null;

  for (const element of elements) {
    const index = Number.parseInt(element.dataset.pageIndex || "", 10);
    if (!Number.isFinite(index)) continue;

    const rect = element.getBoundingClientRect();
    if (rect.bottom <= containerRect.top || rect.top >= containerRect.bottom) {
      continue;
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

  return firstAtOrBelowTop?.index ?? lastBeforeTop?.index ?? null;
}

function getTopDensePageIndexFromContainer(
  container: HTMLElement | null,
): number | null {
  if (!container) return null;

  const containerRect = container.getBoundingClientRect();
  const elements = Array.from(
    container.querySelectorAll<HTMLElement>("[data-page-dense-index]"),
  );
  let firstAtOrBelowTop: { index: number; top: number } | null = null;
  let lastBeforeTop: { index: number; top: number } | null = null;

  for (const element of elements) {
    const index = Number.parseInt(element.dataset.pageDenseIndex || "", 10);
    if (!Number.isFinite(index)) continue;

    const rect = element.getBoundingClientRect();
    if (rect.bottom <= containerRect.top || rect.top >= containerRect.bottom) {
      continue;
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

  return firstAtOrBelowTop?.index ?? lastBeforeTop?.index ?? null;
}

const PageReadingRenderer = forwardRef<
  PageReadingRendererHandle,
  PageReadingRendererProps
>(function PageReadingRenderer(
  {
    articleId,
    title,
    filename,
    documentRevision,
    imageDeliveryUrls,
    blocks,
    sections,
    initialPageIndex,
    trackerRef,
    onInitialPositionReady,
    previousSection,
    nextSection,
    previousLoadedSection,
    nextLoadedSection,
    onNavigateToSection,
    onLoadPreviousSection,
    onLoadNextSection,
    onImageClick,
  },
  ref,
) {
  const { t, formatter } = useI18n();
  const articleRef = useRef<HTMLElement | null>(null);
  const nextSectionTriggerRef = useRef<HTMLDivElement | null>(null);
  const previousSectionOverscrollRef = useRef(0);
  const previousSectionTriggeredRef = useRef(false);
  const nextSectionIntentUntilRef = useRef(0);
  const nextSectionTriggeredRef = useRef(false);
  const lastTouchYRef = useRef<number | null>(null);
  const restoreActiveRef = useRef(
    Number.isFinite(initialPageIndex) && (initialPageIndex ?? 0) > 0,
  );
  const restoredPositionRef = useRef<string | null>(null);
  const readingSections = useMemo<PageReadingLoadedSection[]>(
    () =>
      sections && sections.length > 0
        ? sections
        : [
            {
              sourceId: articleId,
              title,
              filename,
              blocks,
              documentRevision,
              imageDeliveryUrls,
            },
          ],
    [
      articleId,
      blocks,
      filename,
      sections,
      title,
      documentRevision,
      imageDeliveryUrls,
    ],
  );
  const imageEntries = useMemo<PageImageEntry[]>(() => {
    let globalDenseIndex = 0;
    return readingSections.flatMap((section) => {
      const images = getImageBlocks(section.blocks);
      // This source-proven canvas owns one physical PAGE. Its live text is
      // readable flow, not a guessed absolute-positioned facsimile or extra page.
      const flowBlocks =
        images.length === 1 &&
        images[0].semantic_role === "fixed_layout_background"
          ? section.blocks.filter((block) => block.type !== "image")
          : undefined;
      return images.map((block, sectionDenseIndex) => ({
        section,
        block,
        sectionDenseIndex,
        globalDenseIndex: globalDenseIndex++,
        flowBlocks,
      }));
    });
  }, [readingSections]);
  const imageBlocks = useMemo(
    () => imageEntries.map((entry) => entry.block),
    [imageEntries],
  );
  const totalPages = imageEntries.length;
  const [currentDensePageIndex, setCurrentDensePageIndex] = useState(() =>
    getInitialDensePageIndex(imageBlocks, initialPageIndex),
  );
  const [nextSectionProgress, setNextSectionProgress] = useState(0);
  const [previousSectionProgress, setPreviousSectionProgress] = useState(0);
  const previousSectionSourceId = previousSection?.sourceId;
  const nextSectionSourceId = nextSection?.sourceId;
  const getScrollContainer = useCallback(() => {
    return articleRef.current?.parentElement ?? articleRef.current;
  }, []);
  const publishPageAnchor = useCallback(
    (denseIndex: number) => {
      const block = imageBlocks[denseIndex];
      const entry = imageEntries[denseIndex];
      if (!block || !entry) return;
      trackerRef?.current?.setContentSource?.(
        entry.section.sourceId,
        "epub",
        entry.section.title,
      );
      trackerRef?.current?.setAnchor({
        kind: "page",
        index: getProgressPageIndex(block, entry.sectionDenseIndex),
      });
    },
    [imageBlocks, imageEntries, trackerRef],
  );
  const scrollToDensePage = useCallback(
    (pageIndex: number) => {
      const nextIndex = clampDensePageIndex(pageIndex, totalPages);
      setCurrentDensePageIndex(nextIndex);
      publishPageAnchor(nextIndex);
      const target = articleRef.current?.querySelector<HTMLElement>(
        `[data-page-dense-index="${nextIndex}"]`,
      );
      const imageTarget = target?.querySelector<HTMLElement>(
        "[data-page-image-content]",
      );
      (imageTarget ?? target)?.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
    },
    [publishPageAnchor, totalPages],
  );
  const publishTopPageAnchor = useCallback(() => {
    if (restoreActiveRef.current) {
      return;
    }
    const denseIndex = getTopDensePageIndexFromContainer(getScrollContainer());
    if (denseIndex !== null) {
      setCurrentDensePageIndex(denseIndex);
      publishPageAnchor(denseIndex);
    }
  }, [getScrollContainer, publishPageAnchor]);

  useImperativeHandle(
    ref,
    () => ({
      jumpToPage: scrollToDensePage,
    }),
    [scrollToDensePage],
  );

  useEffect(() => {
    setCurrentDensePageIndex(
      getInitialDensePageIndex(imageBlocks, initialPageIndex),
    );
  }, [articleId, initialPageIndex]);

  useEffect(() => {
    previousSectionTriggeredRef.current = false;
    previousSectionOverscrollRef.current = 0;
    setPreviousSectionProgress(0);
  }, [articleId, previousSectionSourceId]);

  useEffect(() => {
    nextSectionTriggeredRef.current = false;
    nextSectionIntentUntilRef.current = 0;
    setNextSectionProgress(0);
  }, [articleId, nextSectionSourceId]);

  useEffect(() => {
    const activeEntry = imageEntries[currentDensePageIndex];
    const adjacentUrls = getAdjacentPageAssetUrls(
      activeEntry?.section.sourceId ?? articleId,
      activeEntry?.section.blocks ?? blocks,
      activeEntry?.sectionDenseIndex ?? currentDensePageIndex,
      {
        previousSection: previousLoadedSection,
        documentRevision:
          activeEntry?.section.documentRevision ?? documentRevision,
        nextSection: nextLoadedSection,
        imageDeliveryUrls:
          activeEntry?.section.imageDeliveryUrls ?? imageDeliveryUrls,
      },
    );
    // Negotiated originals are read only by mounted, visibility-admitted owners.
    const preloadedImages = adjacentUrls
      .filter((url) => !isOriginalImageDeliverySource(url))
      .map((url) => {
        const image = new Image();
        image.src = url;
        return image;
      });
    return () => {
      preloadedImages.forEach((image) => {
        image.src = "";
      });
    };
  }, [
    articleId,
    blocks,
    currentDensePageIndex,
    imageEntries,
    documentRevision,
    imageDeliveryUrls,
    nextLoadedSection,
    previousLoadedSection,
  ]);

  useEffect(() => {
    const container = getScrollContainer();
    if (!container || !trackerRef?.current) return;

    publishTopPageAnchor();
    container.addEventListener("scroll", publishTopPageAnchor, {
      passive: true,
    });
    return () => container.removeEventListener("scroll", publishTopPageAnchor);
  }, [getScrollContainer, publishTopPageAnchor, trackerRef]);

  useEffect(() => {
    if (!Number.isFinite(initialPageIndex) || (initialPageIndex ?? 0) <= 0) {
      return;
    }
    const restorationKey = JSON.stringify([
      articleId,
      documentRevision,
      initialPageIndex,
    ]);
    if (restoredPositionRef.current === restorationKey) return;

    trackerRef?.current?.setProgressSuppressed(true);
    restoreActiveRef.current = true;
    let cancelled = false;
    const frame = window.requestAnimationFrame(() => {
      const targetDenseIndex = getInitialDensePageIndex(
        imageBlocks,
        initialPageIndex,
      );
      const target = articleRef.current?.querySelector<HTMLElement>(
        `[data-page-dense-index="${targetDenseIndex}"]`,
      );
      const imageTarget = target?.querySelector<HTMLElement>(
        "[data-page-image-content]",
      );
      (imageTarget ?? target)?.scrollIntoView({
        behavior: "auto",
        block: "center",
      });
    });
    const cleanupRestore = scheduleRestoreSuppressionRelease(
      trackerRef,
      undefined,
      180,
      () => {
        restoreActiveRef.current = false;
        if (!cancelled) {
          restoredPositionRef.current = restorationKey;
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
    documentRevision,
    imageBlocks,
    initialPageIndex,
    onInitialPositionReady,
    trackerRef,
  ]);

  useEffect(() => {
    if (
      !previousSectionSourceId ||
      (!onLoadPreviousSection && !onNavigateToSection)
    ) {
      setPreviousSectionProgress(0);
      return;
    }

    const container = getScrollContainer();
    if (!container) {
      return;
    }

    const triggerDistance = 120;
    const resetProgress = () => {
      previousSectionOverscrollRef.current = 0;
      setPreviousSectionProgress(0);
    };
    const addOverscroll = (distance: number) => {
      if (container.scrollTop > 2 || previousSectionTriggeredRef.current) {
        if (container.scrollTop > 8) {
          resetProgress();
        }
        return;
      }
      previousSectionOverscrollRef.current = Math.min(
        triggerDistance,
        previousSectionOverscrollRef.current + Math.max(distance, 0),
      );
      const rawProgress =
        previousSectionOverscrollRef.current / triggerDistance;
      setPreviousSectionProgress(1 - Math.pow(1 - rawProgress, 3));
      if (rawProgress >= 1) {
        previousSectionTriggeredRef.current = true;
        if (onLoadPreviousSection) {
          void onLoadPreviousSection();
        } else {
          onNavigateToSection?.(previousSectionSourceId);
        }
      }
    };
    const handleScroll = () => {
      if (container.scrollTop > 8) {
        resetProgress();
      }
    };
    const handleWheel = (event: WheelEvent) => {
      if (event.deltaY < 0) {
        addOverscroll(Math.abs(event.deltaY));
      }
    };
    const handleTouchStart = (event: TouchEvent) => {
      lastTouchYRef.current = event.touches[0]?.clientY ?? null;
    };
    const handleTouchMove = (event: TouchEvent) => {
      const nextY = event.touches[0]?.clientY;
      const lastY = lastTouchYRef.current;
      if (
        typeof nextY === "number" &&
        typeof lastY === "number" &&
        nextY - lastY > 0
      ) {
        addOverscroll(nextY - lastY);
      }
      lastTouchYRef.current = nextY ?? null;
    };

    container.addEventListener("scroll", handleScroll, { passive: true });
    container.addEventListener("wheel", handleWheel, { passive: true });
    container.addEventListener("touchstart", handleTouchStart, {
      passive: true,
    });
    container.addEventListener("touchmove", handleTouchMove, { passive: true });
    return () => {
      container.removeEventListener("scroll", handleScroll);
      container.removeEventListener("wheel", handleWheel);
      container.removeEventListener("touchstart", handleTouchStart);
      container.removeEventListener("touchmove", handleTouchMove);
    };
  }, [
    getScrollContainer,
    onLoadPreviousSection,
    onNavigateToSection,
    previousSectionSourceId,
  ]);

  useEffect(() => {
    if (!nextSectionSourceId || (!onLoadNextSection && !onNavigateToSection)) {
      setNextSectionProgress(0);
      return;
    }

    const container = getScrollContainer();
    const trigger = nextSectionTriggerRef.current;
    if (!container || !trigger) {
      return;
    }

    const triggerDistance = 220;
    const markForwardIntent = () => {
      nextSectionIntentUntilRef.current = Date.now() + 700;
    };
    const updateProgress = () => {
      const containerRect = container.getBoundingClientRect();
      const triggerRect = trigger.getBoundingClientRect();
      const rawProgress = Math.max(
        0,
        Math.min(1, (containerRect.bottom - triggerRect.top) / triggerDistance),
      );
      const easedProgress = 1 - Math.pow(1 - rawProgress, 3);
      setNextSectionProgress(easedProgress);

      if (
        rawProgress >= 1 &&
        !nextSectionTriggeredRef.current &&
        Date.now() < nextSectionIntentUntilRef.current
      ) {
        nextSectionTriggeredRef.current = true;
        if (onLoadNextSection) {
          void onLoadNextSection();
        } else {
          onNavigateToSection?.(nextSectionSourceId);
        }
      }
    };
    const handleWheel = (event: WheelEvent) => {
      if (event.deltaY > 0) {
        markForwardIntent();
        // At the scroll limit a real wheel need not emit another scroll event.
        // Evaluate the already-visible resistance zone on the intent itself.
        updateProgress();
      }
    };
    const handleTouchStart = (event: TouchEvent) => {
      lastTouchYRef.current = event.touches[0]?.clientY ?? null;
    };
    const handleTouchMove = (event: TouchEvent) => {
      const nextY = event.touches[0]?.clientY;
      const lastY = lastTouchYRef.current;
      if (
        typeof nextY === "number" &&
        typeof lastY === "number" &&
        lastY - nextY > 0
      ) {
        markForwardIntent();
        updateProgress();
      }
      lastTouchYRef.current = nextY ?? null;
    };

    updateProgress();
    container.addEventListener("scroll", updateProgress, { passive: true });
    container.addEventListener("wheel", handleWheel, { passive: true });
    container.addEventListener("touchstart", handleTouchStart, {
      passive: true,
    });
    container.addEventListener("touchmove", handleTouchMove, { passive: true });

    return () => {
      container.removeEventListener("scroll", updateProgress);
      container.removeEventListener("wheel", handleWheel);
      container.removeEventListener("touchstart", handleTouchStart);
      container.removeEventListener("touchmove", handleTouchMove);
    };
  }, [
    getScrollContainer,
    nextSectionSourceId,
    onLoadNextSection,
    onNavigateToSection,
  ]);

  const nextSectionProgressPercent = `${Math.round(nextSectionProgress * 100)}%`;
  const previousSectionProgressPercent = `${Math.round(previousSectionProgress * 100)}%`;
  const nextSectionLift = Math.round(nextSectionProgress * -12);

  return (
    <article
      ref={articleRef}
      data-testid="page-reading-renderer"
      className="mx-auto flex w-full max-w-5xl flex-col px-3 py-3 sm:px-6 md:px-10 md:py-5"
    >
      {imageEntries.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border bg-surface-card/60 px-6 py-16 text-center text-sm text-text-muted">
          {t("reading:pageReader.empty")}
        </div>
      ) : (
        <>
          {previousSection && (
            <section
              data-testid="page-reading-previous-continuation"
              aria-label={t("reading:pageReader.pullPrevious")}
              className="mx-auto mb-8 w-full max-w-4xl rounded-3xl border border-dashed border-border/70 bg-surface-card/75 px-4 py-5 text-center"
            >
              <div className="text-[10px] font-bold uppercase tracking-[0.22em] text-text-muted">
                {t("reading:pageReader.previousSection")}
              </div>
              <button
                type="button"
                onClick={() => {
                  if (onLoadPreviousSection) {
                    void onLoadPreviousSection();
                    return;
                  }
                  onNavigateToSection?.(previousSection.sourceId);
                }}
                className="mt-2 text-sm font-semibold text-text-primary transition hover:text-action-primary-bg"
              >
                {previousSection.title}
              </button>
              <div className="mt-4 h-1 overflow-hidden rounded-full bg-surface-raised ring-1 ring-border/70">
                <div
                  className="h-full rounded-full bg-text-muted transition-[width] duration-150 ease-out"
                  style={{ width: previousSectionProgressPercent }}
                />
              </div>
            </section>
          )}

          {readingSections.map((section) => {
            const sectionEntries = imageEntries.filter(
              (entry) => entry.section.sourceId === section.sourceId,
            );
            const sourceLabel = getReaderSourceLabel(section.filename);
            if (sectionEntries.length === 0) {
              return null;
            }

            return (
              <section
                key={section.sourceId}
                data-page-section-id={section.sourceId}
                className="contents"
              >
                <header className="mx-auto mb-5 w-full max-w-4xl rounded-2xl border border-border/70 bg-surface-card/75 px-4 py-4 shadow-sm backdrop-blur-sm md:px-6">
                  <div className="mb-3 flex flex-wrap items-center gap-3">
                    <span className="rounded bg-action-primary-bg/20 px-2 py-0.5 text-[10px] font-bold uppercase tracking-widest text-action-primary-bg ring-1 ring-action-primary-bg/30">
                      {t("reading:imagePages")}
                    </span>
                    {sourceLabel && (
                      <span className="text-[10px] font-mono uppercase tracking-wider text-text-muted">
                        {sourceLabel}
                      </span>
                    )}
                  </div>
                  <h1 className="font-serif text-2xl leading-snug text-text-primary md:text-3xl">
                    {section.title}
                  </h1>
                </header>

                <div className="mb-8 flex flex-col gap-6 md:gap-8">
                  {sectionEntries.map((entry) => {
                    const block = entry.block;
                    const src = buildContentImageUrl(
                      section.sourceId,
                      block.image_path || "",
                      {
                        kind: "epub",
                        documentRevision: section.documentRevision,
                        imageDeliveryUrls: section.imageDeliveryUrls,
                      },
                    );
                    const pageIndex =
                      block.page_index ?? entry.sectionDenseIndex;
                    return (
                      <figure
                        key={
                          block.block_id ||
                          block.anchor_id ||
                          `${section.sourceId}-${block.image_path}-${entry.sectionDenseIndex}`
                        }
                        data-page-index={pageIndex}
                        data-page-dense-index={entry.globalDenseIndex}
                        data-page-section-id={section.sourceId}
                        data-block-id={block.block_id}
                        data-anchor-id={block.anchor_id}
                        className="mx-auto w-full max-w-4xl rounded-2xl border border-border/70 bg-surface-card/85 p-2 shadow-[0_20px_80px_-50px_rgb(var(--color-action-primary-bg-rgb)/0.5)] md:p-3"
                      >
                        <div
                          data-page-image-content={
                            entry.flowBlocks?.length ? "" : undefined
                          }
                        >
                          <RecoverablePageImage
                            src={src}
                            alt={
                              block.alt ||
                              t("reading:pageReader.pageAlt", {
                                page: formatter.formatNumber(pageIndex + 1),
                              })
                            }
                            pageIndex={pageIndex}
                            aspectRatio={getImageAspectRatio(block)}
                            eager={entry.globalDenseIndex < 2}
                            caption={block.caption}
                            onOpen={onImageClick}
                          />
                        </div>
                        {(block.caption || block.page_index !== undefined) && (
                          <figcaption className="flex flex-wrap items-center justify-between gap-2 px-2 py-2 text-[10px] font-mono uppercase tracking-wider text-text-muted">
                            <span>
                              {t("reading:pageReader.pageLabel", {
                                page: formatter.formatNumber(pageIndex + 1),
                              })}
                            </span>
                            {block.caption && <span>{block.caption}</span>}
                          </figcaption>
                        )}
                        {Boolean(entry.flowBlocks?.length) && (
                          <ReadingWordWiseContext.Provider value={null}>
                            <div
                              data-testid="page-reading-flow"
                              className="px-3 py-4 font-serif text-lg leading-8 text-text-primary md:px-6"
                              dir="ltr"
                            >
                              {pageFlowRenderer.render({
                                bundle: {
                                  id: section.sourceId,
                                  source_type: "epub",
                                  title: section.title,
                                  blocks: entry.flowBlocks || [],
                                },
                                visibleCount: entry.flowBlocks?.reduce(
                                  (count, flow) =>
                                    count + (flow.sentences?.length || 0),
                                  0,
                                ),
                                showHighlights: false,
                                interactiveLookupScope: "highlighted",
                              })}
                            </div>
                          </ReadingWordWiseContext.Provider>
                        )}
                      </figure>
                    );
                  })}
                </div>
              </section>
            );
          })}

          {nextSection && (
            <section
              ref={nextSectionTriggerRef}
              data-testid="page-reading-continuation"
              aria-label={t("reading:pageReader.scrollNext")}
              className="mx-auto mt-8 flex min-h-56 w-full max-w-4xl items-center justify-center rounded-3xl border border-dashed border-action-primary-bg/35 bg-action-primary-bg/10 px-4 py-10 text-center"
            >
              <div
                className="w-full max-w-xl transition-transform duration-150 ease-out"
                style={{ transform: `translateY(${nextSectionLift}px)` }}
              >
                <div className="text-[10px] font-bold uppercase tracking-[0.24em] text-action-primary-bg">
                  {t("reading:pageReader.keepScrolling")}
                </div>
                <div className="mt-2 text-lg font-semibold text-text-primary">
                  {nextSection.title}
                </div>
                <div className="mt-3 text-xs text-text-muted">
                  {t("reading:pageReader.continueHint")}
                </div>
                <div className="mt-5 h-1.5 overflow-hidden rounded-full bg-surface-raised ring-1 ring-border/70">
                  <div
                    className="h-full rounded-full bg-action-primary-bg transition-[width] duration-150 ease-out"
                    style={{ width: nextSectionProgressPercent }}
                  />
                </div>
              </div>
            </section>
          )}
        </>
      )}
    </article>
  );
});

export default PageReadingRenderer;
