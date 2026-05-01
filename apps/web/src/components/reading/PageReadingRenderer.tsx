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

import type { ContentBlock, ReadingTrackerRef } from "../content/types";
import { buildContentAssetUrl } from "../../utils/mediaUrl";
import { scheduleRestoreSuppressionRelease } from "./restoreSuppression";

interface PageReadingRendererProps {
  articleId: string;
  title: string;
  filename?: string;
  blocks: ContentBlock[];
  initialPageIndex?: number;
  trackerRef?: RefObject<ReadingTrackerRef | null>;
  previousSection?: PageReadingSectionLink | null;
  nextSection?: PageReadingSectionLink | null;
  onNavigateToSection?: (sourceId: string) => void;
  onImageClick: (src: string, alt?: string, caption?: string) => void;
}

interface PageReadingSectionLink {
  title: string;
  sourceId: string;
}

export interface PageReadingRendererHandle {
  jumpToPage: (pageIndex: number) => void;
}

function getImageAspectRatio(block: ContentBlock): CSSProperties | undefined {
  const width = Number(block.image_width ?? 0);
  const height = Number(block.image_height ?? 0);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return undefined;
  }
  return { aspectRatio: width / height };
}

function getImageBlocks(blocks: ContentBlock[]): ContentBlock[] {
  return blocks.filter((block) => block.type === "image" && Boolean(block.image_path));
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
    (block, denseIndex) => getProgressPageIndex(block, denseIndex) === targetIndex,
  );
  return explicitIndex >= 0
    ? explicitIndex
    : clampDensePageIndex(targetIndex, imageBlocks.length);
}

export function getAdjacentPageAssetUrls(
  articleId: string,
  blocks: ContentBlock[],
  densePageIndex: number,
): string[] {
  const imageBlocks = getImageBlocks(blocks);
  return [densePageIndex - 1, densePageIndex + 1]
    .filter((index) => index >= 0 && index < imageBlocks.length)
    .map((index) => imageBlocks[index]?.image_path || "")
    .filter((path) => path.length > 0)
    .map((path) => buildContentAssetUrl(articleId, path));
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

function getTopDensePageIndexFromContainer(container: HTMLElement | null): number | null {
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
    blocks,
    initialPageIndex,
    trackerRef,
    previousSection,
    nextSection,
    onNavigateToSection,
    onImageClick,
  },
  ref,
) {
  const articleRef = useRef<HTMLElement | null>(null);
  const restoreActiveRef = useRef(
    Number.isFinite(initialPageIndex) && (initialPageIndex ?? 0) > 0,
  );
  const imageBlocks = useMemo(() => getImageBlocks(blocks), [blocks]);
  const totalPages = imageBlocks.length;
  const [currentDensePageIndex, setCurrentDensePageIndex] = useState(() =>
    getInitialDensePageIndex(imageBlocks, initialPageIndex),
  );
  const getScrollContainer = useCallback(() => {
    return articleRef.current?.parentElement ?? articleRef.current;
  }, []);
  const publishPageAnchor = useCallback(
    (denseIndex: number) => {
      const block = imageBlocks[denseIndex];
      if (!block) return;
      trackerRef?.current?.setAnchor({
        kind: "page",
        index: getProgressPageIndex(block, denseIndex),
      });
    },
    [imageBlocks, trackerRef],
  );
  const scrollToDensePage = useCallback(
    (pageIndex: number) => {
      const nextIndex = clampDensePageIndex(pageIndex, totalPages);
      setCurrentDensePageIndex(nextIndex);
      publishPageAnchor(nextIndex);
      const target = articleRef.current?.querySelector<HTMLElement>(
        `[data-page-dense-index="${nextIndex}"]`,
      );
      target?.scrollIntoView({ behavior: "smooth", block: "center" });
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
    setCurrentDensePageIndex(getInitialDensePageIndex(imageBlocks, initialPageIndex));
  }, [articleId, imageBlocks, initialPageIndex]);

  useEffect(() => {
    const adjacentUrls = getAdjacentPageAssetUrls(
      articleId,
      blocks,
      currentDensePageIndex,
    );
    const preloadedImages = adjacentUrls.map((url) => {
      const image = new Image();
      image.src = url;
      return image;
    });
    return () => {
      preloadedImages.forEach((image) => {
        image.src = "";
      });
    };
  }, [articleId, blocks, currentDensePageIndex]);

  useEffect(() => {
    const container = getScrollContainer();
    if (!container || !trackerRef?.current) return;

    publishTopPageAnchor();
    container.addEventListener("scroll", publishTopPageAnchor, { passive: true });
    return () => container.removeEventListener("scroll", publishTopPageAnchor);
  }, [getScrollContainer, publishTopPageAnchor, trackerRef]);

  useEffect(() => {
    if (!Number.isFinite(initialPageIndex) || (initialPageIndex ?? 0) <= 0) {
      return;
    }

    trackerRef?.current?.setProgressSuppressed(true);
    restoreActiveRef.current = true;
    const frame = window.requestAnimationFrame(() => {
      const targetDenseIndex = getInitialDensePageIndex(imageBlocks, initialPageIndex);
      const target = articleRef.current?.querySelector<HTMLElement>(
        `[data-page-dense-index="${targetDenseIndex}"]`,
      );
      target?.scrollIntoView({ behavior: "auto", block: "center" });
    });
    const cleanupRestore = scheduleRestoreSuppressionRelease(
      trackerRef,
      undefined,
      180,
      () => {
        restoreActiveRef.current = false;
      },
    );

    return () => {
      window.cancelAnimationFrame(frame);
      cleanupRestore();
    };
  }, [imageBlocks, initialPageIndex, trackerRef]);

  return (
    <article
      ref={articleRef}
      data-testid="page-reading-renderer"
      className="mx-auto flex w-full max-w-5xl flex-col px-3 py-3 sm:px-6 md:px-10 md:py-5"
    >
      <header className="mx-auto mb-5 w-full max-w-4xl rounded-2xl border border-border/70 bg-bg-surface/75 px-4 py-4 shadow-sm backdrop-blur-sm md:px-6">
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <span className="rounded bg-accent-primary/20 px-2 py-0.5 text-[10px] font-bold uppercase tracking-widest text-accent-primary ring-1 ring-accent-primary/30">
            Image pages
          </span>
          {filename && (
            <span className="text-[10px] font-mono uppercase tracking-wider text-text-muted">
              {filename.split(".").slice(0, 2).join(" ")}
            </span>
          )}
        </div>
        <h1 className="font-serif text-2xl leading-snug text-text-primary md:text-3xl">
          {title}
        </h1>
      </header>

      {imageBlocks.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border bg-bg-surface/60 px-6 py-16 text-center text-sm text-text-muted">
          No image pages available.
        </div>
      ) : (
        <>
          <div className="flex flex-col gap-6 md:gap-8">
            {imageBlocks.map((block, index) => {
              const src = buildContentAssetUrl(articleId, block.image_path || "");
              const pageIndex = block.page_index ?? index;
              return (
                <figure
                  key={block.block_id || block.anchor_id || `${block.image_path}-${index}`}
                  data-page-index={pageIndex}
                  data-page-dense-index={index}
                  data-block-id={block.block_id}
                  data-anchor-id={block.anchor_id}
                  className="mx-auto w-full max-w-4xl rounded-2xl border border-border/70 bg-bg-surface/85 p-2 shadow-[0_20px_80px_-50px_rgb(var(--color-accent-primary-rgb)/0.5)] md:p-3"
                >
                  <button
                    type="button"
                    className="block w-full overflow-hidden rounded-xl bg-bg-base text-left"
                    onClick={() => onImageClick(src, block.alt, block.caption)}
                    aria-label={`Open page ${pageIndex + 1}`}
                  >
                    <img
                      src={src}
                      alt={block.alt || `Page ${pageIndex + 1}`}
                      className="mx-auto h-auto max-h-[calc(100dvh-10rem)] w-full object-contain"
                      style={getImageAspectRatio(block)}
                      loading={index < 2 ? "eager" : "lazy"}
                    />
                  </button>
                  {(block.caption || block.page_index !== undefined) && (
                    <figcaption className="flex flex-wrap items-center justify-between gap-2 px-2 py-2 text-[10px] font-mono uppercase tracking-wider text-text-muted">
                      <span>Page {pageIndex + 1}</span>
                      {block.caption && <span>{block.caption}</span>}
                    </figcaption>
                  )}
                </figure>
              );
            })}
          </div>

          {(previousSection || nextSection) && (
            <nav
              data-testid="page-reading-continuation"
              aria-label="Adjacent sections"
              className="mt-8 grid gap-3 md:grid-cols-2"
            >
              {previousSection && (
                <button
                  type="button"
                  onClick={() => onNavigateToSection?.(previousSection.sourceId)}
                  className="rounded-2xl border border-border/70 bg-bg-surface/80 px-4 py-4 text-left transition hover:border-accent-primary/50 hover:bg-bg-elevated"
                >
                  <span className="text-[10px] font-bold uppercase tracking-[0.22em] text-text-muted">
                    Previous section
                  </span>
                  <span className="mt-1 block text-sm font-semibold text-text-primary">
                    {previousSection.title}
                  </span>
                </button>
              )}
              {nextSection && (
                <button
                  type="button"
                  onClick={() => onNavigateToSection?.(nextSection.sourceId)}
                  className="rounded-2xl border border-accent-primary/40 bg-accent-primary/12 px-4 py-4 text-left transition hover:border-accent-primary hover:bg-accent-primary/18 md:col-start-2"
                >
                  <span className="text-[10px] font-bold uppercase tracking-[0.22em] text-accent-primary">
                    Continue to next section
                  </span>
                  <span className="mt-1 block text-base font-semibold text-text-primary">
                    {nextSection.title}
                  </span>
                </button>
              )}
            </nav>
          )}
        </>
      )}
    </article>
  );
});

export default PageReadingRenderer;
