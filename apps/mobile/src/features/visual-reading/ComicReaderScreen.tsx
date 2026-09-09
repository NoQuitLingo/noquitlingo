import { CachedPageImage } from "../../components/CachedPageImage";
import { prefetchMobilePageImage } from "../../lib/prefetchMobilePageImage";
import { useRouter } from "expo-router";
import {
  ChevronLeft,
  ChevronRight,
  RotateCcw,
  ScanText,
  X,
} from "lucide-react-native";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ActivityIndicator,
  AppState,
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  StatusBar as NativeStatusBar,
  Text,
  TouchableOpacity,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  useWindowDimensions,
  View,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  ApiError,
  authFetch,
  contentProgressApi,
  lexicalMasteryApi,
  runWithRequestDeadline,
} from "@lumoralingo/api";
import { message as describeMessage, type MessageKey } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  notifyContentProgressChanged,
  useOcrReadRefresh,
  type LookupOrigin,
} from "@lumoralingo/shared";
import {
  retainOcrPages,
  waitForOcrPoll,
} from "@lumoralingo/shared/client-cache";
import {
  comicActivity,
  createVisualTextRegionActivityContribution,
  pdfActivity,
} from "@lumoralingo/shared/current-activity";

import { DictionaryModal } from "../../components/DictionaryModal";
import { showNativeAlert } from "../../components/ui/nativeDialog";
import { showNativeNotice } from "../../components/ui/nativeNotice";
import { useWordExplainer } from "../../hooks/useWordExplainer";
import { mobileStorageAsync } from "../../lib/mmkvStorage";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import {
  useMobileComicReadModel,
  useMobilePdfReadModel,
  type MobileVisualReadModel,
} from "./useMobileVisualReadModel";
import { useEffectiveHighlightSets } from "../../lib/activeWordbookSnapshot";
import { mobileRoutes } from "../../navigation/routes";
import { rgbaToken } from "../../styles/tokens";
import { BackChevronIcon } from "../../components/ui/DirectionalIcons";
import { trackEvent, trackScreenView } from "../../utils/analyticsTracker";
import { TtsPlaybackSession } from "../../utils/ttsAudio";
import { getMobileActionFailureFeedback } from "../../utils/mobileActionFailure";
import {
  appendComicAssetRetryParam,
  buildCachedPageImageSource,
  buildMobileContentAssetUrl,
} from "./comicAssetUrl";
import {
  getComicOcrStatus,
  getPdfOcrStatus,
  scanComicOcrPage,
  scanPdfOcrPage,
  type ContentOcrResponse,
} from "./comicApi";
import {
  buildComicProgressRequest,
  buildPdfProgressRequest,
  buildVisualReadingActivityRequest,
  getAdjacentComicPageIndexes,
  getComicPagePosition,
  getBoundedComicPageIndex,
  getComicPageAspectRatio,
  getComicPageIndexFromProgressRatio,
  getComicOcrOverlayRect,
  getComicPageIndexesToLoad,
  getComicProgressSaveDelay,
  getComicReaderModeStorageKey,
  getComicSourceId,
  getPdfReaderModeStorageKey,
  getPdfSourceId,
  getInitialComicReaderMode,
  isComicOcrGeometryInteractive,
  mapContentOcrResultToComicOverlay,
  normalizeComicOcrDisplayText,
  normalizeComicPages,
  shouldFlushComicProgress,
  type ComicFitMode,
  type ComicOcrOverlayRegion,
  type ComicOcrOverlayResult,
  type ComicPageMeasuredShape,
  type ComicReaderMode,
} from "./comicReaderState";
import { useComicImageAuthToken } from "./useComicImageAuthToken";
import { useComicZoomGesture } from "./useComicZoomGesture";
import { useFocusedActivitySource } from "../../currentActivity/useFocusedActivitySource";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";

const IDLE_THRESHOLD_MS = 30_000;
const ACTIVITY_FLUSH_INTERVAL_MS = 30_000;
const PAGE_SWIPE_ACTIVATION_DISTANCE = 24;
const PAGE_SWIPE_NAVIGATION_DISTANCE = 48;
const PAGE_SWIPE_NAVIGATION_VELOCITY = 700;
const PAGE_SWIPE_VISUAL_LIMIT = 72;
const PAGE_SWIPE_COMMIT_DURATION_MS = 120;
const SCROLL_IMAGE_LOAD_BEFORE = 6;
const SCROLL_IMAGE_LOAD_AFTER = 28;
const SCROLL_IMAGE_RETAIN_BEFORE = 10;
const SCROLL_IMAGE_RETAIN_AFTER = 44;

type VisualPageReaderKind = "comic" | "pdf";

type VisualPageReaderConfig = {
  contentId: string;
  sourceType: VisualPageReaderKind;
  sourceId: string;
  readerModeStorageKey: string;
  fallbackTitleKey: MessageKey;
  loadingLabelKey: MessageKey;
  openErrorTitleKey: MessageKey;
  openErrorFallbackKey: MessageKey;
  unreadableTitleKey: MessageKey;
  unreadableDescriptionKey: MessageKey;
  pageTypeLabelKey: MessageKey;
  libraryFallbackPath: string;
  libraryFallbackLabelKey: MessageKey;
  screenName: string;
  analyticsModule: string;
  analyticsOpenEvent: string;
  analyticsCompleteEvent: string;
  analyticsImageFailureEvent: string;
  analyticsOcrScanEvent: string;
  ocrControlsEnabled: boolean;
  getOcrStatus: typeof getComicOcrStatus;
  scanOcrPage: typeof scanComicOcrPage;
  buildProgressRequest: (
    sourceId: string,
    pageIndex: number,
    documentRevision?: string,
  ) => ReturnType<typeof buildComicProgressRequest>;
};

type ComicPage = {
  index: number;
  assetPath: string;
  width?: number | null;
  height?: number | null;
  alt?: string | null;
};

type ComicMeasuredPageDimensions = { width: number; height: number };

const styles = createThemedStyles(({ colors, shadows }) => ({
  cacheBanner: {
    backgroundColor: rgbaToken(colors.surface.cardRgb, 0.96),
    borderBottomColor: colors.border.default,
    borderBottomWidth: 1,
    paddingHorizontal: 16,
    paddingVertical: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  cacheBannerText: { color: colors.text.primary, flex: 1, fontSize: 12 },
  cacheRetryText: {
    color: colors.text.primary,
    fontWeight: "600",
    fontSize: 12,
  },
  canvas: {
    backgroundColor: rgbaToken(colors.surface.cardRgb, 0.94),
    borderColor: colors.border.default,
    shadowColor: colors.text.primary,
    shadowOpacity: 0.08,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 10 },
    elevation: 2,
  },
  fullscreenCanvas: {
    backgroundColor: colors.surface.mediaCanvas,
    borderColor: "transparent",
    elevation: 0,
    shadowOpacity: 0,
  },
  fullscreenRoot: {
    backgroundColor: colors.surface.mediaCanvas,
  },
  pagedLoadingCanvas: {
    backgroundColor: colors.surface.mediaCanvas,
  },
  readerTapLayer: {
    ...StyleSheet.absoluteFill,
    zIndex: 5,
  },
  pagePlaceholder: {
    backgroundColor: colors.surface.raised,
  },
  pageLoadingBackdrop: {
    backgroundColor: colors.surface.mediaCanvas,
  },
  pageLoadingCard: {
    ...shadows.mediaOverlay,
    backgroundColor: rgbaToken(colors.surface.inverseRgb, 0.72),
    borderColor: rgbaToken(colors.surface.cardRgb, 0.18),
  },
  pageLoadingTitle: {
    color: colors.text.inverse,
  },
  pageLoadingMeta: {
    color: rgbaToken(colors.surface.cardRgb, 0.72),
  },
  zoomContainer: {
    flex: 1,
  },
  pagedZoomContent: {
    alignItems: "center",
    flex: 1,
    justifyContent: "center",
  },
  progressTrack: {
    backgroundColor: colors.surface.raised,
  },
  progressFill: {
    backgroundColor: colors.action.primaryBg,
  },
  readerBadgeSurface: {
    backgroundColor: rgbaToken(colors.surface.cardRgb, 0.94),
  },
  readerBadgeDisabled: {
    opacity: 0.42,
  },
  ocrRegion: {
    backgroundColor: rgbaToken(colors.action.primaryBgRgb, 0.04),
    borderColor: rgbaToken(colors.action.primaryBgRgb, 0.72),
    borderWidth: StyleSheet.hairlineWidth,
  },
  ocrTextBackdrop: {
    ...StyleSheet.absoluteFill,
    zIndex: 40,
  },
  ocrInlineToken: {
    color: colors.action.primaryBg,
    fontWeight: "700",
  },
  ocrStudyInlineToken: {
    backgroundColor: rgbaToken(colors.learning.wordHighlightBgRgb, 0.1),
    borderBottomColor: colors.learning.wordHighlightBorder,
    borderBottomWidth: 1.5,
    borderRadius: 4,
    borderStyle: "solid",
    color: colors.text.primary,
    fontWeight: "700",
    paddingHorizontal: 2,
  },
}));

const OCR_TOKEN_PATTERN = /[A-Za-z]+(?:'[A-Za-z]+)?|\d+/g;

const isPendingOcrResponse = (response: ContentOcrResponse) =>
  response.status === "queued" || response.status === "scanning";

const hasExpectedPageOcrResult = (
  response: ContentOcrResponse,
  sourceId: string,
  pageIndex: number,
  documentRevision?: string,
) =>
  (response.status !== "ready" && response.status !== "no_text") ||
  (Boolean(documentRevision) &&
    response.source_id === sourceId &&
    response.result?.source_id === sourceId &&
    response.result.target.kind === "page" &&
    response.result.target.index === pageIndex &&
    response.result.document_revision === documentRevision);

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

const getLocalDateString = (date = new Date()) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

const getImageLoadDimensions = (
  event: unknown,
): ComicMeasuredPageDimensions | null => {
  const candidate = event as
    | {
        source?: { width?: unknown; height?: unknown };
        nativeEvent?: {
          width?: unknown;
          height?: unknown;
          source?: { width?: unknown; height?: unknown };
        };
      }
    | null
    | undefined;
  const source =
    candidate?.source ??
    candidate?.nativeEvent?.source ??
    candidate?.nativeEvent;
  const width = Number(source?.width || 0);
  const height = Number(source?.height || 0);
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return null;
  }
  return { width, height };
};

const getPageDisplayHeight = (
  page: ComicPage,
  width: number,
  measuredShape?: ComicPageMeasuredShape | null,
) => {
  const aspectRatio = getComicPageAspectRatio(page, measuredShape);
  if (!Number.isFinite(aspectRatio) || aspectRatio <= 0) return width;
  return width / aspectRatio;
};

const TRUSTED_OCR_GEOMETRY_SOURCES = new Set([
  "line_detector",
  "layout_block",
  "word_detector",
]);

const isTrustedComicOcrRegion = (region: ComicOcrOverlayRegion) =>
  region.geometryQuality === "provider" &&
  TRUSTED_OCR_GEOMETRY_SOURCES.has(region.geometrySource || "");

const getContainedImageLayout = ({
  containerWidth,
  containerHeight,
  imageWidth,
  imageHeight,
}: {
  containerWidth: number;
  containerHeight: number;
  imageWidth: number;
  imageHeight: number;
}) => {
  if (
    !Number.isFinite(containerWidth) ||
    !Number.isFinite(containerHeight) ||
    !Number.isFinite(imageWidth) ||
    !Number.isFinite(imageHeight) ||
    containerWidth <= 0 ||
    containerHeight <= 0 ||
    imageWidth <= 0 ||
    imageHeight <= 0
  ) {
    return null;
  }

  const scale = Math.min(
    containerWidth / imageWidth,
    containerHeight / imageHeight,
  );
  const width = imageWidth * scale;
  const height = imageHeight * scale;
  return {
    width,
    height,
    offsetX: (containerWidth - width) / 2,
    offsetY: (containerHeight - height) / 2,
  };
};

const getOcrControlLabelKey = ({
  response,
  overlay,
  isLoading,
  isScanning,
}: {
  response?: ContentOcrResponse | null;
  overlay?: ComicOcrOverlayResult | null;
  isLoading: boolean;
  isScanning: boolean;
}): MessageKey => {
  if (isScanning || isLoading) return "content:comic.ocrWorking";
  if (response?.status === "ready" && overlay) return "content:comic.ocrOn";
  if (response?.status === "no_text") return "content:comic.ocrNoText";
  if (response?.status === "failed") return "content:comic.ocrFailed";
  if (response?.status === "unavailable") return "content:comic.ocrOff";
  return "content:comic.ocrScan";
};

const getPageProtocolIndex = (
  page: ComicPage | null | undefined,
  fallbackIndex: number,
) =>
  typeof page?.index === "number" && Number.isFinite(page.index)
    ? page.index
    : fallbackIndex;

function ComicOcrTextPanel({
  region,
  studyWordSet = new Set<string>(),
  onClose,
  onTokenPress,
}: {
  region: ComicOcrOverlayRegion;
  studyWordSet?: Set<string>;
  onClose: () => void;
  onTokenPress: (token: string) => void;
}) {
  const { t } = useI18n();
  const { colors, nativeWindFallbacks } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const displayText = useMemo(
    () => normalizeComicOcrDisplayText(region.text),
    [region.text],
  );
  const segments = useMemo(
    () => splitOcrTextSegments(displayText),
    [displayText],
  );

  return (
    <>
      <Pressable
        accessibilityLabel={t("content:comic.closeOcrPanel")}
        testID="comic-ocr-text-panel-backdrop"
        onPress={onClose}
        style={themedStyles.ocrTextBackdrop}
      />
      <View
        testID="comic-ocr-text-panel"
        className="absolute bottom-20 left-4 right-4 rounded-2xl border border-border-default bg-surface-card px-4 py-3"
        style={[nativeWindFallbacks.borderDefault, { zIndex: 50 }]}
      >
        <Text className="text-text-primary text-[15px] font-semibold leading-6">
          {segments.map((segment, index) => {
            const token = segment.token;
            const isStudyWord = token
              ? studyWordSet.has(normalizeOcrStudyToken(token))
              : false;
            return token ? (
              <Text
                key={`${segment.text}:${index}`}
                accessibilityRole="button"
                onPress={() => onTokenPress(token)}
                style={
                  isStudyWord
                    ? themedStyles.ocrStudyInlineToken
                    : themedStyles.ocrInlineToken
                }
              >
                {segment.text}
              </Text>
            ) : (
              <Text key={`${segment.text}:${index}`}>{segment.text}</Text>
            );
          })}
        </Text>
        <TouchableOpacity
          accessibilityLabel={t("content:comic.closeOcrPanel")}
          className="absolute -right-1 -top-3 h-10 w-10 items-center justify-center rounded-full border border-border-default bg-surface-raised"
          style={nativeWindFallbacks.borderDefault}
          onPress={onClose}
        >
          <X size={16} color={colors.text.secondary} />
        </TouchableOpacity>
      </View>
    </>
  );
}

function SegmentButton({
  label,
  selected,
  onPress,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
}) {
  const themedStyles = useThemedStyles(styles);
  return (
    <TouchableOpacity
      className="rounded-full px-3 py-1.5"
      onPress={onPress}
      style={selected ? undefined : themedStyles.readerBadgeSurface}
    >
      <Text
        className={`text-[11px] font-bold uppercase ${
          selected ? "text-text-inverse" : "text-text-muted"
        }`}
      >
        {label}
      </Text>
    </TouchableOpacity>
  );
}

function PageProgressPill({
  label,
  pageTypeLabel,
  percent,
  onSeekRatio,
}: {
  label: string;
  pageTypeLabel: string;
  percent: number;
  onSeekRatio: (ratio: number) => void;
}) {
  const { t } = useI18n();
  const { nativeWindFallbacks } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const [controlWidth, setControlWidth] = useState(0);

  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    setControlWidth(event.nativeEvent.layout.width);
  }, []);

  const handlePress = useCallback(
    (event: GestureResponderEvent) => {
      if (controlWidth <= 0) return;
      onSeekRatio(event.nativeEvent.locationX / controlWidth);
    },
    [controlWidth, onSeekRatio],
  );

  return (
    <Pressable
      accessibilityLabel={t("content:comic.jumpToPage", {
        pageType: pageTypeLabel,
        label,
      })}
      accessibilityRole="button"
      className="min-w-[132px] rounded-full border border-border-subtle px-3 py-2"
      onLayout={handleLayout}
      onPress={handlePress}
      style={[
        themedStyles.readerBadgeSurface,
        nativeWindFallbacks.borderSubtle,
      ]}
    >
      <Text className="text-text-primary text-center text-xs font-bold">
        {label}
      </Text>
      <View
        className="mt-1 h-1 overflow-hidden rounded-full"
        style={themedStyles.progressTrack}
      >
        <View
          className="h-full rounded-full"
          style={[
            themedStyles.progressFill,
            { width: `${Math.max(percent, 4)}%` },
          ]}
        />
      </View>
    </Pressable>
  );
}

function ScrollComicPage({
  page,
  pageCount,
  width,
  sourceId,
  documentRevision,
  imageAuthToken,
  assetRetryKey,
  isLoaded,
  measuredShape,
  ocrOverlay,
  renderOcrOverlay,
  onBlankPress,
  onImageLoad,
  onImageError,
  onRetryImage,
}: {
  page: ComicPage;
  pageCount: number;
  width: number;
  sourceId: string;
  documentRevision?: string | null;
  imageAuthToken: string | null;
  assetRetryKey: number;
  isLoaded: boolean;
  measuredShape?: ComicPageMeasuredShape | null;
  ocrOverlay?: ComicOcrOverlayResult | null;
  renderOcrOverlay: (params: {
    page: ComicPage;
    overlay?: ComicOcrOverlayResult | null;
    containerWidth: number;
    containerHeight: number;
    contentFit: "contain" | "fill";
  }) => ReactNode;
  onBlankPress: () => void;
  onImageLoad: (assetPath: string, event: unknown) => void;
  onImageError: (pageIndex: number) => void;
  onRetryImage: () => void;
}) {
  const { formatter, t } = useI18n();
  const themedStyles = useThemedStyles(styles);
  const [failed, setFailed] = useState(false);
  const height = getPageDisplayHeight(page, width, measuredShape);
  const imageUrl = appendComicAssetRetryParam(
    buildMobileContentAssetUrl(sourceId, page.assetPath, {
      documentRevision,
    }),
    assetRetryKey,
  );
  const imageSource = buildCachedPageImageSource(imageUrl, imageAuthToken);
  const contentFit =
    page.width && page.height ? "fill" : measuredShape ? "fill" : "contain";
  const pagePosition = getComicPagePosition(page.index, pageCount);
  const pageLabel = t("content:comic.pagePosition", {
    page: formatter.formatNumber(pagePosition.current),
    total: formatter.formatNumber(pagePosition.total),
  });

  useEffect(() => {
    setFailed(false);
  }, [assetRetryKey, isLoaded, page.assetPath]);

  return (
    <View style={{ width, height }}>
      <Pressable
        accessibilityLabel={t("content:comic.showControls")}
        onPress={onBlankPress}
        style={themedStyles.readerTapLayer}
      />
      {isLoaded && imageSource && !failed ? (
        <CachedPageImage
          source={imageSource}
          style={{ width, height }}
          contentFit={contentFit}
          transition={150}
          onLoad={(event) => onImageLoad(page.assetPath, event)}
          onError={() => {
            setFailed(true);
            onImageError(page.index);
          }}
        />
      ) : (
        <View style={[StyleSheet.absoluteFill, themedStyles.pagePlaceholder]}>
          {failed ? (
            <View className="flex-1 items-center justify-center px-4">
              <Text className="text-text-primary text-center text-sm font-bold">
                {t("content:comic.pageLoadFailed")}
              </Text>
              <Text className="text-text-muted mt-1 text-center text-xs">
                {pageLabel}
              </Text>
              <TouchableOpacity
                accessibilityRole="button"
                onPress={onRetryImage}
              >
                <Text style={themedStyles.cacheRetryText}>
                  {t("content:comic.retryPage")}
                </Text>
              </TouchableOpacity>
            </View>
          ) : null}
        </View>
      )}
      {isLoaded && imageSource && !failed
        ? renderOcrOverlay({
            page,
            overlay: ocrOverlay,
            containerWidth: width,
            containerHeight: height,
            contentFit,
          })
        : null}
    </View>
  );
}

function VisualPageReaderScreen({
  config,
  model,
}: {
  config: VisualPageReaderConfig;
  model: MobileVisualReadModel;
}) {
  const { formatMessage, formatter, locale, t } = useI18n();
  const { nativeWindFallbacks, colors, surfaces } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width: viewportWidth, height: viewportHeight } =
    useWindowDimensions();
  const { accessToken: imageAuthToken } = useComicImageAuthToken();
  const sourceId = config.sourceId;
  const readerModeStorageKey = config.readerModeStorageKey;
  const {
    selectedWord,
    inspectorData,
    isInspecting,
    retryDictionary,
    isExplaining,
    contextExplanation,
    explanationStore,
    currentSentenceContext,
    explainStyle,
    generatedImage,
    isGeneratingImage,
    imagePrompt,
    contextualLookupSession,
    conversation,
    openLookup,
    closeInspector,
    changeExplainStyle,
    generateImage,
    recordLookupInteraction,
    addToReview,
  } = useWordExplainer();

  const bundle = model.data.manifest;
  const pages = useMemo(
    () => (bundle ? normalizeComicPages(bundle) : []),
    [bundle],
  );
  const [currentPage, setCurrentPage] = useState(0);
  const [readerMode, setReaderMode] = useState<ComicReaderMode>(() =>
    getInitialComicReaderMode({ pages, persistedMode: null }),
  );
  const [fitMode, setFitMode] = useState<ComicFitMode>("page");
  const [scrollLoadedPageIndexes, setScrollLoadedPageIndexes] = useState<
    Set<number>
  >(
    new Set(
      getComicPageIndexesToLoad({
        currentIndex: 0,
        pageCount: pages.length,
        before: SCROLL_IMAGE_LOAD_BEFORE,
        after: SCROLL_IMAGE_LOAD_AFTER,
        retainBefore: SCROLL_IMAGE_RETAIN_BEFORE,
        retainAfter: SCROLL_IMAGE_RETAIN_AFTER,
      }),
    ),
  );
  const loading = model.data.loading;
  const error =
    !bundle && model.data.error
      ? describeMessage(config.openErrorFallbackKey)
      : null;
  const [resumeApplied, setResumeApplied] = useState(false);
  const [imageError, setImageError] = useState(false);
  const [currentPageImageReady, setCurrentPageImageReady] = useState(false);
  const [imageRetryKey, setImageRetryKey] = useState(0);
  const [assetRetryKey, setAssetRetryKey] = useState(0);
  const [saveWarningCount, setSaveWarningCount] = useState(0);
  const [progressRevisionChanged, setProgressRevisionChanged] = useState(false);
  const [measuredPageShapes, setMeasuredPageShapes] = useState<
    Record<string, ComicMeasuredPageDimensions>
  >({});
  const [ocrResponses, setOcrResponses] = useState<
    Record<number, ContentOcrResponse>
  >({});
  const [ocrLoadingPages, setOcrLoadingPages] = useState<Set<number>>(
    new Set(),
  );
  const [ocrScanningPages, setOcrScanningPages] = useState<Set<number>>(
    new Set(),
  );
  const [activeOcrRegion, setActiveOcrRegion] =
    useState<ComicOcrOverlayRegion | null>(null);
  const highlightState = useEffectiveHighlightSets();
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
  const [canvasHeight, setCanvasHeight] = useState(0);
  const [controlsVisible, setControlsVisible] = useState(false);
  const pageSwipeX = useSharedValue(0);
  const pageSwipeCommitted = useSharedValue(false);

  const flatListRef = useRef<FlatList<ComicPage> | null>(null);
  const currentPageRef = useRef(0);
  const readerModeRef = useRef<ComicReaderMode>(readerMode);
  const modeChangedRef = useRef(false);
  const programmaticScrollRef = useRef<number | null>(null);
  const aliveRef = useRef(true);
  const imageProbeRef = useRef<AbortController | null>(null);
  const documentActions = useRef(model.actions);
  documentActions.current = model.actions;
  const isLiveReader = useCallback(
    () =>
      aliveRef.current &&
      Boolean(model.data.scope) &&
      getMobileClientCache().getScope() === model.data.scope,
    [model.data.scope],
  );
  const progressHydratedRef = useRef(false);
  const dirtyProgressRef = useRef(false);
  const progressSaveInFlightRef = useRef(false);
  const progressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const progressRetryCountRef = useRef(0);
  const activityTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastInteractionAtRef = useRef<number | null>(null);
  const pendingActivityMsRef = useRef(0);
  const pageCountRef = useRef(0);
  const completedTrackedRef = useRef(false);
  const imageFailureTrackedRef = useRef<Set<number>>(new Set());
  const ocrRequestSequenceRef = useRef(0);
  const ocrStatusRequestsRef = useRef<Map<number, number>>(new Map());
  const ocrScanRequestsRef = useRef<Map<number, number>>(new Map());
  const ocrControllersRef = useRef(new Map<string, AbortController>());
  const lastOcrRefreshRef = useRef("");
  const ocrResourceKeyRef = useRef("");
  const ttsSessionRef = useRef<TtsPlaybackSession | null>(null);
  if (!ttsSessionRef.current) {
    ttsSessionRef.current = new TtsPlaybackSession();
  }

  const pageCount = pages.length;
  const pagePosition = getComicPagePosition(currentPage, pageCount);
  const pageLabel = t("content:comic.pagePosition", {
    page: formatter.formatNumber(pagePosition.current),
    total: formatter.formatNumber(pagePosition.total),
  });
  const pageTypeLabel = t(config.pageTypeLabelKey);
  const progressPercent =
    pageCount > 0 ? ((currentPage + 1) / pageCount) * 100 : 0;
  const canvasWidth = Math.max(260, viewportWidth);
  const pageContentWidth = canvasWidth;
  const fitPageHeight = Math.max(240, viewportHeight);
  const currentPageData = pages[currentPage];
  const documentRevision = bundle?.metadata?.document_revision;
  const ocrResourceKey = `${sourceId}:${documentRevision || "unversioned"}`;
  ocrResourceKeyRef.current = ocrResourceKey;
  const { version: ocrRefreshVersion, refresh: refreshOcr } = useOcrReadRefresh(
    getMobileClientCache(),
    `${model.data.scope}:${ocrResourceKey}`,
    config.ocrControlsEnabled,
  );
  useEffect(() => {
    setOcrResponses((previous) => retainOcrPages(previous, currentPage));
    return () => {
      for (const controller of ocrControllersRef.current.values())
        controller.abort();
      ocrControllersRef.current.clear();
      ocrStatusRequestsRef.current.clear();
      ocrScanRequestsRef.current.clear();
      setOcrLoadingPages(new Set());
      setOcrScanningPages(new Set());
    };
  }, [currentPage, ocrResourceKey]);
  const currentOcrResponse = config.ocrControlsEnabled
    ? ocrResponses[currentPage]
    : undefined;
  const currentOcrOverlay = useMemo(
    () => mapContentOcrResultToComicOverlay(currentOcrResponse?.result),
    [currentOcrResponse?.result],
  );
  const isCurrentOcrLoading = ocrLoadingPages.has(currentPage);
  const isCurrentOcrScanning = ocrScanningPages.has(currentPage);
  const currentOcrControlLabel = t(
    getOcrControlLabelKey({
      response: currentOcrResponse,
      overlay: currentOcrOverlay,
      isLoading: isCurrentOcrLoading,
      isScanning: isCurrentOcrScanning,
    }),
  );
  const currentImageUrl = currentPageData
    ? appendComicAssetRetryParam(
        buildMobileContentAssetUrl(sourceId, currentPageData.assetPath, {
          documentRevision,
        }),
        assetRetryKey + imageRetryKey,
      )
    : "";
  const currentImageSource = buildCachedPageImageSource(
    currentImageUrl,
    imageAuthToken,
  );
  const currentImageUri = currentImageSource?.uri ?? "";
  const isPagedImageLoading = Boolean(
    !loading &&
    !error &&
    readerMode === "paged" &&
    currentPageData &&
    !imageError &&
    !currentPageImageReady,
  );
  const visualActivityContribution = useMemo(
    () =>
      sourceId
        ? createVisualTextRegionActivityContribution({
            id: `mobile:visual-${config.sourceType}-reader`,
            platform: "mobile",
            kind: config.sourceType,
            title: bundle?.title || t(config.fallbackTitleKey),
            priority: 50,
            resource: {
              type: config.sourceType,
              id: sourceId,
              title: bundle?.title || t(config.fallbackTitleKey),
              sourceId: config.contentId,
            },
            pageIndex: currentPage,
            regionText:
              currentSentenceContext ||
              (activeOcrRegion
                ? normalizeComicOcrDisplayText(activeOcrRegion.text) ||
                  activeOcrRegion.text
                : ""),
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
      activeOcrRegion,
      bundle?.title,
      config.contentId,
      config.fallbackTitleKey,
      config.sourceType,
      currentPage,
      currentSentenceContext,
      locale,
      selectedWord,
      sourceId,
      t,
    ],
  );

  useFocusedActivitySource(
    `mobile:visual-${config.sourceType}-reader`,
    visualActivityContribution
      ? {
          contribution: visualActivityContribution,
          role: "primary",
          attention: "focused",
          signature: `${sourceId}:${currentPage}:${activeOcrRegion?.id || ""}:${selectedWord || ""}`,
        }
      : null,
  );

  useEffect(() => {
    currentPageRef.current = currentPage;
    pageSwipeX.value = 0;
    pageSwipeCommitted.value = false;
  }, [currentPage, pageSwipeCommitted, pageSwipeX]);

  useEffect(() => {
    setCurrentPageImageReady(false);
  }, [currentImageUri]);

  useEffect(() => {
    readerModeRef.current = readerMode;
  }, [readerMode]);

  useEffect(() => {
    pageCountRef.current = pageCount;
  }, [pageCount]);

  useEffect(() => {
    setActiveOcrRegion(null);
  }, [currentPage, readerMode]);

  useEffect(() => {
    return () => {
      void ttsSessionRef.current?.stop();
    };
  }, []);

  useEffect(() => {
    NativeStatusBar?.setHidden?.(true, "fade");
    return () => NativeStatusBar?.setHidden?.(false, "fade");
  }, []);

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

  const recordInteraction = useCallback(() => {
    if (!documentActions.current.canWrite()) {
      lastInteractionAtRef.current = null;
      return;
    }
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

  const toggleControlsFromBlankArea = useCallback(() => {
    setControlsVisible((visible) => !visible);
    recordInteraction();
  }, [recordInteraction]);

  const {
    isZoomed,
    resetZoom,
    scrollNativeGesture,
    zoomAnimatedStyle,
    zoomGesture,
  } = useComicZoomGesture({
    containerWidth: canvasWidth,
    containerHeight: canvasHeight,
    contentWidth: readerMode === "scroll" ? canvasWidth : pageContentWidth,
    contentHeight:
      readerMode === "paged" && fitMode === "page"
        ? fitPageHeight
        : canvasHeight,
    panAxis:
      readerMode === "paged" && fitMode === "page" ? "both" : "horizontal",
    onGestureSettled: recordInteraction,
  });

  useEffect(() => {
    resetZoom();
  }, [fitMode, readerMode, resetZoom, sourceId]);

  const handleDocumentStatus = useCallback(
    async (status: number) => {
      if (!isLiveReader()) return false;
      if ([401, 403, 404, 410].includes(status)) {
        await documentActions.current.denyAccess(
          status === 401
            ? "unauthorized"
            : status === 403
              ? "forbidden"
              : "not-found",
        );
        return true;
      }
      if (status === 409 || status === 422) {
        documentActions.current.markRevisionChanged();
        progressHydratedRef.current = false;
        setProgressRevisionChanged(true);
        return true;
      }
      return false;
    },
    [isLiveReader],
  );

  const flushActivity = useCallback(async () => {
    const canWrite = documentActions.current.canWrite;
    if (!isLiveReader() || !canWrite()) return;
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
      await contentProgressApi.postActivity(
        buildVisualReadingActivityRequest({
          sourceType: config.sourceType,
          sourceId,
          localDate: getLocalDateString(),
          activeSecondsDelta: seconds,
        }),
      );
    } catch {
      if (isLiveReader() && canWrite())
        pendingActivityMsRef.current += seconds * 1000;
    }
  }, [config.sourceType, isLiveReader, sourceId]);

  const flushProgress = useCallback(
    async (pageIndex = currentPageRef.current) => {
      const canWrite = documentActions.current.canWrite;
      if (
        !isLiveReader() ||
        !canWrite() ||
        !shouldFlushComicProgress({
          isHydrated: progressHydratedRef.current,
          hasDirtyProgress: dirtyProgressRef.current,
        })
      ) {
        return;
      }
      if (progressSaveInFlightRef.current) {
        if (!progressTimerRef.current) {
          progressTimerRef.current = setTimeout(() => {
            progressTimerRef.current = null;
            void flushProgress(currentPageRef.current);
          }, getComicProgressSaveDelay(readerModeRef.current));
        }
        return;
      }
      if (progressTimerRef.current) {
        clearTimeout(progressTimerRef.current);
        progressTimerRef.current = null;
      }
      dirtyProgressRef.current = false;
      progressSaveInFlightRef.current = true;
      try {
        const response = await contentProgressApi.putProgress(
          config.buildProgressRequest(
            sourceId,
            pageIndex,
            bundle?.metadata?.document_revision,
          ),
        );
        if (!isLiveReader() || !canWrite()) return;
        if (
          !completedTrackedRef.current &&
          (response.is_completed ||
            (pageCountRef.current > 0 && pageIndex + 1 >= pageCountRef.current))
        ) {
          completedTrackedRef.current = true;
          trackEvent({
            event_name: config.analyticsCompleteEvent,
            module: config.analyticsModule,
            action: "complete_item",
            source_type: config.sourceType,
            content_id: config.contentId,
            attributes: { page_count: pageCountRef.current },
          });
        }
        progressRetryCountRef.current = 0;
        setSaveWarningCount(0);
        setProgressRevisionChanged(false);
        notifyContentProgressChanged({
          sourceType: config.sourceType,
          contentId: config.contentId,
          sourceId,
          status: "progress",
          origin: "mobile",
        });
      } catch (error) {
        if (!isLiveReader() || !canWrite()) return;
        dirtyProgressRef.current = true;
        if (
          error instanceof ApiError &&
          (await handleDocumentStatus(error.status))
        )
          return;
        setSaveWarningCount((value) => value + 1);
        if (progressRetryCountRef.current < 1 && !progressTimerRef.current) {
          progressRetryCountRef.current += 1;
          progressTimerRef.current = setTimeout(
            () => {
              progressTimerRef.current = null;
              void flushProgress(currentPageRef.current);
            },
            Math.max(1000, getComicProgressSaveDelay(readerModeRef.current)),
          );
        }
      } finally {
        progressSaveInFlightRef.current = false;
      }
    },
    [
      bundle?.metadata?.document_revision,
      config,
      handleDocumentStatus,
      isLiveReader,
      sourceId,
    ],
  );

  const scheduleProgressSave = useCallback(
    (pageIndex: number) => {
      dirtyProgressRef.current = true;
      progressRetryCountRef.current = 0;
      if (progressTimerRef.current) {
        clearTimeout(progressTimerRef.current);
      }
      progressTimerRef.current = setTimeout(() => {
        progressTimerRef.current = null;
        void flushProgress(pageIndex);
      }, getComicProgressSaveDelay(readerModeRef.current));
    },
    [flushProgress],
  );

  const trackImageLoadFailure = useCallback(
    (pageIndex = currentPageRef.current) => {
      if (imageFailureTrackedRef.current.has(pageIndex)) return;
      imageFailureTrackedRef.current.add(pageIndex);
      trackEvent({
        event_name: config.analyticsImageFailureEvent,
        module: config.analyticsModule,
        action: "page_image_load_failure",
        source_type: config.sourceType,
        content_id: config.contentId,
        attributes: { page_index: pageIndex },
      });
    },
    [config],
  );

  const setOcrPageLoading = useCallback(
    (pageIndex: number, isLoadingPage: boolean) => {
      setOcrLoadingPages((previous) => {
        const next = new Set(previous);
        if (isLoadingPage) next.add(pageIndex);
        else next.delete(pageIndex);
        return next;
      });
    },
    [],
  );

  const setOcrPageScanning = useCallback(
    (pageIndex: number, isScanningPage: boolean) => {
      setOcrScanningPages((previous) => {
        const next = new Set(previous);
        if (isScanningPage) next.add(pageIndex);
        else next.delete(pageIndex);
        return next;
      });
    },
    [],
  );

  const loadComicOcrStatus = useCallback(
    async (pageIndex: number, force = false) => {
      if (!isLiveReader()) return;
      if (!force && (ocrResponses[pageIndex] || ocrLoadingPages.has(pageIndex)))
        return;
      const pageProtocolIndex = getPageProtocolIndex(
        pages[pageIndex],
        pageIndex,
      );
      const requestResourceKey = ocrResourceKey;
      const requestGeneration = ++ocrRequestSequenceRef.current;
      const controllerKey = `status:${pageIndex}`;
      ocrControllersRef.current.get(controllerKey)?.abort();
      const controller = new AbortController();
      ocrControllersRef.current.set(controllerKey, controller);
      ocrStatusRequestsRef.current.set(pageIndex, requestGeneration);
      const isCurrentRequest = () =>
        !controller.signal.aborted &&
        currentPageRef.current === pageIndex &&
        isLiveReader() &&
        ocrResourceKeyRef.current === requestResourceKey &&
        ocrStatusRequestsRef.current.get(pageIndex) === requestGeneration;
      const requestStatus = () =>
        documentRevision
          ? config.getOcrStatus(sourceId, pageProtocolIndex, documentRevision, {
              signal: controller.signal,
              onExpired: () => {
                if (!isCurrentRequest()) return;
                setOcrResponses({});
                setActiveOcrRegion(null);
                refreshOcr();
              },
              onCached: (cached) => {
                if (isCurrentRequest())
                  setOcrResponses((previous) =>
                    retainOcrPages(previous, pageIndex, cached),
                  );
              },
            })
          : config.getOcrStatus(sourceId, pageProtocolIndex, undefined, {
              signal: controller.signal,
            });

      setOcrPageLoading(pageIndex, true);
      try {
        let response = await requestStatus();
        while (isPendingOcrResponse(response)) {
          if (!isCurrentRequest()) return;
          setOcrResponses((previous) => {
            const next = { ...previous };
            delete next[pageIndex];
            return next;
          });
          setActiveOcrRegion(null);
          await waitForOcrPoll(controller.signal);
          if (!isCurrentRequest()) return;
          response = await requestStatus();
        }
        if (!isCurrentRequest()) return;
        if (
          !hasExpectedPageOcrResult(
            response,
            sourceId,
            pageProtocolIndex,
            documentRevision,
          )
        )
          throw new Error("Invalid OCR document or page identity");
        setOcrResponses((previous) =>
          retainOcrPages(previous, pageIndex, response),
        );
        if (response.status !== "ready") setActiveOcrRegion(null);
      } catch (error) {
        if (!isCurrentRequest()) return;
        if (
          error instanceof ApiError &&
          (await handleDocumentStatus(error.status))
        )
          return;
        setOcrResponses((previous) => ({
          ...previous,
          [pageIndex]: {
            status: "unavailable",
            source_id: sourceId,
            target: {
              kind: "page",
              id: String(pageProtocolIndex),
              index: pageProtocolIndex,
            },
            result: null,
            retry_eligible: true,
          },
        }));
      } finally {
        if (isCurrentRequest()) {
          setOcrPageLoading(pageIndex, false);
        }
      }
    },
    [
      config,
      documentRevision,
      handleDocumentStatus,
      isLiveReader,
      ocrLoadingPages,
      ocrResourceKey,
      refreshOcr,
      ocrResponses,
      pages,
      setOcrPageLoading,
      sourceId,
    ],
  );

  const scanCurrentComicOcrPage = useCallback(async () => {
    if (!isLiveReader()) return;
    const pageIndex = currentPageRef.current;
    const pageProtocolIndex = getPageProtocolIndex(pages[pageIndex], pageIndex);
    const requestResourceKey = ocrResourceKey;
    const requestGeneration = ++ocrRequestSequenceRef.current;
    const controllerKey = `scan:${pageIndex}`;
    ocrControllersRef.current.get(controllerKey)?.abort();
    const controller = new AbortController();
    ocrControllersRef.current.set(controllerKey, controller);
    ocrScanRequestsRef.current.set(pageIndex, requestGeneration);
    const isCurrentRequest = () =>
      !controller.signal.aborted &&
      currentPageRef.current === pageIndex &&
      isLiveReader() &&
      ocrResourceKeyRef.current === requestResourceKey &&
      ocrScanRequestsRef.current.get(pageIndex) === requestGeneration;
    const requestStatus = () =>
      documentRevision
        ? config.getOcrStatus(sourceId, pageProtocolIndex, documentRevision, {
            signal: controller.signal,
          })
        : config.getOcrStatus(sourceId, pageProtocolIndex, undefined, {
            signal: controller.signal,
          });

    setActiveOcrRegion(null);
    setOcrPageScanning(pageIndex, true);
    try {
      let response = documentRevision
        ? await config.scanOcrPage(
            sourceId,
            pageProtocolIndex,
            documentRevision,
            { signal: controller.signal },
          )
        : await config.scanOcrPage(sourceId, pageProtocolIndex, undefined, {
            signal: controller.signal,
          });
      while (isPendingOcrResponse(response)) {
        await waitForOcrPoll(controller.signal);
        if (!isCurrentRequest()) return;
        response = await requestStatus();
      }
      if (!isCurrentRequest()) return;
      if (
        !hasExpectedPageOcrResult(
          response,
          sourceId,
          pageProtocolIndex,
          documentRevision,
        )
      )
        throw new Error("Invalid OCR document or page identity");
      setOcrResponses((previous) =>
        retainOcrPages(previous, pageIndex, response),
      );
      trackEvent({
        event_name: config.analyticsOcrScanEvent,
        module: config.analyticsModule,
        action: "scan_ocr_page",
        source_type: config.sourceType,
        content_id: config.contentId,
        attributes: { page_index: pageIndex, status: response.status },
      });
    } catch (error) {
      if (!isCurrentRequest()) return;
      if (
        error instanceof ApiError &&
        (await handleDocumentStatus(error.status))
      )
        return;
      setOcrResponses((previous) => ({
        ...previous,
        [pageIndex]: {
          status: "failed",
          source_id: sourceId,
          target: {
            kind: "page",
            id: String(pageProtocolIndex),
            index: pageProtocolIndex,
          },
          result: null,
          error_code: "scan_failed",
          retry_eligible: true,
        },
      }));
    } finally {
      if (ocrControllersRef.current.get(controllerKey) === controller)
        ocrControllersRef.current.delete(controllerKey);
      if (isCurrentRequest()) {
        ocrScanRequestsRef.current.delete(pageIndex);
        setOcrPageScanning(pageIndex, false);
      }
    }
  }, [
    config,
    documentRevision,
    handleDocumentStatus,
    isLiveReader,
    ocrResourceKey,
    pages,
    setOcrPageScanning,
    sourceId,
  ]);

  const handleComicOcrControlPress = useCallback(() => {
    if (isCurrentOcrScanning || isCurrentOcrLoading) return;
    if (currentOcrResponse?.status === "ready" && currentOcrOverlay) {
      setActiveOcrRegion(null);
      return;
    }
    void scanCurrentComicOcrPage();
  }, [
    currentOcrOverlay,
    currentOcrResponse?.status,
    isCurrentOcrLoading,
    isCurrentOcrScanning,
    scanCurrentComicOcrPage,
  ]);

  const openVisualLookup = useCallback(
    (
      text: string,
      context: string,
      keyWord?: string,
      regionId?: string,
      lookupOrigin?: LookupOrigin,
    ) => {
      openLookup({
        text,
        sentence: context,
        keyWord,
        sceneKind: config.sourceType,
        source: {
          sourceType: config.sourceType,
          resourceId: sourceId,
          sourceId: `${sourceId}:page:${currentPage}${
            regionId ? `:region:${regionId}` : ""
          }`,
          sourceTitle: bundle?.title || t(config.fallbackTitleKey),
        },
        location: { pageIndex: currentPage },
        contextWindow: [{ text: context }],
        lookupOrigin,
      });
      const capability =
        config.sourceType === "pdf" ? pdfActivity : comicActivity;
      capability.lookupOpened({
        sourceId: `mobile:visual-${config.sourceType}-reader`,
        resource: {
          type: config.sourceType,
          id: sourceId,
          title: bundle?.title || t(config.fallbackTitleKey),
        },
        pageIndex: currentPage,
        term: keyWord || text,
        sentence: context,
        regionId,
      });
    },
    [
      bundle?.title,
      config.fallbackTitleKey,
      config.sourceType,
      currentPage,
      openLookup,
      sourceId,
      t,
    ],
  );

  const handleComicOcrTokenPress = useCallback(
    (token: string) => {
      if (!activeOcrRegion) return;
      const normalized = normalizeOcrStudyToken(token);
      if (normalized && !highlightState.masteredWordSet.has(normalized)) {
        setSessionStudyWordSet((previous) => {
          if (previous.has(normalized)) return previous;
          const next = new Set(previous);
          next.add(normalized);
          return next;
        });
      }
      const contextText =
        normalizeComicOcrDisplayText(activeOcrRegion.text) ||
        activeOcrRegion.text;
      openVisualLookup(token, contextText, token, activeOcrRegion.id);
    },
    [activeOcrRegion, highlightState.masteredWordSet, openVisualLookup],
  );

  const playDictionaryAudio = useCallback(async (text: string) => {
    try {
      await ttsSessionRef.current!.play(text);
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") return;
      showNativeNotice({
        message: describeMessage("content:comic.pronunciationFailed"),
        tone: "warning",
        dedupeKey: "comic-dictionary-audio-failed",
      });
    }
  }, []);

  const markDictionaryTermKnown = useCallback(
    async (word: string) => {
      try {
        const mastery = await lexicalMasteryApi.set({
          text: word,
          mastered: true,
        });
        const normalized = normalizeOcrStudyToken(mastery.canonical_text);
        if (normalized) {
          setSessionKnownWords((previous) => new Set(previous).add(normalized));
          setSessionStudyWordSet((previous) => {
            if (!previous.has(normalized)) return previous;
            const next = new Set(previous);
            next.delete(normalized);
            return next;
          });
        }
        recordLookupInteraction({
          type: "vocabulary_mastery_changed",
          mastered: true,
        });
        closeInspector();
      } catch (error) {
        void showNativeAlert(
          getMobileActionFailureFeedback(
            error,
            {
              titleDescriptor: describeMessage("content:comic.wordNotUpdated"),
              messageDescriptor: describeMessage(
                "content:comic.wordKnownFailed",
              ),
            },
            { operation: "comic.lookup.mark_known" },
          ),
        );
      }
    },
    [closeInspector, recordLookupInteraction],
  );

  const renderComicOcrOverlay = useCallback(
    ({
      page,
      overlay,
      containerWidth,
      containerHeight,
      contentFit,
    }: {
      page: ComicPage;
      overlay?: ComicOcrOverlayResult | null;
      containerWidth: number;
      containerHeight: number;
      contentFit: "contain" | "fill";
    }) => {
      if (!overlay) {
        return null;
      }
      if (
        !isComicOcrGeometryInteractive({
          coordinateSpace: overlay.coordinateSpace,
          coordinateUnit: overlay.coordinateUnit,
          geometryBackprojected: overlay.geometryBackprojected,
          imageWidth: overlay.imageWidth,
          imageHeight: overlay.imageHeight,
          pageWidth: page.width,
          pageHeight: page.height,
        })
      ) {
        return null;
      }

      const imageLayout =
        contentFit === "fill"
          ? {
              width: containerWidth,
              height: containerHeight,
              offsetX: 0,
              offsetY: 0,
            }
          : getContainedImageLayout({
              containerWidth,
              containerHeight,
              imageWidth: overlay.imageWidth,
              imageHeight: overlay.imageHeight,
            });
      if (!imageLayout) return null;

      return (
        <View
          pointerEvents="box-none"
          style={[
            {
              position: "absolute",
              left: imageLayout.offsetX,
              top: imageLayout.offsetY,
              width: imageLayout.width,
              height: imageLayout.height,
              zIndex: 30,
            },
          ]}
        >
          {overlay.regions.filter(isTrustedComicOcrRegion).map((region) => {
            const rect = getComicOcrOverlayRect({
              bbox: region.bbox,
              imageWidth: overlay.imageWidth,
              imageHeight: overlay.imageHeight,
              renderedWidth: imageLayout.width,
              renderedHeight: imageLayout.height,
            });
            if (!rect) return null;
            const borderOutset = 1;
            return (
              <Pressable
                key={region.id}
                accessibilityLabel={t("content:comic.ocrRegion", {
                  text: region.text,
                })}
                accessibilityRole="button"
                className="rounded-[2px]"
                onPress={() => {
                  setActiveOcrRegion(region);
                  recordInteraction();
                }}
                style={[
                  themedStyles.ocrRegion,
                  {
                    position: "absolute",
                    left: rect.left - borderOutset,
                    top: rect.top - borderOutset,
                    width: rect.width + borderOutset * 2,
                    height: rect.height + borderOutset * 2,
                  },
                ]}
              />
            );
          })}
        </View>
      );
    },
    [recordInteraction, t, themedStyles],
  );

  useEffect(() => {
    if (!config.ocrControlsEnabled || !currentPageData || loading || error)
      return;
    const entryKey = `${ocrResourceKey}:${currentPage}:${ocrRefreshVersion}`;
    if (lastOcrRefreshRef.current === entryKey) return;
    lastOcrRefreshRef.current = entryKey;
    setOcrResponses((previous) => {
      const next = retainOcrPages(previous, currentPage);
      const copy = { ...next };
      delete copy[currentPage];
      return copy;
    });
    void loadComicOcrStatus(currentPage, true);
  }, [
    config.ocrControlsEnabled,
    currentPage,
    currentPageData,
    error,
    loadComicOcrStatus,
    ocrRefreshVersion,
    ocrResourceKey,
    loading,
  ]);

  const rememberMeasuredPageShape = useCallback(
    (assetPath: string, event: unknown) => {
      const shape = getImageLoadDimensions(event);
      if (!shape) return;
      setMeasuredPageShapes((previous) => {
        const current = previous[assetPath];
        if (current?.width === shape.width && current.height === shape.height) {
          return previous;
        }
        return { ...previous, [assetPath]: shape };
      });
    },
    [],
  );

  const scrollToPage = useCallback(
    (pageIndex: number, animated = true) => {
      const bounded = getBoundedComicPageIndex(pageIndex, pages.length);
      flatListRef.current?.scrollToIndex({ index: bounded, animated });
    },
    [pages.length],
  );

  const goToPage = useCallback(
    (nextIndex: number) => {
      const bounded = getBoundedComicPageIndex(nextIndex, pages.length);
      if (bounded === currentPageRef.current && !imageError) return;
      currentPageRef.current = bounded;
      setCurrentPage(bounded);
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
        scrollToPage(targetIndex, false);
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
      modeChangedRef.current = true;
      readerModeRef.current = nextMode;
      setReaderMode(nextMode);
      setImageError(false);
      void mobileStorageAsync
        .setItem(readerModeStorageKey, nextMode)
        .catch(() => undefined);
      recordInteraction();
      if (nextMode === "scroll") {
        expandScrollLoadedPages(currentPageRef.current);
        setTimeout(() => {
          if (isLiveReader()) scrollToPage(currentPageRef.current, false);
        }, 0);
      }
    },
    [
      expandScrollLoadedPages,
      isLiveReader,
      readerModeStorageKey,
      recordInteraction,
      scrollToPage,
    ],
  );

  const changeFitMode = useCallback(
    (nextMode: ComicFitMode) => {
      setFitMode(nextMode);
      recordInteraction();
    },
    [recordInteraction],
  );

  const handleComicImageLoadError = useCallback(
    async ({
      showPagedError = false,
      pageIndex = currentPageRef.current,
    }: { showPagedError?: boolean; pageIndex?: number } = {}) => {
      if (showPagedError) {
        setImageError(true);
      }
      trackImageLoadFailure(pageIndex);
      if (!isLiveReader() || imageProbeRef.current || !pages[pageIndex]) return;
      const controller = new AbortController();
      imageProbeRef.current = controller;
      try {
        const status = await runWithRequestDeadline(
          async (signal) => {
            const response = await authFetch(
              buildMobileContentAssetUrl(sourceId, pages[pageIndex].assetPath, {
                documentRevision,
              }),
              { signal },
            );
            await response.body?.cancel();
            return response.status;
          },
          15_000,
          controller.signal,
        );
        if (!controller.signal.aborted) await handleDocumentStatus(status);
      } catch (error) {
        if (error instanceof ApiError && !controller.signal.aborted)
          await handleDocumentStatus(error.status);
      } finally {
        if (imageProbeRef.current === controller) imageProbeRef.current = null;
      }
    },
    [
      documentRevision,
      handleDocumentStatus,
      isLiveReader,
      pages,
      sourceId,
      trackImageLoadFailure,
    ],
  );

  const retryPageImages = useCallback(() => {
    if (!isLiveReader()) return;
    void documentActions.current.retry();
    setImageError(false);
    setImageRetryKey((value) => value + 1);
    setAssetRetryKey((value) => value + 1);
    recordInteraction();
  }, [isLiveReader, recordInteraction]);

  useEffect(() => {
    if (!bundle) return;
    const controller = new AbortController();
    void runWithRequestDeadline(
      () => mobileStorageAsync.getItem(readerModeStorageKey),
      2_000,
      controller.signal,
    )
      .then((persistedMode) => {
        if (
          controller.signal.aborted ||
          modeChangedRef.current ||
          !isLiveReader()
        )
          return;
        const mode = getInitialComicReaderMode({ pages, persistedMode });
        readerModeRef.current = mode;
        setReaderMode(mode);
        if (mode === "scroll") expandScrollLoadedPages(currentPageRef.current);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [
    bundle,
    expandScrollLoadedPages,
    isLiveReader,
    pages,
    readerModeStorageKey,
  ]);

  useEffect(() => {
    if (!model.data.resume || !model.actions.canWrite()) {
      progressHydratedRef.current = false;
      return;
    }
    progressHydratedRef.current = true;
    setProgressRevisionChanged(false);
    if (resumeApplied) return;
    completedTrackedRef.current = model.data.completed === true;
    if (!dirtyProgressRef.current) {
      const index = getBoundedComicPageIndex(
        model.data.resume.pageIndex,
        pages.length,
      );
      currentPageRef.current = index;
      setCurrentPage(index);
      setScrollLoadedPageIndexes(getScrollLoadedPageWindow(index));
      if (readerModeRef.current === "scroll") {
        programmaticScrollRef.current = index;
        scrollToPage(index, false);
      }
    } else {
      scheduleProgressSave(currentPageRef.current);
    }
    setResumeApplied(true);
  }, [
    getScrollLoadedPageWindow,
    model.actions,
    model.data.completed,
    model.data.resume,
    pages.length,
    resumeApplied,
    scheduleProgressSave,
    scrollToPage,
  ]);

  const openedRef = useRef(false);
  useEffect(() => {
    if (!bundle || openedRef.current) return;
    openedRef.current = true;
    trackEvent({
      event_name: config.analyticsOpenEvent,
      module: config.analyticsModule,
      action: "open_item",
      source_type: config.sourceType,
      content_id: config.contentId,
    });
  }, [bundle, config]);

  useEffect(() => {
    trackScreenView(config.screenName, { source_id: sourceId });
  }, [config.screenName, sourceId]);

  const finalWrites = useRef({ flushActivity, flushProgress });
  finalWrites.current = { flushActivity, flushProgress };
  useEffect(() => {
    aliveRef.current = true;
    // Scope changes can be batched A -> B -> A before React commits a new tree.
    // Retire side-effect publishers synchronously, not only during unmount.
    const unsubscribeScope = getMobileClientCache().subscribe((change) => {
      if (change.kind !== "scope") return;
      aliveRef.current = false;
      imageProbeRef.current?.abort();
      ocrStatusRequestsRef.current.clear();
      ocrScanRequestsRef.current.clear();
      for (const controller of ocrControllersRef.current.values())
        controller.abort();
      ocrControllersRef.current.clear();
    });
    activityTimerRef.current = setInterval(() => {
      void finalWrites.current.flushActivity();
    }, ACTIVITY_FLUSH_INTERVAL_MS);

    const subscription = AppState.addEventListener("change", (state) => {
      if (state.match(/inactive|background/)) {
        for (const controller of ocrControllersRef.current.values())
          controller.abort();
        ocrControllersRef.current.clear();
        setOcrLoadingPages(new Set());
        setOcrScanningPages(new Set());
        void finalWrites.current.flushProgress(currentPageRef.current);
        void finalWrites.current.flushActivity();
      }
    });

    return () => {
      if (progressTimerRef.current) {
        clearTimeout(progressTimerRef.current);
        progressTimerRef.current = null;
      }
      if (activityTimerRef.current) {
        clearInterval(activityTimerRef.current);
        activityTimerRef.current = null;
      }
      subscription.remove();
      unsubscribeScope();
      void finalWrites.current.flushProgress(currentPageRef.current);
      void finalWrites.current.flushActivity();
      aliveRef.current = false;
      imageProbeRef.current?.abort();
      ocrStatusRequestsRef.current.clear();
      ocrScanRequestsRef.current.clear();
    };
  }, []);

  useEffect(() => {
    if (!currentPageData) return;
    const controller = new AbortController();
    const adjacentPages = getAdjacentComicPageIndexes(currentPage, pageCount)
      .filter((index) => index !== currentPage)
      .map((index) => pages[index])
      .filter((page): page is ComicPage => Boolean(page));
    adjacentPages.forEach((page) => {
      const source = buildCachedPageImageSource(
        appendComicAssetRetryParam(
          buildMobileContentAssetUrl(sourceId, page.assetPath, {
            documentRevision,
          }),
          assetRetryKey,
        ),
        imageAuthToken,
      );
      if (source?.uri) {
        void prefetchMobilePageImage(source.uri, controller.signal);
      }
    });
    return () => {
      controller.abort();
    };
  }, [
    assetRetryKey,
    currentPage,
    currentPageData,
    documentRevision,
    imageAuthToken,
    isLiveReader,
    pageCount,
    pages,
    sourceId,
  ]);

  const goToRelativePage = useCallback(
    (pageDelta: number) => {
      goToPage(currentPageRef.current + pageDelta);
    },
    [goToPage],
  );

  const pageSwipeGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(!isZoomed && pageCount > 1)
        .maxPointers(1)
        .activeOffsetX([
          -PAGE_SWIPE_ACTIVATION_DISTANCE,
          PAGE_SWIPE_ACTIVATION_DISTANCE,
        ])
        .failOffsetY([
          -PAGE_SWIPE_ACTIVATION_DISTANCE,
          PAGE_SWIPE_ACTIVATION_DISTANCE,
        ])
        .onStart(() => {
          cancelAnimation(pageSwipeX);
          pageSwipeCommitted.value = false;
        })
        .onUpdate((event) => {
          if (pageSwipeCommitted.value) return;
          pageSwipeX.value = Math.max(
            -PAGE_SWIPE_VISUAL_LIMIT,
            Math.min(PAGE_SWIPE_VISUAL_LIMIT, event.translationX * 0.65),
          );
        })
        .onEnd((event) => {
          const horizontalDistance = Math.abs(event.translationX);
          const qualifies =
            horizontalDistance > Math.abs(event.translationY) &&
            (horizontalDistance >= PAGE_SWIPE_NAVIGATION_DISTANCE ||
              Math.abs(event.velocityX) >= PAGE_SWIPE_NAVIGATION_VELOCITY);
          const releaseX =
            horizontalDistance >= PAGE_SWIPE_NAVIGATION_DISTANCE
              ? event.translationX
              : event.velocityX;
          const pageDelta = releaseX < 0 ? 1 : -1;
          const canNavigate =
            pageDelta > 0 ? currentPage < pageCount - 1 : currentPage > 0;

          if (qualifies && canNavigate) {
            pageSwipeCommitted.value = true;
            pageSwipeX.value = withTiming(
              pageDelta > 0 ? -canvasWidth : canvasWidth,
              { duration: PAGE_SWIPE_COMMIT_DURATION_MS },
              (finished) => {
                if (finished) {
                  scheduleOnRN(goToRelativePage, pageDelta);
                  return;
                }
                pageSwipeCommitted.value = false;
                pageSwipeX.value = withSpring(0);
              },
            );
            return;
          }

          pageSwipeX.value = withSpring(0);
        })
        .onFinalize(() => {
          if (!pageSwipeCommitted.value && pageSwipeX.value !== 0) {
            pageSwipeX.value = withSpring(0);
          }
        }),
    [
      canvasWidth,
      currentPage,
      goToRelativePage,
      isZoomed,
      pageCount,
      pageSwipeCommitted,
      pageSwipeX,
    ],
  );

  const pagedGesture = useMemo(
    () => Gesture.Simultaneous(zoomGesture, pageSwipeGesture),
    [pageSwipeGesture, zoomGesture],
  );

  const pageSwipeStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: pageSwipeX.value }],
  }));

  const scrollLayouts = useMemo(() => {
    let offset = 0;
    return pages.map((page) => {
      const length = getPageDisplayHeight(
        page,
        canvasWidth,
        measuredPageShapes[page.assetPath],
      );
      const layout = { length, offset };
      offset += length;
      return layout;
    });
  }, [canvasWidth, measuredPageShapes, pages]);

  const renderPagedContent = () => {
    if (!currentPageData || !currentImageSource) return null;
    const pageImageHeight = getPageDisplayHeight(
      currentPageData,
      canvasWidth,
      measuredPageShapes[currentPageData.assetPath],
    );
    const fitWidthHeight = Math.max(120, pageImageHeight);

    if (imageError) {
      return (
        <View
          className="items-center justify-center rounded-3xl border border-border-default bg-surface-raised p-6"
          style={nativeWindFallbacks.borderDefault}
        >
          <Text className="text-text-primary text-base font-bold">
            {t("content:comic.pageLoadFailed")}
          </Text>
          <Text className="text-text-muted mt-1 text-xs">{pageLabel}</Text>
          <TouchableOpacity
            className="mt-4 flex-row items-center rounded-full bg-action-primary-bg px-4 py-2"
            onPress={retryPageImages}
          >
            <RotateCcw size={15} color={colors.text.inverse} />
            <Text className="text-text-inverse ml-1.5 text-sm font-semibold">
              {t("content:comic.retryPage")}
            </Text>
          </TouchableOpacity>
        </View>
      );
    }

    const renderImageLoadingOverlay = () =>
      currentPageImageReady ? null : (
        <View
          pointerEvents="none"
          className="absolute inset-0 items-center justify-center px-6"
          style={themedStyles.pageLoadingBackdrop}
          testID="visual-page-loading-backdrop"
        >
          <View
            className="items-center rounded-3xl border border-border-default px-6 py-5"
            style={[
              nativeWindFallbacks.borderDefault,
              themedStyles.pageLoadingCard,
            ]}
            testID="visual-page-loading-card"
          >
            <ActivityIndicator size="small" color={colors.text.inverse} />
            <Text
              className="mt-4 text-center text-sm font-bold"
              style={themedStyles.pageLoadingTitle}
            >
              {t("content:comic.loadingPage")}
            </Text>
            <Text
              className="mt-1 text-center text-[11px] font-semibold uppercase"
              style={themedStyles.pageLoadingMeta}
            >
              {pageLabel}
            </Text>
          </View>
        </View>
      );

    if (fitMode === "width") {
      return (
        <GestureDetector gesture={scrollNativeGesture}>
          <ScrollView
            className="w-full"
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{
              alignItems: "center",
              paddingVertical: 12,
            }}
          >
            <View style={{ width: pageContentWidth, height: fitWidthHeight }}>
              <Pressable
                accessibilityLabel={t("content:comic.showPageTypeControls", {
                  pageType: pageTypeLabel,
                })}
                onPress={toggleControlsFromBlankArea}
                style={themedStyles.readerTapLayer}
              />
              <CachedPageImage
                key={`${currentPageData.assetPath}:${imageRetryKey}:width`}
                source={currentImageSource}
                testID="visual-page-image"
                style={[
                  StyleSheet.absoluteFill,
                  { opacity: currentPageImageReady ? 1 : 0 },
                ]}
                contentFit="contain"
                transition={150}
                onLoad={(event) => {
                  rememberMeasuredPageShape(currentPageData.assetPath, event);
                  setCurrentPageImageReady(true);
                }}
                onError={() => {
                  void handleComicImageLoadError({ showPagedError: true });
                }}
              />
              {renderImageLoadingOverlay()}
              {renderComicOcrOverlay({
                page: currentPageData,
                overlay: currentOcrOverlay,
                containerWidth: pageContentWidth,
                containerHeight: fitWidthHeight,
                contentFit: "contain",
              })}
            </View>
          </ScrollView>
        </GestureDetector>
      );
    }

    return (
      <View style={{ width: pageContentWidth, height: fitPageHeight }}>
        <Pressable
          accessibilityLabel={t("content:comic.showPageTypeControls", {
            pageType: pageTypeLabel,
          })}
          onPress={toggleControlsFromBlankArea}
          style={themedStyles.readerTapLayer}
        />
        <CachedPageImage
          key={`${currentPageData.assetPath}:${imageRetryKey}:page`}
          source={currentImageSource}
          testID="visual-page-image"
          style={[
            StyleSheet.absoluteFill,
            { opacity: currentPageImageReady ? 1 : 0 },
          ]}
          contentFit="contain"
          transition={150}
          onLoad={(event) => {
            rememberMeasuredPageShape(currentPageData.assetPath, event);
            setCurrentPageImageReady(true);
          }}
          onError={() => {
            void handleComicImageLoadError({ showPagedError: true });
          }}
        />
        {renderImageLoadingOverlay()}
        {renderComicOcrOverlay({
          page: currentPageData,
          overlay: currentOcrOverlay,
          containerWidth: pageContentWidth,
          containerHeight: fitPageHeight,
          contentFit: "contain",
        })}
      </View>
    );
  };

  return (
    <View
      className="flex-1"
      style={[surfaces.page, themedStyles.fullscreenRoot]}
      testID="visual-page-reader-root"
    >
      {controlsVisible ? (
        <View
          className="absolute left-0 right-0 z-50 flex-row items-center justify-between gap-3 border-b border-border-default bg-surface-canvas px-3 pb-2"
          style={[
            nativeWindFallbacks.borderBottomDefault,
            { paddingTop: Math.max(10, insets.top + 8), top: 0 },
          ]}
        >
          <TouchableOpacity
            className="flex-row items-center rounded-full border border-border-default bg-surface-card px-3 py-1.5"
            style={nativeWindFallbacks.borderDefault}
            onPress={() => router.back()}
          >
            <BackChevronIcon size={16} color={colors.text.secondary} />
            <Text className="text-text-secondary ms-1 text-xs font-bold uppercase">
              {t("common:actions.back")}
            </Text>
          </TouchableOpacity>

          <View className="min-w-0 flex-1 items-center">
            <Text
              className="text-text-primary text-sm font-bold"
              numberOfLines={1}
            >
              {bundle?.title || t(config.fallbackTitleKey)}
            </Text>
            <Text className="text-text-muted text-[11px] font-semibold uppercase">
              {loading ? t("content:comic.readerLoading") : pageLabel}
            </Text>
          </View>

          <TouchableOpacity
            className="rounded-full border border-border-default bg-surface-card px-3 py-1.5"
            style={nativeWindFallbacks.borderDefault}
            onPress={() =>
              changeReaderMode(readerMode === "scroll" ? "paged" : "scroll")
            }
          >
            <Text className="text-text-secondary text-[11px] font-bold uppercase">
              {t(
                readerMode === "scroll"
                  ? "content:comic.scroll"
                  : "content:pdf.page",
              )}
            </Text>
          </TouchableOpacity>
        </View>
      ) : null}

      {bundle &&
      (model.data.savedPreview ||
        !model.data.resume ||
        progressRevisionChanged ||
        model.data.revisionChanged) ? (
        <View
          style={themedStyles.cacheBanner}
          testID="visual-reader-cache-status"
        >
          <Text
            style={themedStyles.cacheBannerText}
            accessibilityLiveRegion="polite"
          >
            {t(
              progressRevisionChanged || model.data.revisionChanged
                ? config.sourceType === "comic"
                  ? "content:comic.documentChanged"
                  : "content:pdf.progressRevisionChanged"
                : !model.data.resume
                  ? config.sourceType === "comic"
                    ? "content:comic.resumePendingPreview"
                    : "content:pdf.resumePendingPreview"
                  : "content:pdf.cachedPreview",
            )}
          </Text>
          <TouchableOpacity
            accessibilityRole="button"
            onPress={() => void model.actions.retry()}
            testID="visual-reader-retry"
          >
            <Text style={themedStyles.cacheRetryText}>
              {t("common:actions.retry")}
            </Text>
          </TouchableOpacity>
        </View>
      ) : null}
      <View className="relative min-h-0 flex-1">
        <View
          className="min-h-0 flex-1 overflow-hidden"
          style={[
            themedStyles.canvas,
            themedStyles.fullscreenCanvas,
            isPagedImageLoading ? themedStyles.pagedLoadingCanvas : null,
            { alignSelf: "center", width: canvasWidth },
          ]}
          onLayout={(event) => setCanvasHeight(event.nativeEvent.layout.height)}
          testID="visual-page-reader-canvas"
        >
          {loading ? (
            <View className="flex-1 items-center justify-center p-6">
              <ActivityIndicator size="small" color={colors.text.primary} />
              <View
                className="mt-5 h-56 w-36 rounded-2xl"
                style={themedStyles.pagePlaceholder}
              />
              <Text className="text-text-muted mt-4 text-xs">
                {t(config.loadingLabelKey)}
              </Text>
            </View>
          ) : error ? (
            <View className="flex-1 items-center justify-center px-6">
              <Text className="text-text-primary text-lg font-bold">
                {t(config.openErrorTitleKey)}
              </Text>
              <Text
                accessibilityLiveRegion="polite"
                accessibilityRole="alert"
                className="text-text-muted mt-2 text-center text-sm leading-6"
              >
                {formatMessage(error)}
              </Text>
              <View className="mt-5 flex-row gap-3">
                <TouchableOpacity
                  accessibilityRole="button"
                  className="rounded-full bg-action-primary-bg px-4 py-2"
                  onPress={() => void model.actions.retry()}
                >
                  <Text className="text-text-inverse text-sm font-semibold">
                    {t("common:actions.retry")}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  accessibilityRole="button"
                  className="rounded-full border border-border-default bg-surface-card px-4 py-2"
                  style={nativeWindFallbacks.borderDefault}
                  onPress={() =>
                    router.replace(config.libraryFallbackPath as never)
                  }
                >
                  <Text className="text-text-primary text-sm font-semibold">
                    {t(config.libraryFallbackLabelKey)}
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          ) : pageCount === 0 || !currentPageData ? (
            <View className="flex-1 items-center justify-center px-6">
              <Text className="text-text-primary text-lg font-bold">
                {t(config.unreadableTitleKey)}
              </Text>
              <Text className="text-text-muted mt-2 text-center text-sm leading-6">
                {t(config.unreadableDescriptionKey)}
              </Text>
            </View>
          ) : readerMode === "scroll" ? (
            <GestureDetector gesture={zoomGesture}>
              <Animated.View
                style={[themedStyles.zoomContainer, zoomAnimatedStyle]}
              >
                <GestureDetector gesture={scrollNativeGesture}>
                  <FlatList
                    ref={flatListRef}
                    data={pages}
                    keyExtractor={(page) => page.assetPath}
                    renderItem={({ item, index }) => (
                      <ScrollComicPage
                        page={item}
                        pageCount={pageCount}
                        width={canvasWidth}
                        sourceId={sourceId}
                        documentRevision={documentRevision}
                        imageAuthToken={imageAuthToken}
                        assetRetryKey={assetRetryKey}
                        isLoaded={scrollLoadedPageIndexes.has(index)}
                        measuredShape={measuredPageShapes[item.assetPath]}
                        ocrOverlay={mapContentOcrResultToComicOverlay(
                          ocrResponses[item.index]?.result,
                        )}
                        renderOcrOverlay={renderComicOcrOverlay}
                        onBlankPress={toggleControlsFromBlankArea}
                        onImageLoad={rememberMeasuredPageShape}
                        onRetryImage={retryPageImages}
                        onImageError={(pageIndex) => {
                          void handleComicImageLoadError({ pageIndex });
                        }}
                      />
                    )}
                    initialScrollIndex={currentPage}
                    getItemLayout={(_data, index) => ({
                      index,
                      length: scrollLayouts[index]?.length || canvasWidth,
                      offset: scrollLayouts[index]?.offset || 0,
                    })}
                    onScrollToIndexFailed={(info) => {
                      flatListRef.current?.scrollToOffset({
                        offset:
                          scrollLayouts[info.index]?.offset ||
                          info.averageItemLength * info.index,
                        animated: false,
                      });
                    }}
                    onScrollBeginDrag={() => {
                      programmaticScrollRef.current = null;
                      recordInteraction();
                    }}
                    onViewableItemsChanged={({ viewableItems }) => {
                      const first = [...viewableItems]
                        .filter((entry) => typeof entry.index === "number")
                        .sort((a, b) => Number(a.index) - Number(b.index))[0];
                      if (typeof first?.index !== "number") return;
                      const nextPage = getBoundedComicPageIndex(
                        first.index,
                        pageCount,
                      );
                      if (programmaticScrollRef.current !== null) {
                        if (nextPage !== programmaticScrollRef.current) return;
                        programmaticScrollRef.current = null;
                      }
                      if (nextPage === currentPageRef.current) return;
                      currentPageRef.current = nextPage;
                      setCurrentPage(nextPage);
                      expandScrollLoadedPages(nextPage);
                      recordInteraction();
                      scheduleProgressSave(nextPage);
                    }}
                    viewabilityConfig={{ itemVisiblePercentThreshold: 55 }}
                    showsVerticalScrollIndicator={false}
                    removeClippedSubviews
                    windowSize={7}
                  />
                </GestureDetector>
              </Animated.View>
            </GestureDetector>
          ) : (
            <GestureDetector gesture={pagedGesture}>
              <Animated.View
                testID="comic-page-swipe-surface"
                className="relative flex-1"
                collapsable={false}
                style={pageSwipeStyle}
              >
                <Animated.View
                  style={[themedStyles.pagedZoomContent, zoomAnimatedStyle]}
                >
                  {renderPagedContent()}
                </Animated.View>
              </Animated.View>
            </GestureDetector>
          )}
        </View>

        {activeOcrRegion ? (
          <ComicOcrTextPanel
            region={activeOcrRegion}
            studyWordSet={studyWordSet}
            onClose={() => setActiveOcrRegion(null)}
            onTokenPress={handleComicOcrTokenPress}
          />
        ) : null}

        {controlsVisible && !loading && !error && pageCount > 0 ? (
          <View
            className="absolute left-5 right-5 flex-row items-end justify-between"
            style={{ bottom: Math.max(20, insets.bottom + 12) }}
            testID="comic-reader-bottom-controls"
          >
            <TouchableOpacity
              accessibilityLabel={t("content:comic.previousPage")}
              className="h-10 w-10 items-center justify-center rounded-full border border-border-subtle"
              style={[
                themedStyles.readerBadgeSurface,
                nativeWindFallbacks.borderSubtle,
              ]}
              disabled={currentPage <= 0}
              onPress={() => goToPage(currentPage - 1)}
              testID="comic-reader-previous-page"
            >
              <ChevronLeft size={20} color={colors.text.primary} />
            </TouchableOpacity>

            <View className="items-center">
              {readerMode === "paged" ? (
                <>
                  <View
                    className="mb-2 flex-row rounded-full border border-border-subtle p-1"
                    style={[
                      themedStyles.readerBadgeSurface,
                      nativeWindFallbacks.borderSubtle,
                    ]}
                  >
                    <SegmentButton
                      label={t("content:comic.fitPage")}
                      selected={fitMode === "page"}
                      onPress={() => changeFitMode("page")}
                    />
                    <SegmentButton
                      label={t("content:comic.fitWidth")}
                      selected={fitMode === "width"}
                      onPress={() => changeFitMode("width")}
                    />
                  </View>
                  {config.ocrControlsEnabled ? (
                    <TouchableOpacity
                      accessibilityLabel={t("content:comic.scanPage", {
                        pageType: pageTypeLabel,
                      })}
                      className="mb-2 flex-row items-center rounded-full border border-border-subtle px-3 py-2"
                      style={[
                        themedStyles.readerBadgeSurface,
                        nativeWindFallbacks.borderSubtle,
                        isCurrentOcrLoading || isCurrentOcrScanning
                          ? themedStyles.readerBadgeDisabled
                          : null,
                      ]}
                      disabled={isCurrentOcrLoading || isCurrentOcrScanning}
                      onPress={handleComicOcrControlPress}
                    >
                      {isCurrentOcrLoading || isCurrentOcrScanning ? (
                        <ActivityIndicator
                          size="small"
                          color={colors.text.secondary}
                        />
                      ) : (
                        <ScanText size={14} color={colors.text.secondary} />
                      )}
                      <Text className="text-text-secondary ml-1.5 text-[11px] font-bold uppercase">
                        {currentOcrControlLabel}
                      </Text>
                    </TouchableOpacity>
                  ) : null}
                </>
              ) : null}
              <PageProgressPill
                label={pageLabel}
                pageTypeLabel={pageTypeLabel}
                percent={progressPercent}
                onSeekRatio={jumpToProgressRatio}
              />
              {progressRevisionChanged || saveWarningCount >= 2 ? (
                <Text className="text-text-muted mt-1 text-[10px]">
                  {t(
                    progressRevisionChanged
                      ? "content:pdf.progressRevisionChanged"
                      : "content:pdf.progressSaveFailed",
                  )}
                </Text>
              ) : null}
            </View>

            <TouchableOpacity
              accessibilityLabel={t("content:comic.nextPage")}
              className="h-10 w-10 items-center justify-center rounded-full border border-border-subtle"
              style={[
                themedStyles.readerBadgeSurface,
                nativeWindFallbacks.borderSubtle,
              ]}
              disabled={currentPage >= pageCount - 1}
              onPress={() => goToPage(currentPage + 1)}
              testID="comic-reader-next-page"
            >
              <ChevronRight size={20} color={colors.text.primary} />
            </TouchableOpacity>
          </View>
        ) : null}
      </View>

      <DictionaryModal
        visible={!!selectedWord}
        onClose={closeInspector}
        inspectorData={inspectorData}
        contextExplanation={contextExplanation}
        explanationStore={explanationStore}
        isInspecting={isInspecting}
        onRetryDictionary={retryDictionary}
        isExplaining={isExplaining}
        selectedWord={selectedWord}
        explainStyle={explainStyle}
        generatedImage={generatedImage}
        isGeneratingImage={isGeneratingImage}
        imagePrompt={imagePrompt}
        onExplainStyle={changeExplainStyle}
        onGenerateImage={generateImage}
        onMarkAsKnown={markDictionaryTermKnown}
        onAddToReview={addToReview}
        onPlayAudio={playDictionaryAudio}
        onLookupInteraction={recordLookupInteraction}
        onLookupTerm={(term, origin) =>
          openVisualLookup(
            term,
            currentSentenceContext || term,
            term,
            activeOcrRegion?.id,
            origin,
          )
        }
        onUserActivity={recordInteraction}
        currentSentenceContext={currentSentenceContext}
        lookupSourceMeta={{ sourceType: config.sourceType, sourceId }}
        contextualLookupSessionKey={contextualLookupSession?.key}
        conversation={contextualLookupSession ? conversation : undefined}
      />
    </View>
  );
}

const getVisualPageReaderConfig = (
  itemId: string,
  kind: VisualPageReaderKind,
): VisualPageReaderConfig => {
  if (kind === "pdf") {
    return {
      contentId: itemId,
      sourceType: "pdf",
      sourceId: getPdfSourceId(itemId),
      readerModeStorageKey: getPdfReaderModeStorageKey(itemId),
      fallbackTitleKey: "content:pdf.title",
      loadingLabelKey: "content:pdf.loading",
      openErrorTitleKey: "content:pdf.couldNotOpenTitle",
      openErrorFallbackKey: "content:pdf.openFailed",
      unreadableTitleKey: "content:pdf.unreadableTitle",
      unreadableDescriptionKey: "content:pdf.unreadableMessage",
      pageTypeLabelKey: "content:pdf.title",
      libraryFallbackPath: mobileRoutes.tabSources(),
      libraryFallbackLabelKey: "content:pdf.backToSources",
      screenName: "pdf_reader",
      analyticsModule: "pdf",
      analyticsOpenEvent: "pdf_open_document",
      analyticsCompleteEvent: "pdf_complete_document",
      analyticsImageFailureEvent: "pdf_page_image_load_failure",
      analyticsOcrScanEvent: "pdf_scan_ocr_page",
      ocrControlsEnabled: false,
      getOcrStatus: getPdfOcrStatus,
      scanOcrPage: scanPdfOcrPage,
      buildProgressRequest: buildPdfProgressRequest,
    };
  }

  return {
    contentId: itemId,
    sourceType: "comic",
    sourceId: getComicSourceId(itemId),
    readerModeStorageKey: getComicReaderModeStorageKey(itemId),
    fallbackTitleKey: "content:comic.visualReading",
    loadingLabelKey: "content:comic.loading",
    openErrorTitleKey: "content:comic.couldNotOpenTitle",
    openErrorFallbackKey: "content:comic.openFailed",
    unreadableTitleKey: "content:comic.unreadableArchive",
    unreadableDescriptionKey: "content:comic.unreadableArchiveMessage",
    pageTypeLabelKey: "content:comic.pageType",
    libraryFallbackPath: mobileRoutes.visualReadingLibrary(),
    libraryFallbackLabelKey: "content:comic.backToVisualReading",
    screenName: "visual_reading_reader",
    analyticsModule: "visual_reading",
    analyticsOpenEvent: "visual_reading_open_comic",
    analyticsCompleteEvent: "visual_reading_complete_comic",
    analyticsImageFailureEvent: "visual_reading_page_image_load_failure",
    analyticsOcrScanEvent: "visual_reading_scan_comic_ocr_page",
    ocrControlsEnabled: true,
    getOcrStatus: getComicOcrStatus,
    scanOcrPage: scanComicOcrPage,
    buildProgressRequest: buildComicProgressRequest,
  };
};

export function PdfReaderScreen({ itemId }: { itemId: string }) {
  const config = useMemo(
    () => getVisualPageReaderConfig(itemId, "pdf"),
    [itemId],
  );
  const model = useMobilePdfReadModel(config.sourceId);
  return (
    <VisualPageReaderScreen
      key={model.data.identity}
      config={config}
      model={model}
    />
  );
}

export default function ComicReaderScreen({ itemId }: { itemId: string }) {
  const config = useMemo(
    () => getVisualPageReaderConfig(itemId, "comic"),
    [itemId],
  );
  const model = useMobileComicReadModel(config.sourceId);
  return (
    <VisualPageReaderScreen
      key={model.data.identity}
      config={config}
      model={model}
    />
  );
}
