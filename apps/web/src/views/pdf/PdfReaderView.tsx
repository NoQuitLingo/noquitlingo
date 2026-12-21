import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import { authService } from "@lumoralingo/api";
import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  ChevronLeft,
  ChevronRight,
  FileText,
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
import { lexicalFields, materialLanguage } from "@lumoralingo/language-core";
import { getVisualReaderNotice, type LookupOrigin } from "@lumoralingo/shared";
import {
  refreshCapabilitiesOnRejection,
  useClientCapabilities,
} from "@lumoralingo/shared/client-policy";
import { useWebPdfReadModel } from "./useWebPdfReadModel";
import { PageProgressChoice } from "../../components/reading/PageProgressChoice";
import {
  createVisualTextRegionActivityContribution,
  pdfActivity,
} from "@lumoralingo/shared/current-activity";

import AppTopNav from "../../components/layout/AppTopNav";
import CachedImage from "../../components/CachedImage";
import { getDesktopLocalAuthRuntime } from "../../utils/desktopLocalAuthRuntime";
import { PdfOfflinePage, PdfPageRetry } from "./PdfOfflinePage";
import {
  usePdfConnection,
  usePdfPagePaint,
  usePdfSlowOpen,
  useWebPdfPageCache,
} from "./usePdfPages";
import { useScrollReaderChrome } from "../../hooks/useScrollReaderChrome";
import { useBottomNoticeClearance } from "../../hooks/useBottomNoticeClearance";
import { CollapsibleReaderChrome } from "../../components/reading/CollapsibleReaderChrome";
import { OverflowMarquee } from "../../components/ui/OverflowMarquee";
import { BackChevronIcon } from "../../components/ui/DirectionalIcons";
import { RetryIconButton } from "../../components/ui/RetryIconButton";
import { useOptionalToast } from "../../components/ui/Toast";
import { scanPdfOcrPage, type PdfBundle } from "../../api/pdf";
import { setLexicalMastery } from "../../api/client";
import { buildContentAssetUrl } from "../../utils/mediaUrl";
import WordInspector from "../../components/reading/WordInspector";
import type { ContentOcrResult } from "../../api/comic";
import { useHighlightState } from "../../hooks/useHighlightState";
import {
  PDF_HIGHLIGHT_COLORS,
  getPdfHighlightSwatch,
} from "./pdfHighlightColors";
import { useActivitySource } from "../../utils/currentActivity";
import { getActivityPlatform } from "../../currentActivity/platform";
import { PdfJsPage } from "./PdfJsPage";
import {
  RenderedLearningActivity,
  useLearningAttempt,
} from "../../telemetry/useActiveLearning";
import { normalizePdfPages } from "./pdfReaderState";
import { usePdfAnnotations } from "./usePdfAnnotations";
import {
  PdfAnnotationNotice,
  PdfAnnotationStatus,
} from "./PdfAnnotationNotice";
import {
  usePdfContinuousNavigation,
  type PdfReaderMode,
} from "./usePdfContinuousNavigation";
import { usePdfDocumentResource } from "./usePdfDocumentResource";
import { waitForPdfOcrTerminal } from "./pdfOcrPolling";
import { useOcrReadRefresh } from "@lumoralingo/shared";
import { getWebClientCache } from "../../lib/webClientCache";
import {
  reportWebActionFailure,
  resolveWebActionFailure,
} from "../../utils/actionFailureReporting";

const clampPageIndex = (value: number, pageCount: number) => {
  if (pageCount <= 0) return 0;
  return Math.min(Math.max(0, value), pageCount - 1);
};

const normalizeLookupText = (value: string) =>
  value.toLowerCase().trim().replace(/\s+/g, " ");

const PDF_FIT_WIDTH_MAX = 860;
const PDF_MIN_ZOOM = 0.5;
const PDF_MAX_ZOOM = 1.75;

const clampPdfZoom = (value: number) =>
  Math.min(Math.max(value, PDF_MIN_ZOOM), PDF_MAX_ZOOM);

function reportPdfTextLayerError(error: unknown) {
  reportWebActionFailure(error, {
    operation: "pdf.page.text_layer",
    severity: "warning",
  });
}

function ActivityPdfPage({
  activityActive,
  activityIdentity,
  ...props
}: ComponentProps<typeof PdfJsPage> & {
  activityActive: boolean;
  activityIdentity: unknown;
}) {
  const { t } = useI18n();
  const [ready, setReady] = useState<{
    document: typeof props.pdfDocument;
    page: number;
    scale: number;
  } | null>(null);
  const rendered =
    ready?.document === props.pdfDocument &&
    ready.page === props.pageNumber &&
    ready.scale === props.scale;
  return (
    <>
      <PdfJsPage
        {...props}
        onCanvasRenderSuccess={() => {
          setReady({
            document: props.pdfDocument,
            page: props.pageNumber,
            scale: props.scale,
          });
          return props.onCanvasRenderSuccess?.();
        }}
      />
      {activityActive &&
        (rendered ? (
          <RenderedLearningActivity identity={activityIdentity} />
        ) : (
          <div
            role="status"
            className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center gap-2 bg-surface-card text-sm font-semibold text-text-muted"
          >
            <Loader2
              aria-hidden="true"
              className="h-4 w-4 motion-safe:animate-spin"
            />
            {t("content:pdf.loadingDocument")}
          </div>
        ))}
    </>
  );
}

function RasterPage({
  onPaint,
  index,
  ...props
}: ComponentProps<typeof CachedImage> & {
  onPaint: (index: number) => () => void;
  index: number;
}) {
  const [loaded, setLoaded] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    if (!props.cacheOnly && loaded === props.src) return onPaint(index);
  }, [index, loaded, onPaint, props.cacheOnly, props.src]);
  if (!props.cacheOnly && failed === props.src) {
    return (
      <div
        style={props.style}
        className="relative z-10 flex h-full w-full items-center justify-center bg-surface-card"
      >
        <PdfPageRetry index={index} onRetry={() => setFailed(null)} />
      </div>
    );
  }
  return (
    <CachedImage
      {...props}
      onLoad={(event) => {
        if (event.currentTarget.naturalWidth > 0) setLoaded(props.src);
      }}
      onUnavailable={() => {
        setLoaded(null);
        if (!props.cacheOnly) setFailed(props.src);
      }}
    />
  );
}

function usePdfWriteNotice(text: string | null, retry?: () => Promise<void>) {
  const toast = useOptionalToast();
  const { t } = useI18n();
  const label = t("common:actions.retry");
  const [attempt, setAttempt] = useState(0);
  useLayoutEffect(() => {
    if (!text || !toast) return;
    let active = true;
    let retrying = false;
    const id = toast.addToast(
      text,
      "error",
      undefined,
      retry
        ? {
            kind: "retry",
            label,
            onClick: () => {
              if (!active || retrying) return;
              retrying = true;
              void retry()
                .catch(() => undefined)
                .finally(() => {
                  // The toast dismisses on click. Offer retry again only if
                  // the same failure still holds after the attempt settles.
                  if (active) setAttempt((value) => value + 1);
                });
            },
          }
        : undefined,
    );
    return () => {
      active = false;
      toast.dismissToast(id);
    };
  }, [attempt, label, retry, text, toast]);
}

export default function PdfReaderView() {
  const { formatMessage, formatter, t } = useI18n();
  const { itemId } = useParams<{ itemId: string }>();
  const navigate = useNavigate();
  const pageNavigationRef = useBottomNoticeClearance(
    "--app-reader-notice-clearance",
    "1rem",
  );
  const sourceId = itemId ? `pdf:${itemId}:0` : null;
  useLearningAttempt("reading", sourceId, Boolean(sourceId));
  const reader = useWebPdfReadModel(sourceId ?? "");
  const bundle: PdfBundle | null = reader.data.manifest ?? null;
  const notice = bundle
    ? getVisualReaderNotice({
        sourceType: "pdf",
        localSaveFailed: reader.data.localSaveFailed,
        resumeReady: Boolean(reader.data.resume),
        revisionChanged: reader.data.revisionChanged,
        refreshFailed: Boolean(reader.data.error),
        progressFailed: Boolean(reader.data.progressError),
      })
    : null;
  const bookmarkFailed =
    reader.data.localSaveFailed && !reader.data.revisionChanged;
  const loadNotice = bookmarkFailed ? null : notice;
  usePdfWriteNotice(
    bookmarkFailed && notice ? formatMessage(notice.message) : null,
    reader.actions.retryProgress,
  );
  const restoredIdentityRef = useRef<string | null>(null);
  const [appliedResumeIdentity, setAppliedResumeIdentity] = useState<
    string | null
  >(null);
  const [navigationIntent, setNavigationIntent] = useState<string | null>(null);
  const connection = usePdfConnection(reader.data.identity);
  const offline = connection.offline && !getDesktopLocalAuthRuntime();
  const {
    pdfDocument,
    pdfLoadError,
    documentDenied,
    documentUnreachable,
    reportPdfRenderError,
  } = usePdfDocumentResource({
    sourceId,
    scopeKey: reader.data.scope,
    offline,
    retryGeneration: connection.generation,
    takeReconnectRetry: connection.takeReconnectRetry,
    onAccessDenied: reader.actions.denyAccess,
    documentAssetPath: bundle?.metadata?.document_asset_path,
    documentRevision: bundle?.metadata?.document_revision,
    deliveryUrl: reader.data.manifest?.metadata.document_delivery_url,
    loadPolicy: bundle?.metadata?.pdf_load_policy,
  });
  const [pageIndex, setPageIndex] = useState(0);
  const [pageInput, setPageInput] = useState("1");
  const [zoom, setZoom] = useState(1);
  const { learningLanguage, contentLanguage } = materialLanguage(
    bundle?.metadata,
  );
  const highlightState = useHighlightState(learningLanguage);
  const [sessionKnownWords, setSessionKnownWords] = useState<Set<string>>(
    () => new Set(),
  );
  const studyWordSet = useMemo(() => {
    const next = new Set(highlightState.studyWordSet);
    sessionKnownWords.forEach((word) => next.delete(word));
    return next;
  }, [highlightState.studyWordSet, sessionKnownWords]);
  const canScanPage =
    useClientCapabilities()?.features.ocr?.state === "available";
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
  const ocrRequestGenerationRef = useRef(0);
  const manualOcrAbortControllerRef = useRef<AbortController | null>(null);
  const ocrTargetKeyRef = useRef<string | null>(null);
  const loading = Boolean(
    sourceId &&
    !bundle &&
    (reader.data.loading || reader.data.refreshing || !reader.data.scope),
  );
  const error = !sourceId
    ? t("content:pdf.incompleteLink")
    : documentDenied || (!bundle && reader.data.error)
      ? t(offline ? "content:pdf.documentOffline" : "content:pdf.unavailable")
      : null;
  const [readerNotice, setReaderNotice] = useState<string | null>(null);
  const [readerViewportWidth, setReaderViewportWidth] = useState(0);
  const [basePageWidth, setBasePageWidth] = useState<number | null>(null);
  const [zoomMode, setZoomMode] = useState<"fit" | "manual">("fit");
  const [showPageJump, setShowPageJump] = useState(false);
  const [toolsMenuOpen, setToolsMenuOpen] = useState(false);
  const [highlightsOpen, setHighlightsOpen] = useState(false);
  const chrome = useScrollReaderChrome(
    sourceId ?? "",
    toolsMenuOpen ||
      showPageJump ||
      highlightsOpen ||
      Boolean(loadNotice) ||
      Boolean(readerNotice),
  );

  useEffect(() => {
    setHighlightsOpen(false);
  }, [sourceId]);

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
          alt: t("content:pdf.pageAlt", {
            page: formatter.formatNumber(
              clampPageIndex(pageIndex, pageCount) + 1,
            ),
          }),
        }
      : null);
  const activeDocumentRevision = bundle?.metadata?.document_revision ?? null;
  const currentPageIndex = currentPage?.index ?? null;
  const ocrTargetKey =
    sourceId && activeDocumentRevision && currentPageIndex !== null
      ? `${sourceId}:${activeDocumentRevision}:${currentPageIndex}`
      : null;
  useLayoutEffect(() => {
    ocrTargetKeyRef.current = ocrTargetKey;
  }, [ocrTargetKey]);
  const { version: ocrRefreshVersion, refresh: refreshOcr } = useOcrReadRefresh(
    getWebClientCache(),
    ocrTargetKey,
  );

  const {
    data: {
      textSelection,
      highlightSelection,
      selectionError,
      writeFailure,
      annotationIssue,
      annotationReadError,
      pendingDeleteHighlightId,
      savedHighlights,
      savedHighlightsByPage,
      overlappingHighlightIds,
      selectionMenuAnchor,
    },
    actions: {
      refreshAnnotations,
      clearSelection: clearTextSelection,
      selectText: handleTextSelection,
      selectHighlight: handleHighlightSelection,
      copySelection: handleSelectionCopy,
      createHighlight: handleCreateHighlight,
      removeHighlights: handleRemoveHighlights,
      deleteHighlight: handlePanelDeleteHighlight,
      setPendingDeleteHighlight: setPendingDeleteHighlightId,
    },
  } = usePdfAnnotations({
    sourceId,
    documentRevision: bundle?.metadata?.document_revision,
    pageIndex,
    pageWidth: currentPage?.width,
    pageHeight: currentPage?.height,
    zoom,
  });
  usePdfWriteNotice(
    writeFailure && !annotationIssue && !reader.data.revisionChanged
      ? formatMessage(writeFailure.message)
      : null,
    writeFailure?.retry,
  );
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
  const renderedPageWidth = useMemo(() => {
    const width = basePageWidth ?? currentPage?.width ?? 0;
    return width > 0 ? width * zoom : 0;
  }, [basePageWidth, currentPage?.width, zoom]);
  // The revision-bound raster owner can restore a page while PDF.js acquires
  // document ranges. A slow/unreachable remote document must not gate it.
  const shouldWaitForPdfDocument = Boolean(
    !currentPage?.assetPath &&
    bundle?.metadata?.document_asset_path &&
    !pdfDocument &&
    !pdfLoadError,
  );
  const shouldWaitForFitZoom = Boolean(
    pdfDocument &&
    zoomMode === "fit" &&
    readerViewportWidth > 0 &&
    !basePageWidth,
  );
  const initialPageReady = Boolean(
    (reader.data.resume && appliedResumeIdentity === reader.data.identity) ||
    navigationIntent === reader.data.identity ||
    reader.data.resumeUnavailable,
  );
  const { markPainted, readable, recoveryIndex } = usePdfPagePaint(
    reader.data.identity,
    pdfDocument,
    pageIndex,
    pageCount,
  );
  useWebPdfPageCache(
    reader.data.scope,
    sourceId,
    activeDocumentRevision,
    pageIndex,
    pageCount,
    Boolean(
      initialPageReady &&
      pdfDocument &&
      readable &&
      !reader.data.revisionChanged &&
      !offline,
    ),
  );
  const slowOpen = usePdfSlowOpen(
    Boolean(
      bundle?.metadata?.document_asset_path &&
      !pdfDocument &&
      !pdfLoadError &&
      !offline,
    ),
    reader.data.identity,
  );
  const retainedPage =
    !pdfDocument &&
    !documentDenied &&
    !reader.data.revisionChanged &&
    sourceId &&
    reader.data.scope &&
    activeDocumentRevision &&
    (offline || documentUnreachable || slowOpen)
      ? {
          sourceId,
          scope: reader.data.scope,
          revision: activeDocumentRevision,
          onPaint: markPainted,
          onRetry: connection.retryDocument,
          recoveryIndex,
          offline,
          pending: !offline && !documentUnreachable,
        }
      : null;
  const handleNavigationPageChange = useCallback(
    (nextPageIndex: number) => {
      setNavigationIntent(reader.data.identity);
      setPageIndex(nextPageIndex);
      setShowPageJump(false);
    },
    [reader.data.identity],
  );
  const {
    data: { readerMode, scrollPageIndexes, canUsePageGutters },
    refs: { readerViewportRef, resumeInterruptedRef },
    actions: {
      goToPage,
      jumpToPageFromPanel,
      selectReaderMode: selectNavigationReaderMode,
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
  } = usePdfContinuousNavigation({
    sourceId,
    // The read-model identity includes account/backend admission epoch as well
    // as source/revision, so a retired A -> B -> A queue cannot resume.
    scopeKey: reader.data.identity,
    thumbnailsReady: Boolean(pdfDocument) && initialPageReady,
    progressReady: readable && reader.actions.canWrite(),
    saveProgress: reader.actions.saveProgress,
    documentRevision: bundle?.metadata?.document_revision ?? null,
    pageCount,
    pageIndex,
    onPageIndexChange: handleNavigationPageChange,
    scrollLayoutReady:
      initialPageReady &&
      !loading &&
      !error &&
      !shouldWaitForPdfDocument &&
      !shouldWaitForFitZoom,
    readerViewportWidth,
    renderedPageWidth,
    hasActiveSelection: Boolean(textSelection || highlightSelection),
    toolsMenuOpen,
  });
  const selectReaderMode = useCallback(
    (nextMode: PdfReaderMode) => {
      selectNavigationReaderMode(nextMode);
      setToolsMenuOpen(false);
    },
    [selectNavigationReaderMode],
  );

  const {
    selectedWord,
    inspectorData,
    isInspecting,
    retryDictionary,
    contextExplanation,
    isExplaining,
    explainStyle,
    currentSentenceContext,
    contextualLookupSession,
    conversation,
    openLookup,
    closeInspector,
    changeExplainStyle,
    recordLookupInteraction,
    addToReview,
    learningLanguage: lookupLanguage,
  } = useWordExplainer({
    contentLanguage,
    logLookups: !!learningLanguage,
    contentRevision: activeDocumentRevision ?? undefined,
  });
  const lookupPage = contextualLookupSession?.context.selection.page_index;
  const lookupOnPage = Boolean(selectedWord && lookupPage === pageIndex);
  const currentSelection =
    textSelection?.pageIndex === pageIndex ? textSelection : null;
  const pdfActivityContribution = useMemo(
    () =>
      sourceId
        ? createVisualTextRegionActivityContribution({
            id: "web:pdf-reader",
            platform: getActivityPlatform(),
            kind: "pdf",
            title: bundle?.title || "PDF",
            priority: 50,
            resource: {
              learningLanguage,
              type: "pdf",
              id: sourceId,
              title: bundle?.title,
              revision: activeDocumentRevision ?? undefined,
            },
            pageIndex,
            regionText: lookupOnPage
              ? currentSentenceContext
              : currentSelection?.context || currentSelection?.text,
            selectedLookup:
              lookupOnPage && selectedWord
                ? {
                    term: selectedWord,
                    sentenceText: currentSentenceContext,
                    sourceId,
                  }
                : currentSelection?.text
                  ? { term: currentSelection.text, sourceId }
                  : undefined,
          })
        : null,
    [
      learningLanguage,
      activeDocumentRevision,
      bundle?.title,
      currentSelection,
      currentSentenceContext,
      lookupOnPage,
      pageIndex,
      selectedWord,
      sourceId,
    ],
  );

  useActivitySource(
    "web:pdf-reader",
    pdfActivityContribution
      ? {
          contribution: pdfActivityContribution,
          role: "primary",
          attention: "focused",
          signature: `${sourceId || ""}:${activeDocumentRevision || ""}:${pageIndex}:${lookupOnPage ? `${selectedWord}:${currentSentenceContext}` : ""}:${currentSelection?.text || ""}:${currentSelection?.context || ""}`,
        }
      : null,
  );

  useEffect(() => {
    if (reader.data.error)
      reportWebActionFailure(reader.data.error, {
        operation: "pdf.reader.load",
        severity: "warning",
      });
    if (reader.data.progressError)
      reportWebActionFailure(reader.data.progressError, {
        operation: "pdf.progress.load",
        severity: "warning",
      });
  }, [reader.data.error, reader.data.progressError]);

  const resumeIndex = reader.data.resume?.pageIndex;
  useLayoutEffect(() => {
    if (!bundle) return;
    if (restoredIdentityRef.current !== reader.data.identity) {
      setPageIndex(0);
      restoredIdentityRef.current = reader.data.identity;
      setAppliedResumeIdentity(null);
      setNavigationIntent(null);
    }
    if (resumeIndex === undefined) return;
    // A local bookmark can precede the live position. Neither is a page turn.
    if (appliedResumeIdentity !== reader.data.identity)
      setAppliedResumeIdentity(reader.data.identity);
    else if (reader.data.progressConflict) resumeInterruptedRef.current = true;
    if (
      !resumeInterruptedRef.current &&
      !reader.data.revisionChanged &&
      navigationIntent !== reader.data.identity
    )
      setPageIndex(resumeIndex);
  }, [
    bundle,
    reader.data.identity,
    reader.data.progressConflict,
    reader.data.revisionChanged,
    resumeIndex,
    resumeInterruptedRef,
    appliedResumeIdentity,
    navigationIntent,
  ]);
  useEffect(() => {
    setPageInput(String(clampPageIndex(pageIndex, pageCount) + 1));
  }, [pageCount, pageIndex]);

  useEffect(() => {
    if (
      !sourceId ||
      currentPageIndex === null ||
      !activeDocumentRevision ||
      !ocrTargetKey
    )
      return;
    const requestKey = ocrTargetKey;
    const requestGeneration = ++ocrRequestGenerationRef.current;
    const abortController = new AbortController();
    setReaderNotice(null);
    setOcrStatus("checking");
    setOcrResult(null);
    void waitForPdfOcrTerminal(
      sourceId,
      currentPageIndex,
      activeDocumentRevision,
      {
        signal: abortController.signal,
        onExpired: () => {
          setOcrResult(null);
          refreshOcr();
        },
        onCached: (response) => {
          if (
            abortController.signal.aborted ||
            ocrRequestGenerationRef.current !== requestGeneration ||
            ocrTargetKeyRef.current !== requestKey ||
            (response.status !== "ready" && response.status !== "no_text") ||
            response.result?.document_revision !== activeDocumentRevision
          )
            return;
          setOcrStatus(response.status);
          setOcrResult(response.result);
        },
        onStatus: () => {
          if (
            ocrRequestGenerationRef.current === requestGeneration &&
            ocrTargetKeyRef.current === requestKey
          ) {
            setOcrStatus("scanning");
          }
        },
      },
    )
      .then((response) => {
        if (
          abortController.signal.aborted ||
          ocrRequestGenerationRef.current !== requestGeneration ||
          ocrTargetKeyRef.current !== requestKey
        )
          return;
        if (
          (response.status === "ready" || response.status === "no_text") &&
          response.result?.document_revision !== activeDocumentRevision
        ) {
          setOcrStatus("failed");
          setOcrResult(null);
          return;
        }
        setOcrStatus(
          response.status === "ready" || response.status === "no_text"
            ? response.status
            : response.status === "failed"
              ? "failed"
              : response.status === "unavailable"
                ? "unavailable"
                : "missing",
        );
        setOcrResult(response.result ?? null);
      })
      .catch(() => {
        if (
          !abortController.signal.aborted &&
          ocrRequestGenerationRef.current === requestGeneration &&
          ocrTargetKeyRef.current === requestKey
        ) {
          setOcrStatus((status) =>
            status === "ready" || status === "no_text" ? status : "unavailable",
          );
        }
      });
    return () => abortController.abort();
  }, [
    activeDocumentRevision,
    currentPageIndex,
    ocrTargetKey,
    sourceId,
    ocrRefreshVersion,
    refreshOcr,
  ]);

  useEffect(() => {
    manualOcrAbortControllerRef.current?.abort();
    manualOcrAbortControllerRef.current = null;
    return () => {
      manualOcrAbortControllerRef.current?.abort();
      manualOcrAbortControllerRef.current = null;
    };
  }, [ocrTargetKey]);

  useEffect(() => {
    setZoomMode("fit");
    setZoom(1);
    setBasePageWidth(null);
    setShowPageJump(false);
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
  }, [readerViewportRef]);

  useLayoutEffect(() => {
    measureReaderViewport();
    const element = readerViewportRef.current;
    if (!element || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(() => measureReaderViewport());
    observer.observe(element);
    return () => observer.disconnect();
  }, [measureReaderViewport, readerViewportRef]);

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

  const handlePdfTextLookup = useCallback(
    (
      text: string,
      context: string,
      keyWord?: string,
      lookupOrigin?: LookupOrigin,
    ) => {
      if (!sourceId) return;
      const normalized = normalizeLookupText(keyWord || text);
      pdfActivity.lookupOpened({
        sourceId: "web:pdf-reader",
        resource: {
          type: "pdf",
          id: sourceId,
          title: bundle?.title,
        },
        pageIndex,
        term: normalized || text,
        sentence: context,
      });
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

  const handleSelectionLookup = useCallback(() => {
    if (!textSelection) return;
    handlePdfTextLookup(textSelection.text, textSelection.context);
    clearTextSelection();
  }, [clearTextSelection, handlePdfTextLookup, textSelection]);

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
        aria-label={t("content:pdf.selectionActions")}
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
            {t("content:pdf.lookup")}
          </button>
        ) : null}
        {textSelection ? (
          <div className="flex items-center gap-1 border-s border-border-default ps-1">
            <span className="sr-only">{t("content:pdf.highlight")}</span>
            {PDF_HIGHLIGHT_COLORS.map((color) => (
              <button
                key={color.id}
                type="button"
                aria-label={t("content:pdf.highlightColor", {
                  color: t(`content:pdf.colors.${color.id}`),
                })}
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
            aria-label={t("content:pdf.removeHighlight")}
            className="inline-flex items-center gap-1 rounded px-2 py-1 hover:bg-surface-canvas"
          >
            <Trash2 className="h-3.5 w-3.5" />
            {t("content:pdf.remove")}
          </button>
        ) : null}
        {textSelection ? (
          <button
            type="button"
            onClick={() => void handleSelectionCopy()}
            className="rounded px-2 py-1 hover:bg-surface-canvas"
          >
            {t("content:pdf.copy")}
          </button>
        ) : null}
        {selectionError && !writeFailure ? (
          <span className="px-2 text-status-danger-fg">{selectionError}</span>
        ) : null}
      </div>
    );
  };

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

  const imageUrl =
    currentPage && sourceId
      ? buildContentAssetUrl(sourceId, currentPage.assetPath, {
          documentRevision: bundle?.metadata?.document_revision,
        })
      : "";
  const aspectRatio =
    currentPage?.width && currentPage?.height
      ? `${currentPage.width} / ${currentPage.height}`
      : "4 / 5";
  const isStudyToken = useCallback(
    (normalized: string) => {
      return studyWordSet.has(normalized);
    },
    [studyWordSet],
  );

  const markWordAsKnown = useCallback(
    async (word: string) => {
      const normalized = normalizeLookupText(word);
      if (!normalized) return false;
      const current = authService.captureLocalAdmissionGuard();
      await setLexicalMastery({
        ...lexicalFields(word, lookupLanguage),
        text: word,
        mastered: true,
      });
      if (!current()) return false;
      setSessionKnownWords((previous) => new Set(previous).add(normalized));
      recordLookupInteraction({
        type: "vocabulary_mastery_changed",
        mastered: true,
      });
      return true;
    },
    [recordLookupInteraction, lookupLanguage],
  );

  const addLookupTermToReview = useCallback(
    async (word: string) => {
      const current = authService.captureLocalAdmissionGuard();
      await addToReview(word);
      if (!current()) return false;
      setSessionKnownWords((previous) => {
        const next = new Set(previous);
        next.delete(normalizeLookupText(word));
        return next;
      });
      return true;
    },
    [addToReview],
  );

  const scanCurrentPage = useCallback(async () => {
    if (
      !canScanPage ||
      !sourceId ||
      currentPageIndex === null ||
      !activeDocumentRevision ||
      !ocrTargetKey
    )
      return;
    const requestKey = ocrTargetKey;
    const requestGeneration = ++ocrRequestGenerationRef.current;
    const abortController = new AbortController();
    manualOcrAbortControllerRef.current?.abort();
    manualOcrAbortControllerRef.current = abortController;
    setReaderNotice(null);
    setOcrStatus("scanning");
    try {
      let response = await refreshCapabilitiesOnRejection(
        scanPdfOcrPage(sourceId, currentPageIndex, activeDocumentRevision, {
          signal: abortController.signal,
        }),
      );
      if (response.status === "queued" || response.status === "scanning") {
        response = await waitForPdfOcrTerminal(
          sourceId,
          currentPageIndex,
          activeDocumentRevision,
          { signal: abortController.signal },
        );
      }
      if (
        abortController.signal.aborted ||
        ocrRequestGenerationRef.current !== requestGeneration ||
        ocrTargetKeyRef.current !== requestKey
      )
        return;
      if (
        (response.status === "ready" || response.status === "no_text") &&
        response.result?.document_revision !== activeDocumentRevision
      ) {
        setOcrStatus("failed");
        return;
      }
      setOcrStatus(
        response.status === "ready" || response.status === "no_text"
          ? response.status
          : response.status === "unavailable"
            ? "unavailable"
            : "failed",
      );
      if (response.status === "ready" || response.status === "no_text")
        setOcrResult(response.result ?? null);
      else
        setReaderNotice(
          t(
            response.status === "unavailable"
              ? "content:pdf.ocrUnavailable"
              : "content:pdf.ocrFailed",
          ),
        );
    } catch (error) {
      if (
        !abortController.signal.aborted &&
        ocrRequestGenerationRef.current === requestGeneration &&
        ocrTargetKeyRef.current === requestKey
      ) {
        setOcrStatus(ocrResult ? "ready" : "missing");
        const feedback = resolveWebActionFailure(
          error,
          {
            messageDescriptor: describeMessage("content:pdf.ocrFailed"),
          },
          { operation: "pdf.ocr.scan" },
        );
        setReaderNotice(feedback.message);
      }
    } finally {
      if (manualOcrAbortControllerRef.current === abortController) {
        manualOcrAbortControllerRef.current = null;
      }
    }
  }, [
    activeDocumentRevision,
    canScanPage,
    currentPageIndex,
    ocrTargetKey,
    sourceId,
    ocrResult,
    t,
  ]);

  const revisionBlocked = reader.data.revisionChanged && !pdfDocument;
  const entryState = loading ? (
    <div
      className="inline-flex items-center gap-2 text-sm text-text-muted"
      role="status"
    >
      <Loader2 className="h-4 w-4 animate-spin" />
      {t("content:pdf.loading")}
    </div>
  ) : error ? (
    <div
      role="alert"
      className="flex max-w-md items-center gap-3 rounded-lg border border-border-default bg-surface-card p-4 shadow-soft"
    >
      <h1 className="font-semibold text-text-primary">{error}</h1>
      {sourceId ? (
        <RetryIconButton
          label={t("content:pdf.reloadReader")}
          onClick={() => void reader.actions.retry()}
        />
      ) : null}
    </div>
  ) : null;

  return (
    <div className="fixed inset-x-0 bottom-0 top-[var(--lumoralingo-titlebar-height,0px)] flex flex-col overflow-hidden overscroll-none bg-surface-canvas text-text-primary">
      <PageProgressChoice
        conflict={reader.data.progressConflict}
        onChoose={async (choice) => {
          const page = await reader.actions.chooseProgress(choice);
          if (page !== undefined) await goToPage(page);
        }}
      />
      <CollapsibleReaderChrome hidden={chrome.hidden}>
        <AppTopNav activeTab="library" />
        <header
          aria-label={t("content:pdf.readerHeader")}
          className="relative grid shrink-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 border-b border-border-default bg-surface-card px-2 py-2 shadow-soft sm:gap-3 sm:px-5 sm:py-3"
        >
          <button
            type="button"
            onClick={() => navigate(-1)}
            className="relative z-10 inline-flex h-10 items-center gap-1 rounded-full border border-border-default bg-surface-canvas px-2 text-sm font-semibold text-text-secondary hover:text-text-primary sm:gap-2 sm:px-3"
          >
            <BackChevronIcon className="h-4 w-4" />
            <span className="hidden sm:inline">{t("common:actions.back")}</span>
          </button>
          <div
            data-testid="pdf-reader-title"
            className="absolute left-1/2 top-1/2 z-0 min-w-0 w-[min(52vw,42rem)] -translate-x-1/2 -translate-y-1/2 justify-self-center text-center"
          >
            <h1 className="min-w-0 text-base font-bold text-text-primary sm:text-lg">
              <OverflowMarquee
                text={bundle?.title || t("content:pdf.readerTitle")}
                testId="pdf-title"
              />
            </h1>
            {pageCount > 0 ? (
              <p className="text-xs font-semibold text-text-muted">
                {t("content:pdf.pageOf", {
                  page: formatter.formatNumber(
                    clampPageIndex(pageIndex, pageCount) + 1,
                  ),
                  total: formatter.formatNumber(pageCount),
                })}
              </p>
            ) : null}
          </div>
          <div className="relative z-10 flex items-center justify-self-end">
            <button
              type="button"
              aria-label={t("content:pdf.tools")}
              aria-expanded={toolsMenuOpen}
              onClick={() => setToolsMenuOpen((open) => !open)}
              className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-border-default bg-surface-canvas text-text-secondary hover:text-text-primary"
            >
              <SlidersHorizontal className="h-4 w-4" />
            </button>
            {toolsMenuOpen ? (
              <div
                role="group"
                aria-label={t("content:pdf.readerTools")}
                className="absolute end-0 top-full z-50 mt-2 grid w-56 grid-cols-3 gap-1 rounded-md border border-border-default bg-surface-card px-2 py-1 text-xs font-semibold text-text-primary shadow-card sm:flex sm:w-auto sm:max-w-none sm:grid-cols-none sm:items-center sm:justify-end"
              >
                <div
                  role="group"
                  aria-label={t("content:pdf.readerMode")}
                  className={`${canScanPage ? "col-span-2" : "col-span-3"} grid h-8 grid-cols-2 overflow-hidden rounded border border-border-default bg-border-default sm:col-span-1 sm:flex sm:items-center`}
                >
                  <button
                    type="button"
                    aria-label={t("content:pdf.pageMode")}
                    aria-pressed={readerMode === "page"}
                    onClick={() => selectReaderMode("page")}
                    className={`inline-flex h-full items-center justify-center px-2 ${
                      readerMode === "page"
                        ? "bg-action-primary-bg text-text-inverse"
                        : "bg-surface-card text-text-secondary hover:bg-surface-canvas hover:text-text-primary"
                    }`}
                  >
                    {t("content:pdf.page")}
                  </button>
                  <button
                    type="button"
                    aria-label={t("content:pdf.scrollMode")}
                    aria-pressed={readerMode === "scroll"}
                    onClick={() => selectReaderMode("scroll")}
                    className={`inline-flex h-full items-center justify-center px-2 ${
                      readerMode === "scroll"
                        ? "bg-action-primary-bg text-text-inverse"
                        : "bg-surface-card text-text-secondary hover:bg-surface-canvas hover:text-text-primary"
                    }`}
                  >
                    {t("content:pdf.scroll")}
                  </button>
                </div>
                {canScanPage ? (
                  <>
                    <div
                      className="hidden h-5 w-px bg-border-default sm:block"
                      aria-hidden="true"
                    />
                    <button
                      type="button"
                      aria-label={t("content:pdf.scanPageText")}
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
                      <span>
                        {t(
                          ocrStatus === "scanning"
                            ? "content:pdf.scanning"
                            : "content:pdf.scan",
                        )}
                      </span>
                    </button>
                  </>
                ) : null}
                <div
                  className="hidden h-5 w-px bg-border-default sm:block"
                  aria-hidden="true"
                />
                <div className="col-span-3 grid grid-cols-4 items-center gap-1 sm:col-span-1 sm:flex sm:grid-cols-none">
                  <button
                    type="button"
                    aria-label={t("content:pdf.zoomOut")}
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
                    aria-label={t("content:pdf.zoomIn")}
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
                    aria-label={t("content:pdf.fitWidth")}
                    onClick={() => {
                      setZoomMode("fit");
                      setZoom(fitZoom ?? 1);
                    }}
                    className="inline-flex h-8 w-8 items-center justify-center rounded text-text-secondary hover:bg-surface-canvas hover:text-text-primary"
                  >
                    <Maximize2 className="h-4 w-4" />
                  </button>
                  <span className="inline-flex h-8 min-w-10 items-center justify-center rounded bg-surface-canvas px-1 text-center text-xs font-semibold text-text-muted sm:bg-transparent">
                    {formatter.formatNumber(zoom, {
                      style: "percent",
                      maximumFractionDigits: 0,
                    })}
                  </span>
                </div>
              </div>
            ) : null}
          </div>
        </header>
        {loadNotice ? (
          <div
            role={loadNotice.retryable ? "alert" : "status"}
            className="flex shrink-0 items-center gap-3 border-b border-border-default bg-surface-card px-4 py-2 text-sm text-text-secondary lg:ms-28"
          >
            <span className="min-w-0 flex-1">
              {formatMessage(loadNotice.message)}
            </span>
            {loadNotice.retryable ? (
              <RetryIconButton
                label={t("content:pdf.reloadReader")}
                onClick={() => void reader.actions.retry()}
              />
            ) : null}
          </div>
        ) : null}
        {readerNotice ? (
          <div
            role="alert"
            className="flex shrink-0 items-center gap-3 border-b border-status-error-fg/25 bg-status-error-fg/5 px-4 py-2 text-sm text-text-secondary lg:ms-28"
          >
            <span className="min-w-0 flex-1">{readerNotice}</span>
            <button
              type="button"
              onClick={() => setReaderNotice(null)}
              aria-label={t("content:pdf.dismissMessage")}
              className="text-text-muted hover:text-text-primary"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        ) : null}
      </CollapsibleReaderChrome>
      {annotationIssue || annotationReadError ? (
        <div className="shrink-0 px-4 py-2 lg:ms-28">
          <PdfAnnotationNotice
            issue={annotationIssue}
            error={annotationReadError}
            onRetry={refreshAnnotations}
          />
        </div>
      ) : null}
      <main className="relative flex min-h-0 flex-1 flex-col">
        {sourceId && pageCount > 0 ? (
          <nav
            key={reader.data.identity}
            ref={registerThumbnailNav}
            style={{
              paddingTop: "calc(var(--reader-chrome-height, 0px) + 0.5rem)",
            }}
            aria-label={t("content:pdf.thumbnails")}
            className="hidden lg:absolute lg:bottom-0 lg:start-0 lg:top-0 lg:z-20 lg:flex lg:w-28 lg:flex-col lg:gap-2 lg:overflow-y-auto lg:border-e lg:border-border-default lg:bg-surface-card/95 lg:p-2 lg:shadow-soft"
          >
            {scrollPageIndexes.map((thumbnailIndex) => {
              const thumbnailPage = pages[thumbnailIndex] ?? {
                index: thumbnailIndex,
                assetPath: `pages/${thumbnailIndex}`,
                alt: t("content:pdf.pageAlt", {
                  page: formatter.formatNumber(thumbnailIndex + 1),
                }),
              };
              return (
                <button
                  key={thumbnailIndex}
                  type="button"
                  ref={(element) => registerThumbnail(thumbnailIndex, element)}
                  data-pdf-thumbnail-index={thumbnailIndex}
                  aria-label={t("content:pdf.thumbnailA11y", {
                    page: formatter.formatNumber(thumbnailIndex + 1),
                  })}
                  aria-current={
                    thumbnailIndex === pageIndex ? "page" : undefined
                  }
                  onClick={() => jumpToPageFromPanel(thumbnailIndex)}
                  className={`rounded-md border p-1 text-start text-[11px] font-semibold transition-colors ${
                    thumbnailIndex === pageIndex
                      ? "border-action-primary-bg bg-action-primary-bg/10 text-text-primary"
                      : "border-border-default bg-surface-canvas text-text-muted hover:text-text-primary"
                  }`}
                >
                  {shouldRenderThumbnailImage(thumbnailIndex) ? (
                    <img
                      src={buildContentAssetUrl(
                        sourceId,
                        thumbnailPage.thumbnailAssetPath ??
                          thumbnailPage.assetPath,
                        {
                          documentRevision: bundle?.metadata?.document_revision,
                        },
                      )}
                      alt={t("content:pdf.thumbnailAlt", {
                        page: formatter.formatNumber(thumbnailIndex + 1),
                      })}
                      className="mb-1 aspect-[4/5] w-full rounded-sm border border-border-default bg-surface-card object-cover"
                      draggable={false}
                      onLoad={() => settleThumbnailImage(thumbnailIndex)}
                      onError={() =>
                        settleThumbnailImage(thumbnailIndex, "failed")
                      }
                    />
                  ) : (
                    <div
                      aria-hidden="true"
                      className="mb-1 grid aspect-[4/5] w-full place-items-center rounded-sm border border-border-default bg-surface-card"
                    >
                      <FileText className="h-4 w-4 text-text-muted" />
                    </div>
                  )}
                  <span>
                    {t("content:pdf.pageNumber", {
                      page: formatter.formatNumber(thumbnailIndex + 1),
                    })}
                  </span>
                </button>
              );
            })}
          </nav>
        ) : null}

        <aside className="pointer-events-none absolute bottom-[calc(var(--app-mobile-bottom-nav-height,3.9rem)+env(safe-area-inset-bottom)+0.5rem)] end-0 top-[var(--reader-chrome-height,0px)] z-40 flex items-start lg:bottom-0">
          {highlightsOpen ? (
            <div
              role="region"
              aria-label={t("content:pdf.pdfHighlights")}
              data-pdf-highlights-panel="true"
              className="pointer-events-auto me-3 mt-3 max-h-[calc(100%-1.5rem)] w-[min(21rem,86vw)] overflow-y-auto rounded-md border border-border-default bg-surface-card/95 p-2 shadow-card backdrop-blur-xl sm:me-4 sm:w-72"
            >
              <div
                data-testid="pdf-highlights-panel-header"
                className="sticky top-0 z-10 mb-2 flex items-center justify-between gap-2 rounded bg-surface-card/95 px-1 pb-2"
              >
                <h2 className="text-xs font-bold uppercase tracking-normal text-text-muted">
                  {t("content:pdf.highlights")}
                </h2>
                <button
                  type="button"
                  aria-label={t("content:pdf.closeHighlights")}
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
                          {t("content:pdf.pageNumber", {
                            page: formatter.formatNumber(
                              highlightPageIndex + 1,
                            ),
                          })}
                        </h3>
                        {pageHighlights.map((highlight) => (
                          <div
                            key={highlight.id}
                            className="group relative rounded pe-10 hover:bg-surface-canvas"
                          >
                            <button
                              type="button"
                              aria-label={t("content:pdf.highlightA11y", {
                                id: highlight.id,
                                page: formatter.formatNumber(
                                  highlight.pageIndex + 1,
                                ),
                              })}
                              onClick={() => {
                                setPendingDeleteHighlightId(null);
                                jumpToPageFromPanel(highlight.pageIndex);
                              }}
                              className="flex w-full items-start gap-2 rounded px-2 py-1.5 text-start text-xs font-semibold text-text-secondary hover:text-text-primary"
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
                            <PdfAnnotationStatus status={highlight.status} />
                            <button
                              type="button"
                              aria-label={
                                pendingDeleteHighlightId === highlight.id
                                  ? t(
                                      "content:pdf.confirmDeleteHighlightA11y",
                                      { id: highlight.id },
                                    )
                                  : t("content:pdf.deleteHighlightA11y", {
                                      id: highlight.id,
                                    })
                              }
                              title={
                                pendingDeleteHighlightId === highlight.id
                                  ? t("content:pdf.confirmDelete")
                                  : t("content:pdf.deleteHighlight")
                              }
                              onClick={(event) => {
                                event.stopPropagation();
                                if (pendingDeleteHighlightId === highlight.id) {
                                  void handlePanelDeleteHighlight(highlight.id);
                                  return;
                                }
                                setPendingDeleteHighlightId(highlight.id);
                              }}
                              className="absolute end-0 top-0 inline-flex h-9 w-9 items-center justify-center rounded-full text-text-muted transition-colors hover:bg-surface-cardHover hover:text-status-error-fg"
                            >
                              <span
                                className={`inline-flex h-7 w-7 items-center justify-center rounded-full border transition-colors ${
                                  pendingDeleteHighlightId === highlight.id
                                    ? "border-status-error-fg/30 bg-status-error-fg/10 text-status-error-fg"
                                    : "border-transparent"
                                }`}
                              >
                                {pendingDeleteHighlightId === highlight.id ? (
                                  <Trash2
                                    aria-hidden="true"
                                    className="h-3.5 w-3.5"
                                  />
                                ) : (
                                  <X
                                    aria-hidden="true"
                                    className="h-3.5 w-3.5"
                                  />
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
                  {t("content:pdf.noHighlights")}
                </p>
              )}
            </div>
          ) : (
            <button
              type="button"
              aria-label={t("content:pdf.highlights")}
              aria-expanded="false"
              data-pdf-highlights-tab="true"
              onClick={() => setHighlightsOpen(true)}
              title={t("content:pdf.highlights")}
              className="pointer-events-auto absolute end-0 top-1/2 inline-flex h-12 w-10 -translate-y-1/2 items-center justify-center rounded-s-md border border-e-0 border-border-default bg-surface-card/95 text-text-secondary shadow-card backdrop-blur-xl hover:bg-surface-canvas hover:text-text-primary"
            >
              <Highlighter className="h-4 w-4" />
            </button>
          )}
        </aside>

        <section
          ref={registerReaderViewport}
          {...chrome.scrollBindings}
          data-pdf-reader-viewport="true"
          style={{ scrollPaddingTop: "var(--reader-chrome-height, 0px)" }}
          className={`relative flex min-h-0 flex-1 overflow-auto overscroll-y-contain bg-surface-canvas ${
            readerMode === "scroll"
              ? "items-stretch justify-start p-0"
              : "items-start justify-center p-3 pt-[calc(var(--reader-chrome-height,0px)+0.75rem)] pb-[calc(var(--app-mobile-bottom-nav-height,3.9rem)+5rem)] sm:p-6 sm:pt-[calc(var(--reader-chrome-height,0px)+1.5rem)] sm:pb-24"
          }`}
        >
          {readerMode === "scroll" ? (
            <div
              role="region"
              aria-label={t("content:pdf.continuousScroll")}
              className="flex w-full flex-col items-center gap-5 px-3 pb-6 pt-[calc(var(--reader-chrome-height,0px)+1.5rem)] sm:px-6"
            >
              {entryState || revisionBlocked ? (
                entryState
              ) : shouldWaitForFitZoom || shouldWaitForPdfDocument ? (
                <div className="inline-flex min-h-80 min-w-72 items-center justify-center gap-2 rounded-lg border border-border-default bg-surface-card px-4 text-sm font-semibold text-text-muted shadow-soft">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {t("content:pdf.loadingDocument")}
                </div>
              ) : pageCount > 0 ? (
                scrollPageIndexes.map((scrollPageIndex) => {
                  const scrollPage = pages[scrollPageIndex] ?? {
                    index: scrollPageIndex,
                    assetPath: `pages/${scrollPageIndex}`,
                    width: currentPage?.width,
                    height: currentPage?.height,
                    alt: t("content:pdf.pageAlt", {
                      page: formatter.formatNumber(scrollPageIndex + 1),
                    }),
                  };
                  const shouldMountPage =
                    shouldMountScrollPage(scrollPageIndex);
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
                      ref={(element) =>
                        registerScrollPage(scrollPageIndex, element)
                      }
                      data-pdf-scroll-page-index={scrollPageIndex}
                      className="flex w-full justify-center"
                    >
                      {shouldMountPage && pdfDocument ? (
                        <div
                          data-pdf-page-frame="true"
                          className="relative mx-auto min-w-fit"
                        >
                          <ActivityPdfPage
                            activityActive={
                              scrollPageIndex === pageIndex &&
                              !pdfLoadError &&
                              !error &&
                              !loading
                            }
                            activityIdentity={sourceId}
                            pdfDocument={pdfDocument}
                            pageNumber={scrollPageIndex + 1}
                            onCanvasRenderSuccess={() =>
                              markPainted(scrollPageIndex)
                            }
                            scale={zoom}
                            studyWords={studyWordSet}
                            onTextSelection={handleTextSelection}
                            savedHighlights={savedHighlights}
                            activeSelection={
                              textSelection?.pageIndex === scrollPageIndex
                                ? textSelection
                                : null
                            }
                            onSavedHighlightClick={handleHighlightSelection}
                            onCanvasRenderError={reportPdfRenderError}
                            onRenderError={reportPdfTextLayerError}
                          />
                          {renderSelectionMenu(scrollPageIndex)}
                        </div>
                      ) : shouldMountPage && retainedPage ? (
                        <PdfOfflinePage
                          {...retainedPage}
                          key={reader.data.identity}
                          index={scrollPageIndex}
                          style={{
                            width: placeholderWidth,
                            height: placeholderHeight,
                          }}
                        />
                      ) : shouldMountPage &&
                        sourceId &&
                        scrollPageIndex === pageIndex &&
                        !documentDenied &&
                        !reader.data.revisionChanged ? (
                        <RasterPage
                          key={reader.data.identity}
                          index={scrollPageIndex}
                          onPaint={markPainted}
                          cacheOnly={Boolean(
                            bundle?.metadata?.document_asset_path &&
                            !pdfLoadError,
                          )}
                          src={buildContentAssetUrl(
                            sourceId,
                            scrollPage.assetPath,
                            {
                              documentRevision:
                                bundle?.metadata?.document_revision,
                            },
                          )}
                          loading="eager"
                          alt={
                            scrollPage.alt ||
                            t("content:pdf.pageAlt", {
                              page: formatter.formatNumber(scrollPageIndex + 1),
                            })
                          }
                          style={{
                            width: placeholderWidth,
                            height: placeholderHeight,
                          }}
                          className="object-contain"
                        />
                      ) : (
                        <div
                          aria-label={t("content:pdf.pagePlaceholder", {
                            page: formatter.formatNumber(scrollPageIndex + 1),
                          })}
                          className="flex items-center justify-center rounded-md border border-border-default bg-surface-card text-xs font-semibold text-text-muted shadow-soft"
                          style={{
                            width: placeholderWidth,
                            height: placeholderHeight,
                          }}
                        >
                          {t("content:pdf.pageNumber", {
                            page: formatter.formatNumber(scrollPageIndex + 1),
                          })}
                        </div>
                      )}
                    </div>
                  );
                })
              ) : (
                <div className="rounded-lg border border-border-default bg-surface-card p-4 text-sm text-text-muted shadow-soft">
                  {t("content:pdf.noPages")}
                </div>
              )}
            </div>
          ) : (
            <>
              <button
                type="button"
                aria-label={t("content:pdf.previousPageGutter")}
                disabled={
                  !canUsePageGutters || pageIndex <= 0 || pageCount <= 0
                }
                onPointerDown={handleGutterPointerDown}
                onPointerUp={(event) => handleGutterPointerUp(event, -1)}
                onPointerCancel={clearGutterPointer}
                className="absolute inset-y-0 left-0 z-10 w-[18%] cursor-pointer bg-transparent outline-none transition-colors hover:bg-surface-cardHover/30 focus:bg-surface-card/30 disabled:pointer-events-none disabled:cursor-default disabled:hover:bg-transparent"
              />
              <button
                type="button"
                aria-label={t("content:pdf.nextPageGutter")}
                disabled={
                  !canUsePageGutters ||
                  pageIndex >= pageCount - 1 ||
                  pageCount <= 0
                }
                onPointerDown={handleGutterPointerDown}
                onPointerUp={(event) => handleGutterPointerUp(event, 1)}
                onPointerCancel={clearGutterPointer}
                className="absolute inset-y-0 right-0 z-10 w-[18%] cursor-pointer bg-transparent outline-none transition-colors hover:bg-surface-cardHover/30 focus:bg-surface-card/30 disabled:pointer-events-none disabled:cursor-default disabled:hover:bg-transparent"
              />
              {entryState || revisionBlocked ? (
                entryState
              ) : currentPage ? (
                shouldWaitForFitZoom ? (
                  <div className="inline-flex min-h-80 min-w-72 items-center justify-center gap-2 rounded-lg border border-border-default bg-surface-card px-4 text-sm font-semibold text-text-muted shadow-soft">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {t("content:pdf.loadingDocument")}
                  </div>
                ) : pdfDocument ? (
                  <div
                    data-pdf-page-frame="true"
                    className="relative mx-auto my-auto min-w-fit"
                  >
                    <ActivityPdfPage
                      activityActive={!pdfLoadError && !error && !loading}
                      activityIdentity={sourceId}
                      pdfDocument={pdfDocument}
                      pageNumber={clampPageIndex(pageIndex, pageCount) + 1}
                      onCanvasRenderSuccess={() => markPainted(pageIndex)}
                      scale={zoom}
                      studyWords={studyWordSet}
                      onTextSelection={handleTextSelection}
                      savedHighlights={savedHighlights}
                      activeSelection={
                        textSelection?.pageIndex ===
                        clampPageIndex(pageIndex, pageCount)
                          ? textSelection
                          : null
                      }
                      onSavedHighlightClick={handleHighlightSelection}
                      onCanvasRenderError={reportPdfRenderError}
                      onRenderError={reportPdfTextLayerError}
                    />
                    {renderSelectionMenu()}
                    {ocrResult?.status === "ready" &&
                    ocrResult.regions?.length ? (
                      <div
                        className="absolute inset-0"
                        aria-label={t("content:pdf.ocrTextLayer")}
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
                ) : retainedPage ? (
                  <div
                    className="relative mx-auto my-auto w-full max-w-[min(100%,56rem)]"
                    style={{ aspectRatio }}
                  >
                    <PdfOfflinePage
                      key={`${reader.data.identity}:${pageIndex}`}
                      {...retainedPage}
                      index={pageIndex}
                    />
                  </div>
                ) : shouldWaitForPdfDocument ? (
                  <div className="inline-flex min-h-80 min-w-72 items-center justify-center gap-2 rounded-lg border border-border-default bg-surface-card px-4 text-sm font-semibold text-text-muted shadow-soft">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {t("content:pdf.loadingDocument")}
                  </div>
                ) : (
                  <div
                    className="relative w-full max-w-[min(100%,56rem)] overflow-hidden rounded-lg border border-border-default bg-surface-card shadow-card"
                    style={{ aspectRatio }}
                  >
                    <RasterPage
                      key={imageUrl}
                      index={pageIndex}
                      onPaint={markPainted}
                      cacheOnly={Boolean(
                        bundle?.metadata?.document_asset_path && !pdfLoadError,
                      )}
                      src={imageUrl}
                      loading="eager"
                      alt={
                        currentPage.alt ||
                        t("content:pdf.pageAlt", {
                          page: formatter.formatNumber(currentPage.index + 1),
                        })
                      }
                      className="h-full w-full object-contain"
                      draggable={false}
                    />
                    {currentTextPage?.spans?.length ? (
                      <div
                        className="absolute inset-0"
                        aria-label={t("content:pdf.textLayer")}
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
                  {t("content:pdf.noPages")}
                </div>
              )}
              {!entryState &&
              !readerNotice &&
              (ocrStatus === "ready" ||
                ocrStatus === "no_text" ||
                ocrStatus === "scanning" ||
                ocrStatus === "unavailable" ||
                ocrStatus === "failed") ? (
                <div className="pointer-events-none absolute end-3 top-3 z-20 rounded-full border border-border-default bg-surface-card/95 px-3 py-1 text-xs font-semibold text-text-muted shadow-soft backdrop-blur-xl sm:end-5 sm:top-5">
                  {t(
                    ocrStatus === "ready"
                      ? "content:pdf.ocrReady"
                      : ocrStatus === "no_text"
                        ? "content:pdf.ocrNoText"
                        : ocrStatus === "scanning"
                          ? "content:pdf.ocrScanning"
                          : ocrStatus === "unavailable"
                            ? "content:pdf.ocrUnavailable"
                            : "content:pdf.ocrFailed",
                  )}
                </div>
              ) : null}
            </>
          )}
        </section>
        {readerMode === "page" && !entryState && pageCount > 0 ? (
          <nav
            ref={pageNavigationRef}
            aria-label={t("content:pdf.pageNavigation")}
            className="pointer-events-none absolute inset-x-0 bottom-[calc(var(--app-mobile-bottom-nav-height,3.9rem)+env(safe-area-inset-bottom)+0.5rem)] z-30 flex justify-center px-3 lg:bottom-4"
          >
            <div className="pointer-events-auto flex items-center gap-1 rounded-full border border-border-default bg-surface-card/95 px-1.5 py-1.5 shadow-card backdrop-blur-xl sm:gap-2 sm:px-2 sm:py-2">
              <button
                type="button"
                aria-label={t("content:pdf.previousPage")}
                disabled={pageIndex <= 0 || pageCount <= 0}
                onClick={() => void goToPage(pageIndex - 1)}
                className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-border-default bg-surface-canvas text-text-secondary hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50 sm:h-11 sm:w-11"
              >
                <ChevronLeft className="h-4 w-4 sm:h-5 sm:w-5" />
              </button>
              {showPageJump ? (
                <label className="inline-flex items-center gap-1.5 rounded-full bg-surface-canvas px-2 py-1 text-[11px] font-semibold text-text-muted sm:gap-2 sm:px-3 sm:text-xs">
                  <span>{t("content:pdf.page")}</span>
                  <input
                    aria-label={t("content:pdf.jumpToPage")}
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
                  aria-label={t("content:pdf.openPageJump")}
                  disabled={pageCount <= 0}
                  onClick={() => setShowPageJump(true)}
                  className="min-w-20 rounded-full px-2.5 py-1.5 text-center text-xs font-semibold text-text-secondary hover:bg-surface-canvas hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50 sm:min-w-24 sm:px-3 sm:py-2 sm:text-sm"
                >
                  {pageCount > 0
                    ? t("content:pdf.pagePosition", {
                        page: formatter.formatNumber(
                          clampPageIndex(pageIndex, pageCount) + 1,
                        ),
                        total: formatter.formatNumber(pageCount),
                      })
                    : t("content:pdf.pagePosition", {
                        page: formatter.formatNumber(0),
                        total: formatter.formatNumber(0),
                      })}
                </button>
              )}
              <button
                type="button"
                aria-label={t("content:pdf.nextPage")}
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
        onRetryDictionary={retryDictionary}
        onClose={closeInspector}
        onLookupInteraction={recordLookupInteraction}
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
        onExplainStyle={changeExplainStyle}
        currentStyle={explainStyle}
        onMarkAsKnown={markWordAsKnown}
        onAddToReview={addLookupTermToReview}
        lookupSourceMeta={{ sourceType: "pdf", sourceId }}
        contextualLookupSessionKey={contextualLookupSession?.key}
        conversation={contextualLookupSession ? conversation : undefined}
      />
    </div>
  );
}
