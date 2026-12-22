import { lexicalFields, materialLanguage } from "@noquitlingo/language-core";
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
import { MobileSentenceHelpPanel } from "../../src/features/reading/SentenceHelpPanel";
import {
  parseReviewChapterLocation,
  reviewLexicalTerm,
  assertReadingLookupPage,
  canonicalizeLexicalText,
  normalizeContextualLookupSentence,
  normalizeReadingLookupText,
  resolveReadingReviewTarget,
  type SentenceHelpTarget,
} from "@noquitlingo/shared";
import { ReadingFinale } from "../../src/features/reading/native/ReadingFinale";
import { ReserveStackedHints } from "../../src/features/reading/native/proseLayout";
import {
  useBoundedViewport,
  useMiniPlayerHeight,
  useUploadClearance,
} from "../../src/lib/mobileWindowInsets";
import { MINI_PLAYER_GUTTER } from "../../src/components/ui/miniPlayerDockGeometry";
import { getPlayerBarBottomOffset } from "../../src/navigation/tabBarStyle";
import { getMobileClientCache } from "../../src/lib/mobileClientCache";
import { mobileReadingRequest } from "../../src/lib/mobileChapterDelivery";
import {
  View,
  Text,
  TouchableOpacity,
  Platform,
  InteractionManager,
  AppState,
} from "react-native";
import {
  useFocusEffect,
  useLocalSearchParams,
  useNavigation,
  Stack,
  useRoute,
  useRouter,
} from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { message as describeMessage } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  useReadingWordWise,
  getActionFailureFeedback,
  useReadingBookItem,
  isFinalBookChapter,
  ReadingTextContext,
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
} from "@noquitlingo/shared";
import {
  createReadingActivityContribution,
  reviewActivity,
  selectLatestReadingLookupHistory,
} from "@noquitlingo/shared/current-activity";
import {
  recordMobileReadingAssistanceActivity,
  recordMobileReadingLookupActivity,
} from "../../src/currentActivity/mobileReadingActivity";
import { useEventCallback } from "../../src/hooks/useEventCallback";
import useWordExplainer from "../../src/hooks/useWordExplainer";
import { useAiFeaturePermission } from "../../src/features/ai-consent/useAiPermissions";
import { vocabularyApi, type ReviewWorkspaceEntry } from "@noquitlingo/api";
import type { LookupLoggedPayload } from "../../src/hooks/useWordExplainer";
import {
  lexicalMasteryApi,
  apiDelete,
  apiGet,
  apiPost,
  authService,
  contentProgressApi,
  readingApi,
  type ContentAnchor,
} from "@noquitlingo/api";
import { useSettingsStore, useAuthStore } from "@noquitlingo/store";
import { useReaderNanoWarmup } from "@noquitlingo/shared/speech/nano/use-preparation";
import {
  nativeNanoPreparation,
  warmNativeNanoSpeech,
} from "../../src/services/NanoSpeechService";
import { extractCustomWordbookHighlights } from "../../src/utils/customWordbook";
import { DictionaryModal } from "../../src/components/DictionaryModal";
import { SentenceInspectorModal } from "../../src/components/SentenceInspectorModal";
import ImageLightbox from "../../src/components/ImageLightbox";
import { showNativeAlert } from "../../src/components/ui/nativeDialog";
import {
  dismissNativeNotice,
  showNativeNotice,
} from "../../src/components/ui/nativeNotice";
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
import { useReopenContinueBook } from "../../src/features/reading/useReopenContinueBook";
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
import { useReadingLookupCount } from "../../src/features/reading/useReadingLookupCount";
import { ReadingMarkerPronunciation } from "../../src/features/reading/ReadingMarkerPronunciation";
import {
  buildInitialReadingCollocationEntries,
  getReadingArticleSentences,
  getReadingCollocationCacheScopeKey,
  isReadingCollocationBootstrapEligible,
  shouldUseReadingCollocationBootstrap,
} from "../../src/features/reading/collocationBootstrap";
import { startWordWiseTrace } from "../../src/features/diagnostics/wordWiseTrace";
import { buildReadingRenderArticle } from "../../src/features/reading/renderArticle";
import {
  addSuppressedReadingHighlight,
  buildVisibleReadingHighlightSet,
  removeMasteredReadingText,
  removeSuppressedReadingHighlight,
} from "../../src/features/reading/readingHighlights";
import {
  applyReadingMarkerTap,
  buildMarkerModeLookupInput,
  getNextReadingMarkerTapMode,
  openReadingDictionaryTap,
  resolveMarkerModeSentenceIndex,
  shouldOpenDictionaryForReadingTap,
} from "../../src/features/reading/markerMode";
import {
  buildReadingArticleRoute,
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
  type NativeReadingReviewPosition,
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
import {
  ReadingGuide,
  useReadingGuide,
} from "../../src/features/reading/native/ReadingGuide";
import { CollapsibleReadingToolbar } from "../../src/features/reading/native/CollapsibleReadingToolbar";
import { ArrowUp } from "lucide-react-native";
import { useReaderChrome } from "@noquitlingo/shared/reader-chrome";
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
import { ReadingCollocationDiagnostics } from "../../src/features/reading/native/ReadingCollocationDiagnostics";
import {
  ReadingTocSheet,
  type ReadingTocProgress,
} from "../../src/features/reading/native/ReadingTocSheet";
import { mobileRoutes } from "../../src/navigation/routes";
import { useFocusedActivitySource } from "../../src/currentActivity/useFocusedActivitySource";
import { useMobileReviewActivityTracker } from "../../src/features/review/hooks/useMobileReviewActivityTracker";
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
    anchor?: ContentAnchor | null;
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
  const { params: routeParams } = useRoute();
  // The search-params hook decodes nested escapes such as the Review letter %23.
  const reviewReturn = (routeParams as Record<string, unknown> | undefined)
    ?.review_return;
  const route = parseReviewChapterLocation({
    ...params,
    review_return: reviewReturn,
  });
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
    resume,
    resume_nonce,
  } = useLocalSearchParams<{
    id: string;
    resume?: string;
    resume_nonce?: string;
  }>();
  const router = useRouter();
  const { retire } = useReadingNavigationFlow();
  const reviewEntry = chapter?.session.data.current;
  const id = reviewEntry?.task.unit_id ?? chapter?.route.unitId ?? routeId;
  const review = Boolean(chapter);
  const reviewSelectionPending = review && !reviewEntry;
  const nextChapter = chapter?.session.data.nextChapter;
  const upcomingId =
    nextChapter?.material_status !== "unresolved"
      ? nextChapter?.task.unit_id
      : undefined;
  const sourceId = id || "";
  useLearningAttempt(
    review ? "review" : "reading",
    id,
    Boolean(id) && !reviewSelectionPending,
  );
  const renderChapter = (
    sourceId: string,
    preloadEntry?: ReviewWorkspaceEntry,
  ) => (
    <ReadingCacheBoundary
      key={review ? sourceId : undefined}
      sourceId={sourceId}
      preloadOnly={Boolean(preloadEntry)}
      trackingOwner={review ? "review" : "reading"}
      preserveReviewReader={review}
      reviewSelectionPending={reviewSelectionPending}
      browseEntry={
        preloadEntry ? undefined : chapter?.session.data.retainedBrowseEntry
      }
      isResumeEntry={resume === "1" || Boolean(resume_nonce)}
      includeCollocationBootstrap={shouldUseReadingCollocationBootstrap({
        sourceId,
        isReviewMode: review,
      })}
      onBack={() => {
        retire();
        if (chapter) router.replace(chapter.route.returnTo as never);
        else router.back();
      }}
    >
      {(reader, onEntryReadyChange, visible) => (
        <ReadyReadingScreen
          reader={reader}
          entryVisible={visible}
          preloadEntry={preloadEntry}
          onEntryReadyChange={onEntryReadyChange}
        />
      )}
    </ReadingCacheBoundary>
  );
  return (
    <>
      <Stack.Screen options={{ headerShown: false }} />
      {review
        ? [
            renderChapter(sourceId),
            upcomingId && upcomingId !== sourceId
              ? renderChapter(upcomingId, nextChapter)
              : null,
          ]
        : renderChapter(sourceId)}
    </>
  );
}

function ReadyReadingScreen({
  reader,
  entryVisible,
  preloadEntry,
  onEntryReadyChange,
}: {
  reader: CachedMobileReader;
  entryVisible: boolean;
  preloadEntry?: ReviewWorkspaceEntry;
  onEntryReadyChange?: (ready: boolean) => void;
}) {
  const chapter = useMobileReviewChapter();
  const [selectedHelpSentence, setSelectedHelpSentence] =
    useState<SentenceHelpTarget | null>(null);
  const [reviewHelpOpen, setReviewHelpOpen] = useState(false);
  const closeReviewHelp = useCallback(() => setReviewHelpOpen(false), []);
  const preloading = Boolean(preloadEntry);
  const chapterEntry = preloadEntry ?? chapter?.session.data.current;
  // Keep the chapter mounted for the drawer and Back after its last target.
  // A retired entry no longer owns emphasis, assistance or activity.
  const currentReviewEntry =
    !preloading && chapter?.session.data.currentKnown
      ? undefined
      : chapterEntry;
  const reviewTaskKey = currentReviewEntry
    ? `${currentReviewEntry.task.key}@${currentReviewEntry.task.cycle ?? 0}`
    : undefined;
  const reviewTaskRef = useRef(reviewTaskKey);
  useLayoutEffect(() => {
    reviewTaskRef.current = reviewTaskKey;
  }, [reviewTaskKey]);
  const { t, formatter, formatMessage } = useI18n();
  const { surfaces, colors, nativeWindFallbacks } = useMobileTheme();
  const {
    id: routeId,
    resume,
    resume_nonce,
    renderer,
    source_title,
    marker_mode,
    assistant_sentence,
    assistant_revision,
  } = useLocalSearchParams<{
    id: string;
    resume?: string;
    resume_nonce?: string;
    renderer?: string;
    source_title?: string;
    marker_mode?: string | string[];
    assistant_sentence?: string;
    assistant_revision?: string;
  }>();
  const router = useRouter();
  const chapterNavigation = useNavigation();
  const exitReading = useReadingFlowExit();
  const { prepareChapterNavigation, retire: retireNavigation } =
    useReadingNavigationFlow();
  const id = chapterEntry?.task.unit_id ?? routeId;
  const isContentReviewMode = Boolean(chapter);
  const routeMarkerModeEnabled =
    !isContentReviewMode && isReadingMarkerModeRouteEnabled(marker_mode);
  const previewDiagnosticsSourceType =
    id && id.includes(":") ? id.split(":", 1)[0] || "epub" : "epub";

  useEffect(() => {
    if (preloading) return;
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
  }, [id, preloading, previewDiagnosticsSourceType]);

  useEffect(() => {
    if (!id || preloading) return;
    trackScreenView("reading_detail", { content_id: id });
  }, [id, preloading]);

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
  const coreRevision = article?.core_revision;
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
  const reviewContentRevision = String(
    article?.metadata?.artifact_key ??
      article?.metadata?.document_revision ??
      "",
  );
  const preparedReviewTarget = preloading
    ? null
    : chapter?.targetReview.data.target;
  const reviewEntryMatchesMaterial = Boolean(
    currentReviewEntry &&
    currentReviewEntry.task.unit_id === articleSourceId &&
    currentReviewEntry.sentence_index != null &&
    allSentences[currentReviewEntry.sentence_index] ===
      currentReviewEntry.context &&
    (!currentReviewEntry.revision ||
      currentReviewEntry.revision === reviewContentRevision),
  );
  const targetLocatorReady = Boolean(
    reviewEntryMatchesMaterial &&
    currentReviewEntry &&
    (!currentReviewEntry.task.eligible ||
      (chapter?.targetReview.data.ready &&
        preparedReviewTarget?.id === String(currentReviewEntry.task.item_id) &&
        preparedReviewTarget.source_id === articleSourceId &&
        preparedReviewTarget.kind === currentReviewEntry.kind &&
        (preparedReviewTarget.kind === "sentence" ||
          preparedReviewTarget.text ===
            canonicalizeLexicalText(currentReviewEntry.text)) &&
        preparedReviewTarget.sentence_index ===
          currentReviewEntry.sentence_index &&
        preparedReviewTarget.sentence_text === currentReviewEntry.context &&
        chapter.targetReview.data.contentRevision === reviewContentRevision)),
  );
  const [positionedReviewTarget, setPositionedReviewTarget] =
    useState<NativeReadingReviewPosition | null>(null);
  const [reviewEntryReady, setReviewEntryReady] = useState(false);
  const reviewPositionRef = useRef<NativeReadingReviewPosition | null>(null);
  const [settledOpening, setSettledOpening] =
    useState<NativeReadingReviewPosition | null>(null);
  const finishOpeningReviewPosition = useCallback(
    (position: NativeReadingReviewPosition) => {
      if (reviewPositionRef.current === position) setSettledOpening(position);
    },
    [],
  );
  // Layout and preparation can overlap even on the first frame of a chapter.
  // The cover still waits for both, and geometry never authorizes an action.
  const canPositionReviewTarget =
    targetLocatorReady ||
    (reviewEntryMatchesMaterial &&
      (preloading ||
        chapter?.targetReview.data.accepted ||
        (!preparedReviewTarget && !chapter?.targetReview.data.error)));
  const reviewPosition = useMemo(() => {
    if (
      !canPositionReviewTarget ||
      currentReviewEntry?.sentence_index == null ||
      currentReviewEntry.kind === "clip"
    )
      return null;
    const position: NativeReadingReviewPosition = {
      sentenceIndex: currentReviewEntry.sentence_index,
      target: resolveReadingReviewTarget(
        currentReviewEntry.context,
        currentReviewEntry.kind,
        currentReviewEntry.text,
      ),
      isVisible: () => false,
      onVisibilityChange: (visible) => {
        if (reviewPositionRef.current !== position) return;
        setPositionedReviewTarget(visible ? position : null);
      },
    };
    return position;
  }, [
    canPositionReviewTarget,
    reviewTaskKey,
    currentReviewEntry?.id,
    currentReviewEntry?.sentence_index,
    currentReviewEntry?.context,
    currentReviewEntry?.kind,
    currentReviewEntry?.text,
    articleSourceId,
    reviewContentRevision,
  ]);
  // Geometry belongs to this selection and material, not to the asynchronous
  // attempt receipt. A different target, cycle or revision needs fresh proof.
  reviewPositionRef.current = reviewPosition;
  const targetPositionReady = Boolean(
    reviewPosition && positionedReviewTarget === reviewPosition,
  );
  const isTargetPositionReady = useCallback(
    () =>
      Boolean(
        reviewPosition &&
        reviewPositionRef.current === reviewPosition &&
        reviewPosition.isVisible(),
      ),
    [reviewPosition],
  );
  const reviewResumeSentenceIndex =
    reviewPosition && !targetPositionReady
      ? reviewPosition.sentenceIndex
      : null;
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
  const offlinePronunciation = useSettingsStore(
    (state) => state.lookupPronunciationSource === "client",
  );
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
  const defaultLanguage = useSettingsStore((state) => state.learningLanguage);
  const { learningLanguage, contentLanguage } = materialLanguage(
    article?.metadata,
    defaultLanguage,
  );
  const readingText = useMemo(
    () => ({ learningLanguage, revision: coreRevision ?? undefined }),
    [learningLanguage, coreRevision],
  );
  const highlightState = useEffectiveHighlightSets(learningLanguage);
  const activeWordbookPhraseSet = highlightState.wordbookPhraseSet;
  // A staged chapter needs native geometry only. Don't generate phrases or
  // fetch the full lookup history for a chapter the learner may never open.
  const deferReviewExtras = isContentReviewMode && !reviewEntryReady;
  const phrasePermission = useAiFeaturePermission(
    "phrase",
    !!article && !deferReviewExtras,
  );
  const {
    collocationStore,
    loadCollocations,
    prefetchCollocations,
    diagnostics: collocationLoaderDiagnostics,
  } = useCollocationLoader({
    learningLanguage,
    enabled: !!article,
    generationPermission: phrasePermission,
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
  const {
    count: lookupCountHint,
    rememberLookup,
    forgetLookup,
    setMastered: setLookupMastered,
  } = useReadingLookupCount(
    articleSourceId,
    article?.lookupTerms,
    effectiveKnownWords,
    Math.max(lookupItems.length, article?.reader_bootstrap?.lookup.count ?? 0),
    learningLanguage,
  );
  const [lookupLoadFailed, setLookupLoadFailed] = useState(false);
  const [lookupLoadedSourceId, setLookupLoadedSourceId] = useState("");
  const [lookupHasMore, setLookupHasMore] = useState(false);
  const [isLookupItemsLoading, setIsLookupItemsLoading] = useState(false);
  const playerHeight = useMiniPlayerHeight();
  // The reader excludes the safe area. End the prose viewport above the bar
  // so a sentence can't disappear beneath it and resume on the other side.
  const playerInset =
    playerHeight > 0 && !isContentReviewMode
      ? getPlayerBarBottomOffset(0, false) + playerHeight + MINI_PLAYER_GUTTER
      : undefined;
  const [scrolledSource, setScrolledSource] = useState<string | null>(null);
  const onReaderScroll = useCallback(
    (
      offset: number,
      height?: number,
      userDriven?: boolean,
      hasEarlierChunks = false,
    ) => {
      chrome.actions.scrollTo(offset, height, userDriven);
      setScrolledSource(
        hasEarlierChunks || offset > 44 ? articleSourceId : null,
      );
    },
    [articleSourceId, chrome.actions.scrollTo],
  );
  const uploadClearance = useUploadClearance();
  const topButtonBottom =
    (playerInset ?? 24) +
    uploadClearance +
    (playerInset && uploadClearance ? 6 : 0);
  const [suppressedLookupTexts, setSuppressedLookupTexts] = useState<string[]>(
    [],
  );
  const [tocProgressBySourceId, setTocProgressBySourceId] = useState<
    Record<string, ReadingTocProgress>
  >({});
  const [pendingTocCompletionId, setPendingTocCompletionId] = useState<
    string | null
  >(null);
  const [tocUnits, setTocUnits] = useState<ReadingTocUnitItem[]>([]);
  const [tocLoadedSourceItemId, setTocLoadedSourceItemId] = useState("");
  const [tocHasMore, setTocHasMore] = useState(false);
  const [isTocUnitsLoading, setIsTocUnitsLoading] = useState(false);
  const [accessToken, setAccessToken] = useState("");
  const [visibleSentenceIndex, setVisibleSentenceIndex] = useState<
    number | null
  >(null);
  const [readyPage, setReadyPage] = useState<VisiblePageReadinessEvent | null>(
    null,
  );
  const continuingSourceRef = useRef<string | null>(null);
  const visibleSentenceIndexRef = useRef<number | null>(null);
  const readingReviewContextSequenceRef = useRef(0);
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
  const reviewAttemptId = chapter?.targetReview.data.attemptId;
  const reviewActivityItem = useMemo<ReviewActivityItem | null>(() => {
    if (
      !targetLocatorReady ||
      !chapter?.targetReview.data.ready ||
      !preparedReviewTarget ||
      !reviewAttemptId
    )
      return null;
    return {
      reviewKind:
        preparedReviewTarget.kind === "sentence" ? "sentence" : "article",
      reviewItemId: preparedReviewTarget.id,
      reviewSessionId: reviewAttemptId,
      reviewMode: "due",
      sourceType: preparedReviewTarget.source_type,
      sourceId: preparedReviewTarget.source_id,
    };
  }, [
    targetLocatorReady,
    chapter?.targetReview.data.ready,
    preparedReviewTarget,
    reviewAttemptId,
  ]);
  const {
    recordInteraction: recordArticleReviewInteraction,
    stop: stopArticleReviewActivity,
  } = useMobileReviewActivityTracker({
    item: reviewActivityItem,
    enabled: isReaderFocused && Boolean(reviewActivityItem),
  });
  const [restorePhase, setRestorePhaseState] =
    useState<ReaderRestorePhase>("idle");
  const effectiveMarkerModeEnabled = !isContentReviewMode && markerModeEnabled;
  const [readerForeground, setReaderForeground] = useState(
    AppState.currentState === "active",
  );
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) =>
      setReaderForeground(state === "active"),
    );
    return () => subscription.remove();
  }, []);

  const handleBookComplete = useCallback(() => {
    retireNavigation();
    exitReading();
  }, [exitReading, retireNavigation]);

  const returnToReadingReview = useCallback(async () => {
    retireNavigation();
    if (chapter) {
      try {
        await stopArticleReviewActivity("route_exit");
      } catch (error) {
        reportMobileActionFailure(error, {
          operation: "reading_review.activity.flush_on_exit",
          severity: "warning",
        });
      }
      router.replace(chapter.route.returnTo as never);
    } else {
      router.back();
    }
  }, [
    chapter?.route.returnTo,
    retireNavigation,
    router,
    stopArticleReviewActivity,
  ]);

  const reviewTargetStudySets = useMemo(
    () => ({
      wordSet: new Set(
        currentReviewEntry?.kind === "word"
          ? [currentReviewEntry.text.toLowerCase()]
          : [],
      ),
      phraseSet: new Set(
        currentReviewEntry?.kind === "phrase"
          ? [currentReviewEntry.text.toLowerCase()]
          : [],
      ),
    }),
    [currentReviewEntry?.kind, currentReviewEntry?.text],
  );
  useEffect(() => {
    readingReviewContextSequenceRef.current = 0;
  }, [reviewTaskKey]);

  // Sentence Inspector State
  const [inspectorVisible, setInspectorVisible] = useState(false);
  const [selectedSentence, setSelectedSentence] = useState<{
    text: string;
    learningLanguage: NonNullable<typeof learningLanguage>;
    contentLanguage: string;
  } | null>(null);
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
  const tocCompletionRef = useRef<symbol | null>(null);
  const tocUndoNoticeRef = useRef<number | null>(null);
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
  // Confirmed local mastery writes fence older lookup-log reads.
  // Pending writes keep the current highlight until they settle.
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

  useEffect(() => {
    // Effects can reconnect on the same reader without recreating its refs.
    isMountedRef.current = true;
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
            document_revision?: string | null;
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
          const pageProgress: Record<string, ReadingTocProgress> =
            buildReadingTocProgressBySourceId(page);
          const revision = response.document_revision;
          for (const unit of page) {
            const sourceId = unit.source_id?.trim();
            const saved = unit.content_progress;
            const entry = sourceId && pageProgress[sourceId];
            if (!sourceId || !entry || !saved?.total || !saved.anchor) continue;
            entry.progressPercent =
              ((saved.anchor.index + 1) / saved.total) * 100;
            if (revision) {
              entry.completionTarget = {
                request: {
                  source_id: sourceId,
                  document_revision: revision,
                  anchor: saved.anchor,
                },
                total: saved.total,
              };
            }
          }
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
    setPendingTocCompletionId(null);
    return () => {
      tocLoadGenerationRef.current += 1;
      tocCompletionRef.current = null;
      if (tocUndoNoticeRef.current !== null) {
        dismissNativeNotice(tocUndoNoticeRef.current);
        tocUndoNoticeRef.current = null;
      }
    };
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
          if (!learningLanguage) return;
          const limit = READING_LOOKUP_LOG_PAGE_SIZE;
          let offset = append ? lookupNextOffsetRef.current : 0;
          const logs: ReadingLookupLogItem[] = [];
          let hasMore = false;

          while (true) {
            const params = new URLSearchParams({
              source_id: normalizedSourceId,
              learning_language: learningLanguage,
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
            assertReadingLookupPage(page, learningLanguage);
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
              : baseMapped.filter(
                  (item) =>
                    !confirmedMastered.has(canonicalizeLexicalText(item.text)),
                );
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
    [findUniqueSentenceIndex, learningLanguage],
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
      const term = canonicalizeLexicalText(text);
      const generation = lookupLoadGenerationRef.current;
      scheduleDeferredMarkerWork(() => {
        if (
          generation !== lookupLoadGenerationRef.current ||
          locallyMasteredRef.current.has(term)
        ) {
          return;
        }
        rememberLookup(term);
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
      rememberLookup,
      resolveSentenceIndex,
      scheduleDeferredMarkerWork,
    ],
  );

  const lookupContentRevision = String(
    article?.metadata?.artifact_key ??
      article?.metadata?.document_revision ??
      "",
  );
  const explainer = useWordExplainer({
    onLookupLogged: handleLookupLogged,
    contentLanguage,
    logLookups: !!learningLanguage && !isContentReviewMode,
    contentRevision: lookupContentRevision,
  });
  const automaticPronunciationAllowed =
    learningLanguage === "en" &&
    autoPronounce &&
    explainer.automaticLookupAudioAllowed;
  const playMarkerPronunciationRef = useRef<((text: string) => void) | null>(
    null,
  );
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
              learningLanguage,
              revision: coreRevision,
            },
            sentences: allSentences,
            focusedSentenceIndex: visibleSentenceIndex ?? undefined,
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
                  sentenceIndex:
                    explainer.contextualLookupSession?.context.selection
                      .sentence_index,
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
      coreRevision,
      learningLanguage,
      explainer.currentSentenceContext,
      explainer.contextualLookupSession,
      explainer.selectedWord,
      isContentReviewMode,
      activityRecentLookups,
      lookupSourceTitle,
      visibleSentenceIndex,
      t,
    ],
  );

  useFocusedActivitySource(
    preloading ? null : "mobile:reading",
    readingActivityContribution
      ? {
          contribution: readingActivityContribution,
          role: "primary",
          attention: "focused",
          signature: `${articleSourceId}:${coreRevision ?? ""}:${visibleSentenceIndex ?? ""}:${explainer.contextualLookupSession?.context.selection.sentence_index ?? ""}:${explainer.selectedWord || ""}:${isContentReviewMode ? "review" : "article"}:${activityRecentLookups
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
    closeWordInspector();
  }, [reviewTaskKey, closeWordInspector]);

  const effectiveLookupItems = renderLookupItems;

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

  const knownWordsRef = useRef(effectiveKnownWords);
  useLayoutEffect(() => {
    knownWordsRef.current = effectiveKnownWords;
  }, [effectiveKnownWords]);

  const readerChromeState = useMemo(
    () => getMobileReaderChromeState(renderArticle),
    [renderArticle],
  );
  const isPageReader = readerChromeState.readerMode === "page";

  const requestedSentence =
    typeof assistant_sentence === "string" && /^\d+$/.test(assistant_sentence)
      ? Number(assistant_sentence)
      : undefined;
  const assistantSentenceIndex =
    requestedSentence !== undefined &&
    assistant_revision &&
    assistant_revision === coreRevision &&
    Number.isSafeInteger(requestedSentence) &&
    allSentences[requestedSentence]
      ? requestedSentence
      : undefined;
  const resumeAnchor = useMemo(() => {
    if (isContentReviewMode) return null;
    return assistantSentenceIndex === undefined
      ? getResumeAnchor(article)
      : { kind: "sentence" as const, index: assistantSentenceIndex };
  }, [article, assistantSentenceIndex, isContentReviewMode]);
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
      if (preloading) return;
      setIsReaderFocused(true);
      return () => {
        // Back can interrupt momentum before its terminal scroll event.
        if (readerProgressOwnerKeyRef.current && isReaderScrollingRef.current) {
          rendererRef.current?.publishCurrentAnchor();
        }
        continuingSourceRef.current = null;
        setIsReaderFocused(false);
        flushReadingOnBlur({ flushProgress, flushActivity });
      };
    }, [flushActivity, flushProgress, preloading]),
  );

  useEffect(() => {
    if (preloading) return;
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
  }, [articleSourceId, preloading]);

  const isArticleFetchSettled = Boolean(
    article && articleSourceId.trim() && reader.stateReady,
  );

  useLayoutEffect(() => {
    lookupLoadGenerationRef.current += 1;
    lookupRequestRef.current = null;
    setIsLookupItemsLoading(false);
    setSuppressedLookupTexts([]);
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
  }, [articleSourceId, learningLanguage]);

  useEffect(() => {
    if (
      deferReviewExtras ||
      !article ||
      !isArticleFetchSettled ||
      !articleSourceId
    )
      return;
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
    deferReviewExtras,
    loadLookupItems,
    lookupLoadedSourceId,
    lookupVisible,
  ]);

  useEffect(() => {
    if (
      !article ||
      !isArticleFetchSettled ||
      preloading ||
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
    preloading,
    previewDiagnosticsSourceType,
    readingCollocationBootstrapEnabled,
  ]);

  useEffect(() => {
    if (preloading) return;
    recordReadingPreviewDiagnostic("restore.phase", {
      dimensions: { phase: restorePhase },
      measurements: {
        visible_sentence_index: visibleSentenceIndexRef.current,
      },
    });
  }, [preloading, restorePhase]);

  useEffect(() => {
    if (preloading) return;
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
    preloading,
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
    if (!errorDescriptor || preloading) return;
    recordReadingPreviewDiagnostic("article.error", {
      dimensions: {
        error_kind: "ArticleLoadError",
      },
    });
  }, [errorDescriptor, preloading]);

  const readerBootstrapReady = isArticleFetchSettled;
  const readerPositionReady =
    !preloading &&
    readerBootstrapReady &&
    !shouldSuppressAnchorReportForRestore(restorePhase) &&
    (!isContentReviewMode || targetLocatorReady) &&
    (isPageReader
      ? readyPage?.sourceId === articleSourceId
      : visibleSentenceIndex !== null);
  const recordActiveLearning = useActiveLearning(
    readerPositionReady,
    articleSourceId,
  );
  const formattedCount = formatter.formatNumber(lookupCountHint);
  const lookupCountLabel = article?.reader_bootstrap?.lookup.capped
    ? t("dictionary:readingLookups.cappedCount", { formattedCount })
    : formattedCount;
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
      if (deferReviewExtras || isPageReader || !allSentences.length) {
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
      deferReviewExtras,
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
      deferReviewExtras ||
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
    deferReviewExtras,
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
    () =>
      normalizeArticleNodes(article, {
        localization: { formatter, t },
        continuousProse:
          !isContentReviewMode && !shouldUsePinnedReadingRenderer,
      }),
    [
      article?.blocks,
      article?.metadata?.filename,
      article?.sentence_count,
      article?.title,
      article?.word_count,
      formatter,
      t,
      isContentReviewMode,
      shouldUsePinnedReadingRenderer,
    ],
  );
  const stageProseResume =
    Boolean(onEntryReadyChange) &&
    !isContentReviewMode &&
    !isPageReader &&
    (!shouldUsePinnedReadingRenderer || Platform.OS === "ios") &&
    resumeSentenceIndex !== null &&
    normalizedArticleNodes.sentenceToNodeIndex[resumeSentenceIndex] != null;
  const [positionedResumeKey, setPositionedResumeKey] = useState("");
  const preparingResume =
    stageProseResume && positionedResumeKey !== restoreRequestKey;
  const stageReviewEntry =
    Boolean(onEntryReadyChange && chapter) &&
    !reviewEntryReady &&
    !isPageReader &&
    !shouldUsePinnedReadingRenderer;
  const preparingReviewTarget =
    stageReviewEntry &&
    reviewEntryMatchesMaterial &&
    currentReviewEntry?.task.kind === "reading_target" &&
    currentReviewEntry.task.eligible &&
    !preparedReviewTarget &&
    !chapter?.targetReview.data.error;
  const positioningOpeningReview =
    stageReviewEntry &&
    reviewPosition &&
    settledOpening !== reviewPosition &&
    (reviewPosition.target.kind === "sentence" ||
      reviewPosition.target.range) &&
    normalizedArticleNodes.sentenceToNodeIndex[reviewPosition.sentenceIndex] !=
      null;
  const preparingEntry = Boolean(
    preloading ||
    preparingResume ||
    preparingReviewTarget ||
    positioningOpeningReview,
  );
  useReopenContinueBook(
    entryVisible &&
      !preparingEntry &&
      !isContentReviewMode &&
      readerBootstrapReady &&
      article?.source_type === "epub" &&
      (!isPageReader || readyPage?.sourceId === articleSourceId)
      ? articleSourceId
      : undefined,
    "reading",
    restoreRequestKey,
  );
  const warmReaderSpeech = useCallback(() => {
    // A native scroll/blur can arrive before the React effect cleans up.
    if (!isReaderScrollingRef.current && chapterNavigation.isFocused())
      warmNativeNanoSpeech();
  }, [chapterNavigation]);
  useReaderNanoWarmup(
    readerPositionReady &&
      !preparingResume &&
      !isPageReader &&
      isReaderFocused &&
      readerForeground &&
      !isReaderScrolling &&
      offlinePronunciation &&
      automaticPronunciationAllowed,
    nativeNanoPreparation,
    warmReaderSpeech,
  );
  useLayoutEffect(() => {
    if (preparingEntry || !onEntryReadyChange) return;
    // Reveal once per visit. Advancing to another target in this reader
    // should not bring the entry cover back.
    if (isContentReviewMode) setReviewEntryReady(true);
    onEntryReadyChange(true);
    return () => onEntryReadyChange(false);
  }, [isContentReviewMode, onEntryReadyChange, preparingEntry]);
  const wordWiseNoticeRef = useRef<number | null>(null);
  const {
    data: { controller: wordWise },
  } = useReadingWordWise({
    learningLanguage,
    contentLanguage,
    scopeKey: JSON.stringify([
      getApiBaseUrl(),
      wordWiseUserId,
      learningLanguage,
      articleSourceId,
    ]),
    autoEnabled: wordWiseEnabled === true,
    includeUnhighlightedCollocations:
      wordWiseIncludeUnhighlightedCollocations === true,
    active:
      !!learningLanguage &&
      isReaderFocused &&
      readerForeground &&
      !isContentReviewMode,
    paused:
      (!preparingResume && isReaderScrolling) ||
      (!stageProseResume && shouldSuppressAnchorReportForRestore(restorePhase)),
    onFailure: (retry) => {
      const admitted = authService.captureLocalAdmissionGuard();
      wordWiseNoticeRef.current = showNativeNotice({
        message: t("reading:wordWise.failed"),
        tone: "warning",
        durationMs: 6000,
        action: {
          label: t("common:actions.retry"),
          showLabel: true,
          onPress: () => {
            if (admitted()) retry();
          },
        },
      });
    },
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
  useEffect(() => {
    return () => {
      if (wordWiseNoticeRef.current !== null) {
        dismissNativeNotice(wordWiseNoticeRef.current);
        wordWiseNoticeRef.current = null;
      }
    };
  }, [wordWise, isReaderFocused]);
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
      if (deferReviewExtras || isPageReader || !allSentences.length) {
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
      deferReviewExtras,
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

  // Keep the text measure stable when TOP appears. In ordinary portrait
  // the controls float over the original full-width reader.
  const proseRail = useBoundedViewport();
  const proseFrame = !isContentReviewMode &&
    !isPageReader && {
      marginEnd: proseRail ? 28 : 0,
      marginBottom: playerInset,
    };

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
    !stageProseResume &&
    !isPageReader &&
    shouldSuppressAnchorReportForRestore(restorePhase)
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
    // The user has explicitly taken over. Do not discard the end of a
    // short drag (or a Back immediately afterwards) during the quiet timer.
    restoreSettleCancelRef.current?.();
    restoreSettleCancelRef.current = null;
    setTrackerProgressSuppressed(false);
    setRestorePhase("restored");
  }, [
    articleSourceId,
    claimReaderProgressOwnership,
    isPageReader,
    setTrackerProgressSuppressed,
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
      if (continuingSourceRef.current === articleSourceId) return;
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
        setReadyPage(event.ready ? event : null);
    },
    [articleSourceId],
  );
  // A single image may never scroll. Its visible image load, not the initial
  // page selection or a preload, is the first real view of its last page.
  useEffect(() => {
    if (
      !isPageReader ||
      readyPage?.pageCount !== 1 ||
      !readerPositionReady ||
      !entryVisible ||
      !isReaderFocused ||
      isContentReviewMode
    )
      return;
    claimReaderProgressOwnership();
    trackPageView(0, { immediate: true });
  }, [
    claimReaderProgressOwnership,
    entryVisible,
    isContentReviewMode,
    isPageReader,
    isReaderFocused,
    readerPositionReady,
    readyPage?.pageCount,
    trackPageView,
  ]);
  const handleVisiblePageChange = useCallback(
    (event: VisiblePageProgressEvent) => {
      if (preloading || continuingSourceRef.current === event.sourceId) return;
      recordReadingPreviewDiagnostic("page.visible", {
        measurements: {
          page_index: event.pageIndex,
          page_count: event.pageCount,
        },
      });
      const progressSuppressed = shouldSuppressAnchorReportForRestore(
        restorePhaseRef.current,
      );
      if (progressSuppressed || event.pageCount === 1) {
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
      preloading,
      setTrackerContentSource,
      trackPageView,
    ],
  );

  const recordPronunciationStarted = useCallback(
    (text: string, trigger: "explicit" | "auto") => {
      recordArticleReviewInteraction();
      if (reviewActivityItem && reviewAttemptId) {
        reviewActivity.audioPlayed({
          sourceId: "mobile:reading-review",
          resource: {
            type: "article",
            id: reviewActivityItem.sourceId,
            title: article?.title,
          },
          reviewItemId: reviewActivityItem.reviewItemId,
          reviewMode: "reading",
          reviewSessionId: reviewAttemptId,
          sequence: ++readingReviewContextSequenceRef.current,
          target: "lookup_term",
          trigger,
          sentence: text,
        });
      }
    },
    [
      article?.title,
      recordArticleReviewInteraction,
      reviewActivityItem,
      reviewAttemptId,
    ],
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
  }, [articleSourceId, learningLanguage]);
  const captureMasteryGuard = useCallback(() => {
    const runtimeCurrent = authService.captureLocalAdmissionGuard();
    const owner = masteryOwner.current;
    return () => runtimeCurrent() && masteryOwner.current === owner;
  }, []);

  const handleAddToReview = useCallback(
    async (word: string, source: "lookup" | "marker" = "lookup") => {
      const lowerWord = normalizeReadingLookupText(word);
      const term = canonicalizeLexicalText(word);
      if (!term || masteryInFlight.current.has(term)) return false;
      const isCurrent = captureMasteryGuard();
      masteryInFlight.current.add(term);
      setMasteryFailure(null);
      try {
        if (source === "marker") {
          await lexicalMasteryApi.set({
            ...lexicalFields(word, learningLanguage),
            text: word,
            mastered: false,
          });
        } else {
          await explainer.addToReview(
            word,
            isContentReviewMode
              ? undefined
              : explainer.getReadingMasteryTarget(
                  articleSourceId,
                  reviewContentRevision,
                  allSentences,
                  word,
                ),
          );
        }
        if (!isCurrent()) return false;
        // Release the route's Mark Known overlays after the durable inverse.
        locallyMasteredRef.current.delete(term);
        setLookupMastered(term, false);
        startTransition(() => {
          setMasteredLookupTexts((prev) =>
            removeMasteredReadingText(prev, lowerWord),
          );
          setSuppressedLookupTexts((prev) =>
            removeSuppressedReadingHighlight(prev, lowerWord),
          );
        });
        return true;
      } catch (error) {
        if (!isCurrent()) return false;
        throw error;
      } finally {
        masteryInFlight.current.delete(term);
      }
    },
    [
      allSentences,
      articleSourceId,
      captureMasteryGuard,
      explainer.addToReview,
      explainer.getReadingMasteryTarget,
      isContentReviewMode,
      learningLanguage,
      reviewContentRevision,
      setLookupMastered,
    ],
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
      if (!learningLanguage) return;
      recordArticleReviewInteraction();
      const normalizedText = normalizeReadingLookupText(word);
      const sentenceIndex = isContentReviewMode
        ? typeof rendererSentenceIndex === "number" &&
          Number.isSafeInteger(rendererSentenceIndex) &&
          rendererSentenceIndex >= 0 &&
          allSentences[rendererSentenceIndex] === sentence
          ? rendererSentenceIndex
          : findUniqueSentenceIndex(sentence)
        : resolveMarkerModeSentenceIndex(rendererSentenceIndex, () =>
            resolveSentenceIndex(sentence),
          );
      if (
        sentenceIndex == null ||
        (isContentReviewMode && allSentences[sentenceIndex] !== sentence)
      )
        return;
      const normalizedSourceId = articleSourceId.trim();

      const tapMode = markerTapModeRef.current;
      const shouldOpenDictionary = shouldOpenDictionaryForReadingTap({
        ...tapMode,
        activation,
      });
      playMobileHaptic("selection");

      if (shouldOpenDictionary) {
        const generation = ++lookupSelectionGeneration.current;
        const expectedTask = reviewTaskRef.current;
        if (chapter) {
          setSelectedHelpSentence(null);
          setReviewHelpOpen(false);
        }
        if (
          currentReviewEntry?.task.eligible &&
          sentenceIndex === currentReviewEntry.sentence_index &&
          !targetLocatorReady
        )
          return;
        if (
          !isMountedRef.current ||
          reviewTaskRef.current !== expectedTask ||
          lookupSelectionGeneration.current !== generation
        )
          return;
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
              sourceType: article?.source_type || "epub",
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

      if (shouldOpenDictionary) return;
      const trace = startWordWiseTrace(sentenceIndex);
      const optimisticLookupInput = buildMarkerModeLookupInput({
        sourceId: normalizedSourceId,
        sentenceIndex,
        text: normalizedText,
        sentence,
      });
      if (!optimisticLookupInput) {
        trace?.record("marker-rejected");
        return;
      }

      const term = canonicalizeLexicalText(optimisticLookupInput.text);
      if (masteryInFlight.current.has(term)) {
        trace?.record("mastery-in-flight");
        return;
      }
      const wasMastered =
        locallyMasteredRef.current.has(term) ||
        knownWordsRef.current.has(term) ||
        knownWordsRef.current.has(optimisticLookupInput.text);
      const isCurrent = captureMasteryGuard();
      const saveLookup = () => {
        if (wasMastered) {
          // Keep the restored highlight when the native sentence is recycled.
          startTransition(() => {
            setRenderLookupItems((prev) =>
              upsertLookupItem(prev, optimisticLookupInput),
            );
          });
        }
        scheduleDeferredMarkerWork(() => {
          if (!isCurrent() || locallyMasteredRef.current.has(term)) {
            trace?.record("lookup-skipped");
            return;
          }
          rememberLookup(term);
          setLookupItems((prev) =>
            upsertLookupItem(prev, optimisticLookupInput),
          );
          setLookupLoadFailed(false);

          trace?.record("lookup-start");
          void vocabularyApi
            .logLookup({
              content_revision: lookupContentRevision,
              word,
              ...lexicalFields(word, learningLanguage),
              content_language: contentLanguage,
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
              trace?.record(
                lookupId === null ? "lookup-unconfirmed" : "lookup-confirmed",
              );
              if (lookupId === null || !isCurrent()) return;
              setLookupItems((prev) =>
                attachLookupId(prev, optimisticLookupInput.key, lookupId),
              );
            })
            .catch((error) => {
              trace?.record("lookup-failed");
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
      };
      try {
        await applyReadingMarkerTap({
          lookup: optimisticLookupInput,
          wordWise,
          keepLearning: wasMastered
            ? () => handleAddToReview(word, "marker")
            : undefined,
          isCurrent,
          saveLookup,
          playPronunciation: () => playMarkerPronunciationRef.current?.(word),
          ...(trace ? { trace } : {}),
        });
      } catch (error) {
        trace?.record("marker-failed");
        if (!isCurrent()) return;
        const feedback = getMobileActionFailureFeedback(
          error,
          {
            messageDescriptor: describeMessage(
              "learning:sentenceStudy.errors.wordNotAddedMessage",
            ),
          },
          { operation: "reading.lexical_mastery.keep_learning" },
        );
        showNativeNotice({
          message: feedback.messageDescriptor,
          tone: "warning",
        });
      }
    },
    [
      allSentences,
      articleSourceId,
      article?.source_type,
      article?.title,
      accessToken,
      captureMasteryGuard,
      explainWordClick,
      handleAddToReview,
      id,
      lookupContentRevision,
      learningLanguage,
      contentLanguage,
      markerModePrefetchExplanation,
      wordWise,
      lookupSourceTitle,
      prefetchContextExplanation,
      rememberLookup,
      resolveSentenceIndex,
      findUniqueSentenceIndex,
      isContentReviewMode,
      recordArticleReviewInteraction,
      scheduleDeferredMarkerWork,
      trackWordClick,
      chapter,
      currentReviewEntry,
      targetLocatorReady,
    ],
  );

  // Review publishes several preparation and receipt updates per selection.
  // Keep memoized sentences subscribed to visual changes only; a tap must
  // still use the latest committed target and disclosure checks.
  const handleReviewWordClick = useEventCallback(handleWordClick);

  const handleRelatedTermLookup = useCallback(
    (term: string, origin?: LookupOrigin) => {
      const context = explainer.contextualLookupSession?.context;
      if (isContentReviewMode && context?.source?.id !== articleSourceId)
        return;
      void handleWordClick(
        term,
        explainer.currentSentenceContext || "",
        context?.selection.sentence_index ?? undefined,
        term,
        origin,
      );
    },
    [
      articleSourceId,
      explainer.contextualLookupSession,
      explainer.currentSentenceContext,
      handleWordClick,
      isContentReviewMode,
    ],
  );

  const handleSentenceClick = useCallback(
    (text: string, unclearInfo?: any) => {
      if (!learningLanguage) return;
      recordArticleReviewInteraction();
      trackEvent({
        event_name: "reading_sentence_tap",
        module: "reading",
        action: "sentence_tap",
        source_type: "reading",
        content_id: id,
      });
      setSelectedSentence({ text, learningLanguage, contentLanguage });
      setSelectedUnclearInfo(unclearInfo || null);
      setInspectorVisible(true);
    },
    [id, learningLanguage, contentLanguage, recordArticleReviewInteraction],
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

  const [savingReviewMastery, setSavingReviewMastery] = useState(false);
  const handleMarkAsKnown = useCallback(
    async (
      word: string,
      source: "lookup" | "gesture" | "agenda" = "lookup",
    ) => {
      const lowerWord = normalizeReadingLookupText(word);
      const term = canonicalizeLexicalText(word);
      if (!term || masteryInFlight.current.has(term)) return false;
      if (
        chapter &&
        (preloading ||
          chapter.session.data.advancing ||
          masteryInFlight.current.size)
      )
        return false;
      const isCurrent = captureMasteryGuard();
      const expectedTask = reviewTaskRef.current;
      const lookupGeneration = lookupSelectionGeneration.current;
      masteryInFlight.current.add(term);
      if (chapter) {
        recordArticleReviewInteraction();
        setSavingReviewMastery(true);
      }
      setMasteryFailure(null);

      if (source === "gesture") {
        setModalVisible(false);
        closeWordInspector();
      }

      try {
        const save = () =>
          lexicalMasteryApi.set({
            ...lexicalFields(word, learningLanguage),
            text: word,
            mastered: true,
          });
        if (
          chapter &&
          currentReviewEntry?.task.eligible &&
          reviewLexicalTerm(currentReviewEntry) === term
        ) {
          if (!(await chapter.targetReview.actions.retireForMastery(save)))
            return false;
        } else {
          await save();
        }
        if (!isCurrent() || reviewTaskRef.current !== expectedTask)
          return false;
        playMobileHaptic(
          source === "gesture" ? "double-confirm" : "confirm",
          isCurrent,
        );
        locallyMasteredRef.current.add(term);
        setLookupMastered(term, true);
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

        if (
          !chapter ||
          (source === "lookup" &&
            lookupSelectionGeneration.current === lookupGeneration)
        ) {
          explainer.recordLookupInteraction({
            type: "vocabulary_mastery_changed",
            mastered: true,
          });
          if (chapter) {
            setModalVisible(false);
            closeWordInspector();
          }
        }
        if (chapter) {
          // The write already succeeded. The dock owns any navigation retry;
          // never repeat mastery or submit a rating to recover from a read.
          void chapter.session.actions.removeKnown(term).catch(() => undefined);
        }
        return true;
      } catch (e) {
        if (!isCurrent()) return false;
        if (source === "lookup") throw e;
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
        if (chapter) {
          showNativeNotice({
            message: feedback.messageDescriptor,
            tone: "warning",
          });
          return false;
        }
        setMasteryFailure({
          message: formatMessage(feedback.messageDescriptor),
          retry: () => {
            if (isCurrent()) void handleMarkAsKnown(word, "gesture");
          },
        });
        return false;
      } finally {
        masteryInFlight.current.delete(term);
        if (chapter && isCurrent()) setSavingReviewMastery(false);
      }
    },
    [
      captureMasteryGuard,
      chapter,
      currentReviewEntry,
      preloading,
      recordArticleReviewInteraction,
      closeWordInspector,
      explainer.recordLookupInteraction,
      formatMessage,
      learningLanguage,
      setLookupMastered,
      wordWise,
    ],
  );

  const markReviewKnown = useEventCallback(handleMarkAsKnown);
  const reviewLexicalGestures = useMemo(
    () => ({
      getReviewKey: () => reviewTaskRef.current,
      markKnown: (word: string) => {
        void markReviewKnown(word, "gesture");
      },
    }),
    [markReviewKnown],
  );
  const readingLexicalGestures = useMemo(
    () => ({
      markKnown: (word: string) => {
        void handleMarkAsKnown(word, "gesture");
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

  const handleSectionContinuation = useCallback(
    async (sourceId: string) => {
      // Page readers also use this callback for Previous. TOC jumps go
      // directly to handleNavigateToSourceId and never imply completion.
      if (sourceId !== nextPageSection?.sourceId || isContentReviewMode) {
        handleNavigateToSourceId(sourceId);
        return;
      }
      if (!chapterNavigation.isFocused()) return;
      // A late scroll/blur measurement must not replace the terminal anchor.
      continuingSourceRef.current = articleSourceId;
      try {
        const saved = await reader.saveChapterEnd();
        if (continuingSourceRef.current !== articleSourceId) return;
        if (!saved) throw new Error("Could not save the chapter end");
        handleNavigateToSourceId(sourceId);
      } catch (error) {
        continuingSourceRef.current = null;
        // Let the existing continuation footer offer retry without leaving.
        throw error;
      }
    },
    [
      articleSourceId,
      chapterNavigation,
      handleNavigateToSourceId,
      isContentReviewMode,
      nextPageSection?.sourceId,
      reader.saveChapterEnd,
    ],
  );

  const handleLookupPress = useCallback(
    (item: ReadingLookupItem) => {
      claimReaderProgressOwnership();
      setLookupVisible(false);
      lastKnownSentenceIndexRef.current = item.sentenceIndex;
      // Start alignment puts the lookup under the absolute reading toolbar.
      rendererRef.current?.jumpToSentence(
        item.sentenceIndex,
        shouldUsePinnedReadingRenderer ? undefined : { align: "center" },
      );
    },
    [claimReaderProgressOwnership, shouldUsePinnedReadingRenderer],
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

  const selectReviewSentence = useCallback(
    (text: string, index: number, reveal = false) => {
      if (!chapter || !learningLanguage || allSentences[index] !== text) return;
      lookupSelectionGeneration.current += 1;
      setSelectedHelpSentence({
        key: `${articleSourceId}:${reviewContentRevision}:${index}:${reviewTaskRef.current}`,
        text,
        learningLanguage,
        contentLanguage,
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
      learningLanguage,
      contentLanguage,
      reviewContentRevision,
    ],
  );
  useEffect(() => {
    if (!chapter) return;
    const current = currentReviewEntry;
    const index = current?.sentence_index;
    if (index == null || index < 0 || !allSentences[index]) return;
    if (current?.context !== allSentences[index]) return;
    if (current?.kind === "sentence")
      selectReviewSentence(allSentences[index], index);
    else {
      setSelectedHelpSentence(null);
      setReviewHelpOpen(false);
    }
  }, [
    currentReviewEntry?.id,
    reviewTaskKey,
    allSentences,
    selectReviewSentence,
  ]);
  const isCurrentSentenceHelp = Boolean(
    selectedHelpSentence &&
    selectedHelpSentence.sourceId === articleSourceId &&
    selectedHelpSentence.revision === reviewContentRevision &&
    selectedHelpSentence.key ===
      `${articleSourceId}:${reviewContentRevision}:${selectedHelpSentence.sentenceIndex}:${reviewTaskKey}` &&
    allSentences[selectedHelpSentence.sentenceIndex] ===
      selectedHelpSentence.text,
  );
  const validHelpSentence = isCurrentSentenceHelp ? selectedHelpSentence : null;
  const sentenceHelpTarget = useMemo(
    () =>
      validHelpSentence
        ? {
            ...validHelpSentence,
            key: JSON.stringify([
              validHelpSentence.key,
              chapter?.targetReview.data.helpExposureKey,
            ]),
          }
        : null,
    [validHelpSentence, chapter?.targetReview.data.helpExposureKey],
  );
  const sentenceHelpReadyRef = useRef(targetLocatorReady);
  sentenceHelpReadyRef.current = targetLocatorReady;
  const currentHelpSentenceRef = useRef(validHelpSentence);
  useLayoutEffect(() => {
    currentHelpSentenceRef.current = validHelpSentence;
    return () => {
      currentHelpSentenceRef.current = null;
    };
  }, [validHelpSentence]);
  const canRevealCurrentSentenceHelp = useCallback(
    () =>
      Boolean(
        validHelpSentence &&
        currentHelpSentenceRef.current === validHelpSentence &&
        reviewTaskRef.current === reviewTaskKey,
      ),
    [reviewTaskKey, validHelpSentence],
  );
  const isActiveTargetHelp = Boolean(
    isCurrentSentenceHelp &&
    currentReviewEntry?.task.eligible &&
    !chapter?.targetReview.data.accepted &&
    !chapter?.session.data.currentCompleted &&
    selectedHelpSentence?.text === currentReviewEntry.context &&
    selectedHelpSentence?.sentenceIndex === currentReviewEntry.sentence_index,
  );
  const beforeReviewHelp = useCallback(
    async () =>
      canRevealCurrentSentenceHelp() &&
      (!isActiveTargetHelp || targetLocatorReady),
    [canRevealCurrentSentenceHelp, isActiveTargetHelp, targetLocatorReady],
  );
  const recordReviewHelpExposure = useCallback(
    async (
      kind: "hint" | "full_meaning" | "follow_up" | "still_unclear",
      eventId: string,
    ) => {
      if (!canRevealCurrentSentenceHelp()) return false;
      if (!isActiveTargetHelp) return true;
      if (!sentenceHelpReadyRef.current) return false;
      const recorded = await chapter?.targetReview.actions.recordHelp(
        kind,
        eventId,
      );
      return canRevealCurrentSentenceHelp() && Boolean(recorded);
    },
    [
      chapter?.targetReview.actions.recordHelp,
      canRevealCurrentSentenceHelp,
      isActiveTargetHelp,
    ],
  );
  const dictionaryExposureKey = JSON.stringify([
    chapter?.targetReview.data.helpExposureKey ?? null,
    reviewTaskKey,
    articleSourceId,
    reviewContentRevision,
    explainer.contextualLookupSession?.key,
  ]);
  const dictionaryExposureRef = useRef<string | null>(dictionaryExposureKey);
  dictionaryExposureRef.current = dictionaryExposureKey;
  useLayoutEffect(() => {
    dictionaryExposureRef.current = dictionaryExposureKey;
    return () => {
      if (dictionaryExposureRef.current === dictionaryExposureKey)
        dictionaryExposureRef.current = null;
    };
  }, [dictionaryExposureKey]);
  const recordDictionaryExposure = useCallback(
    async (
      word: string,
      sentence: string | null,
      helpKind: "full_meaning" | "follow_up",
      eventId: string,
    ) => {
      const current = () =>
        reviewTaskRef.current === reviewTaskKey &&
        dictionaryExposureRef.current === dictionaryExposureKey;
      if (!current()) return false;
      const context = explainer.contextualLookupSession?.context;
      const sentenceIndex = context?.selection.sentence_index;
      if (
        !context ||
        context.source?.id !== articleSourceId ||
        typeof sentenceIndex !== "number" ||
        !Number.isSafeInteger(sentenceIndex) ||
        sentenceIndex < 0 ||
        context.selection.sentence !==
          normalizeContextualLookupSentence(sentence) ||
        allSentences[sentenceIndex] !== sentence ||
        canonicalizeLexicalText(context.target.text) !==
          canonicalizeLexicalText(word)
      )
        return false;
      if (
        !currentReviewEntry?.task.eligible ||
        chapter?.targetReview.data.accepted ||
        chapter?.session.data.currentCompleted ||
        sentence !== currentReviewEntry.context
      )
        return true;
      const kind =
        helpKind === "follow_up"
          ? "follow_up"
          : currentReviewEntry.kind === "sentence"
            ? "hint"
            : "full_meaning";
      if (
        currentReviewEntry.kind !== "sentence" &&
        canonicalizeLexicalText(word) !==
          canonicalizeLexicalText(currentReviewEntry.text)
      )
        return true;
      if (sentenceIndex !== currentReviewEntry.sentence_index) return true;
      if (!targetLocatorReady) return false;
      const recorded = await chapter?.targetReview.actions.recordHelp(
        kind,
        eventId,
      );
      return current() && Boolean(recorded);
    },
    [
      currentReviewEntry,
      chapter?.targetReview,
      chapter?.session.data.currentCompleted,
      explainer.contextualLookupSession,
      allSentences,
      articleSourceId,
      reviewTaskKey,
      dictionaryExposureKey,
      targetLocatorReady,
    ],
  );

  const changeTocCompletion = useCallback(
    async (
      target: NonNullable<ReadingTocProgress["completionTarget"]>,
      title: string,
      undoCompletedAt?: string,
    ): Promise<void> => {
      if (tocCompletionRef.current) return;
      const { request, total } = target;
      const sourceId = request.source_id;
      const generation = tocLoadGenerationRef.current;
      const currentRuntime = authService.captureRuntimeGuard();
      const current = () =>
        currentRuntime() && generation === tocLoadGenerationRef.current;
      const operation = Symbol();
      tocCompletionRef.current = operation;
      setPendingTocCompletionId(sourceId);
      if (tocUndoNoticeRef.current !== null) {
        dismissNativeNotice(tocUndoNoticeRef.current);
        tocUndoNoticeRef.current = null;
      }
      try {
        const confirmed = await contentProgressApi.completeReadingChapter({
          ...request,
          undo_completed_at: undoCompletedAt,
        });
        if (!current()) return;
        if (
          confirmed.source_id !== sourceId ||
          confirmed.document_revision !== request.document_revision ||
          !confirmed.anchor ||
          confirmed.is_completed !== !undoCompletedAt
        ) {
          throw new Error("Chapter completion was not confirmed");
        }
        const anchor = confirmed.anchor;
        const progressPercent = Math.min(
          100,
          ((anchor.index + 1) / total) * 100,
        );
        const completionTarget = { request: { ...request, anchor }, total };
        setTocProgressBySourceId((previous) => ({
          ...previous,
          [sourceId]: {
            status:
              confirmed.is_completed || progressPercent >= 100
                ? "completed"
                : "in_progress",
            progressPercent,
            completionTarget,
          },
        }));
        if (confirmed.completed_at) {
          const completedAt = confirmed.completed_at;
          tocUndoNoticeRef.current = showNativeNotice({
            message: t("reading:toc.markedComplete", { title }),
            tone: "success",
            placement: "bottom",
            durationMs: 9000,
            action: {
              label: t("reading:toc.undo"),
              showLabel: true,
              onPress: () => {
                if (current())
                  void changeTocCompletion(
                    completionTarget,
                    title,
                    completedAt,
                  );
              },
            },
          });
        }
      } catch (error) {
        if (!current()) return;
        reportMobileActionFailure(error, {
          operation: "reading.toc_completion",
        });
        showNativeNotice({
          message: undoCompletedAt
            ? t("errors:generic.message")
            : t("reading:library.errors.markReadTitle"),
          tone: "warning",
          placement: "bottom",
        });
      } finally {
        if (tocCompletionRef.current === operation) {
          tocCompletionRef.current = null;
          setPendingTocCompletionId(null);
        }
      }
    },
    [t],
  );

  const handleMarkTocComplete = useCallback(
    (sourceId: string, title: string) => {
      const target = tocProgressBySourceId[sourceId]?.completionTarget;
      if (target) void changeTocCompletion(target, title);
    },
    [changeTocCompletion, tocProgressBySourceId],
  );

  const handleTocSelect = useCallback(
    (sourceId: string, actionType: "current" | "navigate") => {
      if (actionType === "current" || sourceId === articleSourceId) {
        retireNavigation();
        if (isPageReader) {
          claimReaderProgressOwnership();
          pageRendererRef.current?.jumpToPage(0);
        } else {
          handleReaderUserScrollBegin();
          if (proseRail) rendererRef.current?.jumpToStart();
          else rendererRef.current?.jumpToSentence(0);
        }
        return;
      }
      handleNavigateToSourceId(sourceId);
    },
    [
      articleSourceId,
      claimReaderProgressOwnership,
      handleNavigateToSourceId,
      handleReaderUserScrollBegin,
      isPageReader,
      proseRail,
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

      const forgetIfLastLocalLookup = () => {
        const term = canonicalizeLexicalText(item.text);
        if (
          !previousItems.some(
            (entry) =>
              entry.key !== item.key &&
              canonicalizeLexicalText(entry.text) === term,
          )
        ) {
          forgetLookup(term);
        }
      };
      if (!item.id) {
        forgetIfLastLocalLookup();
        return;
      }

      try {
        if (!learningLanguage) return;
        const params = new URLSearchParams({
          learning_language: learningLanguage,
        });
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
        forgetIfLastLocalLookup();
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
      forgetLookup,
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
          explicitTarget: assistantSentenceIndex !== undefined,
          align: "center",
          waitForTargetLayout: true,
          onSettled: () => {
            if (restoreAttemptRef.current !== restoreAttempt) return;
            if (stageProseResume) setPositionedResumeKey(appliedRestoreKey);
            markRestoreSettled();
          },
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
    assistantSentenceIndex,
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
    stageProseResume,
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

  const canShowReadingGuide =
    !isContentReviewMode && readerChromeState.showTextLearningControls;
  const readingGuide = useReadingGuide(
    canShowReadingGuide &&
      isReaderFocused &&
      readerBootstrapReady &&
      visibleSentenceIndex !== null &&
      !shouldSuppressAnchorReportForRestore(restorePhase) &&
      !isReaderScrolling &&
      !chrome.data.hidden &&
      !modalVisible &&
      !lookupVisible &&
      !tocVisible &&
      !inspectorVisible &&
      !lightboxVisible,
  );
  const openSentenceStudy = () => {
    if (!readingSentenceStudySourceId) return;
    retireNavigation();
    router.push(`/study/${encodeURIComponent(readingSentenceStudySourceId)}`);
    trackEvent({
      event_name: "reading_open_sentence_study",
      module: "reading",
      action: "open_sentence_study",
      source_type: "reading",
      content_id: readingSentenceStudySourceId,
    });
  };

  if (fallbackReason !== "ready") {
    if (preloading) return null;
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
      {!preloading && <Stack.Screen options={{ headerShown: false }} />}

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
            reviewTitle={article?.title}
            readerChromeState={readerChromeState}
            readingSentenceStudySourceId={readingSentenceStudySourceId}
            showHighlights={showHighlights}
            tocItemsCount={tocItems.length}
            tocNavigableCount={tocNavigableCount}
            onBack={() => void returnToReadingReview()}
            onOpenSentenceStudy={openSentenceStudy}
            onOpenToc={() => setTocVisible(true)}
            onOpenGuide={canShowReadingGuide ? readingGuide.open : undefined}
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
            isPageReader || modalVisible || preloading || chapter?.agendaOpen
              ? null
              : isContentReviewMode
                ? reviewLexicalGestures
                : readingLexicalGestures
          }
        >
          <ReadingTextContext.Provider value={readingText}>
            <ReadingWordWiseContext.Provider
              value={!learningLanguage || isContentReviewMode ? null : wordWise}
            >
              <ReserveStackedHints.Provider
                value={proseRail && wordWiseEnabled === true}
              >
                <View
                  className="flex-1 bg-surface-canvas"
                  style={[surfaces.page, proseFrame]}
                >
                  {isPageReader ? (
                    <NativePageReadingRenderer
                      imageDeliveryUrls={
                        renderArticle?.metadata.image_delivery_urls
                      }
                      ref={pageRendererRef}
                      contentTopInset={toolbarHeight}
                      contentBottomInset={playerInset}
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
                      onNavigateToSection={handleSectionContinuation}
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
                      onScrollPositionChange={onReaderScroll}
                      onBenchmarkEvent={
                        READING_PREVIEW_DIAGNOSTICS_ENABLED
                          ? handlePreviewBenchmarkEvent
                          : undefined
                      }
                      initialSentenceIndex={resumeSentenceIndex}
                      onUserScrollBegin={handleReaderUserScrollBegin}
                      nextSection={proseNextSection}
                      onNavigateToSection={handleSectionContinuation}
                    />
                  ) : (
                    <NativeReadingRenderer
                      resumeLayoutKey={
                        Platform.OS === "ios" &&
                        isReaderFocused &&
                        readerForeground &&
                        !isContentReviewMode &&
                        wordWiseUserId
                          ? JSON.stringify([
                              getMobileClientCache().getAdmission().epoch,
                              getApiBaseUrl(),
                              wordWiseUserId,
                              articleSourceId,
                              coreRevision,
                              lookupContentRevision,
                            ])
                          : undefined
                      }
                      preparingResume={preparingResume}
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
                      contentBottomInset={
                        chapter ? chapter.dockHeight + 64 : undefined
                      }
                      reviewPosition={reviewPosition}
                      onOpeningReviewPositionSettled={
                        positioningOpeningReview
                          ? finishOpeningReviewPosition
                          : undefined
                      }
                      selectedHelpSentenceIndex={
                        (isCurrentSentenceHelp
                          ? selectedHelpSentence?.sentenceIndex
                          : currentReviewEntry?.sentence_index) ?? undefined
                      }
                      onReviewSelect={
                        chapter ? selectReviewSentence : undefined
                      }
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
                      onWordPress={
                        chapter ? handleReviewWordClick : handleWordClick
                      }
                      onSentencePress={handleRendererSentencePress}
                      onImagePress={handleImagePress}
                      onVisibleSentenceChange={handleVisibleSentenceChange}
                      onViewableSentenceAnchorChange={
                        handleViewableSentenceAnchorChange
                      }
                      onViewableItemRangeChange={handleViewableItemRangeChange}
                      onScrollActivityChange={handleReaderScrollActivityChange}
                      onScrollPositionChange={onReaderScroll}
                      onBenchmarkEvent={
                        READING_PREVIEW_DIAGNOSTICS_ENABLED && !preloading
                          ? handlePreviewBenchmarkEvent
                          : undefined
                      }
                      initialSentenceIndex={resumeSentenceIndex}
                      nextSection={chapter ? undefined : proseNextSection}
                      onNavigateToSection={handleSectionContinuation}
                    />
                  )}
                </View>
              </ReserveStackedHints.Provider>
            </ReadingWordWiseContext.Provider>
          </ReadingTextContext.Provider>
        </ReadingLexicalGestureContext.Provider>

        {chapter && !preloading ? (
          <MobileReviewChapterDock
            title={article?.title ?? ""}
            savingMastery={savingReviewMastery}
            onMarkKnown={(text) => void markReviewKnown(text, "agenda")}
            materialReady={targetLocatorReady}
            targetOccurrenceMissing={Boolean(
              targetLocatorReady &&
              reviewPosition &&
              reviewPosition.target.kind !== "sentence" &&
              !reviewPosition.target.range,
            )}
            positionReady={targetPositionReady}
            isPositionReady={isTargetPositionReady}
            onRetryMaterial={() => void refetch()}
          />
        ) : null}
        {chapter &&
        reviewHelpOpen &&
        sentenceHelpTarget &&
        isCurrentSentenceHelp ? (
          <MobileSentenceHelpPanel
            key={sentenceHelpTarget.key}
            target={sentenceHelpTarget}
            beforeReveal={beforeReviewHelp}
            onHelpExposure={recordReviewHelpExposure}
            reviewTargetKind={
              isActiveTargetHelp
                ? chapter.targetReview.data.target?.kind
                : undefined
            }
            onClose={closeReviewHelp}
          />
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

        {!isContentReviewMode &&
        !isPageReader &&
        (!proseRail || scrolledSource === articleSourceId) ? (
          <TouchableOpacity
            className={
              proseRail
                ? "absolute rounded-full border border-border-default bg-surface-raised items-center justify-center"
                : "absolute bottom-6 right-4 rounded-full border border-border-default bg-surface-raised px-3 py-2"
            }
            accessibilityRole="button"
            accessibilityLabel={t("reading:actions.top")}
            style={[
              nativeWindFallbacks.borderDefault,
              (proseRail || playerInset || uploadClearance > 0) && {
                bottom: topButtonBottom,
              },
              proseRail && { width: 44, height: 44, end: 0 },
            ]}
            onPress={() => {
              handleReaderUserScrollBegin();
              chrome.actions.show();
              rendererRef.current?.jumpToStart();
            }}
          >
            {proseRail ? (
              <ArrowUp size={20} color={colors.text.secondary} />
            ) : (
              <Text className="text-text-secondary text-[10px] font-bold uppercase">
                {t("reading:actions.top")}
              </Text>
            )}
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
          pendingCompletionSourceId={pendingTocCompletionId}
          onMarkComplete={handleMarkTocComplete}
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

        {!isContentReviewMode && !isPageReader ? (
          <ReadingMarkerPronunciation
            learningLanguage={learningLanguage}
            key={articleSourceId}
            ref={playMarkerPronunciationRef}
            enabled={
              isReaderFocused && automaticPronunciationAllowed && !modalVisible
            }
            sourceId={articleSourceId}
          />
        ) : null}

        {/* Dictionary Modal */}
        <DictionaryModal
          visible={modalVisible}
          onClose={handleCloseModal}
          onMeaningExposure={chapter ? recordDictionaryExposure : undefined}
          meaningExposureKey={dictionaryExposureKey}
          inspectorData={explainer.inspectorData}
          contextExplanation={explainer.contextExplanation}
          explanationResponseId={explainer.explanationResponseId}
          explanationStore={explainer.explanationStore}
          isInspecting={explainer.isInspecting}
          onRetryDictionary={explainer.retryDictionary}
          isExplaining={explainer.isExplaining}
          selectedWord={explainer.selectedWord}
          explainStyle={explainer.explainStyle}
          onExplainStyle={explainer.changeExplainStyle}
          onMarkAsKnown={handleMarkAsKnown}
          onAddToReview={handleAddToReview}
          showVocabularyActions={isContentReviewMode ? "mark-known" : true}
          autoPronounce={automaticPronunciationAllowed}
          onPronunciationStarted={recordPronunciationStarted}
          onLookupInteraction={explainer.recordLookupInteraction}
          onLookupTerm={handleRelatedTermLookup}
          onUserActivity={handleDictionaryUserActivity}
          currentSentenceContext={explainer.currentSentenceContext}
          lookupSourceMeta={{
            sourceType: article?.source_type || "epub",
            sourceId: articleSourceId || null,
            sourceTitle: lookupSourceTitle,
            chapterTitle: article?.title || null,
          }}
          contextualLookupSessionKey={explainer.contextualLookupSession?.key}
          conversation={explainer.aiConversation}
        />

        {/* Sentence Inspector Modal */}
        <SentenceInspectorModal
          visible={inspectorVisible}
          onClose={() => {
            setInspectorVisible(false);
            setSelectedUnclearInfo(null);
          }}
          sentence={selectedSentence?.text ?? null}
          learningLanguage={selectedSentence?.learningLanguage}
          contentLanguage={selectedSentence?.contentLanguage}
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

      {canShowReadingGuide && isReaderFocused && readingGuide.visible ? (
        <ReadingGuide
          readerChromeState={readerChromeState}
          hasContents={tocItems.length > 0}
          onOpenSentenceStudy={
            readingSentenceStudySourceId ? openSentenceStudy : undefined
          }
          onDismiss={readingGuide.dismiss}
        />
      ) : null}
    </SafeAreaView>
  );
}

export default ReadingScreen;
