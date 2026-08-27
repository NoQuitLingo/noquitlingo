import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Check,
  Highlighter,
  Loader2,
  ScanText,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useParams } from "react-router-dom";
import { visualActivity } from "@lumoralingo/shared/current-activity";

import { applyMobilePdfAuthToken } from "../../api/auth";
import {
  getPdfBundle,
  getPdfProgress,
  putPdfProgress,
  type PdfBundle,
  type PdfTextPage,
} from "../../api/pdf";
import type { ContentOcrRegion } from "../../api/comic";
import {
  createContentAnnotation,
  deleteContentAnnotation,
  getContentAnnotations,
  type ContentAnnotation,
  type ContentAnnotationColor,
} from "../../api/contentAnnotations";
import {
  destroyPdfDocument,
  installPdfJsCompatibilityPolyfills,
  loadPdfDocument,
} from "./pdfDocumentLoader";
import {
  PDF_HIGHLIGHT_COLORS,
  getPdfHighlightSwatch,
} from "./pdfHighlightColors";
import {
  detectPdfRuntimeCapabilities,
  isMobilePdfDiagnosticsEnabled,
} from "./pdfRuntimeCapabilities";
import {
  PdfJsPage,
  type PdfDocumentProxyLike,
  type PdfSavedHighlight,
  type PdfSavedHighlightClick,
  type PdfTextSelection,
} from "./PdfJsPage";
import {
  parseNativeToPdfReaderMessage,
  postPdfReaderMessage,
  type NativeToPdfReaderMessage,
} from "./mobilePdfBridge";
import { PdfOcrTextLayer } from "./PdfOcrTextLayer";
import { classifyPdfReaderError } from "./pdfReaderErrors";
import { normalizePdfPages, type PdfPage } from "./pdfReaderState";
import { usePdfPageOcr } from "./usePdfPageOcr";
import { pdfActivity } from "@lumoralingo/shared/current-activity";
import { useDetailedActivitySource } from "../../currentActivity/useDetailedActivitySource";

const PAGE_RENDER_BUFFER = 1;
const FALLBACK_PAGE_HEIGHT = 900;
const MOBILE_PDF_TOKEN_TTL_SECONDS = 60 * 60;

const clampPageIndex = (value: number, pageCount: number) => {
  if (pageCount <= 0) return 0;
  return Math.min(Math.max(0, value), pageCount - 1);
};

const getPageSize = (
  pageIndex: number,
  pageSizes: Map<number, { width: number; height: number }>,
  pages: PdfPage[],
) => {
  const measured = pageSizes.get(pageIndex);
  if (measured) return measured;
  const page = pages.find((item) => item.index === pageIndex);
  if (page?.width && page.height)
    return { width: page.width, height: page.height };
  return null;
};

const clearDomSelection = () => {
  if (typeof window.getSelection !== "function") return;
  const selection = window.getSelection();
  selection?.removeAllRanges();
  (selection as (Selection & { empty?: () => void }) | null)?.empty?.();
};

export default function MobilePdfReaderView() {
  const { itemId } = useParams<{ itemId: string }>();
  const sourceId = itemId ? `pdf:${itemId}:0` : null;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pageElementsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const progressSaveRef = useRef<number | null>(null);
  const initialRestoreIndexRef = useRef<number | null>(null);
  const initialRestoreScrolledRef = useRef(false);
  const currentSourceIdRef = useRef<string | null>(sourceId);
  const documentRevisionRef = useRef<string | null>(null);
  const sourceGenerationRef = useRef(0);
  const inFlightTextLayerWindowsRef = useRef<Set<string>>(new Set());
  const checkedTextLayerPagesRef = useRef<Set<number>>(new Set());
  const [bundle, setBundle] = useState<PdfBundle | null>(null);
  const [pdfDocument, setPdfDocument] = useState<
    (PdfDocumentProxyLike & { numPages?: number }) | null
  >(null);
  const [pageIndex, setPageIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [annotations, setAnnotations] = useState<ContentAnnotation[]>([]);
  const [textLayerPages, setTextLayerPages] = useState<PdfTextPage[]>([]);
  const [textSelection, setTextSelection] = useState<PdfTextSelection | null>(
    null,
  );
  const [highlightSelection, setHighlightSelection] =
    useState<PdfSavedHighlightClick | null>(null);
  const [highlightsOpen, setHighlightsOpen] = useState(false);
  const [pendingDeleteHighlightId, setPendingDeleteHighlightId] = useState<
    number | null
  >(null);
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const [authRetryGeneration, setAuthRetryGeneration] = useState(0);
  const [renderedPageIndexes, setRenderedPageIndexes] = useState<Set<number>>(
    () => new Set(),
  );
  const [viewportWidth, setViewportWidth] = useState(0);
  const pageSizes = useMemo(
    () => new Map<number, { width: number; height: number }>(),
    [],
  );
  const emptyStudyWords = useMemo(() => new Set<string>(), []);
  const runtimeCapabilities = useMemo(() => {
    installPdfJsCompatibilityPolyfills();
    return detectPdfRuntimeCapabilities();
  }, []);
  const isReadOnlyMode = !runtimeCapabilities.learningModeSupported;
  const readerMode = isReadOnlyMode ? "read-only" : "learning";

  const activeBundle = bundle?.id === sourceId ? bundle : null;
  const activeDocumentRevision =
    activeBundle?.metadata?.document_revision ?? null;
  useLayoutEffect(() => {
    documentRevisionRef.current = activeDocumentRevision;
  }, [activeDocumentRevision]);
  const hasStaleBundle = Boolean(bundle && !activeBundle);
  const pages = useMemo(
    () => (activeBundle ? normalizePdfPages(activeBundle) : []),
    [activeBundle],
  );
  const pageCount = activeBundle
    ? pages.length ||
      pdfDocument?.numPages ||
      activeBundle.metadata?.page_count ||
      0
    : 0;
  const currentOcrPageIndex = clampPageIndex(pageIndex, pageCount);
  const ocrCapability = activeBundle?.metadata?.capabilities?.ocr;
  const scrollPageIndexes = useMemo(
    () => Array.from({ length: pageCount }, (_, index) => index),
    [pageCount],
  );
  const mountedPageIndexes = useMemo(() => {
    if (typeof IntersectionObserver === "undefined")
      return new Set(scrollPageIndexes);
    const current = clampPageIndex(pageIndex, pageCount);
    return new Set(
      scrollPageIndexes.filter(
        (index) => Math.abs(index - current) <= PAGE_RENDER_BUFFER,
      ),
    );
  }, [pageCount, pageIndex, scrollPageIndexes]);
  const basePageWidth =
    getPageSize(clampPageIndex(pageIndex, pageCount), pageSizes, pages)
      ?.width ??
    pageSizes.values().next().value?.width ??
    pages[0]?.width ??
    null;
  const scale = useMemo(() => {
    if (!viewportWidth || !basePageWidth) return 1;
    return Math.min(Math.max((viewportWidth - 24) / basePageWidth, 0.35), 1.5);
  }, [basePageWidth, viewportWidth]);

  const reportPdfReaderError = useCallback(
    (
      nextError: unknown,
      options: {
        operation: Parameters<typeof classifyPdfReaderError>[1]["operation"];
        fallbackMessage: string;
        fatal: boolean;
      },
    ) => {
      const details = classifyPdfReaderError(nextError, options);
      if (sourceId) {
        postPdfReaderMessage({
          type: "PDF_ERROR",
          sourceId,
          ...details,
        });
      }
      return details;
    },
    [sourceId],
  );

  const {
    data: {
      available: isOcrFeatureAvailable,
      result: ocrResult,
      status: ocrStatus,
      statusLabel: ocrStatusLabel,
    },
    actions: { scanCurrentPage },
  } = usePdfPageOcr({
    sourceId,
    documentRevision: activeDocumentRevision,
    pageIndex: currentOcrPageIndex,
    pageCount,
    resourceGeneration: authRetryGeneration,
    capability: ocrCapability,
    reportError: reportPdfReaderError,
  });

  const savedHighlights = useMemo<PdfSavedHighlight[]>(() => {
    return annotations
      .filter((annotation) => annotation.annotation_type === "highlight")
      .map((annotation) => ({
        id: annotation.id,
        text: annotation.text,
        color: annotation.color,
        pageIndex: annotation.page_index,
        rects: annotation.rects,
        coordinateSpace: annotation.coordinate_space,
        pageBox: annotation.page_box,
        pageX: annotation.page_x,
        pageY: annotation.page_y,
        pageWidth: annotation.page_width,
        pageHeight: annotation.page_height,
        pageUserUnit: annotation.page_user_unit,
        pageRotation: annotation.page_rotation,
        pdfQuadPoints: annotation.pdf_quad_points,
      }));
  }, [annotations]);
  const savedHighlightsByPage = useMemo(() => {
    const groups = new Map<number, PdfSavedHighlight[]>();
    savedHighlights.forEach((highlight) => {
      const pageHighlights = groups.get(highlight.pageIndex) ?? [];
      pageHighlights.push(highlight);
      groups.set(highlight.pageIndex, pageHighlights);
    });
    return Array.from(groups.entries()).sort(([a], [b]) => a - b);
  }, [savedHighlights]);
  const textPagesByIndex = useMemo(() => {
    return new Map(textLayerPages.map((page) => [page.page_index, page]));
  }, [textLayerPages]);
  const getRenderedPageHeight = useCallback(
    (index: number) => {
      const pageSize = getPageSize(index, pageSizes, pages);
      if (pageSize?.height) return pageSize.height * scale;
      return FALLBACK_PAGE_HEIGHT * scale;
    },
    [pageSizes, pages, scale],
  );

  useEffect(() => {
    currentSourceIdRef.current = sourceId;
  }, [sourceId]);

  useLayoutEffect(() => {
    const measure = () => {
      const width =
        scrollRef.current?.getBoundingClientRect().width ?? window.innerWidth;
      if (Number.isFinite(width) && width > 0) setViewportWidth(width);
    };
    measure();
    const element = scrollRef.current;
    if (!element || typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!sourceId) {
      setError("Missing PDF item.");
      setLoading(false);
      return;
    }

    let cancelled = false;
    sourceGenerationRef.current += 1;
    const loadGeneration = sourceGenerationRef.current;
    setLoading(true);
    setError(null);
    setBundle(null);
    setPdfDocument(null);
    setTextLayerPages([]);
    setAnnotations([]);
    setTextSelection(null);
    setHighlightSelection(null);
    setHighlightsOpen(false);
    setPendingDeleteHighlightId(null);
    setSelectionError(null);
    setRenderedPageIndexes(new Set());
    inFlightTextLayerWindowsRef.current.clear();
    checkedTextLayerPagesRef.current.clear();
    clearDomSelection();
    initialRestoreIndexRef.current = null;
    initialRestoreScrolledRef.current = false;
    getPdfBundle(sourceId)
      .then((nextBundle) =>
        Promise.all([
          Promise.resolve(nextBundle),
          getPdfProgress(
            sourceId,
            nextBundle.metadata?.document_revision,
          ).catch(() => null),
          getContentAnnotations(
            "pdf",
            sourceId,
            nextBundle.metadata?.document_revision,
          ).catch((annotationError) => {
            if (cancelled || sourceGenerationRef.current !== loadGeneration)
              return { items: [] };
            reportPdfReaderError(annotationError, {
              operation: "annotations",
              fallbackMessage: "Failed to load highlights.",
              fatal: false,
            });
            return { items: [] };
          }),
        ]),
      )
      .then(([nextBundle, progress, nextAnnotations]) => {
        if (cancelled) return;
        const nextPages = normalizePdfPages(nextBundle);
        const progressIndex =
          progress?.anchor?.kind === "page" ? progress.anchor.index : 0;
        const clampedProgressIndex = clampPageIndex(
          progressIndex,
          nextPages.length || nextBundle.metadata?.page_count || 0,
        );
        initialRestoreIndexRef.current =
          clampedProgressIndex > 0 ? clampedProgressIndex : null;
        initialRestoreScrolledRef.current = clampedProgressIndex === 0;
        setBundle(nextBundle);
        setTextLayerPages(nextBundle.metadata?.text_layer?.pages || []);
        setAnnotations(nextAnnotations.items || []);
        setPageIndex(clampedProgressIndex);
      })
      .catch((nextError) => {
        if (cancelled) return;
        const details = reportPdfReaderError(nextError, {
          operation: "bundle",
          fallbackMessage: "Failed to load PDF.",
          fatal: true,
        });
        setError(details.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [authRetryGeneration, reportPdfReaderError, sourceId]);

  useEffect(() => {
    if (!sourceId || pageCount <= 0) return;
    const current = clampPageIndex(pageIndex, pageCount);
    const requestGeneration = sourceGenerationRef.current;
    const minPage = Math.max(0, current - PAGE_RENDER_BUFFER);
    const maxPage = Math.min(pageCount - 1, current + PAGE_RENDER_BUFFER);
    const loadedPages = new Set([
      ...textLayerPages.map((page) => page.page_index),
      ...checkedTextLayerPagesRef.current,
    ]);
    const hasWindow = Array.from(
      { length: maxPage - minPage + 1 },
      (_, offset) => minPage + offset,
    ).every((index) => loadedPages.has(index));
    if (hasWindow) return;
    const requestKey = `${sourceId}:${minPage}:${maxPage}`;
    if (inFlightTextLayerWindowsRef.current.has(requestKey)) return;
    inFlightTextLayerWindowsRef.current.add(requestKey);

    let cancelled = false;
    getPdfBundle(sourceId, {
      includeTextLayer: true,
      textLayerMinPage: minPage,
      textLayerMaxPage: maxPage,
      documentRevision: activeBundle?.metadata?.document_revision,
    })
      .then((nextBundle) => {
        if (cancelled) return;
        for (let index = minPage; index <= maxPage; index += 1) {
          checkedTextLayerPagesRef.current.add(index);
        }
        const nextPages = nextBundle.metadata?.text_layer?.pages || [];
        if (nextPages.length === 0) return;
        setTextLayerPages((previous) => {
          const merged = new Map(
            previous.map((page) => [page.page_index, page]),
          );
          nextPages.forEach((page) => merged.set(page.page_index, page));
          return Array.from(merged.values()).sort(
            (a, b) => a.page_index - b.page_index,
          );
        });
      })
      .catch((loadError) => {
        if (cancelled || sourceGenerationRef.current !== requestGeneration)
          return;
        reportPdfReaderError(loadError, {
          operation: "page",
          fallbackMessage: "PDF text layer load failed.",
          fatal: false,
        });
      })
      .finally(() => {
        if (
          currentSourceIdRef.current === sourceId &&
          sourceGenerationRef.current === requestGeneration
        ) {
          inFlightTextLayerWindowsRef.current.delete(requestKey);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    activeBundle?.metadata?.document_revision,
    pageCount,
    pageIndex,
    reportPdfReaderError,
    sourceId,
    textLayerPages,
  ]);

  useEffect(() => {
    const documentAssetPath = activeBundle?.metadata?.document_asset_path;
    setPdfDocument(null);
    setRenderedPageIndexes(new Set());
    if (!sourceId || !documentAssetPath) return;
    let cancelled = false;
    let loadedDocument: PdfDocumentProxyLike | null = null;
    const abortController = new AbortController();
    loadPdfDocument(sourceId, documentAssetPath, {
      signal: abortController.signal,
      documentRevision: activeBundle?.metadata?.document_revision,
    })
      .then((documentProxy) => {
        const nextDocument = documentProxy as unknown as PdfDocumentProxyLike;
        loadedDocument = nextDocument;
        if (cancelled) {
          void Promise.resolve()
            .then(() => destroyPdfDocument(nextDocument))
            .catch(() => undefined);
          loadedDocument = null;
          return;
        }
        setPdfDocument(nextDocument);
      })
      .catch((loadError) => {
        if (cancelled || abortController.signal.aborted) return;
        const details = reportPdfReaderError(loadError, {
          operation: "document",
          fallbackMessage: "PDF.js document load failed.",
          fatal: true,
        });
        setPdfDocument(null);
        setError(details.message);
      });
    return () => {
      cancelled = true;
      abortController.abort();
      const documentToDestroy = loadedDocument;
      loadedDocument = null;
      void Promise.resolve()
        .then(() => destroyPdfDocument(documentToDestroy))
        .catch((destroyError) => {
          console.warn(
            "[MobilePdfReaderView] Failed to destroy PDF.js document:",
            destroyError,
          );
        });
    };
  }, [
    activeBundle?.metadata?.document_asset_path,
    activeBundle?.metadata?.document_revision,
    reportPdfReaderError,
    sourceId,
  ]);

  useEffect(() => {
    if (!sourceId || !activeBundle || pageCount <= 0) return;
    postPdfReaderMessage({
      type: "PDF_READY",
      sourceId,
      title: activeBundle.title,
      pageCount,
      annotationCount: annotations.length,
      mode: readerMode,
      readOnlyReason: runtimeCapabilities.readOnlyReason,
    });
  }, [
    activeBundle,
    annotations.length,
    pageCount,
    readerMode,
    runtimeCapabilities.readOnlyReason,
    sourceId,
  ]);

  useEffect(() => {
    if (!sourceId || !isMobilePdfDiagnosticsEnabled()) return;
    postPdfReaderMessage({
      type: "PDF_DIAGNOSTICS",
      sourceId,
      mode: readerMode,
      capabilities: runtimeCapabilities,
    });
  }, [readerMode, runtimeCapabilities, sourceId]);

  useEffect(() => {
    if (!sourceId || pageCount <= 0) return;
    const root = scrollRef.current;
    if (!root) return;
    if (typeof IntersectionObserver === "undefined") {
      const syncPageFromScroll = () => {
        if (
          !initialRestoreScrolledRef.current &&
          initialRestoreIndexRef.current !== null
        )
          return;
        const rootRect = root.getBoundingClientRect();
        let bestIndex = pageIndex;
        let bestDistance = Number.POSITIVE_INFINITY;
        pageElementsRef.current.forEach((element, index) => {
          const rect = element.getBoundingClientRect();
          const distance = Math.abs(rect.top - rootRect.top);
          if (distance < bestDistance) {
            bestDistance = distance;
            bestIndex = index;
          }
        });
        setPageIndex(clampPageIndex(bestIndex, pageCount));
      };
      root.addEventListener("scroll", syncPageFromScroll, { passive: true });
      syncPageFromScroll();
      return () => root.removeEventListener("scroll", syncPageFromScroll);
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
        const nextIndex = Number(
          (visible?.target as HTMLElement | undefined)?.dataset.pageIndex,
        );
        if (
          !initialRestoreScrolledRef.current &&
          initialRestoreIndexRef.current !== null
        )
          return;
        if (Number.isFinite(nextIndex))
          setPageIndex(clampPageIndex(nextIndex, pageCount));
      },
      { root, threshold: [0.45, 0.65, 0.85] },
    );
    pageElementsRef.current.forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, [pageCount, pageIndex, pdfDocument, sourceId]);

  useEffect(() => {
    if (!pdfDocument || pageCount <= 0 || initialRestoreScrolledRef.current)
      return;
    const restoreIndex = initialRestoreIndexRef.current;
    if (restoreIndex === null) {
      initialRestoreScrolledRef.current = true;
      return;
    }
    const frame = window.requestAnimationFrame(() => {
      pageElementsRef.current
        .get(restoreIndex)
        ?.scrollIntoView({ block: "start" });
      initialRestoreScrolledRef.current = true;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [pageCount, pdfDocument]);

  useEffect(() => {
    if (!sourceId || pageCount <= 0) return;
    postPdfReaderMessage({ type: "PAGE_CHANGED", sourceId, pageIndex });
    if (!activeDocumentRevision) return;
    if (progressSaveRef.current !== null)
      window.clearTimeout(progressSaveRef.current);
    progressSaveRef.current = window.setTimeout(() => {
      void putPdfProgress(sourceId, pageIndex, activeDocumentRevision).catch(
        (progressError) => {
          reportPdfReaderError(progressError, {
            operation: "progress",
            fallbackMessage: "Progress save failed.",
            fatal: false,
          });
        },
      );
    }, 500);
    return () => {
      if (progressSaveRef.current !== null)
        window.clearTimeout(progressSaveRef.current);
    };
  }, [
    activeDocumentRevision,
    pageCount,
    pageIndex,
    reportPdfReaderError,
    sourceId,
  ]);

  const refreshAnnotations = useCallback(async () => {
    const documentRevision = documentRevisionRef.current;
    if (!sourceId || !documentRevision) return;
    const requestGeneration = sourceGenerationRef.current;
    try {
      const nextAnnotations = await getContentAnnotations(
        "pdf",
        sourceId,
        documentRevision,
      );
      if (
        currentSourceIdRef.current !== sourceId ||
        sourceGenerationRef.current !== requestGeneration
      )
        return;
      setAnnotations(nextAnnotations.items || []);
      setSelectionError(null);
    } catch (annotationError) {
      if (
        currentSourceIdRef.current !== sourceId ||
        sourceGenerationRef.current !== requestGeneration
      )
        return;
      const details = reportPdfReaderError(annotationError, {
        operation: "annotations",
        fallbackMessage: "Refresh highlights failed.",
        fatal: false,
      });
      setSelectionError(details.message);
    }
  }, [reportPdfReaderError, sourceId]);

  const scrollToPage = useCallback(
    (nextPageIndex: number) => {
      const clamped = clampPageIndex(nextPageIndex, pageCount);
      setPageIndex(clamped);
      pageElementsRef.current
        .get(clamped)
        ?.scrollIntoView({ block: "start", behavior: "smooth" });
    },
    [pageCount],
  );

  useEffect(() => {
    const applyNativeAuth = async (
      message: Extract<NativeToPdfReaderMessage, { type: "SET_AUTH" }>,
    ) => {
      try {
        await applyMobilePdfAuthToken({
          accessToken: message.accessToken,
          baseUrl: message.baseUrl,
          expiresIn: MOBILE_PDF_TOKEN_TTL_SECONDS,
        });
        if (message.retry) {
          setError(null);
          setAuthRetryGeneration((value) => value + 1);
          return;
        }
        await refreshAnnotations();
      } catch (authError) {
        const details = reportPdfReaderError(authError, {
          operation: "bundle",
          fallbackMessage: "Could not apply refreshed authentication.",
          fatal: true,
        });
        setError(details.message);
      }
    };

    const handleNativeMessage = (event: MessageEvent) => {
      const message = parseNativeToPdfReaderMessage(event.data);
      if (!message) return;

      switch (message.type) {
        case "SET_AUTH":
          void applyNativeAuth(message);
          break;
        case "GO_TO_PAGE":
          scrollToPage(message.pageIndex);
          break;
        case "REFRESH_ANNOTATIONS":
          void refreshAnnotations();
          break;
        case "SET_THEME":
          document.documentElement.dataset.mobilePdfTheme = message.colorScheme;
          break;
        default:
          break;
      }
    };

    window.addEventListener("message", handleNativeMessage);
    return () => window.removeEventListener("message", handleNativeMessage);
  }, [refreshAnnotations, reportPdfReaderError, scrollToPage]);

  const clearSelection = useCallback(() => {
    setTextSelection(null);
    setHighlightSelection(null);
    setSelectionError(null);
    clearDomSelection();
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") clearSelection();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [clearSelection]);

  useEffect(() => {
    if (!textSelection && !highlightSelection) return;
    const handlePointerOutside = (event: MouseEvent | TouchEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest("[data-pdf-selection-menu]")
      )
        return;
      clearSelection();
    };
    window.addEventListener("mousedown", handlePointerOutside);
    window.addEventListener("touchstart", handlePointerOutside, {
      passive: true,
    });
    return () => {
      window.removeEventListener("mousedown", handlePointerOutside);
      window.removeEventListener("touchstart", handlePointerOutside);
    };
  }, [clearSelection, highlightSelection, textSelection]);

  const normalizeSelectionRects = useCallback(
    (selection: PdfTextSelection) => {
      const pageSize = getPageSize(selection.pageIndex, pageSizes, pages);
      const renderedWidth = Math.max(
        1,
        selection.viewportWidth ?? (pageSize?.width ?? 1) * scale,
      );
      const renderedHeight = Math.max(
        1,
        selection.viewportHeight ?? (pageSize?.height ?? 1) * scale,
      );
      return selection.rects.map((rect) => ({
        left: rect.left / renderedWidth,
        top: rect.top / renderedHeight,
        width: rect.width / renderedWidth,
        height: rect.height / renderedHeight,
      }));
    },
    [pageSizes, pages, scale],
  );

  const handleTextSelection = useCallback(
    (selection: PdfTextSelection) => {
      if (!sourceId || isReadOnlyMode) return;
      setTextSelection(selection);
      setHighlightSelection(null);
      setSelectionError(null);
      postPdfReaderMessage({
        type: "TEXT_SELECTED",
        sourceId,
        pageIndex: selection.pageIndex,
        text: selection.text,
        rects: selection.rects,
      });
    },
    [isReadOnlyMode, sourceId],
  );

  const handleSelectionLookup = useCallback(() => {
    if (!sourceId || !textSelection || isReadOnlyMode) return;
    clearDomSelection();
    pdfActivity.lookupOpened({
      sourceId: "web:mobile-pdf-reader",
      resource: {
        type: "pdf",
        id: sourceId,
        title: activeBundle?.title,
      },
      pageIndex: textSelection.pageIndex,
      term: textSelection.text,
      sentence: textSelection.context,
    });
    postPdfReaderMessage({
      type: "WORD_TAPPED",
      sourceId,
      pageIndex: textSelection.pageIndex,
      text: textSelection.text,
      context: textSelection.context,
    });
  }, [activeBundle?.title, isReadOnlyMode, sourceId, textSelection]);

  const handleOcrRegionLookup = useCallback(
    (region: ContentOcrRegion) => {
      const text = region.text.trim();
      if (!sourceId || !text) return;
      clearDomSelection();
      setTextSelection(null);
      setHighlightSelection(null);
      pdfActivity.lookupOpened({
        sourceId: "web:mobile-pdf-reader",
        resource: {
          type: "pdf",
          id: sourceId,
          title: activeBundle?.title,
        },
        pageIndex: currentOcrPageIndex,
        term: text,
        sentence: text,
        regionId: region.id,
      });
      postPdfReaderMessage({
        type: "WORD_TAPPED",
        sourceId,
        pageIndex: currentOcrPageIndex,
        text,
        context: text,
      });
    },
    [activeBundle?.title, currentOcrPageIndex, sourceId],
  );

  const handleHighlightLookup = useCallback(() => {
    if (!sourceId || !highlightSelection || isReadOnlyMode) return;
    const annotation = annotations.find(
      (item) => item.id === highlightSelection.highlightId,
    );
    const text = annotation?.text?.trim();
    if (!text) return;
    pdfActivity.lookupOpened({
      sourceId: "web:mobile-pdf-reader",
      resource: {
        type: "pdf",
        id: sourceId,
        title: activeBundle?.title,
      },
      pageIndex: highlightSelection.pageIndex,
      term: text,
      sentence: text,
      regionId: String(highlightSelection.highlightId),
    });
    postPdfReaderMessage({
      type: "WORD_TAPPED",
      sourceId,
      pageIndex: highlightSelection.pageIndex,
      text,
      context: text,
    });
  }, [
    activeBundle?.title,
    annotations,
    highlightSelection,
    isReadOnlyMode,
    sourceId,
  ]);

  const handleCreateHighlight = useCallback(
    async (color: ContentAnnotationColor) => {
      const documentRevision = activeDocumentRevision;
      if (!sourceId || !documentRevision || !textSelection || isReadOnlyMode)
        return;
      const pageSize = getPageSize(textSelection.pageIndex, pageSizes, pages);
      const requestGeneration = sourceGenerationRef.current;
      const hasNativeGeometry = Boolean(textSelection.pdfQuadPoints?.length);
      try {
        const created = await createContentAnnotation({
          source_type: "pdf",
          source_id: sourceId,
          annotation_type: "highlight",
          document_revision: documentRevision,
          page_index: textSelection.pageIndex,
          text: textSelection.text,
          rects: normalizeSelectionRects(textSelection),
          color,
          coordinate_space: hasNativeGeometry
            ? "pdf_user_space_v1"
            : "page_normalized_top_left_v1",
          page_box: textSelection.pageBox ?? "cropBox",
          page_x: textSelection.pageX ?? null,
          page_y: textSelection.pageY ?? null,
          page_width: textSelection.pageWidth ?? pageSize?.width ?? null,
          page_height: textSelection.pageHeight ?? pageSize?.height ?? null,
          page_user_unit: textSelection.pageUserUnit ?? null,
          page_rotation: textSelection.pageRotation ?? 0,
          pdf_quad_points: textSelection.pdfQuadPoints ?? null,
          selector: {
            kind: "pdf-text-range",
            exact: textSelection.selector?.exact ?? textSelection.text,
            prefix: textSelection.selector?.prefix ?? null,
            suffix: textSelection.selector?.suffix ?? null,
            page_text_hash: textSelection.selector?.pageTextHash ?? null,
            start_offset: textSelection.selector?.startOffset ?? null,
            end_offset: textSelection.selector?.endOffset ?? null,
          },
        });
        visualActivity.pdfHighlightCreated({
          sourceId: "web:mobile-pdf-annotations",
          resource: { type: "pdf", id: sourceId },
          annotationId: created.id,
          pageIndex: created.page_index,
          color: created.color,
          text: created.text,
        });
        if (
          currentSourceIdRef.current !== sourceId ||
          sourceGenerationRef.current !== requestGeneration
        )
          return;
        clearDomSelection();
        setAnnotations((previous) => [...previous, created]);
        postPdfReaderMessage({
          type: "HIGHLIGHT_CREATED",
          annotation: created,
        });
        clearSelection();
      } catch (createError) {
        if (
          currentSourceIdRef.current !== sourceId ||
          sourceGenerationRef.current !== requestGeneration
        )
          return;
        const details = reportPdfReaderError(createError, {
          operation: "annotations",
          fallbackMessage: "Highlight failed.",
          fatal: false,
        });
        setSelectionError(details.message);
      }
    },
    [
      activeDocumentRevision,
      clearSelection,
      isReadOnlyMode,
      normalizeSelectionRects,
      pageSizes,
      pages,
      reportPdfReaderError,
      sourceId,
      textSelection,
    ],
  );

  const deleteHighlightById = useCallback(
    async (
      annotationId: number,
      options: { clearActiveSelection?: boolean } = {},
    ) => {
      if (isReadOnlyMode || !sourceId || !activeDocumentRevision) return;
      const deletedAnnotation = annotations.find(
        (item) => item.id === annotationId,
      );
      if (!deletedAnnotation) return;
      const requestGeneration = sourceGenerationRef.current;
      setAnnotations((items) =>
        items.filter((item) => item.id !== annotationId),
      );
      try {
        await deleteContentAnnotation(annotationId, activeDocumentRevision);
        visualActivity.pdfHighlightRemoved({
          sourceId: "web:mobile-pdf-annotations",
          resource: { type: "pdf", id: sourceId },
          annotationId,
          pageIndex: deletedAnnotation.page_index,
        });
        if (
          currentSourceIdRef.current !== sourceId ||
          sourceGenerationRef.current !== requestGeneration
        )
          return;
        postPdfReaderMessage({ type: "HIGHLIGHT_DELETED", annotationId });
        setPendingDeleteHighlightId((current) =>
          current === annotationId ? null : current,
        );
        if (options.clearActiveSelection) clearSelection();
      } catch (deleteError) {
        if (
          currentSourceIdRef.current !== sourceId ||
          sourceGenerationRef.current !== requestGeneration
        )
          return;
        const details = reportPdfReaderError(deleteError, {
          operation: "annotations",
          fallbackMessage: "Remove highlight failed.",
          fatal: false,
        });
        setAnnotations((items) =>
          items.some((item) => item.id === annotationId)
            ? items
            : [...items, deletedAnnotation].sort(
                (a, b) => a.page_index - b.page_index || a.id - b.id,
              ),
        );
        setPendingDeleteHighlightId((current) =>
          current === annotationId ? null : current,
        );
        setSelectionError(details.message);
      }
    },
    [
      activeDocumentRevision,
      annotations,
      clearSelection,
      isReadOnlyMode,
      reportPdfReaderError,
      sourceId,
    ],
  );

  const handleDeleteHighlight = useCallback(async () => {
    if (!highlightSelection) return;
    await deleteHighlightById(highlightSelection.highlightId, {
      clearActiveSelection: true,
    });
  }, [deleteHighlightById, highlightSelection]);

  const selectionMenuAnchor =
    textSelection?.menuAnchor ?? highlightSelection?.menuAnchor ?? null;

  useDetailedActivitySource(
    sourceId
      ? {
          ownerId: "web:mobile-pdf-reader",
          domain: "pdf",
          activity: "reading_pdf",
          title: activeBundle?.title || "PDF reader",
          resource: {
            type: "pdf",
            id: sourceId,
            title: activeBundle?.title,
          },
          data: {
            loading,
            error: Boolean(error),
            readerMode,
            pageIndex: clampPageIndex(pageIndex, pageCount),
            pageNumber:
              pageCount > 0 ? clampPageIndex(pageIndex, pageCount) + 1 : 0,
            pageCount,
            zoomPercent: Math.round(scale * 100),
            renderedPages: Array.from(renderedPageIndexes)
              .sort((a, b) => a - b)
              .slice(0, 8)
              .map((index) => index + 1),
            highlightCount: savedHighlights.length,
            highlightsOpen,
            selection: textSelection
              ? {
                  type: "text",
                  pageNumber: textSelection.pageIndex + 1,
                  text: textSelection.text,
                  context: textSelection.context,
                }
              : highlightSelection
                ? {
                    type: "highlight",
                    pageNumber: highlightSelection.pageIndex + 1,
                    text: annotations.find(
                      (item) => item.id === highlightSelection.highlightId,
                    )?.text,
                  }
                : undefined,
          },
        }
      : null,
  );

  return (
    <div className="fixed inset-0 flex flex-col overflow-hidden bg-surface-canvas text-text-primary">
      <header className="grid shrink-0 grid-cols-[1fr_auto] items-center gap-3 border-b border-border-default bg-surface-card px-3 py-2">
        <div className="min-w-0">
          <h1 className="truncate text-sm font-bold">
            {activeBundle?.title || "PDF Reader"}
          </h1>
          <p className="text-xs font-semibold text-text-muted">
            {pageCount > 0
              ? `Page ${clampPageIndex(pageIndex, pageCount) + 1} of ${pageCount}`
              : "Loading PDF"}
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-label="Scan current page with OCR"
            title={
              isOcrFeatureAvailable
                ? "Scan current page with OCR"
                : ocrCapability?.reason || "OCR is unavailable"
            }
            disabled={
              !sourceId ||
              pageCount <= 0 ||
              !isOcrFeatureAvailable ||
              ocrStatus === "scanning"
            }
            onClick={() => void scanCurrentPage()}
            className="inline-flex h-8 items-center justify-center gap-1 rounded border border-border-default bg-surface-canvas px-2 text-xs font-semibold text-text-secondary disabled:cursor-not-allowed disabled:opacity-50"
          >
            {ocrStatus === "checking" || ocrStatus === "scanning" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <ScanText className="h-3.5 w-3.5" />
            )}
            <span className="sr-only sm:not-sr-only">
              {ocrStatus === "scanning" ? "Scanning" : "OCR"}
            </span>
          </button>
          <span className="rounded bg-surface-canvas px-2 py-1 text-xs font-semibold text-text-muted">
            {Math.round(scale * 100)}%
          </span>
        </div>
      </header>

      {highlightsOpen ? (
        <aside
          role="region"
          aria-label="PDF highlights"
          data-pdf-highlights-panel="true"
          className="fixed bottom-0 right-0 top-[3.25rem] z-40 flex w-[min(21rem,86vw)] flex-col border-l border-border-default bg-surface-card/95 shadow-xl backdrop-blur-xl"
        >
          <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border-default px-4 py-3">
            <div className="min-w-0">
              <h2 className="text-xs font-bold uppercase tracking-normal text-text-muted">
                Highlights
              </h2>
              <p className="mt-1 text-xs font-semibold text-text-secondary">
                {savedHighlights.length} saved
              </p>
            </div>
            <button
              type="button"
              aria-label="Close highlights"
              onClick={() => {
                setPendingDeleteHighlightId(null);
                setHighlightsOpen(false);
              }}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-border-default bg-surface-canvas/80 text-text-secondary"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            {savedHighlightsByPage.length > 0 ? (
              <div className="space-y-3">
                {savedHighlightsByPage.map(
                  ([highlightPageIndex, pageHighlights]) => (
                    <section key={highlightPageIndex} className="space-y-1.5">
                      <h3 className="px-1 text-[11px] font-bold uppercase tracking-normal text-text-muted">
                        Page {highlightPageIndex + 1}
                      </h3>
                      {pageHighlights.map((highlight) => (
                        <div
                          key={highlight.id}
                          className="group relative rounded border border-border-default bg-surface-canvas/70 pr-11 transition-colors hover:bg-surface-raised"
                        >
                          <button
                            type="button"
                            aria-label={`Highlight ${highlight.id} on page ${highlight.pageIndex + 1}`}
                            onClick={() => {
                              setPendingDeleteHighlightId(null);
                              scrollToPage(highlight.pageIndex);
                            }}
                            className="flex w-full items-start gap-2 px-2 py-2 text-left text-xs font-semibold text-text-secondary"
                          >
                            <span
                              className="mt-1 h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-border-default"
                              style={{
                                backgroundColor: getPdfHighlightSwatch(
                                  highlight.color,
                                ),
                              }}
                            />
                            <span className="block min-w-0 flex-1 line-clamp-2 leading-snug">
                              {highlight.text}
                            </span>
                          </button>
                          {!isReadOnlyMode ? (
                            <button
                              type="button"
                              aria-label={
                                pendingDeleteHighlightId === highlight.id
                                  ? `Confirm delete highlight ${highlight.id}`
                                  : `Delete highlight ${highlight.id}`
                              }
                              title={
                                pendingDeleteHighlightId === highlight.id
                                  ? "Confirm delete"
                                  : "Delete highlight"
                              }
                              onClick={(event) => {
                                event.stopPropagation();
                                if (pendingDeleteHighlightId === highlight.id) {
                                  void deleteHighlightById(highlight.id, {
                                    clearActiveSelection:
                                      highlightSelection?.highlightId ===
                                      highlight.id,
                                  });
                                  return;
                                }
                                setPendingDeleteHighlightId(highlight.id);
                              }}
                              className="absolute right-0 top-0 inline-flex h-11 w-11 items-center justify-center rounded-full text-text-muted transition-colors hover:bg-surface-card hover:text-status-error-fg"
                            >
                              <span
                                className={`inline-flex h-7 w-7 items-center justify-center rounded-full border transition-colors ${
                                  pendingDeleteHighlightId === highlight.id
                                    ? "border-status-error-fg/30 bg-status-error-fg/10 text-status-error-fg"
                                    : "border-transparent"
                                }`}
                              >
                                {pendingDeleteHighlightId === highlight.id ? (
                                  <Check className="h-3.5 w-3.5" />
                                ) : (
                                  <X className="h-3.5 w-3.5" />
                                )}
                              </span>
                            </button>
                          ) : null}
                        </div>
                      ))}
                    </section>
                  ),
                )}
              </div>
            ) : (
              <p className="rounded bg-surface-canvas px-2 py-2 text-xs font-semibold text-text-muted">
                No highlights yet.
              </p>
            )}
          </div>
        </aside>
      ) : (
        <button
          type="button"
          aria-label="Highlights"
          aria-expanded="false"
          data-pdf-highlights-tab="true"
          onClick={() => setHighlightsOpen(true)}
          title="Highlights"
          className="fixed right-0 top-1/2 z-40 inline-flex h-12 w-10 -translate-y-1/2 items-center justify-center rounded-l-md border border-r-0 border-border-default bg-surface-card/95 text-text-secondary shadow-card backdrop-blur-xl hover:bg-surface-canvas hover:text-text-primary"
        >
          <Highlighter className="h-4 w-4" />
        </button>
      )}

      <main
        ref={scrollRef}
        data-pdf-scroll-root="true"
        data-testid="mobile-pdf-scroll-root"
        className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-0 py-3"
      >
        {isReadOnlyMode ? (
          <div className="mx-3 mb-3 rounded-md border border-border-default bg-surface-card px-3 py-2 text-xs font-semibold text-text-muted">
            Read-only PDF mode
          </div>
        ) : null}
        {ocrStatusLabel ? (
          <div
            role="status"
            data-pdf-ocr-status={ocrStatus}
            className="mx-3 mb-3 rounded-md border border-border-default bg-surface-card px-3 py-2 text-xs font-semibold text-text-muted"
          >
            {ocrStatusLabel}
          </div>
        ) : null}
        {loading || hasStaleBundle ? (
          <div className="flex h-full items-center justify-center text-sm font-semibold text-text-muted">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading PDF
          </div>
        ) : error ? (
          <div className="mx-4 rounded-md border border-border-default bg-surface-card p-3 text-sm font-semibold text-status-danger-fg">
            {error}
          </div>
        ) : activeBundle && !pdfDocument ? (
          <div className="flex h-full items-center justify-center text-sm font-semibold text-text-muted">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading PDF
          </div>
        ) : pdfDocument && pageCount > 0 ? (
          <div className="flex flex-col gap-2 pb-5">
            {scrollPageIndexes.map((index) => (
              <div
                key={index}
                ref={(element) => {
                  if (element) pageElementsRef.current.set(index, element);
                  else pageElementsRef.current.delete(index);
                }}
                data-page-index={index}
                className="relative px-0"
                style={{
                  minHeight: getRenderedPageHeight(index),
                }}
              >
                <div className="relative mx-auto w-fit">
                  {mountedPageIndexes.has(index) ? (
                    <PdfJsPage
                      pdfDocument={pdfDocument}
                      pageNumber={index + 1}
                      scale={scale}
                      studyWords={emptyStudyWords}
                      savedHighlights={
                        renderedPageIndexes.has(index) ? savedHighlights : []
                      }
                      activeSelection={
                        !isReadOnlyMode && textSelection?.pageIndex === index
                          ? textSelection
                          : null
                      }
                      fallbackTextPage={textPagesByIndex.get(index) ?? null}
                      onTextSelection={handleTextSelection}
                      onRenderSuccess={() => {
                        setRenderedPageIndexes((previous) => {
                          if (previous.has(index)) return previous;
                          const next = new Set(previous);
                          next.add(index);
                          return next;
                        });
                      }}
                      onSavedHighlightClick={(event) => {
                        if (isReadOnlyMode) return;
                        setHighlightSelection(event);
                        setTextSelection(null);
                        setSelectionError(null);
                      }}
                      onRenderError={(renderError) => {
                        reportPdfReaderError(renderError, {
                          operation: "page",
                          fallbackMessage: "PDF page render failed.",
                          fatal: false,
                        });
                      }}
                    />
                  ) : null}
                  {index === currentOcrPageIndex ? (
                    <PdfOcrTextLayer
                      result={ocrResult}
                      onRegionClick={handleOcrRegionLookup}
                    />
                  ) : null}
                  {selectionMenuAnchor &&
                  (textSelection?.pageIndex === index ||
                    highlightSelection?.pageIndex === index) ? (
                    <div
                      data-pdf-selection-menu="true"
                      className="absolute z-30 flex w-max flex-nowrap items-center justify-center gap-1 rounded-md border border-border-default bg-surface-card p-1.5 shadow-card"
                      style={{
                        top: Math.max(8, selectionMenuAnchor.top + 8),
                        left: "50%",
                        maxWidth: "calc(100vw - 1rem)",
                        transform: "translateX(-50%)",
                      }}
                    >
                      {textSelection ? (
                        <>
                          <button
                            type="button"
                            aria-label="Lookup selection"
                            title="Lookup selection"
                            onClick={handleSelectionLookup}
                            className="inline-flex h-9 w-9 items-center justify-center rounded text-text-primary"
                          >
                            <Search className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            aria-label="Highlight"
                            title="Highlight"
                            onClick={() => void handleCreateHighlight("yellow")}
                            className="inline-flex h-9 w-9 items-center justify-center rounded text-text-primary"
                          >
                            <Highlighter className="h-4 w-4" />
                          </button>
                          {PDF_HIGHLIGHT_COLORS.map((color) => (
                            <button
                              key={color.id}
                              type="button"
                              aria-label={`Highlight ${color.label}`}
                              title={`Highlight ${color.label}`}
                              onClick={() =>
                                void handleCreateHighlight(color.id)
                              }
                              className="h-7 w-7 rounded border border-border-default"
                              style={{ backgroundColor: color.swatch }}
                            />
                          ))}
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            aria-label="Lookup highlight"
                            title="Lookup highlight"
                            onClick={handleHighlightLookup}
                            className="inline-flex h-9 w-9 items-center justify-center rounded text-text-primary"
                          >
                            <Search className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            aria-label="Delete highlight"
                            title="Delete highlight"
                            onClick={() => void handleDeleteHighlight()}
                            className="inline-flex h-9 w-9 items-center justify-center rounded text-status-danger-fg"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </>
                      )}
                    </div>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="mx-4 rounded-md border border-border-default bg-surface-card p-3 text-sm font-semibold text-text-muted">
            No PDF pages available.
          </div>
        )}
      </main>

      {selectionError ? (
        <div className="shrink-0 border-t border-border-default bg-surface-card px-3 py-2 text-xs font-semibold text-status-danger-fg">
          {selectionError}
        </div>
      ) : null}
    </div>
  );
}
