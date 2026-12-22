import { playMobileHaptic } from "../../lib/mobileHaptics";
import { CachedPageImage } from "../../components/CachedPageImage";
import { prefetchMobilePageImage } from "../../lib/prefetchMobilePageImage";
import SegmentedControl from "@expo/ui/community/segmented-control";
import { useRouter } from "expo-router";
import { ChevronLeft, ChevronRight, X } from "lucide-react-native";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ActivityIndicator,
  AppState,
  FlatList,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  StatusBar as NativeStatusBar,
  Text,
  TouchableOpacity,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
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
  getSafeSidePadding,
  useBoundedViewport,
  useMobileWindowFrame,
  useMobileWindowInsets,
  useToolbarScrollsToTop,
} from "../../lib/mobileWindowInsets";
import {
  ApiError,
  authFetch,
  authService,
  contentProgressApi,
  lexicalMasteryApi,
  runWithRequestDeadline,
  usageFailureFromPayload,
} from "@noquitlingo/api";
import { message as describeMessage, type MessageKey } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  useActiveLearning,
  useLearningAttempt,
} from "../../telemetry/useActiveLearning";

import { useReaderChrome } from "@noquitlingo/shared/reader-chrome";
import {
  ContentActivityBuffer,
  getVisualReaderNotice,
  useOcrReadRefresh,
  type LookupOrigin,
} from "@noquitlingo/shared";
import {
  isOriginalImageDeliveryCandidate,
  retainOcrPages,
  waitForOcrPoll,
} from "@noquitlingo/shared/client-cache";
import {
  comicActivity,
  createVisualTextRegionActivityContribution,
  pdfActivity,
} from "@noquitlingo/shared/current-activity";

import { DictionaryModal } from "../../components/DictionaryModal";
import { CompactHeaderButton } from "../../components/ui/CompactHeaderButton";
import { HeaderBackButton } from "../../components/ui/HeaderBackButton";
import { ReadFailureRow } from "../../components/ui/ReadFailureRow";
import { RetryIconButton } from "../../components/ui/RetryIconButton";
import { ToolsToggleButton } from "../../components/ui/ToolsToggleButton";
import { useWordExplainer } from "../../hooks/useWordExplainer";
import { lexicalFields, materialLanguage } from "@noquitlingo/language-core";
import { mobileStorageAsync } from "../../lib/mmkvStorage";
import {
  getMobileClientCache,
  getMobilePageImageCache,
} from "../../lib/mobileClientCache";
import { mobileWifiSignal } from "../../lib/queryLifecycle";
import { mobilePdfPageResource } from "../pdf-webview/mobilePdfPages";
import { schedulePdfPageCache } from "@noquitlingo/shared/pdf-reader";
import { getLocalDataRuntime } from "@noquitlingo/shared/pdf-annotations";
import {
  useMobileComicReadModel,
  useMobilePdfReadModel,
  type MobileVisualReadModel,
} from "./useMobileVisualReadModel";
import { useEffectiveHighlightSets } from "../../lib/activeWordbookSnapshot";
import { mobileRoutes } from "../../navigation/routes";
import { radiusTokens, rgbaToken, spacingTokens } from "../../styles/tokens";
import { BackChevronIcon } from "../../components/ui/DirectionalIcons";
import { trackEvent, trackScreenView } from "../../utils/analyticsTracker";
import { getMobileActionFailureFeedback } from "../../utils/mobileActionFailure";
import { AndroidComicReaderSegments } from "./AndroidComicReaderSegments";
import {
  appendComicAssetRetryParam,
  buildCachedPageImageSource,
  buildMobileContentAssetUrl,
} from "./comicAssetUrl";
import {
  getComicOcrStatus,
  getPdfOcrStatus,
  type ContentOcrResponse,
} from "./comicApi";
import {
  getAdjacentComicPageIndexes,
  getComicPagePosition,
  getBoundedComicPageIndex,
  getComicPageAspectRatio,
  getComicPageIndexFromProgressRatio,
  getComicOcrOverlayRect,
  getComicPageIndexesToLoad,
  getComicReaderModeStorageKey,
  getComicSourceId,
  getPdfReaderModeStorageKey,
  getPdfSourceId,
  getInitialComicReaderMode,
  isComicOcrGeometryInteractive,
  mapContentOcrResultToComicOverlay,
  normalizeComicOcrDisplayText,
  normalizeComicPages,
  type ComicFitMode,
  type ComicOcrOverlayRegion,
  type ComicOcrOverlayResult,
  type ComicPageMeasuredShape,
  type ComicReaderMode,
} from "./comicReaderState";
import { useComicImageAuthToken } from "./useComicImageAuthToken";
import { useComicZoomGesture } from "./useComicZoomGesture";
import { PageProgressChoice } from "./PageProgressChoice";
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
  unreadableTitleKey: MessageKey;
  unreadableDescriptionKey: MessageKey;
  pageTypeLabelKey: MessageKey;
  libraryFallbackPath: string;
  screenName: string;
  analyticsModule: string;
  analyticsOpenEvent: string;
  analyticsCompleteEvent: string;
  analyticsImageFailureEvent: string;
  ocrEnabled: boolean;
  getOcrStatus: typeof getComicOcrStatus;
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
  canvasStatus: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  canvasTitle: {
    color: colors.text.primary,
    fontSize: 18,
    fontWeight: "700",
    textAlign: "center",
  },
  canvasMessage: {
    color: colors.text.secondary,
    fontSize: 14,
    lineHeight: 22,
    marginTop: 8,
    textAlign: "center",
  },
  statusBack: {
    position: "absolute",
    zIndex: 50,
  },
  canvas: {
    backgroundColor: colors.surface.canvas,
  },
  readerHeader: { zIndex: 50 },
  readerHeaderSurface: {
    backgroundColor: colors.surface.canvas,
    paddingBottom: 2,
  },
  readerFloatingButton: {
    backgroundColor: rgbaToken(colors.surface.cardRgb, 0.94),
    borderRadius: 22,
    borderColor: colors.border.default,
    borderWidth: StyleSheet.hairlineWidth,
  },
  readerToolsBackdrop: { ...StyleSheet.absoluteFill, zIndex: 49 },
  readerToolsPanel: {
    alignSelf: "flex-end",
    width: "100%",
    maxWidth: 240,
    marginTop: 8,
    gap: 6,
    padding: 6,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border.default,
    backgroundColor: colors.surface.card,
  },
  androidReaderToolsPanel: {
    ...shadows.float,
    width: "92%",
    maxWidth: 224,
    marginEnd: spacingTokens.md,
    gap: 0,
    paddingHorizontal: spacingTokens.sm,
    paddingVertical: spacingTokens.xs,
    borderRadius: radiusTokens.xl,
  },
  readerSegmentedControl: {
    width: "100%",
  },
  readerTapLayer: {
    ...StyleSheet.absoluteFill,
    zIndex: 5,
  },
  pagePlaceholder: {
    backgroundColor: colors.surface.raised,
  },
  pageLoadingBackdrop: {
    backgroundColor: colors.surface.canvas,
  },
  pageLoadingCard: {
    backgroundColor: colors.surface.card,
    borderColor: colors.border.default,
  },
  pageLoadingTitle: {
    color: colors.text.primary,
  },
  pageLoadingMeta: {
    color: colors.text.secondary,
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

function ReaderSegmentedControl<T extends string>({
  value,
  options,
  onValueChange,
  testID,
}: {
  value: T;
  options: { label: string; value: T }[];
  onValueChange: (value: T) => void;
  testID: string;
}) {
  const { colorScheme } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);

  return (
    <SegmentedControl
      appearance={colorScheme}
      onChange={({ nativeEvent }) => {
        const option = options[nativeEvent.selectedSegmentIndex];
        if (option) onValueChange(option.value);
      }}
      selectedIndex={options.findIndex((option) => option.value === value)}
      style={themedStyles.readerSegmentedControl}
      testID={testID}
      values={options.map((option) => option.label)}
    />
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
  imageDeliveryUrls,
  imageAuthToken,
  assetRetryKey,
  isLoaded,
  cacheOnly,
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
  imageDeliveryUrls?: unknown;
  imageAuthToken: string | null;
  assetRetryKey: number;
  isLoaded: boolean;
  cacheOnly: boolean;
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
      imageDeliveryUrls,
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
          key={cacheOnly ? "preview" : "page"}
          cacheOnly={cacheOnly}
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
              <View style={{ marginTop: 8 }}>
                <RetryIconButton
                  accessibilityLabel={t("content:comic.retryPage")}
                  onPress={onRetryImage}
                />
              </View>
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
  const localInsets = useSafeAreaInsets();
  const windowInsets = useMobileWindowInsets();
  const safeCanvas = Platform.OS === "ios";
  const insets = safeCanvas ? windowInsets : localInsets;
  const scrollsToTop = useToolbarScrollsToTop();
  const { width: viewportWidth, height: viewportHeight } =
    useMobileWindowFrame();
  const { accessToken: imageAuthToken } = useComicImageAuthToken();
  const sourceId = config.sourceId;
  const readerModeStorageKey = config.readerModeStorageKey;
  const bundle = model.data.manifest;
  const { contentLanguage, learningLanguage } = materialLanguage(
    bundle?.metadata,
  );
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
    contextualLookupSession,
    aiConversation,
    openLookup,
    closeInspector,
    changeExplainStyle,
    recordLookupInteraction,
    addToReview,
    learningLanguage: lookupLanguage,
  } = useWordExplainer({
    contentLanguage,
    contentRevision: bundle?.metadata?.document_revision ?? undefined,
  });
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
  const error = !bundle && model.data.error;
  const [resumeApplied, setResumeApplied] = useState(false);
  const userPositioned = useRef(false);
  const [imageError, setImageError] = useState(false);
  const [currentPageImageReady, setCurrentPageImageReady] = useState(false);
  const recordActiveLearning = useActiveLearning(
    currentPageImageReady && !loading && !error && !imageError,
    sourceId,
  );
  const [imageRetryKey, setImageRetryKey] = useState(0);
  const [assetRetryKey, setAssetRetryKey] = useState(0);
  const [progressRevisionChanged, setProgressRevisionChanged] = useState(false);
  const readerNotice = bundle
    ? getVisualReaderNotice({
        sourceType: config.sourceType,
        localSaveFailed: model.data.localSaveFailed,
        resumeReady: Boolean(model.data.resume),
        revisionChanged: progressRevisionChanged || model.data.revisionChanged,
        refreshFailed: Boolean(model.data.error),
        progressFailed: Boolean(model.data.progressError),
      })
    : null;
  const [measuredPageShapes, setMeasuredPageShapes] = useState<
    Record<string, ComicMeasuredPageDimensions>
  >({});
  const [ocrResponses, setOcrResponses] = useState<
    Record<number, ContentOcrResponse>
  >({});
  const [ocrLoadingPages, setOcrLoadingPages] = useState<Set<number>>(
    new Set(),
  );
  const [activeOcrRegion, setActiveOcrRegion] =
    useState<ComicOcrOverlayRegion | null>(null);
  const highlightState = useEffectiveHighlightSets(learningLanguage);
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
  const [measuredHeight, setMeasuredHeight] = useState(0);
  const [controlsVisible, setControlsVisible] = useState(false);
  const [showReaderTools, setShowReaderTools] = useState(false);
  const isAndroidComicReader =
    config.sourceType === "comic" && Platform.OS === "android";
  const ReaderSegments = isAndroidComicReader
    ? (AndroidComicReaderSegments ?? ReaderSegmentedControl)
    : ReaderSegmentedControl;
  useEffect(() => {
    if (!controlsVisible) setShowReaderTools(false);
  }, [controlsVisible]);
  const pdfChrome = useReaderChrome(
    config.sourceId,
    config.sourceType !== "pdf",
  );
  const lastPdfChromeHiddenRef = useRef(false);
  useEffect(() => {
    if (lastPdfChromeHiddenRef.current === pdfChrome.data.hidden) return;
    lastPdfChromeHiddenRef.current = pdfChrome.data.hidden;
    if (config.sourceType === "pdf") setControlsVisible(!pdfChrome.data.hidden);
  }, [config.sourceType, pdfChrome.data.hidden]);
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
  useLayoutEffect(() => {
    documentActions.current = model.actions;
  }, [model.actions]);
  const isLiveReader = useCallback(
    () =>
      aliveRef.current &&
      Boolean(model.data.scope) &&
      getMobileClientCache().getScope() === model.data.scope,
    [model.data.scope],
  );
  const dirtyProgressRef = useRef(false);
  const [paintedPdfPage, setPaintedPdfPage] = useState<number | null>(null);
  useLayoutEffect(() => {
    setPaintedPdfPage(null);
  }, [currentPage, readerMode, assetRetryKey, imageRetryKey]);
  const activityTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastInteractionAtRef = useRef<number | null>(null);
  const activityBuffer = useRef(new ContentActivityBuffer()).current;
  const pageCountRef = useRef(0);
  const completedTrackedRef = useRef(false);
  const imageFailureTrackedRef = useRef<Set<number>>(new Set());
  const ocrRequestSequenceRef = useRef(0);
  const ocrStatusRequestsRef = useRef<Map<number, number>>(new Map());
  const ocrControllersRef = useRef(new Map<string, AbortController>());
  const lastOcrRefreshRef = useRef("");
  const ocrResourceKeyRef = useRef("");
  const pageCount = pages.length;
  const pagePosition = getComicPagePosition(currentPage, pageCount);
  const pageLabel = t("content:comic.pagePosition", {
    page: formatter.formatNumber(pagePosition.current),
    total: formatter.formatNumber(pagePosition.total),
  });
  const pageTypeLabel = t(config.pageTypeLabelKey);
  const progressPercent =
    pageCount > 0 ? ((currentPage + 1) / pageCount) * 100 : 0;
  // Keep the page, zoom bounds and OCR in the same physical pane. The
  // lateral status strip can move without changing the window dimensions.
  const bounded = useBoundedViewport();
  const floatingComicControls = bounded && config.sourceType === "comic";
  // Comic chrome overlays the page. Compute both extents from one frame
  // instead of restoring the new width against the previous pane's height.
  const fullPane =
    floatingComicControls && !readerNotice && !model.data.progressConflict;
  const canvasHeight = fullPane
    ? Math.max(1, viewportHeight - insets.top - insets.bottom)
    : measuredHeight;
  const canvasWidth = safeCanvas
    ? Math.max(1, viewportWidth - insets.left - insets.right)
    : Math.max(260, viewportWidth);
  const pageContentWidth = canvasWidth;
  const fitPageHeight = Math.max(1, canvasHeight || viewportHeight);
  const pagedScrollRef = useRef<ScrollView>(null);
  const scrollAnchor = useRef<{
    index: number;
    fraction: number;
    end: boolean;
  } | null>(null);
  const scrollGesture = useRef<"drag" | "released" | "momentum" | null>(null);
  const resetScrollAnchor = useCallback(() => {
    scrollAnchor.current = null;
    scrollGesture.current = null;
  }, []);
  useLayoutEffect(() => {
    if (fitMode === "page") {
      pagedScrollRef.current?.scrollTo({ y: 0, animated: false });
    }
  }, [fitMode]);
  const currentPageData = pages[currentPage];
  const pageImageHeight = currentPageData
    ? getPageDisplayHeight(
        currentPageData,
        canvasWidth,
        measuredPageShapes[currentPageData.assetPath],
      )
    : fitPageHeight;
  const fittedPage =
    safeCanvas && readerMode === "paged" && fitMode === "page"
      ? getContainedImageLayout({
          containerWidth: canvasWidth,
          containerHeight: fitPageHeight,
          imageWidth: canvasWidth,
          imageHeight: pageImageHeight,
        })
      : null;
  const reloadReaderLabel = t(
    config.sourceType === "pdf"
      ? "content:pdf.reloadReader"
      : "content:comic.reloadReader",
  );
  const leaveReader = () => {
    if (router.canGoBack()) router.back();
    else router.replace(config.libraryFallbackPath as never);
  };
  const documentRevision = bundle?.metadata?.document_revision;
  const imageDeliveryUrls =
    bundle?.source_type === "comic"
      ? bundle.metadata.image_delivery_urls
      : undefined;
  const ocrResourceKey = `${sourceId}:${documentRevision || "unversioned"}`;
  ocrResourceKeyRef.current = ocrResourceKey;
  const { version: ocrRefreshVersion, refresh: refreshOcr } = useOcrReadRefresh(
    getMobileClientCache(),
    `${model.data.scope}:${ocrResourceKey}`,
    config.ocrEnabled,
  );
  useEffect(() => {
    setOcrResponses((previous) => retainOcrPages(previous, currentPage));
    return () => {
      for (const controller of ocrControllersRef.current.values())
        controller.abort();
      ocrControllersRef.current.clear();
      ocrStatusRequestsRef.current.clear();
      setOcrLoadingPages(new Set());
    };
  }, [currentPage, ocrResourceKey]);
  const currentOcrResponse = config.ocrEnabled
    ? ocrResponses[currentPage]
    : undefined;
  const currentOcrOverlay = useMemo(
    () => mapContentOcrResultToComicOverlay(currentOcrResponse?.result),
    [currentOcrResponse?.result],
  );
  const currentImageUrl = currentPageData
    ? appendComicAssetRetryParam(
        buildMobileContentAssetUrl(sourceId, currentPageData.assetPath, {
          documentRevision,
          imageDeliveryUrls,
        }),
        assetRetryKey + imageRetryKey,
      )
    : "";
  const currentImageSource = buildCachedPageImageSource(
    currentImageUrl,
    imageAuthToken,
  );
  const currentImageUri = currentImageSource?.uri ?? "";
  const lookupPage = contextualLookupSession?.context.selection.page_index;
  const lookupOnPage = Boolean(selectedWord && lookupPage === currentPage);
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
              learningLanguage,
              type: config.sourceType,
              id: sourceId,
              title: bundle?.title || t(config.fallbackTitleKey),
              sourceId: config.contentId,
              revision: documentRevision,
            },
            pageIndex: currentPage,
            regionText: lookupOnPage
              ? currentSentenceContext
              : activeOcrRegion
                ? normalizeComicOcrDisplayText(activeOcrRegion.text) ||
                  activeOcrRegion.text
                : undefined,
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
      activeOcrRegion,
      bundle?.title,
      config.contentId,
      config.fallbackTitleKey,
      config.sourceType,
      currentPage,
      currentSentenceContext,
      documentRevision,
      locale,
      lookupOnPage,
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
          signature: `${sourceId}:${documentRevision || ""}:${currentPage}:${activeOcrRegion?.id || ""}:${lookupOnPage ? selectedWord : ""}`,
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
        activityBuffer.record(previous, now);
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
    // Pan limits belong to the artwork, not the letterbox gutters.
    contentWidth: fittedPage?.width ?? canvasWidth,
    contentHeight: fittedPage?.height ?? canvasHeight,
    panAxis:
      readerMode === "paged" && fitMode === "page" ? "both" : "horizontal",
    onGestureSettled: recordInteraction,
  });

  useEffect(() => {
    resetZoom();
  }, [fitMode, readerMode, resetZoom, sourceId]);

  const handleDocumentStatus = useCallback(
    async (status: number, failure?: unknown) => {
      if (!isLiveReader() || usageFailureFromPayload(failure)) return false;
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
    try {
      await activityBuffer.flush(
        {
          source_type: config.sourceType,
          source_id: sourceId,
          mode: "reading",
          update_resume: false,
        },
        (request) => contentProgressApi.postActivity(request),
        () => isLiveReader() && canWrite(),
      );
    } catch {
      // The exact pending requests remain in the buffer for the next flush.
    }
  }, [activityBuffer, config.sourceType, isLiveReader, sourceId]);

  const flushProgress = useCallback(
    async (pageIndex = currentPageRef.current) => {
      const canWrite = documentActions.current.canWrite;
      if (config.sourceType === "pdf" && paintedPdfPage !== pageIndex) return;
      if (!isLiveReader() || !canWrite() || !dirtyProgressRef.current) {
        return;
      }
      dirtyProgressRef.current = false;
      try {
        const response = await documentActions.current.saveProgress(pageIndex);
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
        setProgressRevisionChanged(false);
      } catch (error) {
        if (!isLiveReader() || !canWrite()) return;
        dirtyProgressRef.current = true;
        if (
          error instanceof ApiError &&
          (await handleDocumentStatus(error.status))
        )
          return;
        // The local bookmark owner exposes one actionable save notice.
      }
    },
    [
      bundle?.metadata?.document_revision,
      config,
      paintedPdfPage,
      handleDocumentStatus,
      isLiveReader,
      sourceId,
    ],
  );

  const scheduleProgressSave = useCallback(
    (pageIndex: number) => {
      userPositioned.current = true;
      dirtyProgressRef.current = true;
      void flushProgress(pageIndex);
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
          (await handleDocumentStatus(error.status, error))
        )
          return;
        setOcrResponses((previous) =>
          previous[pageIndex]?.result
            ? previous
            : {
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
              },
        );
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

  const markDictionaryTermKnown = useCallback(
    async (word: string) => {
      const current = authService.captureLocalAdmissionGuard();
      const mastery = await lexicalMasteryApi.set({
        ...lexicalFields(word, lookupLanguage),
        text: word,
        mastered: true,
      });
      if (!current()) return false;
      playMobileHaptic("confirm", current);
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
    if (!config.ocrEnabled || !currentPageData || loading || error) return;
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
    config.ocrEnabled,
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
      resetScrollAnchor();
      flatListRef.current?.scrollToIndex({ index: bounded, animated });
    },
    [pages.length, resetScrollAnchor],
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
      // Managed failures are terminal inside the shared image session. A raw
      // status probe would bypass that decision (and may download a whole page).
      if (
        isOriginalImageDeliveryCandidate(
          buildMobileContentAssetUrl(sourceId, pages[pageIndex].assetPath, {
            documentRevision,
            imageDeliveryUrls,
          }),
        )
      )
        return;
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
      imageDeliveryUrls,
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
    if (!model.actions.canWrite()) return;
    setProgressRevisionChanged(false);
    if (resumeApplied || (!model.data.resume && !dirtyProgressRef.current))
      return;
    completedTrackedRef.current = model.data.completed === true;
    // A save clears dirty before the model publishes its new resume. It
    // must not be mistaken for an initial bookmark and reset a partial page.
    if (
      !userPositioned.current &&
      !dirtyProgressRef.current &&
      model.data.resume
    ) {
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
    } else if (dirtyProgressRef.current) {
      scheduleProgressSave(currentPageRef.current);
    }
    setResumeApplied(true);
  }, [
    getScrollLoadedPageWindow,
    model.actions,
    model.data.completed,
    model.data.localReady,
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
        void finalWrites.current.flushProgress(currentPageRef.current);
        void finalWrites.current.flushActivity();
      }
    });

    return () => {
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
    };
  }, []);

  // The visual fallback already fetched its displayed image. Like the
  // WebView, it must not save a failed navigation or warm a cold neighbor.
  useEffect(() => {
    if (paintedPdfPage === currentPage) void flushProgress(currentPage);
  }, [currentPage, flushProgress, paintedPdfPage]);

  useEffect(() => {
    if (!currentPageData) return;
    if (config.sourceType === "pdf") {
      if (
        paintedPdfPage !== currentPage ||
        !documentRevision ||
        !mobileWifiSignal()
      )
        return;
      const target = { sourceId, baseUrl: authService.getBaseUrl() };
      const cache = getMobileClientCache();
      const admission = cache.getAdmission();
      if (!admission.scope) return;
      const { scope } = admission;
      return schedulePdfPageCache(
        { revision: documentRevision, pageIndex: currentPage, pageCount },
        {
          images: getMobilePageImageCache(),
          displayedAsImage: true,
          resource: (page) =>
            mobilePdfPageResource(target, page.revision, page.pageIndex),
          canAcquire: () =>
            isLiveReader() &&
            cache.getAdmission() === admission &&
            cache.canRestoreScope(scope) &&
            (getLocalDataRuntime(cache)?.canSynchronize() ?? false),
          wifiSignal: mobileWifiSignal,
        },
      );
    }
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
            imageDeliveryUrls,
          }),
          assetRetryKey,
        ),
        imageAuthToken,
      );
      // No-store originals cannot warm a detached cache; acquire on display.
      if (source?.uri && !isOriginalImageDeliveryCandidate(source.uri)) {
        void prefetchMobilePageImage(source.uri, controller.signal);
      }
    });
    return () => {
      controller.abort();
    };
  }, [
    assetRetryKey,
    config.sourceType,
    paintedPdfPage,
    currentPage,
    currentPageData,
    documentRevision,
    imageDeliveryUrls,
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

  // Only a gesture may turn a layout change into progress. A fold can
  // briefly make the previous page fully viewable, even at the real end.
  // Keep the clipped fraction of the top page separately from the page
  // being read (the one at the center, or the last at the bottom).
  const rememberScroll = (
    { nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>,
    commitPage = true,
  ) => {
    const { contentOffset, contentSize, layoutMeasurement } = nativeEvent;
    if (
      Math.abs(layoutMeasurement.width - canvasWidth) > 1 ||
      Math.abs(layoutMeasurement.height - canvasHeight) > 1 ||
      !scrollLayouts.length ||
      contentSize.height <= 0
    )
      return;
    const y = Math.max(0, contentOffset.y);
    const height = layoutMeasurement.height;
    const end =
      contentSize.height > height + 1 && y + height >= contentSize.height - 2;
    if (readerMode === "paged") {
      scrollAnchor.current = {
        index: currentPageRef.current,
        fraction: Math.max(0, y - 12) / Math.max(1, contentSize.height - 24),
        end,
      };
      return;
    }
    const pageAt = (point: number) => {
      let low = 0;
      let high = scrollLayouts.length - 1;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if (scrollLayouts[mid].offset <= point) low = mid;
        else high = mid - 1;
      }
      return low;
    };
    const index = pageAt(y);
    const { offset, length } = scrollLayouts[index];
    scrollAnchor.current = { index, fraction: (y - offset) / length, end };
    if (!commitPage) return;
    const next = end ? pageCount - 1 : pageAt(y + height / 2);
    if (next === currentPageRef.current) return;
    currentPageRef.current = next;
    setCurrentPage(next);
    expandScrollLoadedPages(next);
    recordInteraction();
    scheduleProgressSave(next);
  };
  const onPageScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (
      safeCanvas &&
      (scrollGesture.current === "drag" || scrollGesture.current === "momentum")
    ) {
      rememberScroll(event, false);
    }
    pdfChrome.actions.scrollTo(
      event.nativeEvent.contentOffset.y,
      event.nativeEvent.layoutMeasurement.height,
    );
  };
  const beginPageDrag = () => {
    userPositioned.current = true;
    scrollGesture.current = "drag";
  };
  const scrollEvents = safeCanvas
    ? {
        onScrollEndDrag(event: NativeSyntheticEvent<NativeScrollEvent>) {
          if (scrollGesture.current !== "drag") return;
          scrollGesture.current = "released";
          rememberScroll(event);
        },
        onMomentumScrollBegin() {
          if (scrollGesture.current === "released")
            scrollGesture.current = "momentum";
        },
        onMomentumScrollEnd(event: NativeSyntheticEvent<NativeScrollEvent>) {
          if (scrollGesture.current !== "momentum") return;
          scrollGesture.current = null;
          rememberScroll(event);
        },
      }
    : undefined;
  const pagedIndex = readerMode === "paged" ? currentPage : null;
  useLayoutEffect(resetScrollAnchor, [
    fitMode,
    pagedIndex,
    resetScrollAnchor,
    ocrResourceKey,
  ]);
  useLayoutEffect(() => {
    // UIKit may cancel a drag or deceleration without an end event during
    // transfer. Restore the last matching sample, never the old fling.
    if (safeCanvas) scrollGesture.current = null;
  }, [canvasHeight, canvasWidth, safeCanvas]);
  // Use FlatList's exact page extents, not scrollToIndex against cached
  // measurements from the previous panel. Reapply when missing image
  // dimensions arrive, but never interrupt an active drag or fling.
  const restoreScroll = useCallback(() => {
    if (
      !safeCanvas ||
      !canvasHeight ||
      scrollGesture.current === "drag" ||
      scrollGesture.current === "momentum"
    )
      return;
    const saved = scrollAnchor.current;
    const layout = scrollLayouts[saved?.index ?? currentPageRef.current];
    if (!layout) return;
    if (readerMode === "paged") {
      if (fitMode !== "width") return;
      const y = saved?.end
        ? Math.max(0, layout.length + 24 - canvasHeight)
        : saved?.fraction
          ? 12 + saved.fraction * layout.length
          : 0;
      pagedScrollRef.current?.scrollTo({ y, animated: false });
    } else {
      const last = scrollLayouts[scrollLayouts.length - 1];
      const limit = Math.max(0, last.offset + last.length - canvasHeight);
      const target = layout.offset + (saved?.fraction ?? 0) * layout.length;
      flatListRef.current?.scrollToOffset({
        offset: saved?.end ? limit : Math.min(target, limit),
        animated: false,
      });
    }
  }, [canvasHeight, fitMode, readerMode, safeCanvas, scrollLayouts]);
  useLayoutEffect(restoreScroll, [restoreScroll, pagedIndex]);

  const renderPagedContent = () => {
    if (!currentPageData || !currentImageSource) return null;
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
          <View style={{ marginTop: 12 }}>
            <RetryIconButton
              accessibilityLabel={t("content:comic.retryPage")}
              onPress={retryPageImages}
            />
          </View>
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
            <ActivityIndicator size="small" color={colors.text.secondary} />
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

    const fitsWidth = fitMode === "width";
    const imageHeight = fitsWidth ? fitWidthHeight : fitPageHeight;
    return (
      <View className="w-full flex-1">
        <GestureDetector gesture={scrollNativeGesture}>
          <ScrollView
            ref={pagedScrollRef}
            className="w-full"
            scrollsToTop={scrollsToTop}
            scrollEnabled={fitsWidth}
            {...(fitsWidth && safeCanvas
              ? {
                  ...scrollEvents,
                  onScrollBeginDrag: beginPageDrag,
                  onContentSizeChange: restoreScroll,
                }
              : {})}
            showsVerticalScrollIndicator={false}
            scrollEventThrottle={16}
            onScroll={fitsWidth ? onPageScroll : undefined}
            contentContainerStyle={{
              alignItems: "center",
              paddingVertical: fitsWidth ? 12 : 0,
            }}
          >
            <View style={{ width: pageContentWidth, height: imageHeight }}>
              <Pressable
                accessibilityLabel={t("content:comic.showPageTypeControls", {
                  pageType: pageTypeLabel,
                })}
                onPress={toggleControlsFromBlankArea}
                style={themedStyles.readerTapLayer}
              />
              <CachedPageImage
                key={`${currentPageData.assetPath}:${imageRetryKey}`}
                source={currentImageSource}
                testID="visual-page-image"
                style={[
                  StyleSheet.absoluteFill,
                  { opacity: currentPageImageReady ? 1 : 0 },
                ]}
                contentFit="contain"
                transition={150}
                onLoad={(event) => {
                  if (currentPageRef.current !== currentPage) return;
                  rememberMeasuredPageShape(currentPageData.assetPath, event);
                  setCurrentPageImageReady(true);
                  if (config.sourceType === "pdf")
                    setPaintedPdfPage(currentPage);
                }}
                onError={() => {
                  void handleComicImageLoadError({ showPagedError: true });
                }}
              />
              {renderComicOcrOverlay({
                page: currentPageData,
                overlay: currentOcrOverlay,
                containerWidth: pageContentWidth,
                containerHeight: imageHeight,
                contentFit: "contain",
              })}
            </View>
          </ScrollView>
        </GestureDetector>
        {renderImageLoadingOverlay()}
      </View>
    );
  };

  // Keep the artwork and OCR hit targets fixed. Space between floating
  // controls belongs to the reader, not to a full-width opaque toolbar.
  const showAndroidToolsPopover = isAndroidComicReader && showReaderTools;
  const floatingButton = floatingComicControls
    ? themedStyles.readerFloatingButton
    : undefined;
  const title = (
    <Text className="text-text-primary text-sm font-bold" numberOfLines={1}>
      {bundle?.title || t(config.fallbackTitleKey)}
    </Text>
  );
  const headerSurfaceClass = "border-b border-border-default";
  const headerSurfaceStyle = [
    themedStyles.readerHeaderSurface,
    nativeWindFallbacks.borderBottomDefault,
    { paddingTop: insets.top + 2, ...getSafeSidePadding(insets, 12) },
  ];

  return (
    <View
      className="flex-1"
      style={surfaces.page}
      testID="visual-page-reader-root"
      onTouchStart={recordActiveLearning}
    >
      {!currentPageData ? (
        <View
          style={[
            themedStyles.statusBack,
            {
              top: insets.top + 8,
              start: Math.max(insets.left, insets.right) + 12,
            },
          ]}
        >
          <HeaderBackButton
            accessibilityLabel={t("common:actions.back")}
            onPress={leaveReader}
          />
        </View>
      ) : controlsVisible ? (
        <View
          className={
            showAndroidToolsPopover || floatingComicControls
              ? undefined
              : headerSurfaceClass
          }
          pointerEvents={
            showReaderTools || floatingComicControls ? "box-none" : "auto"
          }
          style={[
            themedStyles.readerHeader,
            floatingComicControls
              ? { paddingTop: insets.top + 6, ...getSafeSidePadding(insets, 4) }
              : !showAndroidToolsPopover && headerSurfaceStyle,
            // Comic tools overlay the existing viewport rather than resizing
            // a page (and therefore changing fit or the scroll position).
            (config.sourceType === "comic" || !showReaderTools) && {
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
            },
          ]}
        >
          <View
            className={
              showAndroidToolsPopover
                ? `flex-row items-center justify-between gap-3 ${headerSurfaceClass}`
                : "flex-row items-center justify-between gap-3"
            }
            pointerEvents={
              showReaderTools || floatingComicControls ? "box-none" : "auto"
            }
            style={showAndroidToolsPopover ? headerSurfaceStyle : undefined}
          >
            <View style={floatingButton}>
              <CompactHeaderButton
                accessibilityLabel={t("common:actions.back")}
                onPress={leaveReader}
                variant="icon"
              >
                <BackChevronIcon size={21} color={colors.text.secondary} />
              </CompactHeaderButton>
            </View>

            {!floatingComicControls ? (
              <View
                className="min-w-0 flex-1 items-center"
                pointerEvents={showReaderTools ? "none" : "auto"}
              >
                {title}
                {loading || config.sourceType !== "comic" ? (
                  <Text className="text-text-muted text-[11px] font-semibold uppercase">
                    {loading ? t("content:comic.readerLoading") : pageLabel}
                  </Text>
                ) : null}
              </View>
            ) : null}

            <View style={floatingButton}>
              <ToolsToggleButton
                accessibilityLabel={t("reading:library.actions.openSettings")}
                expanded={showReaderTools}
                onPress={() => {
                  setShowReaderTools((visible) => !visible);
                  recordInteraction();
                }}
                testID="comic-reader-tools-toggle"
              />
            </View>
          </View>

          {showReaderTools ? (
            <View
              style={[
                themedStyles.readerToolsPanel,
                showAndroidToolsPopover && themedStyles.androidReaderToolsPanel,
              ]}
              testID="comic-reader-tools-panel"
            >
              {floatingComicControls ? (
                <View className="px-2 py-1">{title}</View>
              ) : null}
              <ReaderSegments
                testID="comic-reader-mode"
                value={readerMode}
                onValueChange={changeReaderMode}
                options={[
                  { label: t("content:comic.paged"), value: "paged" },
                  { label: t("content:comic.scroll"), value: "scroll" },
                ]}
              />
              {readerMode === "paged" ? (
                <ReaderSegments
                  testID="comic-reader-fit"
                  value={fitMode}
                  onValueChange={changeFitMode}
                  options={[
                    { label: t("content:comic.fitPage"), value: "page" },
                    { label: t("content:comic.fitWidth"), value: "width" },
                  ]}
                />
              ) : null}
            </View>
          ) : null}
        </View>
      ) : null}

      {currentPageData && controlsVisible && showReaderTools ? (
        <Pressable
          accessible={false}
          focusable={false}
          onPress={() => {
            setShowReaderTools(false);
            recordInteraction();
          }}
          style={themedStyles.readerToolsBackdrop}
          testID="comic-reader-tools-backdrop"
        />
      ) : null}

      <PageProgressChoice
        conflict={model.data.progressConflict}
        onChoose={async (choice) => {
          const page = await model.actions.chooseProgress(choice);
          if (page !== undefined) goToPage(page);
        }}
      />
      {readerNotice ? (
        <View
          style={themedStyles.cacheBanner}
          testID="visual-reader-cache-status"
        >
          <Text
            style={themedStyles.cacheBannerText}
            accessibilityLiveRegion="polite"
            accessibilityRole={readerNotice.retryable ? "alert" : undefined}
          >
            {formatMessage(readerNotice.message)}
          </Text>
          {readerNotice.retryable ? (
            <RetryIconButton
              accessibilityLabel={reloadReaderLabel}
              busy={model.data.refreshing}
              onPress={() => void model.actions.retry()}
              testID="visual-reader-retry"
            />
          ) : null}
        </View>
      ) : null}
      <View
        className="relative min-h-0 flex-1"
        style={
          bounded
            ? {
                ...getSafeSidePadding(insets),
                paddingTop: insets.top,
                paddingBottom: insets.bottom,
              }
            : undefined
        }
      >
        <View
          className="min-h-0 flex-1 overflow-hidden"
          style={[
            themedStyles.canvas,
            { alignSelf: "center", width: canvasWidth },
          ]}
          onLayout={
            fullPane
              ? undefined
              : (event) => setMeasuredHeight(event.nativeEvent.layout.height)
          }
          testID="visual-page-reader-canvas"
        >
          {loading ? (
            <View style={themedStyles.canvasStatus}>
              <ActivityIndicator size="small" color={colors.text.secondary} />
              <View
                className="mt-5 h-56 w-36 rounded-2xl"
                style={themedStyles.pagePlaceholder}
              />
              <Text style={themedStyles.canvasMessage}>
                {t(config.loadingLabelKey)}
              </Text>
            </View>
          ) : error ? (
            <View style={themedStyles.canvasStatus}>
              <ReadFailureRow
                variant="screen"
                message={t(config.openErrorTitleKey)}
                onRetry={() => void model.actions.retry()}
                retryAccessibilityLabel={reloadReaderLabel}
                retrying={model.data.refreshing}
              />
            </View>
          ) : pageCount === 0 || !currentPageData ? (
            <View style={themedStyles.canvasStatus}>
              <Text style={themedStyles.canvasTitle}>
                {t(config.unreadableTitleKey)}
              </Text>
              <Text style={themedStyles.canvasMessage}>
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
                        imageDeliveryUrls={imageDeliveryUrls}
                        imageAuthToken={imageAuthToken}
                        assetRetryKey={assetRetryKey}
                        isLoaded={scrollLoadedPageIndexes.has(index)}
                        cacheOnly={
                          config.sourceType === "pdf" && currentPage !== index
                        }
                        measuredShape={measuredPageShapes[item.assetPath]}
                        ocrOverlay={mapContentOcrResultToComicOverlay(
                          ocrResponses[item.index]?.result,
                        )}
                        renderOcrOverlay={renderComicOcrOverlay}
                        onBlankPress={toggleControlsFromBlankArea}
                        onImageLoad={(path, event) => {
                          rememberMeasuredPageShape(path, event);
                          if (
                            config.sourceType === "pdf" &&
                            currentPage === index &&
                            currentPageRef.current === index
                          )
                            setPaintedPdfPage(index);
                        }}
                        onRetryImage={retryPageImages}
                        onImageError={(pageIndex) => {
                          void handleComicImageLoadError({ pageIndex });
                        }}
                      />
                    )}
                    scrollsToTop={scrollsToTop}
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
                    scrollEventThrottle={16}
                    onScroll={onPageScroll}
                    {...scrollEvents}
                    onContentSizeChange={safeCanvas ? restoreScroll : undefined}
                    onScrollBeginDrag={() => {
                      beginPageDrag();
                      programmaticScrollRef.current = null;
                      recordActiveLearning();
                      recordInteraction();
                    }}
                    onViewableItemsChanged={({ viewableItems }) => {
                      if (safeCanvas) {
                        // Keep the image window ahead of the finger. A tall
                        // page may never meet the item-visibility threshold.
                        const index = viewableItems[0]?.index;
                        if (index != null) expandScrollLoadedPages(index);
                        return;
                      }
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
                    viewabilityConfig={
                      safeCanvas
                        ? { viewAreaCoveragePercentThreshold: 1 }
                        : { itemVisiblePercentThreshold: 55 }
                    }
                    showsVerticalScrollIndicator={false}
                    removeClippedSubviews={!safeCanvas}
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
            className="absolute left-5 right-5 flex-row items-center justify-between"
            style={{
              bottom: Math.max(20, insets.bottom + 12),
              ...getSafeSidePadding(insets),
            }}
            testID="comic-reader-bottom-controls"
          >
            <TouchableOpacity
              accessibilityLabel={t("content:comic.previousPage")}
              className="h-10 w-10 items-center justify-center rounded-full border border-border-subtle"
              style={[
                themedStyles.readerBadgeSurface,
                nativeWindFallbacks.borderSubtle,
              ]}
              accessibilityRole="button"
              hitSlop={6}
              disabled={currentPage <= 0}
              onPress={() => goToPage(currentPage - 1)}
              testID="comic-reader-previous-page"
            >
              <ChevronLeft size={20} color={colors.text.primary} />
            </TouchableOpacity>

            <PageProgressPill
              label={pageLabel}
              pageTypeLabel={pageTypeLabel}
              percent={progressPercent}
              onSeekRatio={jumpToProgressRatio}
            />

            <TouchableOpacity
              accessibilityLabel={t("content:comic.nextPage")}
              className="h-10 w-10 items-center justify-center rounded-full border border-border-subtle"
              style={[
                themedStyles.readerBadgeSurface,
                nativeWindFallbacks.borderSubtle,
              ]}
              accessibilityRole="button"
              hitSlop={6}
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
        onExplainStyle={changeExplainStyle}
        onMarkAsKnown={markDictionaryTermKnown}
        onAddToReview={addLookupTermToReview}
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
        conversation={aiConversation}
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
      unreadableTitleKey: "content:pdf.unreadableTitle",
      unreadableDescriptionKey: "content:pdf.unreadableMessage",
      pageTypeLabelKey: "content:pdf.title",
      libraryFallbackPath: mobileRoutes.tabLibrary(),
      screenName: "pdf_reader",
      analyticsModule: "pdf",
      analyticsOpenEvent: "pdf_open_document",
      analyticsCompleteEvent: "pdf_complete_document",
      analyticsImageFailureEvent: "pdf_page_image_load_failure",
      ocrEnabled: false,
      getOcrStatus: getPdfOcrStatus,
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
    unreadableTitleKey: "content:comic.unreadableArchive",
    unreadableDescriptionKey: "content:comic.unreadableArchiveMessage",
    pageTypeLabelKey: "content:comic.pageType",
    libraryFallbackPath: mobileRoutes.visualReadingLibrary(),
    screenName: "visual_reading_reader",
    analyticsModule: "visual_reading",
    analyticsOpenEvent: "visual_reading_open_comic",
    analyticsCompleteEvent: "visual_reading_complete_comic",
    analyticsImageFailureEvent: "visual_reading_page_image_load_failure",
    ocrEnabled: true,
    getOcrStatus: getComicOcrStatus,
  };
};

export function PdfReaderScreen({ itemId }: { itemId: string }) {
  const config = useMemo(
    () => getVisualPageReaderConfig(itemId, "pdf"),
    [itemId],
  );
  useLearningAttempt("reading", config.sourceId, Boolean(itemId));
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
  useLearningAttempt("reading", config.sourceId, Boolean(itemId));
  const model = useMobileComicReadModel(config.sourceId);
  return (
    <VisualPageReaderScreen
      key={model.data.identity}
      config={config}
      model={model}
    />
  );
}
