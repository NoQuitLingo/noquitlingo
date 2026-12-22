import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import {
  Check,
  Highlighter,
  Loader2,
  RotateCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useParams } from "react-router-dom";
import { OverflowMarquee } from "../../components/ui/OverflowMarquee";
import { RetryIconButton } from "../../components/ui/RetryIconButton";
import { useToast } from "../../components/ui/Toast";
import { useScrollReaderChrome } from "../../hooks/useScrollReaderChrome";
import { CollapsibleReaderChrome } from "../../components/reading/CollapsibleReaderChrome";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import { visualActivity } from "@noquitlingo/shared/current-activity";
import {
  usePdfAnnotationState,
  annotationFailureMessage,
} from "./usePdfAnnotationState";
import {
  PdfAnnotationNotice,
  PdfAnnotationStatus,
} from "./PdfAnnotationNotice";

import {
  applyNativePdfAuthToken,
  reconnectNativePdfSession,
} from "../../lib/nativePdfRuntime";
import { applyWebTheme } from "../../theme/webTheme";
import {
  getNativePdfSession,
  hasNativePdfSelectionHeader,
  isNativePdfSessionActive,
} from "../../lib/nativePdfSession";
import {
  isReadingLookupEligible,
  unwrapPdfReaderMessage,
} from "@noquitlingo/shared/pdf-reader";
import { CacheReadError } from "@noquitlingo/shared/client-cache";
import { getWebClientCache } from "../../lib/webClientCache";
import { useWebPdfReadModel } from "./useWebPdfReadModel";
import { usePdfResumeGuard } from "./usePdfContinuousNavigation";
import { PdfOfflinePage } from "./PdfOfflinePage";
import {
  usePdfConnection,
  usePdfPagePaint,
  usePdfSlowOpen,
  useWebPdfPageCache,
} from "./usePdfPages";
import { PageProgressChoice } from "../../components/reading/PageProgressChoice";
import { usePdfTextWindows } from "./usePdfTextWindows";
import { type PdfBundle, type PdfLoadPolicy } from "../../api/pdf";
import {
  newPdfAnnotationClientId,
  type PdfAnnotationId,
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
import { classifyPdfReaderError } from "./pdfReaderErrors";
import { normalizePdfPages } from "./pdfReaderState";
import { pdfActivity } from "@noquitlingo/shared/current-activity";
import { useDetailedActivitySource } from "../../currentActivity/useDetailedActivitySource";
import {
  applyWebLocaleMetadata,
  getWebI18nRuntime,
  synchronizeWebUiLocale,
} from "../../i18n/webI18n";
import { reportWebActionFailure } from "../../utils/actionFailureReporting";

const PAGE_RENDER_BUFFER = 1;
const FALLBACK_PAGE_HEIGHT = 900;

const clampPageIndex = (value: number, pageCount: number) => {
  if (pageCount <= 0) return 0;
  return Math.min(Math.max(0, value), pageCount - 1);
};

const clearDomSelection = () => {
  if (typeof window.getSelection !== "function") return;
  const selection = window.getSelection();
  selection?.removeAllRanges();
  (selection as (Selection & { empty?: () => void }) | null)?.empty?.();
};

function usePdfReaderNotice(
  text: string | undefined,
  action?: () => void | Promise<void>,
  label?: string,
  kind?: "retry",
) {
  const { addToast, dismissToast } = useToast();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!text) return;
    let current = true;
    const id = addToast(
      text,
      "warning",
      undefined,
      action && label
        ? {
            kind,
            label,
            autoDismiss: true,
            onClick: () => {
              if (!current) return;
              void Promise.resolve()
                .then(action)
                .catch(() => undefined)
                .finally(() => {
                  if (current) setAttempt((value) => value + 1);
                });
            },
          }
        : undefined,
      "top",
    );
    return () => {
      current = false;
      dismissToast(id);
    };
  }, [action, addToast, attempt, dismissToast, kind, label, text]);
}

export default function MobilePdfReaderView() {
  const { itemId } = useParams<{ itemId: string }>();
  const sourceId = itemId ? `pdf:${itemId}:0` : null;
  const reader = useWebPdfReadModel(sourceId ?? "");
  return (
    <MobilePdfReaderLifetime
      key={reader.data.identity}
      sourceId={sourceId}
      reader={reader}
    />
  );
}

function MobilePdfReaderLifetime({
  sourceId,
  reader,
}: {
  sourceId: string | null;
  reader: ReturnType<typeof useWebPdfReadModel>;
}) {
  const { formatMessage, formatter, t } = useI18n();
  const { canWrite, denyAccess, markRevisionChanged, retry, retryProgress } =
    reader.actions;
  const failureActionsRef = useRef({ denyAccess, markRevisionChanged });
  useLayoutEffect(() => {
    failureActionsRef.current = { denyAccess, markRevisionChanged };
  }, [denyAccess, markRevisionChanged]);
  const bundle: PdfBundle | null = reader.data.manifest ?? null;
  const loading =
    Boolean(sourceId) &&
    !bundle &&
    (reader.data.loading || reader.data.refreshing || !reader.data.scope);
  const aliveRef = useRef(true);
  const resumeInterruptedRef = usePdfResumeGuard(reader.data.identity);
  const navigationIntentRef = useRef(false);
  const saveScrollChanges = useRef(false);
  const [hasNavigationIntent, setHasNavigationIntent] = useState(false);
  const markNavigationIntent = useCallback(() => {
    navigationIntentRef.current = true;
    saveScrollChanges.current = true;
    setHasNavigationIntent(true);
  }, []);
  const resumeAppliedRef = useRef(false);
  const [appliedResumeIndex, setAppliedResumeIndex] = useState<number | null>(
    null,
  );
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pageElementsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const pageToSaveRef = useRef<number | null>(null);
  const lastSavedNavigationRef = useRef<number | null>(null);
  const initialRestoreIndexRef = useRef<number | null>(null);
  const initialRestoreScrolledRef = useRef(false);
  const programmaticTargetRef = useRef<number | null>(null);
  const resizeAnchor = useRef<{
    page: HTMLElement;
    fraction: number;
    restoredTop?: number;
  } | null>(null);
  const currentSourceIdRef = useRef<string | null>(sourceId);
  const documentRevisionRef = useRef<string | null>(null);
  const sourceGenerationRef = useRef(0);
  const [pdfDocument, setPdfDocument] = useState<
    (PdfDocumentProxyLike & { numPages?: number }) | null
  >(null);
  const [firstPaint, setFirstPaint] = useState<{
    document: PdfDocumentProxyLike;
    index: number;
  } | null>(null);
  const firstPaintedDocument = firstPaint?.document;
  const pdfDocumentRef = useRef(pdfDocument);
  useLayoutEffect(() => {
    pdfDocumentRef.current = pdfDocument;
  }, [pdfDocument]);
  const [pageIndex, setPageIndex] = useState(
    reader.data.resume?.pageIndex ?? 0,
  );
  const pageIndexRef = useRef(pageIndex);
  useLayoutEffect(() => {
    pageIndexRef.current = pageIndex;
  }, [pageIndex]);
  const [error, setError] = useState<MessageDescriptor | null>(null);
  const [initialTextLayerPages] = useState(
    () => reader.data.manifest?.metadata.text_layer?.pages ?? [],
  );
  const [textSelection, setTextSelection] = useState<PdfTextSelection | null>(
    null,
  );
  const [highlightSelection, setHighlightSelection] =
    useState<PdfSavedHighlightClick | null>(null);
  const [highlightsOpen, setHighlightsOpen] = useState(false);
  const [highlightsInToolbar, setHighlightsInToolbar] = useState(false);
  const [pendingDeleteHighlightId, setPendingDeleteHighlightId] =
    useState<PdfAnnotationId | null>(null);
  const creatingHighlightRef = useRef(false);
  const selectionVersionRef = useRef(0);
  const createHighlightIntentRef = useRef<{
    selection: PdfTextSelection;
    color: ContentAnnotationColor;
    revision: string;
    id: string;
  } | null>(null);
  const [selectionError, setSelectionError] = useState<{
    message: MessageDescriptor;
    retry?: () => Promise<void>;
  } | null>(null);
  const [authRetryGeneration, setAuthRetryGeneration] = useState(0);
  const { offline, generation, retryDocument, setOnline, takeReconnectRetry } =
    usePdfConnection(reader.data.identity);
  const [rasterFallback, setRasterFallback] = useState(false);
  const [renderedPageText, setRenderedPageText] = useState(
    () => new Map<number, boolean>(),
  );
  const [viewportWidth, setViewportWidth] = useState(0);
  const emptyStudyWords = useMemo(() => new Set<string>(), []);
  const runtimeCapabilities = useMemo(() => {
    installPdfJsCompatibilityPolyfills();
    return detectPdfRuntimeCapabilities();
  }, []);
  const nativeSelectionHeader = hasNativePdfSelectionHeader();
  const canLookupSelection =
    textSelection !== null && isReadingLookupEligible(textSelection.text);
  const isReadOnlyMode = !runtimeCapabilities.learningModeSupported;
  const readerMode = isReadOnlyMode ? "read-only" : "learning";

  const activeBundle = bundle?.id === sourceId ? bundle : null;
  const loadNotice =
    !loading && error
      ? offline && error.id === "content:pdf.unavailableShort"
        ? describeMessage("content:pdf.documentOffline")
        : error
      : null;
  const activeDocumentRevision =
    activeBundle?.metadata?.document_revision ?? null;
  const annotationModel = usePdfAnnotationState(
    sourceId,
    activeDocumentRevision,
  );
  const annotations = annotationModel.data.items;
  const { create: createAnnotation, remove: removeAnnotation } =
    annotationModel.actions;
  const annotationRestricted = annotationModel.data.issue === "restricted";
  const revisionChanged =
    reader.data.revisionChanged || annotationModel.data.issue === "conflict";
  const annotationsEditable =
    Boolean(activeDocumentRevision) &&
    !revisionChanged &&
    !annotationRestricted &&
    !isReadOnlyMode;
  const reloadDocument = useCallback(() => {
    if (import.meta.env.MODE !== "native-pdf") window.location.reload();
    else if (sourceId) postPdfReaderMessage({ type: "PDF_RELOAD", sourceId });
  }, [sourceId]);
  const reloadLabel = t("content:pdf.highlightReload");
  const retryLabel = t("common:actions.retry");
  usePdfReaderNotice(
    activeBundle && revisionChanged
      ? t("content:pdf.documentChanged")
      : undefined,
  );
  const bookmarkNotice =
    activeBundle && !revisionChanged && reader.data.localSaveFailed
      ? t(
          reader.data.localReady
            ? "content:pdf.progressSaveFailed"
            : "content:pdf.progressRestoreFailed",
        )
      : undefined;
  usePdfReaderNotice(bookmarkNotice);
  const annotationError = selectionError?.message ?? annotationModel.data.error;
  usePdfReaderNotice(
    revisionChanged ||
      (highlightsOpen && (!selectionError || annotationRestricted))
      ? undefined
      : annotationRestricted
        ? t("content:pdf.highlightRestricted")
        : annotationError && formatMessage(annotationError),
    selectionError && !annotationRestricted
      ? selectionError.retry
      : annotationModel.actions.refresh,
    selectionError ? retryLabel : t("content:pdf.retryHighlights"),
    "retry",
  );
  // Cache validation may deserialize the same proof again. Preserve its value
  // identity, including hierarchical evidence, without restarting PDF.js.
  const loadPolicyJson = JSON.stringify(
    activeBundle?.metadata?.pdf_load_policy ?? null,
  );
  const loadPolicy = useMemo<PdfLoadPolicy | null>(
    () => JSON.parse(loadPolicyJson),
    [loadPolicyJson],
  );
  useLayoutEffect(() => {
    documentRevisionRef.current = activeDocumentRevision;
  }, [activeDocumentRevision]);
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
  const slowOpen = usePdfSlowOpen(
    Boolean(
      activeBundle && !pdfDocument && !error && !offline && !rasterFallback,
    ),
    reader.data.identity,
  );
  const showCachedPages = Boolean(
    activeBundle &&
    !pdfDocument &&
    !error &&
    !reader.data.revisionChanged &&
    (offline || rasterFallback || slowOpen),
  );
  const { readable, markPainted, recoveryIndex } = usePdfPagePaint(
    reader.data.identity,
    pdfDocument,
    pageIndex,
    pageCount,
  );
  const selectedPageReady =
    appliedResumeIndex !== null ||
    hasNavigationIntent ||
    reader.data.resumeUnavailable;
  useWebPdfPageCache(
    reader.data.scope,
    sourceId,
    activeDocumentRevision,
    pageIndex,
    pageCount,
    Boolean(
      selectedPageReady &&
      pdfDocument &&
      readable &&
      !reader.data.revisionChanged &&
      !offline,
    ),
  );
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
  // Fit each page independently. A change in the most-visible page must
  // never rescale every preceding spacer in a mixed-size document.
  const pageSizes = useMemo(() => {
    const sizes = new Map<number, { width: number; height: number }>();
    for (const page of pages) {
      if (page.width && page.height)
        sizes.set(page.index, { width: page.width, height: page.height });
    }
    return sizes;
  }, [pages]);
  const pageScale = useCallback(
    (index: number) => {
      const width = pageSizes.get(index)?.width ?? pages[0]?.width;
      if (!viewportWidth || !width) return 1;
      return Math.min(Math.max((viewportWidth - 24) / width, 0.35), 1.5);
    },
    [pageSizes, pages, viewportWidth],
  );

  const reportPdfReaderError = useCallback(
    (
      nextError: unknown,
      options: Parameters<typeof classifyPdfReaderError>[1],
    ) => {
      const details = classifyPdfReaderError(nextError, options);
      if (!aliveRef.current) return details;
      if (details.code === "document_revision_changed") {
        if (options.operation === "document" || options.operation === "page")
          void failureActionsRef.current.denyAccess("revision-changed");
        else failureActionsRef.current.markRevisionChanged();
      }
      if (details.code === "auth_required")
        void failureActionsRef.current.denyAccess("unauthorized");
      else if (details.code === "access_denied")
        void failureActionsRef.current.denyAccess("forbidden");
      else if (
        (nextError as { status?: number } | null)?.status === 404 ||
        (nextError as { status?: number } | null)?.status === 410
      )
        void failureActionsRef.current.denyAccess("not-found");
      if (sourceId) {
        const { messageDescriptor: _messageDescriptor, ...bridgeDetails } =
          details;
        postPdfReaderMessage({
          type: "PDF_ERROR",
          sourceId,
          ...bridgeDetails,
        });
      }
      return details;
    },
    [sourceId],
  );

  const handleDocumentFailure = useCallback(
    (failure: unknown, operation: "document" | "page") => {
      const status = (failure as { status?: number } | null)?.status;
      if (!status || status >= 500) {
        setPdfDocument(null);
        setRasterFallback(true);
        return;
      }
      // HTTP authentication has already had its one scoped retry. Do not
      // turn a terminal byte failure into another credential/document loop.
      const result = reportPdfReaderError(failure, {
        operation,
        fallbackMessageDescriptor: describeMessage(
          "content:pdf.couldNotOpenTitle",
        ),
        fatal: operation === "document",
      });
      setError(result.messageDescriptor);
    },
    [reportPdfReaderError],
  );

  const handleTextWindowFailure = useCallback(
    (error: unknown, currentWindow: boolean) => {
      const status = (error as { status?: number } | null)?.status;
      if (!currentWindow && ![401, 403, 404, 409, 410].includes(status ?? 0))
        return;
      reportPdfReaderError(error, {
        operation: "page",
        fallbackMessageDescriptor: describeMessage(
          "content:pdf.selectableTextUnavailable",
        ),
        fatal: false,
      });
    },
    [reportPdfReaderError],
  );
  const textWindow = usePdfTextWindows({
    sourceId,
    revision: activeDocumentRevision ?? null,
    pageCount,
    pageIndex,
    retryEpoch: authRetryGeneration,
    initialPages: initialTextLayerPages,
    // Resolve the real resume and paint it before optional extraction competes
    // for backend/connection time. Never start an incidental page-zero window.
    enabled: Boolean(
      selectedPageReady && pdfDocument && firstPaintedDocument === pdfDocument,
    ),
    onFailure: handleTextWindowFailure,
  });
  const textLayerPages = textWindow.pages;
  // An offline window can fail before PDF.js finishes its own text layer.
  // Offer retry only if the visible page actually finished without text.
  const showTextRetry =
    !loadNotice &&
    !revisionChanged &&
    Boolean(textWindow.error) &&
    renderedPageText.get(pageIndex) === false;
  const chrome = useScrollReaderChrome(
    sourceId ?? "",
    highlightsOpen || Boolean(loadNotice) || showTextRetry,
  );

  useLayoutEffect(() => {
    aliveRef.current = true;
    const retire = () => {
      aliveRef.current = false;
      sourceGenerationRef.current += 1;
    };
    const unsubscribe = getWebClientCache().subscribe((change) => {
      if (change.kind === "scope") retire();
    });
    return () => {
      unsubscribe();
      retire();
    };
  }, []);

  useEffect(() => {
    const failure = reader.data.error ?? reader.data.progressError;
    if (!failure) return;
    const status =
      failure instanceof CacheReadError
        ? ((
            {
              unauthorized: 401,
              forbidden: 403,
              "not-found": 404,
              "revision-changed": 409,
            } as Record<string, number>
          )[failure.code] ?? 503)
        : (failure as { status?: number }).status;
    const details = reportPdfReaderError(
      { status },
      {
        operation: reader.data.error ? "bundle" : "progress",
        fallbackMessageDescriptor: describeMessage(
          "content:pdf.unavailableShort",
        ),
        fatal: !bundle,
      },
    );
    if (!bundle) setError(details.messageDescriptor);
  }, [
    bundle,
    reader.data.error,
    reader.data.progressError,
    reportPdfReaderError,
  ]);

  const resumeIndex = reader.data.resume?.pageIndex;
  useLayoutEffect(() => {
    if (appliedResumeIndex !== null && reader.data.progressConflict)
      resumeInterruptedRef.current = true;
    if (
      resumeIndex === undefined ||
      resumeIndex === appliedResumeIndex ||
      pageCount <= 0 ||
      reader.data.revisionChanged
    )
      return;
    const interrupted =
      navigationIntentRef.current || resumeInterruptedRef.current;
    if (interrupted && appliedResumeIndex !== null) return;
    resumeAppliedRef.current = true;
    setAppliedResumeIndex(resumeIndex);
    if (interrupted) return;
    const index = clampPageIndex(resumeIndex, pageCount);
    // A live correction can also move backward to the first page.
    const align = index > 0 || appliedResumeIndex !== null;
    resizeAnchor.current = null;
    initialRestoreIndexRef.current = align ? index : null;
    initialRestoreScrolledRef.current = !align;
    programmaticTargetRef.current = initialRestoreIndexRef.current;
    setPageIndex(index);
  }, [
    appliedResumeIndex,
    pageCount,
    reader.data.progressConflict,
    reader.data.revisionChanged,
    resumeIndex,
    resumeInterruptedRef,
  ]);

  const savedHighlights = useMemo<PdfSavedHighlight[]>(() => {
    return annotations
      .filter((annotation) => annotation.annotation_type === "highlight")
      .map((annotation) => ({
        id: annotation.id,
        status: annotation.status ?? "saved",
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
  // Local annotations use opaque client IDs. A screen reader should hear
  // the passage, not an internal UUID. Preserve numeric legacy references.
  const highlightLabel = (highlight: PdfSavedHighlight) => {
    if (typeof highlight.id === "number") return String(highlight.id);
    const excerpt = Array.from(highlight.text.trim().replace(/\s+/g, " "));
    return excerpt.length > 72
      ? excerpt.slice(0, 72).join("") + "…"
      : excerpt.join("");
  };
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
  const getRenderedPageHeight = (index: number) =>
    (pageSizes.get(index)?.height ?? FALLBACK_PAGE_HEIGHT) * pageScale(index);

  useEffect(() => {
    currentSourceIdRef.current = sourceId;
  }, [sourceId]);

  // A raw scrollTop points at a different page once every preceding page
  // changes scale. Capture the visible page while its old layout still exists.
  useLayoutEffect(() => {
    let measuredWidth = 0;
    let measuredHeight = 0;
    const measure = () => {
      const root = scrollRef.current;
      const bounds = root?.getBoundingClientRect();
      const width = bounds?.width ?? window.innerWidth;
      const height = bounds?.height ?? window.innerHeight;
      if (!Number.isFinite(width) || width <= 0 || height <= 0) return;
      if (width === measuredWidth && height === measuredHeight) return;
      // Even a height-only resize can change the most-visible page.
      // Report that page, but don't write progress until another gesture.
      if (initialRestoreScrolledRef.current) saveScrollChanges.current = false;
      measuredHeight = height;
      if (width === measuredWidth) return;
      measuredWidth = width;
      // Preserve the original unrounded fraction across multiple display
      // changes. Read a fresh line if the reader has actually moved.
      const prior = resizeAnchor.current;
      if (
        root &&
        prior?.restoredTop === root.scrollTop &&
        root.contains(prior.page)
      ) {
        setViewportWidth(width);
        return;
      }
      resizeAnchor.current = null;
      if (root && bounds && initialRestoreScrolledRef.current) {
        if (root.scrollTop > 0) {
          // Anchor the top line, not the most-visible page: those can differ
          // across a page break, and the gap between pages does not scale.
          const index = pageIndexRef.current;
          const current = pageElementsRef.current.get(index);
          const page =
            current &&
            index > 0 &&
            current.getBoundingClientRect().top > bounds.top
              ? (pageElementsRef.current.get(index - 1) ?? current)
              : current;
          const rect = page?.getBoundingClientRect();
          if (page && rect && rect.height > 0)
            resizeAnchor.current = {
              page,
              fraction: (bounds.top - rect.top) / rect.height,
            };
        }
      }
      setViewportWidth(width);
    };
    measure();
    const element = scrollRef.current;
    if (!element || typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    // ResizeObserver runs between layout and paint. Commit page sizes and
    // restore the top line before WebKit presents a narrowed scrollport
    // containing the previous (potentially much wider) pages.
    const observer = new ResizeObserver(() => flushSync(measure));
    // Header notices change padding, not the viewport bounds measured above.
    observer.observe(element, { box: "border-box" });
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const anchor = resizeAnchor.current;
    const root = scrollRef.current;
    if (!anchor || !root?.contains(anchor.page)) return;
    const rect = anchor.page.getBoundingClientRect();
    root.scrollTop +=
      rect.top -
      root.getBoundingClientRect().top +
      anchor.fraction * rect.height;
    anchor.restoredTop = root.scrollTop;
  }, [viewportWidth]);

  useEffect(() => {
    if (!sourceId) {
      setError(describeMessage("content:pdf.missingItem"));
      return;
    }
    if (!activeDocumentRevision) return;

    sourceGenerationRef.current += 1;
    selectionVersionRef.current++;
    createHighlightIntentRef.current = null;
    setError(null);
    setTextSelection(null);
    setHighlightSelection(null);
    setHighlightsOpen(false);
    setPendingDeleteHighlightId(null);
    setSelectionError(null);
    setRenderedPageText(new Map());
    clearDomSelection();
  }, [
    activeDocumentRevision,
    authRetryGeneration,
    reportPdfReaderError,
    sourceId,
  ]);

  useEffect(() => {
    const documentAssetPath = activeBundle?.metadata?.document_asset_path;
    if (navigationIntentRef.current || resumeAppliedRef.current) {
      initialRestoreIndexRef.current = pageIndexRef.current;
      programmaticTargetRef.current =
        pageIndexRef.current > 0 ? pageIndexRef.current : null;
      initialRestoreScrolledRef.current = false;
    }
    setPdfDocument(null);
    setRenderedPageText(new Map());
    if (offline) setRasterFallback(true);
    if (!sourceId || !documentAssetPath || offline) return;
    let cancelled = false;
    let loadedDocument: PdfDocumentProxyLike | null = null;
    const requestGeneration = sourceGenerationRef.current;
    const abortController = new AbortController();
    const retryReconnect = takeReconnectRetry(abortController.signal);
    const open = async () => {
      if (generation && getNativePdfSession()?.version === 2) {
        await reconnectNativePdfSession();
        if (
          cancelled ||
          !aliveRef.current ||
          sourceGenerationRef.current !== requestGeneration
        )
          return null;
      }
      return loadPdfDocument(sourceId, documentAssetPath, {
        signal: abortController.signal,
        documentRevision: activeBundle?.metadata?.document_revision,
        deliveryUrl: reader.data.manifest?.metadata.document_delivery_url,
        loadPolicy,
        mobileWebView: true,
      });
    };
    void open()
      .then((documentProxy) => {
        if (!documentProxy) return;
        const nextDocument = documentProxy as unknown as PdfDocumentProxyLike;
        loadedDocument = nextDocument;
        if (
          cancelled ||
          !aliveRef.current ||
          sourceGenerationRef.current !== requestGeneration
        ) {
          void Promise.resolve()
            .then(() => destroyPdfDocument(nextDocument))
            .catch(() => undefined);
          loadedDocument = null;
          return;
        }
        // PDF.js coalesces getPage by index. Let the worker resolve the
        // restored page while React lays out the directory, not afterwards.
        // Never guess page zero while progress is still being restored.
        if (resumeAppliedRef.current || navigationIntentRef.current) {
          const target = programmaticTargetRef.current ?? pageIndexRef.current;
          // PdfJsPage awaits the same promise and owns error reporting.
          void nextDocument.getPage(target + 1).catch(() => undefined);
        }
        setRasterFallback(false);
        setPdfDocument(nextDocument);
      })
      .catch((loadError) => {
        if (cancelled || abortController.signal.aborted) return;
        setPdfDocument(null);
        handleDocumentFailure(loadError, "document");
        retryReconnect?.(loadError);
      });
    return () => {
      cancelled = true;
      abortController.abort();
      const documentToDestroy = loadedDocument;
      loadedDocument = null;
      void Promise.resolve()
        .then(() => destroyPdfDocument(documentToDestroy))
        .catch((destroyError) => {
          reportWebActionFailure(destroyError, {
            operation: "pdf.document.destroy",
            severity: "warning",
          });
        });
    };
  }, [
    activeBundle?.metadata?.document_asset_path,
    activeBundle?.metadata?.document_revision,
    reader.data.manifest?.metadata.document_delivery_url,
    loadPolicy,
    offline,
    generation,
    authRetryGeneration,
    handleDocumentFailure,
    takeReconnectRetry,
    sourceId,
  ]);

  useEffect(() => {
    if (!sourceId || !activeBundle || pageCount <= 0 || error) return;
    postPdfReaderMessage({
      type: "PDF_READY",
      contentLanguage: activeBundle.metadata?.content_language,
      sourceId,
      documentRevision: activeBundle.metadata?.document_revision ?? undefined,
      title: activeBundle.title,
      pageCount,
      annotationCount: annotations.length,
      supportsHighlightsToolbar: true,
      mode: readerMode,
      readOnlyReason: runtimeCapabilities.readOnlyReason,
    });
  }, [
    activeBundle,
    annotations.length,
    error,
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
    const updateVisiblePage = (nextIndex: number) => {
      const index = clampPageIndex(nextIndex, pageCount);
      if (
        programmaticTargetRef.current === null &&
        saveScrollChanges.current &&
        index !== pageIndexRef.current
      )
        pageToSaveRef.current = index;
      programmaticTargetRef.current = null;
      setPageIndex(index);
    };
    if (typeof IntersectionObserver === "undefined") {
      const syncPageFromScroll = () => {
        if (
          !initialRestoreScrolledRef.current &&
          initialRestoreIndexRef.current !== null
        )
          return;
        const rootRect = root.getBoundingClientRect();
        let bestIndex = pageIndexRef.current;
        let bestDistance = Number.POSITIVE_INFINITY;
        pageElementsRef.current.forEach((element, index) => {
          const rect = element.getBoundingClientRect();
          const distance = Math.abs(rect.top - rootRect.top);
          if (distance < bestDistance) {
            bestDistance = distance;
            bestIndex = index;
          }
        });
        if (
          programmaticTargetRef.current !== null &&
          bestIndex !== programmaticTargetRef.current
        )
          return;
        updateVisiblePage(bestIndex);
      };
      root.addEventListener("scroll", syncPageFromScroll, { passive: true });
      syncPageFromScroll();
      return () => root.removeEventListener("scroll", syncPageFromScroll);
    }
    const visiblePages = new Map<number, number>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const index = Number((entry.target as HTMLElement).dataset.pageIndex);
          if (!Number.isFinite(index)) continue;
          if (entry.isIntersecting)
            visiblePages.set(index, entry.intersectionRatio);
          else visiblePages.delete(index);
        }
        // IntersectionObserver reports changed entries, not the complete visible
        // set. Keep the observer and compare every visible page to avoid toggling
        // the page label back to a less-visible neighbor on partial callbacks.
        const nextIndex = [...visiblePages.entries()].sort(
          (a, b) =>
            b[1] - a[1] ||
            Number(b[0] === pageIndexRef.current) -
              Number(a[0] === pageIndexRef.current),
        )[0]?.[0];
        if (
          !initialRestoreScrolledRef.current &&
          initialRestoreIndexRef.current !== null
        )
          return;
        if (
          programmaticTargetRef.current !== null &&
          nextIndex !== programmaticTargetRef.current
        )
          return;
        if (nextIndex !== undefined && Number.isFinite(nextIndex))
          updateVisiblePage(nextIndex);
      },
      { root, threshold: [0.45, 0.65, 0.85] },
    );
    pageElementsRef.current.forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, [pageCount, pdfDocument, showCachedPages, sourceId]);

  useLayoutEffect(() => {
    if (
      (!pdfDocument && !showCachedPages) ||
      pageCount <= 0 ||
      initialRestoreScrolledRef.current
    )
      return;
    const restoreIndex = initialRestoreIndexRef.current;
    if (restoreIndex !== null && restoreIndex !== pageIndex) return;
    if (restoreIndex !== null)
      pageElementsRef.current
        .get(restoreIndex)
        ?.scrollIntoView({ block: "start" });
    initialRestoreScrolledRef.current = true;
  }, [appliedResumeIndex, pageCount, pageIndex, pdfDocument, showCachedPages]);

  useEffect(() => {
    if (!sourceId || pageCount <= 0 || !aliveRef.current) return;
    if (selectedPageReady)
      postPdfReaderMessage({ type: "PAGE_CHANGED", sourceId, pageIndex });
    if (showCachedPages)
      postPdfReaderMessage({ type: "PDF_OFFLINE_PAGE", sourceId, readable });
    else if (
      readable &&
      pdfDocument &&
      selectedPageReady &&
      !reader.data.revisionChanged
    )
      postPdfReaderMessage({
        type: "PDF_PAGE_RENDERED",
        sourceId,
        pageIndex,
        documentRevision: activeDocumentRevision ?? undefined,
      });
    if (
      !activeDocumentRevision ||
      !readable ||
      pageToSaveRef.current !== pageIndex ||
      !canWrite()
    )
      return;
    if (lastSavedNavigationRef.current === pageIndex) return;
    lastSavedNavigationRef.current = pageIndex;
    void reader.actions.saveProgress(pageIndex).catch((progressError) => {
      reportPdfReaderError(progressError, {
        operation: "progress",
        fallbackMessageDescriptor: describeMessage(
          "content:pageProgress.localSaveFailed",
        ),
        fatal: false,
      });
    });
  }, [
    activeDocumentRevision,
    canWrite,
    pdfDocument,
    readable,
    showCachedPages,
    reader.actions,
    reader.data.localReady,
    reader.data.revisionChanged,
    selectedPageReady,
    pageCount,
    pageIndex,
    reportPdfReaderError,
    sourceId,
  ]);

  const refreshAnnotations = annotationModel.actions.refresh;

  const scrollToPage = useCallback(
    (nextPageIndex: number) => {
      if (!aliveRef.current) return;
      markNavigationIntent();
      const clamped = clampPageIndex(nextPageIndex, pageCount);
      resizeAnchor.current = null;
      pageToSaveRef.current = clamped;
      initialRestoreIndexRef.current = clamped;
      programmaticTargetRef.current = clamped;
      initialRestoreScrolledRef.current = false;
      setPageIndex(clamped);
      const element = pageElementsRef.current.get(clamped);
      if (element) {
        element.scrollIntoView({ block: "start", behavior: "smooth" });
        initialRestoreScrolledRef.current = true;
      }
    },
    [markNavigationIntent, pageCount],
  );

  useEffect(() => {
    if (!sourceId) return;
    let lastSentAt = 0;
    const interaction = () => {
      if (!aliveRef.current || Date.now() - lastSentAt < 1000) return;
      lastSentAt = Date.now();
      postPdfReaderMessage({ type: "PDF_INTERACTION", sourceId });
    };
    const root = scrollRef.current;
    root?.addEventListener("scroll", interaction, { passive: true });
    window.addEventListener("pointerdown", interaction, { passive: true });
    window.addEventListener("touchstart", interaction, { passive: true });
    return () => {
      root?.removeEventListener("scroll", interaction);
      window.removeEventListener("pointerdown", interaction);
      window.removeEventListener("touchstart", interaction);
    };
  }, [sourceId]);

  const clearSelection = useCallback(() => {
    selectionVersionRef.current++;
    setTextSelection(null);
    setHighlightSelection(null);
    setSelectionError(null);
    createHighlightIntentRef.current = null;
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
        event.target.closest(
          "[data-pdf-selection-menu], [data-toast-placement], [data-pdf-recovery-action]",
        )
      )
        return;
      clearSelection();
    };
    const handleTouchStart = (event: TouchEvent) => {
      // WebKit can dispatch touchstart to the page under a native selection
      // handle. Keep that live range for the drag; a tap can still dismiss it.
      if (textSelection && window.getSelection()?.isCollapsed === false) return;
      handlePointerOutside(event);
    };
    window.addEventListener("mousedown", handlePointerOutside);
    window.addEventListener("touchstart", handleTouchStart, { passive: true });
    return () => {
      window.removeEventListener("mousedown", handlePointerOutside);
      window.removeEventListener("touchstart", handleTouchStart);
    };
  }, [clearSelection, highlightSelection, textSelection]);

  const normalizeSelectionRects = useCallback(
    (selection: PdfTextSelection) => {
      const pageSize = pageSizes.get(selection.pageIndex);
      const scale = pageScale(selection.pageIndex);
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
    [pageScale, pageSizes],
  );

  const handleTextSelection = useCallback(
    (selection: PdfTextSelection) => {
      if (!sourceId || isReadOnlyMode) return;
      selectionVersionRef.current++;
      createHighlightIntentRef.current = null;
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
    if (nativeSelectionHeader) {
      if (!canLookupSelection) return;
      clearSelection();
    } else {
      clearDomSelection();
    }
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
  }, [
    activeBundle?.title,
    canLookupSelection,
    clearSelection,
    isReadOnlyMode,
    nativeSelectionHeader,
    sourceId,
    textSelection,
  ]);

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
    async function saveHighlight(color: ContentAnnotationColor) {
      const documentRevision = activeDocumentRevision;
      if (
        !sourceId ||
        !documentRevision ||
        !textSelection ||
        !annotationsEditable
      )
        return;
      if (!aliveRef.current || creatingHighlightRef.current) return;
      const pageSize = pageSizes.get(textSelection.pageIndex);
      const requestGeneration = sourceGenerationRef.current;
      const hasNativeGeometry = Boolean(textSelection.pdfQuadPoints?.length);
      if (
        createHighlightIntentRef.current?.selection !== textSelection ||
        createHighlightIntentRef.current.color !== color ||
        createHighlightIntentRef.current.revision !== documentRevision
      ) {
        createHighlightIntentRef.current = {
          selection: textSelection,
          color,
          revision: documentRevision,
          id: newPdfAnnotationClientId(),
        };
      }
      const intent = createHighlightIntentRef.current;
      creatingHighlightRef.current = true;
      try {
        const created = await createAnnotation(
          {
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
          },
          intent.id,
        );
        if (
          !created ||
          !aliveRef.current ||
          sourceGenerationRef.current !== requestGeneration
        )
          return;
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
        postPdfReaderMessage({
          type: "HIGHLIGHT_CREATED",
          annotation: created,
        });
        if (createHighlightIntentRef.current === intent) clearSelection();
      } catch (createError) {
        if (
          currentSourceIdRef.current !== sourceId ||
          sourceGenerationRef.current !== requestGeneration ||
          createHighlightIntentRef.current !== intent
        )
          return;
        const details = reportPdfReaderError(createError, {
          operation: "annotations",
          fallbackMessageDescriptor: describeMessage(
            "content:pdf.highlightSaveFailed",
          ),
          fatal: false,
        });
        const code = (createError as { code?: string } | null)?.code;
        if (code === "conflict" || code === "restricted") return;
        setSelectionError({
          message: annotationFailureMessage(
            createError,
            details.messageDescriptor,
          ),
          ...(code !== "invalid-data" && code !== "capacity"
            ? {
                retry: async () => {
                  if (createHighlightIntentRef.current === intent)
                    await saveHighlight(color);
                },
              }
            : {}),
        });
      } finally {
        creatingHighlightRef.current = false;
      }
    },
    [
      createAnnotation,
      activeDocumentRevision,
      annotationsEditable,
      clearSelection,
      normalizeSelectionRects,
      pageSizes,
      reportPdfReaderError,
      sourceId,
      textSelection,
    ],
  );

  const deleteHighlightById = useCallback(
    async function removeHighlight(
      annotationId: PdfAnnotationId,
      options: { clearActiveSelection?: boolean } = {},
    ) {
      if (!sourceId || !annotationsEditable || !aliveRef.current) return;
      const deletedAnnotation = annotations.find(
        (item) => item.id === annotationId,
      );
      if (!deletedAnnotation) return;
      const requestGeneration = sourceGenerationRef.current;
      const selectionVersion = selectionVersionRef.current;
      try {
        if (!(await removeAnnotation(annotationId))) return;
        if (
          !aliveRef.current ||
          sourceGenerationRef.current !== requestGeneration
        )
          return;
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
        if (selectionVersionRef.current === selectionVersion) {
          if (options.clearActiveSelection) clearSelection();
          else setSelectionError(null);
        }
      } catch (deleteError) {
        if (
          currentSourceIdRef.current !== sourceId ||
          sourceGenerationRef.current !== requestGeneration
        )
          return;
        const details = reportPdfReaderError(deleteError, {
          operation: "annotations",
          fallbackMessageDescriptor: describeMessage(
            "content:pdf.highlightRemoveFailed",
          ),
          fatal: false,
        });
        setPendingDeleteHighlightId((current) =>
          current === annotationId ? null : current,
        );
        const code = (deleteError as { code?: string } | null)?.code;
        if (code === "conflict" || code === "restricted") return;
        if (selectionVersionRef.current === selectionVersion)
          setSelectionError({
            message: annotationFailureMessage(
              deleteError,
              details.messageDescriptor,
            ),
            retry: async () => {
              if (selectionVersionRef.current === selectionVersion)
                await removeHighlight(annotationId, options);
            },
          });
      }
    },
    [
      removeAnnotation,
      annotationsEditable,
      annotations,
      clearSelection,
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

  useEffect(() => {
    const applyNativeAuth = async (
      message: Extract<NativeToPdfReaderMessage, { type: "SET_AUTH" }>,
    ) => {
      try {
        applyNativePdfAuthToken(message.accessToken);
        if (message.retry) {
          setError(null);
          void retry();
          setAuthRetryGeneration((value) => value + 1);
          return;
        }
      } catch (authError) {
        const details = reportPdfReaderError(authError, {
          operation: "bundle",
          fallbackMessageDescriptor: describeMessage(
            "content:pdf.accessRefreshFailed",
          ),
          fatal: true,
        });
        setError(details.messageDescriptor);
      }
    };

    const handleNativeMessage = (event: MessageEvent) => {
      const session = getNativePdfSession();
      if (!session || !isNativePdfSessionActive()) return;
      const message = parseNativeToPdfReaderMessage(
        unwrapPdfReaderMessage(event.data, session),
      );
      if (!message) return;

      switch (message.type) {
        case "SET_AUTH":
          void applyNativeAuth(message);
          break;
        case "PDF_CONNECTIVITY":
          setOnline(message.online);
          break;
        case "GO_TO_PAGE":
          scrollToPage(message.pageIndex);
          break;
        case "REFRESH_ANNOTATIONS":
          void refreshAnnotations();
          break;
        case "PDF_HIGHLIGHTS":
          // Keep the edge tab on standalone web and older native readers.
          // Only an admitted host with its own button takes over the action.
          if (message.action === "attach") setHighlightsInToolbar(true);
          else {
            resumeInterruptedRef.current = true;
            setPendingDeleteHighlightId(null);
            setHighlightsOpen((open) => !open);
          }
          break;
        case "PDF_SELECTION_ACTION":
          // A native tap may arrive after a handle moved or selection cleared.
          if (
            !nativeSelectionHeader ||
            !textSelection ||
            message.selectionId !== selectionVersionRef.current
          )
            break;
          // A handle drag can precede the debounced selection report. The
          // old toolbar must not look up or save the previous word meanwhile.
          if (message.action !== "clear" && textSelection.matchesRange) {
            const live = window.getSelection?.();
            if (
              live?.rangeCount &&
              !live.isCollapsed &&
              !textSelection.matchesRange(live.getRangeAt(0))
            )
              break;
          }
          resumeInterruptedRef.current = true;
          if (message.action === "lookup") handleSelectionLookup();
          else if (message.action === "clear") clearSelection();
          else if (message.action === "highlight")
            void handleCreateHighlight(message.color);
          break;
        case "SET_THEME":
          applyWebTheme(document.documentElement, message.colorScheme);
          break;
        case "SET_LOCALE":
          // Packaged readers have no browser preferences or PWA manifest.
          void (
            import.meta.env.MODE === "native-pdf"
              ? getWebI18nRuntime()
                  .changeLocale(message.locale)
                  .then(() => {
                    applyWebLocaleMetadata(
                      getWebI18nRuntime(),
                      document,
                      false,
                    );
                  })
              : synchronizeWebUiLocale(message.locale)
          ).catch((localeError) => {
            reportWebActionFailure(localeError, {
              operation: "pdf.locale.synchronize",
              severity: "warning",
            });
          });
          break;
        default:
          break;
      }
    };

    window.addEventListener("message", handleNativeMessage);
    return () => window.removeEventListener("message", handleNativeMessage);
  }, [
    clearSelection,
    handleCreateHighlight,
    handleSelectionLookup,
    nativeSelectionHeader,
    refreshAnnotations,
    reportPdfReaderError,
    resumeInterruptedRef,
    retry,
    scrollToPage,
    setOnline,
    textSelection,
  ]);

  useEffect(() => {
    if (!nativeSelectionHeader || !sourceId) return;
    postPdfReaderMessage({
      type: "PDF_SELECTION_HEADER",
      sourceId,
      selection: textSelection
        ? {
            id: selectionVersionRef.current,
            canLookup: canLookupSelection,
            canHighlight: annotationsEditable,
          }
        : null,
    });
  }, [
    annotationsEditable,
    canLookupSelection,
    nativeSelectionHeader,
    sourceId,
    textSelection,
  ]);

  // Saved highlights keep their existing anchored menu. An older native host
  // or the standalone Web route still needs the original text selection menu.
  const selectionMenuAnchor =
    (nativeSelectionHeader ? null : textSelection?.menuAnchor) ??
    highlightSelection?.menuAnchor ??
    null;

  useDetailedActivitySource(
    sourceId
      ? {
          ownerId: "web:mobile-pdf-reader",
          domain: "pdf",
          activity: "reading_pdf",
          title: activeBundle?.title || t("content:pdf.readerTitle"),
          resource: {
            type: "pdf",
            id: sourceId,
            title: activeBundle?.title,
            revision: activeDocumentRevision ?? undefined,
          },
          data: {
            loading,
            error: Boolean(error),
            readerMode,
            pageIndex: clampPageIndex(pageIndex, pageCount),
            pageNumber:
              pageCount > 0 ? clampPageIndex(pageIndex, pageCount) + 1 : 0,
            pageCount,
            zoomPercent: Math.round(pageScale(pageIndex) * 100),
            renderedPages: Array.from(renderedPageText.keys())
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
      <PageProgressChoice
        conflict={reader.data.progressConflict}
        onChoose={async (choice) => {
          const page = await reader.actions.chooseProgress(choice);
          if (page !== undefined) scrollToPage(page);
        }}
      />
      <CollapsibleReaderChrome hidden={chrome.hidden}>
        {!isNativePdfSessionActive() ? (
          <header className="min-w-0 shrink-0 border-b border-border-default bg-surface-card px-3 py-2">
            <h1 className="min-w-0 text-sm font-bold">
              <OverflowMarquee
                text={activeBundle?.title || t("content:pdf.readerTitle")}
                testId="mobile-pdf-title"
              />
            </h1>
            {!loadNotice && !revisionChanged ? (
              <p
                data-testid="mobile-pdf-page-label"
                className="min-h-4 text-xs font-semibold tabular-nums text-text-muted"
              >
                {pageCount > 0 && (reader.data.resume || selectedPageReady)
                  ? t("content:pdf.pageOf", {
                      page: formatter.formatNumber(
                        clampPageIndex(
                          !hasNavigationIntent && appliedResumeIndex === null
                            ? (reader.data.resume?.pageIndex ?? pageIndex)
                            : pageIndex,
                          pageCount,
                        ) + 1,
                      ),
                      total: formatter.formatNumber(pageCount),
                    })
                  : t("content:pdf.loading")}
              </p>
            ) : null}
          </header>
        ) : null}

        {loadNotice ? (
          <div
            role="alert"
            data-pdf-recovery-action="true"
            className="flex items-center justify-between gap-2 border-b border-border-default bg-surface-card px-4 py-2 text-sm text-text-secondary"
          >
            <span>{formatMessage(loadNotice)}</span>
            {sourceId ? (
              <RetryIconButton
                label={t("content:pdf.reloadReader")}
                onClick={() => {
                  if (activeBundle) {
                    setError(null);
                    setAuthRetryGeneration((value) => value + 1);
                  }
                  void retry();
                }}
              />
            ) : null}
          </div>
        ) : showTextRetry ? (
          <div
            role="alert"
            data-pdf-recovery-action="true"
            className="mx-3 mb-3 flex items-center justify-between gap-2 rounded-md border border-border-default bg-surface-card px-3 py-2 text-sm text-text-muted"
          >
            <span>{t("content:pdf.selectableTextUnavailable")}</span>
            <RetryIconButton
              label={t("content:pdf.retryText")}
              onClick={textWindow.retry}
            />
          </div>
        ) : null}
      </CollapsibleReaderChrome>

      {highlightsOpen ? (
        <aside
          role="region"
          aria-label={t("content:pdf.pdfHighlights")}
          data-pdf-highlights-panel="true"
          className="fixed bottom-0 end-0 top-[3.25rem] z-40 flex w-[min(21rem,86vw)] flex-col border-s border-border-default bg-surface-card/95 shadow-xl backdrop-blur-xl"
        >
          <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border-default px-4 py-3">
            <div className="min-w-0">
              <h2 className="text-xs font-bold uppercase tracking-normal text-text-muted">
                {t("content:pdf.highlights")}
              </h2>
              <p className="mt-1 text-xs font-semibold text-text-secondary">
                {t("content:pdf.savedCount", {
                  count: formatter.formatNumber(savedHighlights.length),
                })}
              </p>
            </div>
            <button
              type="button"
              aria-label={t("content:pdf.closeHighlights")}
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
            {!revisionChanged &&
            (annotationRestricted || annotationModel.data.error) ? (
              <PdfAnnotationNotice
                issue={annotationModel.data.issue}
                error={annotationModel.data.error}
                onRetry={refreshAnnotations}
              />
            ) : null}
            {savedHighlightsByPage.length > 0 ? (
              <div className="space-y-3">
                {savedHighlightsByPage.map(
                  ([highlightPageIndex, pageHighlights]) => (
                    <section key={highlightPageIndex} className="space-y-1.5">
                      <h3 className="px-1 text-[11px] font-bold uppercase tracking-normal text-text-muted">
                        {t("content:pdf.pageNumber", {
                          page: formatter.formatNumber(highlightPageIndex + 1),
                        })}
                      </h3>
                      {pageHighlights.map((highlight) => (
                        <div
                          key={highlight.id}
                          className="group relative rounded border border-border-default bg-surface-canvas/70 pe-11 transition-colors hover:bg-surface-raisedHover"
                        >
                          <button
                            type="button"
                            aria-label={t("content:pdf.highlightA11y", {
                              id: highlightLabel(highlight),
                              page: formatter.formatNumber(
                                highlight.pageIndex + 1,
                              ),
                            })}
                            onClick={() => {
                              setPendingDeleteHighlightId(null);
                              scrollToPage(highlight.pageIndex);
                            }}
                            className="flex w-full items-start gap-2 px-2 py-2 text-start text-xs font-semibold text-text-secondary"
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
                          {!isReadOnlyMode ? (
                            <button
                              type="button"
                              aria-label={
                                pendingDeleteHighlightId === highlight.id
                                  ? t(
                                      "content:pdf.confirmDeleteHighlightA11y",
                                      {
                                        id: highlightLabel(highlight),
                                      },
                                    )
                                  : t("content:pdf.deleteHighlightA11y", {
                                      id: highlightLabel(highlight),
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
                                  void deleteHighlightById(highlight.id, {
                                    clearActiveSelection:
                                      highlightSelection?.highlightId ===
                                      highlight.id,
                                  });
                                  return;
                                }
                                setPendingDeleteHighlightId(highlight.id);
                              }}
                              className="absolute end-0 top-0 inline-flex h-11 w-11 items-center justify-center rounded-full text-text-muted transition-colors hover:bg-surface-cardHover hover:text-status-error-fg"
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
                {t("content:pdf.noHighlights")}
              </p>
            )}
          </div>
        </aside>
      ) : activeBundle &&
        !highlightsInToolbar &&
        (!loadNotice || pdfDocument) ? (
        <button
          type="button"
          aria-label={t("content:pdf.highlights")}
          aria-expanded="false"
          data-pdf-highlights-tab="true"
          onClick={() => setHighlightsOpen(true)}
          title={t("content:pdf.highlights")}
          className="fixed end-0 top-1/2 z-40 inline-flex h-12 w-10 -translate-y-1/2 items-center justify-center rounded-s-md border border-e-0 border-border-default bg-surface-card/95 text-text-secondary shadow-card backdrop-blur-xl hover:bg-surface-canvas hover:text-text-primary"
        >
          <Highlighter className="h-4 w-4" />
        </button>
      ) : null}
      {activeBundle && (revisionChanged || bookmarkNotice) ? (
        <button
          type="button"
          aria-label={revisionChanged ? reloadLabel : retryLabel}
          aria-description={bookmarkNotice}
          data-pdf-recovery-action="true"
          title={revisionChanged ? reloadLabel : bookmarkNotice}
          onClick={() => {
            if (revisionChanged) reloadDocument();
            else void retryProgress?.().catch(() => undefined);
          }}
          className="fixed end-0 top-[calc(50%+1.75rem)] z-40 inline-flex h-11 w-10 items-center justify-center rounded-s-md border border-e-0 border-border-default bg-surface-card/95 text-text-secondary shadow-card hover:text-text-primary"
        >
          <RotateCw className="h-4 w-4" />
        </button>
      ) : null}

      <main
        ref={scrollRef}
        {...chrome.scrollBindings}
        data-pdf-scroll-root="true"
        data-testid="mobile-pdf-scroll-root"
        onPointerDown={(event) => {
          if (
            (event.target as Element).closest(
              "button, a, input, select, textarea, [role='button']",
            )
          )
            return;
          markNavigationIntent();
          programmaticTargetRef.current = null;
          initialRestoreScrolledRef.current = true;
        }}
        onWheel={() => {
          markNavigationIntent();
          programmaticTargetRef.current = null;
          initialRestoreScrolledRef.current = true;
        }}
        onTouchStart={(event) => {
          if (
            (event.target as Element).closest(
              "button, a, input, select, textarea, [role='button']",
            )
          )
            return;
          markNavigationIntent();
          programmaticTargetRef.current = null;
          initialRestoreScrolledRef.current = true;
        }}
        className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-0 pb-3 pt-[calc(var(--reader-chrome-height,0px)+0.75rem)]"
        style={{
          overflowAnchor: "none",
          scrollPaddingTop: "var(--reader-chrome-height, 0px)",
        }}
      >
        {isReadOnlyMode ? (
          <div className="mx-3 mb-3 rounded-md border border-border-default bg-surface-card px-3 py-2 text-xs font-semibold text-text-muted">
            {t("content:pdf.readOnlyMode")}
          </div>
        ) : null}
        {(loadNotice || reader.data.revisionChanged) &&
        !pdfDocument ? null : loading ||
          (activeBundle && !pdfDocument && !showCachedPages) ? (
          <div className="flex h-full items-center justify-center text-sm font-semibold text-text-muted">
            <Loader2 className="me-2 h-4 w-4 animate-spin" />
            {t("content:pdf.loading")}
          </div>
        ) : (pdfDocument || showCachedPages) && pageCount > 0 ? (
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
                {showCachedPages &&
                sourceId &&
                reader.data.scope &&
                activeDocumentRevision &&
                Math.abs(index - pageIndex) <= 1 ? (
                  <PdfOfflinePage
                    scope={reader.data.scope}
                    sourceId={sourceId}
                    revision={activeDocumentRevision}
                    index={index}
                    onPaint={markPainted}
                    onRetry={retryDocument}
                    recoveryIndex={recoveryIndex}
                    offline={offline}
                    pending={!offline && !rasterFallback}
                    style={{ height: getRenderedPageHeight(index) }}
                  />
                ) : pdfDocument && mountedPageIndexes.has(index) ? (
                  <div className="relative mx-auto w-fit">
                    {firstPaintedDocument === pdfDocument ||
                    index === pageIndex ? (
                      <PdfJsPage
                        pdfDocument={pdfDocument}
                        pageNumber={index + 1}
                        scale={pageScale(index)}
                        studyWords={emptyStudyWords}
                        savedHighlights={
                          // Saved marks need the real canvas geometry, not the
                          // asynchronous text layer. Include them in the first
                          // live frame after the native preview is retired.
                          renderedPageText.has(index) ||
                          (firstPaint?.document === pdfDocument &&
                            firstPaint.index === index)
                            ? savedHighlights
                            : []
                        }
                        activeSelection={
                          !isReadOnlyMode && textSelection?.pageIndex === index
                            ? textSelection
                            : null
                        }
                        fallbackTextPage={textPagesByIndex.get(index) ?? null}
                        onTextSelection={handleTextSelection}
                        onCanvasRenderSuccess={() => {
                          if (
                            !aliveRef.current ||
                            pdfDocumentRef.current !== pdfDocument
                          )
                            return;
                          // Let the requested page paint before adjacent pages
                          // compete for image decode, worker time, and ranges.
                          if (
                            index === pageIndexRef.current &&
                            firstPaintedDocument !== pdfDocument
                          )
                            setFirstPaint({ document: pdfDocument, index });
                          return markPainted(index);
                        }}
                        onRenderSuccess={(hasSelectableText) => {
                          if (
                            !aliveRef.current ||
                            pdfDocumentRef.current !== pdfDocument
                          )
                            return;
                          if (
                            index === pageIndexRef.current &&
                            firstPaintedDocument !== pdfDocument
                          )
                            setFirstPaint({ document: pdfDocument, index });
                          setRenderedPageText((previous) =>
                            previous.get(index) === hasSelectableText
                              ? previous
                              : new Map(previous).set(index, hasSelectableText),
                          );
                        }}
                        onSavedHighlightClick={(event) => {
                          if (isReadOnlyMode) return;
                          selectionVersionRef.current++;
                          createHighlightIntentRef.current = null;
                          setHighlightSelection(event);
                          setTextSelection(null);
                          setSelectionError(null);
                        }}
                        onCanvasRenderError={(renderError) => {
                          if (
                            !aliveRef.current ||
                            pdfDocumentRef.current !== pdfDocument
                          )
                            return;
                          if (
                            index === pageIndexRef.current ||
                            (renderError as { status?: number })?.status
                          )
                            handleDocumentFailure(renderError, "page");
                        }}
                        onRenderError={(renderError) => {
                          if (
                            !aliveRef.current ||
                            pdfDocumentRef.current !== pdfDocument
                          )
                            return;
                          handleTextWindowFailure(
                            renderError,
                            index === pageIndexRef.current,
                          );
                        }}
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
                              aria-label={t("content:pdf.lookupSelection")}
                              title={t("content:pdf.lookupSelection")}
                              onClick={handleSelectionLookup}
                              className="inline-flex h-9 w-9 items-center justify-center rounded text-text-primary"
                            >
                              <Search className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              aria-label={t("content:pdf.highlight")}
                              title={t("content:pdf.highlight")}
                              onClick={() =>
                                void handleCreateHighlight("yellow")
                              }
                              disabled={!annotationsEditable}
                              className="inline-flex h-9 w-9 items-center justify-center rounded text-text-primary"
                            >
                              <Highlighter className="h-4 w-4" />
                            </button>
                            {PDF_HIGHLIGHT_COLORS.map((color) => (
                              <button
                                key={color.id}
                                type="button"
                                aria-label={t("content:pdf.highlightColor", {
                                  color: t(`content:pdf.colors.${color.id}`),
                                })}
                                title={t("content:pdf.highlightColor", {
                                  color: t(`content:pdf.colors.${color.id}`),
                                })}
                                onClick={() =>
                                  void handleCreateHighlight(color.id)
                                }
                                disabled={!annotationsEditable}
                                className="h-7 w-7 rounded border border-border-default"
                                style={{ backgroundColor: color.swatch }}
                              />
                            ))}
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              aria-label={t("content:pdf.lookupHighlight")}
                              title={t("content:pdf.lookupHighlight")}
                              onClick={handleHighlightLookup}
                              className="inline-flex h-9 w-9 items-center justify-center rounded text-text-primary"
                            >
                              <Search className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              aria-label={t("content:pdf.deleteHighlight")}
                              title={t("content:pdf.deleteHighlight")}
                              onClick={() => void handleDeleteHighlight()}
                              disabled={!annotationsEditable}
                              className="inline-flex h-9 w-9 items-center justify-center rounded text-status-danger-fg"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </>
                        )}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        ) : (
          <div className="mx-4 rounded-md border border-border-default bg-surface-card p-3 text-sm font-semibold text-text-muted">
            {t("content:pdf.noPagesShort")}
          </div>
        )}
      </main>
    </div>
  );
}
