import {
  memo,
  startTransition,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
  type PointerEvent,
  type SyntheticEvent,
} from "react";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import {
  authService,
  contentProgressApi,
  runWithRequestDeadline,
  usageFailureFromPayload,
} from "@noquitlingo/api";
import {
  ChevronLeft,
  ChevronRight,
  RotateCcw,
  ScanText,
  SlidersHorizontal,
} from "lucide-react";
import {
  message as describeMessage,
  type LocaleFormatter,
  type MessageDescriptor,
} from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  RenderedLearningActivity,
  useLearningAttempt,
} from "../../telemetry/useActiveLearning";

import {
  ContentActivityBuffer,
  getVisualReaderNotice,
  type LookupOrigin,
  type VisualReaderNotice,
} from "@noquitlingo/shared";
import {
  refreshCapabilitiesOnRejection,
  useClientCapabilities,
} from "@noquitlingo/shared/client-policy";
import {
  comicActivity,
  createVisualTextRegionActivityContribution,
} from "@noquitlingo/shared/current-activity";

import { ApiError, authFetch } from "../../api/auth";
import { useWebComicReadModel } from "./useWebComicReadModel";
import { PageProgressChoice } from "../../components/reading/PageProgressChoice";
import { getWebClientCache } from "../../lib/webClientCache";
import { useCacheAdmission, useOcrReadRefresh } from "@noquitlingo/shared";
import { ocrLanguageHint } from "@noquitlingo/shared/client-cache";
import {
  rememberDeviceComicPage,
  useComicOcrProvider,
} from "../../utils/deviceComicOcr";
import {
  devicePage,
  openDeviceComicScan,
  readDeviceComicPage,
  scanDeviceComicPage,
  OriginalPageUnavailable,
  ComicModelMissing,
} from "../../api/deviceComicOcr";
import { subscribeDeviceComicPages } from "./deviceComicBatch";
import { BackIconButton } from "../../components/ui";
import { setLexicalMastery } from "../../api/client";
import {
  getComicOcrStatus,
  scanComicOcrPage,
  type ContentOcrResponse,
  type ContentOcrResult,
} from "../../api/comic";
import { trackEvent } from "../../utils/analyticsTracker";
import {
  buildContentAssetUrl,
  buildContentImageUrl,
  isOriginalImageDeliverySource,
} from "../../utils/mediaUrl";
import OriginalReaderImage from "../../components/OriginalReaderImage";
import { navigateBackOr } from "../../utils/navigation";
import WordInspector from "../../components/reading/WordInspector";
import { useWordExplainer } from "../../hooks/useWordExplainer";
import { lexicalFields, materialLanguage } from "@noquitlingo/language-core";
import { useHighlightState } from "../../hooks/useHighlightState";
import { useActivitySource } from "../../utils/currentActivity";
import { getActivityPlatform } from "../../currentActivity/platform";
import {
  reportWebActionFailure,
  resolveWebActionFailure,
} from "../../utils/actionFailureReporting";
import {
  COMIC_READER_ROOT_CLASS,
  COMIC_SCROLL_IMAGE_FILL_CLASS,
  COMIC_SCROLL_IMAGE_PLACEHOLDER_CLASS,
  getAdjacentComicPageIndexes,
  getComicPagePosition,
  getBoundedComicPageIndex,
  getComicPageAspectRatio,
  getComicPageIndexFromProgressRatio,
  getComicPageIndexFromScrollPosition,
  getComicPageIndexesToLoad,
  getComicOcrOverlayRect,
  getComicReaderModeStorageKey,
  getComicSourceId,
  getComicScrollTargetTop,
  getInitialComicReaderMode,
  isComicOcrGeometryInteractive,
  normalizeComicPages,
  shouldRefreshComicScrollLoadWindow,
  type ComicOcrBBox,
  type ComicScrollPageMetric,
  type ComicPageMeasuredShape,
  type ComicReaderMode,
} from "./comicReaderState";

const IDLE_THRESHOLD_MS = 30_000;
const ACTIVITY_FLUSH_INTERVAL_MS = 30_000;
const SCROLL_IMAGE_LOAD_BEFORE = 6;
const SCROLL_IMAGE_LOAD_AFTER = 14;
const SCROLL_IMAGE_RETAIN_BEFORE = 10;
const SCROLL_IMAGE_RETAIN_AFTER = 22;
const SCROLL_IMAGE_REFRESH_BEFORE = 3;
const SCROLL_IMAGE_REFRESH_AFTER = 7;

const settingsChoiceClass = (selected: boolean) =>
  `min-w-0 break-words rounded px-2 py-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring ${
    selected
      ? "bg-action-primary-bg text-text-inverse"
      : "bg-surface-canvas text-text-secondary hover:bg-surface-raisedHover hover:text-text-primary"
  }`;

export type FitMode = "page" | "width";

export interface ComicPage {
  index: number;
  assetPath: string;
  imageUrl?: string;
  width?: number | null;
  height?: number | null;
  alt?: string | null;
}

export interface ComicOcrOverlayRegion {
  id: string;
  text: string;
  bbox: ComicOcrBBox;
  confidence?: number | null;
  geometryQuality?: string | null;
  geometrySource?: string | null;
}

export interface ComicOcrOverlayResult {
  sourceId: string;
  pageIndex: number;
  imageWidth: number;
  imageHeight: number;
  coordinateSpace: string;
  coordinateUnit: string;
  geometryBackprojected: boolean;
  regions: ComicOcrOverlayRegion[];
}

export type ComicOcrUiStatus =
  | "idle"
  | "checking"
  | "scanning"
  | "ready"
  | "no_text"
  | "unavailable"
  | "failed";

export interface ComicOcrLookupPayload {
  word: string;
  contextSentence: string;
  regionId: string;
  sourceMeta: { sourceType: "comic"; sourceId: string };
}

type ComicPageImageUrlResolver = (page: ComicPage) => string;

interface ComicScrollPagesProps {
  pages: ComicPage[];
  pageCount: number;
  getPageImageUrl: ComicPageImageUrlResolver;
  loadedPageIndexes: Set<number>;
  measuredPageShapes: Record<string, ComicPageMeasuredShape>;
  onPageElement: (index: number, element: HTMLDivElement | null) => void;
  onPageMeasure: (page: ComicPage, image: HTMLImageElement) => void;
  onImageLoad: (
    page: ComicPage,
    index: number,
    event: SyntheticEvent<HTMLImageElement>,
  ) => void;
  onImageError: (index: number) => void;
  onRetryImage: () => void;
  currentOcrPageIndex?: number;
  ocrResult?: ComicOcrOverlayResult | null;
  ocrOverlayVisible?: boolean;
  onOcrRegionClick?: (region: ComicOcrOverlayRegion) => void;
}

interface ComicScrollPageProps {
  page: ComicPage;
  activityActive: boolean;
  index: number;
  pageCount: number;
  getPageImageUrl: ComicPageImageUrlResolver;
  isLoaded: boolean;
  measuredShape?: ComicPageMeasuredShape | null;
  onPageElement: (index: number, element: HTMLDivElement | null) => void;
  onPageMeasure: (page: ComicPage, image: HTMLImageElement) => void;
  onImageLoad: (
    page: ComicPage,
    index: number,
    event: SyntheticEvent<HTMLImageElement>,
  ) => void;
  onImageError: (index: number) => void;
  onRetryImage: () => void;
  ocrResult?: ComicOcrOverlayResult | null;
  ocrOverlayVisible?: boolean;
  onOcrRegionClick?: (region: ComicOcrOverlayRegion) => void;
}

interface ComicProgressSeekPillProps {
  label: string;
  percent: number;
  onSeekRatio: (ratio: number) => void;
}

export interface ComicReaderShellProps {
  title?: string;
  pages: ComicPage[];
  sourceId: string;
  currentPage: number;
  readerMode: ComicReaderMode;
  fitMode: FitMode;
  loading: boolean;
  error?: MessageDescriptor | null;
  readerNotice?: VisualReaderNotice | null;
  imageError: boolean;
  imageRetryKey?: number;
  scrollLoadedPageIndexes?: Set<number>;
  getPageImageUrl?: ComicPageImageUrlResolver;
  onBack: () => void;
  onBackToLibrary: () => void;
  onRetryLoad?: () => void;
  onChangeReaderMode: (mode: ComicReaderMode) => void;
  onChangeFitMode: (mode: FitMode) => void;
  onGoToPage: (pageIndex: number) => void;
  onSeekRatio: (ratio: number) => void;
  onRetryImage: () => void;
  onImageError: (pageIndex: number) => void;
  scrollContainerRef?: RefObject<HTMLDivElement | null>;
  onScroll?: () => void;
  onPageElement?: (index: number, element: HTMLDivElement | null) => void;
  onScrollImageLoad?: (
    page: ComicPage,
    index: number,
    event: SyntheticEvent<HTMLImageElement>,
  ) => void;
  ocrResult?: ComicOcrOverlayResult | null;
  ocrOverlayDefaultVisible?: boolean;
  ocrStatus?: ComicOcrUiStatus;
  ocrStatusMessage?: MessageDescriptor | null;
  studyWordSet?: Set<string>;
  onRequestOcrScan?: () => void;
  deviceOcr?: boolean;
  onCancelOcrScan?: () => void;
  onOcrTokenLookup?: (payload: ComicOcrLookupPayload) => void;
}

const OCR_TOKEN_PATTERN = /[A-Za-z]+(?:'[A-Za-z]+)?|\d+/g;
const OCR_TRAILING_HASH_ARTIFACT_PATTERN = /\s*#{3,}\s*$/;

const cleanOcrDisplayText = (text: string) =>
  text.replace(OCR_TRAILING_HASH_ARTIFACT_PATTERN, "").trim();

const normalizeOcrStudyToken = (token: string) =>
  token.replace(/[’]/g, "'").toLowerCase().trim();

const splitOcrTextSegments = (text: string) => {
  const segments: Array<{ text: string; token?: string }> = [];
  let cursor = 0;
  for (const match of text.matchAll(OCR_TOKEN_PATTERN)) {
    const token = match[0];
    const index = match.index ?? cursor;
    if (index > cursor) {
      segments.push({ text: text.slice(cursor, index) });
    }
    segments.push({ text: token, token });
    cursor = index + token.length;
  }
  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor) });
  }
  return segments.length > 0 ? segments : [{ text }];
};

const mapContentOcrResultToComicOverlay = (
  result?: ContentOcrResult | null,
): ComicOcrOverlayResult | null => {
  if (!result || result.status !== "ready") return null;
  const regions = (result.regions ?? [])
    .filter((region) => region.bbox && region.text.trim())
    .map((region) => ({
      id: region.id,
      text: region.text,
      bbox: {
        x: region.bbox?.x ?? 0,
        y: region.bbox?.y ?? 0,
        width: region.bbox?.width ?? 0,
        height: region.bbox?.height ?? 0,
      },
      confidence: region.confidence ?? region.recognition_confidence ?? null,
      geometryQuality: region.geometry_quality,
      geometrySource: region.geometry_source,
    }))
    .filter((region) => region.bbox.width > 0 && region.bbox.height > 0);

  if (regions.length === 0) return null;

  const pageIndex =
    typeof result.target.index === "number" &&
    Number.isFinite(result.target.index)
      ? result.target.index
      : Number.parseInt(result.target.id, 10);
  if (!Number.isFinite(pageIndex) || pageIndex < 0) return null;

  return {
    sourceId: result.source_id,
    pageIndex,
    imageWidth: result.image_width,
    imageHeight: result.image_height,
    coordinateSpace: result.coordinate_space,
    coordinateUnit: result.coordinate_unit,
    geometryBackprojected: result.geometry_backprojected,
    regions,
  };
};

const getOcrRequestErrorMessage = (error: unknown) =>
  resolveWebActionFailure(
    error,
    {
      titleDescriptor: describeMessage("content:comic.ocrUnavailable"),
      messageDescriptor: describeMessage(
        error instanceof ApiError && error.status === 503
          ? "content:comic.ocrUnavailableServer"
          : "content:comic.ocrScanFailed",
      ),
    },
    { operation: "comic.ocr.page.scan" },
  ).messageDescriptor;

const formatPageLabel = (
  index: number,
  pageCount: number,
  formatter: LocaleFormatter,
  t: ReturnType<typeof useI18n>["t"],
) => {
  const position = getComicPagePosition(index, pageCount);
  return t("content:comic.pagePosition", {
    page: formatter.formatNumber(position.current),
    total: formatter.formatNumber(position.total),
  });
};

function ComicOcrOverlay({
  result,
  page,
  measuredShape,
  onRegionClick,
}: {
  result: ComicOcrOverlayResult;
  page: ComicPage;
  measuredShape?: ComicPageMeasuredShape | null;
  onRegionClick: (region: ComicOcrOverlayRegion) => void;
}) {
  const { t } = useI18n();
  const interactive = isComicOcrGeometryInteractive({
    coordinateSpace: result.coordinateSpace,
    coordinateUnit: result.coordinateUnit,
    geometryBackprojected: result.geometryBackprojected,
    imageWidth: result.imageWidth,
    imageHeight: result.imageHeight,
    pageWidth: page.width,
    pageHeight: page.height,
  });
  void measuredShape;
  if (!interactive || result.regions.length === 0) return null;

  return (
    <div
      className="pointer-events-none absolute inset-0 z-30"
      aria-hidden={false}
    >
      {result.regions.map((region) => {
        const regionHasTrustedGeometry =
          region.geometryQuality === "provider" &&
          ["line_detector", "layout_block", "word_detector"].includes(
            region.geometrySource || "",
          );
        if (!regionHasTrustedGeometry) return null;
        const rect = getComicOcrOverlayRect({
          bbox: region.bbox,
          imageWidth: result.imageWidth,
          imageHeight: result.imageHeight,
          renderedWidth: 100,
          renderedHeight: 100,
        });
        if (!rect) return null;
        return (
          <button
            key={region.id}
            type="button"
            aria-label={t("content:comic.ocrRegion", {
              text: region.text,
            })}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onRegionClick(region);
            }}
            className="pointer-events-auto absolute rounded-[2px] bg-action-primary-bg/[0.04] outline outline-1 outline-offset-[1px] outline-action-primary-bg/80 ring-1 ring-surface-canvas/20 transition hover:bg-action-primary-bg/10 focus:outline-2 focus:outline-action-primary-bg"
            style={{
              left: `${rect.left}%`,
              top: `${rect.top}%`,
              width: `${rect.width}%`,
              height: `${rect.height}%`,
            }}
          />
        );
      })}
    </div>
  );
}

function ComicOcrTokenChooser({
  region,
  sourceId,
  studyWordSet = new Set<string>(),
  onClose,
  onLookup,
}: {
  region: ComicOcrOverlayRegion;
  sourceId: string;
  studyWordSet?: Set<string>;
  onClose: () => void;
  onLookup?: (payload: ComicOcrLookupPayload) => void;
}) {
  const { t } = useI18n();
  const displayText = cleanOcrDisplayText(region.text);
  const lookupContext = displayText || region.text;
  const segments = splitOcrTextSegments(lookupContext);
  return (
    <>
      <button
        type="button"
        aria-label={t("content:comic.closeOcrPanel")}
        data-testid="comic-ocr-text-panel-click-away"
        onClick={onClose}
        className="pointer-events-auto absolute inset-0 z-40 cursor-default bg-transparent"
      />
      <div
        data-testid="comic-ocr-text-panel"
        onClick={(event) => event.stopPropagation()}
        className="pointer-events-auto absolute left-1/2 top-4 z-50 w-[min(30rem,calc(100%-2rem))] -translate-x-1/2 rounded-xl border border-border-default bg-surface-canvas/95 p-4 text-text-primary shadow-2xl backdrop-blur-xl"
      >
        <div className="flex items-start justify-between gap-3">
          <p className="min-w-0 flex-1 text-base font-semibold leading-7 text-text-primary">
            {segments.map((segment, index) => {
              const token = segment.token;
              const isStudyWord = token
                ? studyWordSet.has(normalizeOcrStudyToken(token))
                : false;
              return token ? (
                <button
                  key={`${segment.text}:${index}`}
                  type="button"
                  onClick={() => {
                    onLookup?.({
                      word: token,
                      contextSentence: lookupContext,
                      regionId: region.id,
                      sourceMeta: { sourceType: "comic", sourceId },
                    });
                  }}
                  className={
                    isStudyWord
                      ? "study-highlight study-highlight-warm rounded-[3px] px-0.5 font-semibold text-text-primary no-underline transition hover:bg-action-primary-bg/10 hover:text-text-primary focus:outline-none focus:ring-2 focus:ring-action-primary-bg/50"
                      : "rounded-[3px] px-0.5 font-semibold text-action-primary-bg underline decoration-action-primary-bg/35 underline-offset-4 transition hover:bg-action-primary-bg/10 hover:decoration-action-primary-bg focus:outline-none focus:ring-2 focus:ring-action-primary-bg/50"
                  }
                  title={
                    isStudyWord ? t("content:comic.studiedWord") : undefined
                  }
                >
                  {segment.text}
                </button>
              ) : (
                <span key={`${segment.text}:${index}`}>{segment.text}</span>
              );
            })}
          </p>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded-full border border-border-default px-2 py-1 text-xs font-semibold text-text-secondary transition hover:bg-surface-raisedHover hover:text-text-primary"
          >
            {t("common:actions.close")}
          </button>
        </div>
      </div>
    </>
  );
}

function ComicProgressSeekPill({
  label,
  percent,
  onSeekRatio,
}: ComicProgressSeekPillProps) {
  const { t } = useI18n();
  const handlePointerDown = useCallback(
    (event: PointerEvent<HTMLButtonElement>) => {
      const rect = event.currentTarget.getBoundingClientRect();
      if (rect.width <= 0) return;
      onSeekRatio((event.clientX - rect.left) / rect.width);
    },
    [onSeekRatio],
  );

  return (
    <button
      type="button"
      aria-label={t("content:comic.jumpToPage", {
        pageType: t("content:comic.pageType"),
        label,
      })}
      onPointerDown={handlePointerDown}
      className="pointer-events-auto min-w-[132px] rounded-full border border-border-default bg-surface-canvas/90 px-3 py-2 text-center shadow-lg backdrop-blur-xl transition hover:bg-surface-raisedHover"
    >
      <span className="block text-xs font-bold text-text-primary">{label}</span>
      <div className="mt-1 h-1 overflow-hidden rounded-full bg-surface-raised">
        <div
          className="h-full rounded-full bg-action-primary-bg"
          style={{ width: `${percent}%` }}
        />
      </div>
    </button>
  );
}

const ComicScrollPage = memo(function ComicScrollPage({
  page,
  activityActive,
  index,
  pageCount,
  getPageImageUrl,
  isLoaded,
  measuredShape,
  onPageElement,
  onPageMeasure,
  onImageLoad,
  onImageError,
  onRetryImage,
  ocrResult = null,
  ocrOverlayVisible = false,
  onOcrRegionClick,
}: ComicScrollPageProps) {
  const { formatter, t } = useI18n();
  const imageUrl = getPageImageUrl(page);
  const aspectRatio = getComicPageAspectRatio(page, measuredShape);

  return (
    <div
      ref={(element) => onPageElement(index, element)}
      className="m-0 p-0 leading-none"
    >
      {isLoaded ? (
        <OriginalReaderImage
          src={imageUrl}
          alt={page.alt || formatPageLabel(index, pageCount, formatter, t)}
          width={page.width || undefined}
          height={page.height || undefined}
          draggable={false}
          decoding="async"
          loading="lazy"
          onLoad={(event) => {
            onPageMeasure(page, event.currentTarget);
            window.requestAnimationFrame(() => onImageLoad(page, index, event));
          }}
          onError={() => onImageError(index)}
          className={COMIC_SCROLL_IMAGE_FILL_CLASS}
        >
          {({ image, ready: imageReady, unavailable: imageFailed, retry }) => (
            <div
              className="relative w-full overflow-hidden bg-surface-canvas"
              style={{ aspectRatio }}
            >
              {activityActive && imageReady && !imageFailed ? (
                <RenderedLearningActivity identity={page.assetPath} />
              ) : null}
              {!imageReady && !imageFailed ? (
                <div
                  aria-hidden="true"
                  className={COMIC_SCROLL_IMAGE_PLACEHOLDER_CLASS}
                />
              ) : null}
              {imageFailed ? (
                <div className="absolute inset-0 flex items-center justify-center bg-surface-raised p-6 text-center">
                  <div>
                    <p className="text-sm font-bold text-text-primary">
                      {t("content:comic.pageLoadFailed")}
                    </p>
                    <p className="mt-1 text-xs text-text-muted">
                      {formatPageLabel(index, pageCount, formatter, t)}
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        retry();
                        if (!isOriginalImageDeliverySource(imageUrl))
                          onRetryImage();
                      }}
                      className="mt-3 inline-flex items-center gap-2 rounded-full bg-action-primary-bg px-3 py-1.5 text-xs font-semibold text-text-inverse"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      {t("content:comic.retryPage")}
                    </button>
                  </div>
                </div>
              ) : null}
              {image}
              {ocrOverlayVisible && ocrResult && onOcrRegionClick ? (
                <ComicOcrOverlay
                  result={ocrResult}
                  page={page}
                  measuredShape={measuredShape}
                  onRegionClick={onOcrRegionClick}
                />
              ) : null}
            </div>
          )}
        </OriginalReaderImage>
      ) : (
        <div
          className="relative w-full bg-surface-canvas"
          style={{ aspectRatio }}
        >
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-surface-canvas"
          />
        </div>
      )}
    </div>
  );
});

const ComicScrollPages = memo(function ComicScrollPages({
  pages,
  pageCount,
  getPageImageUrl,
  loadedPageIndexes,
  measuredPageShapes,
  onPageElement,
  onPageMeasure,
  onImageLoad,
  onImageError,
  onRetryImage,
  currentOcrPageIndex,
  ocrResult = null,
  ocrOverlayVisible = false,
  onOcrRegionClick,
}: ComicScrollPagesProps) {
  return (
    <div className="mx-auto w-full max-w-5xl bg-surface-canvas leading-none">
      {pages.map((page, index) => (
        <ComicScrollPage
          key={page.assetPath}
          page={page}
          index={index}
          pageCount={pageCount}
          getPageImageUrl={getPageImageUrl}
          isLoaded={loadedPageIndexes.has(index)}
          activityActive={index === currentOcrPageIndex}
          measuredShape={measuredPageShapes[page.assetPath]}
          onPageElement={onPageElement}
          onPageMeasure={onPageMeasure}
          onImageLoad={onImageLoad}
          onImageError={onImageError}
          onRetryImage={onRetryImage}
          ocrResult={index === currentOcrPageIndex ? ocrResult : null}
          ocrOverlayVisible={ocrOverlayVisible && index === currentOcrPageIndex}
          onOcrRegionClick={onOcrRegionClick}
        />
      ))}
    </div>
  );
});

export default function ComicReaderView({
  savedRevision,
}: { savedRevision?: string } = {}) {
  const { itemId = "" } = useParams();
  useLearningAttempt("reading", getComicSourceId(itemId), Boolean(itemId));
  const model = useWebComicReadModel(getComicSourceId(itemId));
  const { scope, epoch } = useCacheAdmission(getWebClientCache());
  const provider = useComicOcrProvider(scope);
  if (
    savedRevision &&
    (provider !== "device" ||
      (model.data.manifest &&
        model.data.manifest.metadata.document_revision !== savedRevision))
  )
    return <Navigate to="/library" replace />;
  // Remount the lookup owner on a privacy change. Its delayed dictionary
  // callbacks must never inherit a new provider's disclosure policy.
  return (
    <ComicReaderContent
      key={`${model.data.identity}:${epoch}:${provider}`}
      model={model}
      deviceOcr={provider === "device"}
      savedOnly={Boolean(savedRevision)}
      scope={scope}
    />
  );
}

function ComicReaderContent({
  model,
  deviceOcr,
  savedOnly,
  scope,
}: {
  deviceOcr: boolean;
  savedOnly: boolean;
  scope: string | null;
  model: ReturnType<typeof useWebComicReadModel>;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { itemId = "" } = useParams();
  const sourceId = useMemo(() => getComicSourceId(itemId), [itemId]);
  const readerModeStorageKey = useMemo(
    () => getComicReaderModeStorageKey(itemId),
    [itemId],
  );

  const bundle = model.data.manifest;
  const documentRevision = bundle?.metadata?.document_revision;
  const offer = useClientCapabilities()?.features.ocr;
  const canScanPage =
    !savedOnly &&
    (deviceOcr
      ? Boolean(
          scope &&
          window.noQuitLingoDesktop?.comicOcr &&
          offer?.state !== "locked",
        )
      : offer?.state === "available");
  const languageHint = ocrLanguageHint(bundle?.metadata);
  const scanController = useRef<AbortController | null>(null);
  const { version: ocrRefreshVersion, refresh: refreshOcr } = useOcrReadRefresh(
    getWebClientCache(),
    documentRevision ? `${sourceId}:${documentRevision}` : null,
    !deviceOcr,
  );
  const imageDeliveryUrls = bundle?.metadata?.image_delivery_urls;
  const getPageImageUrl = useCallback(
    (page: ComicPage) =>
      page.imageUrl ??
      buildContentImageUrl(sourceId, page.assetPath, {
        kind: "comic",
        documentRevision,
        imageDeliveryUrls,
      }),
    [sourceId, documentRevision, imageDeliveryUrls],
  );
  const pages = useMemo(
    () => (bundle ? normalizeComicPages(bundle) : []),
    [bundle],
  );
  const [currentPage, setCurrentPage] = useState(0);
  const [readerMode, setReaderMode] = useState<ComicReaderMode>(() => {
    let persistedMode: string | null = null;
    try {
      persistedMode = window.localStorage.getItem(readerModeStorageKey);
    } catch {
      /* optional preference */
    }
    return getInitialComicReaderMode({ pages, persistedMode });
  });
  const [scrollLoadedPageIndexes, setScrollLoadedPageIndexes] = useState<
    Set<number>
  >(new Set());
  const [fitMode, setFitMode] = useState<FitMode>("page");
  const loading = model.data.loading;
  const error =
    !bundle && model.data.error
      ? describeMessage("content:comic.openFailed")
      : null;
  const [documentChanged, setDocumentChanged] = useState(false);
  const [resumeApplied, setResumeApplied] = useState(false);
  const imageProbe = useRef<AbortController | null>(null);
  const canWrite = model.actions.canWrite;
  const documentActions = useRef(model.actions);
  useLayoutEffect(() => {
    documentActions.current = model.actions;
  }, [model.actions]);
  const handleDocumentFailure = useCallback(async (failure: unknown) => {
    if (!(failure instanceof ApiError) || usageFailureFromPayload(failure))
      return;
    if ([401, 403, 404, 410].includes(failure.status)) {
      await documentActions.current.denyAccess(
        failure.status === 401
          ? "unauthorized"
          : failure.status === 403
            ? "forbidden"
            : "not-found",
      );
    } else if (failure.status === 409) {
      documentActions.current.markRevisionChanged();
      setDocumentChanged(true);
    }
  }, []);
  const [imageError, setImageError] = useState(false);
  const [imageRetryKey, setImageRetryKey] = useState(0);

  const currentPageRef = useRef(0);
  const readerModeRef = useRef<ComicReaderMode>(readerMode);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const scrollPageRefs = useRef<Array<HTMLDivElement | null>>([]);
  const scrollPageMetricsRef = useRef<ComicScrollPageMetric[]>([]);
  const scrollRafRef = useRef<number | null>(null);
  const progressHydratedRef = useRef(false);
  const dirtyProgressRef = useRef(false);
  const lastInteractionAtRef = useRef<number | null>(null);
  const activityBuffer = useRef(new ContentActivityBuffer()).current;
  const pageCountRef = useRef(0);
  const completedTrackedRef = useRef(false);
  const imageFailureTrackedRef = useRef<Set<number>>(new Set());
  const ocrRequestSeqRef = useRef(0);
  const readerActiveRef = useRef(true);

  const pageCount = pages.length;
  const [currentOcrResult, setCurrentOcrResult] =
    useState<ComicOcrOverlayResult | null>(null);
  const [ocrStatus, setOcrStatus] = useState<ComicOcrUiStatus>("idle");
  const [ocrStatusMessage, setOcrStatusMessage] =
    useState<MessageDescriptor | null>(null);
  const { learningLanguage, contentLanguage } = materialLanguage(
    bundle?.metadata,
  );
  const highlightState = useHighlightState(learningLanguage);
  const [sessionStudyWordSet, setSessionStudyWordSet] = useState<Set<string>>(
    new Set(),
  );
  const [sessionKnownWords, setSessionKnownWords] = useState<Set<string>>(
    new Set(),
  );
  const studyWordSet = useMemo(() => {
    const next = new Set([
      ...highlightState.studyWordSet,
      ...sessionStudyWordSet,
    ]);
    sessionKnownWords.forEach((word) => next.delete(word));
    return next;
  }, [highlightState.studyWordSet, sessionKnownWords, sessionStudyWordSet]);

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
    contentRevision: documentRevision,
    ...(deviceOcr
      ? { lookupPolicy: "local-only" as const, logLookups: false }
      : {}),
  });
  const dismissLookup = useEffectEvent(() => {
    if (selectedWord) closeInspector();
  });
  useLayoutEffect(() => {
    dismissLookup();
    return () => scanController.current?.abort();
  }, [sourceId, documentRevision, currentPage]);
  useEffect(() => {
    if (!deviceOcr || !scope) return;
    return subscribeDeviceComicPages((page) => {
      if (
        page.scope === scope &&
        page.sourceId === sourceId &&
        page.documentRevision === documentRevision &&
        page.pageIndex === currentPage &&
        !scanController.current
      )
        refreshOcr();
    });
  }, [scope, sourceId, documentRevision, currentPage, deviceOcr, refreshOcr]);
  const lookupPage = contextualLookupSession?.context.selection.page_index;
  const lookupOnPage = Boolean(
    !deviceOcr && selectedWord && lookupPage === currentPage,
  );
  const comicActivityContribution = useMemo(
    () =>
      sourceId
        ? createVisualTextRegionActivityContribution({
            id: "web:comic-reader",
            platform: getActivityPlatform(),
            kind: "comic",
            title: bundle?.title || t("content:comic.defaultFormat"),
            priority: 50,
            resource: {
              learningLanguage,
              type: "comic",
              id: sourceId,
              title: bundle?.title,
              revision: documentRevision,
            },
            pageIndex: currentPage,
            regionText: lookupOnPage ? currentSentenceContext : undefined,
            selectedLookup:
              lookupOnPage && selectedWord
                ? {
                    term: selectedWord,
                    sentenceText: currentSentenceContext,
                    sourceId,
                  }
                : undefined,
          })
        : null,
    [
      learningLanguage,
      bundle?.title,
      currentPage,
      currentSentenceContext,
      documentRevision,
      lookupOnPage,
      selectedWord,
      sourceId,
      t,
    ],
  );

  useActivitySource(
    "web:comic-reader",
    comicActivityContribution
      ? {
          contribution: comicActivityContribution,
          role: "primary",
          attention: "focused",
          signature: `${sourceId}:${documentRevision || ""}:${currentPage}:${lookupOnPage ? `${selectedWord || ""}:${currentSentenceContext}` : ""}`,
        }
      : null,
  );

  useEffect(() => {
    currentPageRef.current = currentPage;
  }, [currentPage]);

  useEffect(() => {
    readerModeRef.current = readerMode;
  }, [readerMode]);

  useEffect(() => {
    pageCountRef.current = pageCount;
  }, [pageCount]);

  const applyOcrResponse = useCallback(
    (response: ContentOcrResponse, source: "status" | "scan") => {
      if (!readerActiveRef.current) return;
      if (
        (response.status === "ready" || response.status === "no_text") &&
        (!documentRevision ||
          response.source_id !== sourceId ||
          response.result?.source_id !== sourceId ||
          response.result.document_revision !== documentRevision ||
          response.result.target.kind !== "page" ||
          response.result.target.index !== currentPage)
      ) {
        setCurrentOcrResult(null);
        setOcrStatus(source === "scan" ? "unavailable" : "idle");
        setOcrStatusMessage(
          source === "scan"
            ? describeMessage("content:comic.ocrNotAvailablePage")
            : null,
        );
        return;
      }
      if (
        deviceOcr &&
        scope &&
        (response.status === "ready" || response.status === "no_text")
      )
        rememberDeviceComicPage(scope, { sourceId, pageIndex: currentPage });
      if (response.status === "ready") {
        const overlay = mapContentOcrResultToComicOverlay(response.result);
        if (overlay) {
          setCurrentOcrResult(overlay);
          setOcrStatus("ready");
          setOcrStatusMessage(null);
          return;
        }

        setCurrentOcrResult(null);
        setOcrStatus(source === "scan" ? "no_text" : "idle");
        setOcrStatusMessage(
          source === "scan"
            ? describeMessage("content:comic.ocrNoGeometry")
            : null,
        );
        return;
      }

      if (source === "status" || response.status === "no_text")
        setCurrentOcrResult(null);
      if (response.status === "no_text") {
        setOcrStatus(source === "scan" ? "no_text" : "idle");
        setOcrStatusMessage(
          source === "scan"
            ? describeMessage("content:comic.ocrNoTextPage")
            : null,
        );
        return;
      }

      if (response.status === "missing") {
        setOcrStatus("idle");
        setOcrStatusMessage(null);
        return;
      }

      if (response.status === "scanning" || response.status === "queued") {
        setOcrStatus("checking");
        setOcrStatusMessage(describeMessage("content:comic.ocrAlreadyRunning"));
        return;
      }

      setOcrStatus(
        source === "status"
          ? "idle"
          : response.status === "unavailable"
            ? "unavailable"
            : "failed",
      );
      setOcrStatusMessage(
        source === "scan"
          ? describeMessage("content:comic.ocrNotAvailablePage")
          : null,
      );
    },
    [currentPage, documentRevision, sourceId, deviceOcr, scope],
  );

  useEffect(() => {
    if (loading || pageCount <= 0) {
      ocrRequestSeqRef.current += 1;
      setCurrentOcrResult(null);
      setOcrStatus("idle");
      setOcrStatusMessage(null);
      return;
    }

    const requestSeq = ocrRequestSeqRef.current + 1;
    ocrRequestSeqRef.current = requestSeq;
    const controller = new AbortController();
    setCurrentOcrResult(null);
    setOcrStatus("checking");
    setOcrStatusMessage(null);

    void (async () => {
      try {
        if (deviceOcr) {
          const key =
            scope && bundle ? devicePage(scope, bundle, currentPage) : null;
          const local = key
            ? await readDeviceComicPage(key, controller.signal)
            : null;
          if (
            !controller.signal.aborted &&
            ocrRequestSeqRef.current === requestSeq
          ) {
            applyOcrResponse(
              local ?? { source_id: sourceId, status: "missing" },
              "status",
            );
          }
          return;
        }
        const response = await getComicOcrStatus(
          sourceId,
          currentPage,
          {
            signal: controller.signal,
            languageHint,
            onExpired: () => {
              setCurrentOcrResult(null);
              refreshOcr();
            },
            onCached: (cached) => {
              if (
                !controller.signal.aborted &&
                ocrRequestSeqRef.current === requestSeq
              )
                applyOcrResponse(cached, "status");
            },
          },
          documentRevision,
        );
        if (ocrRequestSeqRef.current !== requestSeq) return;
        applyOcrResponse(response, "status");
      } catch (error) {
        if (
          controller.signal.aborted ||
          ocrRequestSeqRef.current !== requestSeq
        ) {
          return;
        }
        if (!deviceOcr)
          reportWebActionFailure(error, {
            operation: "comic.ocr.status.load",
            severity: "warning",
          });
        await handleDocumentFailure(error);
        if (ocrRequestSeqRef.current !== requestSeq) return;
        // An optional background check is not a failed user scan. Document
        // permission/revision failures above still retain their own recovery.
        setOcrStatus("idle");
        setOcrStatusMessage(null);
      }
    })();

    return () => controller.abort();
  }, [
    applyOcrResponse,
    bundle,
    scope,
    deviceOcr,
    languageHint,
    currentPage,
    documentRevision,
    loading,
    pageCount,
    sourceId,
    handleDocumentFailure,
    ocrRefreshVersion,
    refreshOcr,
  ]);

  useEffect(() => {
    scrollPageRefs.current = scrollPageRefs.current.slice(0, pages.length);
    scrollPageMetricsRef.current = [];
  }, [pages.length]);

  const recordInteraction = useCallback(() => {
    const now = Date.now();
    const previous = lastInteractionAtRef.current;
    if (previous !== null) {
      const elapsed = now - previous;
      if (elapsed > 0 && elapsed <= IDLE_THRESHOLD_MS) {
        activityBuffer.record(previous, now);
      }
    }
    lastInteractionAtRef.current = now;
  }, []);

  const flushActivity = useCallback(async () => {
    if (!canWrite() || documentChanged) return;
    try {
      await activityBuffer.flush(
        {
          source_type: "comic",
          source_id: sourceId,
          mode: "reading",
          update_resume: false,
        },
        (request) =>
          runWithRequestDeadline(
            (signal) => contentProgressApi.postActivity(request, { signal }),
            15_000,
          ),
        canWrite,
      );
    } catch (err) {
      reportWebActionFailure(err, {
        operation: "comic.activity.save",
        severity: "warning",
      });
    }
  }, [activityBuffer, canWrite, documentChanged, sourceId]);

  const flushProgress = useCallback(
    async (pageIndex = currentPageRef.current, _force = false) => {
      if (!canWrite() || documentChanged) return;
      if (!dirtyProgressRef.current) return;
      dirtyProgressRef.current = false;
      try {
        const response = await model.actions.saveProgress(pageIndex);
        if (!canWrite()) return;
        if (
          !completedTrackedRef.current &&
          (response.is_completed ||
            (pageCountRef.current > 0 && pageIndex + 1 >= pageCountRef.current))
        ) {
          completedTrackedRef.current = true;
          trackEvent({
            event_name: "visual_reading_complete_comic",
            module: "visual_reading",
            action: "complete_comic",
            source_type: "comic",
            content_id: itemId,
            attributes: { page_count: pageCountRef.current },
          });
        }
      } catch (err) {
        if (!canWrite()) return;
        await handleDocumentFailure(err);
        if (err instanceof ApiError && err.status === 409) {
          model.actions.markRevisionChanged();
          setDocumentChanged(true);
          progressHydratedRef.current = false;
        }
        dirtyProgressRef.current = true;
        reportWebActionFailure(err, {
          operation: "comic.progress.save",
          severity: "warning",
        });
      }
    },
    [
      canWrite,
      documentChanged,
      documentRevision,
      itemId,
      sourceId,
      model.actions,
      handleDocumentFailure,
    ],
  );

  const trackImageLoadFailure = useCallback(
    (pageIndex: number) => {
      if (imageFailureTrackedRef.current.has(pageIndex)) return;
      imageFailureTrackedRef.current.add(pageIndex);
      trackEvent({
        event_name: "visual_reading_page_image_load_failure",
        module: "visual_reading",
        action: "page_image_load_failure",
        source_type: "comic",
        content_id: itemId,
        attributes: { page_index: pageIndex },
      });
    },
    [itemId],
  );

  const scheduleProgressSave = useCallback(
    (pageIndex: number) => {
      dirtyProgressRef.current = true;
      void flushProgress(pageIndex);
    },
    [flushProgress],
  );

  const getScrollLoadedPageWindow = useCallback(
    (centerIndex: number) =>
      new Set(
        getComicPageIndexesToLoad({
          currentIndex: centerIndex,
          pageCount: pages.length,
          before: SCROLL_IMAGE_LOAD_BEFORE,
          after: SCROLL_IMAGE_LOAD_AFTER,
          retainBefore: SCROLL_IMAGE_RETAIN_BEFORE,
          retainAfter: SCROLL_IMAGE_RETAIN_AFTER,
        }),
      ),
    [pages.length],
  );

  const expandScrollLoadedPages = useCallback(
    (centerIndex: number) => {
      setScrollLoadedPageIndexes((previous) => {
        const previousIndexes = Array.from(previous);
        if (
          !shouldRefreshComicScrollLoadWindow({
            currentIndex: centerIndex,
            pageCount: pages.length,
            loadedIndexes: previousIndexes,
            refreshBefore: SCROLL_IMAGE_REFRESH_BEFORE,
            refreshAfter: SCROLL_IMAGE_REFRESH_AFTER,
          })
        ) {
          return previous;
        }
        const nextIndexes = getComicPageIndexesToLoad({
          currentIndex: centerIndex,
          pageCount: pages.length,
          before: SCROLL_IMAGE_LOAD_BEFORE,
          after: SCROLL_IMAGE_LOAD_AFTER,
          retainBefore: SCROLL_IMAGE_RETAIN_BEFORE,
          retainAfter: SCROLL_IMAGE_RETAIN_AFTER,
          alreadyLoadedIndexes: previousIndexes,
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
    startTransition(() => setCurrentPage(nextPage));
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

  const setScrollPageElement = useCallback(
    (index: number, element: HTMLDivElement | null) => {
      scrollPageRefs.current[index] = element;
    },
    [],
  );

  const handleScrollImageLoad = useCallback(
    (
      page: ComicPage,
      _index: number,
      _event: SyntheticEvent<HTMLImageElement>,
    ) => {
      if (!page.width || !page.height) {
        scrollPageMetricsRef.current = [];
        refreshScrollPageMetrics();
      }
      handleScroll();
    },
    [handleScroll, refreshScrollPageMetrics],
  );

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

  const jumpToProgressRatio = useCallback(
    (ratio: number) => {
      if (pages.length <= 0) return;
      const targetIndex = getComicPageIndexFromProgressRatio(
        ratio,
        pages.length,
      );
      if (targetIndex === currentPageRef.current && !imageError) return;

      currentPageRef.current = targetIndex;
      setCurrentPage(targetIndex);
      setImageError(false);
      setImageRetryKey(0);
      if (readerModeRef.current === "scroll") {
        setScrollLoadedPageIndexes(getScrollLoadedPageWindow(targetIndex));
        window.requestAnimationFrame(() => scrollToPage(targetIndex, "auto"));
      }
      recordInteraction();
      scheduleProgressSave(targetIndex);
    },
    [
      getScrollLoadedPageWindow,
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
        window.requestAnimationFrame(() =>
          scrollToPage(currentPageRef.current, "auto"),
        );
      }
    },
    [
      expandScrollLoadedPages,
      readerModeStorageKey,
      recordInteraction,
      scrollToPage,
    ],
  );

  const changeFitMode = useCallback(
    (nextMode: FitMode) => {
      setFitMode(nextMode);
      recordInteraction();
    },
    [recordInteraction],
  );

  const finalWrites = useRef({ flushProgress, flushActivity });
  useLayoutEffect(() => {
    finalWrites.current = { flushProgress, flushActivity };
  }, [flushProgress, flushActivity]);
  useEffect(() => {
    readerActiveRef.current = true;
    const unsubscribeScope = getWebClientCache().subscribe((change) => {
      if (change.kind !== "scope") return;
      readerActiveRef.current = false;
      ocrRequestSeqRef.current += 1;
      imageProbe.current?.abort();
    });
    const timer = setInterval(
      () => void finalWrites.current.flushActivity(),
      ACTIVITY_FLUSH_INTERVAL_MS,
    );
    return () => {
      unsubscribeScope();
      readerActiveRef.current = false;
      clearInterval(timer);
      ocrRequestSeqRef.current += 1;
      imageProbe.current?.abort();
      if (scrollRafRef.current !== null)
        window.cancelAnimationFrame(scrollRafRef.current);
      void finalWrites.current.flushProgress(currentPageRef.current, true);
      void finalWrites.current.flushActivity();
    };
  }, []);

  const opened = useRef(false);
  useEffect(() => {
    if (!bundle || opened.current) return;
    opened.current = true;
    setScrollLoadedPageIndexes(getScrollLoadedPageWindow(0));
    trackEvent({
      event_name: "visual_reading_open_comic",
      module: "visual_reading",
      action: "open_comic",
      source_type: "comic",
      content_id: itemId,
    });
  }, [bundle, getScrollLoadedPageWindow, itemId]);

  useEffect(() => {
    if (!model.actions.canWrite()) {
      progressHydratedRef.current = false;
      return;
    }
    progressHydratedRef.current = true;
    setDocumentChanged(false);
    if (resumeApplied || (!model.data.resume && !dirtyProgressRef.current))
      return;
    completedTrackedRef.current = model.data.completed === true;
    if (!dirtyProgressRef.current && model.data.resume) {
      const index = getBoundedComicPageIndex(
        model.data.resume.pageIndex,
        pages.length,
      );
      currentPageRef.current = index;
      setCurrentPage(index);
      setScrollLoadedPageIndexes(getScrollLoadedPageWindow(index));
    } else {
      scheduleProgressSave(currentPageRef.current);
    }
    setResumeApplied(true);
  }, [
    model.data.resume,
    model.data.localReady,
    model.data.completed,
    model.actions,
    resumeApplied,
    pages.length,
    getScrollLoadedPageWindow,
    scheduleProgressSave,
  ]);

  const inspectImageFailure = useCallback(
    async (pageIndex: number) => {
      setImageError(true);
      trackImageLoadFailure(pageIndex);
      if (
        imageProbe.current ||
        !pages[pageIndex] ||
        isOriginalImageDeliverySource(getPageImageUrl(pages[pageIndex]))
      )
        return;
      const controller = new AbortController();
      imageProbe.current = controller;
      try {
        const status = await runWithRequestDeadline(
          async (signal) => {
            const response = await authFetch(
              getPageImageUrl(pages[pageIndex]),
              {
                signal,
              },
            );
            await response.body?.cancel();
            return response.status;
          },
          15_000,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        if ([401, 403, 404, 410].includes(status)) {
          await model.actions.denyAccess(
            status === 401
              ? "unauthorized"
              : status === 403
                ? "forbidden"
                : "not-found",
          );
        } else if (status === 409) {
          model.actions.markRevisionChanged();
          setDocumentChanged(true);
          progressHydratedRef.current = false;
        }
      } catch {
        /* Keep the image retry action for transient transport failures. */
      } finally {
        if (imageProbe.current === controller) imageProbe.current = null;
      }
    },
    [getPageImageUrl, model.actions, pages, trackImageLoadFailure],
  );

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
    resumeApplied,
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
      if (
        tagName === "input" ||
        tagName === "textarea" ||
        (tagName === "button" && event.key === " ") ||
        target?.isContentEditable
      ) {
        return;
      }
      if (
        event.key === "ArrowRight" ||
        (event.key === " " && !event.shiftKey)
      ) {
        event.preventDefault();
        goToPage(currentPageRef.current + 1);
      } else if (
        event.key === "ArrowLeft" ||
        (event.key === " " && event.shiftKey)
      ) {
        event.preventDefault();
        goToPage(currentPageRef.current - 1);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [goToPage]);

  const openComicLookup = useCallback(
    (
      text: string,
      sentence: string,
      keyWord?: string,
      regionId?: string,
      lookupOrigin?: LookupOrigin,
    ) => {
      if (!deviceOcr)
        comicActivity.lookupOpened({
          sourceId: "web:comic-reader",
          resource: {
            type: "comic",
            id: sourceId,
            title: bundle?.title,
          },
          pageIndex: currentPage,
          term: keyWord || text,
          sentence,
          regionId,
        });
      openLookup({
        text,
        sentence,
        keyWord,
        sceneKind: "comic",
        source: {
          sourceType: "comic",
          resourceId: sourceId,
          sourceId: `${sourceId}:page:${currentPage}${
            regionId ? `:region:${regionId}` : ""
          }`,
          sourceTitle: bundle?.title || null,
        },
        location: { pageIndex: currentPage },
        contextWindow: [{ text: sentence }],
        lookupOrigin,
      });
    },
    [bundle?.title, currentPage, deviceOcr, openLookup, sourceId],
  );

  const handleOcrTokenLookup = useCallback(
    (payload: ComicOcrLookupPayload) => {
      const normalized = normalizeOcrStudyToken(payload.word);
      if (normalized) {
        setSessionStudyWordSet((previous) => {
          if (previous.has(normalized)) return previous;
          const next = new Set(previous);
          next.add(normalized);
          return next;
        });
      }
      openComicLookup(
        payload.word,
        payload.contextSentence,
        payload.word,
        payload.regionId,
      );
    },
    [openComicLookup],
  );

  const handleRequestOcrScan = useCallback(async () => {
    if (!canScanPage || !readerActiveRef.current || pageCountRef.current <= 0)
      return;
    const pageIndex = currentPageRef.current;
    const requestSeq = ocrRequestSeqRef.current + 1;
    ocrRequestSeqRef.current = requestSeq;
    setOcrStatus("scanning");
    setOcrStatusMessage(describeMessage("content:comic.ocrScanningCurrent"));

    const controller = new AbortController();
    scanController.current = controller;
    let owner: ReturnType<typeof openDeviceComicScan> | undefined;
    try {
      if (deviceOcr) {
        if (!scope || !bundle) throw new Error();
        owner = openDeviceComicScan(scope, controller);
        const api = window.noQuitLingoDesktop?.comicOcr;
        if (!api || !(await api.status()).installed)
          throw new ComicModelMissing();
        const response = await scanDeviceComicPage(
          devicePage(scope, bundle, pageIndex),
          bundle,
          controller.signal,
          owner.check,
        );
        if (ocrRequestSeqRef.current !== requestSeq) return;
        closeInspector?.();
        applyOcrResponse(response, "scan");
        return;
      }
      const response = await refreshCapabilitiesOnRejection(
        scanComicOcrPage(
          sourceId,
          pageIndex,
          undefined,
          documentRevision,
          languageHint,
        ),
      );
      if (ocrRequestSeqRef.current !== requestSeq) return;
      applyOcrResponse(response, "scan");
    } catch (error) {
      if (ocrRequestSeqRef.current !== requestSeq) return;

      if (deviceOcr) {
        if (!controller.signal.aborted) await handleDocumentFailure(error);
        if (ocrRequestSeqRef.current !== requestSeq) return;
        setOcrStatus(currentOcrResult ? "ready" : "failed");
        setOcrStatusMessage(
          controller.signal.aborted
            ? null
            : describeMessage(
                error instanceof OriginalPageUnavailable
                  ? "content:comic.device.original"
                  : error instanceof ComicModelMissing
                    ? "content:comic.device.modelNeeded"
                    : "content:comic.ocrScanFailed",
              ),
        );
        return;
      }
      const featureDenied =
        error instanceof ApiError && error.code === "feature.unavailable";
      if (!featureDenied) await handleDocumentFailure(error);
      setOcrStatus(
        featureDenied || usageFailureFromPayload(error)
          ? currentOcrResult
            ? "ready"
            : "idle"
          : error instanceof ApiError && error.status === 503
            ? "unavailable"
            : "failed",
      );
      setOcrStatusMessage(getOcrRequestErrorMessage(error));
    } finally {
      owner?.close();
      if (controller === scanController.current) scanController.current = null;
    }
  }, [
    applyOcrResponse,
    canScanPage,
    deviceOcr,
    scope,
    bundle,
    languageHint,
    closeInspector,
    documentRevision,
    handleDocumentFailure,
    sourceId,
    currentOcrResult,
  ]);

  const handleMarkOcrWordKnown = useCallback(
    async (word: string) => {
      const normalized = normalizeOcrStudyToken(word);
      if (!normalized) return false;
      const current = authService.captureLocalAdmissionGuard();
      await setLexicalMastery({
        ...lexicalFields(word, lookupLanguage),
        text: word,
        mastered: true,
      });
      if (!current()) return false;
      setSessionStudyWordSet((previous) => {
        if (!previous.has(normalized)) return previous;
        const next = new Set(previous);
        next.delete(normalized);
        return next;
      });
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
        next.delete(normalizeOcrStudyToken(word));
        return next;
      });
      return true;
    },
    [addToReview],
  );

  return (
    <>
      <PageProgressChoice
        conflict={model.data.progressConflict}
        onChoose={async (choice) => {
          const page = await model.actions.chooseProgress(choice);
          if (page !== undefined) goToPage(page);
        }}
      />
      <ComicReaderShell
        title={bundle?.title}
        pages={pages}
        sourceId={sourceId}
        getPageImageUrl={getPageImageUrl}
        currentPage={currentPage}
        readerMode={readerMode}
        fitMode={fitMode}
        loading={loading}
        error={error}
        imageError={imageError}
        imageRetryKey={imageRetryKey}
        scrollLoadedPageIndexes={scrollLoadedPageIndexes}
        ocrResult={currentOcrResult}
        ocrOverlayDefaultVisible={Boolean(currentOcrResult)}
        ocrStatus={ocrStatus}
        ocrStatusMessage={ocrStatusMessage}
        studyWordSet={studyWordSet}
        onRequestOcrScan={canScanPage ? handleRequestOcrScan : undefined}
        deviceOcr={deviceOcr}
        onCancelOcrScan={
          deviceOcr ? () => scanController.current?.abort() : undefined
        }
        onOcrTokenLookup={handleOcrTokenLookup}
        onBack={() => navigateBackOr(navigate, "/comic")}
        onBackToLibrary={() => navigate(savedOnly ? "/library" : "/comic")}
        onRetryLoad={() => void model.actions.retry()}
        readerNotice={
          bundle
            ? getVisualReaderNotice({
                sourceType: "comic",
                localSaveFailed: model.data.localSaveFailed,
                resumeReady: Boolean(model.data.resume),
                revisionChanged: documentChanged || model.data.revisionChanged,
                refreshFailed: Boolean(model.data.error),
                progressFailed: Boolean(model.data.progressError),
              })
            : null
        }
        onChangeReaderMode={changeReaderMode}
        onChangeFitMode={changeFitMode}
        onGoToPage={goToPage}
        onSeekRatio={jumpToProgressRatio}
        onRetryImage={() => {
          void model.actions.retry();
          setImageError(false);
          setImageRetryKey((value) => value + 1);
          recordInteraction();
        }}
        onImageError={(pageIndex) => void inspectImageFailure(pageIndex)}
        scrollContainerRef={scrollContainerRef}
        onScroll={handleScroll}
        onPageElement={setScrollPageElement}
        onScrollImageLoad={handleScrollImageLoad}
      />
      {(!deviceOcr || inspectorData?.lookupPolicy === "local-only") && (
        <WordInspector
          showVocabularyActions={!deviceOcr}
          selectedWord={selectedWord}
          inspectorData={inspectorData}
          isInspecting={isInspecting}
          onRetryDictionary={retryDictionary}
          onClose={closeInspector}
          onLookupInteraction={recordLookupInteraction}
          onMarkAsKnown={handleMarkOcrWordKnown}
          onAddToReview={deviceOcr ? undefined : addLookupTermToReview}
          onLookupTerm={(term, origin) =>
            openComicLookup(
              term,
              currentSentenceContext || term,
              term,
              undefined,
              origin,
            )
          }
          onUserActivity={recordInteraction}
          currentSentenceContext={currentSentenceContext}
          contextExplanation={contextExplanation}
          isExplaining={isExplaining}
          onExplainStyle={changeExplainStyle}
          currentStyle={explainStyle}
          lookupSourceMeta={{ sourceType: "comic", sourceId }}
          contextualLookupSessionKey={contextualLookupSession?.key}
          conversation={
            !deviceOcr && contextualLookupSession ? conversation : undefined
          }
        />
      )}
    </>
  );
}

export function ComicReaderShell({
  title,
  pages,
  sourceId,
  currentPage,
  readerMode,
  fitMode,
  loading,
  error,
  readerNotice,
  imageError,
  imageRetryKey = 0,
  scrollLoadedPageIndexes = new Set<number>(),
  getPageImageUrl,
  onBack,
  onBackToLibrary,
  onRetryLoad,
  onChangeReaderMode,
  onChangeFitMode,
  onGoToPage,
  onSeekRatio,
  onRetryImage,
  onImageError,
  scrollContainerRef,
  onScroll,
  onPageElement = () => {},
  onScrollImageLoad = () => {},
  ocrResult = null,
  ocrOverlayDefaultVisible = false,
  ocrStatus = "idle",
  ocrStatusMessage = null,
  studyWordSet = new Set<string>(),
  onRequestOcrScan,
  deviceOcr = false,
  onCancelOcrScan,
  onOcrTokenLookup,
}: ComicReaderShellProps) {
  const { formatMessage, formatter, t } = useI18n();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsId = useId();
  const settingsRef = useRef<HTMLDivElement>(null);
  const settingsTriggerRef = useRef<HTMLButtonElement>(null);
  const settingsLabel = t("content:pdf.tools");
  const readerTitle = title || t("content:comic.visualReading");
  const pageCount = pages.length;
  const currentPageData = pages[currentPage];
  const resolvePageImageUrl: ComicPageImageUrlResolver =
    getPageImageUrl ??
    ((page) => page.imageUrl ?? buildContentAssetUrl(sourceId, page.assetPath));
  const currentImageUrl = currentPageData
    ? resolvePageImageUrl(currentPageData)
    : "";
  const [measuredPageShapes, setMeasuredPageShapes] = useState<
    Record<string, ComicPageMeasuredShape>
  >({});
  const adjacentPages = getAdjacentComicPageIndexes(currentPage, pageCount)
    .filter((index) => index !== currentPage)
    .map((index) => pages[index])
    .filter((page): page is ComicPage => Boolean(page));
  const pageLabel = formatPageLabel(currentPage, pageCount, formatter, t);
  const progressPercent =
    pageCount > 0 ? ((currentPage + 1) / pageCount) * 100 : 0;
  const [ocrOverlayVisible, setOcrOverlayVisible] = useState(
    Boolean(ocrResult) && ocrOverlayDefaultVisible,
  );
  const [selectedOcrRegion, setSelectedOcrRegion] =
    useState<ComicOcrOverlayRegion | null>(null);
  const activeOcrResult =
    ocrResult && ocrResult.pageIndex === currentPage ? ocrResult : null;
  const ocrAvailableInMode = activeOcrResult !== null;
  const currentOcrInteractive = Boolean(
    ocrAvailableInMode &&
    currentPageData &&
    isComicOcrGeometryInteractive({
      coordinateSpace: activeOcrResult.coordinateSpace,
      coordinateUnit: activeOcrResult.coordinateUnit,
      geometryBackprojected: activeOcrResult.geometryBackprojected,
      imageWidth: activeOcrResult.imageWidth,
      imageHeight: activeOcrResult.imageHeight,
      pageWidth: currentPageData.width,
      pageHeight: currentPageData.height,
    }),
  );
  const showPagedOcrOverlay = Boolean(
    ocrOverlayVisible && currentOcrInteractive,
  );
  const ocrBusy = ocrStatus === "checking" || ocrStatus === "scanning";
  const showOcrControl = Boolean(
    !loading && currentPageData && (onRequestOcrScan || ocrAvailableInMode),
  );
  const ocrButtonLabel = ocrAvailableInMode
    ? t(ocrOverlayVisible ? "content:comic.ocrOn" : "content:comic.ocrOff")
    : deviceOcr
      ? t("content:comic.device.page")
      : t(
          ocrStatus === "failed" ||
            ocrStatus === "unavailable" ||
            ocrStatus === "no_text"
            ? "content:comic.ocrRetry"
            : "content:comic.ocrScan",
        );

  const closeSettings = () => {
    setSettingsOpen(false);
    settingsTriggerRef.current?.focus({ preventScroll: true });
  };

  useEffect(() => {
    if (!settingsOpen) return;
    const dismissOutside = (event: globalThis.PointerEvent) => {
      if (
        event.target instanceof Node &&
        !settingsRef.current?.contains(event.target)
      ) {
        setSettingsOpen(false);
      }
    };
    document.addEventListener("pointerdown", dismissOutside, true);
    return () =>
      document.removeEventListener("pointerdown", dismissOutside, true);
  }, [settingsOpen]);

  useEffect(() => {
    setMeasuredPageShapes({});
  }, [sourceId]);

  useEffect(() => {
    setOcrOverlayVisible(ocrAvailableInMode && ocrOverlayDefaultVisible);
    setSelectedOcrRegion(null);
  }, [
    currentPage,
    ocrAvailableInMode,
    ocrOverlayDefaultVisible,
    activeOcrResult,
  ]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey
      ) {
        return;
      }
      const target = event.target as HTMLElement | null;
      const tagName = target?.tagName?.toLowerCase();
      if (
        tagName === "input" ||
        tagName === "textarea" ||
        tagName === "button" ||
        tagName === "select" ||
        tagName === "a" ||
        target?.isContentEditable
      ) {
        return;
      }
      if (event.key === "Escape") {
        if (selectedOcrRegion) {
          event.preventDefault();
          setSelectedOcrRegion(null);
          return;
        }
        if (ocrOverlayVisible) {
          event.preventDefault();
          setOcrOverlayVisible(false);
        }
        return;
      }
      if (event.key.toLowerCase() === "o" && showOcrControl && !ocrBusy) {
        event.preventDefault();
        setSelectedOcrRegion(null);
        if (ocrAvailableInMode) {
          setOcrOverlayVisible((visible) => !visible);
        } else {
          onRequestOcrScan?.();
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    ocrAvailableInMode,
    ocrBusy,
    ocrOverlayVisible,
    onRequestOcrScan,
    selectedOcrRegion,
    showOcrControl,
  ]);

  const rememberMeasuredPageShape = useCallback(
    (page: ComicPage, image: HTMLImageElement) => {
      const { naturalWidth, naturalHeight } = image;
      if (naturalWidth <= 0 || naturalHeight <= 0) return;
      setMeasuredPageShapes((previous) => {
        const current = previous[page.assetPath];
        if (
          current?.width === naturalWidth &&
          current.height === naturalHeight
        ) {
          return previous;
        }
        return {
          ...previous,
          [page.assetPath]: { width: naturalWidth, height: naturalHeight },
        };
      });
    },
    [],
  );

  return (
    <div className={COMIC_READER_ROOT_CLASS}>
      <header className="relative z-40 grid shrink-0 grid-cols-[2.5rem_minmax(0,1fr)_2.5rem] items-center gap-2 border-b border-border-default bg-surface-card px-2 py-2 shadow-soft sm:gap-3 sm:px-5 sm:py-3">
        <BackIconButton
          label={
            error
              ? t("content:comic.backToVisualReading")
              : t("common:actions.back")
          }
          onClick={error ? onBackToLibrary : onBack}
          className="border border-border-default bg-surface-canvas [&_svg]:size-4"
        />

        <div className="min-w-0 text-center">
          <h1
            title={readerTitle}
            className="truncate text-base font-bold text-text-primary sm:text-lg"
          >
            {readerTitle}
          </h1>
          {loading ? (
            <p className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">
              {t("content:comic.readerLoading")}
            </p>
          ) : null}
        </div>

        {!error ? (
          <div
            ref={settingsRef}
            className="relative"
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) {
                setSettingsOpen(false);
              }
            }}
            onKeyDown={(event) => {
              if (settingsOpen && event.key === "Escape") {
                event.stopPropagation();
                closeSettings();
              }
            }}
          >
            <button
              ref={settingsTriggerRef}
              type="button"
              aria-label={settingsLabel}
              aria-expanded={settingsOpen}
              aria-controls={settingsOpen ? settingsId : undefined}
              title={settingsLabel}
              onClick={() => setSettingsOpen((open) => !open)}
              className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-border-default bg-surface-canvas text-text-secondary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              <SlidersHorizontal aria-hidden="true" className="h-4 w-4" />
            </button>
            {settingsOpen ? (
              <div
                id={settingsId}
                role="group"
                aria-label={settingsLabel}
                className="absolute end-0 top-full mt-2 flex w-56 max-w-[calc(100vw-1rem)] flex-col gap-2 rounded-md border border-border-default bg-surface-card p-2 text-xs font-semibold shadow-card"
              >
                <div className="grid grid-cols-2 gap-1 rounded border border-border-default bg-surface-canvas p-1">
                  <button
                    type="button"
                    aria-pressed={readerMode === "paged"}
                    onClick={() => onChangeReaderMode("paged")}
                    className={settingsChoiceClass(readerMode === "paged")}
                  >
                    {t("content:comic.paged")}
                  </button>
                  <button
                    type="button"
                    aria-pressed={readerMode === "scroll"}
                    onClick={() => onChangeReaderMode("scroll")}
                    className={settingsChoiceClass(readerMode === "scroll")}
                  >
                    {t("content:comic.scroll")}
                  </button>
                </div>

                {readerMode === "paged" ? (
                  <div className="grid grid-cols-2 gap-1 rounded border border-border-default bg-surface-canvas p-1">
                    <button
                      type="button"
                      aria-pressed={fitMode === "page"}
                      onClick={() => onChangeFitMode("page")}
                      className={settingsChoiceClass(fitMode === "page")}
                    >
                      {t("content:comic.fitPage")}
                    </button>
                    <button
                      type="button"
                      aria-pressed={fitMode === "width"}
                      onClick={() => onChangeFitMode("width")}
                      className={settingsChoiceClass(fitMode === "width")}
                    >
                      {t("content:comic.fitWidth")}
                    </button>
                  </div>
                ) : null}

                {showOcrControl ? (
                  <button
                    type="button"
                    disabled={ocrBusy}
                    onClick={() => {
                      setSelectedOcrRegion(null);
                      closeSettings();
                      if (ocrAvailableInMode) {
                        setOcrOverlayVisible((visible) => !visible);
                      } else {
                        onRequestOcrScan?.();
                      }
                    }}
                    className={`inline-flex min-w-0 items-center justify-center gap-1.5 rounded border border-border-default px-2 py-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:cursor-wait disabled:opacity-70 ${
                      ocrOverlayVisible
                        ? "bg-action-primary-bg text-text-inverse"
                        : "bg-surface-canvas text-text-secondary enabled:hover:bg-surface-raisedHover enabled:hover:text-text-primary"
                    }`}
                  >
                    <ScanText
                      aria-hidden="true"
                      className="h-3.5 w-3.5 shrink-0"
                    />
                    {ocrButtonLabel}
                  </button>
                ) : null}
                {deviceOcr && ocrAvailableInMode && onRequestOcrScan ? (
                  <button
                    type="button"
                    className={settingsChoiceClass(false)}
                    disabled={ocrBusy}
                    onClick={() => {
                      setSelectedOcrRegion(null);
                      closeSettings();
                      onRequestOcrScan();
                    }}
                  >
                    {t("content:comic.device.rescan")}
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </header>

      {readerNotice ? (
        <div
          role={readerNotice.retryable ? "alert" : "status"}
          className="flex shrink-0 items-center gap-3 border-b border-border-default bg-surface-card px-4 py-2 text-sm text-text-secondary"
        >
          <span className="min-w-0 flex-1">
            {formatMessage(readerNotice.message)}
          </span>
          {readerNotice.retryable && onRetryLoad ? (
            <button
              type="button"
              className="font-semibold underline"
              onClick={onRetryLoad}
            >
              {t("common:actions.retry")}
            </button>
          ) : null}
        </div>
      ) : null}
      <main className="relative flex-1 min-h-0 overflow-hidden">
        <div className="absolute inset-0 pointer-events-none bg-gradient-to-b from-surface-raised via-surface-card to-surface-canvas" />
        {ocrStatusMessage ? (
          <div
            role="status"
            className="pointer-events-none absolute left-1/2 top-3 z-50 w-[min(92vw,34rem)] -translate-x-1/2 rounded-2xl border border-border-default bg-surface-canvas/95 px-4 py-2 text-center text-xs font-semibold text-text-secondary shadow-xl backdrop-blur-xl"
          >
            {formatMessage(ocrStatusMessage)}
            {ocrStatus === "scanning" && onCancelOcrScan && (
              <button
                type="button"
                className="pointer-events-auto ms-3 text-action-primary-bg underline"
                onClick={onCancelOcrScan}
              >
                {t("common:actions.cancel")}
              </button>
            )}
          </div>
        ) : null}
        <div className="absolute inset-x-4 top-4 bottom-4 overflow-hidden rounded-[1.75rem] border border-border-default bg-surface-card/90 shadow-2xl backdrop-blur-xl sm:inset-x-6 sm:top-5 sm:bottom-5 sm:rounded-[2rem]">
          {loading ? (
            <div className="flex h-full items-center justify-center">
              <div className="w-full max-w-sm animate-pulse rounded-[1.5rem] border border-border-default bg-surface-raised p-6">
                <div className="mx-auto aspect-[2/3] w-44 rounded-xl bg-surface-card" />
                <div className="mx-auto mt-4 h-3 w-36 rounded-full bg-surface-card" />
              </div>
            </div>
          ) : error ? (
            <div className="flex h-full items-center justify-center px-5">
              <div className="max-w-md text-center">
                <h1 className="text-lg font-bold text-text-primary">
                  {t("content:comic.readerUnavailable")}
                </h1>
                <p className="mt-2 text-sm text-text-muted">
                  {formatMessage(error)}
                </p>
                <div className="mt-5 flex justify-center gap-3">
                  {onRetryLoad ? (
                    <button
                      type="button"
                      onClick={onRetryLoad}
                      className="rounded-full bg-action-primary-bg px-4 py-2 text-sm font-semibold text-text-inverse"
                    >
                      {t("common:actions.retry")}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={onBackToLibrary}
                    className="rounded-full border border-border-default px-4 py-2 text-sm font-semibold text-text-primary"
                  >
                    {t("content:comic.backToComics")}
                  </button>
                </div>
              </div>
            </div>
          ) : pageCount === 0 || !currentPageData ? (
            <div className="flex h-full items-center justify-center px-5">
              <div className="max-w-md text-center">
                <p className="text-lg font-bold text-text-primary">
                  {t("content:comic.unreadableArchive")}
                </p>
                <p className="mt-2 text-sm text-text-muted">
                  {t("content:comic.unreadableArchiveMessage")}
                </p>
              </div>
            </div>
          ) : readerMode === "scroll" ? (
            <div className="relative h-full w-full bg-surface-canvas">
              <div
                ref={scrollContainerRef}
                onScroll={onScroll}
                className="h-full w-full overflow-y-auto overflow-x-hidden overscroll-y-contain"
              >
                <ComicScrollPages
                  pages={pages}
                  pageCount={pageCount}
                  getPageImageUrl={resolvePageImageUrl}
                  loadedPageIndexes={scrollLoadedPageIndexes}
                  measuredPageShapes={measuredPageShapes}
                  onPageElement={onPageElement}
                  onPageMeasure={rememberMeasuredPageShape}
                  onImageLoad={onScrollImageLoad}
                  onImageError={onImageError}
                  onRetryImage={onRetryImage}
                  currentOcrPageIndex={currentPage}
                  ocrResult={activeOcrResult}
                  ocrOverlayVisible={ocrOverlayVisible && currentOcrInteractive}
                  onOcrRegionClick={setSelectedOcrRegion}
                />
              </div>

              {selectedOcrRegion ? (
                <ComicOcrTokenChooser
                  region={selectedOcrRegion}
                  sourceId={activeOcrResult?.sourceId ?? sourceId}
                  studyWordSet={studyWordSet}
                  onClose={() => setSelectedOcrRegion(null)}
                  onLookup={onOcrTokenLookup}
                />
              ) : null}

              <div className="pointer-events-none absolute inset-x-4 bottom-4 z-30 flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => onGoToPage(currentPage - 1)}
                  disabled={currentPage <= 0}
                  className="pointer-events-auto inline-flex h-10 w-10 items-center justify-center rounded-full border border-border-default bg-surface-canvas/90 text-text-primary shadow-lg backdrop-blur-xl transition hover:bg-surface-raisedHover disabled:opacity-35"
                >
                  <ChevronLeft className="h-5 w-5" />
                </button>
                <ComicProgressSeekPill
                  label={pageLabel}
                  percent={progressPercent}
                  onSeekRatio={onSeekRatio}
                />
                <button
                  type="button"
                  onClick={() => onGoToPage(currentPage + 1)}
                  disabled={currentPage >= pageCount - 1}
                  className="pointer-events-auto inline-flex h-10 w-10 items-center justify-center rounded-full border border-border-default bg-surface-canvas/90 text-text-primary shadow-lg backdrop-blur-xl transition hover:bg-surface-raisedHover disabled:opacity-35"
                >
                  <ChevronRight className="h-5 w-5" />
                </button>
              </div>
            </div>
          ) : (
            <OriginalReaderImage
              src={currentImageUrl}
              retryKey={imageRetryKey}
              alt={currentPageData.alt || pageLabel}
              draggable={false}
              decoding="async"
              loading="eager"
              onLoad={(event) =>
                rememberMeasuredPageShape(currentPageData, event.currentTarget)
              }
              onError={() => onImageError(currentPage)}
              className={
                fitMode === "width"
                  ? "mx-auto h-auto w-full max-w-5xl rounded-lg bg-surface-canvas object-contain shadow-2xl transition-opacity duration-200"
                  : "mx-auto max-h-[calc(100dvh-9.5rem-var(--noquitlingo-titlebar-height,0px))] max-w-full rounded-lg bg-surface-canvas object-contain shadow-2xl transition-opacity duration-200"
              }
            >
              {({
                image,
                ready: currentPageImageReady,
                unavailable,
                retry,
              }) => (
                <div className="relative h-full w-full overflow-auto p-3 sm:p-5">
                  {currentPageImageReady && !imageError && !unavailable ? (
                    <RenderedLearningActivity identity={sourceId} />
                  ) : null}
                  {!imageError && !unavailable && !currentPageImageReady ? (
                    <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-[radial-gradient(circle_at_center,var(--color-surface-card)_0%,var(--color-surface-canvas)_70%)] px-6 text-center">
                      <div>
                        <p className="text-sm font-bold text-text-secondary">
                          {t("content:comic.loadingPage")}
                        </p>
                        <p className="mt-1 text-xs font-semibold uppercase tracking-wider text-text-muted">
                          {pageLabel}
                        </p>
                      </div>
                    </div>
                  ) : null}
                  <button
                    type="button"
                    aria-label={t("content:comic.previousPage")}
                    onClick={() => onGoToPage(currentPage - 1)}
                    disabled={currentPage <= 0}
                    className="absolute left-0 top-0 z-20 h-full w-1/3 cursor-pointer disabled:cursor-default"
                  />
                  <button
                    type="button"
                    aria-label={t("content:comic.nextPage")}
                    onClick={() => onGoToPage(currentPage + 1)}
                    disabled={currentPage >= pageCount - 1}
                    className="absolute right-0 top-0 z-20 h-full w-1/3 cursor-pointer disabled:cursor-default"
                  />

                  <div className="relative flex min-h-full items-center justify-center">
                    {imageError || unavailable ? (
                      <div className="rounded-2xl border border-border-default bg-surface-raised p-6 text-center shadow-xl">
                        <p className="text-sm font-bold text-text-primary">
                          {t("content:comic.pageLoadFailed")}
                        </p>
                        <p className="mt-1 text-xs text-text-muted">
                          {pageLabel}
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            retry();
                            if (!isOriginalImageDeliverySource(currentImageUrl))
                              onRetryImage();
                          }}
                          className="mt-4 inline-flex items-center gap-2 rounded-full bg-action-primary-bg px-4 py-2 text-sm font-semibold text-text-inverse"
                        >
                          <RotateCcw className="h-4 w-4" />
                          {t("content:comic.retryPage")}
                        </button>
                      </div>
                    ) : (
                      <div
                        className={`relative inline-block max-w-full ${
                          showPagedOcrOverlay
                            ? "z-30 pointer-events-none"
                            : "z-10"
                        }`}
                      >
                        {image}
                        {ocrOverlayVisible && activeOcrResult ? (
                          <div
                            className={`absolute inset-0 transition-opacity duration-200 ${
                              currentPageImageReady
                                ? "opacity-100"
                                : "pointer-events-none opacity-0"
                            }`}
                          >
                            <ComicOcrOverlay
                              result={activeOcrResult}
                              page={currentPageData}
                              measuredShape={
                                measuredPageShapes[currentPageData.assetPath]
                              }
                              onRegionClick={setSelectedOcrRegion}
                            />
                          </div>
                        ) : null}
                      </div>
                    )}
                  </div>

                  {selectedOcrRegion ? (
                    <ComicOcrTokenChooser
                      region={selectedOcrRegion}
                      sourceId={activeOcrResult?.sourceId ?? sourceId}
                      studyWordSet={studyWordSet}
                      onClose={() => setSelectedOcrRegion(null)}
                      onLookup={onOcrTokenLookup}
                    />
                  ) : null}

                  <div className="pointer-events-none absolute inset-x-4 bottom-4 z-30 flex items-center justify-between">
                    <button
                      type="button"
                      onClick={() => onGoToPage(currentPage - 1)}
                      disabled={currentPage <= 0}
                      className="pointer-events-auto inline-flex h-10 w-10 items-center justify-center rounded-full border border-border-default bg-surface-canvas/90 text-text-primary shadow-lg backdrop-blur-xl transition hover:bg-surface-raisedHover disabled:opacity-35"
                    >
                      <ChevronLeft className="h-5 w-5" />
                    </button>
                    <ComicProgressSeekPill
                      label={pageLabel}
                      percent={progressPercent}
                      onSeekRatio={onSeekRatio}
                    />
                    <button
                      type="button"
                      onClick={() => onGoToPage(currentPage + 1)}
                      disabled={currentPage >= pageCount - 1}
                      className="pointer-events-auto inline-flex h-10 w-10 items-center justify-center rounded-full border border-border-default bg-surface-canvas/90 text-text-primary shadow-lg backdrop-blur-xl transition hover:bg-surface-raisedHover disabled:opacity-35"
                    >
                      <ChevronRight className="h-5 w-5" />
                    </button>
                  </div>

                  <div aria-hidden="true" className="hidden">
                    {adjacentPages
                      .filter(
                        (page) =>
                          !isOriginalImageDeliverySource(
                            resolvePageImageUrl(page),
                          ),
                      )
                      .map((page) => (
                        <img
                          key={page.assetPath}
                          src={resolvePageImageUrl(page)}
                          alt=""
                          decoding="async"
                        />
                      ))}
                  </div>
                </div>
              )}
            </OriginalReaderImage>
          )}
        </div>
      </main>
    </div>
  );
}
