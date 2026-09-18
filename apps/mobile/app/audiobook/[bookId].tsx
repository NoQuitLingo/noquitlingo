import {
  View,
  Text,
  TouchableOpacity,
  ActivityIndicator,
  ScrollView,
  FlatList,
  type ListRenderItemInfo,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter, Stack } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { useQueryClient } from "@tanstack/react-query";
import {
  createAudioPlayer,
  type AudioPlayer,
  type AudioStatus,
} from "expo-audio";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useSharedValue } from "react-native-reanimated";
import { ChevronLeft } from "lucide-react-native";
import {
  audiobookApi,
  authFetch,
  runWithRequestDeadline,
  lexicalMasteryApi,
  type AudiobookProgressResponse,
} from "@lumoralingo/api";
import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  filterCollocationsByLevel,
  notifyContentProgressChanged,
  useCollocationLoader,
  useClientReadQuery,
  useAudiobookSubtitleUpdates,
  type LookupOrigin,
} from "@lumoralingo/shared";
import {
  createMediaActivityContribution,
  mediaActivity,
  type ActivityResourceRef,
} from "@lumoralingo/shared/current-activity";
import { useSettingsStore } from "@lumoralingo/store";
import { getApiBaseUrl } from "../../src/lib/platform-init";
import { useEffectiveHighlightSets } from "../../src/lib/activeWordbookSnapshot";
import { showNativeAlert } from "../../src/components/ui/nativeDialog";
import { showNativeNotice } from "../../src/components/ui/nativeNotice";
import { useWordExplainer } from "../../src/hooks/useWordExplainer";
import { getAudiobookTranscriptionFailureFeedback } from "../../src/features/transcription/transcriptionFailureFeedback";
import {
  getMobileActionFailureFeedback,
  reportMobileActionFailure,
} from "../../src/utils/mobileActionFailure";
import { NativeSentence } from "../../src/features/reading/native/NativeSentence";
import { DictionaryModal } from "../../src/components/DictionaryModal";
import { trackEvent, trackScreenView } from "../../src/utils/analyticsTracker";
import { useFocusedActivitySource } from "../../src/currentActivity/useFocusedActivitySource";
import {
  clampAudiobookSeekSeconds,
  getAudiobookResumeSeconds,
  parseAudiobookStartAtSeconds,
} from "../../src/features/audiobook/audiobookProgress";
import { AudiobookPlaybackControls } from "../../src/features/audiobook/AudiobookPlaybackControls";
import { findActiveSegmentIndexByTime } from "../../src/features/player/activeSegmentLookup";
import { useMobileTheme } from "../../src/theme/mobileThemeContext";
import { getMobileClientCache } from "../../src/lib/mobileClientCache";
import { playerCoreResource } from "@lumoralingo/shared/client-cache";

type SubtitleSegment = {
  text: string;
  startTime: number;
  endTime: number;
};

function resolveAudioUrl(audioUrl: string): string {
  if (audioUrl.startsWith("http://") || audioUrl.startsWith("https://")) {
    return audioUrl;
  }
  return `${getApiBaseUrl()}${audioUrl.startsWith("/") ? "" : "/"}${audioUrl}`;
}

export default function AudiobookPlayerScreen() {
  const { formatMessage, formatter, t, locale } = useI18n();
  const { nativeWindFallbacks, surfaces, colors } = useMobileTheme();
  const { bookId, startAt } = useLocalSearchParams<{
    bookId: string;
    startAt?: string | string[];
  }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const initialSeekSeconds = parseAudiobookStartAtSeconds(startAt);
  const hasExplicitStartAt = initialSeekSeconds !== null;
  const [track, setTrack] = useState(0);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [playbackSetupFailed, setPlaybackSetupFailed] = useState(false);
  const [playbackSetupGeneration, setPlaybackSetupGeneration] = useState(0);
  const [positionMillis, setPositionMillis] = useState(0);
  const [durationMillis, setDurationMillis] = useState(0);
  const livePositionMillis = useSharedValue(0);
  const soundRef = useRef<AudioPlayer | null>(null);
  const playbackOwner = useRef<{
    identity: string;
    loaded: boolean;
    initialized: boolean;
  } | null>(null);
  const progressDataRef = useRef<AudiobookProgressResponse | null | undefined>(
    undefined,
  );
  const latestDurationSecondsRef = useRef(0);
  const latestPositionSecondsRef = useRef(0);
  const lastPublishedPositionSecondRef = useRef(-1);
  const lastPublishedSegmentIndexRef = useRef<number | null>(null);
  const soundStatusSubscriptionRef = useRef<{ remove: () => void } | null>(
    null,
  );

  useEffect(() => {
    if (!bookId) return;
    trackScreenView("audiobook_player", { content_id: bookId });
  }, [bookId]);

  const collocationDisplayLevel = useSettingsStore(
    (state) => state.collocationDisplayLevel,
  );
  const highlightState = useEffectiveHighlightSets();
  const [sessionKnownWords, setSessionKnownWords] = useState<Set<string>>(
    new Set(),
  );
  const effectiveKnownWords = useMemo(
    () =>
      new Set([
        ...highlightState.masteredWordSet,
        ...highlightState.masteredPhraseSet,
        ...sessionKnownWords,
      ]),
    [
      highlightState.masteredPhraseSet,
      highlightState.masteredWordSet,
      sessionKnownWords,
    ],
  );

  const { getCollocations, loadCollocations, prefetchCollocations } =
    useCollocationLoader({ prefetchAhead: 8 });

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
    setExtraContext,
    closeInspector,
    changeExplainStyle,
    generateImage,
    recordLookupInteraction,
  } = useWordExplainer();

  const cache = getMobileClientCache();
  const scope = useSyncExternalStore(
    useCallback((listener) => cache.subscribe(listener), [cache]),
    () => cache.getScope(),
    () => null,
  );
  const playbackIdentity = JSON.stringify([scope, bookId, track]);
  const coreQuery = useClientReadQuery({
    cache,
    resource: playerCoreResource(authFetch, {
      sourceType: "audiobook",
      contentId: bookId || "unknown",
      trackIndex: track,
      locale,
    }),
    queryKey: ["audiobook", "detail", bookId, track],
    enabled: !!bookId,
  });
  const { data, isLoading, error } = coreQuery;
  const mediaAccessQuery = useQuery({
    queryKey: ["audiobook", "media-access", scope, bookId, track],
    queryFn: ({ signal }) =>
      runWithRequestDeadline(
        (signal) =>
          audiobookApi.getMediaAccess(bookId || "", track, { signal }),
        15_000,
        signal,
      ),
    enabled: Boolean(scope && bookId && data),
    staleTime: 5 * 60 * 1_000,
    gcTime: 0,
    retry: false,
  });
  const subtitleUpdates = useAudiobookSubtitleUpdates({
    cache,
    request: authFetch,
    bookId,
    track,
    currentRevision: data
      ? (data.metadata.subtitle_revision ?? "unknown")
      : undefined,
    refreshCore: coreQuery.refetch,
    enabled: !!bookId,
  });
  const refetch = () =>
    Promise.all([coreQuery.refetch(), subtitleUpdates.actions.retry()]);

  const progressQuery = useQuery({
    queryKey: ["audiobook", "content-progress", scope, bookId],
    queryFn: ({ signal }) =>
      runWithRequestDeadline(
        (signal) => audiobookApi.getProgress(bookId || "", { signal }),
        15_000,
        signal,
      ),
    enabled: !!scope && !!bookId && track === 0 && !hasExplicitStartAt,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  useEffect(() => {
    if (!error) return;
    reportMobileActionFailure(error, {
      operation: "audiobook.player.load",
    });
  }, [error]);

  useEffect(() => {
    if (!mediaAccessQuery.error) return;
    reportMobileActionFailure(mediaAccessQuery.error, {
      operation: "audiobook.audio.access",
    });
    setPlaybackSetupFailed(true);
  }, [mediaAccessQuery.error]);

  useEffect(() => {
    if (!progressQuery.error) return;
    reportMobileActionFailure(progressQuery.error, {
      operation: "audiobook.progress.load",
      severity: "warning",
    });
  }, [progressQuery.error]);

  useEffect(() => {
    progressDataRef.current = progressQuery.data;
  }, [progressQuery.data]);

  const tracks = data?.metadata?.tracks || [];

  const segments = useMemo<SubtitleSegment[]>(() => {
    if (!data?.blocks) return [];
    return data.blocks
      .filter(
        (block) =>
          block.type === "audio_segment" &&
          typeof block.start_time === "number" &&
          typeof block.end_time === "number",
      )
      .map((block) => ({
        text: block.text || block.sentences?.join(" ") || "",
        startTime: block.start_time as number,
        endTime: block.end_time as number,
      }))
      .filter((seg) => seg.text.trim().length > 0);
  }, [data?.blocks]);

  const segmentsRef = useRef(segments);
  segmentsRef.current = segments;
  const publishPlaybackPosition = useCallback(
    (nextSeconds: number, forceReactUpdate = false) => {
      const safeSeconds = Number.isFinite(nextSeconds)
        ? Math.max(0, nextSeconds)
        : 0;
      const nextMillis = safeSeconds * 1000;
      const nextSecond = Math.floor(safeSeconds);
      const nextSegmentIndex = findActiveSegmentIndexByTime(
        segmentsRef.current,
        safeSeconds,
        { previousIndex: lastPublishedSegmentIndexRef.current },
      );

      latestPositionSecondsRef.current = safeSeconds;
      livePositionMillis.value = nextMillis;

      if (
        forceReactUpdate ||
        nextSecond !== lastPublishedPositionSecondRef.current ||
        nextSegmentIndex !== lastPublishedSegmentIndexRef.current
      ) {
        lastPublishedPositionSecondRef.current = nextSecond;
        lastPublishedSegmentIndexRef.current = nextSegmentIndex;
        setPositionMillis(nextMillis);
      }
    },
    [livePositionMillis],
  );

  const currentTime = positionMillis / 1000;
  const shouldWaitForProgress =
    !!bookId && track === 0 && !hasExplicitStartAt && !progressQuery.isFetched;
  const activeSegmentIndex = useMemo(
    () =>
      findActiveSegmentIndexByTime(segments, currentTime, {
        toleranceSeconds: 0.2,
      }) ?? -1,
    [segments, currentTime],
  );
  const [activitySegmentIndex, setActivitySegmentIndex] = useState<
    number | null
  >(null);
  const audiobookResourceId = bookId
    ? `audiobook:${bookId}:${Math.max(0, track)}`
    : "";
  const audiobookActivityResource = useMemo<ActivityResourceRef | null>(
    () =>
      audiobookResourceId
        ? {
            type: "audiobook_chapter",
            id: audiobookResourceId,
            title: data?.title,
            sourceId: bookId,
          }
        : null,
    [audiobookResourceId, bookId, data?.title],
  );
  const roundedActivityPositionSeconds = Math.floor(Math.max(0, currentTime));
  const activitySegments = useMemo(
    () =>
      segments.map((segment, index) => ({
        index,
        text: segment.text,
        startSeconds: segment.startTime,
        endSeconds: segment.endTime,
      })),
    [segments],
  );
  const audiobookActivityContribution = useMemo(
    () =>
      audiobookResourceId
        ? createMediaActivityContribution({
            id: "mobile:audiobook-player",
            platform: "mobile",
            title: data?.title || t("content:audiobook.singular"),
            priority: 50,
            resource: {
              type: "audiobook_chapter",
              id: audiobookResourceId,
              title: data?.title,
              sourceId: bookId,
            },
            sourceType: "audiobook",
            playback: {
              isPlaying,
              positionSec: roundedActivityPositionSeconds,
              durationSec: durationMillis / 1000,
            },
            activeSegmentIndex:
              activitySegmentIndex ?? Math.max(0, activeSegmentIndex),
            segments: activitySegments,
            selectedLookup: selectedWord
              ? {
                  term: selectedWord,
                  sentenceIndex: activitySegmentIndex ?? undefined,
                  sentenceText: currentSentenceContext,
                  sourceId: audiobookResourceId,
                }
              : undefined,
          })
        : null,
    [
      activeSegmentIndex,
      audiobookResourceId,
      bookId,
      currentSentenceContext,
      data?.title,
      durationMillis,
      isPlaying,
      activitySegmentIndex,
      roundedActivityPositionSeconds,
      activitySegments,
      selectedWord,
      t,
    ],
  );

  useFocusedActivitySource(
    "mobile:audiobook-player",
    audiobookActivityContribution
      ? {
          contribution: audiobookActivityContribution,
          role: "primary",
          attention: "focused",
          signature: `${audiobookResourceId}:${activitySegmentIndex ?? Math.max(0, activeSegmentIndex)}:${roundedActivityPositionSeconds}:${isPlaying ? "playing" : "paused"}:${selectedWord || ""}`,
        }
      : null,
  );

  useEffect(() => {
    if (!segments.length) return;
    const center = activeSegmentIndex >= 0 ? activeSegmentIndex : 0;

    const visible = segments
      .slice(Math.max(0, center - 2), Math.min(segments.length, center + 4))
      .map((s) => s.text)
      .filter((s) => s && s.trim().length > 0);
    const ahead = segments
      .slice(Math.max(0, center + 4), Math.min(segments.length, center + 12))
      .map((s) => s.text)
      .filter((s) => s && s.trim().length > 0);

    if (visible.length) {
      void loadCollocations(visible);
    }
    if (ahead.length) {
      prefetchCollocations(ahead);
    }
  }, [segments, activeSegmentIndex, loadCollocations, prefetchCollocations]);

  const handleAudiobookWordPress = useCallback(
    (
      word: string,
      sentence: string,
      sentenceIndex: number,
      keyWord?: string,
      lookupOrigin?: LookupOrigin,
    ) => {
      const resolvedIndex = Math.max(0, sentenceIndex);
      const segment = segments[resolvedIndex];
      setActivitySegmentIndex(resolvedIndex);
      setExtraContext({
        prevSentence:
          resolvedIndex > 0 ? segments[resolvedIndex - 1]?.text || null : null,
        nextSentence:
          resolvedIndex < segments.length - 1
            ? segments[resolvedIndex + 1]?.text || null
            : null,
      });
      openLookup({
        text: word,
        sentence,
        keyWord,
        sceneKind: "audiobook",
        source: {
          sourceType: "audiobook",
          resourceId: audiobookResourceId,
          sourceId: audiobookResourceId
            ? `${audiobookResourceId}:${resolvedIndex}`
            : null,
          sourceTitle: data?.title || null,
        },
        location: {
          segmentIndex: resolvedIndex,
          startSeconds: segment?.startTime,
          endSeconds: segment?.endTime,
          positionSeconds: latestPositionSecondsRef.current,
        },
        contextWindow: segments
          .slice(Math.max(0, resolvedIndex - 3), resolvedIndex + 4)
          .map((item, index) => ({
            text: item.text,
            index: Math.max(0, resolvedIndex - 3) + index,
            startSeconds: item.startTime,
            endSeconds: item.endTime,
          })),
        lookupOrigin,
      });
      if (audiobookActivityResource) {
        mediaActivity.lookupOpened({
          sourceId: "mobile:audiobook-player",
          resource: audiobookActivityResource,
          term: word,
          sentenceIndex: resolvedIndex,
          sentence,
          keyWord,
          startSec: segment?.startTime,
          endSec: segment?.endTime,
        });
      }
    },
    [
      audiobookActivityResource,
      audiobookResourceId,
      data?.title,
      openLookup,
      segments,
      setExtraContext,
    ],
  );

  const renderSegmentText = useCallback(
    (segmentText: string, sentenceIndex: number) => {
      const raw = getCollocations(segmentText) || [];
      const collocations = filterCollocationsByLevel(
        raw,
        collocationDisplayLevel,
      );
      return (
        <NativeSentence
          text={segmentText}
          sentenceIndex={sentenceIndex}
          showHighlights={true}
          highlightSet={highlightState.wordbookWordSet}
          studyWordSet={highlightState.studyWordSet}
          studyPhraseSet={highlightState.studyPhraseSet}
          wordbookPhraseSet={highlightState.wordbookPhraseSet}
          knownWords={effectiveKnownWords}
          collocations={collocations}
          onWordPress={(word, sentence, _index, keyWord) =>
            handleAudiobookWordPress(word, sentence, sentenceIndex, keyWord)
          }
        />
      );
    },
    [
      collocationDisplayLevel,
      effectiveKnownWords,
      getCollocations,
      handleAudiobookWordPress,
      highlightState.studyPhraseSet,
      highlightState.studyWordSet,
      highlightState.wordbookWordSet,
      highlightState.wordbookPhraseSet,
    ],
  );

  const audioUrl =
    data && bookId && scope && mediaAccessQuery.data?.audio_url
      ? resolveAudioUrl(mediaAccessQuery.data.audio_url)
      : null;
  useEffect(() => {
    let cancelled = false;
    let statusFailureReported = false;
    const setup = async () => {
      if (!audioUrl || !scope) return;
      if (shouldWaitForProgress) return;

      setPlaybackSetupFailed(false);
      if (soundRef.current) {
        soundStatusSubscriptionRef.current?.remove();
        soundStatusSubscriptionRef.current = null;
        soundRef.current.pause();
        soundRef.current.remove();
        soundRef.current = null;
      }

      playbackOwner.current = {
        identity: playbackIdentity,
        loaded: false,
        initialized: false,
      };

      const sound = createAudioPlayer(
        { uri: audioUrl },
        { updateInterval: 250 },
      );
      const subscription = sound.addListener(
        "playbackStatusUpdate",
        (status: AudioStatus) => {
          if (cancelled) return;
          if (playbackOwner.current?.identity !== playbackIdentity) return;
          if (!status.isLoaded) {
            const playbackState = status.playbackState?.toLowerCase?.() || "";
            const waitingReason =
              status.reasonForWaitingToPlay?.toLowerCase?.() || "";
            if (
              !statusFailureReported &&
              (playbackState.includes("error") ||
                playbackState.includes("fail") ||
                waitingReason.includes("error") ||
                waitingReason.includes("fail"))
            ) {
              statusFailureReported = true;
              reportMobileActionFailure(
                { code: "native_audio_load_failed" },
                { operation: "audiobook.audio.load" },
              );
              setPlaybackSetupFailed(true);
              setIsBuffering(false);
            }
            return;
          }
          statusFailureReported = false;
          playbackOwner.current.loaded = true;
          setPlaybackSetupFailed(false);
          const durationSeconds =
            typeof status.duration === "number" &&
            Number.isFinite(status.duration)
              ? Math.max(0, status.duration)
              : 0;
          publishPlaybackPosition(status.currentTime);
          latestDurationSecondsRef.current = durationSeconds;
          setDurationMillis(durationSeconds > 0 ? durationSeconds * 1000 : 0);
          setIsPlaying(status.playing);
          setIsBuffering(status.isBuffering);
        },
      );

      soundRef.current = sound;
      soundStatusSubscriptionRef.current = subscription;
      const setupSeekSeconds = hasExplicitStartAt
        ? (initialSeekSeconds ?? 0)
        : track === 0
          ? (getAudiobookResumeSeconds(progressDataRef.current) ?? 0)
          : 0;

      latestDurationSecondsRef.current = 0;
      setDurationMillis(0);
      setIsPlaying(false);
      if (setupSeekSeconds > 0) {
        await sound.seekTo(setupSeekSeconds);
      }
      if (cancelled) return;
      publishPlaybackPosition(setupSeekSeconds, true);
      if (playbackOwner.current?.identity === playbackIdentity)
        playbackOwner.current.initialized = true;
      setPlaybackSetupFailed(false);
    };

    setup().catch((error) => {
      if (cancelled) return;
      reportMobileActionFailure(error, {
        operation: "audiobook.audio.load",
      });
      soundStatusSubscriptionRef.current?.remove();
      soundStatusSubscriptionRef.current = null;
      const failedSound = soundRef.current;
      soundRef.current = null;
      if (failedSound) {
        try {
          failedSound.pause();
          failedSound.remove();
        } catch {
          // The failed player may already be unloaded.
        }
      }
      setPlaybackSetupFailed(true);
      setIsBuffering(false);
      setIsPlaying(false);
    });

    return () => {
      cancelled = true;
      if (soundRef.current) {
        soundStatusSubscriptionRef.current?.remove();
        soundStatusSubscriptionRef.current = null;
        try {
          soundRef.current.pause();
          soundRef.current.remove();
        } catch {
          // Ignore teardown races from already-removed players.
        }
        soundRef.current = null;
      }
    };
  }, [
    audioUrl,
    scope,
    playbackIdentity,
    hasExplicitStartAt,
    initialSeekSeconds,
    playbackSetupGeneration,
    publishPlaybackPosition,
    shouldWaitForProgress,
    track,
  ]);

  const persistProgressAt = useCallback(
    async (positionSeconds: number) => {
      if (
        !bookId ||
        track !== 0 ||
        !scope ||
        cache.getScope() !== scope ||
        playbackOwner.current?.identity !== playbackIdentity ||
        !playbackOwner.current.loaded ||
        !playbackOwner.current.initialized
      )
        return;
      const safePositionSeconds = Math.max(0, positionSeconds);
      const durationSeconds = Math.max(0, latestDurationSecondsRef.current);

      await audiobookApi.putProgress(bookId, {
        duration_seconds: durationSeconds,
        is_finished:
          durationSeconds > 0 && safePositionSeconds >= durationSeconds - 1,
        last_mode: "timeline",
        position_seconds: safePositionSeconds,
        track_index: track,
      });
      if (cache.getScope() !== scope) return;
      notifyContentProgressChanged({
        sourceType: "audiobook",
        contentId: bookId,
        status: "progress",
        origin: "mobile",
      });
      queryClient.setQueryData(
        ["audiobook", "content-progress", scope, bookId],
        {
          book_id: bookId,
          duration_seconds: durationSeconds,
          is_finished:
            durationSeconds > 0 && safePositionSeconds >= durationSeconds - 1,
          last_mode: "timeline",
          position_seconds: safePositionSeconds,
          track_index: track,
          updated_at: new Date().toISOString(),
        },
      );
    },
    [bookId, queryClient, track, cache, scope, playbackIdentity],
  );

  useEffect(() => {
    return () => {
      void persistProgressAt(latestPositionSecondsRef.current).catch(
        (error) => {
          reportMobileActionFailure(error, {
            operation: "audiobook.progress.save_on_exit",
            severity: "warning",
          });
        },
      );
    };
  }, [persistProgressAt]);

  const togglePlay = async () => {
    if (!soundRef.current) return;
    const actionPositionSeconds = latestPositionSecondsRef.current;
    if (isPlaying) {
      try {
        soundRef.current.pause();
      } catch (pauseError) {
        reportMobileActionFailure(pauseError, {
          operation: "audiobook.audio.pause",
        });
        showNativeNotice({
          message: describeMessage("content:audiobook.pauseFailed"),
          tone: "warning",
        });
        return;
      }
      void persistProgressAt(actionPositionSeconds).catch((error) => {
        reportMobileActionFailure(error, {
          operation: "audiobook.progress.save_on_pause",
          severity: "warning",
        });
      });
      trackEvent({
        event_name: "audiobook_pause",
        module: "audiobook",
        action: "pause",
        source_type: "audiobook",
        content_id: bookId,
        position_seconds: actionPositionSeconds,
      });
    } else {
      try {
        soundRef.current.play();
      } catch (playError) {
        reportMobileActionFailure(playError, {
          operation: "audiobook.audio.play",
        });
        showNativeNotice({
          message: describeMessage("content:audiobook.playFailed"),
          tone: "warning",
        });
        return;
      }
      trackEvent({
        event_name: "audiobook_play",
        module: "audiobook",
        action: "play",
        source_type: "audiobook",
        content_id: bookId,
        position_seconds: actionPositionSeconds,
      });
    }
  };

  const handleTranscribe = async () => {
    if (!bookId) return;
    setIsTranscribing(true);
    try {
      await audiobookApi.transcribe(bookId, track, true);
      showNativeNotice({
        title: describeMessage("content:audiobook.transcriptionStarted"),
        message: describeMessage("content:audiobook.transcriptionBackground"),
        tone: "info",
      });
      trackEvent({
        event_name: "audiobook_transcribe",
        module: "audiobook",
        action: "transcribe",
        source_type: "audiobook",
        content_id: `${bookId}:${track}`,
      });
      // The accepted command restarts live status polling; only a new subtitle
      // revision refreshes content, not the background-task acceptance.
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "audiobook.transcription.start",
      });
      trackEvent({
        event_name: "audiobook_transcribe_failed",
        module: "audiobook",
        action: "transcribe",
        source_type: "audiobook",
        content_id: `${bookId}:${track}`,
        success: false,
      });
      void showNativeAlert(getAudiobookTranscriptionFailureFeedback(error));
    } finally {
      setIsTranscribing(false);
    }
  };

  const seekTo = useCallback(
    async (
      seconds: number,
      trigger: "seek" | "skip" | "touch" = "seek",
      triggerDetail?: string,
    ) => {
      if (!soundRef.current) return false;
      const fromSeconds = Math.max(0, latestPositionSecondsRef.current);
      const knownDurationSeconds =
        latestDurationSecondsRef.current > 0
          ? latestDurationSecondsRef.current
          : durationMillis / 1000;
      const nextSeconds = clampAudiobookSeekSeconds(
        seconds,
        knownDurationSeconds,
      );
      try {
        await soundRef.current.seekTo(nextSeconds);
      } catch (seekError) {
        reportMobileActionFailure(seekError, {
          operation: "audiobook.audio.seek",
        });
        showNativeNotice({
          message: describeMessage("content:audiobook.seekFailed"),
          tone: "warning",
          dedupeKey: "audiobook-seek-failed",
        });
        return false;
      }
      publishPlaybackPosition(nextSeconds, true);
      if (audiobookActivityResource && nextSeconds < fromSeconds - 0.05) {
        mediaActivity.playbackRewound({
          sourceId: "mobile:audiobook-player",
          resource: audiobookActivityResource,
          fromSec: fromSeconds,
          toSec: nextSeconds,
          trigger,
          triggerDetail,
        });
      }
      void persistProgressAt(nextSeconds).catch((error) => {
        reportMobileActionFailure(error, {
          operation: "audiobook.progress.save_after_seek",
          severity: "warning",
        });
      });
      trackEvent({
        event_name: "audiobook_seek",
        module: "audiobook",
        action: "seek",
        source_type: "audiobook",
        content_id: bookId,
        position_seconds: nextSeconds,
      });
      return true;
    },
    [
      audiobookActivityResource,
      bookId,
      durationMillis,
      persistProgressAt,
      publishPlaybackPosition,
    ],
  );

  const handleSeekMillis = useCallback(
    async (millis: number) => {
      await seekTo(millis / 1000, "seek", "scrubber");
    },
    [seekTo],
  );

  const handleSkipBy = useCallback(
    (seconds: number) => {
      void seekTo(
        latestPositionSecondsRef.current + seconds,
        "skip",
        seconds < 0 ? "skip_back" : "skip_forward",
      );
    },
    [seekTo],
  );

  const onMarkAsKnown = useCallback(
    async (word: string) => {
      try {
        const mastery = await lexicalMasteryApi.set({
          text: word,
          mastered: true,
        });
        recordLookupInteraction({
          type: "vocabulary_mastery_changed",
          mastered: true,
        });
        setSessionKnownWords((previous) =>
          new Set(previous).add(mastery.canonical_text),
        );
        closeInspector();
      } catch (error) {
        const feedback = getMobileActionFailureFeedback(
          error,
          {
            titleDescriptor: describeMessage(
              "content:audiobook.wordKnownTitle",
            ),
            messageDescriptor: describeMessage(
              "content:audiobook.wordKnownMessage",
            ),
          },
          { operation: "audiobook.lexical_mastery.mark_known" },
        );
        void showNativeAlert({
          title: feedback.titleDescriptor,
          message: feedback.messageDescriptor,
        });
      }
    },
    [closeInspector, recordLookupInteraction],
  );

  const onAddToReview = useCallback(
    async (word: string) => {
      try {
        await lexicalMasteryApi.set({ text: word, mastered: false });
        recordLookupInteraction({ type: "vocabulary_review_enrolled" });
        closeInspector();
      } catch (error) {
        const feedback = getMobileActionFailureFeedback(
          error,
          {
            titleDescriptor: describeMessage(
              "content:audiobook.wordReviewTitle",
            ),
            messageDescriptor: describeMessage(
              "content:audiobook.wordReviewMessage",
            ),
          },
          { operation: "audiobook.lexical_mastery.add_to_review" },
        );
        void showNativeAlert({
          title: feedback.titleDescriptor,
          message: feedback.messageDescriptor,
        });
      }
    },
    [closeInspector, recordLookupInteraction],
  );

  const renderTranscriptSegment = useCallback(
    ({ item: segment, index }: ListRenderItemInfo<SubtitleSegment>) => (
      <TouchableOpacity
        className={`p-3 rounded-lg mb-2 border ${
          index === activeSegmentIndex
            ? "border-action-primary-bg"
            : "bg-surface-card border-border-default"
        }`}
        style={
          index === activeSegmentIndex
            ? nativeWindFallbacks.primarySoft
            : nativeWindFallbacks.borderDefault
        }
        onPress={() =>
          void seekTo(segment.startTime, "touch", "transcript_segment")
        }
      >
        {renderSegmentText(segment.text, index)}
      </TouchableOpacity>
    ),
    [activeSegmentIndex, nativeWindFallbacks, renderSegmentText, seekTo],
  );

  const loadFailure = getMobileActionFailureFeedback(error, {
    titleDescriptor: describeMessage("content:audiobook.readerUnavailable"),
    messageDescriptor: describeMessage("content:audiobook.openFailed"),
  });

  if (!bookId) {
    return null;
  }

  if (isLoading) {
    return (
      <View
        className="flex-1 justify-center items-center bg-surface-canvas"
        style={surfaces.page}
      >
        <ActivityIndicator color={colors.text.primary} size="large" />
      </View>
    );
  }

  if (!data) {
    return (
      <SafeAreaView className="flex-1 bg-surface-canvas" style={surfaces.page}>
        <View className="flex-1 justify-center items-center px-6">
          <Text className="text-action-destructive-bg font-bold mb-2">
            {formatMessage(loadFailure.titleDescriptor)}
          </Text>
          <Text
            accessibilityLiveRegion="polite"
            accessibilityRole="alert"
            className="text-text-muted text-center"
          >
            {formatMessage(loadFailure.messageDescriptor)}
          </Text>
          <View className="mt-4 flex-row gap-3">
            <TouchableOpacity
              accessibilityRole="button"
              onPress={() => void refetch()}
              className="bg-action-primary-bg px-4 py-3 rounded-lg"
            >
              <Text className="font-semibold text-text-inverse">
                {t("common:actions.retry")}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              accessibilityRole="button"
              onPress={() => router.back()}
              className="border border-border-default bg-surface-card px-4 py-3 rounded-lg"
              style={nativeWindFallbacks.borderDefault}
            >
              <Text className="font-semibold text-text-primary">
                {t("common:actions.back")}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView className="flex-1 bg-surface-canvas" style={surfaces.page}>
      <Stack.Screen options={{ headerShown: false }} />

      <View
        className="h-14 flex-row items-center px-4 border-b border-border-default bg-surface-card"
        style={nativeWindFallbacks.borderBottomDefault}
      >
        <TouchableOpacity
          accessibilityLabel={t("common:actions.back")}
          accessibilityRole="button"
          onPress={() => router.back()}
          className="p-2 -ml-2"
        >
          <ChevronLeft size={24} color={colors.text.secondary} />
        </TouchableOpacity>
        <Text
          className="text-text-primary font-bold ml-2 flex-1"
          numberOfLines={1}
        >
          {data.title}
        </Text>
      </View>

      {subtitleUpdates.data.status === "failed" && (
        <View className="flex-row items-center justify-between gap-3 px-4 py-2">
          <Text
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
            className="flex-1 text-text-muted"
          >
            {t("content:audiobook.transcriptionJobFailed")}
          </Text>
          <TouchableOpacity
            accessibilityRole="button"
            disabled={isTranscribing}
            accessibilityLabel={t("common:actions.retry")}
            onPress={() => void handleTranscribe()}
          >
            <Text className="font-semibold text-action-primary-bg">
              {t("common:actions.retry")}
            </Text>
          </TouchableOpacity>
        </View>
      )}

      {(error || subtitleUpdates.data.error) && (
        <View className="flex-row items-center justify-between gap-3 px-4 py-2">
          <Text
            accessibilityLiveRegion="polite"
            className="flex-1 text-text-muted"
          >
            {t("player:errors.refreshContentMessage")}
          </Text>
          <TouchableOpacity
            accessibilityRole="button"
            onPress={() => void refetch()}
          >
            <Text className="font-semibold text-action-primary-bg">
              {t("common:actions.retry")}
            </Text>
          </TouchableOpacity>
        </View>
      )}

      {tracks.length > 1 && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          className="px-4 py-3 border-b border-border-default"
          style={nativeWindFallbacks.borderBottomDefault}
          contentContainerStyle={{ paddingRight: 16 }}
        >
          {tracks.map((item) => (
            <TouchableOpacity
              key={item.index}
              onPress={() => setTrack(item.index)}
              className={`mr-2 px-3 py-2 rounded-lg border ${
                item.index === track
                  ? "border-action-primary-bg"
                  : "bg-surface-card border-border-default"
              }`}
              style={
                item.index === track
                  ? nativeWindFallbacks.primarySelected
                  : nativeWindFallbacks.borderDefault
              }
            >
              <Text
                className={`text-xs font-bold ${
                  item.index === track
                    ? "text-action-primary-bg"
                    : "text-text-secondary"
                }`}
              >
                {item.title ||
                  t("content:audiobook.track", {
                    number: formatter.formatNumber(item.index + 1),
                  })}
              </Text>
            </TouchableOpacity>
          ))}
        </ScrollView>
      )}

      <AudiobookPlaybackControls
        durationMillis={durationMillis}
        isBuffering={isBuffering}
        isPlaying={isPlaying}
        isTranscribing={
          isTranscribing ||
          ["queued", "running"].includes(subtitleUpdates.data.status ?? "")
        }
        livePositionMillis={livePositionMillis}
        onSeek={handleSeekMillis}
        onSkipBy={handleSkipBy}
        onTogglePlay={() => void togglePlay()}
        onTranscribe={() => void handleTranscribe()}
        positionMillis={positionMillis}
      />

      {playbackSetupFailed ? (
        <View
          className="mx-4 mt-3 items-center rounded-xl border border-border-default bg-surface-card p-4"
          style={nativeWindFallbacks.borderDefault}
        >
          <Text
            accessibilityLiveRegion="polite"
            accessibilityRole="alert"
            className="text-text-muted text-center text-sm"
          >
            {t("content:audiobook.audioPrepareFailed")}
          </Text>
          <TouchableOpacity
            accessibilityRole="button"
            className="mt-3 rounded-lg border border-border-default px-4 py-2"
            style={nativeWindFallbacks.borderDefault}
            onPress={() => {
              if (mediaAccessQuery.error) void mediaAccessQuery.refetch();
              setPlaybackSetupGeneration((generation) => generation + 1);
            }}
          >
            <Text className="text-text-primary text-sm font-semibold">
              {t("content:audiobook.tryAudioAgain")}
            </Text>
          </TouchableOpacity>
        </View>
      ) : null}

      <FlatList
        data={segments}
        keyExtractor={(segment, index) => `${segment.startTime}-${index}`}
        className="flex-1"
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 16,
          paddingBottom: 30,
        }}
        ListEmptyComponent={
          <Text className="text-text-muted text-center mt-10">
            {t("content:audiobook.noSubtitles")}
          </Text>
        }
        renderItem={renderTranscriptSegment}
      />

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
        onMarkAsKnown={onMarkAsKnown}
        onAddToReview={onAddToReview}
        onPlayAudio={() => {}}
        onLookupInteraction={recordLookupInteraction}
        onLookupTerm={(term, origin) =>
          handleAudiobookWordPress(
            term,
            currentSentenceContext || term,
            activitySegmentIndex ?? Math.max(0, activeSegmentIndex),
            term,
            origin,
          )
        }
        currentSentenceContext={currentSentenceContext}
        contextualLookupSessionKey={contextualLookupSession?.key}
        conversation={contextualLookupSession ? conversation : undefined}
      />
    </SafeAreaView>
  );
}
