import { playMobileHaptic } from "../../src/lib/mobileHaptics";
import {
  useActiveLearning,
  useLearningAttempt,
} from "../../src/telemetry/useActiveLearning";
import {
  MobileReviewChapterWorkspace,
  MobileReviewChapterDock,
  useMobileReviewChapter,
} from "../../src/features/review/ReviewChapterWorkspace";
import { MobileReviewSentenceHelpPanel } from "../../src/features/review/ReviewSentenceHelpPanel";
import {
  parseReviewChapterLocation,
  type ReviewSentenceHelpTarget,
} from "@lumoralingo/shared";
import { ReadingFinale } from "../../src/features/reading/native/ReadingFinale";
import { getMobileClientCache } from "../../src/lib/mobileClientCache";
import { mobileReadingRequest } from "../../src/lib/mobileChapterDelivery";
import {
  ActivityIndicator,
  View,
  Text,
  TouchableOpacity,
  InteractionManager,
  AppState,
} from "react-native";
import {
  useFocusEffect,
  useLocalSearchParams,
  useNavigation,
  Stack,
  useRouter,
} from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  useReadingWordWise,
  getActionFailureFeedback,
  useReadingBookItem,
  isFinalBookChapter,
  ReadingWordWiseContext,
  useCollocationLoader,
  createCollocationLevelFilter,
  buildEnrichedEpubToc,
  buildReadingTocProgressBySourceId,
  countNavigableEpubTocItems,
  getAdjacentNavigableEpubTocItems,
  type Collocation,
  type EpubTocItem,
  type LookupOrigin,
  type ReviewActivityItem,
} from "@lumoralingo/shared";
import {
  createReadingActivityContribution,
  reviewActivity,
  selectLatestReadingLookupHistory,
} from "@lumoralingo/shared/current-activity";
import {
  recordMobileReadingAssistanceActivity,
  recordMobileReadingLookupActivity,
} from "../../src/currentActivity/mobileReadingActivity";
import useWordExplainer from "../../src/hooks/useWordExplainer";
import { vocabularyApi } from "@lumoralingo/api";
import type { LookupLoggedPayload } from "../../src/hooks/useWordExplainer";
import {
  lexicalMasteryApi,
  apiDelete,
  apiGet,
  apiPost,
  authService,
  readingReviewApi,
  readingApi,
  type ReadingReviewTarget,
} from "@lumoralingo/api";
import { useSettingsStore, useAuthStore } from "@lumoralingo/store";
import { extractCustomWordbookHighlights } from "../../src/utils/customWordbook";
import { DictionaryModal } from "../../src/components/DictionaryModal";
import { SentenceInspectorModal } from "../../src/components/SentenceInspectorModal";
import ImageLightbox from "../../src/components/ImageLightbox";
import { showNativeAlert } from "../../src/components/ui/nativeDialog";
import { showNativeNotice } from "../../src/components/ui/nativeNotice";
import { trackEvent, trackScreenView } from "../../src/utils/analyticsTracker";
import {
  getMobileActionFailureFeedback,
  reportMobileActionFailure,
} from "../../src/utils/mobileActionFailure";
import { getApiBaseUrl } from "../../src/lib/platform-init";
import {
  ReadingCacheBoundary,
  type CachedMobileReader,
} from "../../src/features/reading/ReadingCacheBoundary";
import { primeAuthenticatedSseHeaderFromToken } from "../../src/lib/sseAuthCache";
import { useEffectiveHighlightSets } from "../../src/lib/activeWordbookSnapshot";
import {
  useRef,
  useState,
  useEffect,
  useLayoutEffect,
  useCallback,
  useMemo,
  startTransition,
} from "react";
import { ListChecks } from "lucide-react-native";
import { ReadingSideEntry } from "../../src/features/reading/native/ReadingSideEntry";
import {
  attachLookupId,
  createReadingSentenceIndexResolver,
  filterOutMasteredLookupItems,
  getMasteredLookupTexts,
  getReadingLookupLogScope,
  mapReadingLookupLogsToItems,
  removeKnownLookupItems,
  shouldFetchNextLookupLogPage,
  type ReadingLookupItem,
  type ReadingLookupLogItem,
  upsertLookupItem,
} from "../../src/features/reading/lookupItems";
import {
  addReadingReviewSignal,
  removeReadingReviewSignal,
  replaceReadingReviewSignal,
  reviewSignalsToLookupItems,
  type ReadingReviewSignalMap,
} from "../../src/features/reading/readingReviewSignals";
import {
  buildInitialReadingCollocationEntries,
  getReadingArticleSentences,
  getReadingCollocationCacheScopeKey,
  isReadingCollocationBootstrapEligible,
  shouldUseReadingCollocationBootstrap,
} from "../../src/features/reading/collocationBootstrap";
import {
  getReadingReviewHighlightNavigationTarget,
  getReadingReviewHighlightSentenceIndexes,
  getReadingReviewResumeSentenceIndex,
  getReadingReviewTargetAgenda,
  getReadingReviewTargetStudySets,
  jumpToReadingReviewSentence,
} from "../../src/features/reading/readingReviewNavigation";
import { buildReadingRenderArticle } from "../../src/features/reading/renderArticle";
import {
  addSuppressedReadingHighlight,
  buildVisibleReadingHighlightSet,
  removeMasteredReadingText,
  removeSuppressedReadingHighlight,
} from "../../src/features/reading/readingHighlights";
import {
  buildMarkerModeLookupInput,
  getNextReadingMarkerTapMode,
  openReadingDictionaryTap,
  resolveMarkerModeSentenceIndex,
  shouldOpenDictionaryForReadingTap,
} from "../../src/features/reading/markerMode";
import {
  buildReadingArticleRoute,
  getNextReadingContentReviewRoute,
  isReadingMarkerModeRouteEnabled,
  shouldUsePinnedReadingRendererForRoute,
} from "../../src/features/reading/readingEntryRoute";
import { getReadingDisplayFilename } from "../../src/features/reading/readingHeader";
import { resolveReadingSentenceStudySourceId } from "../../src/features/reading/readingSentenceStudy";
import {
  canLoadReaderNearCollocations,
  canStartReaderCollocationLoading,
  getInitialReaderCollocationSentences,
  getReaderCollocationPrefetchSentences,
  getReaderInitialRestoreDecision,
  getReaderLoadRestorePlan,
  getReaderRichSentenceWindow,
  getResumeAnchor,
  scheduleReaderRestoreSettled,
  shouldSuppressAnchorReportForRestore,
  shouldSuppressReaderProgressReport,
  type ReaderRestorePhase,
} from "../../src/features/reading/resume";
import { normalizeArticleNodes } from "../../src/features/reading/native/normalizeArticleNodes";
import {
  NativeReadingRenderer,
  type NativeReadingRendererHandle,
} from "../../src/features/reading/native/NativeReadingRenderer";
import { NativePinnedReadingRenderer } from "../../src/features/reading/native/NativePinnedReadingRenderer";
import { broadcastReadingMarkerHighlightRemoval } from "../../src/features/reading/native/NativeSentence";
import { ReadingLexicalGestureContext } from "../../src/features/reading/native/ReadingLexicalGestureContext";
import type {
  NativeReadingBenchmarkEvent,
  NativeReadingNode,
  ReadingScrollDirection,
  SentenceIndexRange,
} from "../../src/features/reading/native/types";
import { MobileReadingToolbar } from "../../src/features/reading/native/MobileReadingToolbar";
import { CollapsibleReadingToolbar } from "../../src/features/reading/native/CollapsibleReadingToolbar";
import { useReaderChrome } from "@lumoralingo/shared/reader-chrome";
import { MobileReadingLoadState } from "../../src/features/reading/native/MobileReadingLoadState";
import {
  NativePageReadingRenderer,
  type NativePageReadingRendererHandle,
  type VisiblePageProgressEvent,
  type VisiblePageReadinessEvent,
} from "../../src/features/reading/native/NativePageReadingRenderer";
import {
  flushReadingOnBlur,
  reportReadingAnchor,
  settleReadingRestore,
} from "../../src/features/reading/readingProgressReporting";
import { ReadingLocalSaveNotice } from "../../src/features/reading/ReadingLocalSaveNotice";
import { useReadingNavigationFlow } from "../../src/features/reading/ReadingNavigationFlow";
import { useReadingFlowExit } from "../../src/features/reading/useReadingFlowExit";
import { getMobileReaderChromeState } from "../../src/features/reading/native/readerMode";
import { ReadingLookupSheet } from "../../src/features/reading/native/ReadingLookupSheet";
import { ReadingReviewSheet } from "../../src/features/reading/native/ReadingReviewSheet";
import { ReadingReviewHighlightNavigation } from "../../src/features/reading/native/ReadingReviewHighlightNavigation";
import { ReadingCollocationDiagnostics } from "../../src/features/reading/native/ReadingCollocationDiagnostics";
import {
  ReadingTocSheet,
  type ReadingTocProgress,
} from "../../src/features/reading/native/ReadingTocSheet";
import { mobileRoutes } from "../../src/navigation/routes";
import { useFocusedActivitySource } from "../../src/currentActivity/useFocusedActivitySource";
import { useMobileReviewActivityTracker } from "../../src/features/review/hooks/useMobileReviewActivityTracker";
import { buildArticleReviewActivityItem } from "../../src/features/reading/articleReviewActivity";
import {
  endReadingPreviewDiagnosticsSession,
  ensureReadingPreviewDiagnosticsSession,
  READING_PREVIEW_DIAGNOSTICS_ENABLED,
  recordReadingPreviewDiagnostic,
} from "../../src/features/reading/previewDiagnostics";
import { useMobileTheme } from "../../src/theme/mobileThemeContext";

type InteractionHandle = {
  cancel?: () => void;
};

const RICH_WINDOW_SETTLE_DELAY_MS = 220;
const CRITICAL_COLLOCATION_BEFORE = 16;
const CRITICAL_COLLOCATION_AFTER = 32;
const LOOKAHEAD_BEFORE_DOWN = 3;
const LOOKAHEAD_AFTER_DOWN = 12;
const LOOKAHEAD_BEFORE_UP = 12;
const LOOKAHEAD_AFTER_UP = 3;
const PRIMARY_COLLOCATION_BEFORE_DOWN = 3;
const PRIMARY_COLLOCATION_AFTER_DOWN = 6;
const PRIMARY_COLLOCATION_BEFORE_UP = 6;
const PRIMARY_COLLOCATION_AFTER_UP = 3;
const ANCHOR_COLLOCATION_BEFORE = 8;
const ANCHOR_COLLOCATION_AFTER = 15;
const NEAR_ANCHOR_COLLOCATION_BEFORE = 2;
const NEAR_ANCHOR_COLLOCATION_AFTER = 8;
const READER_COLLOCATION_WINDOW_FLUSH_DELAY_MS = 180;
const READING_TOC_UNITS_PAGE_SIZE = 200;
const READING_LOOKUP_LOG_PAGE_SIZE = 200;
const READING_COLLOCATION_DIAGNOSTICS_ENABLED =
  process.env.EXPO_PUBLIC_READING_COLLOCATION_DIAGNOSTICS === "true";

type PendingReaderCollocationWindow = {
  articleSourceId: string;
  direction: ReadingScrollDirection;
  firstIndex: number;
  lastIndex: number;
};

type ReadingUnitProgressItem = {
  index?: number | null;
  title?: string | null;
  source_id?: string | null;
  status?: "not_started" | "in_progress" | "completed" | null;
  sentence_count?: number | null;
  progress_total?: number | null;
  content_progress?: {
    current_index?: number | null;
    total?: number | null;
  } | null;
  reading_progress?: {
    current_index?: number | null;
    total?: number | null;
  } | null;
};

type ReadingTocUnitItem = ReadingUnitProgressItem & {
  title: string;
};

const buildSentenceRangeAroundIndex = (
  sentenceIndex: number | null | undefined,
  sentenceCount: number,
  before: number,
  after: number,
): SentenceIndexRange | null => {
  if (
    typeof sentenceIndex !== "number" ||
    !Number.isFinite(sentenceIndex) ||
    sentenceCount <= 0
  ) {
    return null;
  }

  const anchor = Math.min(
    Math.max(Math.floor(sentenceIndex), 0),
    sentenceCount - 1,
  );
  return {
    startIndex: Math.max(0, anchor - before),
    endIndex: Math.min(sentenceCount - 1, anchor + after),
  };
};

const getSentencesForNodeRange = (
  nodes: NativeReadingNode[],
  startIndex: number,
  endIndex: number,
): string[] => {
  if (!nodes.length) {
    return [];
  }

  const start = Math.max(0, Math.floor(startIndex));
  const end = Math.min(nodes.length - 1, Math.floor(endIndex));
  if (start > end) {
    return [];
  }

  const sentences: string[] = [];
  for (let index = start; index <= end; index += 1) {
    const node = nodes[index];
    if (node?.kind === "paragraph") {
      sentences.push(...node.sentences);
    }
  }
  return sentences;
};

const getPrioritizedSentencesAroundIndex = (
  sentences: string[],
  sentenceIndex: number | null | undefined,
  before: number,
  after: number,
): string[] => {
  if (
    !sentences.length ||
    typeof sentenceIndex !== "number" ||
    !Number.isFinite(sentenceIndex)
  ) {
    return [];
  }

  const anchor = Math.min(
    Math.max(Math.floor(sentenceIndex), 0),
    sentences.length - 1,
  );
  const forward = sentences.slice(
    anchor,
    Math.min(sentences.length, anchor + after + 1),
  );
  const backward = sentences.slice(Math.max(0, anchor - before), anchor);
  return [...forward, ...backward];
};

const areLookupItemsEqual = (
  left: ReadingLookupItem[],
  right: ReadingLookupItem[],
): boolean => {
  if (left.length !== right.length) {
    return false;
  }

  return left.every((item, index) => {
    const next = right[index];
    return (
      item.key === next.key &&
      item.id === next.id &&
      item.text === next.text &&
      item.sentenceIndex === next.sentenceIndex &&
      item.sourceId === next.sourceId &&
      item.createdAt === next.createdAt &&
      item.lastLookedUpAt === next.lastLookedUpAt &&
      item.count === next.count &&
      item.isMastered === next.isMastered
    );
  });
};

const mergeLookupItems = (
  existing: ReadingLookupItem[],
  incoming: ReadingLookupItem[],
): ReadingLookupItem[] => {
  const seen = new Set<string>();
  return [...existing, ...incoming].filter((item) => {
    const identity =
      item.id !== undefined
        ? `id:${item.id}`
        : `${item.sourceId}|${item.sentenceIndex}|${item.text.toLowerCase().trim()}`;
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  });
};

const areStringSetsEqual = (left: Set<string>, right: Set<string>): boolean => {
  if (left.size !== right.size) {
    return false;
  }
  for (const value of left) {
    if (!right.has(value)) {
      return false;
    }
  }
  return true;
};

function ReadingScreen() {
  const params = useLocalSearchParams();
  const route = parseReviewChapterLocation(params);
  const userId = useAuthStore((state) => state.user?.id);
  return route ? (
    <MobileReviewChapterWorkspace
      key={`${userId}:${JSON.stringify(params)}`}
      route={route}
    >
      <ScopedReadingScreen />
    </MobileReviewChapterWorkspace>
  ) : (
    <ScopedReadingScreen />
  );
}

function ScopedReadingScreen() {
  const chapter = useMobileReviewChapter();
  const {
    id: routeId,
    review_item_id,
    review_mode,
    resume,
    resume_nonce,
  } = useLocalSearchParams<{
    id: string;
    review_item_id?: string;
    review_mode?: string;
    resume?: string;
    resume_nonce?: string;
  }>();
  const router = useRouter();
  const { retire } = useReadingNavigationFlow();
  const id = chapter?.session.data.current?.task.unit_id ?? routeId;
  const review =
    Boolean(chapter) ||
    (review_mode === "content_review" && Boolean(review_item_id));
  const articleTask = chapter?.session.data.current?.task;
  const articleReviewId = chapter
    ? articleTask?.kind === "reading" && articleTask.eligible
      ? String(articleTask.item_id)
      : undefined
    : review_item_id;
  useLearningAttempt(chapter ? "review" : "reading", id, Boolean(id));
  return (
    <>
      <Stack.Screen options={{ headerShown: false }} />
      <ReadingCacheBoundary
        sourceId={id || ""}
        trackingOwner={review ? "review" : "reading"}
        reviewItemId={review ? articleReviewId : undefined}
        preserveReviewReader={Boolean(chapter)}
        isResumeEntry={resume === "1" || Boolean(resume_nonce)}
        includeCollocationBootstrap={shouldUseReadingCollocationBootstrap({
          sourceId: id || "",
          isReviewMode: review,
        })}
        onBack={() => {
          retire();
          router.back();
        }}
      >
        {(reader) => <ReadyReadingScreen reader={reader} />}
      </ReadingCacheBoundary>
    </>
  );
}

function ReadyReadingScreen({ reader }: { reader: CachedMobileReader }) {
  const chapter = useMobileReviewChapter();
  const [selectedHelpSentence, setSelectedHelpSentence] =
    useState<ReviewSentenceHelpTarget | null>(null);
  const [reviewHelpOpen, setReviewHelpOpen] = useState(false);
  const closeReviewHelp = useCallback(() => setReviewHelpOpen(false), []);
  const articleAccepted = useRef(false);
  const reviewTaskKey = chapter?.session.data.current?.task.key;
  const reviewTaskRef = useRef(reviewTaskKey);
  reviewTaskRef.current = reviewTaskKey;
  const { t, formatter, formatMessage } = useI18n();
  const { surfaces, colors, nativeWindFallbacks } = useMobileTheme();
  const {
    id: routeId,
    review_item_id,
    review_mode,
    resume,
    resume_nonce,
    renderer,
    source_title,
    marker_mode,
  } = useLocalSearchParams<{
    id: string;
    review_item_id?: string;
    review_mode?: string;
    resume?: string;
    resume_nonce?: string;
    renderer?: string;
    source_title?: string;
    marker_mode?: string | string[];
  }>();
  const router = useRouter();
  const chapterNavigation = useNavigation();
  const exitReading = useReadingFlowExit();
  const { prepareChapterNavigation, retire: retireNavigation } =
    useReadingNavigationFlow();
  const id = chapter?.session.data.current?.task.unit_id ?? routeId;
  const isContentReviewMode =
    Boolean(chapter) ||
    (review_mode === "content_review" && Boolean(review_item_id));
  const routeMarkerModeEnabled =
    !isContentReviewMode && isReadingMarkerModeRouteEnabled(marker_mode);
  const reviewItemId = chapter
    ? chapter.session.data.current?.task.kind === "reading" &&
      chapter.session.data.current.task.eligible
      ? chapter.session.data.current.task.item_id
      : null
    : review_item_id
      ? Number(review_item_id)
      : null;
  const previewDiagnosticsSourceType =
    id && id.includes(":") ? id.split(":", 1)[0] || "epub" : "epub";

  useEffect(() => {
    const session = ensureReadingPreviewDiagnosticsSession(
      id || "",
      previewDiagnosticsSourceType,
    );
    const sessionKey = session?.key;
    return () => {
      if (sessionKey) {
        void endReadingPreviewDiagnosticsSession("unmount", sessionKey);
      }
    };
  }, [id, previewDiagnosticsSourceType]);

  useEffect(() => {
    if (!id) return;
    trackScreenView("reading_detail", { content_id: id });
  }, [id]);

  const readingCollocationBootstrapEligible =
    isReadingCollocationBootstrapEligible(id || "");
  const readingCollocationBootstrapEnabled =
    shouldUseReadingCollocationBootstrap({
      sourceId: id || "",
      isReviewMode: isContentReviewMode,
    });

  // Hooks
  const { article, isLoading, errorDescriptor, errorCode, tracker, refetch } =
    reader;
  const allSentences = useMemo(
    () => getReadingArticleSentences(article),
    [article],
  );
  const initialCollocationEntries = useMemo(
    () => buildInitialReadingCollocationEntries(article, allSentences),
    [allSentences, article],
  );
  const articleSourceId = useMemo(() => {
    if (article?.source_id) {
      return article.source_id;
    }
    return id || "";
  }, [article?.source_id, id]);
  const collocationCacheScopeKey = useMemo(
    () =>
      getReadingCollocationCacheScopeKey(
        article,
        readingCollocationBootstrapEnabled,
      ),
    [article, readingCollocationBootstrapEnabled],
  );
  const {
    onPageView: trackPageView,
    onSentenceView: trackSentenceView,
    claimProgressOwnership: claimTrackerProgressOwnership,
    setProgressSuppressed: setTrackerProgressSuppressed,
    onWordClick: trackWordClick,
    onInteraction: trackDictionaryInteraction,
    setContentSource: setTrackerContentSource,
    flushProgress,
    flushActivity,
  } = tracker;

  const autoPronounce = useSettingsStore((state) => state.autoPronounce);
  const wordWiseEnabled = useSettingsStore(
    (state) => state.readingWordWiseEnabled,
  );
  const setWordWiseEnabled = useSettingsStore(
    (state) => state.setReadingWordWiseEnabled,
  );
  const wordWiseIncludeUnhighlightedCollocations = useSettingsStore(
    (state) => state.readingWordWiseIncludeUnhighlightedCollocations,
  );
  const wordWiseUserId = useAuthStore((state) => state.user?.id);
  const markerModePrefetchExplanation = useSettingsStore(
    (state) => state.markerModePrefetchExplanation,
  );
  const collocationDisplayLevel = useSettingsStore(
    (state) => state.collocationDisplayLevel || "core",
  );
  const highlightState = useEffectiveHighlightSets();
  const activeWordbookPhraseSet = highlightState.wordbookPhraseSet;
  const {
    collocationStore,
    loadCollocations,
    prefetchCollocations,
    diagnostics: collocationLoaderDiagnostics,
  } = useCollocationLoader({
    enabled: !!article,
    prefetchAhead: 24,
    foregroundDemandPolicy: "serialize",
    publishBatchSize: 5,
    publishCacheVersion: false,
    publishLoading: false,
    initialEntries: initialCollocationEntries,
    cacheScopeKey: collocationCacheScopeKey,
    publishDiagnostics: READING_COLLOCATION_DIAGNOSTICS_ENABLED,
  });
  const readingSentenceStudySourceId = useMemo(
    () => resolveReadingSentenceStudySourceId(article, id),
    [article, id],
  );

  // State
  const [showHighlights, setShowHighlights] = useState(true);
  const [markerModeEnabled, setMarkerModeEnabled] = useState(
    routeMarkerModeEnabled,
  );
  const [modalVisible, setModalVisible] = useState(false);
  const [lookupVisible, setLookupVisible] = useState(false);
  const [tocVisible, setTocVisible] = useState(false);
  const chrome = useReaderChrome(
    articleSourceId,
    tocVisible || Boolean(reader.progressLocalFailure),
  );
  const [toolbarHeight, setToolbarHeight] = useState(56);
  const [lookupItems, setLookupItems] = useState<ReadingLookupItem[]>([]);
  const [renderLookupItems, setRenderLookupItems] = useState<
    ReadingLookupItem[]
  >([]);
  const [masteredLookupTexts, setMasteredLookupTexts] = useState<Set<string>>(
    () => new Set(),
  );
  const [lookupLoadFailed, setLookupLoadFailed] = useState(false);
  const [lookupLoadedSourceId, setLookupLoadedSourceId] = useState("");
  const [lookupHasMore, setLookupHasMore] = useState(false);
  const [isLookupItemsLoading, setIsLookupItemsLoading] = useState(false);
  const [reviewSessionId, setReviewSessionId] = useState<
    number | string | null
  >(null);
  const [reviewActivityItem, setReviewActivityItem] =
    useState<ReviewActivityItem | null>(null);
  const [isReviewSessionLoading, setIsReviewSessionLoading] = useState(false);
  const [isReviewSubmitting, setIsReviewSubmitting] = useState(false);
  const [pendingReviewSignalWrites, setPendingReviewSignalWrites] = useState(0);
  const [reviewSignals, setReviewSignals] = useState<ReadingReviewSignalMap>(
    {},
  );
  const [reviewResumeSentenceIndex, setReviewResumeSentenceIndex] = useState<
    number | null
  >(null);
  const [reviewHighlightCursor, setReviewHighlightCursor] = useState<
    number | null
  >(null);
  const [reviewEvidenceSentenceIndexes, setReviewEvidenceSentenceIndexes] =
    useState<number[] | null>(null);
  const [reviewTargets, setReviewTargets] = useState<ReadingReviewTarget[]>([]);
  const [reviewSheetVisible, setReviewSheetVisible] = useState(false);
  const [reviewDockInset, setReviewDockInset] = useState(96);
  const [suppressedLookupTexts, setSuppressedLookupTexts] = useState<string[]>(
    [],
  );
  const [tocProgressBySourceId, setTocProgressBySourceId] = useState<
    Record<string, ReadingTocProgress>
  >({});
  const [tocUnits, setTocUnits] = useState<ReadingTocUnitItem[]>([]);
  const [tocLoadedSourceItemId, setTocLoadedSourceItemId] = useState("");
  const [tocHasMore, setTocHasMore] = useState(false);
  const [isTocUnitsLoading, setIsTocUnitsLoading] = useState(false);
  const [accessToken, setAccessToken] = useState("");
  const [visibleSentenceIndex, setVisibleSentenceIndex] = useState<
    number | null
  >(null);
  const [activityReadyPageSource, setActivityReadyPageSource] = useState<
    string | null
  >(null);
  const visibleSentenceIndexRef = useRef<number | null>(null);
  const readingReviewContextSequenceRef = useRef(0);
  const readingReviewExitedSessionRef = useRef<string | null>(null);
  visibleSentenceIndexRef.current = visibleSentenceIndex;
  const [richWindowAnchorIndex, setRichWindowAnchorIndex] = useState<
    number | null
  >(null);
  const [interactiveSentenceAnchorIndex, setInteractiveSentenceAnchorIndex] =
    useState<number | null>(null);
  const [criticalSentenceRange, setCriticalSentenceRange] =
    useState<SentenceIndexRange | null>(null);
  const [isRichWindowExpanded, setIsRichWindowExpanded] = useState(false);
  const [isReaderScrolling, setIsReaderScrolling] = useState(false);
  const [isReaderFocused, setIsReaderFocused] = useState(false);
  const {
    recordInteraction: recordArticleReviewInteraction,
    stop: stopArticleReviewActivity,
  } = useMobileReviewActivityTracker({
    item: reviewActivityItem,
    enabled:
      isReaderFocused &&
      isContentReviewMode &&
      reviewActivityItem?.reviewItemId === String(reviewItemId),
  });
  const [restorePhase, setRestorePhaseState] =
    useState<ReaderRestorePhase>("idle");
  const effectiveMarkerModeEnabled = !isContentReviewMode && markerModeEnabled;
  const [wordWiseForeground, setWordWiseForeground] = useState(
    AppState.currentState !== "background",
  );
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) =>
      setWordWiseForeground(state === "active"),
    );
    return () => subscription.remove();
  }, []);
  const {
    data: { controller: wordWise },
  } = useReadingWordWise({
    scopeKey: JSON.stringify([
      getApiBaseUrl(),
      wordWiseUserId,
      articleSourceId,
    ]),
    autoEnabled: wordWiseEnabled === true,
    includeUnhighlightedCollocations:
      wordWiseIncludeUnhighlightedCollocations === true,
    active: isReaderFocused && wordWiseForeground && !isContentReviewMode,
    paused:
      isReaderScrolling || shouldSuppressAnchorReportForRestore(restorePhase),
    onUsageDenied: (error, automatic) => {
      const reason = formatMessage(
        getActionFailureFeedback(error).messageDescriptor,
      );
      showNativeNotice({
        message: automatic
          ? t("reading:wordWise.automaticPaused", { reason })
          : reason,
        tone: "warning",
        placement: "top",
        dedupeKey: "reading-wordwise-denied",
      });
    },
  });

  const handleBookComplete = useCallback(() => {
    retireNavigation();
    exitReading();
  }, [exitReading, retireNavigation]);

  const returnToReadingReview = useCallback(async () => {
    retireNavigation();
    if (isContentReviewMode) {
      const contextSessionId =
        reviewSessionId === null ? null : String(reviewSessionId);
      try {
        await stopArticleReviewActivity("route_exit");
      } catch (error) {
        reportMobileActionFailure(error, {
          operation: "reading_review.activity.flush_on_exit",
          severity: "warning",
        });
      }
      if (
        contextSessionId &&
        readingReviewExitedSessionRef.current !== contextSessionId
      ) {
        readingReviewExitedSessionRef.current = contextSessionId;
        reviewActivity.sessionExited({
          sourceId: "mobile:reading-review",
          reviewSessionId: contextSessionId,
          reviewMode: "reading",
          sequence: ++readingReviewContextSequenceRef.current,
          reviewedItemCount: 0,
          reason: "route_exit",
        });
      }
      setReviewActivityItem(null);
      router.replace(
        (chapter?.route.returnTo ??
          mobileRoutes.tabReview({ tab: "reading" })) as never,
      );
      return;
    }
    router.back();
  }, [
    isContentReviewMode,
    retireNavigation,
    reviewSessionId,
    router,
    stopArticleReviewActivity,
    chapter?.route.returnTo,
  ]);

  const reviewSignalsList = useMemo(
    () => Object.values(reviewSignals),
    [reviewSignals],
  );
  const reviewTargetStudySets = useMemo(() => {
    const items = chapter?.sentence?.currentItem?.highlighted_items;
    return items
      ? {
          wordSet: new Set(
            items
              .filter((text) => !text.includes(" "))
              .map((text) => text.toLowerCase()),
          ),
          phraseSet: new Set(
            items
              .filter((text) => text.includes(" "))
              .map((text) => text.toLowerCase()),
          ),
        }
      : getReadingReviewTargetStudySets(
          isContentReviewMode ? [...reviewTargets, ...reviewSignalsList] : [],
        );
  }, [
    chapter?.sentence,
    isContentReviewMode,
    reviewSignalsList,
    reviewTargets,
  ]);
  const reviewAgendaItems = useMemo(
    () =>
      isContentReviewMode
        ? getReadingReviewTargetAgenda(reviewTargets, reviewSignalsList)
        : [],
    [isContentReviewMode, reviewSignalsList, reviewTargets],
  );

  useEffect(() => {
    setReviewSessionId(null);
    setReviewActivityItem(null);
    setReviewSignals({});
    setReviewTargets([]);
    setReviewResumeSentenceIndex(null);
    setReviewHighlightCursor(null);
    setReviewEvidenceSentenceIndexes(null);
    setReviewSheetVisible(false);
    articleAccepted.current = false;
  }, [id, reviewItemId]);

  useEffect(() => {
    if (
      !isContentReviewMode ||
      reviewItemId === null ||
      !Number.isFinite(reviewItemId) ||
      reviewSessionId !== null ||
      !reader.stateReady ||
      !article
    ) {
      return;
    }

    let cancelled = false;
    setIsReviewSessionLoading(true);
    void readingReviewApi
      .startSession(reviewItemId, {
        content_revision: String(
          article?.metadata?.artifact_key ??
            article?.metadata?.document_revision ??
            "",
        ),
      })
      .then((response) => {
        if (cancelled) return;
        const nextActivityItem = buildArticleReviewActivityItem(
          response,
          reviewItemId,
        );
        if (!nextActivityItem) {
          throw new Error("Incomplete Reading Review session authority");
        }
        const nextSessionId = response.session_id;
        const contextSessionId = String(nextSessionId);
        readingReviewContextSequenceRef.current = 0;
        readingReviewExitedSessionRef.current = null;
        reviewActivity.sessionStarted({
          sourceId: "mobile:reading-review",
          reviewSessionId: contextSessionId,
          reviewMode: "reading",
          sequence: ++readingReviewContextSequenceRef.current,
          initialItemCount: 1,
        });
        setReviewSessionId(nextSessionId);
        setReviewActivityItem(nextActivityItem);
        setReviewSignals(
          Object.fromEntries(
            (response.signals || []).map((signal) => [
              signal.signal_key,
              signal,
            ]),
          ),
        );
        setReviewTargets(response.review_targets || []);
        const progressSentenceIndex =
          typeof response.progress?.sentence_index === "number"
            ? response.progress.sentence_index
            : null;
        const evidenceSentenceIndexes = Array.isArray(
          response.highlight_sentence_indexes,
        )
          ? response.highlight_sentence_indexes
          : null;
        const explicitIndex = chapter?.session.data.explicitSelection
          ? chapter.session.data.current?.sentence_index
          : null;
        const initialSentenceIndex =
          explicitIndex != null &&
          evidenceSentenceIndexes?.includes(explicitIndex)
            ? explicitIndex
            : getReadingReviewResumeSentenceIndex({
                sentenceIndexes: evidenceSentenceIndexes || [],
                progressSentenceIndex,
              });
        setReviewResumeSentenceIndex(initialSentenceIndex);
        setReviewHighlightCursor(
          initialSentenceIndex !== null &&
            (evidenceSentenceIndexes?.includes(initialSentenceIndex) ||
              (evidenceSentenceIndexes === null && !response.resumed))
            ? initialSentenceIndex
            : null,
        );
        setReviewEvidenceSentenceIndexes(evidenceSentenceIndexes);
      })
      .catch((error) => {
        if (!cancelled) {
          setReviewActivityItem(null);
          setReviewTargets([]);
          setReviewEvidenceSentenceIndexes([]);
          setReviewHighlightCursor(null);
          setReviewResumeSentenceIndex(null);
          const feedback = getMobileActionFailureFeedback(
            error,
            {
              titleDescriptor: describeMessage(
                "reading:feedback.reviewUnavailableTitle",
              ),
              messageDescriptor: describeMessage(
                "reading:feedback.reviewUnavailableMessage",
              ),
            },
            { operation: "reading_review.session.start" },
          );
          void showNativeAlert({
            title: feedback.titleDescriptor,
            message: feedback.messageDescriptor,
          });
        }
      })
      .finally(() => {
        if (!cancelled) setIsReviewSessionLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    article,
    isContentReviewMode,
    reviewItemId,
    reviewSessionId,
    reader.stateReady,
  ]);

  const completeContentReview = useCallback(async () => {
    if (
      !isContentReviewMode ||
      reviewItemId === null ||
      reviewSessionId === null
    ) {
      return;
    }
    if (pendingReviewSignalWrites > 0) {
      void showNativeAlert({
        title: describeMessage("reading:feedback.reviewSignalSavingTitle"),
        message: describeMessage("reading:feedback.reviewSignalSavingMessage"),
      });
      return;
    }
    const current = authService.captureRuntimeGuard();
    setIsReviewSubmitting(true);
    try {
      if (!articleAccepted.current) {
        await readingReviewApi.completeSession(reviewSessionId);
        if (!current() || reviewTaskRef.current !== reviewTaskKey) return;
        articleAccepted.current = true;
        playMobileHaptic("complete", current);
        const contextSessionId = String(reviewSessionId);
        readingReviewExitedSessionRef.current = contextSessionId;
        reviewActivity.sessionCompleted({
          sourceId: "mobile:reading-review",
          reviewSessionId: contextSessionId,
          reviewMode: "reading",
          sequence: ++readingReviewContextSequenceRef.current,
          reviewedItemCount: 1,
        });
        try {
          await stopArticleReviewActivity("route_exit");
        } catch (trackerError) {
          reportMobileActionFailure(trackerError, {
            operation: "reading_review.activity.flush",
            severity: "warning",
          });
        }
        setReviewActivityItem(null);
      }
      if (chapter) {
        await chapter.session.actions.advance();
        return;
      }
      const fallbackRoute = mobileRoutes.tabReview({ tab: "reading" });
      let nextRoute = fallbackRoute;
      try {
        const queue = await readingReviewApi.getQueue(2);
        nextRoute = getNextReadingContentReviewRoute(
          queue.items || [],
          reviewItemId,
          fallbackRoute,
        );
      } catch (queueError) {
        reportMobileActionFailure(queueError, {
          operation: "reading_review.next_item.load",
          severity: "warning",
        });
      }
      retireNavigation();
      router.replace(nextRoute as never);
    } catch (error) {
      const feedback = getMobileActionFailureFeedback(
        error,
        {
          titleDescriptor: describeMessage(
            "reading:feedback.reviewNotCompletedTitle",
          ),
          messageDescriptor: describeMessage(
            "reading:feedback.reviewNotCompletedMessage",
          ),
        },
        { operation: "reading_review.session.complete" },
      );
      void showNativeAlert({
        title: feedback.titleDescriptor,
        message: feedback.messageDescriptor,
      });
    } finally {
      setIsReviewSubmitting(false);
    }
  }, [
    chapter,
    isContentReviewMode,
    pendingReviewSignalWrites,
    retireNavigation,
    router,
    reviewItemId,
    reviewSessionId,
    stopArticleReviewActivity,
  ]);

  // Sentence Inspector State
  const [inspectorVisible, setInspectorVisible] = useState(false);
  const [selectedSentence, setSelectedSentence] = useState<string | null>(null);
  const [selectedUnclearInfo, setSelectedUnclearInfo] = useState<any | null>(
    null,
  );

  // Image Lightbox State
  const [lightboxVisible, setLightboxVisible] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<string | null>(null);
  const [lightboxAltText, setLightboxAltText] = useState<string | null>(null);
  const [lightboxCaption, setLightboxCaption] = useState<string | null>(null);

  const rendererRef = useRef<NativeReadingRendererHandle | null>(null);
  const pageRendererRef = useRef<NativePageReadingRendererHandle | null>(null);
  const isMountedRef = useRef(true);
  const lookupNextOffsetRef = useRef(0);
  const lookupLoadedSourceIdRef = useRef("");
  const lookupRequestRef = useRef<Promise<void> | null>(null);
  const lookupLoadGenerationRef = useRef(0);
  const tocNextOffsetRef = useRef(0);
  const tocRequestRef = useRef<Promise<void> | null>(null);
  const tocLoadGenerationRef = useRef(0);
  const diagnosedArticleSourceRef = useRef("");
  const layoutDiagnosticEventCountRef = useRef(0);
  const markerTapModeRef = useRef({
    markerModeEnabled: effectiveMarkerModeEnabled,
    isContentReviewMode,
  });
  const lastKnownSentenceIndexRef = useRef<number | null>(null);
  const pendingInitialResumeRef = useRef<InteractionHandle | null>(null);
  const deferredMarkerHandlesRef = useRef<Set<InteractionHandle>>(new Set());
  const resumedSourceRef = useRef<string | null>(null);
  const provisionalRestoreRef = useRef<{
    requestKey: string;
    sentenceIndex: number;
  } | null>(null);
  const interruptedRestoreKeyRef = useRef<string | null>(null);
  const readerProgressOwnerKeyRef = useRef<string | null>(null);
  const restoreAttemptRef = useRef(0);
  const restorePhaseRef = useRef<ReaderRestorePhase>("idle");
  const restoreSettleCancelRef = useRef<(() => void) | null>(null);
  const didInitialCollocationLoadRef = useRef(false);
  const lastViewportCollocationAnchorRef = useRef<number | null>(null);
  const lastReaderCollocationLoadKeyRef = useRef("");
  const lastViewableCollocationRangeKeyRef = useRef("");
  const isReaderScrollingRef = useRef(false);
  const pendingViewableCollocationRangeRef =
    useRef<PendingReaderCollocationWindow | null>(null);
  const viewableCollocationFlushTimeoutRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  // Words currently in-flight to an explicit mastery PUT.
  // Why: avoid a race where a server-side log refresh runs before the mastery
  // write commits and overwrites the optimistic mastered set with stale data.
  // Confirmed local writes fence older lookup-log reads, never pending requests.
  const locallyMasteredRef = useRef<Set<string>>(new Set());
  const masteryInFlight = useRef<Set<string>>(new Set());

  // List cells can keep older callback props; read marker mode from a ref so
  // toolbar toggles apply immediately without forcing a full list re-render.
  markerTapModeRef.current.markerModeEnabled = effectiveMarkerModeEnabled;
  markerTapModeRef.current.isContentReviewMode = isContentReviewMode;

  const setRestorePhase = useCallback((phase: ReaderRestorePhase) => {
    restorePhaseRef.current = phase;
    setRestorePhaseState((previous) => (previous === phase ? previous : phase));
  }, []);

  const clearPendingReaderCollocationWindow = useCallback(() => {
    pendingViewableCollocationRangeRef.current = null;
    if (viewableCollocationFlushTimeoutRef.current) {
      clearTimeout(viewableCollocationFlushTimeoutRef.current);
      viewableCollocationFlushTimeoutRef.current = null;
    }
  }, []);

  const scheduleDeferredMarkerWork = useCallback((work: () => void) => {
    const handle = InteractionManager.runAfterInteractions(() => {
      deferredMarkerHandlesRef.current.delete(handle);
      const run = () => {
        if (!isMountedRef.current) {
          return;
        }
        work();
      };
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(run);
        return;
      }
      setTimeout(run, 0);
    });
    deferredMarkerHandlesRef.current.add(handle);
    return handle;
  }, []);

  // Cleanup audio on unmount
  useEffect(() => {
    return () => {
      isMountedRef.current = false;
      deferredMarkerHandlesRef.current.forEach((handle) => handle.cancel?.());
      deferredMarkerHandlesRef.current.clear();
      clearPendingReaderCollocationWindow();
      restoreSettleCancelRef.current?.();
      restoreSettleCancelRef.current = null;
    };
  }, [clearPendingReaderCollocationWindow]);

  const lookupSourceTitle = useMemo(() => {
    const routeTitle = source_title?.trim();
    if (routeTitle) return routeTitle;
    const metadataTitle = article?.metadata?.source_title;
    if (typeof metadataTitle === "string" && metadataTitle.trim()) {
      return metadataTitle.trim();
    }
    const filename = article?.metadata?.filename;
    return typeof filename === "string"
      ? getReadingDisplayFilename(filename)
      : null;
  }, [
    article?.metadata?.filename,
    article?.metadata?.source_title,
    source_title,
  ]);

  const rawTocItems = useMemo<EpubTocItem[]>(
    () => (Array.isArray(article?.metadata?.toc) ? article.metadata.toc : []),
    [article?.metadata?.toc],
  );
  const tocSourceItemId = useMemo(() => {
    const value =
      article?.metadata?.source_item_id || article?.metadata?.filename;
    return typeof value === "string" ? value.trim() : "";
  }, [article?.metadata?.filename, article?.metadata?.source_item_id]);
  const tocItems = useMemo<EpubTocItem[]>(
    () =>
      buildEnrichedEpubToc(
        rawTocItems,
        tocLoadedSourceItemId === tocSourceItemId ? tocUnits : [],
        { formatter, t },
      ),
    [
      formatter,
      rawTocItems,
      t,
      tocLoadedSourceItemId,
      tocSourceItemId,
      tocUnits,
    ],
  );
  const tocNavigableCount = useMemo(
    () => countNavigableEpubTocItems(tocItems),
    [tocItems],
  );
  const adjacentTocSections = useMemo(() => {
    const fallback = getAdjacentNavigableEpubTocItems(
      tocItems,
      articleSourceId,
    );
    const navigation = article?.reader_bootstrap?.navigation;
    if (!navigation) {
      // A sparse publisher TOC is not a physical PAGE sequence. Until the
      // existing indexed bootstrap arrives, do not skip a background page.
      return article?.blocks?.some(
        (block) =>
          block.type === "image" &&
          block.semantic_role === "fixed_layout_background",
      )
        ? { previous: null, next: null }
        : fallback;
    }
    const toNeighbor = (
      item: { source_id: string; title: string } | null | undefined,
    ) =>
      item
        ? {
            item: {
              id: item.source_id,
              title: item.title,
              source_id: item.source_id,
            },
            sourceId: item.source_id,
          }
        : null;
    return {
      previous: toNeighbor(navigation.previous),
      next: toNeighbor(navigation.next),
    };
  }, [
    article?.blocks,
    article?.reader_bootstrap?.navigation,
    articleSourceId,
    tocItems,
  ]);

  const loadTocUnits = useCallback(
    async (options: { append?: boolean } = {}) => {
      if (!tocSourceItemId) return;
      if (tocRequestRef.current) return tocRequestRef.current;

      const append = options.append === true;
      const sourceItemId = tocSourceItemId;
      const generation = tocLoadGenerationRef.current;
      const admitted = authService.captureLocalAdmissionGuard();
      const current = () =>
        admitted() && generation === tocLoadGenerationRef.current;
      const offset = append ? tocNextOffsetRef.current : 0;
      let request: Promise<void>;
      request = (async () => {
        setIsTocUnitsLoading(true);
        try {
          const response = (await readingApi.getArticlesWithStatus(
            sourceItemId,
            {
              limit: READING_TOC_UNITS_PAGE_SIZE,
              offset,
              mode: "reading",
            },
          )) as {
            units?: ReadingUnitProgressItem[];
            offset?: number;
            has_more?: boolean;
          };
          if (!current()) return;

          const page = Array.isArray(response.units) ? response.units : [];
          const titledPage = page.filter(
            (unit): unit is ReadingTocUnitItem =>
              typeof unit.title === "string" && unit.title.trim().length > 0,
          );
          setTocUnits((previous) => {
            const merged = new Map<string, ReadingTocUnitItem>();
            if (append) {
              previous.forEach((unit) =>
                merged.set(
                  unit.source_id || `index:${String(unit.index)}`,
                  unit,
                ),
              );
            }
            titledPage.forEach((unit) =>
              merged.set(unit.source_id || `index:${String(unit.index)}`, unit),
            );
            return Array.from(merged.values());
          });
          const pageProgress = buildReadingTocProgressBySourceId(page);
          setTocProgressBySourceId((previous) =>
            append ? { ...previous, ...pageProgress } : pageProgress,
          );
          const responseOffset = Number.isFinite(Number(response.offset))
            ? Number(response.offset)
            : offset;
          tocNextOffsetRef.current = responseOffset + page.length;
          setTocHasMore(
            Boolean(
              response.has_more ?? page.length === READING_TOC_UNITS_PAGE_SIZE,
            ),
          );
          setTocLoadedSourceItemId(sourceItemId);
        } catch (error) {
          if (!current()) return;
          reportMobileActionFailure(error, {
            operation: append
              ? "reading.toc_progress.load_more"
              : "reading.toc_progress.load",
            severity: "warning",
          });
        } finally {
          if (current()) {
            setIsTocUnitsLoading(false);
          }
        }
      })().finally(() => {
        if (tocRequestRef.current === request) {
          tocRequestRef.current = null;
        }
      });
      tocRequestRef.current = request;
      return request;
    },
    [tocSourceItemId],
  );

  useEffect(() => {
    tocLoadGenerationRef.current += 1;
    tocRequestRef.current = null;
    tocNextOffsetRef.current = 0;
    setTocProgressBySourceId({});
    setTocUnits([]);
    setTocLoadedSourceItemId("");
    setTocHasMore(false);
    setIsTocUnitsLoading(false);
  }, [tocSourceItemId]);

  useEffect(() => {
    if (
      !tocVisible ||
      !tocSourceItemId ||
      tocLoadedSourceItemId === tocSourceItemId
    ) {
      return;
    }
    void loadTocUnits();
  }, [loadTocUnits, tocLoadedSourceItemId, tocSourceItemId, tocVisible]);

  const suppressedLookupTextSet = useMemo(
    () => new Set(suppressedLookupTexts),
    [suppressedLookupTexts],
  );

  const sentenceIndexResolver = useMemo(
    () => createReadingSentenceIndexResolver(allSentences),
    [allSentences],
  );
  const resolveSentenceIndex = sentenceIndexResolver.resolve;
  const findUniqueSentenceIndex = sentenceIndexResolver.findUnique;

  const loadLookupItems = useCallback(
    async (
      sourceId: string,
      options: { append?: boolean; loadAll?: boolean } = {},
    ) => {
      const normalizedSourceId = sourceId.trim();
      if (!normalizedSourceId) {
        setLookupItems([]);
        setRenderLookupItems([]);
        setMasteredLookupTexts(new Set());
        setLookupLoadFailed(false);
        setLookupLoadedSourceId("");
        setLookupHasMore(false);
        lookupLoadedSourceIdRef.current = "";
        lookupNextOffsetRef.current = 0;
        return;
      }

      if (lookupRequestRef.current) {
        return lookupRequestRef.current;
      }

      const append =
        options.append === true &&
        lookupLoadedSourceIdRef.current === normalizedSourceId;
      const requestGeneration = lookupLoadGenerationRef.current;
      let requestPromise: Promise<void>;
      requestPromise = (async () => {
        setIsLookupItemsLoading(true);
        try {
          const limit = READING_LOOKUP_LOG_PAGE_SIZE;
          let offset = append ? lookupNextOffsetRef.current : 0;
          const logs: ReadingLookupLogItem[] = [];
          let hasMore = false;

          while (true) {
            const params = new URLSearchParams({
              source_id: normalizedSourceId,
              limit: String(limit),
              offset: String(offset),
            });
            const scope = getReadingLookupLogScope(normalizedSourceId);
            if (scope !== "unit") {
              params.set("scope", scope);
            }
            const page = (await apiGet(
              `/api/vocabulary/logs?${params.toString()}`,
            )) as ReadingLookupLogItem[];
            if (requestGeneration !== lookupLoadGenerationRef.current) return;
            logs.push(...page);
            offset += page.length;
            hasMore = shouldFetchNextLookupLogPage(page.length, limit);
            if (!options.loadAll || !hasMore) break;
          }

          const confirmedMastered = locallyMasteredRef.current;
          const baseMapped = filterOutMasteredLookupItems(
            mapReadingLookupLogsToItems(
              logs,
              findUniqueSentenceIndex,
              sourceId,
            ),
          );
          const mapped =
            confirmedMastered.size === 0
              ? baseMapped
              : baseMapped.filter((item) => {
                  const normalized = item.text
                    .toLowerCase()
                    .trim()
                    .replace(/\s+/g, " ");
                  return !confirmedMastered.has(normalized);
                });
          setLookupItems((prev) =>
            append ? mergeLookupItems(prev, mapped) : mapped,
          );

          if (options.loadAll) {
            const serverMasteredTexts = getMasteredLookupTexts(logs);
            const masteredTexts =
              confirmedMastered.size === 0
                ? serverMasteredTexts
                : new Set<string>([
                    ...serverMasteredTexts,
                    ...confirmedMastered,
                  ]);
            // Article review needs the complete historical overlay. Normal
            // Reading keeps drawer history out of the render-critical model.
            startTransition(() => {
              setRenderLookupItems((prev) =>
                areLookupItemsEqual(prev, mapped) ? prev : mapped,
              );
              setMasteredLookupTexts((prev) =>
                areStringSetsEqual(prev, masteredTexts) ? prev : masteredTexts,
              );
            });
          }
          setLookupLoadFailed(false);
          setLookupLoadedSourceId(normalizedSourceId);
          setLookupHasMore(hasMore);
          lookupLoadedSourceIdRef.current = normalizedSourceId;
          lookupNextOffsetRef.current = offset;
        } catch (error) {
          if (requestGeneration !== lookupLoadGenerationRef.current) return;
          reportMobileActionFailure(error, {
            operation: append
              ? "reading.lookup_history.load_more"
              : "reading.lookup_history.load",
            severity: "warning",
          });
          setLookupLoadFailed(true);
          setLookupLoadedSourceId(normalizedSourceId);
          lookupLoadedSourceIdRef.current = normalizedSourceId;
        } finally {
          if (requestGeneration === lookupLoadGenerationRef.current) {
            setIsLookupItemsLoading(false);
          }
        }
      })().finally(() => {
        if (lookupRequestRef.current === requestPromise) {
          lookupRequestRef.current = null;
        }
      });
      lookupRequestRef.current = requestPromise;
      return requestPromise;
    },
    [findUniqueSentenceIndex],
  );

  const handleLookupLogged = useCallback(
    (payload: LookupLoggedPayload) => {
      // Article (content) review lookups are session-only. Never auto-add them
      // to the global review queue or refresh the global vocabulary log list;
      // only the collected reading_review_token signals are recorded on
      // completion. onLookupLogged still fires when logging is disabled, so the
      // guard lives here as well as on the explainer's logLookups option.
      if (isContentReviewMode) {
        return;
      }
      const sourceId = (payload.sourceId || articleSourceId || "").trim();
      if (!sourceId || sourceId !== articleSourceId.trim()) {
        return;
      }
      const text = (payload.selectedText || payload.lookupWord).trim();
      if (!text) return;
      const sentence = payload.contextSentence || "";
      const sentenceIndex =
        typeof payload.sentenceIndex === "number"
          ? payload.sentenceIndex
          : resolveSentenceIndex(sentence);
      const optimisticLookup = {
        key:
          typeof payload.id === "number"
            ? `id:${payload.id}`
            : `lookup:${sourceId}:${sentenceIndex}:${text.toLowerCase()}`,
        id: payload.id,
        text,
        sentence,
        sentenceIndex,
        sourceId,
      };
      // Persisted history remains lazy; only the explicit new lookup is added
      // to the render model after dictionary interaction settles.
      scheduleDeferredMarkerWork(() => {
        setLookupItems((prev) => upsertLookupItem(prev, optimisticLookup));
        startTransition(() => {
          setRenderLookupItems((prev) =>
            upsertLookupItem(prev, optimisticLookup),
          );
        });
        setLookupLoadFailed(false);
      });
    },
    [
      articleSourceId,
      isContentReviewMode,
      resolveSentenceIndex,
      scheduleDeferredMarkerWork,
    ],
  );

  const explainer = useWordExplainer({
    onLookupLogged: handleLookupLogged,
    logLookups: !isContentReviewMode,
    contentRevision: String(
      article?.metadata?.artifact_key ??
        article?.metadata?.document_revision ??
        "",
    ),
  });
  const activityRecentLookups = useMemo(
    () =>
      selectLatestReadingLookupHistory(
        lookupItems.map((item) => ({
          term: item.text,
          sentenceIndex: item.sentenceIndex,
          sentenceText: item.sentence,
          sourceId: item.sourceId,
          createdAt: item.lastLookedUpAt || item.createdAt,
        })),
      ) || [],
    [lookupItems],
  );
  const readingActivityContribution = useMemo(
    () =>
      articleSourceId && allSentences.length > 0
        ? createReadingActivityContribution({
            id: "mobile:reading",
            platform: "mobile",
            title: article?.title || t("reading:title"),
            priority: 50,
            resource: {
              type: "article",
              id: articleSourceId,
              title: article?.title,
              sourceId: article?.source_id || articleSourceId,
              sourceTitle: lookupSourceTitle || undefined,
            },
            sentences: allSentences,
            sentenceCount: allSentences.length,
            visibleRange:
              visibleSentenceIndex !== null
                ? {
                    start: Math.max(0, visibleSentenceIndex - 1),
                    end: Math.min(
                      allSentences.length - 1,
                      visibleSentenceIndex + 1,
                    ),
                  }
                : undefined,
            selectedLookup: explainer.selectedWord
              ? {
                  term: explainer.selectedWord,
                  sentenceIndex: visibleSentenceIndex ?? undefined,
                  sentenceText: explainer.currentSentenceContext,
                  sourceId: articleSourceId,
                }
              : undefined,
            recentLookups: activityRecentLookups,
            mode: isContentReviewMode ? "review" : "article",
          })
        : null,
    [
      allSentences,
      article?.source_id,
      article?.title,
      articleSourceId,
      explainer.currentSentenceContext,
      explainer.selectedWord,
      isContentReviewMode,
      activityRecentLookups,
      lookupSourceTitle,
      visibleSentenceIndex,
      t,
    ],
  );

  useFocusedActivitySource(
    "mobile:reading",
    readingActivityContribution
      ? {
          contribution: readingActivityContribution,
          role: "primary",
          attention: "focused",
          signature: `${articleSourceId}:${visibleSentenceIndex ?? ""}:${explainer.selectedWord || ""}:${isContentReviewMode ? "review" : "article"}:${activityRecentLookups
            .map(
              (lookup) =>
                `${lookup.term}:${lookup.sentenceIndex ?? ""}:${lookup.createdAt || ""}`,
            )
            .join("|")}`,
        }
      : null,
  );

  const explainWordClick = explainer.openLookup;
  const prefetchContextExplanation = explainer.prefetchContextExplanation;
  const closeWordInspector = explainer.closeInspector;
  useEffect(() => {
    if (!chapter) return;
    setReviewHelpOpen(false);
    setSelectedHelpSentence(null);
    setModalVisible(false);
    setPendingReviewSignalWrites(0);
    closeWordInspector();
  }, [reviewTaskKey, closeWordInspector]);

  // Article review lookups are session-only and never written to the global
  // vocabulary log (see handleLookupLogged + logLookups). Feed both the
  // persisted review targets and newly collected signals into the render
  // article without adding either group to normal-reading lookup history.
  const reviewTargetLookupItems = useMemo<ReadingLookupItem[]>(() => {
    if (!isContentReviewMode) {
      return [];
    }
    return reviewTargets.map((target) => ({
      key: `review-target:${target.query_type}:${target.sentence_index}:${target.normalized_query}`,
      text: target.normalized_query,
      sentence: target.sentence_text,
      sentenceIndex: target.sentence_index,
      sourceId: articleSourceId,
      createdAt: "",
      count: 1,
    }));
  }, [articleSourceId, isContentReviewMode, reviewTargets]);

  const reviewSignalLookupItems = useMemo<ReadingLookupItem[]>(() => {
    if (!isContentReviewMode) {
      return [];
    }
    return reviewSignalsToLookupItems(reviewSignalsList, articleSourceId);
  }, [articleSourceId, isContentReviewMode, reviewSignalsList]);

  const effectiveLookupItems = useMemo(() => {
    const reviewOverlayItems = [
      ...reviewTargetLookupItems,
      ...reviewSignalLookupItems,
    ];
    return reviewOverlayItems.length > 0
      ? [...renderLookupItems, ...reviewOverlayItems]
      : renderLookupItems;
  }, [renderLookupItems, reviewSignalLookupItems, reviewTargetLookupItems]);
  const reviewHighlightSentenceIndexes = useMemo(() => {
    if (!isContentReviewMode) return [];
    if (chapter) {
      const matching = new Set(
        chapter.session.data.items
          .filter((entry) => entry.task.key === reviewTaskKey)
          .map((entry) => entry.sentence_index),
      );
      return getReadingReviewHighlightSentenceIndexes(
        reviewTargets
          .filter(
            (target) =>
              allSentences[target.sentence_index] === target.sentence_text &&
              (!chapter.route.scope.query ||
                matching.has(target.sentence_index)),
          )
          .map((target) => ({ sentenceIndex: target.sentence_index })),
        allSentences.length,
      );
    }
    const baselineItems =
      reviewEvidenceSentenceIndexes === null
        ? renderLookupItems
        : reviewEvidenceSentenceIndexes.map((sentenceIndex) => ({
            sentenceIndex,
          }));
    return getReadingReviewHighlightSentenceIndexes(
      [...baselineItems, ...reviewSignalLookupItems],
      allSentences.length,
    );
  }, [
    allSentences.length,
    isContentReviewMode,
    renderLookupItems,
    reviewEvidenceSentenceIndexes,
    reviewSignalLookupItems,
    chapter,
    reviewTaskKey,
    reviewTargets,
    allSentences,
  ]);
  const reviewHighlightNavigationTargets = useMemo(
    () => ({
      previous: getReadingReviewHighlightNavigationTarget({
        sentenceIndexes: reviewHighlightSentenceIndexes,
        currentSentenceIndex: visibleSentenceIndex,
        navigatedSentenceIndex: reviewHighlightCursor,
        direction: "up",
      }),
      next: getReadingReviewHighlightNavigationTarget({
        sentenceIndexes: reviewHighlightSentenceIndexes,
        currentSentenceIndex: visibleSentenceIndex,
        navigatedSentenceIndex: reviewHighlightCursor,
        direction: "down",
      }),
    }),
    [
      reviewHighlightCursor,
      reviewHighlightSentenceIndexes,
      visibleSentenceIndex,
    ],
  );

  const renderArticle = useMemo(
    () =>
      buildReadingRenderArticle(
        article,
        effectiveLookupItems,
        suppressedLookupTextSet,
        highlightState,
      ),
    [article, effectiveLookupItems, highlightState, suppressedLookupTextSet],
  );
  const effectiveKnownWords = useMemo(
    () =>
      new Set([
        ...masteredLookupTexts,
        ...highlightState.masteredWordSet,
        ...highlightState.masteredPhraseSet,
      ]),
    [
      highlightState.masteredPhraseSet,
      highlightState.masteredWordSet,
      masteredLookupTexts,
    ],
  );

  const readerChromeState = useMemo(
    () => getMobileReaderChromeState(renderArticle),
    [renderArticle],
  );
  const isPageReader = readerChromeState.readerMode === "page";

  const resumeAnchor = useMemo(
    () => (isContentReviewMode ? null : getResumeAnchor(article)),
    [article, isContentReviewMode],
  );
  const resumeSentenceIndex = isContentReviewMode
    ? reviewResumeSentenceIndex
    : resumeAnchor?.kind === "sentence"
      ? resumeAnchor.index
      : null;
  const resumePageIndex =
    resumeAnchor?.kind === "page" ? resumeAnchor.index : null;
  const resumeNonce = typeof resume_nonce === "string" ? resume_nonce : "";
  const isContinueResumeRequest = resume === "1" || Boolean(resumeNonce);
  const shouldUsePinnedReadingRenderer =
    !chapter &&
    shouldUsePinnedReadingRendererForRoute({
      isPageReader,
      requestedRenderer: renderer,
      isContinueResumeRequest,
    });
  const isWaitingForReviewSessionPosition =
    isContentReviewMode &&
    reviewItemId !== null &&
    (reviewEvidenceSentenceIndexes === null ||
      reviewResumeSentenceIndex !== null);

  useEffect(() => {
    if (!isContentReviewMode || reviewResumeSentenceIndex === null) return;
    const targetSentenceIndex = reviewResumeSentenceIndex;
    const markReviewPositioned = () => {
      setReviewResumeSentenceIndex((current) =>
        current === targetSentenceIndex ? null : current,
      );
    };
    const startJump = () =>
      jumpToReadingReviewSentence({
        renderer: rendererRef.current,
        sentenceIndex: targetSentenceIndex,
        animated: false,
        onSettled: markReviewPositioned,
      });

    // The session anchor arrives after the FlatList has mounted. Materialize
    // its owner row immediately instead of waiting behind route interactions;
    // otherwise an unmounted target can leave this screen on Opening review.
    if (startJump()) {
      return;
    }

    const retryTimer = setTimeout(() => {
      if (!startJump()) {
        markReviewPositioned();
      }
    }, 0);
    return () => clearTimeout(retryTimer);
  }, [isContentReviewMode, reviewResumeSentenceIndex]);

  useEffect(() => {
    if (
      reviewResumeSentenceIndex !== null &&
      visibleSentenceIndex === reviewResumeSentenceIndex
    ) {
      setReviewResumeSentenceIndex(null);
    }
  }, [reviewResumeSentenceIndex, visibleSentenceIndex]);

  useEffect(() => {
    if (
      !isContentReviewMode ||
      reviewSessionId === null ||
      reviewResumeSentenceIndex !== null ||
      !articleSourceId
    ) {
      return;
    }
    const progressSentenceIndex = reviewHighlightCursor ?? visibleSentenceIndex;
    const timeoutId = setTimeout(() => {
      void readingReviewApi
        .saveProgress(reviewSessionId, progressSentenceIndex, articleSourceId)
        .catch((error) => {
          reportMobileActionFailure(error, {
            operation: "reading_review.progress.save",
            severity: "warning",
          });
        });
    }, 800);
    return () => clearTimeout(timeoutId);
  }, [
    isContentReviewMode,
    reviewHighlightCursor,
    reviewResumeSentenceIndex,
    reviewSessionId,
    visibleSentenceIndex,
    articleSourceId,
  ]);

  useEffect(() => {
    isReaderScrollingRef.current = false;
    setIsReaderScrolling(false);
    clearPendingReaderCollocationWindow();
    lastViewableCollocationRangeKeyRef.current = "";
  }, [articleSourceId, clearPendingReaderCollocationWindow, isPageReader]);

  const restoreRequestKey = useMemo(() => {
    const normalizedSourceId = articleSourceId.trim();
    if (!normalizedSourceId) {
      return "";
    }
    if (!isContinueResumeRequest) {
      return normalizedSourceId;
    }
    return `${normalizedSourceId}:continue:${resumeNonce || "resume"}`;
  }, [articleSourceId, isContinueResumeRequest, resumeNonce]);
  const claimReaderProgressOwnership = useCallback(() => {
    claimTrackerProgressOwnership();
    const normalizedSourceId = articleSourceId.trim();
    const appliedRestoreKey = restoreRequestKey || normalizedSourceId;
    if (appliedRestoreKey) {
      readerProgressOwnerKeyRef.current = appliedRestoreKey;
    }
  }, [articleSourceId, restoreRequestKey, claimTrackerProgressOwnership]);

  useEffect(() => {
    readerProgressOwnerKeyRef.current = null;
  }, [restoreRequestKey]);

  useEffect(() => {
    setLookupVisible(false);
    setMarkerModeEnabled(routeMarkerModeEnabled);
    setLookupItems([]);
    setRenderLookupItems([]);
    setMasteredLookupTexts(new Set());
    setLookupLoadFailed(false);
    setLookupLoadedSourceId("");
    setSuppressedLookupTexts([]);
    setReviewSignals({});
    setVisibleSentenceIndex(null);
    setRichWindowAnchorIndex(null);
    setInteractiveSentenceAnchorIndex(null);
    setCriticalSentenceRange(null);
    setIsRichWindowExpanded(false);
    setIsReaderScrolling(false);
    pendingInitialResumeRef.current?.cancel?.();
    pendingInitialResumeRef.current = null;
    lastKnownSentenceIndexRef.current = null;
    didInitialCollocationLoadRef.current = false;
    lastViewportCollocationAnchorRef.current = null;
    lastReaderCollocationLoadKeyRef.current = "";
    lastViewableCollocationRangeKeyRef.current = "";
    resumedSourceRef.current = null;
    provisionalRestoreRef.current = null;
    interruptedRestoreKeyRef.current = null;
    restoreAttemptRef.current += 1;
    setRestorePhase("idle");
    restoreSettleCancelRef.current?.();
    restoreSettleCancelRef.current = null;
  }, [articleSourceId, routeMarkerModeEnabled, setRestorePhase]);

  useFocusEffect(
    useCallback(() => {
      setIsReaderFocused(true);
      return () => {
        setIsReaderFocused(false);
        flushReadingOnBlur({ flushProgress, flushActivity });
      };
    }, [flushActivity, flushProgress]),
  );

  useEffect(() => {
    let cancelled = false;

    if (!articleSourceId) {
      primeAuthenticatedSseHeaderFromToken(null);
      setAccessToken("");
      return () => {
        cancelled = true;
      };
    }

    const loadAccessToken = async () => {
      try {
        const token = await authService.getAccessToken();
        if (!cancelled) {
          const trimmedToken = token?.trim() || "";
          primeAuthenticatedSseHeaderFromToken(trimmedToken);
          setAccessToken(trimmedToken);
        }
      } catch (error) {
        if (!cancelled) {
          reportMobileActionFailure(error, {
            operation: "reading.contextual_lookup.authentication",
            severity: "warning",
          });
          primeAuthenticatedSseHeaderFromToken(null);
          setAccessToken("");
        }
      }
    };

    void loadAccessToken();

    return () => {
      cancelled = true;
    };
  }, [articleSourceId]);

  const isArticleFetchSettled = Boolean(
    article && articleSourceId.trim() && reader.stateReady,
  );

  useEffect(() => {
    lookupLoadGenerationRef.current += 1;
    lookupRequestRef.current = null;
    layoutDiagnosticEventCountRef.current = 0;
    diagnosedArticleSourceRef.current = "";
    lookupLoadedSourceIdRef.current = "";
    lookupNextOffsetRef.current = 0;
    setLookupLoadedSourceId("");
    setLookupHasMore(false);
    setLookupLoadFailed(false);
    setLookupItems([]);
    setRenderLookupItems([]);
    setMasteredLookupTexts(new Set());
  }, [articleSourceId]);

  useEffect(() => {
    if (!article || !isArticleFetchSettled || !articleSourceId) return;
    if (isContentReviewMode) {
      if (lookupLoadedSourceId !== articleSourceId.trim()) {
        void loadLookupItems(articleSourceId, { loadAll: true });
      }
      return;
    }
    if (lookupVisible && lookupLoadedSourceId !== articleSourceId.trim()) {
      void loadLookupItems(articleSourceId);
    }
  }, [
    article,
    articleSourceId,
    isArticleFetchSettled,
    isContentReviewMode,
    loadLookupItems,
    lookupLoadedSourceId,
    lookupVisible,
  ]);

  useEffect(() => {
    if (
      !article ||
      !isArticleFetchSettled ||
      diagnosedArticleSourceRef.current === articleSourceId
    ) {
      return;
    }
    diagnosedArticleSourceRef.current = articleSourceId;
    const blocks = Array.isArray(article.blocks) ? article.blocks : [];
    const resumeAnchor = article.metadata?.resume_anchor as
      { kind?: string; index?: number } | undefined;
    const collocationSnapshot = article.collocation_bootstrap;
    recordReadingPreviewDiagnostic("article.ready", {
      elapsedMs: article.readerDiagnostics?.bundleRequestDurationMs,
      dimensions: {
        source_type: article.source_type || previewDiagnosticsSourceType,
        anchor_kind: resumeAnchor?.kind,
        collocation_mode: readingCollocationBootstrapEnabled ? "on" : "off",
      },
      measurements: {
        block_count: blocks.length,
        sentence_count: allSentences.length,
        image_count: blocks.filter((block) => block.type === "image").length,
        char_count: allSentences.reduce(
          (total, sentence) => total + sentence.length,
          0,
        ),
        restore_anchor_index: resumeAnchor?.index,
        collocation_cache_hits: collocationSnapshot?.cache_hit_count,
        collocation_cache_misses: collocationSnapshot?.cache_miss_count,
        collocation_seeded_count: collocationSnapshot?.entries.length,
      },
    });

    const paintStartedAt = Date.now();
    const firstFrame = requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        recordReadingPreviewDiagnostic("article.first_paint", {
          elapsedMs: Date.now() - paintStartedAt,
          measurements: {
            visible_sentence_index: visibleSentenceIndexRef.current,
          },
        });
      });
    });
    return () => cancelAnimationFrame(firstFrame);
  }, [
    allSentences,
    article,
    articleSourceId,
    isArticleFetchSettled,
    previewDiagnosticsSourceType,
    readingCollocationBootstrapEnabled,
  ]);

  useEffect(() => {
    recordReadingPreviewDiagnostic("restore.phase", {
      dimensions: { phase: restorePhase },
      measurements: {
        visible_sentence_index: visibleSentenceIndexRef.current,
      },
    });
  }, [restorePhase]);

  useEffect(() => {
    recordReadingPreviewDiagnostic("collocation.state", {
      dimensions: {
        collocation_mode: readingCollocationBootstrapEnabled ? "on" : "off",
      },
      measurements: {
        seeded_count: collocationLoaderDiagnostics.initialEntryCount,
        request_count: collocationLoaderDiagnostics.foregroundRequestCount,
        publish_count: collocationLoaderDiagnostics.publishWaveCount,
      },
    });
  }, [
    collocationLoaderDiagnostics.foregroundRequestCount,
    collocationLoaderDiagnostics.initialEntryCount,
    collocationLoaderDiagnostics.publishWaveCount,
    readingCollocationBootstrapEnabled,
  ]);

  useEffect(() => {
    if (!lookupVisible) return;
    recordReadingPreviewDiagnostic("lookup.drawer", {
      dimensions: { phase: "open" },
      measurements: {
        item_count: lookupItems.length,
        has_more: lookupHasMore,
        loading: isLookupItemsLoading,
      },
    });
  }, [isLookupItemsLoading, lookupHasMore, lookupItems.length, lookupVisible]);

  useEffect(() => {
    if (!tocVisible) return;
    recordReadingPreviewDiagnostic("toc.drawer", {
      dimensions: { phase: "open" },
      measurements: {
        unit_count: tocUnits.length,
        navigable_count: tocNavigableCount,
        loaded: tocLoadedSourceItemId === tocSourceItemId,
      },
    });
  }, [
    tocLoadedSourceItemId,
    tocNavigableCount,
    tocSourceItemId,
    tocUnits.length,
    tocVisible,
  ]);

  useEffect(() => {
    if (!errorDescriptor) return;
    recordReadingPreviewDiagnostic("article.error", {
      dimensions: {
        error_kind: "ArticleLoadError",
      },
    });
  }, [errorDescriptor]);

  const readerBootstrapReady = isArticleFetchSettled;
  const recordActiveLearning = useActiveLearning(
    readerBootstrapReady &&
      !shouldSuppressAnchorReportForRestore(restorePhase) &&
      !isWaitingForReviewSessionPosition &&
      (isPageReader
        ? activityReadyPageSource === articleSourceId
        : visibleSentenceIndex !== null),
    articleSourceId,
  );
  const lookupCountHint = Math.max(
    lookupItems.length,
    Number(article?.reader_bootstrap?.lookup.count || 0),
  );
  const lookupCountLabel = article?.reader_bootstrap?.lookup.capped
    ? `${lookupCountHint}+`
    : String(lookupCountHint);
  const isInitialLookupItemsLoading =
    isLookupItemsLoading && lookupItems.length === 0;

  const fallbackReason =
    isLoading && !article
      ? "article-loading"
      : !article
        ? "missing-article"
        : "ready";

  useEffect(() => {
    const normalizedSourceId = articleSourceId.trim();
    if (isPageReader || !readerBootstrapReady || !normalizedSourceId) {
      setIsRichWindowExpanded(false);
      setRichWindowAnchorIndex(null);
      return;
    }

    setIsRichWindowExpanded(false);
    let cancelled = false;
    const handle = InteractionManager.runAfterInteractions(() => {
      const expand = () => {
        if (cancelled) return;
        setIsRichWindowExpanded(true);
      };
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(expand);
      } else {
        setTimeout(expand, 0);
      }
    });

    return () => {
      cancelled = true;
      handle.cancel?.();
    };
  }, [articleSourceId, isPageReader, readerBootstrapReady]);

  useEffect(() => {
    if (isPageReader || visibleSentenceIndex === null) {
      return;
    }

    if (!isRichWindowExpanded) {
      setRichWindowAnchorIndex((previous) =>
        previous === visibleSentenceIndex ? previous : visibleSentenceIndex,
      );
      return;
    }

    if (isReaderScrolling) {
      return;
    }

    const handle = setTimeout(() => {
      startTransition(() => {
        setRichWindowAnchorIndex((previous) =>
          previous === visibleSentenceIndex ? previous : visibleSentenceIndex,
        );
      });
    }, RICH_WINDOW_SETTLE_DELAY_MS);

    return () => {
      clearTimeout(handle);
    };
  }, [
    isPageReader,
    isReaderScrolling,
    isRichWindowExpanded,
    visibleSentenceIndex,
  ]);

  const handleReaderScrollActivityChange = useCallback(
    (isScrolling: boolean) => {
      if (isScrolling) {
        recordArticleReviewInteraction();
        recordActiveLearning();
      }
      isReaderScrollingRef.current = isScrolling;
      if (isScrolling && viewableCollocationFlushTimeoutRef.current) {
        clearTimeout(viewableCollocationFlushTimeoutRef.current);
        viewableCollocationFlushTimeoutRef.current = null;
      }
      setIsReaderScrolling((previous) =>
        previous === isScrolling ? previous : isScrolling,
      );
    },
    [recordArticleReviewInteraction, recordActiveLearning],
  );

  useEffect(() => {
    if (isPageReader || isReaderScrolling || visibleSentenceIndex === null) {
      return;
    }

    setInteractiveSentenceAnchorIndex((previous) =>
      previous === visibleSentenceIndex ? previous : visibleSentenceIndex,
    );
  }, [isPageReader, isReaderScrolling, visibleSentenceIndex]);

  const loadReaderCollocationWindowAtIndex = useCallback(
    (
      sentenceIndex: number | null | undefined,
      options: { reason?: string; scope?: "full" | "near" } = {},
    ) => {
      if (isPageReader || !allSentences.length) {
        return;
      }

      const anchorKey =
        typeof sentenceIndex === "number" && Number.isFinite(sentenceIndex)
          ? String(Math.floor(sentenceIndex))
          : "auto";
      const scope = options.scope || "full";
      const loadKey = `${articleSourceId.trim()}:${anchorKey}:${scope}`;
      if (lastReaderCollocationLoadKeyRef.current === loadKey) {
        return;
      }

      const loadBefore =
        options.scope === "near"
          ? NEAR_ANCHOR_COLLOCATION_BEFORE
          : ANCHOR_COLLOCATION_BEFORE;
      const loadAfter =
        options.scope === "near"
          ? NEAR_ANCHOR_COLLOCATION_AFTER
          : ANCHOR_COLLOCATION_AFTER;
      const loadSentences =
        sentenceIndex === null || sentenceIndex === undefined
          ? getInitialReaderCollocationSentences(allSentences, resumeAnchor)
          : getPrioritizedSentencesAroundIndex(
              allSentences,
              sentenceIndex,
              loadBefore,
              loadAfter,
            );

      if (loadSentences.length > 0) {
        lastReaderCollocationLoadKeyRef.current = loadKey;
        void loadCollocations(loadSentences);
      }

      const prefetchCenterIndex =
        sentenceIndex ??
        (resumeAnchor?.kind === "sentence" ? resumeAnchor.index : 0);
      const prefetchSentences = getReaderCollocationPrefetchSentences(
        allSentences,
        prefetchCenterIndex,
      );
      if (prefetchSentences.length > 0) {
        prefetchCollocations(prefetchSentences);
      }
    },
    [
      allSentences,
      articleSourceId,
      isPageReader,
      loadCollocations,
      prefetchCollocations,
      resumeAnchor,
    ],
  );

  useEffect(() => {
    if (didInitialCollocationLoadRef.current) {
      return;
    }

    if (
      !isReaderFocused ||
      isPageReader ||
      !readerBootstrapReady ||
      !allSentences.length
    ) {
      return;
    }

    if (
      !canStartReaderCollocationLoading({
        readerBootstrapReady,
        resumeAnchor,
        restorePhase,
      })
    ) {
      return;
    }

    const anchor =
      resumeSentenceIndex ?? lastKnownSentenceIndexRef.current ?? 0;
    didInitialCollocationLoadRef.current = true;
    lastKnownSentenceIndexRef.current = anchor;
    setRichWindowAnchorIndex((previous) => previous ?? anchor);
    setInteractiveSentenceAnchorIndex((previous) => previous ?? anchor);
    setCriticalSentenceRange(
      buildSentenceRangeAroundIndex(
        anchor,
        allSentences.length,
        CRITICAL_COLLOCATION_BEFORE,
        CRITICAL_COLLOCATION_AFTER,
      ),
    );
    setVisibleSentenceIndex((previous) => previous ?? anchor);
    loadReaderCollocationWindowAtIndex(anchor, { reason: "bootstrap" });
  }, [
    allSentences.length,
    isPageReader,
    isReaderFocused,
    loadReaderCollocationWindowAtIndex,
    readerBootstrapReady,
    resumeAnchor,
    resumeSentenceIndex,
    restorePhase,
  ]);

  const handleViewableSentenceAnchorChange = useCallback(
    (sentenceIndex: number) => {
      if (
        typeof sentenceIndex !== "number" ||
        !Number.isFinite(sentenceIndex)
      ) {
        return;
      }

      if (lastViewportCollocationAnchorRef.current === sentenceIndex) {
        return;
      }

      lastViewportCollocationAnchorRef.current = sentenceIndex;
      const restorePhaseAtChange = restorePhaseRef.current;
      if (shouldSuppressAnchorReportForRestore(restorePhaseAtChange)) return;
      lastKnownSentenceIndexRef.current = sentenceIndex;
      if (isReaderScrollingRef.current) {
        return;
      }
      loadReaderCollocationWindowAtIndex(sentenceIndex, {
        reason: "viewable-items",
        scope: "near",
      });
    },
    [loadReaderCollocationWindowAtIndex],
  );

  const handlePreviewBenchmarkEvent = useCallback(
    (event: NativeReadingBenchmarkEvent) => {
      if (!READING_PREVIEW_DIAGNOSTICS_ENABLED) return;
      if (layoutDiagnosticEventCountRef.current >= 60) return;

      if (event.type === "cell-layout") {
        if (
          event.previousY === null ||
          (Math.abs(event.deltaY || 0) < 1 &&
            Math.abs(event.deltaHeight || 0) < 1)
        ) {
          return;
        }
        layoutDiagnosticEventCountRef.current += 1;
        recordReadingPreviewDiagnostic("layout.shift", {
          dimensions: { phase: event.nodeKind },
          measurements: {
            item_index: event.itemIndex,
            y: event.y,
            height: event.height,
            delta_y: event.deltaY,
            delta_height: event.deltaHeight,
            viewport_top: event.viewportTop,
            viewport_bottom: event.viewportBottom,
            content_height: event.contentHeight,
            active_sentence_index: event.activeSentenceIndex,
          },
        });
        return;
      }

      if (event.type === "jump") {
        layoutDiagnosticEventCountRef.current += 1;
        recordReadingPreviewDiagnostic("restore.jump", {
          dimensions: { phase: event.phase },
          measurements: {
            sentence_index: event.sentenceIndex,
            item_index: event.itemIndex,
            offset_y: event.offsetY,
            animated: event.animated,
          },
        });
        return;
      }

      if (event.type === "js-heartbeat" && event.lagMs >= 50) {
        layoutDiagnosticEventCountRef.current += 1;
        recordReadingPreviewDiagnostic("runtime.js_lag", {
          elapsedMs: event.lagMs,
          measurements: {
            is_scrolling: event.isScrolling,
            pending_background_updates: event.pendingBackgroundUpdates,
          },
        });
        return;
      }

      if (
        event.type === "background-load-start" ||
        event.type === "background-load-batch" ||
        event.type === "background-load-end"
      ) {
        layoutDiagnosticEventCountRef.current += 1;
        recordReadingPreviewDiagnostic("renderer.background_load", {
          dimensions: { phase: event.type, trigger: event.reason },
          elapsedMs: event.delayMs,
          measurements: {
            batch_id: event.batchId,
            sentence_count: event.sentenceCount,
            listener_count: event.listenerCount,
            pending_batch_count: event.pendingBatchCount,
            cpu_burn_ms: event.cpuBurnMs,
          },
        });
        return;
      }

      if (event.type === "pinned-chunk-append") {
        layoutDiagnosticEventCountRef.current += 1;
        recordReadingPreviewDiagnostic("renderer.chunk_append", {
          dimensions: { trigger: event.reason },
          measurements: {
            chunk_index: event.chunkIndex,
            mounted_chunk_count: event.mountedChunkCount,
            total_chunk_count: event.totalChunkCount,
            node_start_index: event.nodeStartIndex,
            node_end_index: event.nodeEndIndex,
            sentence_start_index: event.sentenceStartIndex,
            sentence_end_index: event.sentenceEndIndex,
          },
        });
      }
    },
    [],
  );

  const collocationWindowAnchorIndex =
    visibleSentenceIndex ?? richWindowAnchorIndex;

  useEffect(() => {
    if (isPageReader || isReaderScrolling || !allSentences.length) {
      return;
    }

    if (
      !canLoadReaderNearCollocations({
        readerBootstrapReady,
        resumeAnchor,
        restorePhase,
      })
    ) {
      return;
    }

    loadReaderCollocationWindowAtIndex(collocationWindowAnchorIndex, {
      reason: "visible-window",
      scope: "near",
    });
  }, [
    allSentences,
    collocationWindowAnchorIndex,
    isPageReader,
    isReaderScrolling,
    loadReaderCollocationWindowAtIndex,
    readerBootstrapReady,
    resumeAnchor,
    restorePhase,
  ]);

  const activeWordbookSet = highlightState.wordbookWordSet;

  const activeWordbookHighlights = useMemo(() => {
    if (!article?.content || activeWordbookSet.size === 0) {
      return new Set<string>();
    }
    return extractCustomWordbookHighlights(article.content, activeWordbookSet);
  }, [activeWordbookSet, article?.content]);

  const visibleHighlightSet = useMemo(() => {
    return buildVisibleReadingHighlightSet({
      activeWordbookHighlights,
      highlightSet: article?.highlightSet,
      minRank: 0,
      maxRank: 99999,
      suppressedLookupTexts: suppressedLookupTextSet,
    });
  }, [
    activeWordbookHighlights,
    article?.highlightSet,
    suppressedLookupTextSet,
  ]);

  const normalizedArticleNodes = useMemo(
    () => normalizeArticleNodes(article),
    [
      article?.blocks,
      article?.metadata?.filename,
      article?.sentence_count,
      article?.title,
      article?.word_count,
    ],
  );
  const richWindowCenterIndex = isRichWindowExpanded
    ? richWindowAnchorIndex
    : visibleSentenceIndex;
  const richSentenceWindow = useMemo(
    () =>
      getReaderRichSentenceWindow({
        isExpanded: isRichWindowExpanded,
        resumeSentenceIndex,
        visibleSentenceIndex: richWindowCenterIndex,
      }),
    [isRichWindowExpanded, resumeSentenceIndex, richWindowCenterIndex],
  );
  const interactiveSentenceIndex =
    interactiveSentenceAnchorIndex ??
    richWindowCenterIndex ??
    resumeSentenceIndex ??
    0;

  const loadReaderCollocationsForItemRange = useCallback(
    ({
      articleSourceId: rangeArticleSourceId,
      direction,
      firstIndex,
      lastIndex,
    }: PendingReaderCollocationWindow) => {
      if (isPageReader || !allSentences.length) {
        return;
      }

      const normalizedSourceId = articleSourceId.trim();
      if (!normalizedSourceId || rangeArticleSourceId !== normalizedSourceId) {
        return;
      }

      if (
        !canStartReaderCollocationLoading({
          readerBootstrapReady,
          resumeAnchor,
          restorePhase,
        })
      ) {
        return;
      }

      const isScrollingUp = direction === "up";
      const primaryStart =
        firstIndex -
        (isScrollingUp
          ? PRIMARY_COLLOCATION_BEFORE_UP
          : PRIMARY_COLLOCATION_BEFORE_DOWN);
      const primaryEnd =
        lastIndex +
        (isScrollingUp
          ? PRIMARY_COLLOCATION_AFTER_UP
          : PRIMARY_COLLOCATION_AFTER_DOWN);
      const prefetchStart =
        firstIndex -
        (isScrollingUp ? LOOKAHEAD_BEFORE_UP : LOOKAHEAD_BEFORE_DOWN);
      const prefetchEnd =
        lastIndex + (isScrollingUp ? LOOKAHEAD_AFTER_UP : LOOKAHEAD_AFTER_DOWN);
      const rangeKey = `${normalizedSourceId}:${direction}:${primaryStart}:${primaryEnd}:${prefetchStart}:${prefetchEnd}`;
      if (lastViewableCollocationRangeKeyRef.current === rangeKey) {
        return;
      }
      lastViewableCollocationRangeKeyRef.current = rangeKey;

      const primarySentences = getSentencesForNodeRange(
        normalizedArticleNodes.nodes,
        primaryStart,
        primaryEnd,
      );
      const prefetchSentences = getSentencesForNodeRange(
        normalizedArticleNodes.nodes,
        prefetchStart,
        prefetchEnd,
      );

      if (primarySentences.length > 0) {
        void loadCollocations(primarySentences);
      }

      if (prefetchSentences.length > 0) {
        prefetchCollocations(prefetchSentences);
      }
    },
    [
      allSentences.length,
      articleSourceId,
      isPageReader,
      loadCollocations,
      normalizedArticleNodes.nodes,
      prefetchCollocations,
      readerBootstrapReady,
      resumeAnchor,
      restorePhase,
    ],
  );

  const flushPendingReaderCollocationWindow = useCallback(() => {
    if (viewableCollocationFlushTimeoutRef.current) {
      clearTimeout(viewableCollocationFlushTimeoutRef.current);
      viewableCollocationFlushTimeoutRef.current = null;
    }

    const pendingRange = pendingViewableCollocationRangeRef.current;
    pendingViewableCollocationRangeRef.current = null;
    if (!pendingRange) {
      return;
    }

    loadReaderCollocationsForItemRange(pendingRange);
  }, [loadReaderCollocationsForItemRange]);

  const schedulePendingReaderCollocationWindowFlush = useCallback(() => {
    if (!pendingViewableCollocationRangeRef.current) {
      return;
    }

    if (viewableCollocationFlushTimeoutRef.current) {
      clearTimeout(viewableCollocationFlushTimeoutRef.current);
    }

    viewableCollocationFlushTimeoutRef.current = setTimeout(() => {
      viewableCollocationFlushTimeoutRef.current = null;
      flushPendingReaderCollocationWindow();
    }, READER_COLLOCATION_WINDOW_FLUSH_DELAY_MS);
  }, [flushPendingReaderCollocationWindow]);

  useEffect(() => {
    if (isPageReader || isReaderScrolling) {
      return;
    }

    schedulePendingReaderCollocationWindowFlush();
  }, [
    isPageReader,
    isReaderScrolling,
    schedulePendingReaderCollocationWindowFlush,
  ]);

  const handleViewableItemRangeChange = useCallback(
    ({
      direction,
      firstIndex,
      lastIndex,
    }: {
      firstIndex: number;
      lastIndex: number;
      direction: ReadingScrollDirection;
    }) => {
      const visibleParagraphs = normalizedArticleNodes.nodes
        .slice(firstIndex, lastIndex + 1)
        .filter((node) => node.kind === "paragraph");
      wordWise.setVisibleRange(
        visibleParagraphs.length
          ? {
              start: visibleParagraphs[0].sentenceStartIndex,
              end: visibleParagraphs[visibleParagraphs.length - 1]
                .sentenceEndIndex,
            }
          : null,
      );
      const pendingRange: PendingReaderCollocationWindow = {
        articleSourceId: articleSourceId.trim(),
        direction,
        firstIndex,
        lastIndex,
      };

      if (
        !shouldUsePinnedReadingRenderer &&
        !isPageReader &&
        isReaderScrollingRef.current
      ) {
        pendingViewableCollocationRangeRef.current = pendingRange;
        if (viewableCollocationFlushTimeoutRef.current) {
          clearTimeout(viewableCollocationFlushTimeoutRef.current);
          viewableCollocationFlushTimeoutRef.current = null;
        }
        return;
      }

      clearPendingReaderCollocationWindow();
      loadReaderCollocationsForItemRange(pendingRange);
    },
    [
      articleSourceId,
      clearPendingReaderCollocationWindow,
      isPageReader,
      loadReaderCollocationsForItemRange,
      normalizedArticleNodes.nodes,
      wordWise,
      shouldUsePinnedReadingRenderer,
    ],
  );

  const previousPageSection = adjacentTocSections.previous;
  const nextPageSection = adjacentTocSections.next;
  const canCloseBook =
    !isContentReviewMode &&
    !isPageReader &&
    isFinalBookChapter(
      articleSourceId,
      article?.metadata,
      article?.reader_bootstrap?.navigation,
    );
  const finaleBook = useReadingBookItem({
    cache: getMobileClientCache(),
    request: mobileReadingRequest,
    itemId: tocSourceItemId,
    filename:
      typeof article?.metadata?.filename === "string"
        ? article.metadata.filename
        : undefined,
    enabled: canCloseBook,
  });

  const proseNextSection = useMemo(
    () =>
      !isContentReviewMode && nextPageSection
        ? {
            title: nextPageSection.item.title,
            sourceId: nextPageSection.sourceId,
          }
        : null,
    [
      isContentReviewMode,
      nextPageSection?.item.title,
      nextPageSection?.sourceId,
    ],
  );

  const filterCollocationsForLevel = useMemo(
    () => createCollocationLevelFilter<Collocation>(collocationDisplayLevel),
    [collocationDisplayLevel],
  );
  const filteredCollocationStore = useMemo(
    () => ({
      getCollocations: (sentence: string) =>
        filterCollocationsForLevel(collocationStore.getCollocations(sentence)),
      getSentencesSnapshot: collocationStore.getSentencesSnapshot,
      subscribeSentences: collocationStore.subscribeSentences,
    }),
    [collocationStore, filterCollocationsForLevel],
  );
  const restoreLayoutLockRange =
    !isPageReader && shouldSuppressAnchorReportForRestore(restorePhase)
      ? criticalSentenceRange
      : null;

  const markRestoreSettled = useCallback(() => {
    restoreSettleCancelRef.current?.();

    const scheduleSettleWhenIdle = (delayMs: number) => {
      restoreSettleCancelRef.current = scheduleReaderRestoreSettled(
        () => {
          if (isReaderScrollingRef.current) {
            scheduleSettleWhenIdle(200);
            return;
          }

          settleReadingRestore({
            isPageReader,
            setProgressSuppressed: setTrackerProgressSuppressed,
            setRestorePhase: () => setRestorePhase("restored"),
            proseRenderer: rendererRef.current,
            pageRenderer: pageRendererRef.current,
          });
          restoreSettleCancelRef.current = null;
        },
        undefined,
        delayMs,
      );
    };

    scheduleSettleWhenIdle(900);
  }, [isPageReader, setRestorePhase, setTrackerProgressSuppressed]);

  const handleReaderUserScrollBegin = useCallback(() => {
    claimReaderProgressOwnership();
    if (isContentReviewMode) {
      setReviewHighlightCursor(null);
    }
    const normalizedSourceId = articleSourceId.trim();
    const appliedRestoreKey = restoreRequestKey || normalizedSourceId;
    if (
      isPageReader ||
      resumeAnchor?.kind !== "sentence" ||
      !normalizedSourceId ||
      !appliedRestoreKey
    ) {
      return;
    }

    const restorePhaseAtGesture = restorePhaseRef.current;
    const hasUnsettledRestore =
      resumedSourceRef.current !== appliedRestoreKey ||
      shouldSuppressAnchorReportForRestore(restorePhaseAtGesture);
    if (!hasUnsettledRestore) {
      return;
    }

    interruptedRestoreKeyRef.current = appliedRestoreKey;
    resumedSourceRef.current = appliedRestoreKey;
    provisionalRestoreRef.current = null;
    restoreAttemptRef.current += 1;
    pendingInitialResumeRef.current?.cancel?.();
    pendingInitialResumeRef.current = null;
    if (restorePhaseAtGesture === "idle") {
      setRestorePhase("restoring");
    }
    markRestoreSettled();
  }, [
    articleSourceId,
    claimReaderProgressOwnership,
    isContentReviewMode,
    isPageReader,
    markRestoreSettled,
    restoreRequestKey,
    resumeAnchor,
    setRestorePhase,
  ]);

  useEffect(() => {
    const normalizedSourceId = articleSourceId.trim();
    const appliedRestoreKey = restoreRequestKey || normalizedSourceId;
    if (
      !normalizedSourceId ||
      !resumeAnchor ||
      resumedSourceRef.current === appliedRestoreKey
    ) {
      return;
    }
    const canRestoreCurrentReaderAnchor = isPageReader
      ? resumeAnchor.kind === "page"
      : resumeAnchor.kind === "sentence";
    if (!canRestoreCurrentReaderAnchor) {
      setTrackerProgressSuppressed(false);
      return;
    }
    setTrackerProgressSuppressed(true);
    setRestorePhase("restorePending");
  }, [
    articleSourceId,
    isPageReader,
    restoreRequestKey,
    resumeAnchor,
    setRestorePhase,
    setTrackerProgressSuppressed,
  ]);

  const handleVisibleSentenceChange = useCallback(
    (sentenceIndex: number) => {
      const normalizedSourceId = articleSourceId.trim();
      const appliedRestoreKey = restoreRequestKey || normalizedSourceId;
      const hasSentenceResume =
        !isPageReader && resumeAnchor?.kind === "sentence";
      const pendingInitialRestore = Boolean(
        hasSentenceResume &&
        normalizedSourceId &&
        resumedSourceRef.current !== appliedRestoreKey,
      );
      const progressSuppressed = shouldSuppressReaderProgressReport({
        hasPendingInitialRestore: pendingInitialRestore,
        restorePhase: restorePhaseRef.current,
        resumeRequestKey:
          hasSentenceResume && appliedRestoreKey ? appliedRestoreKey : null,
        userOwnedResumeRequestKey: readerProgressOwnerKeyRef.current,
      });
      if (progressSuppressed) {
        return;
      }

      lastKnownSentenceIndexRef.current = sentenceIndex;
      setVisibleSentenceIndex((previous) =>
        previous === sentenceIndex ? previous : sentenceIndex,
      );
      reportReadingAnchor({
        index: sentenceIndex,
        total: allSentences.length,
        suppressed: progressSuppressed,
        isContentReviewMode,
        report: trackSentenceView,
      });
    },
    [
      allSentences.length,
      articleSourceId,
      isContentReviewMode,
      isPageReader,
      restoreRequestKey,
      resumeAnchor,
      trackSentenceView,
    ],
  );

  const handleVisiblePageReadyChange = useCallback(
    (event: VisiblePageReadinessEvent) => {
      if (event.sourceId === articleSourceId)
        setActivityReadyPageSource(event.ready ? event.sourceId : null);
    },
    [articleSourceId],
  );
  const handleVisiblePageChange = useCallback(
    (event: VisiblePageProgressEvent) => {
      recordReadingPreviewDiagnostic("page.visible", {
        measurements: {
          page_index: event.pageIndex,
          page_count: event.pageCount,
        },
      });
      const progressSuppressed = shouldSuppressAnchorReportForRestore(
        restorePhaseRef.current,
      );
      if (progressSuppressed) {
        return;
      }
      if (event.sourceId) {
        setTrackerContentSource(event.sourceId, "epub");
      }
      reportReadingAnchor({
        index: event.pageIndex,
        total: event.pageCount,
        suppressed: progressSuppressed,
        isContentReviewMode,
        report: trackPageView,
      });
    },
    [
      articleSourceId,
      isContentReviewMode,
      setTrackerContentSource,
      trackPageView,
    ],
  );

  const recordPronunciationStarted = useCallback(
    (text: string, trigger: "explicit" | "auto") => {
      recordArticleReviewInteraction();
      if (
        isContentReviewMode &&
        reviewItemId !== null &&
        reviewSessionId !== null &&
        articleSourceId
      ) {
        reviewActivity.audioPlayed({
          sourceId: "mobile:reading-review",
          resource: {
            type: "article",
            id: articleSourceId,
            title: article?.title,
          },
          reviewItemId: String(reviewItemId),
          reviewMode: "reading",
          reviewSessionId: String(reviewSessionId),
          sequence: ++readingReviewContextSequenceRef.current,
          target: "lookup_term",
          trigger,
          sentence: text,
        });
      }
    },
    [
      article?.title,
      articleSourceId,
      isContentReviewMode,
      recordArticleReviewInteraction,
      reviewItemId,
      reviewSessionId,
    ],
  );

  const reviewContentRevision = String(
    article?.metadata?.artifact_key ??
      article?.metadata?.document_revision ??
      "",
  );
  const sentenceLocatorReady = Boolean(
    chapter?.sentence &&
    chapter.locator?.locator_status === "exact" &&
    chapter.locator.source_id === articleSourceId &&
    chapter.locator.sentence_index != null &&
    allSentences[chapter.locator.sentence_index] ===
      chapter.sentence.currentItem?.sentence_text &&
    (!chapter.locator.content_revision ||
      chapter.locator.content_revision === reviewContentRevision),
  );
  const lookupSelectionGeneration = useRef(0);
  const handleWordClick = useCallback(
    async (
      word: string,
      sentence: string,
      rendererSentenceIndex?: number,
      keyWord?: string,
      lookupOrigin?: LookupOrigin,
      activation: "tap" | "long-press" = "tap",
    ) => {
      recordArticleReviewInteraction();
      const normalizedText = word.toLowerCase().trim();
      const sentenceIndex = resolveMarkerModeSentenceIndex(
        rendererSentenceIndex,
        () => resolveSentenceIndex(sentence),
      );
      const normalizedSourceId = articleSourceId.trim();

      const tapMode = markerTapModeRef.current;
      const shouldOpenDictionary = shouldOpenDictionaryForReadingTap({
        ...tapMode,
        activation,
      });
      if (!tapMode.isContentReviewMode) playMobileHaptic("selection");

      if (shouldOpenDictionary) {
        const generation = ++lookupSelectionGeneration.current;
        const expectedTask = reviewTaskRef.current;
        if (chapter) {
          setSelectedHelpSentence(null);
          setReviewHelpOpen(false);
        }
        if (
          chapter?.sentence &&
          chapter.session.data.current?.task.eligible &&
          sentence === chapter.sentence.currentItem?.sentence_text
        ) {
          if (
            !sentenceLocatorReady ||
            sentenceIndex !== chapter.locator?.sentence_index
          )
            return;
          const current = authService.captureRuntimeGuard();
          if (
            !(await chapter.sentence.ensureForgotBeforeAnswerHelp("lookup")) ||
            !current() ||
            !isMountedRef.current ||
            reviewTaskRef.current !== expectedTask ||
            lookupSelectionGeneration.current !== generation
          )
            return;
        }
        const contextStart = Math.max(0, sentenceIndex - 4);
        openReadingDictionaryTap({
          accessToken,
          openLookup: explainWordClick,
          openModal: () => setModalVisible(true),
          primeSseHeader: primeAuthenticatedSseHeaderFromToken,
          lookup: {
            text: word,
            sentence,
            keyWord,
            sceneKind: tapMode.isContentReviewMode ? "review" : "reading",
            source: {
              sourceType: "epub",
              resourceId: normalizedSourceId || null,
              sourceId: normalizedSourceId
                ? `${normalizedSourceId}:${sentenceIndex}`
                : null,
              sourceTitle: lookupSourceTitle,
              chapterTitle: article?.title || null,
            },
            location: { sentenceIndex },
            contextWindow: allSentences
              .slice(contextStart, sentenceIndex + 6)
              .map((text, offset) => ({
                text,
                index: contextStart + offset,
              })),
            lookupOrigin,
          },
        });
        if (normalizedSourceId) {
          recordMobileReadingLookupActivity({
            sourceId: "mobile:reading",
            resource: {
              type: "article",
              id: normalizedSourceId,
              title: article?.title,
            },
            term: normalizedText || word,
            sentenceIndex,
            sentence,
            keyWord,
          });
        }
      }

      trackEvent({
        event_name: "reading_word_tap",
        module: "reading",
        action: "word_tap",
        source_type: "reading",
        content_id: normalizedSourceId || id,
        attributes: {
          interaction_mode: tapMode.markerModeEnabled ? "marker" : "dictionary",
        },
      });
      trackWordClick();
      lastKnownSentenceIndexRef.current = sentenceIndex;

      const optimisticLookupInput = buildMarkerModeLookupInput({
        sourceId: normalizedSourceId,
        sentenceIndex,
        text: normalizedText,
        sentence,
      });

      if (!shouldOpenDictionary) {
        if (!optimisticLookupInput) {
          return;
        }

        wordWise.reveal(optimisticLookupInput.text, sentence);
        scheduleDeferredMarkerWork(() => {
          setLookupItems((prev) =>
            upsertLookupItem(prev, optimisticLookupInput),
          );
          setLookupLoadFailed(false);

          void vocabularyApi
            .logLookup({
              content_revision: String(
                article?.metadata?.artifact_key ??
                  article?.metadata?.document_revision ??
                  "",
              ),
              word: optimisticLookupInput.text,
              context_sentence: sentence,
              source_type: article?.source_type || "epub",
              source_id: optimisticLookupInput.sourceId,
              sentence_index: optimisticLookupInput.sentenceIndex,
              ...(lookupSourceTitle ? { source_title: lookupSourceTitle } : {}),
              ...(article?.title ? { chapter_title: article.title } : {}),
            })
            .then((response) => {
              const lookupId =
                response && "id" in response && typeof response.id === "number"
                  ? response.id
                  : null;
              if (lookupId === null) {
                return;
              }
              setLookupItems((prev) =>
                attachLookupId(prev, optimisticLookupInput.key, lookupId),
              );
            })
            .catch((error) => {
              reportMobileActionFailure(error, {
                operation: "reading.lookup_log.create",
                severity: "warning",
              });
            });

          if (markerModePrefetchExplanation) {
            prefetchContextExplanation(
              optimisticLookupInput.text,
              sentence,
              "default",
            );
          }
        });
        return;
      }

      if (
        tapMode.isContentReviewMode &&
        normalizedSourceId &&
        (!chapter || (reviewItemId !== null && !articleAccepted.current))
      ) {
        if (reviewSessionId === null) {
          void showNativeAlert({
            title: describeMessage("reading:feedback.reviewStartingTitle"),
            message: describeMessage("reading:feedback.reviewStartingMessage"),
          });
          return;
        }
        const nextSignals = addReadingReviewSignal(
          {},
          {
            sourceId: normalizedSourceId,
            sentenceIndex,
            sentence,
            text: normalizedText,
          },
        );
        const signal = Object.values(nextSignals)[0];
        if (!signal) return;
        setReviewSignals((prev) => ({
          ...prev,
          [signal.signal_key]: signal,
        }));
        setPendingReviewSignalWrites((count) => count + 1);
        const expectedTask = reviewTaskRef.current;
        void readingReviewApi
          .recordSignal(reviewSessionId, {
            unit_source_id: normalizedSourceId,
            sentence_index: signal.sentence_index,
            sentence_text: signal.sentence_text,
            query: signal.normalized_query,
            metadata: signal.metadata,
          })
          .then((persisted) => {
            if (reviewTaskRef.current !== expectedTask) return;
            setReviewSignals((prev) =>
              replaceReadingReviewSignal(prev, signal.signal_key, persisted),
            );
          })
          .catch((error) => {
            if (reviewTaskRef.current !== expectedTask) return;
            setReviewSignals((prev) =>
              removeReadingReviewSignal(prev, signal.signal_key),
            );
            const feedback = getMobileActionFailureFeedback(
              error,
              {
                titleDescriptor: describeMessage(
                  "reading:feedback.lookupNotSavedForReviewTitle",
                ),
                messageDescriptor: describeMessage(
                  "reading:feedback.lookupNotSavedForReviewMessage",
                ),
              },
              { operation: "reading_review.signal.save" },
            );
            void showNativeAlert({
              title: feedback.titleDescriptor,
              message: feedback.messageDescriptor,
            });
          })
          .finally(() => {
            if (reviewTaskRef.current !== expectedTask) return;
            setPendingReviewSignalWrites((count) => Math.max(0, count - 1));
          });
      }
    },
    [
      allSentences,
      articleSourceId,
      article?.source_type,
      article?.title,
      accessToken,
      explainWordClick,
      id,
      markerModePrefetchExplanation,
      wordWise,
      lookupSourceTitle,
      prefetchContextExplanation,
      resolveSentenceIndex,
      recordArticleReviewInteraction,
      reviewSessionId,
      scheduleDeferredMarkerWork,
      trackWordClick,
      chapter,
      sentenceLocatorReady,
      reviewItemId,
    ],
  );

  const handleSentenceClick = useCallback(
    (text: string, unclearInfo?: any) => {
      recordArticleReviewInteraction();
      trackEvent({
        event_name: "reading_sentence_tap",
        module: "reading",
        action: "sentence_tap",
        source_type: "reading",
        content_id: id,
      });
      setSelectedSentence(text);
      setSelectedUnclearInfo(unclearInfo || null);
      setInspectorVisible(true);
    },
    [id, recordArticleReviewInteraction],
  );

  const handleSentenceAssistanceRequested = useCallback(
    (
      stage: number,
      trigger: "inspector_opened" | "stage_selected" | "go_deeper",
    ) => {
      const resourceId = articleSourceId.trim() || String(id || "").trim();
      if (!resourceId) return;
      const sentenceIndex = Number(selectedUnclearInfo?.sentence_index);
      recordMobileReadingAssistanceActivity({
        sourceId: "mobile:reading",
        resource: {
          type: "article",
          id: resourceId,
          title: article?.title,
        },
        sentenceIndex: Number.isFinite(sentenceIndex)
          ? sentenceIndex
          : undefined,
        stage,
        trigger,
      });
      trackEvent({
        event_name: "reading_assistance_requested",
        module: "reading",
        action: "request_assistance",
        source_type: "reading",
        content_id: resourceId,
        count: stage,
        attributes: { trigger },
      });
    },
    [article?.title, articleSourceId, id, selectedUnclearInfo?.sentence_index],
  );

  const handleRendererSentencePress = useCallback(
    (text: string, _sentenceIndex: number, unclearInfo?: unknown) => {
      handleSentenceClick(text, unclearInfo);
    },
    [handleSentenceClick],
  );

  const handleToggleMarkerMode = useCallback(() => {
    const nextTapMode = getNextReadingMarkerTapMode({
      markerModeEnabled: markerTapModeRef.current.markerModeEnabled,
      isContentReviewMode,
    });
    markerTapModeRef.current = nextTapMode;
    setMarkerModeEnabled(nextTapMode.markerModeEnabled);
  }, [isContentReviewMode]);

  const handleImagePress = useCallback(
    (imageUrl: string, alt?: string, caption?: string) => {
      if (!imageUrl) {
        return;
      }
      setLightboxImage(imageUrl);
      setLightboxAltText(alt || null);
      setLightboxCaption(caption || null);
      setLightboxVisible(true);
    },
    [],
  );

  const [masteryFailure, setMasteryFailure] = useState<{
    message: string;
    retry: () => void;
  } | null>(null);
  const masteryOwner = useRef(0);
  useLayoutEffect(() => {
    masteryOwner.current += 1;
    locallyMasteredRef.current.clear();
    setMasteryFailure(null);
    return () => {
      masteryOwner.current += 1;
    };
  }, [articleSourceId]);
  const handleMarkAsKnown = useCallback(
    async (word: string, haptic: "confirm" | "double-confirm" = "confirm") => {
      const lowerWord = word.toLowerCase().trim().replace(/\s+/g, " ");
      if (!lowerWord || masteryInFlight.current.has(lowerWord)) return;
      const runtimeCurrent = authService.captureRuntimeGuard();
      const owner = masteryOwner.current;
      const isCurrent = () =>
        runtimeCurrent() && masteryOwner.current === owner;
      masteryInFlight.current.add(lowerWord);
      setMasteryFailure(null);

      // Dismiss the modal and stop the explanation stream in an urgent update
      // before the article-wide highlight rebuild below; batching them into
      // one commit keeps the modal on screen until the full list re-render
      // finishes, which reads as the button hanging.
      setModalVisible(false);
      closeWordInspector();

      try {
        await lexicalMasteryApi.set({ text: word, mastered: true });
        if (!isCurrent()) return;
        playMobileHaptic(haptic, isCurrent);
        locallyMasteredRef.current.add(lowerWord);
        startTransition(() => {
          setLookupItems((prev) => removeKnownLookupItems(prev, lowerWord));
          setRenderLookupItems((prev) =>
            removeKnownLookupItems(prev, lowerWord),
          );
          setMasteredLookupTexts((prev) => new Set([...prev, lowerWord]));
          setSuppressedLookupTexts((prev) =>
            addSuppressedReadingHighlight(prev, lowerWord),
          );
        });

        // Clear the word from every sentence's local marker cache. Without this,
        // the per-sentence localStudyWordSet (populated by tap broadcast) keeps the
        // highlight visible whenever knownWords loses the word (e.g., on a later
        // lookup-logs refresh).
        broadcastReadingMarkerHighlightRemoval(lowerWord, wordWise);

        explainer.recordLookupInteraction({
          type: "vocabulary_mastery_changed",
          mastered: true,
        });
      } catch (e) {
        if (!isCurrent()) return;
        const feedback = getMobileActionFailureFeedback(
          e,
          {
            titleDescriptor: describeMessage(
              "reading:feedback.wordNotKnownTitle",
            ),
            messageDescriptor: describeMessage(
              "reading:feedback.wordNotKnownMessage",
            ),
          },
          { operation: "reading.lexical_mastery.mark_known" },
        );
        setMasteryFailure({
          message: formatMessage(feedback.messageDescriptor),
          retry: () => {
            if (isCurrent()) void handleMarkAsKnown(word, haptic);
          },
        });
      } finally {
        masteryInFlight.current.delete(lowerWord);
      }
    },
    [
      articleSourceId,
      closeWordInspector,
      explainer.recordLookupInteraction,
      formatMessage,
      wordWise,
    ],
  );

  const readingLexicalGestures = useMemo(
    () => ({
      markKnown: (word: string) => {
        void handleMarkAsKnown(word, "double-confirm");
      },
      lookup: (
        word: string,
        sentence: string,
        sentenceIndex: number,
        keyWord?: string,
      ) =>
        handleWordClick(
          word,
          sentence,
          sentenceIndex,
          keyWord,
          undefined,
          "long-press",
        ),
    }),
    [handleMarkAsKnown, handleWordClick],
  );

  const handleAddToReview = useCallback(
    async (word: string) => {
      const lowerWord = word.toLowerCase().trim().replace(/\s+/g, " ");
      if (!lowerWord || masteryInFlight.current.has(lowerWord)) return;
      const runtimeCurrent = authService.captureRuntimeGuard();
      const owner = masteryOwner.current;
      const isCurrent = () =>
        runtimeCurrent() && masteryOwner.current === owner;
      masteryInFlight.current.add(lowerWord);
      setMasteryFailure(null);
      setModalVisible(false);
      closeWordInspector();
      try {
        await explainer.addToReview(word);
        if (!isCurrent()) return;
        // The durable false override cannot beat these earlier screen-local
        // Mark Known overrides until they are released as well.
        locallyMasteredRef.current.delete(lowerWord);
        startTransition(() => {
          setMasteredLookupTexts((prev) =>
            removeMasteredReadingText(prev, lowerWord),
          );
          setSuppressedLookupTexts((prev) =>
            removeSuppressedReadingHighlight(prev, lowerWord),
          );
        });
      } catch (e) {
        if (!isCurrent()) return;
        const feedback = getMobileActionFailureFeedback(
          e,
          {
            titleDescriptor: describeMessage(
              "reading:feedback.wordNotAddedTitle",
            ),
            messageDescriptor: describeMessage(
              "reading:feedback.wordNotAddedMessage",
            ),
          },
          { operation: "reading.sentence_review.add_word" },
        );
        void showNativeAlert({
          title: feedback.titleDescriptor,
          message: feedback.messageDescriptor,
        });
      } finally {
        masteryInFlight.current.delete(lowerWord);
      }
    },
    [articleSourceId, closeWordInspector, explainer.addToReview],
  );

  const handleCloseModal = () => {
    setModalVisible(false);
    explainer.closeInspector();
  };

  const handleNavigateToSourceId = useCallback(
    (sourceId: string) => {
      prepareChapterNavigation({
        targetSourceId: sourceId,
        reader,
        tocItems,
        isReviewMode: isContentReviewMode,
        isFocused: isReaderFocused && chapterNavigation.isFocused(),
        isSettled:
          readerBootstrapReady &&
          !shouldSuppressAnchorReportForRestore(restorePhase),
      });
      router.replace(
        buildReadingArticleRoute(sourceId, lookupSourceTitle, {
          markerModeEnabled: markerTapModeRef.current.markerModeEnabled,
        }) as never,
      );
    },
    [
      chapterNavigation,
      isContentReviewMode,
      isReaderFocused,
      lookupSourceTitle,
      prepareChapterNavigation,
      reader,
      readerBootstrapReady,
      restorePhase,
      router,
      tocItems,
    ],
  );

  const handleLookupPress = useCallback(
    (item: ReadingLookupItem) => {
      claimReaderProgressOwnership();
      setLookupVisible(false);
      lastKnownSentenceIndexRef.current = item.sentenceIndex;
      rendererRef.current?.jumpToSentence(item.sentenceIndex);
    },
    [claimReaderProgressOwnership],
  );

  const handleLookupSheetClose = useCallback(() => {
    setLookupVisible(false);
  }, []);

  const handleLookupSheetJump = useCallback(
    (sentenceIndex: number, sourceId: string) => {
      const item = lookupItems.find(
        (entry) =>
          entry.sentenceIndex === sentenceIndex && entry.sourceId === sourceId,
      );
      if (item) {
        handleLookupPress(item);
      }
    },
    [handleLookupPress, lookupItems],
  );

  const handleReviewJumpToSentence = useCallback(
    (sentenceIndex: number) => {
      recordArticleReviewInteraction();
      setReviewSheetVisible(false);
      setReviewHighlightCursor(sentenceIndex);
      lastKnownSentenceIndexRef.current = sentenceIndex;
      jumpToReadingReviewSentence({
        renderer: rendererRef.current,
        sentenceIndex,
      });
    },
    [recordArticleReviewInteraction],
  );

  const selectReviewSentence = useCallback(
    (text: string, index: number, reveal = false) => {
      if (!chapter || allSentences[index] !== text) return;
      lookupSelectionGeneration.current += 1;
      setSelectedHelpSentence({
        key: `${articleSourceId}:${reviewContentRevision}:${index}`,
        text,
        sourceId: articleSourceId,
        sourceType: article?.source_type || "epub",
        revision: reviewContentRevision,
        sentenceIndex: index,
        previousSentence: allSentences[index - 1],
        nextSentence: allSentences[index + 1],
      });
      if (reveal) setReviewHelpOpen(true);
    },
    [
      Boolean(chapter),
      allSentences,
      articleSourceId,
      article?.source_type,
      reviewContentRevision,
    ],
  );
  useEffect(() => {
    if (!chapter) return;
    const current = chapter.session.data.current;
    const index = chapter.sentence
      ? chapter.locator?.sentence_index
      : current?.sentence_index;
    if (index == null || index < 0 || !allSentences[index]) return;
    if (chapter.sentence && !sentenceLocatorReady) return;
    if (!chapter.sentence && current?.context !== allSentences[index]) return;
    if (current?.kind === "sentence")
      selectReviewSentence(allSentences[index], index);
    else {
      setSelectedHelpSentence(null);
      setReviewHelpOpen(false);
    }
    if (chapter.sentence || chapter.session.data.explicitSelection)
      setReviewResumeSentenceIndex(index);
  }, [
    chapter?.session.data.current?.id,
    chapter?.locator,
    sentenceLocatorReady,
    allSentences,
    selectReviewSentence,
  ]);
  const beforeReviewHelp = useCallback(async () => {
    if (
      !chapter?.sentence ||
      !chapter.session.data.current?.task.eligible ||
      !selectedHelpSentence ||
      selectedHelpSentence.text !==
        chapter.sentence.currentItem?.sentence_text ||
      selectedHelpSentence.sentenceIndex !== chapter.locator?.sentence_index
    )
      return true;
    return (
      sentenceLocatorReady &&
      chapter.sentence.ensureForgotBeforeAnswerHelp("help")
    );
  }, [chapter, selectedHelpSentence, sentenceLocatorReady]);

  const handleTocSelect = useCallback(
    (sourceId: string, actionType: "current" | "navigate") => {
      if (actionType === "current" || sourceId === articleSourceId) {
        retireNavigation();
        claimReaderProgressOwnership();
        if (isPageReader) {
          pageRendererRef.current?.jumpToPage(0);
        } else {
          rendererRef.current?.jumpToSentence(0);
        }
        return;
      }
      handleNavigateToSourceId(sourceId);
    },
    [
      articleSourceId,
      claimReaderProgressOwnership,
      handleNavigateToSourceId,
      isPageReader,
      retireNavigation,
    ],
  );

  const handleDeleteLookupItem = useCallback(
    async (item: ReadingLookupItem) => {
      const normalizedText = item.text.toLowerCase().trim();
      const previousItems = lookupItems;
      const previousRenderItems = renderLookupItems;

      setLookupItems((prev) => prev.filter((entry) => entry.key !== item.key));
      setRenderLookupItems((prev) =>
        prev.filter((entry) => entry.key !== item.key),
      );
      setSuppressedLookupTexts((prev) =>
        prev.includes(normalizedText) ? prev : [...prev, normalizedText],
      );

      if (!item.id) {
        return;
      }

      try {
        const params = new URLSearchParams();
        const normalizedSourceId = articleSourceId.trim();
        if (normalizedSourceId) {
          params.set("current_source_id", normalizedSourceId);
        }
        const currentSentenceIndex = findUniqueSentenceIndex(item.sentence);
        if (currentSentenceIndex !== null) {
          params.set("current_sentence_index", String(currentSentenceIndex));
        }
        const query = params.toString();
        await apiDelete(
          `/api/vocabulary/logs/${item.id}${query ? `?${query}` : ""}`,
        );
        void refetch();
      } catch (error) {
        setLookupItems(previousItems);
        setRenderLookupItems(previousRenderItems);
        setSuppressedLookupTexts((prev) =>
          prev.filter((entry) => entry !== normalizedText),
        );
        const feedback = getMobileActionFailureFeedback(
          error,
          {
            titleDescriptor: describeMessage(
              "reading:feedback.lookupNotDeletedTitle",
            ),
            messageDescriptor: describeMessage(
              "reading:feedback.lookupNotDeletedMessage",
            ),
          },
          { operation: "reading.lookup_history.delete" },
        );
        void showNativeAlert({
          title: feedback.titleDescriptor,
          message: feedback.messageDescriptor,
        });
      }
    },
    [
      articleSourceId,
      findUniqueSentenceIndex,
      lookupItems,
      refetch,
      renderLookupItems,
    ],
  );

  useEffect(() => {
    const normalizedSourceId = articleSourceId.trim();
    const appliedRestoreKey = restoreRequestKey || normalizedSourceId;
    if (
      isPageReader ||
      !normalizedSourceId ||
      normalizedArticleNodes.nodes.length === 0
    ) {
      return;
    }

    if (interruptedRestoreKeyRef.current === appliedRestoreKey) {
      resumedSourceRef.current = appliedRestoreKey;
      provisionalRestoreRef.current = null;
      return;
    }

    const provisionalRestore = provisionalRestoreRef.current;
    const provisionalSentenceIndex =
      provisionalRestore?.requestKey === appliedRestoreKey
        ? provisionalRestore.sentenceIndex
        : null;
    const restoreDecision = getReaderInitialRestoreDecision({
      hasAppliedResume: resumedSourceRef.current === appliedRestoreKey,
      provisionalSentenceIndex,
      readerBootstrapReady,
      resumeSentenceIndex,
    });

    if (
      restoreDecision === "none" ||
      restoreDecision === "wait-for-bootstrap"
    ) {
      return;
    }
    if (restoreDecision === "commit-provisional") {
      resumedSourceRef.current = appliedRestoreKey;
      provisionalRestoreRef.current = null;
      return;
    }

    const restorePlan = getReaderLoadRestorePlan({
      currentSentenceIndex: null,
      resumeAnchor,
      hasAppliedResume: false,
      shouldRestoreCurrentSentence: false,
    });
    if (restorePlan === null) {
      return;
    }

    const restoreAttempt = restoreAttemptRef.current + 1;
    restoreAttemptRef.current = restoreAttempt;
    const applyRestore = () => {
      pendingInitialResumeRef.current = null;
      if (
        restoreAttemptRef.current !== restoreAttempt ||
        interruptedRestoreKeyRef.current === appliedRestoreKey
      ) {
        return;
      }

      setRestorePhase("restoring");
      lastKnownSentenceIndexRef.current = restorePlan.sentenceIndex;
      setRichWindowAnchorIndex((previous) =>
        previous === restorePlan.sentenceIndex
          ? previous
          : restorePlan.sentenceIndex,
      );
      setInteractiveSentenceAnchorIndex((previous) =>
        previous === restorePlan.sentenceIndex
          ? previous
          : restorePlan.sentenceIndex,
      );
      setCriticalSentenceRange(
        buildSentenceRangeAroundIndex(
          restorePlan.sentenceIndex,
          allSentences.length,
          CRITICAL_COLLOCATION_BEFORE,
          CRITICAL_COLLOCATION_AFTER,
        ),
      );
      setVisibleSentenceIndex((previous) =>
        previous === restorePlan.sentenceIndex
          ? previous
          : restorePlan.sentenceIndex,
      );

      if (readerBootstrapReady) {
        loadReaderCollocationWindowAtIndex(restorePlan.sentenceIndex, {
          reason: "restore-bootstrap",
        });
      }

      if (restoreDecision === "restore-provisional") {
        provisionalRestoreRef.current = {
          requestKey: appliedRestoreKey,
          sentenceIndex: restorePlan.sentenceIndex,
        };
      } else {
        provisionalRestoreRef.current = null;
        resumedSourceRef.current = appliedRestoreKey;
      }

      const jumpToRestoredSentence = () => {
        if (
          restoreAttemptRef.current !== restoreAttempt ||
          interruptedRestoreKeyRef.current === appliedRestoreKey
        ) {
          return;
        }
        rendererRef.current?.jumpToSentence(restorePlan.sentenceIndex, {
          animated: restorePlan.behavior !== "auto",
          align: "center",
          waitForTargetLayout: true,
          onSettled: markRestoreSettled,
        });
      };
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(jumpToRestoredSentence);
      } else {
        setTimeout(jumpToRestoredSentence, 0);
      }
    };

    if (restorePlan.waitForInteractions) {
      pendingInitialResumeRef.current?.cancel?.();
      pendingInitialResumeRef.current =
        InteractionManager.runAfterInteractions(applyRestore);

      return () => {
        pendingInitialResumeRef.current?.cancel?.();
        pendingInitialResumeRef.current = null;
      };
    }

    applyRestore();
    return undefined;
  }, [
    allSentences.length,
    articleSourceId,
    isPageReader,
    loadReaderCollocationWindowAtIndex,
    markRestoreSettled,
    normalizedArticleNodes.nodes.length,
    readerBootstrapReady,
    resumeAnchor,
    resumeSentenceIndex,
    restoreRequestKey,
    setRestorePhase,
  ]);

  useEffect(() => {
    const normalizedSourceId = articleSourceId.trim();
    const appliedRestoreKey = restoreRequestKey || normalizedSourceId;
    if (
      !isPageReader ||
      !readerBootstrapReady ||
      resumePageIndex === null ||
      !normalizedSourceId ||
      resumedSourceRef.current === appliedRestoreKey
    ) {
      return;
    }

    setRestorePhase("restoring");
    resumedSourceRef.current = appliedRestoreKey;
    markRestoreSettled();
  }, [
    articleSourceId,
    isPageReader,
    markRestoreSettled,
    readerBootstrapReady,
    resumePageIndex,
    restoreRequestKey,
    setRestorePhase,
  ]);

  const handleDictionaryUserActivity = useCallback(() => {
    trackDictionaryInteraction();
    recordArticleReviewInteraction();
  }, [recordArticleReviewInteraction, trackDictionaryInteraction]);

  if (fallbackReason !== "ready") {
    return (
      <>
        <Stack.Screen options={{ headerShown: false }} />
        <MobileReadingLoadState
          error={errorDescriptor}
          isMigrationBlocked={errorCode === "epub.migration.blocked"}
          onRetry={() => {
            void refetch();
          }}
          onBack={() => void returnToReadingReview()}
        />
      </>
    );
  }

  return (
    <SafeAreaView
      className="flex-1 bg-surface-canvas"
      style={surfaces.page}
      onTouchStart={() => {
        recordArticleReviewInteraction();
        recordActiveLearning();
      }}
    >
      <Stack.Screen options={{ headerShown: false }} />

      <ReadingFinale
        key={articleSourceId}
        enabled={canCloseBook}
        item={finaleBook}
        imageAuthToken={accessToken || null}
        onExit={handleBookComplete}
      >
        <CollapsibleReadingToolbar
          hidden={chrome.data.hidden}
          height={toolbarHeight}
          onHeightChange={setToolbarHeight}
        >
          <MobileReadingToolbar
            effectiveMarkerModeEnabled={effectiveMarkerModeEnabled}
            isContentReviewMode={isContentReviewMode}
            reviewTitle={
              chapter
                ? t(
                    chapter.session.data.current?.task.kind === "sentence"
                      ? "learning:sentenceReview.title"
                      : "reading:articleReview",
                  )
                : undefined
            }
            readerChromeState={readerChromeState}
            readingSentenceStudySourceId={readingSentenceStudySourceId}
            showHighlights={showHighlights}
            tocItemsCount={tocItems.length}
            tocNavigableCount={tocNavigableCount}
            onBack={() => void returnToReadingReview()}
            onOpenSentenceStudy={() => {
              if (!readingSentenceStudySourceId) return;
              retireNavigation();
              router.push(
                `/study/${encodeURIComponent(readingSentenceStudySourceId)}`,
              );
              trackEvent({
                event_name: "reading_open_sentence_study",
                module: "reading",
                action: "open_sentence_study",
                source_type: "reading",
                content_id: readingSentenceStudySourceId,
              });
            }}
            onOpenToc={() => setTocVisible(true)}
            onToggleHighlights={() => setShowHighlights((prev) => !prev)}
            onToggleMarkerMode={handleToggleMarkerMode}
            wordWiseEnabled={wordWiseEnabled}
            onToggleWordWise={() => setWordWiseEnabled(!wordWiseEnabled)}
          />
          {reader.progressLocalFailure ? (
            <ReadingLocalSaveNotice onRetry={reader.retryProgress} />
          ) : null}
        </CollapsibleReadingToolbar>

        {masteryFailure ? (
          <View
            accessibilityLiveRegion="polite"
            style={{ padding: 12, backgroundColor: colors.surface.canvas }}
          >
            <Text style={{ color: colors.text.primary }}>
              {masteryFailure.message}
            </Text>
            <TouchableOpacity
              accessibilityRole="button"
              onPress={masteryFailure.retry}
            >
              <Text style={{ color: colors.action.primaryBg }}>
                {t("common:actions.retry")}
              </Text>
            </TouchableOpacity>
          </View>
        ) : null}
        {/* Native Reading Renderer */}
        <ReadingLexicalGestureContext.Provider
          value={
            isContentReviewMode || isPageReader || modalVisible
              ? null
              : readingLexicalGestures
          }
        >
          <ReadingWordWiseContext.Provider
            value={isContentReviewMode ? null : wordWise}
          >
            <View className="flex-1 bg-surface-canvas" style={surfaces.page}>
              {isPageReader ? (
                <NativePageReadingRenderer
                  imageDeliveryUrls={
                    renderArticle?.metadata.image_delivery_urls
                  }
                  ref={pageRendererRef}
                  contentTopInset={toolbarHeight}
                  documentRevision={
                    typeof renderArticle?.metadata.artifact_key === "string"
                      ? renderArticle.metadata.artifact_key
                      : undefined
                  }
                  key={articleSourceId}
                  nodes={normalizedArticleNodes.nodes}
                  sourceId={articleSourceId}
                  baseUrl={getApiBaseUrl()}
                  accessToken={accessToken}
                  initialPageIndex={resumePageIndex}
                  previousSection={
                    previousPageSection
                      ? {
                          title: previousPageSection.item.title,
                          sourceId: previousPageSection.sourceId,
                        }
                      : null
                  }
                  nextSection={
                    nextPageSection
                      ? {
                          title: nextPageSection.item.title,
                          sourceId: nextPageSection.sourceId,
                        }
                      : null
                  }
                  onNavigateToSection={handleNavigateToSourceId}
                  onImagePress={handleImagePress}
                  onVisiblePageChange={handleVisiblePageChange}
                  onVisiblePageReadyChange={handleVisiblePageReadyChange}
                  onScrollPositionChange={chrome.actions.scrollTo}
                  onUserScrollBegin={() => {
                    claimReaderProgressOwnership();
                    recordActiveLearning();
                  }}
                />
              ) : shouldUsePinnedReadingRenderer ? (
                <NativePinnedReadingRenderer
                  imageDeliveryUrls={
                    renderArticle?.metadata.image_delivery_urls
                  }
                  contentTopInset={toolbarHeight}
                  documentRevision={
                    typeof renderArticle?.metadata.artifact_key === "string"
                      ? renderArticle.metadata.artifact_key
                      : undefined
                  }
                  key={articleSourceId}
                  ref={rendererRef}
                  nodes={normalizedArticleNodes.nodes}
                  sentenceToNodeIndex={
                    normalizedArticleNodes.sentenceToNodeIndex
                  }
                  collocationStore={filteredCollocationStore}
                  sourceId={articleSourceId}
                  baseUrl={getApiBaseUrl()}
                  accessToken={accessToken}
                  showHighlights={showHighlights}
                  interactiveLookupScope={
                    isContentReviewMode ? "highlighted" : "all"
                  }
                  emphasizedStudyWordSet={reviewTargetStudySets.wordSet}
                  emphasizedStudyPhraseSet={reviewTargetStudySets.phraseSet}
                  highlightSet={visibleHighlightSet}
                  studyWordSet={renderArticle?.studyWordSet}
                  studyPhraseSet={renderArticle?.studyPhraseSet}
                  wordbookPhraseSet={activeWordbookPhraseSet}
                  knownWords={effectiveKnownWords}
                  unclearSentenceMap={renderArticle?.unclearSentenceMap}
                  onWordPress={handleWordClick}
                  onSentencePress={handleRendererSentencePress}
                  onImagePress={handleImagePress}
                  onVisibleSentenceChange={handleVisibleSentenceChange}
                  onViewableSentenceAnchorChange={
                    handleViewableSentenceAnchorChange
                  }
                  onViewableItemRangeChange={handleViewableItemRangeChange}
                  onScrollActivityChange={handleReaderScrollActivityChange}
                  onScrollPositionChange={chrome.actions.scrollTo}
                  onBenchmarkEvent={
                    READING_PREVIEW_DIAGNOSTICS_ENABLED
                      ? handlePreviewBenchmarkEvent
                      : undefined
                  }
                  initialSentenceIndex={resumeSentenceIndex}
                  nextSection={proseNextSection}
                  onNavigateToSection={handleNavigateToSourceId}
                />
              ) : (
                <NativeReadingRenderer
                  imageDeliveryUrls={
                    renderArticle?.metadata.image_delivery_urls
                  }
                  contentTopInset={toolbarHeight}
                  documentRevision={
                    typeof renderArticle?.metadata.artifact_key === "string"
                      ? renderArticle.metadata.artifact_key
                      : undefined
                  }
                  key={articleSourceId}
                  ref={rendererRef}
                  nodes={normalizedArticleNodes.nodes}
                  sentenceToNodeIndex={
                    normalizedArticleNodes.sentenceToNodeIndex
                  }
                  collocationStore={filteredCollocationStore}
                  contentBottomInset={chapter ? reviewDockInset : undefined}
                  selectedHelpSentenceIndex={
                    selectedHelpSentence?.sentenceIndex
                  }
                  onReviewSelect={chapter ? selectReviewSentence : undefined}
                  richSentenceWindow={richSentenceWindow}
                  criticalSentenceRange={criticalSentenceRange}
                  restoreLayoutLockRange={restoreLayoutLockRange}
                  onUserScrollBegin={handleReaderUserScrollBegin}
                  interactiveSentenceIndex={interactiveSentenceIndex}
                  sourceId={articleSourceId}
                  baseUrl={getApiBaseUrl()}
                  accessToken={accessToken}
                  showHighlights={showHighlights}
                  interactiveLookupScope={
                    isContentReviewMode ? "highlighted" : "all"
                  }
                  emphasizedStudyWordSet={reviewTargetStudySets.wordSet}
                  emphasizedStudyPhraseSet={reviewTargetStudySets.phraseSet}
                  highlightSet={visibleHighlightSet}
                  studyWordSet={renderArticle?.studyWordSet}
                  studyPhraseSet={renderArticle?.studyPhraseSet}
                  wordbookPhraseSet={activeWordbookPhraseSet}
                  knownWords={effectiveKnownWords}
                  unclearSentenceMap={renderArticle?.unclearSentenceMap}
                  onWordPress={handleWordClick}
                  onSentencePress={handleRendererSentencePress}
                  onImagePress={handleImagePress}
                  onVisibleSentenceChange={handleVisibleSentenceChange}
                  onViewableSentenceAnchorChange={
                    handleViewableSentenceAnchorChange
                  }
                  onViewableItemRangeChange={handleViewableItemRangeChange}
                  onScrollActivityChange={handleReaderScrollActivityChange}
                  onScrollPositionChange={chrome.actions.scrollTo}
                  onBenchmarkEvent={
                    READING_PREVIEW_DIAGNOSTICS_ENABLED
                      ? handlePreviewBenchmarkEvent
                      : undefined
                  }
                  initialSentenceIndex={resumeSentenceIndex}
                  nextSection={chapter ? undefined : proseNextSection}
                  onNavigateToSection={handleNavigateToSourceId}
                />
              )}
              {isWaitingForReviewSessionPosition ? (
                <View
                  testID="reading-review-position-loading"
                  className="absolute inset-0 items-center justify-center bg-surface-canvas"
                  style={surfaces.page}
                >
                  <ActivityIndicator
                    size="large"
                    color={colors.action.primaryBg}
                  />
                  <Text className="mt-3 text-xs font-semibold text-text-secondary">
                    {t("reading:review.opening")}
                  </Text>
                </View>
              ) : null}
            </View>
          </ReadingWordWiseContext.Provider>
        </ReadingLexicalGestureContext.Provider>

        {chapter ? (
          <MobileReviewChapterDock
            title={article?.title ?? ""}
            onBottomInsetChange={setReviewDockInset}
            previous={reviewHighlightNavigationTargets.previous}
            next={reviewHighlightNavigationTargets.next}
            onJump={handleReviewJumpToSentence}
            onComplete={() => void completeContentReview()}
            articleReady={reviewSessionId !== null}
            articleTargets={
              reviewSessionId !== null ? reviewTargets : undefined
            }
            sentenceReady={sentenceLocatorReady}
            busy={isReviewSubmitting || pendingReviewSignalWrites > 0}
            lookupCount={Math.max(
              0,
              reviewSignalsList.length - pendingReviewSignalWrites,
            )}
            onHelp={() => {
              const index = chapter.locator?.sentence_index;
              if (sentenceLocatorReady && index != null)
                selectReviewSentence(allSentences[index], index, true);
            }}
          />
        ) : null}
        {chapter && reviewHelpOpen && selectedHelpSentence ? (
          <MobileReviewSentenceHelpPanel
            key={selectedHelpSentence.key}
            target={selectedHelpSentence}
            beforeReveal={beforeReviewHelp}
            onClose={closeReviewHelp}
          />
        ) : null}
        {isContentReviewMode &&
        !chapter &&
        !isWaitingForReviewSessionPosition ? (
          <View className="absolute bottom-6 left-4 right-4 gap-2">
            <ReadingReviewHighlightNavigation
              previousTarget={reviewHighlightNavigationTargets.previous}
              nextTarget={reviewHighlightNavigationTargets.next}
              onJumpToSentence={handleReviewJumpToSentence}
            />
            <TouchableOpacity
              accessibilityLabel={t("reading:review.openDrawer")}
              activeOpacity={1}
              className="flex-row items-center justify-between rounded-2xl border border-border-default bg-surface-raised px-4 py-3 shadow-lg"
              style={nativeWindFallbacks.borderDefault}
              onPress={() => setReviewSheetVisible(true)}
            >
              <View className="flex-1 min-w-0 pr-3">
                <Text className="text-[10px] uppercase tracking-wider text-text-muted font-bold">
                  {t("reading:articleReview")}
                </Text>
                <Text
                  className="mt-1 text-xs leading-5 text-text-secondary"
                  numberOfLines={1}
                >
                  {isReviewSessionLoading
                    ? t("reading:review.starting")
                    : reviewSessionId
                      ? `${t("reading:review.targetCount", {
                          count: reviewAgendaItems.length,
                          formattedCount: formatter.formatNumber(
                            reviewAgendaItems.length,
                          ),
                        })} · ${t("reading:review.lookupSaved", {
                          count: reviewSignalsList.length,
                          formattedCount: formatter.formatNumber(
                            reviewSignalsList.length,
                          ),
                        })}`
                      : t("reading:review.unavailableShort")}
                </Text>
              </View>
              <View className="flex-row items-center rounded-full bg-action-primary-bg px-3 py-2">
                <ListChecks color={colors.text.inverse} size={16} />
                <Text className="ml-2 text-[11px] font-bold uppercase text-text-inverse">
                  {t("reading:actions.open")}
                </Text>
              </View>
            </TouchableOpacity>
          </View>
        ) : null}

        {readerChromeState.showTextLearningControls && !isContentReviewMode ? (
          <ReadingSideEntry
            label={
              isInitialLookupItemsLoading
                ? t("reading:lookupTrigger.loading")
                : lookupCountHint > 0
                  ? t("reading:lookupTrigger.labelWithCount", {
                      formattedCount: formatter.formatNumber(lookupCountHint),
                    })
                  : t("reading:lookupTrigger.label")
            }
            countLabel={isInitialLookupItemsLoading ? "..." : lookupCountLabel}
            onPress={() => setLookupVisible(true)}
          />
        ) : null}

        {!isContentReviewMode && !isPageReader ? (
          <TouchableOpacity
            className="absolute bottom-6 right-4 rounded-full border border-border-default bg-surface-raised px-3 py-2"
            style={nativeWindFallbacks.borderDefault}
            onPress={() => rendererRef.current?.jumpToSentence(0)}
          >
            <Text className="text-text-secondary text-[10px] font-bold uppercase">
              {t("reading:actions.top")}
            </Text>
          </TouchableOpacity>
        ) : null}

        <ReadingCollocationDiagnostics
          visible={
            READING_COLLOCATION_DIAGNOSTICS_ENABLED &&
            readingCollocationBootstrapEligible &&
            !isContentReviewMode &&
            !isPageReader
          }
          sourceId={articleSourceId}
          bootstrapEnabled={readingCollocationBootstrapEnabled}
          snapshot={article?.collocation_bootstrap}
          request={article?.readerDiagnostics}
          loader={collocationLoaderDiagnostics}
        />

        <ReadingTocSheet
          visible={tocVisible}
          toc={tocItems}
          currentSourceId={articleSourceId}
          tocProgressBySourceId={tocProgressBySourceId}
          isLoadingMore={isTocUnitsLoading}
          hasMore={tocHasMore}
          onLoadMore={() => {
            if (!isTocUnitsLoading && tocHasMore) {
              void loadTocUnits({ append: true });
            }
          }}
          onClose={() => setTocVisible(false)}
          onSelectSourceId={handleTocSelect}
        />

        <ReadingLookupSheet
          visible={lookupVisible}
          items={lookupItems}
          loadFailed={lookupLoadFailed}
          isLoading={isLookupItemsLoading}
          hasMore={lookupHasMore}
          onLoadMore={() => {
            void loadLookupItems(articleSourceId, { append: true });
          }}
          onRetry={() => {
            void loadLookupItems(articleSourceId);
          }}
          onClose={handleLookupSheetClose}
          onJumpToSentence={handleLookupSheetJump}
          onDeleteItem={handleDeleteLookupItem}
        />

        {isContentReviewMode && !chapter ? (
          <ReadingReviewSheet
            visible={reviewSheetVisible}
            title={article?.title || t("reading:articleReview")}
            reviewSessionId={reviewSessionId}
            isReviewSessionLoading={isReviewSessionLoading}
            isReviewSubmitting={
              isReviewSubmitting || pendingReviewSignalWrites > 0
            }
            targets={reviewAgendaItems}
            savedLookupCount={reviewSignalsList.length}
            onClose={() => setReviewSheetVisible(false)}
            onJumpToSentence={handleReviewJumpToSentence}
            onComplete={() => void completeContentReview()}
            onUserActivity={recordArticleReviewInteraction}
          />
        ) : null}

        {/* Dictionary Modal */}
        <DictionaryModal
          visible={modalVisible}
          onClose={handleCloseModal}
          inspectorData={explainer.inspectorData}
          contextExplanation={explainer.contextExplanation}
          explanationStore={explainer.explanationStore}
          isInspecting={explainer.isInspecting}
          onRetryDictionary={explainer.retryDictionary}
          isExplaining={explainer.isExplaining}
          selectedWord={explainer.selectedWord}
          explainStyle={explainer.explainStyle}
          generatedImage={explainer.generatedImage}
          isGeneratingImage={explainer.isGeneratingImage}
          imagePrompt={explainer.imagePrompt}
          onExplainStyle={explainer.changeExplainStyle}
          onGenerateImage={explainer.generateImage}
          onMarkAsKnown={handleMarkAsKnown}
          onAddToReview={handleAddToReview}
          showVocabularyActions={!isContentReviewMode}
          autoPronounce={autoPronounce && explainer.automaticLookupAudioAllowed}
          onPronunciationStarted={recordPronunciationStarted}
          onLookupInteraction={explainer.recordLookupInteraction}
          onLookupTerm={(term, origin) =>
            handleWordClick(
              term,
              explainer.currentSentenceContext || "",
              lastKnownSentenceIndexRef.current ?? undefined,
              term,
              origin,
            )
          }
          onUserActivity={handleDictionaryUserActivity}
          currentSentenceContext={explainer.currentSentenceContext}
          lookupSourceMeta={{
            sourceType: "epub",
            sourceId: articleSourceId || null,
            sourceTitle: lookupSourceTitle,
            chapterTitle: article?.title || null,
          }}
          contextualLookupSessionKey={explainer.contextualLookupSession?.key}
          conversation={
            explainer.contextualLookupSession
              ? explainer.conversation
              : undefined
          }
        />

        {/* Sentence Inspector Modal */}
        <SentenceInspectorModal
          visible={inspectorVisible}
          onClose={() => {
            setInspectorVisible(false);
            setSelectedUnclearInfo(null);
          }}
          sentence={selectedSentence}
          unclearType={selectedUnclearInfo?.unclear_choice}
          onAssistanceRequested={handleSentenceAssistanceRequested}
        />

        {/* Image Lightbox */}
        <ImageLightbox
          visible={lightboxVisible}
          imageUrl={lightboxImage}
          altText={lightboxAltText}
          caption={lightboxCaption}
          onClose={() => {
            setLightboxVisible(false);
            setLightboxAltText(null);
            setLightboxCaption(null);
          }}
        />
      </ReadingFinale>
    </SafeAreaView>
  );
}

export default ReadingScreen;
