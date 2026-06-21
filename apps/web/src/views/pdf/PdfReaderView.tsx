import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Loader2, Maximize2, ZoomIn, ZoomOut } from "lucide-react";
import { useNavigate, useParams } from "react-router-dom";
import { useWordExplainer } from "@lumoralingo/shared";

import AppTopNav from "../../components/layout/AppTopNav";
import {
  getPdfBundle,
  getPdfOcrStatus,
  getPdfProgress,
  putPdfProgress,
  scanPdfOcrPage,
  type PdfBundle,
} from "../../api/pdf";
import { getUnfamiliarItems, invalidateUnfamiliarItemsCache } from "../../api/client";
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
import { loadPdfDocument } from "./pdfDocumentLoader";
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

const normalizePdfPages = (bundle: PdfBundle): PdfPage[] => {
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

const clampPageIndex = (value: number, pageCount: number) => {
  if (pageCount <= 0) return 0;
  return Math.min(Math.max(0, value), pageCount - 1);
};

const normalizeLookupText = (value: string) =>
  value.toLowerCase().trim().replace(/\s+/g, " ");

const PDF_JS_STUDY_HIGHLIGHTS = new Set<string>();
const PDF_FIT_WIDTH_MAX = 860;
const PDF_MIN_ZOOM = 0.5;
const PDF_MAX_ZOOM = 1.75;

const clampPdfZoom = (value: number) => Math.min(Math.max(value, PDF_MIN_ZOOM), PDF_MAX_ZOOM);

const HIGHLIGHT_COLORS: Array<{ id: ContentAnnotationColor; label: string }> = [
  { id: "yellow", label: "Yellow" },
  { id: "green", label: "Green" },
  { id: "blue", label: "Blue" },
  { id: "pink", label: "Pink" },
  { id: "purple", label: "Purple" },
];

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
  const sourceId = itemId ? `pdf:${itemId}:0` : null;
  const [bundle, setBundle] = useState<PdfBundle | null>(null);
  const [pdfDocument, setPdfDocument] = useState<(PdfDocumentProxyLike & { numPages?: number }) | null>(null);
  const [pdfLoadError, setPdfLoadError] = useState<string | null>(null);
  const [pageIndex, setPageIndex] = useState(0);
  const [pageInput, setPageInput] = useState("1");
  const [zoom, setZoom] = useState(1);
  const [studyWordSet, setStudyWordSet] = useState<Set<string>>(() => new Set());
  const [studyPhraseSet, setStudyPhraseSet] = useState<Set<string>>(() => new Set());
  const [ocrStatus, setOcrStatus] = useState<
    "missing" | "checking" | "scanning" | "ready" | "no_text" | "failed" | "unavailable"
  >("missing");
  const [ocrResult, setOcrResult] = useState<ContentOcrResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [savingProgress, setSavingProgress] = useState(false);
  const [annotations, setAnnotations] = useState<ContentAnnotation[]>([]);
  const [textSelection, setTextSelection] = useState<PdfTextSelection | null>(null);
  const [highlightSelection, setHighlightSelection] = useState<PdfSavedHighlightClick | null>(null);
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const [readerViewportWidth, setReaderViewportWidth] = useState(0);
  const [basePageWidth, setBasePageWidth] = useState<number | null>(null);
  const [zoomMode, setZoomMode] = useState<"fit" | "manual">("fit");

  const pages = useMemo(() => (bundle ? normalizePdfPages(bundle) : []), [bundle]);
  const pageCount = pages.length || pdfDocument?.numPages || bundle?.metadata?.page_count || 0;
  const currentPage = pages[clampPageIndex(pageIndex, pages.length)] ?? (
    pageCount > 0
      ? {
          index: clampPageIndex(pageIndex, pageCount),
          assetPath: `pages/${clampPageIndex(pageIndex, pageCount)}`,
          alt: `Page ${clampPageIndex(pageIndex, pageCount) + 1}`,
        }
      : null
  );
  const currentTextPage = useMemo(() => {
    const textPages = bundle?.metadata?.text_layer?.pages || [];
    return textPages.find((page) => page.page_index === currentPage?.index) ?? null;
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
    handleWordClick,
    closeInspector,
    changeExplainStyle,
    generatedImage,
    isGeneratingImage,
    imagePrompt,
    generateImage,
  } = useWordExplainer({ logLookups: true });

  useEffect(() => {
    if (!sourceId) {
      setError("Missing PDF item.");
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    Promise.all([getPdfBundle(sourceId), getPdfProgress(sourceId).catch(() => null)])
      .then(([nextBundle, progress]) => {
        if (cancelled) return;
        const nextPages = normalizePdfPages(nextBundle);
        const progressIndex = progress?.anchor?.kind === "page" ? progress.anchor.index : 0;
        setBundle(nextBundle);
        setPageIndex(clampPageIndex(progressIndex, nextPages.length || nextBundle.metadata?.page_count || 0));
      })
      .catch((nextError) => {
        if (cancelled) return;
        setError(nextError instanceof Error ? nextError.message : "Failed to load PDF.");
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
    let cancelled = false;
    getUnfamiliarItems("all", "recent", 500, 0)
      .then((response) => {
        if (cancelled) return;
        const nextWordSet = new Set<string>();
        const nextPhraseSet = new Set<string>();
        (response.items || []).forEach((item) => {
          const normalized = normalizeLookupText(item.text || "");
          if (!normalized) return;
          if (item.item_type === "phrase" || normalized.includes(" ")) {
            nextPhraseSet.add(normalized);
            return;
          }
          nextWordSet.add(normalized);
        });
        setStudyWordSet(nextWordSet);
        setStudyPhraseSet(nextPhraseSet);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!sourceId || !currentPage) return;
    let cancelled = false;
    setOcrStatus("checking");
    setOcrResult(null);
    getPdfOcrStatus(sourceId, currentPage.index)
      .then((response) => {
        if (cancelled) return;
        setOcrStatus(response.status === "ready" || response.status === "no_text" ? response.status : "missing");
        setOcrResult(response.result ?? null);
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
    setPdfLoadError(null);
    loadPdfDocument(sourceId, documentAssetPath)
      .then((documentProxy) => {
        if (!cancelled) {
          setPdfDocument(documentProxy as unknown as PdfDocumentProxyLike & { numPages?: number });
        }
      })
      .catch((loadError) => {
        if (!cancelled) {
          setPdfDocument(null);
          setPdfLoadError(loadError instanceof Error ? loadError.message : "PDF.js document load failed.");
          console.error("[PdfReaderView] Failed to load PDF.js document:", loadError);
        }
      });

    return () => {
      cancelled = true;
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
  }, [sourceId]);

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
      if (event.target instanceof Element && event.target.closest("[data-pdf-selection-menu]")) {
        return;
      }
      clearTextSelection();
    };
    window.addEventListener("mousedown", handleMouseDown);
    return () => window.removeEventListener("mousedown", handleMouseDown);
  }, [clearTextSelection, highlightSelection, textSelection]);

  const handlePdfTextLookup = useCallback(
    (text: string, context: string) => {
      if (!sourceId) return;
      const normalized = normalizeLookupText(text);
      handleWordClick(text, context, normalized || text, {
        sourceType: "pdf",
        sourceId,
      });
    },
    [handleWordClick, sourceId],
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
            normalizedRects.some((selectionRect) => rectsOverlap(selectionRect, annotationRect)),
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
        });
        setAnnotations((previous) => [...previous, created]);
        clearTextSelection();
      } catch {
        setSelectionError("Highlight failed.");
      }
    },
    [clearTextSelection, normalizeSelectionRects, sourceId, textSelection],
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

  const selectionMenuAnchor = textSelection?.menuAnchor ?? highlightSelection?.menuAnchor ?? null;

  const goToPage = useCallback(
    async (nextIndex: number) => {
      if (!sourceId || pageCount <= 0) return;
      const boundedIndex = clampPageIndex(nextIndex, pageCount);
      setPageIndex(boundedIndex);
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

  const submitPageInput = useCallback(() => {
    const parsedPage = Number.parseInt(pageInput, 10);
    if (!Number.isFinite(parsedPage)) {
      setPageInput(String(clampPageIndex(pageIndex, pageCount) + 1));
      return;
    }
    void goToPage(parsedPage - 1);
  }, [goToPage, pageCount, pageIndex, pageInput]);

  const imageUrl = currentPage && sourceId
    ? buildContentAssetUrl(sourceId, currentPage.assetPath)
    : "";
  const aspectRatio = currentPage?.width && currentPage?.height
    ? `${currentPage.width} / ${currentPage.height}`
    : "4 / 5";
  const shouldWaitForPdfDocument = Boolean(
    bundle?.metadata?.document_asset_path && !pdfDocument && !pdfLoadError,
  );
  const shouldWaitForFitZoom = Boolean(pdfDocument && zoomMode === "fit" && readerViewportWidth > 0 && !basePageWidth);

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
      setStudyWordSet((previous) => {
        if (!previous.has(normalized)) return previous;
        const next = new Set(previous);
        next.delete(normalized);
        return next;
      });
      setStudyPhraseSet((previous) => {
        if (!previous.has(normalized)) return previous;
        const next = new Set(previous);
        next.delete(normalized);
        return next;
      });
      closeInspector();
      try {
        await apiPut("/api/proficiency/word", {
          word: normalized,
          status: "mastered",
        });
        invalidateUnfamiliarItemsCache();
      } catch (markError) {
        console.error("[PdfReaderView] Failed to mark word as known:", markError);
      }
    },
    [closeInspector],
  );

  const scanCurrentPage = useCallback(async () => {
    if (!sourceId || !currentPage) return;
    setOcrStatus("scanning");
    try {
      const response = await scanPdfOcrPage(sourceId, currentPage.index);
      setOcrStatus(response.status === "ready" || response.status === "no_text" ? response.status : "failed");
      setOcrResult(response.result ?? null);
    } catch {
      setOcrStatus("failed");
    }
  }, [currentPage, sourceId]);

  return (
    <div className="flex h-safe-viewport flex-col overflow-hidden bg-surface-canvas text-text-primary">
      <AppTopNav activeTab="sources" />
      <main className="flex min-h-0 flex-1 flex-col">
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border-default bg-surface-card px-3 py-3 shadow-soft sm:px-5">
          <button
            type="button"
            onClick={() => navigate(-1)}
            className="inline-flex h-10 items-center gap-2 rounded-full border border-border-default bg-surface-canvas px-3 text-sm font-semibold text-text-secondary hover:text-text-primary"
          >
            <ChevronLeft className="h-4 w-4" />
            <span>Back</span>
          </button>
          <div className="min-w-0 text-center">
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
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label="Scan page text"
              disabled={!currentPage || ocrStatus === "checking" || ocrStatus === "scanning"}
              onClick={() => void scanCurrentPage()}
              className="inline-flex h-10 items-center rounded-full border border-border-default bg-surface-canvas px-3 text-xs font-semibold text-text-secondary hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50"
            >
              {ocrStatus === "scanning" ? "Scanning" : "OCR"}
            </button>
            <button
              type="button"
              aria-label="Zoom out"
              onClick={() => {
                setZoomMode("manual");
                setZoom((value) => Math.max(0.75, value - 0.1));
              }}
              className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-border-default bg-surface-canvas text-text-secondary hover:text-text-primary"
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
              className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-border-default bg-surface-canvas text-text-secondary hover:text-text-primary"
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
              className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-border-default bg-surface-canvas text-text-secondary hover:text-text-primary"
            >
              <Maximize2 className="h-4 w-4" />
            </button>
            <span className="min-w-12 text-center text-xs font-semibold text-text-muted">
              {Math.round(zoom * 100)}%
            </span>
          </div>
        </header>

        <section
          ref={readerViewportRef}
          data-pdf-reader-viewport="true"
          className="relative flex min-h-0 flex-1 items-start justify-center overflow-auto bg-surface-canvas p-3 sm:p-6"
        >
          {loading ? (
            <div className="inline-flex items-center gap-2 text-sm text-text-muted" role="status">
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
              <div className="relative mx-auto min-w-fit">
                <PdfJsPage
                  pdfDocument={pdfDocument}
                  pageNumber={clampPageIndex(pageIndex, pageCount) + 1}
                  scale={zoom}
                  studyWords={PDF_JS_STUDY_HIGHLIGHTS}
                  onTextSelection={(selection) => {
                    setTextSelection(selection);
                    setHighlightSelection(null);
                    setSelectionError(null);
                  }}
                  savedHighlights={savedHighlights}
                  onSavedHighlightClick={(selection) => {
                    setTextSelection(null);
                    setHighlightSelection(selection);
                    setSelectionError(null);
                    window.getSelection()?.removeAllRanges();
                  }}
                  onRenderError={(renderError) => {
                    setPdfLoadError(renderError instanceof Error ? renderError.message : "PDF page render failed.");
                  }}
                />
                {selectionMenuAnchor ? (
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
                        className="rounded px-2 py-1 hover:bg-surface-canvas"
                      >
                        Lookup
                      </button>
                    ) : null}
                    {textSelection ? (
                      <div className="flex items-center gap-1 border-l border-border-default pl-1">
                        <span className="sr-only">Highlight</span>
                        <button
                          type="button"
                          className="rounded px-2 py-1 hover:bg-surface-canvas"
                          aria-label="Highlight"
                          onClick={() => void handleCreateHighlight("yellow")}
                        >
                          Highlight
                        </button>
                        {HIGHLIGHT_COLORS.map((color) => (
                          <button
                            key={color.id}
                            type="button"
                            aria-label={color.label}
                            onClick={() => void handleCreateHighlight(color.id)}
                            className="h-6 w-6 rounded-full border border-border-default"
                            style={{
                              backgroundColor:
                                color.id === "yellow"
                                  ? "#facc15"
                                  : color.id === "green"
                                    ? "#34d399"
                                    : color.id === "blue"
                                      ? "#60a5fa"
                                      : color.id === "pink"
                                        ? "#f472b6"
                                        : "#a78bfa",
                            }}
                          />
                        ))}
                      </div>
                    ) : null}
                    {overlappingHighlightIds.length > 0 ? (
                      <button
                        type="button"
                        onClick={() => void handleRemoveHighlights()}
                        className="rounded px-2 py-1 hover:bg-surface-canvas"
                      >
                        Remove highlight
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
                ) : null}
                {ocrResult?.status === "ready" && ocrResult.regions?.length ? (
                  <div className="absolute inset-0" aria-label="PDF OCR text layer">
                    {ocrResult.regions.map((region) => {
                      const bbox = region.bbox;
                      const style = bbox && ocrResult.image_width && ocrResult.image_height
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
                            handleWordClick(region.text, region.text, region.text, {
                              sourceType: "pdf",
                              sourceId,
                            });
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
                <div className="absolute inset-0" aria-label="PDF text layer">
                  {currentTextPage.spans.flatMap((span) =>
                    (span.tokens || []).map((token) => {
                      const normalized = normalizeLookupText(token.normalized || token.text);
                      const bbox = token.bbox || span.bbox;
                      const highlighted = normalized ? isStudyToken(normalized) : false;
                      const style = bbox && currentPage.width && currentPage.height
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
                          data-study-highlight={highlighted ? "true" : "false"}
                          aria-label={token.text}
                          onClick={() => {
                            if (!sourceId) return;
                            handleWordClick(token.text, span.text, normalized || token.text, {
                              sourceType: "pdf",
                              sourceId,
                            });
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
        </section>

        <footer className="flex shrink-0 items-center justify-center gap-3 border-t border-border-default bg-surface-card px-3 py-3">
          <button
            type="button"
            aria-label="Previous page"
            disabled={pageIndex <= 0 || pageCount <= 0}
            onClick={() => void goToPage(pageIndex - 1)}
            className="inline-flex h-11 w-11 items-center justify-center rounded-full border border-border-default bg-surface-canvas text-text-secondary hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
          <span className="min-w-24 text-center text-sm font-semibold text-text-secondary">
            {pageCount > 0 ? `${clampPageIndex(pageIndex, pageCount) + 1} / ${pageCount}` : "0 / 0"}
          </span>
          <label className="inline-flex items-center gap-2 text-xs font-semibold text-text-muted">
            <span>Page</span>
            <input
              aria-label="Jump to page"
              inputMode="numeric"
              value={pageInput}
              disabled={pageCount <= 0}
              onChange={(event) => setPageInput(event.target.value)}
              onBlur={submitPageInput}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  submitPageInput();
                }
              }}
              className="h-9 w-16 rounded-md border border-border-default bg-surface-canvas px-2 text-center text-sm font-semibold text-text-primary outline-none focus:border-action-primary-bg disabled:opacity-50"
            />
          </label>
          <span className="min-w-24 text-center text-xs font-semibold text-text-muted">
            {ocrStatus === "ready"
              ? "OCR ready"
              : ocrStatus === "no_text"
                ? "No OCR text"
                : ocrStatus === "scanning"
                  ? "OCR scanning"
                  : ocrStatus === "unavailable"
                    ? "OCR unavailable"
                    : ocrStatus === "failed"
                      ? "OCR failed"
                      : "OCR manual"}
          </span>
          <button
            type="button"
            aria-label="Next page"
            disabled={pageIndex >= pageCount - 1 || pageCount <= 0}
            onClick={() => void goToPage(pageIndex + 1)}
            className="inline-flex h-11 w-11 items-center justify-center rounded-full border border-border-default bg-action-primary-bg text-text-inverse hover:bg-action-primary-bg/90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <ChevronRight className="h-5 w-5" />
          </button>
        </footer>
      </main>
      <WordInspector
        selectedWord={selectedWord}
        inspectorData={inspectorData}
        isInspecting={isInspecting}
        onClose={closeInspector}
        onPlayAudio={() => undefined}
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
      />
    </div>
  );
}
