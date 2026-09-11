/**
 * AudiobookPlayerView - Play an audiobook with subtitle sync
 * Uses the AudioContentRenderer from the content adapter system.
 * Supports multi-track audiobooks with track selector.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useParams, useNavigate, useSearchParams } from "react-router-dom";
import { Loader2, List, PanelRight, X } from "lucide-react";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { BackChevronIcon } from "../../components/ui/DirectionalIcons";
import {
  rendererRegistry,
  initializeRenderers,
} from "../../components/content";
import WordInspector from "../../components/reading/WordInspector";
import { useWordExplainer } from "../../hooks/useWordExplainer";
import { type LookupOrigin } from "@lumoralingo/shared";
import {
  createMediaActivityContribution,
  mediaActivity,
  type ActivityResourceRef,
} from "@lumoralingo/shared/current-activity";
import { useToast } from "../../components/ui/Toast";
import {
  buildAudiobookSourceId,
  getAudiobookProgress,
  normalizeAudiobookContentOrigin,
  saveAudiobookProgress,
  transcribeAudiobook,
} from "../../api/audiobook";
import { setLexicalMastery } from "../../api/client";
import { useGlobalState } from "../../context/GlobalContext";
import { useHighlightState } from "../../hooks/useHighlightState";
import { shouldShowAudiobookLoader } from "./loadingState";
import { navigateToAudiobookLibrary } from "../../utils/navigation";
import { TtsPlaybackSession } from "../../utils/ttsAudio";
import {
  reportWebActionFailure,
  resolveWebActionFailure,
} from "../../utils/actionFailureReporting";
import { useActivitySource } from "../../utils/currentActivity";
import { getActivityPlatform } from "../../currentActivity/platform";
import type {
  AudioRendererPlaybackContext,
  AudioRendererReplayContext,
} from "../../components/content/renderers/AudioContentRenderer";
import { useUnifiedPlayerCore } from "../player/useUnifiedPlayerCore";
import { getWebClientCache } from "../../lib/webClientCache";

export interface AudiobookTrack {
  index: number;
  title: string;
  start_time?: number;
}

export interface AudiobookBundle {
  id?: string;
  title?: string;
  blocks?: Array<{
    type?: string;
    text?: string;
    sentences?: string[];
    start_time?: number;
    end_time?: number;
  }>;
  metadata?: {
    tracks?: AudiobookTrack[];
    track_count?: number;
  };
}

export function recordAudiobookReplayActivity(input: {
  resource: ActivityResourceRef;
  replay: AudioRendererReplayContext;
  fallbackSegmentIndex: number;
}) {
  const segmentIndex = input.replay.segmentIndex ?? input.fallbackSegmentIndex;
  if (segmentIndex < 0) return null;
  return mediaActivity.segmentReplayed({
    sourceId: "web:audiobook-player",
    resource: input.resource,
    segmentIndex,
    startSec: input.replay.startSec,
    endSec: input.replay.endSec,
    trigger: input.replay.trigger,
    triggerDetail: input.replay.triggerDetail,
  });
}

export function recordAudiobookLookupActivity(input: {
  resource: ActivityResourceRef;
  term: string;
  keyWord?: string;
  sentence: string;
  segmentIndex: number;
  startSec?: number;
  endSec?: number;
}) {
  return mediaActivity.lookupOpened({
    sourceId: "web:audiobook-player",
    resource: input.resource,
    term: input.term,
    keyWord: input.keyWord,
    sentenceIndex: input.segmentIndex,
    sentence: input.sentence,
    startSec: input.startSec,
    endSec: input.endSec,
  });
}

interface RendererLike {
  render: (props: {
    bundle: AudiobookBundle;
    showHighlights: boolean;
    studyWordSet?: Set<string>;
    studyPhraseSet?: Set<string>;
    knownWords?: Set<string>;
    onWordClick: (
      word: string,
      sentence: string,
      keyWord?: string,
      segmentIndex?: number,
    ) => void;
    onTranscribe: () => void;
    isTranscribing: boolean;
    onAudioPlaybackContextChange?: (
      context: AudioRendererPlaybackContext,
    ) => void;
    onAudioSegmentReplay?: (context: AudioRendererReplayContext) => void;
  }) => ReactNode;
}

export interface AudiobookPlayerShellProps {
  title?: string;
  tracks: AudiobookTrack[];
  trackCount?: number;
  currentTrack: number;
  showTrackList: boolean;
  isLoading: boolean;
  error?: MessageDescriptor | null;
  refreshFailed?: boolean;
  transcriptionFailed?: boolean;
  transcriptionPending?: boolean;
  onRetryTranscription?: () => void;
  content?: ReactNode;
  inspector?: ReactNode;
  onBack: () => void;
  onRetry?: () => void;
  onToggleTrackList: () => void;
  onCloseTrackList: () => void;
  onTrackChange: (trackIndex: number) => void;
}

// Initialize renderers on load
initializeRenderers();

export default function AudiobookPlayerView() {
  const { formatMessage, t } = useI18n();
  const { bookId } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const currentTrack = parseInt(searchParams.get("track") || "0", 10);
  const contentOrigin = useMemo(
    () => normalizeAudiobookContentOrigin(searchParams.get("origin")),
    [searchParams],
  );

  const core = useUnifiedPlayerCore({
    sourceType: "audiobook",
    contentId: bookId,
    audiobookTrackIndex: currentTrack,
    audiobookOrigin: contentOrigin,
    reloadVersion: 0,
  });
  const bundle = core.bundle as AudiobookBundle | undefined;
  const isLoading = core.loading;
  const error =
    !bundle && core.error
      ? describeMessage("content:audiobook.openFailed")
      : null;
  const [showTrackList, setShowTrackList] = useState(true); // Default to open on desktop
  const [isTranscribing, setIsTranscribing] = useState(false);
  const highlightState = useHighlightState();
  const [sessionKnownWords, setSessionKnownWords] = useState<Set<string>>(
    new Set(),
  );
  const globalStudyWordSet = useMemo(() => {
    const next = new Set(highlightState.studyWordSet);
    sessionKnownWords.forEach((word) => next.delete(word));
    return next;
  }, [highlightState.studyWordSet, sessionKnownWords]);
  const globalStudyPhraseSet = useMemo(() => {
    const next = new Set(highlightState.studyPhraseSet);
    sessionKnownWords.forEach((phrase) => next.delete(phrase));
    return next;
  }, [highlightState.studyPhraseSet, sessionKnownWords]);
  const inspectorAudioSessionRef = useRef(new TtsPlaybackSession());
  const { addToast } = useToast();
  const {
    state: { settings },
  } = useGlobalState();

  // Word explanation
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
    openLookup: hookOpenLookup,
    closeInspector,
    changeExplainStyle,
    generatedImage,
    isGeneratingImage,
    generateImage,
    recordLookupInteraction,
    addToReview,
  } = useWordExplainer();
  const [activitySegmentIndex, setActivitySegmentIndex] = useState(0);
  const [audioPlaybackContext, setAudioPlaybackContext] =
    useState<AudioRendererPlaybackContext>({
      isPlaying: false,
      isLoading: true,
      positionSec: 0,
      durationSec: 0,
      playbackRate: 1,
      activeSegmentIndex: -1,
      loopMode: "off",
      loopStart: null,
      loopEnd: null,
    });
  const audiobookSourceId = useMemo(
    () =>
      bookId
        ? buildAudiobookSourceId(bookId, currentTrack, contentOrigin)
        : null,
    [bookId, contentOrigin, currentTrack],
  );
  const audiobookResource = useMemo<ActivityResourceRef | null>(
    () =>
      audiobookSourceId
        ? {
            type: "audiobook_chapter",
            id: audiobookSourceId,
            title: bundle?.title,
            sourceId: bookId,
          }
        : null,
    [audiobookSourceId, bookId, bundle?.title],
  );
  const audiobookLearningSegments = useMemo(
    () =>
      (bundle?.blocks || [])
        .filter((block) => block.type === "audio_segment")
        .map((block, index) => ({
          index,
          text: block.text || (block.sentences || []).filter(Boolean).join(" "),
          startSeconds: block.start_time,
          endSeconds: block.end_time,
        }))
        .filter((segment) => segment.text.trim().length > 0),
    [bundle?.blocks],
  );
  const activeContextSegmentIndex =
    audioPlaybackContext.activeSegmentIndex >= 0
      ? audioPlaybackContext.activeSegmentIndex
      : activitySegmentIndex;
  const audiobookActivityContribution = useMemo(() => {
    if (!audiobookSourceId || !audiobookResource) return null;
    const contribution = createMediaActivityContribution({
      id: "web:audiobook-player",
      platform: getActivityPlatform(),
      title: bundle?.title || t("content:audiobook.singular"),
      priority: 50,
      resource: audiobookResource,
      sourceType: "audiobook",
      playback: {
        isPlaying: audioPlaybackContext.isPlaying,
        positionSec: audioPlaybackContext.positionSec,
        durationSec: audioPlaybackContext.durationSec,
        playbackRate: audioPlaybackContext.playbackRate,
      },
      activeSegmentIndex: activeContextSegmentIndex,
      segments: audiobookLearningSegments,
      selectedLookup: selectedWord
        ? {
            term: selectedWord,
            sentenceIndex: activitySegmentIndex,
            sentenceText: currentSentenceContext,
            sourceId: audiobookSourceId,
          }
        : undefined,
    });
    return contribution
      ? {
          ...contribution,
          metadata: {
            trackIndex: currentTrack,
            trackListVisible: showTrackList,
            loopMode: audioPlaybackContext.loopMode,
            loopStartSec: audioPlaybackContext.loopStart,
            loopEndSec: audioPlaybackContext.loopEnd,
          },
        }
      : null;
  }, [
    activeContextSegmentIndex,
    audioPlaybackContext.durationSec,
    audioPlaybackContext.isPlaying,
    audioPlaybackContext.loopEnd,
    audioPlaybackContext.loopMode,
    audioPlaybackContext.loopStart,
    audioPlaybackContext.playbackRate,
    audioPlaybackContext.positionSec,
    audiobookLearningSegments,
    audiobookResource,
    audiobookSourceId,
    bundle?.title,
    currentSentenceContext,
    currentTrack,
    activitySegmentIndex,
    selectedWord,
    showTrackList,
    t,
  ]);

  useActivitySource(
    "web:audiobook-player",
    audiobookActivityContribution
      ? {
          contribution: audiobookActivityContribution,
          role: "primary",
          attention: "focused",
          signature: JSON.stringify({
            sourceId: audiobookSourceId,
            bundleId: bundle?.id,
            title: bundle?.title,
            segmentCount: audiobookLearningSegments.length,
            activeSegmentIndex: activeContextSegmentIndex,
            activeSegmentText: audiobookLearningSegments.find(
              (segment) => segment.index === activeContextSegmentIndex,
            )?.text,
            isPlaying: audioPlaybackContext.isPlaying,
            positionSec: audioPlaybackContext.positionSec,
            durationSec: audioPlaybackContext.durationSec,
            playbackRate: audioPlaybackContext.playbackRate,
            loopMode: audioPlaybackContext.loopMode,
            loopStartSec: audioPlaybackContext.loopStart,
            loopEndSec: audioPlaybackContext.loopEnd,
            currentTrack,
            trackListVisible: showTrackList,
            selectedWord,
          }),
        }
      : null,
  );

  useEffect(() => {
    setSessionKnownWords(new Set());
    setActivitySegmentIndex(0);
    setAudioPlaybackContext({
      isPlaying: false,
      isLoading: true,
      positionSec: 0,
      durationSec: 0,
      playbackRate: 1,
      activeSegmentIndex: -1,
      loopMode: "off",
      loopStart: null,
      loopEnd: null,
    });
  }, [bookId, contentOrigin, currentTrack]);

  const handleAudioPlaybackContextChange = useCallback(
    (next: AudioRendererPlaybackContext) => {
      if (next.activeSegmentIndex >= 0) {
        setActivitySegmentIndex(next.activeSegmentIndex);
      }
      setAudioPlaybackContext((previous) =>
        previous.isPlaying === next.isPlaying &&
        previous.isLoading === next.isLoading &&
        previous.positionSec === next.positionSec &&
        previous.durationSec === next.durationSec &&
        previous.playbackRate === next.playbackRate &&
        previous.activeSegmentIndex === next.activeSegmentIndex &&
        previous.loopMode === next.loopMode &&
        previous.loopStart === next.loopStart &&
        previous.loopEnd === next.loopEnd
          ? previous
          : next,
      );
    },
    [],
  );

  const handleAudioSegmentReplay = useCallback(
    (replay: AudioRendererReplayContext) => {
      if (!audiobookResource) return;
      recordAudiobookReplayActivity({
        resource: audiobookResource,
        replay,
        fallbackSegmentIndex: audioPlaybackContext.activeSegmentIndex,
      });
    },
    [audioPlaybackContext.activeSegmentIndex, audiobookResource],
  );

  // Handle word click
  const handleWordClick = useCallback(
    (
      word: string,
      sentence: string,
      keyWord?: string,
      segmentIndex?: number,
      lookupOrigin?: LookupOrigin,
    ) => {
      const cleanWord = word.toLowerCase().trim();
      if (!cleanWord) return;
      const resolvedSegmentIndex =
        typeof segmentIndex === "number" && Number.isFinite(segmentIndex)
          ? Math.max(0, Math.floor(segmentIndex))
          : activitySegmentIndex;
      setActivitySegmentIndex(resolvedSegmentIndex);
      const activeSegment =
        audiobookLearningSegments.find(
          (segment) => segment.index === resolvedSegmentIndex,
        ) || audiobookLearningSegments[resolvedSegmentIndex];
      const segmentPosition = Math.max(
        0,
        audiobookLearningSegments.findIndex(
          (segment) => segment.index === resolvedSegmentIndex,
        ),
      );
      if (audiobookResource) {
        recordAudiobookLookupActivity({
          resource: audiobookResource,
          term: cleanWord,
          keyWord,
          segmentIndex: resolvedSegmentIndex,
          sentence,
          startSec: activeSegment?.startSeconds,
          endSec: activeSegment?.endSeconds,
        });
      }
      hookOpenLookup({
        text: cleanWord,
        sentence,
        keyWord,
        sceneKind: "audiobook",
        source: {
          sourceType: "audiobook",
          resourceId: audiobookSourceId,
          sourceId: audiobookSourceId
            ? `${audiobookSourceId}:${resolvedSegmentIndex}`
            : null,
          sourceTitle: bundle?.title || null,
        },
        location: {
          segmentIndex: resolvedSegmentIndex,
          startSeconds: activeSegment?.startSeconds,
          endSeconds: activeSegment?.endSeconds,
        },
        contextWindow: audiobookLearningSegments
          .slice(Math.max(0, segmentPosition - 3), segmentPosition + 4)
          .map((segment) => ({
            text: segment.text,
            index: segment.index,
            startSeconds: segment.startSeconds,
            endSeconds: segment.endSeconds,
          })),
        lookupOrigin,
      });
    },
    [
      audiobookLearningSegments,
      audiobookResource,
      audiobookSourceId,
      bundle?.title,
      hookOpenLookup,
      activitySegmentIndex,
    ],
  );

  const handlePlayInspectorAudio = useCallback(
    (text: string) => {
      if (!text) return;
      inspectorAudioSessionRef.current!.play(text).catch((error) => {
        if (error instanceof Error && error.name === "AbortError") return;
        reportWebActionFailure(error, {
          operation: "audiobook.pronunciation.play",
          severity: "warning",
        });
        addToast(t("content:audiobook.pronunciationFailed"), "error");
      });
    },
    [addToast, t],
  );

  useEffect(() => {
    return () => {
      inspectorAudioSessionRef.current?.stop();
    };
  }, []);

  const handleMarkWordAsKnown = useCallback(
    async (word: string) => {
      const normalizedWord = word.trim().toLowerCase();
      if (!normalizedWord) return;

      try {
        await setLexicalMastery({
          text: word,
          mastered: true,
        });
        recordLookupInteraction({
          type: "vocabulary_mastery_changed",
          mastered: true,
        });
        setSessionKnownWords((prev) => {
          const next = new Set(prev);
          next.add(normalizedWord);
          return next;
        });
        addToast(t("content:audiobook.markedKnown", { word }), "success");
        closeInspector();
      } catch (error) {
        const feedback = resolveWebActionFailure(
          error,
          {
            titleDescriptor: describeMessage(
              "content:audiobook.statusNotSaved",
            ),
            messageDescriptor: describeMessage(
              "content:audiobook.wordKnownMessage",
            ),
          },
          { operation: "audiobook.word.mark_known" },
        );
        addToast(formatMessage(feedback.messageDescriptor), "error");
      }
    },
    [addToast, closeInspector, formatMessage, recordLookupInteraction, t],
  );

  // Handle track change
  const handleTrackChange = useCallback(
    (trackIndex: number) => {
      const nextSearchParams = new URLSearchParams(searchParams);
      nextSearchParams.set("track", trackIndex.toString());
      setSearchParams(nextSearchParams, { replace: true });
      // Only close track list on mobile (< lg breakpoint)
      if (window.innerWidth < 1024) {
        setShowTrackList(false);
      }
    },
    [searchParams, setSearchParams],
  );

  // Handle transcription
  const handleTranscribe = useCallback(async () => {
    if (!bundle) return;
    if (!bookId) return;
    setIsTranscribing(true);
    try {
      await transcribeAudiobook(
        bookId,
        currentTrack,
        true,
        settings.transcriptionRemoteUrl,
        contentOrigin,
      );
      addToast(t("content:audiobook.transcriptionBackground"), "success");
    } catch (err: unknown) {
      const feedback = resolveWebActionFailure(
        err,
        {
          titleDescriptor: describeMessage(
            "content:audiobook.transcriptionFailed",
          ),
          messageDescriptor: describeMessage(
            "content:audiobook.transcriptionFailedMessage",
          ),
        },
        { operation: "audiobook.transcription.start" },
      );
      addToast(formatMessage(feedback.messageDescriptor), "error");
    } finally {
      setIsTranscribing(false);
    }
  }, [
    bookId,
    currentTrack,
    bundle,
    addToast,
    formatMessage,
    settings.transcriptionRemoteUrl,
    contentOrigin,
    t,
  ]);

  useEffect(() => {
    if (!bookId || !core.scope) return;

    const scope = core.scope;
    const controller = new AbortController();
    const markCasualMode = async () => {
      try {
        const progress = (await getAudiobookProgress(bookId, contentOrigin, {
          signal: controller.signal,
        })) as {
          position_seconds?: number;
          duration_seconds?: number;
          is_finished?: boolean;
          track_index?: number;
        };
        if (
          controller.signal.aborted ||
          getWebClientCache().getScope() !== scope
        )
          return;

        await saveAudiobookProgress(
          bookId,
          {
            track_index: progress.track_index ?? currentTrack,
            position_seconds: Math.max(
              0,
              Number(progress.position_seconds || 0),
            ),
            duration_seconds: Math.max(
              0,
              Number(progress.duration_seconds || 0),
            ),
            is_finished: Boolean(progress.is_finished),
            last_mode: "casual",
          },
          contentOrigin,
        );
      } catch (error) {
        if (controller.signal.aborted) return;
        reportWebActionFailure(error, {
          operation: "audiobook.progress.mark_casual",
          severity: "warning",
        });
      }
    };

    void markCasualMode();

    return () => {
      controller.abort();
    };
  }, [bookId, contentOrigin, currentTrack, core.scope]);

  // Get renderer for the bundle
  const renderer = bundle
    ? (rendererRegistry.getRendererForBundle(
        bundle as unknown as never,
      ) as RendererLike | null)
    : null;

  // Extract tracks from metadata
  const tracks = bundle?.metadata?.tracks || [];
  const trackCount = bundle?.metadata?.track_count || 0;
  const isCurrentBookBundle = Boolean(
    bundle?.id && bookId && bundle.id.startsWith(`audiobook:${bookId}:`),
  );
  const showLoader = shouldShowAudiobookLoader(
    isLoading,
    Boolean(bundle),
    isCurrentBookBundle,
  );

  const renderedContent = renderer
    ? renderer.render({
        bundle: bundle as AudiobookBundle,
        showHighlights: true,
        studyWordSet: globalStudyWordSet,
        studyPhraseSet: globalStudyPhraseSet,
        knownWords: sessionKnownWords,
        onWordClick: handleWordClick,
        onTranscribe: handleTranscribe,
        isTranscribing:
          isTranscribing ||
          ["queued", "running"].includes(core.transcriptionStatus ?? ""),
        onAudioPlaybackContextChange: handleAudioPlaybackContextChange,
        onAudioSegmentReplay: handleAudioSegmentReplay,
      })
    : null;

  const inspectorContent = selectedWord ? (
    <WordInspector
      selectedWord={selectedWord}
      isInspecting={isInspecting}
      onRetryDictionary={retryDictionary}
      inspectorData={inspectorData}
      onPlayAudio={handlePlayInspectorAudio}
      onLookupInteraction={recordLookupInteraction}
      onMarkAsKnown={handleMarkWordAsKnown}
      onAddToReview={addToReview}
      onLookupTerm={(term, origin) =>
        handleWordClick(
          term,
          currentSentenceContext || "",
          term,
          activitySegmentIndex,
          origin,
        )
      }
      currentSentenceContext={currentSentenceContext}
      contextExplanation={contextExplanation}
      isExplaining={isExplaining}
      currentStyle={explainStyle}
      onExplainStyle={changeExplainStyle}
      onClose={closeInspector}
      generatedImage={generatedImage}
      isGeneratingImage={isGeneratingImage}
      onGenerateImage={generateImage}
      contextualLookupSessionKey={contextualLookupSession?.key}
      conversation={contextualLookupSession ? conversation : undefined}
    />
  ) : null;

  return (
    <AudiobookPlayerShell
      title={bundle?.title}
      tracks={tracks}
      trackCount={trackCount}
      currentTrack={currentTrack}
      showTrackList={showTrackList}
      isLoading={showLoader}
      error={error}
      transcriptionFailed={core.transcriptionStatus === "failed"}
      transcriptionPending={isTranscribing}
      onRetryTranscription={() => void handleTranscribe()}
      refreshFailed={Boolean(bundle && (core.refreshFailed || core.error))}
      content={renderedContent}
      inspector={inspectorContent}
      onBack={() => navigateToAudiobookLibrary(navigate)}
      onRetry={() => void core.refresh()}
      onToggleTrackList={() => setShowTrackList(!showTrackList)}
      onCloseTrackList={() => setShowTrackList(false)}
      onTrackChange={handleTrackChange}
    />
  );
}

export function AudiobookPlayerShell({
  title,
  tracks,
  trackCount: trackCountProp,
  currentTrack,
  showTrackList,
  isLoading,
  error,
  refreshFailed,
  transcriptionFailed,
  transcriptionPending,
  onRetryTranscription,
  content,
  inspector,
  onBack,
  onRetry,
  onToggleTrackList,
  onCloseTrackList,
  onTrackChange,
}: AudiobookPlayerShellProps) {
  const { formatMessage, formatter, t } = useI18n();
  const trackCount = trackCountProp ?? tracks.length;

  return (
    <div className="h-safe-viewport-titlebar flex flex-col bg-surface-canvas text-text-primary">
      {/* Header */}
      <header className="z-50 flex h-14 shrink-0 items-center border-b border-border-subtle bg-surface-canvas/80 px-4 backdrop-blur-xl">
        <button
          onClick={onBack}
          className="group flex items-center gap-2 rounded-lg px-2 py-1.5 text-text-secondary transition-colors hover:bg-surface-raised hover:text-text-primary"
        >
          <BackChevronIcon className="w-4 h-4 transition-transform ltr:group-hover:-translate-x-1 rtl:group-hover:translate-x-1" />
          <span className="text-xs font-bold uppercase tracking-widest">
            {t("content:audiobook.library")}
          </span>
        </button>

        {title && (
          <h1 className="ms-4 text-sm font-semibold truncate flex-1">
            {title}
          </h1>
        )}

        {/* Track List Toggle (Sidebar) */}
        {trackCount > 1 && (
          <button
            onClick={onToggleTrackList}
            className={`flex items-center gap-2 px-3 py-1.5 rounded-lg border transition-colors ms-4 ${
              showTrackList
                ? "bg-action-primary-bg/10 border-action-primary-bg/20 text-action-primary-bg"
                : "bg-surface-raised border-border-default hover:bg-surface-card text-text-secondary"
            }`}
            title={t("content:audiobook.toggleChapters")}
          >
            <PanelRight className="w-4 h-4" />
            <span className="text-xs font-medium hidden sm:inline">
              {t("content:audiobook.chapters")}
            </span>
          </button>
        )}
      </header>

      {refreshFailed && content ? (
        <div
          role="status"
          className="flex shrink-0 items-center justify-between gap-3 border-b border-border-subtle bg-surface-raised px-4 py-2 text-sm text-text-secondary"
        >
          <span>{t("player:errors.refreshContentMessage")}</span>
          <button
            type="button"
            onClick={onRetry}
            className="font-semibold text-action-primary-bg"
          >
            {t("common:actions.retry")}
          </button>
        </div>
      ) : null}

      {/* Content */}
      {transcriptionFailed && content ? (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between gap-3 border-b border-border-subtle px-4 py-2 text-sm text-text-secondary"
        >
          <span>{t("content:audiobook.transcriptionJobFailed")}</span>
          <button
            type="button"
            disabled={transcriptionPending}
            onClick={onRetryTranscription}
            className="font-semibold text-action-primary-bg disabled:opacity-50"
          >
            {t("common:actions.retry")}
          </button>
        </div>
      ) : null}

      <div className="flex-1 flex overflow-hidden relative">
        {/* Main content area */}
        <div className="flex-1 flex flex-col overflow-hidden min-w-0">
          {isLoading ? (
            <div className="flex-1 flex items-center justify-center">
              <Loader2 className="w-8 h-8 animate-spin text-action-primary-bg" />
            </div>
          ) : error ? (
            <div className="flex flex-1 items-center justify-center px-6 text-text-muted">
              <div className="max-w-md text-center">
                <h2 className="mb-2 text-lg font-semibold text-text-primary">
                  {t("content:audiobook.readerUnavailable")}
                </h2>
                <p className="text-sm">{formatMessage(error)}</p>
                <div className="mt-5 flex justify-center gap-3">
                  {onRetry ? (
                    <button
                      type="button"
                      onClick={onRetry}
                      className="rounded-full bg-action-primary-bg px-4 py-2 text-sm font-semibold text-text-inverse"
                    >
                      {t("common:actions.retry")}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={onBack}
                    className="rounded-full border border-border-default px-4 py-2 text-sm font-semibold text-text-primary"
                  >
                    {t("content:audiobook.backToAudiobooks")}
                  </button>
                </div>
              </div>
            </div>
          ) : content ? (
            content
          ) : (
            <div className="flex-1 flex items-center justify-center text-text-muted">
              <p>{t("content:audiobook.noRenderer")}</p>
            </div>
          )}
        </div>

        {/* Track List Sidebar */}
        {trackCount > 1 && showTrackList && (
          <div className="absolute inset-y-0 end-0 z-10 flex w-72 shrink-0 flex-col border-s border-border-default bg-surface-card shadow-2xl lg:static lg:inset-auto lg:w-80 lg:shadow-none">
            <div className="flex shrink-0 items-center justify-between border-b border-border-subtle p-3 lg:p-4">
              <h2 className="text-xs lg:text-sm font-semibold flex items-center gap-2">
                <List className="w-3.5 h-3.5 lg:w-4 lg:h-4 text-action-primary-bg" />
                {t("content:audiobook.chapters")}
              </h2>
              <button
                onClick={onCloseTrackList}
                aria-label={t("content:audiobook.closeChapters")}
                className="rounded-md p-1 hover:bg-surface-raised lg:hidden"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-1.5 lg:p-2">
              {tracks.map((track: AudiobookTrack) => (
                <button
                  key={track.index}
                  onClick={() => onTrackChange(track.index)}
                  className={`w-full px-2.5 py-2 lg:px-3 lg:py-3 text-start rounded-lg mb-1 transition-all flex items-start gap-2 lg:gap-3 group ${
                    track.index === currentTrack
                      ? "bg-action-primary-bg/10 text-action-primary-bg ring-1 ring-action-primary-bg/20"
                      : "text-text-secondary hover:bg-surface-raised hover:text-text-primary"
                  }`}
                >
                  <span
                    className={`text-[10px] lg:text-xs font-mono mt-0.5 shrink-0 ${
                      track.index === currentTrack
                        ? "text-action-primary-bg/60"
                        : "text-text-muted group-hover:text-text-secondary"
                    }`}
                  >
                    {formatter.formatNumber(track.index + 1, {
                      minimumIntegerDigits: 2,
                      useGrouping: false,
                    })}
                  </span>
                  <div className="flex-1 min-w-0">
                    <div className="text-xs lg:text-sm font-medium leading-snug truncate">
                      {track.title}
                    </div>
                    {track.start_time !== undefined && (
                      <div className="text-[10px] lg:text-xs opacity-50 mt-0.5 lg:mt-1">
                        {formatter.formatDuration(track.start_time, {
                          maxUnits: 3,
                          unitDisplay: "narrow",
                        })}
                      </div>
                    )}
                  </div>
                  {track.index === currentTrack && (
                    <div className="w-1.5 h-1.5 lg:w-2 lg:h-2 rounded-full bg-action-primary-bg mt-1 lg:mt-1.5 shrink-0 animate-pulse" />
                  )}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Word Inspector Sidebar */}
        {inspector && (
          <div className="absolute inset-y-0 end-0 z-20 w-96 shrink-0 overflow-y-auto border-s border-border-default bg-surface-card shadow-2xl">
            {inspector}
          </div>
        )}
      </div>
    </div>
  );
}
