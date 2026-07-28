import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
} from "react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Highlighter,
  Loader2,
  Maximize2,
  ScanText,
  SlidersHorizontal,
  Trash2,
  ZoomIn,
  ZoomOut,
  X,
} from "lucide-react";
import { useNavigate, useParams } from "react-router-dom";
import { useWordExplainer } from "../../hooks/useWordExplainer";
import {
  createVisualTextRegionLearningContextSurface,
  type LookupOrigin,
} from "@lumoralingo/shared";

import AppTopNav from "../../components/layout/AppTopNav";
import {
  getPdfBundle,
  getPdfOcrStatus,
  getPdfProgress,
  putPdfProgress,
  scanPdfOcrPage,
  type PdfBundle,
} from "../../api/pdf";
import { invalidateUnfamiliarItemsCache } from "../../api/client";
import { apiPut } from "../../api/auth";
import {
  createContentAnnotation,
  deleteContentAnnotation,
  getContentAnnotations,
  type ContentAnnotation,
  type ContentAnnotationColor,
} from "../../api/contentAnnotations";
import { buildContentAssetUrl } from "../../utils/mediaUrl";
import WordInspector from "../../components/reading/WordInspector";
import type { ContentOcrResult } from "../../api/comic";
import { useHighlightState } from "../../hooks/useHighlightState";
import { destroyPdfDocument, loadPdfDocument } from "./pdfDocumentLoader";
import {
  PDF_HIGHLIGHT_COLORS,
  getPdfHighlightSwatch,
} from "./pdfHighlightColors";
import { useLearningContextSource } from "../../utils/learningContext";
import {
  PdfJsPage,
  type PdfDocumentProxyLike,
  type PdfSavedHighlightClick,
  type PdfSavedHighlight,
  type PdfTextSelection,
} from "./PdfJsPage";

interface PdfPage {
  index: number;
  assetPath: string;
  width?: number | null;
  height?: number | null;
  alt?: string | null;
}

type PdfReaderMode = "page" | "scroll";

const readStoredPdfReaderMode = (): PdfReaderMode => {
  if (typeof window === "undefined") return "page";
  return window.localStorage.getItem(PDF_READER_MODE_STORAGE_KEY) === "scroll"
    ? "scroll"
    : "page";
};

const normalizePdfPages = (bundle: PdfBundle): PdfPage[] => {
  const blockPages = (bundle.blocks || [])
    .filter((block) => block.type === "image" && block.image_path)
    .map((block, fallbackIndex) => ({
      index:
        typeof block.page_index === "number" &&
        Number.isFinite(block.page_index)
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

const clampPageIndex = (value: number, pageCount: number) => {
  if (pageCount <= 0) return 0;
  return Math.min(Math.max(0, value), pageCount - 1);
};

const normalizeLookupText = (value: string) =>
  value.toLowerCase().trim().replace(/\s+/g, " ");

const PDF_FIT_WIDTH_MAX = 860;
const PDF_MIN_ZOOM = 0.5;
const PDF_MAX_ZOOM = 1.75;
const PDF_GUTTER_MIN_SPACE = 96;
const PDF_GUTTER_DRAG_THRESHOLD = 12;
const PDF_SCROLL_RENDER_RADIUS = 3;
const PDF_THUMBNAIL_RENDER_RADIUS = 4;
const PDF_READER_MODE_STORAGE_KEY = "lumoralingo.pdf.readerMode";

const clampPdfZoom = (value: number) =>
  Math.min(Math.max(value, PDF_MIN_ZOOM), PDF_MAX_ZOOM);

const rectsOverlap = (
  a: { left: number; top: number; width: number; height: number },
  b: { left: number; top: number; width: number; height: number },
) => {
  return (
    a.left < b.left + b.width &&
    a.left + a.width > b.left &&
    a.top < b.top + b.height &&
    a.top + a.height > b.top
  );
};

export default function PdfReaderView() {
  const { itemId } = useParams<{ itemId: string }>();
  const navigate = useNavigate();
  const readerViewportRef = useRef<HTMLElement | null>(null);
  const thumbnailNavRef = useRef<HTMLElement | null>(null);
  const pageGutterPointerRef = useRef<{ x: number; y: number } | null>(null);
  const scrollPageElementsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const scrollPageVisibilityRef = useRef<Map<number, number>>(new Map());
  const thumbnailElementsRef = useRef<Map<number, HTMLButtonElement>>(
    new Map(),
  );
  const initialScrollAlignmentKeyRef = useRef<string | null>(null);
  const scrollSyncFrameRef = useRef<number | null>(null);
  const sourceId = itemId ? `pdf:${itemId}:0` : null;
  const sourceIdRef = useRef<string | null>(sourceId);
  const [bundle, setBundle] = useState<PdfBundle | null>(null);
  const [pdfDocument, setPdfDocument] = useState<PdfDocumentProxyLike | null>(
    null,
  );
  const [pdfLoadError, setPdfLoadError] = useState<string | null>(null);
  const [pageIndex, setPageIndex] = useState(0);
  const pageIndexRef = useRef(0);
  const [pageInput, setPageInput] = useState("1");
  const [zoom, setZoom] = useState(1);
  const highlightState = useHighlightState();
  const [sessionKnownWords, setSessionKnownWords] = useState<Set<string>>(
    () => new Set(),
  );
  const studyWordSet = useMemo(() => {
    const next = new Set(highlightState.studyWordSet);
    sessionKnownWords.forEach((word) => next.delete(word));
    return next;
  }, [highlightState.studyWordSet, sessionKnownWords]);
  const [ocrStatus, setOcrStatus] = useState<
    | "missing"
    | "checking"
    | "scanning"
    | "ready"
    | "no_text"
    | "failed"
    | "unavailable"
  >("missing");
  const [ocrResult, setOcrResult] = useState<ContentOcrResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [savingProgress, setSavingProgress] = useState(false);
  const [annotations, setAnnotations] = useState<ContentAnnotation[]>([]);
  const [textSelection, setTextSelection] = useState<PdfTextSelection | null>(
    null,
  );
  const [highlightSelection, setHighlightSelection] =
    useState<PdfSavedHighlightClick | null>(null);
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const [readerViewportWidth, setReaderViewportWidth] = useState(0);
  const [basePageWidth, setBasePageWidth] = useState<number | null>(null);
  const [zoomMode, setZoomMode] = useState<"fit" | "manual">("fit");
  const [showPageJump, setShowPageJump] = useState(false);
  const [readerMode, setReaderMode] = useState<PdfReaderMode>(() =>
    readStoredPdfReaderMode(),
  );
  const [toolsMenuOpen, setToolsMenuOpen] = useState(false);
  const [highlightsOpen, setHighlightsOpen] = useState(false);
  const [pendingDeleteHighlightId, setPendingDeleteHighlightId] = useState<
    number | null
  >(null);
  const [loadedThumbnailIndexes, setLoadedThumbnailIndexes] = useState<
    Set<number>
  >(() => new Set());

  useEffect(() => {
    sourceIdRef.current = sourceId;
    setPendingDeleteHighlightId(null);
    setAnnotations([]);
    setHighlightsOpen(false);
    setTextSelection(null);
    setHighlightSelection(null);
    setSelectionError(null);
  }, [sourceId]);

  useEffect(() => {
    pageIndexRef.current = pageIndex;
  }, [pageIndex]);

  const pages = useMemo(
    () => (bundle ? normalizePdfPages(bundle) : []),
    [bundle],
  );
  const pageCount =
    pages.length || pdfDocument?.numPages || bundle?.metadata?.page_count || 0;
  const currentPage =
    pages[clampPageIndex(pageIndex, pages.length)] ??
    (pageCount > 0
      ? {
          index: clampPageIndex(pageIndex, pageCount),
          assetPath: `pages/${clampPageIndex(pageIndex, pageCount)}`,
          alt: `Page ${clampPageIndex(pageIndex, pageCount) + 1}`,
        }
      : null);
  const currentTextPage = useMemo(() => {
    const textPages = bundle?.metadata?.text_layer?.pages || [];
    return (
      textPages.find((page) => page.page_index === currentPage?.index) ?? null
    );
  }, [bundle?.metadata?.text_layer?.pages, currentPage?.index]);

  const fitZoom = useMemo(() => {
    if (!readerViewportWidth || !basePageWidth) return null;
    const targetWidth = Math.min(readerViewportWidth, PDF_FIT_WIDTH_MAX);
    return clampPdfZoom(targetWidth / basePageWidth);
  }, [basePageWidth, readerViewportWidth]);

  const {
    selectedWord,
    isPhrase,
    inspectorData,
    isInspecting,
    contextExplanation,
    isExplaining,
    explainStyle,
    currentSentenceContext,
    contextualLookupSession,
    conversation,
    openLookup,
    closeInspector,
    changeExplainStyle,
    generatedImage,
    isGeneratingImage,
    imagePrompt,
    generateImage,
  } = useWordExplainer({ logLookups: true });
  const pdfLearningContextSurface = useMemo(
    () =>
      sourceId
        ? createVisualTextRegionLearningContextSurface({
            id: "web:pdf-reader",
            platform: "web",
            kind: "pdf",
            title: bundle?.title || "PDF",
            priority: 50,
            resource: {
              type: "pdf",
              id: sourceId,
              title: bundle?.title,
            },
            pageIndex,
            regionText:
              currentSentenceContext ||
              textSelection?.context ||
              textSelection?.text,
            selectedLookup: selectedWord
              ? {
                  term: selectedWord,
                  sentenceText: currentSentenceContext,
                  sourceId,
                }
              : undefined,
          })
        : null,
    [
      bundle?.title,
      currentSentenceContext,
      pageIndex,
      selectedWord,
      sourceId,
      textSelection?.context,
      textSelection?.text,
    ],
  );

  useLearningContextSource(
    "web:pdf-reader",
    pdfLearningContextSurface
      ? {
          surface: pdfLearningContextSurface,
          role: "primary",
          attention: "focused",
          signature: `${sourceId || ""}:${pageIndex}:${selectedWord || ""}:${currentSentenceContext}`,
        }
      : null,
  );

  useEffect(() => {
    if (!sourceId) {
      setError("Missing PDF item.");
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    Promise.all([
      getPdfBundle(sourceId),
      getPdfProgress(sourceId).catch(() => null),
    ])
      .then(([nextBundle, progress]) => {
        if (cancelled) return;
        const nextPages = normalizePdfPages(nextBundle);
        const progressIndex =
          progress?.anchor?.kind === "page" ? progress.anchor.index : 0;
        setBundle(nextBundle);
        setPageIndex(
          clampPageIndex(
            progressIndex,
            nextPages.length || nextBundle.metadata?.page_count || 0,
          ),
        );
      })
      .catch((nextError) => {
        if (cancelled) return;
        setError(
          nextError instanceof Error
            ? nextError.message
            : "Failed to load PDF.",
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [sourceId]);

  useEffect(() => {
    setPageInput(String(clampPageIndex(pageIndex, pageCount) + 1));
  }, [pageCount, pageIndex]);

  useEffect(() => {
    if (!sourceId || !currentPage) return;
    let cancelled = false;
    setOcrStatus("checking");
    setOcrResult(null);
    Promise.resolve()
      .then(() => getPdfOcrStatus(sourceId, currentPage.index))
      .then((response) => {
        if (cancelled) return;
        setOcrStatus(
          response?.status === "ready" || response?.status === "no_text"
            ? response.status
            : "missing",
        );
        setOcrResult(response?.result ?? null);
      })
      .catch(() => {
        if (!cancelled) setOcrStatus("unavailable");
      });
    return () => {
      cancelled = true;
    };
  }, [currentPage, sourceId]);

  useEffect(() => {
    const documentAssetPath = bundle?.metadata?.document_asset_path;
    if (!sourceId || !documentAssetPath) return;

    let cancelled = false;
    let loadedDocument: PdfDocumentProxyLike | null = null;
    const abortController = new AbortController();
    setPdfLoadError(null);
    setPdfDocument(null);
    loadPdfDocument(sourceId, documentAssetPath, {
      signal: abortController.signal,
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
        if (!cancelled && !abortController.signal.aborted) {
          setPdfDocument(null);
          setPdfLoadError(
            loadError instanceof Error
              ? loadError.message
              : "PDF.js document load failed.",
          );
          console.error(
            "[PdfReaderView] Failed to load PDF.js document:",
            loadError,
          );
        }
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
            "[PdfReaderView] Failed to destroy PDF.js document:",
            destroyError,
          );
        });
    };
  }, [bundle?.metadata?.document_asset_path, sourceId]);

  useEffect(() => {
    if (!sourceId) return;
    let cancelled = false;
    getContentAnnotations("pdf", sourceId)
      .then((response) => {
        if (!cancelled) setAnnotations(response.items || []);
      })
      .catch(() => {
        if (!cancelled) setAnnotations([]);
      });
    return () => {
      cancelled = true;
    };
  }, [sourceId]);

  useEffect(() => {
    setZoomMode("fit");
    setZoom(1);
    setBasePageWidth(null);
    setShowPageJump(false);
    setLoadedThumbnailIndexes(new Set());
  }, [sourceId]);

  useEffect(() => {
    const html = document.documentElement;
    const body = document.body;
    const previousHtmlOverflow = html.style.overflow;
    const previousBodyOverflow = body.style.overflow;
    html.style.overflow = "hidden";
    body.style.overflow = "hidden";
    if (window.scrollX !== 0 || window.scrollY !== 0) {
      window.scrollTo(0, 0);
    }
    return () => {
      html.style.overflow = previousHtmlOverflow;
      body.style.overflow = previousBodyOverflow;
    };
  }, []);

  const measureReaderViewport = useCallback(() => {
    const width = readerViewportRef.current?.getBoundingClientRect().width ?? 0;
    if (Number.isFinite(width) && width > 0) {
      setReaderViewportWidth(width);
    }
  }, []);

  useLayoutEffect(() => {
    measureReaderViewport();
    const element = readerViewportRef.current;
    if (!element || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(() => measureReaderViewport());
    observer.observe(element);
    return () => observer.disconnect();
  }, [measureReaderViewport]);

  useEffect(() => {
    if (!pdfDocument || pageCount <= 0) {
      setBasePageWidth(null);
      return;
    }
    let cancelled = false;
    const pageNumber = clampPageIndex(pageIndex, pageCount) + 1;
    pdfDocument
      .getPage(pageNumber)
      .then((page) => {
        if (cancelled) return;
        const viewport = page.getViewport({ scale: 1 });
        setBasePageWidth(viewport.width > 0 ? viewport.width : null);
      })
      .catch(() => {
        if (!cancelled) setBasePageWidth(null);
      });
    return () => {
      cancelled = true;
    };
  }, [pageCount, pageIndex, pdfDocument]);

  useEffect(() => {
    if (zoomMode !== "fit" || fitZoom === null) return;
    setZoom((value) => (Math.abs(value - fitZoom) < 0.001 ? value : fitZoom));
  }, [fitZoom, zoomMode]);

  const clearTextSelection = useCallback(() => {
    setTextSelection(null);
    setHighlightSelection(null);
    setSelectionError(null);
    window.getSelection()?.removeAllRanges();
  }, []);

  useEffect(() => {
    clearTextSelection();
  }, [clearTextSelection, pageIndex, sourceId, zoom]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        clearTextSelection();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [clearTextSelection]);

  useEffect(() => {
    if (!textSelection && !highlightSelection) return;
    const handleMouseDown = (event: MouseEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest("[data-pdf-selection-menu]")
      ) {
        return;
      }
      clearTextSelection();
    };
    window.addEventListener("mousedown", handleMouseDown);
    return () => window.removeEventListener("mousedown", handleMouseDown);
  }, [clearTextSelection, highlightSelection, textSelection]);

  const handlePdfTextLookup = useCallback(
    (
      text: string,
      context: string,
      keyWord?: string,
      lookupOrigin?: LookupOrigin,
    ) => {
      if (!sourceId) return;
      const normalized = normalizeLookupText(keyWord || text);
      openLookup({
        text,
        sentence: context,
        keyWord: normalized || text,
        sceneKind: "pdf",
        source: {
          sourceType: "pdf",
          resourceId: sourceId,
          sourceId: `${sourceId}:page:${pageIndex}`,
          sourceTitle: bundle?.title || null,
        },
        location: { pageIndex },
        contextWindow: [{ text: context }],
        lookupOrigin,
      });
    },
    [bundle?.title, openLookup, pageIndex, sourceId],
  );

  const savedHighlights = useMemo<PdfSavedHighlight[]>(() => {
    return annotations
      .filter((annotation) => annotation.annotation_type === "highlight")
      .map((annotation) => ({
        id: annotation.id,
        text: annotation.text,
        color: annotation.color,
        pageIndex: annotation.page_index,
        rects: annotation.rects,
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

  const normalizeSelectionRects = useCallback(
    (selection: PdfTextSelection) => {
      const renderedWidth = Math.max(1, (currentPage?.width || 1) * zoom);
      const renderedHeight = Math.max(1, (currentPage?.height || 1) * zoom);
      return selection.rects.map((rect) => ({
        left: rect.left / renderedWidth,
        top: rect.top / renderedHeight,
        width: rect.width / renderedWidth,
        height: rect.height / renderedHeight,
      }));
    },
    [currentPage?.height, currentPage?.width, zoom],
  );

  const overlappingHighlightIds = useMemo(() => {
    if (highlightSelection) return [highlightSelection.highlightId];
    if (!textSelection) return [];
    const normalizedRects = normalizeSelectionRects(textSelection);
    return annotations
      .filter(
        (annotation) =>
          annotation.annotation_type === "highlight" &&
          annotation.page_index === textSelection.pageIndex &&
          annotation.rects.some((annotationRect) =>
            normalizedRects.some((selectionRect) =>
              rectsOverlap(selectionRect, annotationRect),
            ),
          ),
      )
      .map((annotation) => annotation.id);
  }, [annotations, highlightSelection, normalizeSelectionRects, textSelection]);

  const handleSelectionLookup = useCallback(() => {
    if (!textSelection) return;
    handlePdfTextLookup(textSelection.text, textSelection.context);
    clearTextSelection();
  }, [clearTextSelection, handlePdfTextLookup, textSelection]);

  const handleSelectionCopy = useCallback(async () => {
    if (!textSelection) return;
    try {
      await navigator.clipboard.writeText(textSelection.text);
      clearTextSelection();
    } catch {
      setSelectionError("Copy failed.");
    }
  }, [clearTextSelection, textSelection]);

  const handleCreateHighlight = useCallback(
    async (color: ContentAnnotationColor) => {
      if (!sourceId || !textSelection) return;
      try {
        const created = await createContentAnnotation({
          source_type: "pdf",
          source_id: sourceId,
          annotation_type: "highlight",
          page_index: textSelection.pageIndex,
          text: textSelection.text,
          rects: normalizeSelectionRects(textSelection),
          color,
          coordinate_space: "page_normalized_top_left_v1",
          page_box: "cropBox",
          page_width: currentPage?.width ?? null,
          page_height: currentPage?.height ?? null,
          page_rotation: 0,
          selector: {
            kind: "pdf-text-range",
            exact: textSelection.text,
          },
        });
        setAnnotations((previous) => [...previous, created]);
        clearTextSelection();
      } catch {
        setSelectionError("Highlight failed.");
      }
    },
    [
      clearTextSelection,
      currentPage?.height,
      currentPage?.width,
      normalizeSelectionRects,
      sourceId,
      textSelection,
    ],
  );

  const handleRemoveHighlights = useCallback(async () => {
    if (overlappingHighlightIds.length === 0) return;
    const ids = overlappingHighlightIds;
    const previous = annotations;
    setAnnotations((items) => items.filter((item) => !ids.includes(item.id)));
    try {
      await Promise.all(ids.map((id) => deleteContentAnnotation(id)));
      clearTextSelection();
    } catch {
      setAnnotations(previous);
      setSelectionError("Remove highlight failed.");
    }
  }, [annotations, clearTextSelection, overlappingHighlightIds]);

  const handlePanelDeleteHighlight = useCallback(
    async (annotationId: number) => {
      const deletedAnnotation = annotations.find(
        (item) => item.id === annotationId,
      );
      if (!deletedAnnotation) return;
      const deleteSourceId = sourceId;
      setAnnotations((items) =>
        items.filter((item) => item.id !== annotationId),
      );
      try {
        await deleteContentAnnotation(annotationId);
        if (deleteSourceId !== sourceIdRef.current) return;
        setPendingDeleteHighlightId((current) =>
          current === annotationId ? null : current,
        );
        if (highlightSelection?.highlightId === annotationId)
          clearTextSelection();
      } catch {
        if (deleteSourceId !== sourceIdRef.current) return;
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
        setSelectionError("Remove highlight failed.");
      }
    },
    [
      annotations,
      clearTextSelection,
      highlightSelection?.highlightId,
      sourceId,
    ],
  );

  const selectionMenuAnchor =
    textSelection?.menuAnchor ?? highlightSelection?.menuAnchor ?? null;
  const scrollPageIndexes = useMemo(
    () => Array.from({ length: pageCount }, (_, index) => index),
    [pageCount],
  );
  const shouldRenderThumbnailImage = useCallback(
    (thumbnailIndex: number) => loadedThumbnailIndexes.has(thumbnailIndex),
    [loadedThumbnailIndexes],
  );

  useEffect(() => {
    if (pageCount <= 0) {
      setLoadedThumbnailIndexes((previous) =>
        previous.size === 0 ? previous : new Set(),
      );
      return;
    }

    const start = Math.max(0, pageIndex - PDF_THUMBNAIL_RENDER_RADIUS);
    const end = Math.min(
      pageCount - 1,
      pageIndex + PDF_THUMBNAIL_RENDER_RADIUS,
    );
    setLoadedThumbnailIndexes((previous) => {
      let changed = false;
      const next = new Set(previous);
      for (let index = start; index <= end; index += 1) {
        if (!next.has(index)) {
          next.add(index);
          changed = true;
        }
      }
      return changed ? next : previous;
    });
  }, [pageCount, pageIndex]);

  const renderSelectionMenu = (activePageIndex?: number) => {
    if (!selectionMenuAnchor) return null;
    if (
      activePageIndex !== undefined &&
      textSelection?.pageIndex !== activePageIndex &&
      highlightSelection?.pageIndex !== activePageIndex
    ) {
      return null;
    }
    return (
      <div
        role="toolbar"
        aria-label="PDF selection actions"
        data-pdf-selection-menu="true"
        className="absolute z-20 flex flex-wrap items-center gap-1 rounded-md border border-border-default bg-surface-card px-2 py-1 text-xs font-semibold text-text-primary shadow-card"
        style={{
          left: Math.max(0, selectionMenuAnchor.left),
          top: Math.max(0, selectionMenuAnchor.top - 42),
        }}
      >
        {textSelection ? (
          <button
            type="button"
            onClick={handleSelectionLookup}
            className="inline-flex items-center gap-1 rounded px-2 py-1 hover:bg-surface-canvas"
          >
            <ScanText className="h-3.5 w-3.5" />
            Lookup
          </button>
        ) : null}
        {textSelection ? (
          <div className="flex items-center gap-1 border-l border-border-default pl-1">
            <span className="sr-only">Highlight</span>
            {PDF_HIGHLIGHT_COLORS.map((color) => (
              <button
                key={color.id}
                type="button"
                aria-label={`Highlight ${color.label}`}
                onClick={() => void handleCreateHighlight(color.id)}
                className="h-6 w-6 rounded-full border border-border-default"
                style={{ backgroundColor: color.swatch }}
              />
            ))}
          </div>
        ) : null}
        {overlappingHighlightIds.length > 0 ? (
          <button
            type="button"
            onClick={() => void handleRemoveHighlights()}
            aria-label="Remove highlight"
            className="inline-flex items-center gap-1 rounded px-2 py-1 hover:bg-surface-canvas"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Remove
          </button>
        ) : null}
        {textSelection ? (
          <button
            type="button"
            onClick={() => void handleSelectionCopy()}
            className="rounded px-2 py-1 hover:bg-surface-canvas"
          >
            Copy
          </button>
        ) : null}
        {selectionError ? (
          <span className="px-2 text-status-danger-fg">{selectionError}</span>
        ) : null}
      </div>
    );
  };

  const goToPage = useCallback(
    async (nextIndex: number) => {
      if (!sourceId || pageCount <= 0) return;
      const boundedIndex = clampPageIndex(nextIndex, pageCount);
      if (boundedIndex === pageIndexRef.current) return;
      pageIndexRef.current = boundedIndex;
      setPageIndex(boundedIndex);
      setShowPageJump(false);
      setSavingProgress(true);
      try {
        await putPdfProgress(sourceId, boundedIndex);
      } catch {
        // Reading can continue if the progress write fails; the next page turn retries.
      } finally {
        setSavingProgress(false);
      }
    },
    [pageCount, sourceId],
  );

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

    if (bestIndex !== pageIndexRef.current) {
      void goToPage(bestIndex);
    }
  }, [goToPage, pageCount, readerMode]);

  useEffect(() => {
    const root = readerViewportRef.current;
    if (readerMode !== "scroll" || !root) return undefined;

    const handleScroll = () => {
      if (scrollSyncFrameRef.current !== null) return;
      scrollSyncFrameRef.current = window.requestAnimationFrame(() => {
        scrollSyncFrameRef.current = null;
        syncScrollPageFromLayout();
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
    )
      return undefined;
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
            scrollPageVisibilityRef.current.set(
              entryIndex,
              entry.intersectionRatio,
            );
          } else {
            scrollPageVisibilityRef.current.delete(entryIndex);
          }
        });

        let nextIndex = pageIndexRef.current;
        let bestIntersectionRatio = 0;
        scrollPageVisibilityRef.current.forEach(
          (intersectionRatio, candidateIndex) => {
            if (intersectionRatio > bestIntersectionRatio) {
              nextIndex = candidateIndex;
              bestIntersectionRatio = intersectionRatio;
            }
          },
        );
        if (nextIndex !== pageIndexRef.current) void goToPage(nextIndex);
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
      scrollPageVisibilityRef.current.clear();
    };
  }, [goToPage, readerMode]);

  useEffect(() => {
    const root = thumbnailNavRef.current;
    if (!root || pageCount <= 0 || typeof IntersectionObserver === "undefined")
      return undefined;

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

        setLoadedThumbnailIndexes((previous) => {
          let changed = false;
          const next = new Set(previous);
          visibleIndexes.forEach((thumbnailIndex) => {
            const start = Math.max(
              0,
              thumbnailIndex - PDF_THUMBNAIL_RENDER_RADIUS,
            );
            const end = Math.min(
              pageCount - 1,
              thumbnailIndex + PDF_THUMBNAIL_RENDER_RADIUS,
            );
            for (let index = start; index <= end; index += 1) {
              if (!next.has(index)) {
                next.add(index);
                changed = true;
              }
            }
          });
          return changed ? next : previous;
        });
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
  }, [pageCount, sourceId]);

  useEffect(() => {
    thumbnailElementsRef.current
      .get(pageIndex)
      ?.scrollIntoView({ block: "nearest" });
  }, [pageIndex]);

  const jumpToPageFromPanel = useCallback(
    (nextIndex: number) => {
      const boundedIndex = clampPageIndex(nextIndex, pageCount);
      if (readerMode === "scroll") {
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
    setToolsMenuOpen(false);
    window.localStorage.setItem(PDF_READER_MODE_STORAGE_KEY, nextMode);
  }, []);

  const submitPageInput = useCallback(() => {
    const parsedPage = Number.parseInt(pageInput, 10);
    if (!Number.isFinite(parsedPage)) {
      setPageInput(String(clampPageIndex(pageIndex, pageCount) + 1));
      setShowPageJump(false);
      return;
    }
    setShowPageJump(false);
    void goToPage(parsedPage - 1);
  }, [goToPage, pageCount, pageIndex, pageInput]);

  const renderedPageWidth = useMemo(() => {
    const width = basePageWidth ?? currentPage?.width ?? 0;
    return width > 0 ? width * zoom : 0;
  }, [basePageWidth, currentPage?.width, zoom]);

  const canUsePageGutters = useMemo(() => {
    const hasActiveSelection = Boolean(
      textSelection ||
      highlightSelection ||
      window.getSelection()?.toString().trim(),
    );
    if (pageCount <= 1 || hasActiveSelection || toolsMenuOpen) return false;
    if (!readerViewportWidth || !renderedPageWidth) return true;
    if (renderedPageWidth > readerViewportWidth + 1) return false;
    return readerViewportWidth - renderedPageWidth >= PDF_GUTTER_MIN_SPACE;
  }, [
    highlightSelection,
    pageCount,
    readerViewportWidth,
    renderedPageWidth,
    textSelection,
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
      if (
        textSelection ||
        highlightSelection ||
        window.getSelection()?.toString().trim()
      )
        return;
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
  }, [goToPage, highlightSelection, pageIndex, textSelection]);

  const imageUrl =
    currentPage && sourceId
      ? buildContentAssetUrl(sourceId, currentPage.assetPath)
      : "";
  const aspectRatio =
    currentPage?.width && currentPage?.height
      ? `${currentPage.width} / ${currentPage.height}`
      : "4 / 5";
  const shouldWaitForPdfDocument = Boolean(
    bundle?.metadata?.document_asset_path && !pdfDocument && !pdfLoadError,
  );
  const shouldWaitForFitZoom = Boolean(
    pdfDocument &&
    zoomMode === "fit" &&
    readerViewportWidth > 0 &&
    !basePageWidth,
  );

  useEffect(() => {
    if (readerMode !== "scroll") {
      initialScrollAlignmentKeyRef.current = null;
      return undefined;
    }
    if (
      loading ||
      error ||
      shouldWaitForPdfDocument ||
      shouldWaitForFitZoom ||
      pageCount <= 0
    )
      return undefined;

    const alignmentKey = `${sourceId ?? "unknown"}:scroll`;
    if (initialScrollAlignmentKeyRef.current === alignmentKey) return undefined;
    initialScrollAlignmentKeyRef.current = alignmentKey;

    const frame = window.requestAnimationFrame(() => {
      scrollPageElementsRef.current
        .get(clampPageIndex(pageIndex, pageCount))
        ?.scrollIntoView({ block: "start" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [
    error,
    loading,
    pageCount,
    pageIndex,
    readerMode,
    shouldWaitForFitZoom,
    shouldWaitForPdfDocument,
    sourceId,
  ]);

  const isStudyToken = useCallback(
    (normalized: string) => {
      return studyWordSet.has(normalized);
    },
    [studyWordSet],
  );

  const markWordAsKnown = useCallback(
    async (word: string) => {
      const normalized = normalizeLookupText(word);
      if (!normalized) return;
      setSessionKnownWords((previous) => new Set(previous).add(normalized));
      closeInspector();
      try {
        await apiPut("/api/proficiency/word", {
          word: normalized,
          status: "mastered",
        });
        invalidateUnfamiliarItemsCache();
      } catch (markError) {
        console.error(
          "[PdfReaderView] Failed to mark word as known:",
          markError,
        );
      }
    },
    [closeInspector],
  );

  const scanCurrentPage = useCallback(async () => {
    if (!sourceId || !currentPage) return;
    setOcrStatus("scanning");
    try {
      const response = await scanPdfOcrPage(sourceId, currentPage.index);
      setOcrStatus(
        response.status === "ready" || response.status === "no_text"
          ? response.status
          : "failed",
      );
      setOcrResult(response.result ?? null);
    } catch {
      setOcrStatus("failed");
    }
  }, [currentPage, sourceId]);

  return (
    <div className="fixed inset-x-0 bottom-0 top-[var(--lumoralingo-titlebar-height,0px)] flex flex-col overflow-hidden overscroll-none bg-surface-canvas text-text-primary">
      <AppTopNav activeTab="sources" />
      <main className="relative flex min-h-0 flex-1 flex-col">
        <header
          aria-label="PDF reader header"
          className="relative grid shrink-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 border-b border-border-default bg-surface-card px-2 py-2 shadow-soft sm:gap-3 sm:px-5 sm:py-3"
        >
          <button
            type="button"
            onClick={() => navigate(-1)}
            className="relative z-10 inline-flex h-10 items-center gap-1 rounded-full border border-border-default bg-surface-canvas px-2 text-sm font-semibold text-text-secondary hover:text-text-primary sm:gap-2 sm:px-3"
          >
            <ChevronLeft className="h-4 w-4" />
            <span className="hidden sm:inline">Back</span>
          </button>
          <div
            data-testid="pdf-reader-title"
            className="pointer-events-none absolute left-1/2 top-1/2 z-0 min-w-0 max-w-[min(52vw,42rem)] -translate-x-1/2 -translate-y-1/2 justify-self-center text-center"
          >
            <h1 className="truncate text-base font-bold text-text-primary sm:text-lg">
              {bundle?.title || "PDF Reader"}
            </h1>
            {pageCount > 0 ? (
              <p className="text-xs font-semibold text-text-muted">
                Page {clampPageIndex(pageIndex, pageCount) + 1} of {pageCount}
                {savingProgress ? " - Saving" : ""}
              </p>
            ) : null}
          </div>
          <div className="relative z-10 flex items-center justify-self-end">
            <button
              type="button"
              aria-label="Reader tools"
              aria-expanded={toolsMenuOpen}
              onClick={() => setToolsMenuOpen((open) => !open)}
              className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-border-default bg-surface-canvas text-text-secondary hover:text-text-primary"
            >
              <SlidersHorizontal className="h-4 w-4" />
            </button>
            {toolsMenuOpen ? (
              <div
                role="group"
                aria-label="PDF reader tools"
                className="absolute right-0 top-full z-50 mt-2 grid w-56 grid-cols-3 gap-1 rounded-md border border-border-default bg-surface-card px-2 py-1 text-xs font-semibold text-text-primary shadow-card sm:flex sm:w-auto sm:max-w-none sm:grid-cols-none sm:items-center sm:justify-end"
              >
                <div
                  role="group"
                  aria-label="PDF reader mode"
                  className="col-span-2 grid h-8 grid-cols-2 overflow-hidden rounded border border-border-default bg-border-default sm:col-span-1 sm:flex sm:items-center"
                >
                  <button
                    type="button"
                    aria-label="Page mode"
                    aria-pressed={readerMode === "page"}
                    onClick={() => selectReaderMode("page")}
                    className={`inline-flex h-full items-center justify-center px-2 ${
                      readerMode === "page"
                        ? "bg-action-primary-bg text-text-inverse"
                        : "bg-surface-card text-text-secondary hover:bg-surface-canvas hover:text-text-primary"
                    }`}
                  >
                    Page
                  </button>
                  <button
                    type="button"
                    aria-label="Scroll mode"
                    aria-pressed={readerMode === "scroll"}
                    onClick={() => selectReaderMode("scroll")}
                    className={`inline-flex h-full items-center justify-center px-2 ${
                      readerMode === "scroll"
                        ? "bg-action-primary-bg text-text-inverse"
                        : "bg-surface-card text-text-secondary hover:bg-surface-canvas hover:text-text-primary"
                    }`}
                  >
                    Scroll
                  </button>
                </div>
                <div
                  className="hidden h-5 w-px bg-border-default sm:block"
                  aria-hidden="true"
                />
                <button
                  type="button"
                  aria-label="Scan page text"
                  disabled={
                    !currentPage ||
                    ocrStatus === "checking" ||
                    ocrStatus === "scanning"
                  }
                  onClick={() => void scanCurrentPage()}
                  className="inline-flex h-8 items-center justify-center gap-1 rounded border border-border-default bg-surface-canvas px-2 text-xs font-semibold text-text-secondary hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50 sm:justify-start"
                >
                  {ocrStatus === "scanning" ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <ScanText className="h-3.5 w-3.5" />
                  )}
                  <span>{ocrStatus === "scanning" ? "Scanning" : "Scan"}</span>
                </button>
                <div
                  className="hidden h-5 w-px bg-border-default sm:block"
                  aria-hidden="true"
                />
                <div className="col-span-3 grid grid-cols-4 items-center gap-1 sm:col-span-1 sm:flex sm:grid-cols-none">
                  <button
                    type="button"
                    aria-label="Zoom out"
                    onClick={() => {
                      setZoomMode("manual");
                      setZoom((value) => Math.max(0.75, value - 0.1));
                    }}
                    className="inline-flex h-8 w-8 items-center justify-center rounded text-text-secondary hover:bg-surface-canvas hover:text-text-primary"
                  >
                    <ZoomOut className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    aria-label="Zoom in"
                    onClick={() => {
                      setZoomMode("manual");
                      setZoom((value) => Math.min(PDF_MAX_ZOOM, value + 0.1));
                    }}
                    className="inline-flex h-8 w-8 items-center justify-center rounded text-text-secondary hover:bg-surface-canvas hover:text-text-primary"
                  >
                    <ZoomIn className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    aria-label="Fit width"
                    onClick={() => {
                      setZoomMode("fit");
                      setZoom(fitZoom ?? 1);
                    }}
                    className="inline-flex h-8 w-8 items-center justify-center rounded text-text-secondary hover:bg-surface-canvas hover:text-text-primary"
                  >
                    <Maximize2 className="h-4 w-4" />
                  </button>
                  <span className="inline-flex h-8 min-w-10 items-center justify-center rounded bg-surface-canvas px-1 text-center text-xs font-semibold text-text-muted sm:bg-transparent">
                    {Math.round(zoom * 100)}%
                  </span>
                </div>
              </div>
            ) : null}
          </div>
        </header>

        {sourceId && pageCount > 0 ? (
          <nav
            ref={thumbnailNavRef}
            aria-label="PDF page thumbnails"
            className="hidden lg:absolute lg:bottom-0 lg:left-0 lg:top-[57px] lg:z-20 lg:flex lg:w-28 lg:flex-col lg:gap-2 lg:overflow-y-auto lg:border-r lg:border-border-default lg:bg-surface-card/95 lg:p-2 lg:shadow-soft"
          >
            {scrollPageIndexes.map((thumbnailIndex) => {
              const thumbnailPage = pages[thumbnailIndex] ?? {
                index: thumbnailIndex,
                assetPath: `pages/${thumbnailIndex}`,
                alt: `Page ${thumbnailIndex + 1}`,
              };
              return (
                <button
                  key={thumbnailIndex}
                  type="button"
                  ref={(element) => {
                    if (element) {
                      thumbnailElementsRef.current.set(thumbnailIndex, element);
                    } else {
                      thumbnailElementsRef.current.delete(thumbnailIndex);
                    }
                  }}
                  data-pdf-thumbnail-index={thumbnailIndex}
                  aria-label={`Page thumbnail ${thumbnailIndex + 1}`}
                  aria-current={
                    thumbnailIndex === pageIndex ? "page" : undefined
                  }
                  onClick={() => jumpToPageFromPanel(thumbnailIndex)}
                  className={`rounded-md border p-1 text-left text-[11px] font-semibold transition-colors ${
                    thumbnailIndex === pageIndex
                      ? "border-action-primary-bg bg-action-primary-bg/10 text-text-primary"
                      : "border-border-default bg-surface-canvas text-text-muted hover:text-text-primary"
                  }`}
                >
                  {shouldRenderThumbnailImage(thumbnailIndex) ? (
                    <img
                      src={buildContentAssetUrl(
                        sourceId,
                        thumbnailPage.assetPath,
                      )}
                      alt={`Page ${thumbnailIndex + 1} thumbnail`}
                      className="mb-1 aspect-[4/5] w-full rounded-sm border border-border-default bg-surface-card object-cover"
                      draggable={false}
                    />
                  ) : (
                    <div
                      aria-hidden="true"
                      className="mb-1 aspect-[4/5] w-full rounded-sm border border-border-default bg-surface-card"
                    />
                  )}
                  <span>Page {thumbnailIndex + 1}</span>
                </button>
              );
            })}
          </nav>
        ) : null}

        <aside className="pointer-events-none absolute bottom-[calc(var(--app-mobile-bottom-nav-height,3.9rem)+env(safe-area-inset-bottom)+0.5rem)] right-0 top-[57px] z-40 flex items-start sm:top-[65px] lg:bottom-0">
          {highlightsOpen ? (
            <div
              role="region"
              aria-label="PDF highlights"
              data-pdf-highlights-panel="true"
              className="pointer-events-auto mr-3 mt-3 max-h-[calc(100%-1.5rem)] w-[min(21rem,86vw)] overflow-y-auto rounded-md border border-border-default bg-surface-card/95 p-2 shadow-card backdrop-blur-xl sm:mr-4 sm:w-72"
            >
              <div
                data-testid="pdf-highlights-panel-header"
                className="sticky top-0 z-10 mb-2 flex items-center justify-between gap-2 rounded bg-surface-card/95 px-1 pb-2"
              >
                <h2 className="text-xs font-bold uppercase tracking-normal text-text-muted">
                  Highlights
                </h2>
                <button
                  type="button"
                  aria-label="Close highlights"
                  aria-expanded="true"
                  onClick={() => {
                    setPendingDeleteHighlightId(null);
                    setHighlightsOpen(false);
                  }}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-full text-text-secondary hover:bg-surface-canvas hover:text-text-primary"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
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
                            className="group relative rounded pr-10 hover:bg-surface-canvas"
                          >
                            <button
                              type="button"
                              aria-label={`Highlight ${highlight.id} on page ${highlight.pageIndex + 1}`}
                              onClick={() => {
                                setPendingDeleteHighlightId(null);
                                jumpToPageFromPanel(highlight.pageIndex);
                              }}
                              className="flex w-full items-start gap-2 rounded px-2 py-1.5 text-left text-xs font-semibold text-text-secondary hover:text-text-primary"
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
                                  void handlePanelDeleteHighlight(highlight.id);
                                  return;
                                }
                                setPendingDeleteHighlightId(highlight.id);
                              }}
                              className="absolute right-0 top-0 inline-flex h-9 w-9 items-center justify-center rounded-full text-text-muted transition-colors hover:bg-surface-card hover:text-status-error-fg"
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
          ) : (
            <button
              type="button"
              aria-label="Highlights"
              aria-expanded="false"
              data-pdf-highlights-tab="true"
              onClick={() => setHighlightsOpen(true)}
              title="Highlights"
              className="pointer-events-auto absolute right-0 top-1/2 inline-flex h-12 w-10 -translate-y-1/2 items-center justify-center rounded-l-md border border-r-0 border-border-default bg-surface-card/95 text-text-secondary shadow-card backdrop-blur-xl hover:bg-surface-canvas hover:text-text-primary"
            >
              <Highlighter className="h-4 w-4" />
            </button>
          )}
        </aside>

        <section
          ref={readerViewportRef}
          data-pdf-reader-viewport="true"
          className={`relative flex min-h-0 flex-1 overflow-auto overscroll-y-contain bg-surface-canvas ${
            readerMode === "scroll"
              ? "items-stretch justify-start p-0"
              : "items-start justify-center p-3 pb-[calc(var(--app-mobile-bottom-nav-height,3.9rem)+5rem)] sm:p-6 sm:pb-24"
          }`}
        >
          {readerMode === "scroll" ? (
            <div
              role="region"
              aria-label="PDF continuous scroll"
              className="flex w-full flex-col items-center gap-5 px-3 py-6 sm:px-6"
            >
              {loading ? (
                <div
                  className="inline-flex items-center gap-2 text-sm text-text-muted"
                  role="status"
                >
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Loading PDF...
                </div>
              ) : error ? (
                <div className="rounded-lg border border-border-default bg-surface-card p-4 text-sm text-text-muted shadow-soft">
                  {error}
                </div>
              ) : shouldWaitForFitZoom || shouldWaitForPdfDocument ? (
                <div className="inline-flex min-h-80 min-w-72 items-center justify-center gap-2 rounded-lg border border-border-default bg-surface-card px-4 text-sm font-semibold text-text-muted shadow-soft">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Loading PDF document...
                </div>
              ) : pdfDocument && pageCount > 0 ? (
                scrollPageIndexes.map((scrollPageIndex) => {
                  const scrollPage = pages[scrollPageIndex] ?? {
                    index: scrollPageIndex,
                    assetPath: `pages/${scrollPageIndex}`,
                    width: currentPage?.width,
                    height: currentPage?.height,
                    alt: `Page ${scrollPageIndex + 1}`,
                  };
                  const shouldMountPage =
                    Math.abs(scrollPageIndex - pageIndex) <=
                    PDF_SCROLL_RENDER_RADIUS;
                  const placeholderWidth = Math.min(
                    readerViewportWidth || PDF_FIT_WIDTH_MAX,
                    PDF_FIT_WIDTH_MAX,
                  );
                  const placeholderHeight =
                    scrollPage.width && scrollPage.height
                      ? (placeholderWidth * scrollPage.height) /
                        scrollPage.width
                      : placeholderWidth * 1.25;
                  return (
                    <div
                      key={scrollPageIndex}
                      ref={(element) => {
                        if (element) {
                          scrollPageElementsRef.current.set(
                            scrollPageIndex,
                            element,
                          );
                        } else {
                          scrollPageElementsRef.current.delete(scrollPageIndex);
                        }
                      }}
                      data-pdf-scroll-page-index={scrollPageIndex}
                      className="flex w-full justify-center"
                    >
                      {shouldMountPage ? (
                        <div
                          data-pdf-page-frame="true"
                          className="relative mx-auto min-w-fit"
                        >
                          <PdfJsPage
                            pdfDocument={pdfDocument}
                            pageNumber={scrollPageIndex + 1}
                            scale={zoom}
                            studyWords={studyWordSet}
                            onTextSelection={(selection) => {
                              setTextSelection(selection);
                              setHighlightSelection(null);
                              setSelectionError(null);
                            }}
                            savedHighlights={savedHighlights}
                            activeSelection={
                              textSelection?.pageIndex === scrollPageIndex
                                ? textSelection
                                : null
                            }
                            onSavedHighlightClick={(selection) => {
                              setTextSelection(null);
                              setHighlightSelection(selection);
                              setSelectionError(null);
                              window.getSelection()?.removeAllRanges();
                            }}
                            onRenderError={(renderError) => {
                              setPdfLoadError(
                                renderError instanceof Error
                                  ? renderError.message
                                  : "PDF page render failed.",
                              );
                            }}
                          />
                          {renderSelectionMenu(scrollPageIndex)}
                        </div>
                      ) : (
                        <div
                          aria-label={`PDF page ${scrollPageIndex + 1} placeholder`}
                          className="flex items-center justify-center rounded-md border border-border-default bg-surface-card text-xs font-semibold text-text-muted shadow-soft"
                          style={{
                            width: placeholderWidth,
                            height: placeholderHeight,
                          }}
                        >
                          Page {scrollPageIndex + 1}
                        </div>
                      )}
                    </div>
                  );
                })
              ) : (
                <div className="rounded-lg border border-border-default bg-surface-card p-4 text-sm text-text-muted shadow-soft">
                  No PDF pages are available.
                </div>
              )}
            </div>
          ) : (
            <>
              <button
                type="button"
                aria-label="Previous page gutter"
                disabled={
                  !canUsePageGutters || pageIndex <= 0 || pageCount <= 0
                }
                onPointerDown={handleGutterPointerDown}
                onPointerUp={(event) => handleGutterPointerUp(event, -1)}
                onPointerCancel={() => {
                  pageGutterPointerRef.current = null;
                }}
                className="absolute inset-y-0 left-0 z-10 w-[18%] cursor-pointer bg-transparent outline-none transition-colors hover:bg-surface-card/30 focus:bg-surface-card/30 disabled:pointer-events-none disabled:cursor-default disabled:hover:bg-transparent"
              />
              <button
                type="button"
                aria-label="Next page gutter"
                disabled={
                  !canUsePageGutters ||
                  pageIndex >= pageCount - 1 ||
                  pageCount <= 0
                }
                onPointerDown={handleGutterPointerDown}
                onPointerUp={(event) => handleGutterPointerUp(event, 1)}
                onPointerCancel={() => {
                  pageGutterPointerRef.current = null;
                }}
                className="absolute inset-y-0 right-0 z-10 w-[18%] cursor-pointer bg-transparent outline-none transition-colors hover:bg-surface-card/30 focus:bg-surface-card/30 disabled:pointer-events-none disabled:cursor-default disabled:hover:bg-transparent"
              />
              {loading ? (
                <div
                  className="inline-flex items-center gap-2 text-sm text-text-muted"
                  role="status"
                >
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Loading PDF...
                </div>
              ) : error ? (
                <div className="rounded-lg border border-border-default bg-surface-card p-4 text-sm text-text-muted shadow-soft">
                  {error}
                </div>
              ) : currentPage ? (
                shouldWaitForFitZoom ? (
                  <div className="inline-flex min-h-80 min-w-72 items-center justify-center gap-2 rounded-lg border border-border-default bg-surface-card px-4 text-sm font-semibold text-text-muted shadow-soft">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Loading PDF document...
                  </div>
                ) : pdfDocument ? (
                  <div
                    data-pdf-page-frame="true"
                    className="relative mx-auto my-auto min-w-fit"
                  >
                    <PdfJsPage
                      pdfDocument={pdfDocument}
                      pageNumber={clampPageIndex(pageIndex, pageCount) + 1}
                      scale={zoom}
                      studyWords={studyWordSet}
                      onTextSelection={(selection) => {
                        setTextSelection(selection);
                        setHighlightSelection(null);
                        setSelectionError(null);
                      }}
                      savedHighlights={savedHighlights}
                      activeSelection={
                        textSelection?.pageIndex ===
                        clampPageIndex(pageIndex, pageCount)
                          ? textSelection
                          : null
                      }
                      onSavedHighlightClick={(selection) => {
                        setTextSelection(null);
                        setHighlightSelection(selection);
                        setSelectionError(null);
                        window.getSelection()?.removeAllRanges();
                      }}
                      onRenderError={(renderError) => {
                        setPdfLoadError(
                          renderError instanceof Error
                            ? renderError.message
                            : "PDF page render failed.",
                        );
                      }}
                    />
                    {renderSelectionMenu()}
                    {ocrResult?.status === "ready" &&
                    ocrResult.regions?.length ? (
                      <div
                        className="absolute inset-0"
                        aria-label="PDF OCR text layer"
                      >
                        {ocrResult.regions.map((region) => {
                          const bbox = region.bbox;
                          const style =
                            bbox &&
                            ocrResult.image_width &&
                            ocrResult.image_height
                              ? {
                                  left: `${(bbox.x / ocrResult.image_width) * 100}%`,
                                  top: `${(bbox.y / ocrResult.image_height) * 100}%`,
                                  width: `${(bbox.width / ocrResult.image_width) * 100}%`,
                                  height: `${(bbox.height / ocrResult.image_height) * 100}%`,
                                }
                              : undefined;
                          return (
                            <button
                              key={region.id}
                              type="button"
                              aria-label={region.text}
                              onClick={() => {
                                if (!sourceId) return;
                                handlePdfTextLookup(
                                  region.text,
                                  region.text,
                                  region.text,
                                );
                              }}
                              className="absolute overflow-hidden rounded-sm bg-action-primary-bg/20 text-transparent outline-none transition-colors hover:bg-action-primary-bg/35 focus:ring-2 focus:ring-action-primary-bg/40"
                              style={style}
                            >
                              {region.text}
                            </button>
                          );
                        })}
                      </div>
                    ) : null}
                  </div>
                ) : shouldWaitForPdfDocument ? (
                  <div className="inline-flex min-h-80 min-w-72 items-center justify-center gap-2 rounded-lg border border-border-default bg-surface-card px-4 text-sm font-semibold text-text-muted shadow-soft">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Loading PDF document...
                  </div>
                ) : (
                  <div
                    className="relative w-full max-w-[min(100%,56rem)] overflow-hidden rounded-lg border border-border-default bg-surface-card shadow-card"
                    style={{ aspectRatio }}
                  >
                    <img
                      src={imageUrl}
                      alt={currentPage.alt || `Page ${currentPage.index + 1}`}
                      className="h-full w-full object-contain"
                      draggable={false}
                    />
                    {pdfLoadError ? (
                      <div className="absolute left-3 top-3 rounded-md border border-border-default bg-surface-card/95 px-3 py-2 text-xs font-semibold text-text-muted shadow-soft">
                        PDF.js unavailable; using fallback page image.
                      </div>
                    ) : null}
                    {currentTextPage?.spans?.length ? (
                      <div
                        className="absolute inset-0"
                        aria-label="PDF text layer"
                      >
                        {currentTextPage.spans.flatMap((span) =>
                          (span.tokens || []).map((token) => {
                            const normalized = normalizeLookupText(
                              token.normalized || token.text,
                            );
                            const bbox = token.bbox || span.bbox;
                            const highlighted = normalized
                              ? isStudyToken(normalized)
                              : false;
                            const style =
                              bbox && currentPage.width && currentPage.height
                                ? {
                                    left: `${(bbox.x / currentPage.width) * 100}%`,
                                    top: `${(bbox.y / currentPage.height) * 100}%`,
                                    width: `${(bbox.width / currentPage.width) * 100}%`,
                                    height: `${(bbox.height / currentPage.height) * 100}%`,
                                  }
                                : undefined;
                            return (
                              <button
                                key={token.id}
                                type="button"
                                data-study-highlight={
                                  highlighted ? "true" : "false"
                                }
                                aria-label={token.text}
                                onClick={() => {
                                  if (!sourceId) return;
                                  handlePdfTextLookup(
                                    token.text,
                                    span.text,
                                    normalized || token.text,
                                  );
                                }}
                                className={`absolute overflow-hidden rounded-sm text-transparent outline-none transition-colors focus:ring-2 focus:ring-action-primary-bg/40 ${
                                  highlighted
                                    ? "bg-status-warning-fg/30 hover:bg-status-warning-fg/45"
                                    : "bg-transparent hover:bg-action-primary-bg/15"
                                }`}
                                style={style}
                              >
                                {token.text}
                              </button>
                            );
                          }),
                        )}
                      </div>
                    ) : null}
                  </div>
                )
              ) : (
                <div className="rounded-lg border border-border-default bg-surface-card p-4 text-sm text-text-muted shadow-soft">
                  No PDF pages are available.
                </div>
              )}
              {ocrStatus === "ready" ||
              ocrStatus === "no_text" ||
              ocrStatus === "scanning" ||
              ocrStatus === "unavailable" ||
              ocrStatus === "failed" ? (
                <div className="pointer-events-none absolute right-3 top-3 z-20 rounded-full border border-border-default bg-surface-card/95 px-3 py-1 text-xs font-semibold text-text-muted shadow-soft backdrop-blur-xl sm:right-5 sm:top-5">
                  {ocrStatus === "ready"
                    ? "OCR ready"
                    : ocrStatus === "no_text"
                      ? "No OCR text"
                      : ocrStatus === "scanning"
                        ? "OCR scanning"
                        : ocrStatus === "unavailable"
                          ? "OCR unavailable"
                          : "OCR failed"}
                </div>
              ) : null}
            </>
          )}
        </section>
        {readerMode === "page" ? (
          <nav
            aria-label="PDF page navigation"
            className="pointer-events-none absolute inset-x-0 bottom-[calc(var(--app-mobile-bottom-nav-height,3.9rem)+env(safe-area-inset-bottom)+0.5rem)] z-30 flex justify-center px-3 lg:bottom-4"
          >
            <div className="pointer-events-auto flex items-center gap-1 rounded-full border border-border-default bg-surface-card/95 px-1.5 py-1.5 shadow-card backdrop-blur-xl sm:gap-2 sm:px-2 sm:py-2">
              <button
                type="button"
                aria-label="Previous page"
                disabled={pageIndex <= 0 || pageCount <= 0}
                onClick={() => void goToPage(pageIndex - 1)}
                className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-border-default bg-surface-canvas text-text-secondary hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50 sm:h-11 sm:w-11"
              >
                <ChevronLeft className="h-4 w-4 sm:h-5 sm:w-5" />
              </button>
              {showPageJump ? (
                <label className="inline-flex items-center gap-1.5 rounded-full bg-surface-canvas px-2 py-1 text-[11px] font-semibold text-text-muted sm:gap-2 sm:px-3 sm:text-xs">
                  <span>Page</span>
                  <input
                    aria-label="Jump to page"
                    inputMode="numeric"
                    autoFocus
                    value={pageInput}
                    disabled={pageCount <= 0}
                    onChange={(event) => setPageInput(event.target.value)}
                    onBlur={submitPageInput}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        submitPageInput();
                      } else if (event.key === "Escape") {
                        event.preventDefault();
                        setShowPageJump(false);
                        setPageInput(
                          String(clampPageIndex(pageIndex, pageCount) + 1),
                        );
                      }
                    }}
                    className="h-8 w-14 rounded-md border border-border-default bg-surface-card px-2 text-center text-xs font-semibold text-text-primary outline-none focus:border-action-primary-bg disabled:opacity-50 sm:h-9 sm:w-16 sm:text-sm"
                  />
                </label>
              ) : (
                <button
                  type="button"
                  aria-label="Open page jump"
                  disabled={pageCount <= 0}
                  onClick={() => setShowPageJump(true)}
                  className="min-w-20 rounded-full px-2.5 py-1.5 text-center text-xs font-semibold text-text-secondary hover:bg-surface-canvas hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50 sm:min-w-24 sm:px-3 sm:py-2 sm:text-sm"
                >
                  {pageCount > 0
                    ? `${clampPageIndex(pageIndex, pageCount) + 1} / ${pageCount}`
                    : "0 / 0"}
                </button>
              )}
              <button
                type="button"
                aria-label="Next page"
                disabled={pageIndex >= pageCount - 1 || pageCount <= 0}
                onClick={() => void goToPage(pageIndex + 1)}
                className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-border-default bg-action-primary-bg text-text-inverse hover:bg-action-primary-bg/90 disabled:cursor-not-allowed disabled:opacity-50 sm:h-11 sm:w-11"
              >
                <ChevronRight className="h-4 w-4 sm:h-5 sm:w-5" />
              </button>
            </div>
          </nav>
        ) : null}
      </main>
      <WordInspector
        selectedWord={selectedWord}
        inspectorData={inspectorData}
        isInspecting={isInspecting}
        onClose={closeInspector}
        onPlayAudio={() => undefined}
        onLookupTerm={(term, origin) =>
          handlePdfTextLookup(
            term,
            currentSentenceContext || term,
            term,
            origin,
          )
        }
        currentSentenceContext={currentSentenceContext}
        contextExplanation={contextExplanation}
        isExplaining={isExplaining}
        isPhrase={isPhrase}
        onExplainStyle={changeExplainStyle}
        currentStyle={explainStyle}
        generatedImage={generatedImage}
        isGeneratingImage={isGeneratingImage}
        canGenerateImage={!!imagePrompt}
        onGenerateImage={generateImage}
        onMarkAsKnown={markWordAsKnown}
        lookupSourceMeta={{ sourceType: "pdf", sourceId }}
        contextualLookupSessionKey={contextualLookupSession?.key}
        conversation={contextualLookupSession ? conversation : undefined}
      />
    </div>
  );
}
