import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  apiGet,
  audiobookApi,
  contentReviewApi,
  podcastApi,
  proficiencyApi,
  reviewApi,
} from "@lumoralingo/api";
import { usePodcastStore, useSettingsStore } from "@lumoralingo/store";
import {
  createAudioPlayer,
  type AudioPlayer,
  type AudioStatus,
} from "expo-audio";
import {
  filterCollocationsByLevel,
  useCollocationLoader,
} from "@lumoralingo/shared";
import {
  trackEvent,
  trackScreenView,
} from "../../../src/utils/analyticsTracker";
import { getApiBaseUrl } from "../../../src/lib/platform-init";
import {
  extractCustomWordbookHighlights,
  toCustomWordbookSet,
} from "../../../src/utils/customWordbook";
import {
  ArrowLeft,
  ArrowRight,
  ChevronLeft,
  CircleAlert,
  ListChecks,
  SkipBack,
  SkipForward,
  Settings2,
  Pause,
  Play,
} from "lucide-react-native";
import { nativeWindFallbacks } from "../../../src/styles/nativeWindFallbacks";
import { surfaceStyles } from "../../../src/styles/surfaces";
import { PodcastSessionTracker } from "../../../src/services/PodcastSessionTracker";
import { audioService } from "../../../src/services/AudioService";
import { useWordExplainer } from "../../../src/hooks/useWordExplainer";
import { DictionaryModal } from "../../../src/components/DictionaryModal";
import {
  type BookmarkedSentence,
  type LookupItem,
  type PodcastReviewUnclearMark,
  type SegmentItem,
  type StudyBasketItem,
  type UnifiedSourceType,
  type UnclearMark,
} from "../../../src/features/player/unifiedPlayerTypes";
import { useUnifiedPlayerLocalState } from "../../../src/features/player/useUnifiedPlayerLocalState";
import {
  clamp,
  DEFAULT_SEGMENT_REPLAY_SPAN_SECONDS,
  DEFAULT_UNCLEAR_REWIND_SECONDS,
  formatSeconds,
  normalizeAudioUrl,
  PODCAST_SESSION_HEARTBEAT_MS,
} from "../../../src/features/player/unifiedPlayerUtils";
import {
  CollocationPanel,
  StudyBasketDrawerContent,
  UnifiedPlayerSegmentRow,
} from "../../../src/features/player/UnifiedPlayerPanels";
import { getMobilePlayerModeLabel } from "../../../src/features/player/mobilePlayerLabels";
import {
  getMobileUnifiedPlayerLayout,
  shouldHideMobileUnifiedPlayerTranscript,
} from "../../../src/features/player/mobileUnifiedPlayerLayout";
import { buildNativeSentenceTokenSpans } from "../../../src/features/reading/native/renderSentenceTokens";
import { getNativeSentenceTokenStyle } from "../../../src/features/reading/native/NativeSentence";

interface UnfamiliarItemsResponse {
  items?: Array<{
    text?: string | null;
    item_type?: string | null;
  }>;
}

const OPTIMISTIC_AUDIO_STATE_MS = 900;
const EMPTY_WORD_HIGHLIGHTS = new Set<string>();

export default function UnifiedPlayerRoute() {
  const router = useRouter();
  const { sourceType, contentId } = useLocalSearchParams<{
    sourceType: string;
    contentId: string;
  }>();

  const [selectedSegmentId, setSelectedSegmentId] = useState<string | null>(
    null,
  );
  const [isAudioReady, setIsAudioReady] = useState(false);
  const [audioLoadFailed, setAudioLoadFailed] = useState(false);
  const [isAudioPlaying, setIsAudioPlaying] = useState(false);
  const [isAudioBuffering, setIsAudioBuffering] = useState(false);
  const [audioPositionMillis, setAudioPositionMillis] = useState(0);
  const [audioDurationMillis, setAudioDurationMillis] = useState(1);
  const [activeReplayInfo, setActiveReplayInfo] = useState<{
    targetId: string;
    remainingLoops: number;
    startSeconds: number;
    endSeconds: number;
  } | null>(null);
  const [showSessionTools, setShowSessionTools] = useState(false);
  const [showStudyBasketDrawer, setShowStudyBasketDrawer] = useState(false);
  const [lookupItems, setLookupItems] = useState<LookupItem[]>([]);

  const soundRef = useRef<AudioPlayer | null>(null);
  const soundStatusSubscriptionRef = useRef<{ remove: () => void } | null>(
    null,
  );
  const replayTransitionRef = useRef(false);
  const podcastSessionTrackerRef = useRef<PodcastSessionTracker | null>(null);
  const podcastSessionStartInFlightRef = useRef(false);
  const podcastSessionFinalizedRef = useRef(false);
  const podcastWasPlayingRef = useRef(false);
  const wasAudioPlayingBeforeInspectRef = useRef(false);
  const inspectorOpenRef = useRef(false);
  const audioPositionSecondsRef = useRef(0);
  const audioDurationMillisRef = useRef(1);
  const isAudioPlayingRef = useRef(false);
  const optimisticPlaybackRef = useRef<{
    isPlaying: boolean;
    until: number;
  } | null>(null);
  const optimisticSeekRef = useRef<{
    positionMillis: number;
    until: number;
  } | null>(null);

  const normalizedSourceType =
    sourceType === "podcast" || sourceType === "audiobook"
      ? (sourceType as UnifiedSourceType)
      : null;

  const {
    unclearMarks,
    setUnclearMarks,
    studyBasket,
    setStudyBasket,
    bookmarkedSentences,
    setBookmarkedSentences,
  } = useUnifiedPlayerLocalState({
    sourceType: normalizedSourceType,
    contentId,
  });

  const podcastSubtitleOffsetSeconds = useSettingsStore(
    (state) => state.podcastSubtitleOffsetSeconds,
  );
  const audiobookSubtitleOffsetSeconds = useSettingsStore(
    (state) => state.audiobookSubtitleOffsetSeconds,
  );
  const unclearMarkAutoReplayCount = useSettingsStore(
    (state) => state.unclearMarkAutoReplayCount,
  );
  const collocationDisplayLevel = useSettingsStore(
    (state) => state.collocationDisplayLevel,
  );
  const focusListeningQuickMarkEnabled = useSettingsStore(
    (state) => state.focusListeningQuickMarkEnabled,
  );
  const focusListeningTranscriptRevealOnDemand = useSettingsStore(
    (state) => state.focusListeningTranscriptRevealOnDemand,
  );
  const setPodcastSubtitleOffsetSeconds = useSettingsStore(
    (state) => state.setPodcastSubtitleOffsetSeconds,
  );
  const setAudiobookSubtitleOffsetSeconds = useSettingsStore(
    (state) => state.setAudiobookSubtitleOffsetSeconds,
  );
  const setUnclearMarkAutoReplayCount = useSettingsStore(
    (state) => state.setUnclearMarkAutoReplayCount,
  );
  const setCollocationDisplayLevel = useSettingsStore(
    (state) => state.setCollocationDisplayLevel,
  );
  const activeWordbookWords = useSettingsStore(
    (state) => state.activeWordbookWords,
  );
  const [globalStudyWordSet, setGlobalStudyWordSet] = useState<Set<string>>(
    new Set(),
  );
  const [globalStudyPhraseSet, setGlobalStudyPhraseSet] = useState<Set<string>>(
    new Set(),
  );

  const { getCollocations, loadCollocations, prefetchCollocations } =
    useCollocationLoader({ prefetchAhead: 10 });

  const {
    selectedWord,
    inspectorData,
    isInspecting,
    isExplaining,
    contextExplanation,
    currentSentenceContext,
    isPhrase,
    explainStyle,
    generatedImage,
    isGeneratingImage,
    imagePrompt,
    handleWordClick,
    closeInspector,
    changeExplainStyle,
    generateImage,
  } = useWordExplainer();

  const subtitleOffsetSeconds =
    normalizedSourceType === "podcast"
      ? podcastSubtitleOffsetSeconds
      : audiobookSubtitleOffsetSeconds;

  const setSubtitleOffsetSeconds = (value: number) => {
    if (normalizedSourceType === "podcast") {
      setPodcastSubtitleOffsetSeconds(value);
      return;
    }
    setAudiobookSubtitleOffsetSeconds(value);
  };

  useEffect(() => {
    if (!normalizedSourceType || !contentId) return;
    trackScreenView("unified_player", {
      source_type: normalizedSourceType,
      content_id: contentId,
    });
  }, [contentId, normalizedSourceType]);

  useEffect(() => {
    setLookupItems([]);
    setShowSessionTools(false);
    setShowStudyBasketDrawer(false);
  }, [contentId, normalizedSourceType]);

  useEffect(() => {
    if (!normalizedSourceType || !contentId) return;

    let cancelled = false;
    const params = new URLSearchParams({
      item_type: "all",
      sort: "recent",
      limit: "500",
      offset: "0",
    });

    void apiGet(`/api/vocabulary/unfamiliar-items?${params.toString()}`)
      .then((response) => {
        if (cancelled) return;
        const payload = response as UnfamiliarItemsResponse;
        const nextWords = new Set<string>();
        const nextPhrases = new Set<string>();

        (payload.items || []).forEach((item) => {
          const normalized = (item.text || "").toLowerCase().trim();
          if (!normalized) return;
          if (item.item_type === "phrase" || normalized.includes(" ")) {
            nextPhrases.add(normalized);
            return;
          }
          nextWords.add(normalized);
        });

        setGlobalStudyWordSet(nextWords);
        setGlobalStudyPhraseSet(nextPhrases);
      })
      .catch((fetchError) => {
        if (cancelled) return;
        console.warn(
          "[UnifiedPlayer] Failed to load global subtitle highlights:",
          fetchError,
        );
        setGlobalStudyWordSet(new Set());
        setGlobalStudyPhraseSet(new Set());
      });

    return () => {
      cancelled = true;
    };
  }, [contentId, normalizedSourceType]);

  useEffect(() => {
    if (normalizedSourceType !== "podcast") return;

    void audioService.unload().finally(() => {
      usePodcastStore.getState().reset();
    });
  }, [contentId, normalizedSourceType]);

  const podcastQuery = useQuery({
    queryKey: ["mobile-unified-player", "podcast", contentId],
    queryFn: () => podcastApi.getPlayerContent(Number(contentId)),
    enabled:
      normalizedSourceType === "podcast" &&
      Number.isFinite(Number(contentId)) &&
      Number(contentId) > 0,
  });

  const audiobookQuery = useQuery({
    queryKey: ["mobile-unified-player", "audiobook", contentId],
    queryFn: () => audiobookApi.getBook(contentId || "", 0),
    enabled: normalizedSourceType === "audiobook" && Boolean(contentId),
  });

  const loading = podcastQuery.isLoading || audiobookQuery.isLoading;
  const error = podcastQuery.error || audiobookQuery.error;

  const title =
    normalizedSourceType === "podcast"
      ? podcastQuery.data?.title
      : audiobookQuery.data?.title;

  const segments = useMemo<SegmentItem[]>(() => {
    if (normalizedSourceType === "podcast") {
      const items = podcastQuery.data?.blocks || [];
      return items
        .filter(
          (block) =>
            typeof block.start_time === "number" &&
            typeof block.end_time === "number" &&
            typeof block.text === "string" &&
            block.text.trim().length > 0,
        )
        .map((block, index) => ({
          id: `podcast-${index}`,
          text: block.text,
          startTime: block.start_time,
          endTime: block.end_time,
          segmentIndex: index,
        }));
    }

    const items = audiobookQuery.data?.blocks || [];
    return items
      .filter(
        (block) =>
          block.type === "audio_segment" &&
          typeof block.start_time === "number" &&
          typeof block.end_time === "number",
      )
      .map((block, index) => ({
        id: `audiobook-${index}`,
        text: block.text || block.sentences?.join(" ") || "",
        startTime: block.start_time as number,
        endTime: block.end_time as number,
        segmentIndex: index,
      }))
      .filter((item) => item.text.trim().length > 0);
  }, [
    audiobookQuery.data?.blocks,
    normalizedSourceType,
    podcastQuery.data?.blocks,
  ]);

  const adjustedSegments = useMemo(() => {
    if (subtitleOffsetSeconds === 0) {
      return segments;
    }
    return segments.map((segment) => {
      const nextStart = Math.max(0, segment.startTime + subtitleOffsetSeconds);
      const nextEnd = Math.max(
        nextStart + 0.1,
        segment.endTime + subtitleOffsetSeconds,
      );
      return {
        ...segment,
        startTime: nextStart,
        endTime: nextEnd,
      };
    });
  }, [segments, subtitleOffsetSeconds]);

  const selectedSegment = useMemo(
    () =>
      adjustedSegments.find((segment) => segment.id === selectedSegmentId) ??
      null,
    [adjustedSegments, selectedSegmentId],
  );

  const playbackUrl = useMemo(() => {
    if (!normalizedSourceType || !contentId) return null;
    if (normalizedSourceType === "podcast") {
      return normalizeAudioUrl(podcastQuery.data?.audio_url);
    }

    const normalized = normalizeAudioUrl(audiobookQuery.data?.audio_url);
    if (normalized) return normalized;
    return `${getApiBaseUrl()}/api/content/audiobook/${encodeURIComponent(contentId)}/audio?track=0`;
  }, [
    audiobookQuery.data?.audio_url,
    contentId,
    normalizedSourceType,
    podcastQuery.data?.audio_url,
  ]);

  const currentAudioSeconds = audioPositionMillis / 1000;
  const totalAudioSeconds = audioDurationMillis / 1000;
  const playbackProgressPercent =
    audioDurationMillis > 0
      ? clamp((audioPositionMillis / audioDurationMillis) * 100, 0, 100)
      : 0;
  const activeSegment = useMemo(
    () =>
      adjustedSegments.find(
        (segment) =>
          currentAudioSeconds >= segment.startTime - 0.2 &&
          currentAudioSeconds <= segment.endTime + 0.2,
      ) ?? null,
    [adjustedSegments, currentAudioSeconds],
  );
  const actionSegment = selectedSegment ?? activeSegment;
  const visualActiveSegmentId = selectedSegmentId ?? activeSegment?.id ?? null;

  useEffect(() => {
    if (!selectedSegmentId) return;
    if (!selectedSegment) {
      setSelectedSegmentId(null);
      return;
    }
    if (activeSegment?.id === selectedSegmentId) {
      setSelectedSegmentId(null);
    }
  }, [activeSegment?.id, selectedSegment, selectedSegmentId]);

  useEffect(() => {
    audioPositionSecondsRef.current = currentAudioSeconds;
  }, [currentAudioSeconds]);

  useEffect(() => {
    audioDurationMillisRef.current = audioDurationMillis;
  }, [audioDurationMillis]);

  useEffect(() => {
    isAudioPlayingRef.current = isAudioPlaying;
  }, [isAudioPlaying]);

  useEffect(() => {
    if (selectedWord && !inspectorOpenRef.current) {
      inspectorOpenRef.current = true;
      wasAudioPlayingBeforeInspectRef.current = isAudioPlaying;
      if (isAudioPlaying) {
        try {
          soundRef.current?.pause();
        } catch {
          // Ignore transient player teardown races while the inspector opens.
        }
      }
      return;
    }

    if (!selectedWord && inspectorOpenRef.current) {
      inspectorOpenRef.current = false;
      if (wasAudioPlayingBeforeInspectRef.current) {
        wasAudioPlayingBeforeInspectRef.current = false;
        try {
          soundRef.current?.play();
        } catch {
          // Ignore transient player teardown races while the inspector closes.
        }
      }
    }
  }, [isAudioPlaying, selectedWord]);

  const seekAudio = useCallback(
    async (seconds: number, reason: "manual" | "replay" = "manual") => {
      if (!soundRef.current) return;
      const maxMillis = Math.max(audioDurationMillisRef.current, 1);
      const nextMillis = clamp(seconds * 1000, 0, maxMillis);
      setAudioPositionMillis(nextMillis);
      audioPositionSecondsRef.current = nextMillis / 1000;
      setIsAudioBuffering(false);
      optimisticSeekRef.current = {
        positionMillis: nextMillis,
        until: Date.now() + OPTIMISTIC_AUDIO_STATE_MS,
      };

      try {
        await soundRef.current.seekTo(nextMillis / 1000);
      } catch (seekError) {
        optimisticSeekRef.current = null;
        console.warn("[UnifiedPlayer] Failed to seek audio:", seekError);
      }
      if (reason === "manual") {
        setActiveReplayInfo(null);
        trackEvent({
          event_name: "unified_player_seek",
          module: "player",
          action: "seek",
          source_type: normalizedSourceType || undefined,
          content_id: contentId,
          position_seconds: nextMillis / 1000,
        });
      }
    },
    [contentId, normalizedSourceType],
  );

  const toggleAudioPlay = useCallback(async () => {
    if (!soundRef.current || !normalizedSourceType || !contentId) {
      return;
    }
    if (isAudioPlaying) {
      setIsAudioPlaying(false);
      isAudioPlayingRef.current = false;
      setIsAudioBuffering(false);
      optimisticPlaybackRef.current = {
        isPlaying: false,
        until: Date.now() + OPTIMISTIC_AUDIO_STATE_MS,
      };
      try {
        soundRef.current.pause();
      } catch (pauseError) {
        optimisticPlaybackRef.current = null;
        setIsAudioPlaying(true);
        isAudioPlayingRef.current = true;
        console.warn("[UnifiedPlayer] Failed to pause audio:", pauseError);
      }
      trackEvent({
        event_name: "unified_player_pause",
        module: "player",
        action: "pause",
        source_type: normalizedSourceType,
        content_id: contentId,
        position_seconds: currentAudioSeconds,
      });
      return;
    }

    setIsAudioPlaying(true);
    isAudioPlayingRef.current = true;
    setIsAudioBuffering(false);
    optimisticPlaybackRef.current = {
      isPlaying: true,
      until: Date.now() + OPTIMISTIC_AUDIO_STATE_MS,
    };
    try {
      soundRef.current.play();
    } catch (playError) {
      optimisticPlaybackRef.current = null;
      setIsAudioPlaying(false);
      isAudioPlayingRef.current = false;
      console.warn("[UnifiedPlayer] Failed to play audio:", playError);
    }
    trackEvent({
      event_name: "unified_player_play",
      module: "player",
      action: "play",
      source_type: normalizedSourceType,
      content_id: contentId,
      position_seconds: currentAudioSeconds,
    });
  }, [contentId, currentAudioSeconds, isAudioPlaying, normalizedSourceType]);

  useEffect(() => {
    let cancelled = false;

    const setupAudio = async () => {
      if (!normalizedSourceType || !contentId || !playbackUrl) {
        setIsAudioReady(false);
        setIsAudioBuffering(false);
        setActiveReplayInfo(null);
        return;
      }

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

      setIsAudioReady(false);
      setAudioLoadFailed(false);
      setIsAudioBuffering(true);
      setAudioPositionMillis(0);
      setAudioDurationMillis(1);
      audioDurationMillisRef.current = 1;
      setIsAudioPlaying(false);
      optimisticPlaybackRef.current = null;
      optimisticSeekRef.current = null;

      try {
        const sound = createAudioPlayer(
          { uri: playbackUrl },
          { updateInterval: 200 },
        );
        const subscription = sound.addListener(
          "playbackStatusUpdate",
          (status: AudioStatus) => {
            if (!status.isLoaded) return;
            if (cancelled) return;
            setIsAudioReady(true);
            const now = Date.now();
            const playbackOverride = optimisticPlaybackRef.current;
            if (playbackOverride) {
              if (
                playbackOverride.isPlaying === status.playing ||
                now > playbackOverride.until
              ) {
                optimisticPlaybackRef.current = null;
                setIsAudioPlaying(status.playing);
                isAudioPlayingRef.current = status.playing;
              } else {
                setIsAudioPlaying(playbackOverride.isPlaying);
                isAudioPlayingRef.current = playbackOverride.isPlaying;
              }
            } else {
              setIsAudioPlaying(status.playing);
              isAudioPlayingRef.current = status.playing;
            }
            const keepOptimisticControlState =
              Boolean(playbackOverride && now <= playbackOverride.until) ||
              Boolean(
                optimisticSeekRef.current &&
                  now <= optimisticSeekRef.current.until,
              );
            setIsAudioBuffering(
              keepOptimisticControlState ? false : status.isBuffering,
            );
            const seekOverride = optimisticSeekRef.current;
            const positionMillis = status.currentTime * 1000;
            if (seekOverride) {
              const reachedSeekTarget =
                Math.abs(positionMillis - seekOverride.positionMillis) < 450;
              if (reachedSeekTarget || now > seekOverride.until) {
                optimisticSeekRef.current = null;
                setAudioPositionMillis(positionMillis);
                audioPositionSecondsRef.current = status.currentTime;
              } else {
                setAudioPositionMillis(seekOverride.positionMillis);
                audioPositionSecondsRef.current =
                  seekOverride.positionMillis / 1000;
              }
            } else {
              setAudioPositionMillis(positionMillis);
              audioPositionSecondsRef.current = status.currentTime;
            }
            const durationMillis = status.duration * 1000 || 1;
            audioDurationMillisRef.current = durationMillis;
            setAudioDurationMillis(durationMillis);
          },
        );

        if (cancelled) {
          subscription.remove();
          try {
            sound.pause();
            sound.remove();
          } catch {
            // Ignore teardown races from already-removed players.
          }
          return;
        }

        soundRef.current = sound;
        soundStatusSubscriptionRef.current = subscription;
        setIsAudioReady(sound.isLoaded);
        setIsAudioBuffering(!sound.isLoaded);
      } catch {
        if (cancelled) return;
        setIsAudioReady(false);
        setAudioLoadFailed(true);
        setIsAudioBuffering(false);
      }
    };

    void setupAudio();

    return () => {
      cancelled = true;
      const sound = soundRef.current;
      soundRef.current = null;
      soundStatusSubscriptionRef.current?.remove();
      soundStatusSubscriptionRef.current = null;
      if (sound) {
        try {
          sound.pause();
          sound.remove();
        } catch {
          // Ignore teardown races from already-removed players.
        }
      }
    };
  }, [contentId, normalizedSourceType, playbackUrl]);

  useEffect(() => {
    podcastSessionTrackerRef.current = null;
    podcastSessionStartInFlightRef.current = false;
    podcastSessionFinalizedRef.current = false;
    podcastWasPlayingRef.current = false;
  }, [contentId, normalizedSourceType]);

  useEffect(() => {
    if (normalizedSourceType !== "podcast" || !contentId) return;
    const episodeId = Number(contentId);
    if (!Number.isFinite(episodeId) || episodeId <= 0) return;
    if (!isAudioPlaying) return;
    if (podcastSessionFinalizedRef.current) return;
    if (
      podcastSessionTrackerRef.current ||
      podcastSessionStartInFlightRef.current
    ) {
      return;
    }

    let cancelled = false;
    podcastSessionStartInFlightRef.current = true;
    const tracker = new PodcastSessionTracker({
      episodeId,
      listeningMode: "intensive",
      getSnapshot: () => ({
        positionSeconds: audioPositionSecondsRef.current || 0,
        playbackRate: 1,
        isPlaying: isAudioPlayingRef.current,
      }),
    });

    void tracker
      .start()
      .then(() => {
        if (cancelled) {
          void tracker.end(false).catch(() => undefined);
          return null;
        }
        podcastSessionTrackerRef.current = tracker;
        return tracker.ingest("manual");
      })
      .catch((sessionError) => {
        if (cancelled) return;
        console.warn(
          "[UnifiedPlayer] Failed to start podcast session:",
          sessionError,
        );
      })
      .finally(() => {
        podcastSessionStartInFlightRef.current = false;
      });

    return () => {
      cancelled = true;
    };
  }, [contentId, isAudioPlaying, normalizedSourceType]);

  useEffect(() => {
    if (normalizedSourceType !== "podcast" || !contentId) {
      podcastWasPlayingRef.current = isAudioPlaying;
      return;
    }

    const justPaused = podcastWasPlayingRef.current && !isAudioPlaying;
    podcastWasPlayingRef.current = isAudioPlaying;
    if (!justPaused || podcastSessionFinalizedRef.current) return;

    const tracker = podcastSessionTrackerRef.current;
    if (!tracker) return;
    void tracker.ingest("pause").catch((sessionError) => {
      console.warn(
        "[UnifiedPlayer] Failed to pause podcast session:",
        sessionError,
      );
    });
  }, [contentId, isAudioPlaying, normalizedSourceType]);

  useEffect(() => {
    if (normalizedSourceType !== "podcast" || !contentId) return;

    const timer = setInterval(() => {
      if (!isAudioPlayingRef.current || podcastSessionFinalizedRef.current) {
        return;
      }
      const tracker = podcastSessionTrackerRef.current;
      if (!tracker) return;
      void tracker.ingest("heartbeat").catch((sessionError) => {
        console.warn(
          "[UnifiedPlayer] Failed to heartbeat podcast session:",
          sessionError,
        );
      });
    }, PODCAST_SESSION_HEARTBEAT_MS);

    return () => {
      clearInterval(timer);
    };
  }, [contentId, normalizedSourceType]);

  useEffect(() => {
    if (normalizedSourceType !== "podcast" || !contentId) return;
    if (podcastSessionFinalizedRef.current) return;
    if (totalAudioSeconds <= 1) return;

    const reachedEnd =
      currentAudioSeconds >= totalAudioSeconds - 0.5 && !isAudioPlaying;
    if (!reachedEnd) return;

    podcastSessionFinalizedRef.current = true;
    const tracker = podcastSessionTrackerRef.current;
    podcastSessionTrackerRef.current = null;
    void tracker?.end(true).catch((sessionError) => {
      console.warn(
        "[UnifiedPlayer] Failed to end podcast session:",
        sessionError,
      );
    });
  }, [
    contentId,
    currentAudioSeconds,
    isAudioPlaying,
    normalizedSourceType,
    totalAudioSeconds,
  ]);

  useEffect(() => {
    return () => {
      if (normalizedSourceType !== "podcast") return;
      if (podcastSessionFinalizedRef.current) return;
      const tracker = podcastSessionTrackerRef.current;
      podcastSessionTrackerRef.current = null;
      void tracker?.end(false).catch((sessionError) => {
        console.warn(
          "[UnifiedPlayer] Failed to close podcast session:",
          sessionError,
        );
      });
    };
  }, [contentId, normalizedSourceType]);

  useEffect(() => {
    if (!adjustedSegments.length) return;

    const visible = adjustedSegments
      .slice(0, 24)
      .map((segment) => segment.text)
      .filter((text) => text.trim().length > 0);
    const ahead = adjustedSegments
      .slice(24, 40)
      .map((segment) => segment.text)
      .filter((text) => text.trim().length > 0);

    if (visible.length) {
      void loadCollocations(visible);
    }
    if (ahead.length) {
      prefetchCollocations(ahead);
    }
  }, [adjustedSegments, loadCollocations, prefetchCollocations]);

  const activeWordbookSet = useMemo(
    () => toCustomWordbookSet(activeWordbookWords),
    [activeWordbookWords],
  );

  const activeWordbookHighlightsBySegmentId = useMemo(() => {
    if (activeWordbookSet.size === 0) {
      return {} as Record<string, Set<string>>;
    }

    const next: Record<string, Set<string>> = {};
    adjustedSegments.forEach((segment) => {
      next[segment.id] = extractCustomWordbookHighlights(
        segment.text,
        activeWordbookSet,
      );
    });
    return next;
  }, [activeWordbookSet, adjustedSegments]);

  const trackLookupItem = useCallback(
    (lookupText: string, segment: SegmentItem) => {
      if (!normalizedSourceType || !contentId) return;
      const normalized = lookupText.toLowerCase().trim();
      if (!normalized) return;

      const kind: LookupItem["kind"] = normalized.includes(" ")
        ? "phrase"
        : "word";
      const key = `${kind}:${normalized}`;
      const sourceId = `${normalizedSourceType}:${contentId}:${Math.max(0, segment.segmentIndex)}`;

      setLookupItems((prev) => {
        const existingIndex = prev.findIndex((item) => item.key === key);
        if (existingIndex >= 0) {
          const next = [...prev];
          const existing = next[existingIndex];
          next[existingIndex] = {
            ...existing,
            sentence: segment.text || existing.sentence,
            sentenceIndex: segment.segmentIndex,
            sourceId,
            count: existing.count + 1,
          };
          return next;
        }

        return [
          {
            key,
            kind,
            text: normalized,
            sentence: segment.text || "",
            sentenceIndex: segment.segmentIndex,
            sourceId,
            count: 1,
          },
          ...prev,
        ];
      });
    },
    [contentId, normalizedSourceType],
  );

  const renderInteractiveSegmentText = useCallback(
    (segment: SegmentItem, active: boolean) => {
      const rawCollocations = getCollocations(segment.text) || [];
      const collocations = filterCollocationsByLevel(
        rawCollocations as any,
        collocationDisplayLevel,
      );

      const spans = buildNativeSentenceTokenSpans({
        text: segment.text,
        highlightSet: activeWordbookSet,
        studyWordSet: globalStudyWordSet,
        studyPhraseSet: globalStudyPhraseSet,
        collocations: collocations as any,
        showHighlights: true,
      });

      return spans.map((span) => {
        const tokenTextClass =
          span.variant === "plain" || span.variant === "word"
            ? active
              ? "text-text-primary text-base leading-6"
              : "text-text-secondary text-base leading-6"
            : "text-text-primary text-base leading-6";

        if (!span.lookupText) {
          return (
            <Text key={span.key} className={tokenTextClass}>
              {span.text}
            </Text>
          );
        }

        return (
          <Pressable
            key={span.key}
            disabled={!active}
            pointerEvents={active ? "auto" : "none"}
            onPress={(event) => {
              event?.stopPropagation?.();
              const lookupText = span.lookupText!.toLowerCase().trim();
              if (lookupText.includes(" ")) {
                setGlobalStudyPhraseSet((prev) => {
                  if (prev.has(lookupText)) return prev;
                  const next = new Set(prev);
                  next.add(lookupText);
                  return next;
                });
              } else if (lookupText) {
                setGlobalStudyWordSet((prev) => {
                  if (prev.has(lookupText)) return prev;
                  const next = new Set(prev);
                  next.add(lookupText);
                  return next;
                });
              }
              trackLookupItem(lookupText, segment);
              handleWordClick(lookupText, segment.text);
            }}
            style={getNativeSentenceTokenStyle(span.variant)}
          >
            <Text className={tokenTextClass}>{span.text}</Text>
          </Pressable>
        );
      });
    },
    [
      activeWordbookSet,
      collocationDisplayLevel,
      getCollocations,
      globalStudyPhraseSet,
      globalStudyWordSet,
      handleWordClick,
      trackLookupItem,
    ],
  );

  const buildReviewPayload = useCallback(
    (item: { text: string; segmentIndex: number }) => ({
      source_id: `${normalizedSourceType}:${contentId}:${Math.max(0, item.segmentIndex)}`,
      sentence_index: Math.max(0, item.segmentIndex),
      sentence_text: item.text.trim(),
      difficulty_type: "vocabulary",
    }),
    [contentId, normalizedSourceType],
  );

  const addToReviewMutation = useMutation({
    mutationFn: (item: { text: string; segmentIndex: number }) => {
      const normalized = item.text.trim();
      if (!normalized) {
        throw new Error("Empty text");
      }
      return reviewApi.create(buildReviewPayload(item));
    },
    onSuccess: () => {
      Alert.alert("Added", "Added selection to review queue.");
    },
    onError: (mutationError) => {
      Alert.alert(
        "Failed",
        mutationError instanceof Error
          ? mutationError.message
          : "Failed to add to review queue.",
      );
    },
  });

  const addCollectedToReviewMutation = useMutation({
    mutationFn: async () => {
      const bucket = new Map<string, StudyBasketItem | BookmarkedSentence>();

      studyBasket.forEach((item) => {
        bucket.set(item.id, item);
      });
      bookmarkedSentences.forEach((item) => {
        bucket.set(item.id, item);
      });

      if (bucket.size === 0) {
        throw new Error("No collected items");
      }

      for (const item of bucket.values()) {
        await reviewApi.create(buildReviewPayload(item));
      }

      return bucket.size;
    },
    onSuccess: (count) => {
      setStudyBasket([]);
      setBookmarkedSentences([]);
      trackEvent({
        event_name: "unified_player_batch_add_review",
        module: "player",
        action: "batch_add_review",
        source_type: normalizedSourceType || undefined,
        content_id: contentId,
        count,
      });
      Alert.alert("Added", `Added ${count} collected item(s) to review.`);
    },
    onError: (mutationError) => {
      Alert.alert(
        "Failed",
        mutationError instanceof Error
          ? mutationError.message === "No collected items"
            ? "Collect a sentence or bookmark first."
            : mutationError.message
          : "Failed to add collected items to review.",
      );
    },
  });

  const enqueuePodcastReviewMutation = useMutation({
    mutationFn: async () => {
      if (normalizedSourceType !== "podcast" || !contentId) {
        throw new Error("Podcast review is only available for podcast episodes.");
      }
      if (unclearMarks.length === 0) {
        throw new Error("No unclear marks");
      }

      const unclearPayload: PodcastReviewUnclearMark[] = unclearMarks.map(
        (mark, index) => {
          const segment = findSegmentForMark(mark);
          const sentenceIndex = Math.max(
            0,
            segment?.segmentIndex ?? index,
          );
          const startTime = Math.max(0, segment?.startTime ?? mark.markTime);
          const endTime = Math.max(
            startTime,
            segment?.endTime ?? mark.markTime,
          );
          return {
            sentence: mark.text,
            sentence_index: sentenceIndex,
            source_id: `podcast:${contentId}:${sentenceIndex}`,
            marked_at_time: mark.markTime,
            start_time: startTime,
            end_time: endTime,
            mark_count: 1,
            jump_count: 0,
            last_marked_at: new Date().toISOString(),
            auto_replay_count_used: Math.max(0, unclearMarkAutoReplayCount),
          };
        },
      );

      return contentReviewApi.enqueuePodcastReview(contentId, {
        unclear_marks: unclearPayload,
      });
    },
    onSuccess: () => {
      trackEvent({
        event_name: "unified_player_enqueue_podcast_review",
        module: "player",
        action: "enqueue_podcast_review",
        source_type: normalizedSourceType || undefined,
        content_id: contentId,
        count: unclearMarks.length,
      });
      Alert.alert("Added", "Episode added to Podcast Review.");
    },
    onError: (mutationError) => {
      Alert.alert(
        "Failed",
        mutationError instanceof Error
          ? mutationError.message === "No unclear marks"
            ? "Mark unclear moments first."
            : mutationError.message
          : "Failed to add episode to Podcast Review.",
      );
    },
  });

  const openAudiobookPlayer = useCallback((startAt?: number) => {
    if (normalizedSourceType !== "audiobook" || !contentId) {
      return;
    }

    const startAtParam =
      typeof startAt === "number" && Number.isFinite(startAt)
        ? Math.max(0, startAt)
        : undefined;

    trackEvent({
      event_name: "unified_player_open_native",
      module: "player",
      action: "open_native",
      source_type: "audiobook",
      content_id: contentId,
      position_seconds: startAtParam,
    });
    router.push({
      pathname: "/audiobook/[bookId]",
      params: {
        bookId: contentId,
        ...(startAtParam !== undefined
          ? { startAt: String(startAtParam) }
          : {}),
      },
    });
  }, [contentId, normalizedSourceType, router]);

  const markUnclear = () => {
    const targetSegment = actionSegment;
    if (!targetSegment) {
      Alert.alert("No selection", "Select a sentence first.");
      return;
    }

    const markId = `${targetSegment.id}-${Date.now()}`;
    setUnclearMarks((prev) => {
      const duplicate = prev.some(
        (mark) =>
          mark.text === targetSegment.text &&
          Math.abs(mark.markTime - targetSegment.startTime) < 0.1,
      );
      if (duplicate) {
        return prev;
      }
      return [
        ...prev,
        {
          id: markId,
          text: targetSegment.text,
          markTime: targetSegment.startTime,
        },
      ].sort((a, b) => a.markTime - b.markTime);
    });
    trackEvent({
      event_name: "unified_player_mark_unclear",
      module: "player",
      action: "mark_unclear",
      source_type: normalizedSourceType || undefined,
      content_id: contentId,
      position_seconds: targetSegment.startTime,
    });
  };

  const findSegmentForMark = useCallback(
    (mark: UnclearMark) => {
      const byTime = adjustedSegments.find(
        (segment) =>
          mark.markTime >= segment.startTime - 0.2 &&
          mark.markTime <= segment.endTime + 0.2,
      );
      if (byTime) return byTime;
      return (
        adjustedSegments.find((segment) => segment.text === mark.text) || null
      );
    },
    [adjustedSegments],
  );

  const startSegmentReplay = useCallback(
    async (segment: SegmentItem, targetId: string, offsetStart = true) => {
      const replayStart = offsetStart
        ? Math.max(0, segment.startTime - DEFAULT_UNCLEAR_REWIND_SECONDS)
        : Math.max(0, segment.startTime);
      const replayEnd = Math.max(
        replayStart + 0.3,
        segment.endTime || replayStart + DEFAULT_SEGMENT_REPLAY_SPAN_SECONDS,
      );

      if (!soundRef.current) {
        if (normalizedSourceType === "audiobook") {
          openAudiobookPlayer(replayStart);
        } else {
          Alert.alert(
            "Audio unavailable",
            "Reload Intensive Listening and try again.",
          );
        }
        return;
      }

      const totalLoops = Math.max(1, unclearMarkAutoReplayCount + 1);
      setSelectedSegmentId(segment.id);
      setActiveReplayInfo({
        targetId,
        remainingLoops: totalLoops,
        startSeconds: replayStart,
        endSeconds: replayEnd,
      });

      await seekAudio(replayStart, "replay");
      soundRef.current.play();

      trackEvent({
        event_name: "unified_player_replay_start",
        module: "player",
        action: "replay_start",
        source_type: normalizedSourceType || undefined,
        content_id: contentId,
        position_seconds: replayStart,
        attributes: {
          target_id: targetId,
          replay_end_seconds: replayEnd,
          total_loops: totalLoops,
        },
      });
    },
    [
      contentId,
      normalizedSourceType,
      openAudiobookPlayer,
      seekAudio,
      unclearMarkAutoReplayCount,
    ],
  );

  useEffect(() => {
    if (!activeReplayInfo || !isAudioPlaying || replayTransitionRef.current) {
      return;
    }
    const replaySegment = adjustedSegments.find(
      (segment) => segment.id === activeReplayInfo.targetId,
    );
    if (!replaySegment) {
      setActiveReplayInfo(null);
      return;
    }

    const replayStart = activeReplayInfo.startSeconds;
    const replayEnd = activeReplayInfo.endSeconds;

    if (currentAudioSeconds < replayEnd - 0.05) {
      return;
    }

    replayTransitionRef.current = true;
    if (activeReplayInfo.remainingLoops > 1) {
      setActiveReplayInfo((prev) =>
        prev
          ? {
              ...prev,
              remainingLoops: prev.remainingLoops - 1,
            }
          : prev,
      );
      void seekAudio(replayStart, "replay").finally(() => {
        setTimeout(() => {
          replayTransitionRef.current = false;
        }, 120);
      });
      return;
    }

    setActiveReplayInfo(null);
    try {
      soundRef.current?.pause();
    } catch {
      // Ignore transient teardown races while ending replay.
    } finally {
      void seekAudio(replayStart, "replay").finally(() => {
        setTimeout(() => {
          replayTransitionRef.current = false;
        }, 120);
      });
    }
  }, [
    activeReplayInfo,
    adjustedSegments,
    currentAudioSeconds,
    isAudioPlaying,
    seekAudio,
  ]);

  const replayNextUnclear = async () => {
    if (unclearMarks.length === 0) {
      Alert.alert("No unclear marks", "Mark unclear moments first.");
      return;
    }

    const [nextMark, ...rest] = unclearMarks;
    setUnclearMarks([...rest, nextMark]);
    const targetSegment = findSegmentForMark(nextMark);

    trackEvent({
      event_name: "unified_player_replay_unclear",
      module: "player",
      action: "replay_unclear",
      source_type: normalizedSourceType || undefined,
      content_id: contentId,
      position_seconds: nextMark.markTime,
    });

    if (!targetSegment) {
      const fallbackStart = Math.max(
        0,
        nextMark.markTime - DEFAULT_UNCLEAR_REWIND_SECONDS,
      );
      if (normalizedSourceType === "audiobook") {
        openAudiobookPlayer(fallbackStart);
      } else {
        Alert.alert("No segment", "Select a transcript segment to replay.");
      }
      return;
    }
    await startSegmentReplay(targetSegment, targetSegment.id);
  };

  const removeUnclearMark = (markId: string) => {
    setUnclearMarks((prev) => prev.filter((mark) => mark.id !== markId));
    trackEvent({
      event_name: "unified_player_remove_unclear",
      module: "player",
      action: "remove_unclear",
      source_type: normalizedSourceType || undefined,
      content_id: contentId,
      attributes: { mark_id: markId },
    });
  };

  const clearUnclearMarks = () => {
    setUnclearMarks([]);
    trackEvent({
      event_name: "unified_player_clear_unclear",
      module: "player",
      action: "clear_unclear",
      source_type: normalizedSourceType || undefined,
      content_id: contentId,
    });
  };

  const addSelectionToBasket = () => {
    const targetSegment = actionSegment;
    if (!targetSegment) {
      Alert.alert("No selection", "Select a sentence first.");
      return;
    }
    setStudyBasket((prev) => {
      if (prev.some((item) => item.id === targetSegment.id)) {
        return prev;
      }
      return [
        ...prev,
        {
          id: targetSegment.id,
          text: targetSegment.text,
          startTime: targetSegment.startTime,
          endTime: targetSegment.endTime,
          segmentIndex: targetSegment.segmentIndex,
        },
      ];
    });
    trackEvent({
      event_name: "unified_player_basket_add",
      module: "player",
      action: "basket_add",
      source_type: normalizedSourceType || undefined,
      content_id: contentId,
      position_seconds: targetSegment.startTime,
    });
  };

  const toggleSelectedBookmark = () => {
    const targetSegment = actionSegment;
    if (!targetSegment) {
      Alert.alert("No selection", "Select a sentence first.");
      return;
    }

    const exists = bookmarkedSentences.some(
      (item) => item.id === targetSegment.id,
    );

    setBookmarkedSentences((prev) => {
      if (prev.some((item) => item.id === targetSegment.id)) {
        return prev.filter((item) => item.id !== targetSegment.id);
      }
      return [
        {
          id: targetSegment.id,
          text: targetSegment.text,
          startTime: targetSegment.startTime,
          endTime: targetSegment.endTime,
          segmentIndex: targetSegment.segmentIndex,
        },
        ...prev,
      ];
    });

    trackEvent({
      event_name: "unified_player_bookmark_toggle",
      module: "player",
      action: exists ? "bookmark_remove" : "bookmark_add",
      source_type: normalizedSourceType || undefined,
      content_id: contentId,
      position_seconds: targetSegment.startTime,
      attributes: {
        segment_id: targetSegment.id,
        segment_index: targetSegment.segmentIndex,
      },
    });
  };

  const toggleSegmentBookmark = useCallback(
    (targetSegment: SegmentItem) => {
      const exists = bookmarkedSentences.some(
        (item) => item.id === targetSegment.id,
      );

      setBookmarkedSentences((prev) => {
        if (prev.some((item) => item.id === targetSegment.id)) {
          return prev.filter((item) => item.id !== targetSegment.id);
        }
        return [
          {
            id: targetSegment.id,
            text: targetSegment.text,
            startTime: targetSegment.startTime,
            endTime: targetSegment.endTime,
            segmentIndex: targetSegment.segmentIndex,
          },
          ...prev,
        ];
      });

      trackEvent({
        event_name: "unified_player_bookmark_toggle",
        module: "player",
        action: exists ? "bookmark_remove" : "bookmark_add",
        source_type: normalizedSourceType || undefined,
        content_id: contentId,
        position_seconds: targetSegment.startTime,
        attributes: {
          segment_id: targetSegment.id,
          segment_index: targetSegment.segmentIndex,
        },
      });
    },
    [bookmarkedSentences, contentId, normalizedSourceType, setBookmarkedSentences],
  );

  const onMarkAsKnown = useCallback(
    async (word: string) => {
      const normalized = word.toLowerCase().trim();
      try {
        await proficiencyApi.updateWordStatus(normalized, "mastered");
        setGlobalStudyWordSet((prev) => {
          if (!prev.has(normalized)) return prev;
          const next = new Set(prev);
          next.delete(normalized);
          return next;
        });
        setGlobalStudyPhraseSet((prev) => {
          if (!prev.has(normalized)) return prev;
          const next = new Set(prev);
          next.delete(normalized);
          return next;
        });
        closeInspector();
      } catch {
        Alert.alert("Error", "Failed to mark word as known");
      }
    },
    [closeInspector],
  );

  const onAddWordToReview = useCallback(
    async (word: string) => {
      try {
        await proficiencyApi.updateWordStatus(word.toLowerCase(), "learning");
        closeInspector();
      } catch {
        Alert.alert("Error", "Failed to add word to review");
      }
    },
    [closeInspector],
  );

  const selectedSegmentBookmarked = actionSegment
    ? bookmarkedSentences.some((item) => item.id === actionSegment.id)
    : false;
  const bookmarkedSegmentIds = useMemo(
    () => new Set(bookmarkedSentences.map((item) => item.id)),
    [bookmarkedSentences],
  );
  const focusListeningActive = false;
  const shouldHideTranscriptUntilSelected = shouldHideMobileUnifiedPlayerTranscript({
    focusListeningActive,
    focusListeningTranscriptRevealOnDemand,
  });
  const playerModeLabel = normalizedSourceType
    ? getMobilePlayerModeLabel(normalizedSourceType, focusListeningActive)
    : "";
  const mobileLayout = normalizedSourceType
    ? getMobileUnifiedPlayerLayout({
        sourceType: normalizedSourceType,
        showSessionTools,
      })
    : { primaryHeaderSections: [], inlineToolSections: [], modalToolSections: [] };
  const modalToolSections = mobileLayout.modalToolSections || [];
  const showToolsModal = showSessionTools && modalToolSections.length > 0;
  const fallbackTitle =
    normalizedSourceType === "podcast" ? "Intensive Listening" : "Audiobook";
  const canShowAudioControls = Boolean(playbackUrl) && !audioLoadFailed;
  const isAudioPreparing = canShowAudioControls && !isAudioReady;
  const isAudioControlBusy = isAudioPreparing || isAudioBuffering;

  if (!normalizedSourceType || !contentId) {
    return (
      <SafeAreaView
        className="flex-1 bg-bg-base items-center justify-center px-6"
        style={surfaceStyles.page}
      >
        <Text className="text-accent-danger font-bold mb-3">
          Unsupported source
        </Text>
        <TouchableOpacity
          onPress={() => router.replace("/nav")}
          className="px-4 py-2 rounded-lg bg-bg-surface border border-border-default"
          style={nativeWindFallbacks.borderDefault}
        >
          <Text className="text-text-primary">Back to Nav</Text>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }

  if (loading) {
    return (
      <View
        className="flex-1 items-center justify-center bg-bg-base"
        style={surfaceStyles.page}
      >
        <ActivityIndicator size="large" color="#1b1f24" />
      </View>
    );
  }

  if (error) {
    return (
      <SafeAreaView
        className="flex-1 bg-bg-base items-center justify-center px-6"
        style={surfaceStyles.page}
      >
        <CircleAlert size={28} color="#ff4d4f" />
        <Text className="text-accent-danger font-bold mt-3 mb-2">
          Failed to load player
        </Text>
        <Text className="text-text-muted text-center">
          {error instanceof Error ? error.message : "Please retry."}
        </Text>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView className="flex-1 bg-bg-base" style={surfaceStyles.page}>
      <View
        className="flex-row items-center px-4 py-3 border-b border-border-default bg-bg-base"
        style={nativeWindFallbacks.borderBottomDefault}
      >
        <TouchableOpacity
          onPress={() => router.back()}
          className="w-10 h-10 rounded-full bg-bg-surface border border-border-default items-center justify-center -ml-1"
          style={nativeWindFallbacks.borderDefault}
        >
          <ChevronLeft size={24} color="#4b5563" />
        </TouchableOpacity>
        <View className="ml-3 flex-1">
          <Text className="text-text-muted text-[10px] uppercase">
            {normalizedSourceType === "podcast" ? "Podcast" : "Audiobook"}
          </Text>
          <Text className="text-text-primary font-bold text-base" numberOfLines={1}>
            {title || fallbackTitle}
          </Text>
        </View>
        <View
          className="px-2.5 py-1 rounded-full bg-bg-surface border border-border-default"
          style={nativeWindFallbacks.borderDefault}
        >
          <Text className="text-text-secondary text-[10px] uppercase font-bold">
            {playerModeLabel}
          </Text>
        </View>
      </View>

      <View
        className="px-3 py-2 border-b border-border-default bg-bg-base"
        style={nativeWindFallbacks.borderBottomDefault}
      >
        <View
          className="rounded-xl border border-border-default bg-bg-surface px-3 py-2"
          style={nativeWindFallbacks.borderDefault}
        >
          <View className="flex-row items-center gap-2">
            <View className="flex-1 min-w-0">
              <Text className="text-text-muted text-[10px] uppercase font-bold">
                Subtitle
              </Text>
              <View className="mt-1 flex-row items-center">
                <TouchableOpacity
                  className="h-8 w-8 rounded-lg bg-bg-elevated border border-border-default items-center justify-center"
                  style={nativeWindFallbacks.borderDefault}
                  onPress={() =>
                    setSubtitleOffsetSeconds(
                      clamp(subtitleOffsetSeconds - 0.1, -5, 5),
                    )
                  }
                >
                  <Text className="text-text-secondary text-sm font-bold">-</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  className="mx-1 h-8 min-w-[52px] rounded-lg bg-bg-elevated border border-border-default items-center justify-center px-2"
                  style={nativeWindFallbacks.borderDefault}
                  onPress={() => setSubtitleOffsetSeconds(0)}
                >
                  <Text className="text-text-secondary text-[10px] font-bold uppercase">
                    {subtitleOffsetSeconds >= 0 ? "+" : ""}
                    {subtitleOffsetSeconds.toFixed(1)}s
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  className="h-8 w-8 rounded-lg bg-bg-elevated border border-border-default items-center justify-center"
                  style={nativeWindFallbacks.borderDefault}
                  onPress={() =>
                    setSubtitleOffsetSeconds(
                      clamp(subtitleOffsetSeconds + 0.1, -5, 5),
                    )
                  }
                >
                  <Text className="text-text-secondary text-sm font-bold">+</Text>
                </TouchableOpacity>
              </View>
            </View>

            <TouchableOpacity
              onPress={() => setShowSessionTools(true)}
              className="h-9 px-3 rounded-lg bg-bg-elevated border border-border-default flex-row items-center"
              style={nativeWindFallbacks.borderDefault}
            >
              <Settings2 size={14} color="#4b5563" />
              <Text className="ml-1.5 text-text-secondary text-[10px] uppercase font-bold">
                Tools
              </Text>
            </TouchableOpacity>
          </View>

          {activeReplayInfo ? (
            <Text className="mt-2 text-accent-info text-[10px] uppercase font-bold">
              Replay x{Math.max(1, activeReplayInfo.remainingLoops)}
            </Text>
          ) : null}
        </View>
      </View>

      <View className="px-4 pt-4 pb-2 flex-row items-end justify-between">
        <View className="flex-1 pr-3">
          <Text className="text-text-primary text-lg font-bold">Transcript</Text>
          <Text className="text-text-muted text-xs">
            {adjustedSegments.length} segment{adjustedSegments.length === 1 ? "" : "s"} · tap a line to seek
          </Text>
        </View>
        <Text className="text-text-muted text-[10px] uppercase font-bold">
          {bookmarkedSentences.length} saved · {unclearMarks.length} unclear
        </Text>
      </View>

      <FlatList
        data={adjustedSegments}
        keyExtractor={(segment) => segment.id}
        className="flex-1"
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 24 }}
        ListEmptyComponent={
          <View
            className="rounded-2xl border border-border-default bg-bg-surface px-5 py-8 items-center"
            style={nativeWindFallbacks.borderDefault}
          >
            <Text className="text-text-primary font-semibold">
              No transcript segments available
            </Text>
            <Text className="text-text-muted text-sm text-center mt-2">
              Audio can still play from the controls below.
            </Text>
          </View>
        }
        renderItem={({ item: segment }) => (
          <UnifiedPlayerSegmentRow
            segment={segment}
            selected={segment.id === visualActiveSegmentId}
            isBookmarked={bookmarkedSegmentIds.has(segment.id)}
            wordbookHighlights={
              activeWordbookHighlightsBySegmentId[segment.id] ||
              EMPTY_WORD_HIGHLIGHTS
            }
            focusListeningTranscriptRevealOnDemand={
              shouldHideTranscriptUntilSelected
            }
            onPress={() => {
              setSelectedSegmentId(segment.id);
                void seekAudio(segment.startTime);
            }}
            onToggleBookmark={toggleSegmentBookmark}
            renderText={renderInteractiveSegmentText}
          />
        )}
      />

      <View
        className="border-t border-border-default bg-bg-surface px-4 pt-2 pb-3"
        style={nativeWindFallbacks.borderTopDefault}
      >
        <View className="mb-2">
          <Text className="text-text-muted text-[10px] uppercase font-bold">
            Now Playing
          </Text>
          <Text className="text-text-primary text-sm font-semibold" numberOfLines={1}>
            {actionSegment?.text || activeSegment?.text || "Select a transcript line to focus."}
          </Text>
        </View>

        <View className="h-1.5 bg-bg-elevated rounded-full overflow-hidden">
          <View
            className="h-full bg-accent-primary"
            style={{ width: `${playbackProgressPercent}%` }}
          />
        </View>
        <View className="flex-row justify-between mt-1 mb-2">
          <Text className="text-text-muted text-[10px]">
            {formatSeconds(currentAudioSeconds)}
          </Text>
          <Text className="text-text-muted text-[10px]">
            {formatSeconds(totalAudioSeconds)}
          </Text>
        </View>

        {canShowAudioControls ? (
          <View className="flex-row items-center justify-center gap-5">
            <TouchableOpacity
              className="w-11 h-11 rounded-full bg-bg-elevated border border-border-default items-center justify-center"
              style={nativeWindFallbacks.borderDefault}
              disabled={!isAudioReady}
              onPress={() => void seekAudio(currentAudioSeconds - 15)}
            >
              <SkipBack size={18} color={isAudioReady ? "#4b5563" : "#9ca3af"} />
            </TouchableOpacity>
            <TouchableOpacity
              className="w-14 h-14 rounded-full bg-accent-primary items-center justify-center"
              onPress={() => void toggleAudioPlay()}
              disabled={!isAudioReady || isAudioControlBusy}
            >
              {isAudioControlBusy ? (
                <ActivityIndicator size="small" color="#ffffff" />
              ) : isAudioPlaying ? (
                <Pause size={22} color="#ffffff" />
              ) : (
                <Play size={22} color="#ffffff" />
              )}
            </TouchableOpacity>
            <TouchableOpacity
              className="w-11 h-11 rounded-full bg-bg-elevated border border-border-default items-center justify-center"
              style={nativeWindFallbacks.borderDefault}
              disabled={!isAudioReady}
              onPress={() => void seekAudio(currentAudioSeconds + 15)}
            >
              <SkipForward size={18} color={isAudioReady ? "#4b5563" : "#9ca3af"} />
            </TouchableOpacity>
          </View>
        ) : (
          <Text className="text-text-muted text-xs text-center py-2">
            Audio source unavailable in this player. Reopen the content and try again.
          </Text>
        )}
      </View>

      {!showStudyBasketDrawer ? (
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Open basket drawer"
          onPress={() => setShowStudyBasketDrawer(true)}
          className="rounded-l-2xl border border-r-0 border-border-default bg-bg-surface px-2 py-2 shadow-lg"
          style={[
            nativeWindFallbacks.borderDefault,
            {
              position: "absolute",
              right: 0,
              top: "50%",
              transform: [{ translateY: -36 }],
              zIndex: 50,
            },
          ]}
        >
          <View className="items-center gap-1">
            <ListChecks size={16} color="#4b5563" />
            <ArrowLeft size={16} color="#4b5563" />
          </View>
        </TouchableOpacity>
      ) : null}

      <Modal
        visible={showStudyBasketDrawer}
        transparent
        animationType="fade"
        onRequestClose={() => setShowStudyBasketDrawer(false)}
      >
        <View
          className="flex-1 justify-end"
          style={{ backgroundColor: "rgba(27, 31, 36, 0.28)" }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close study basket"
            onPress={() => setShowStudyBasketDrawer(false)}
            style={StyleSheet.absoluteFillObject}
          />
          <View
            className="bg-bg-base rounded-t-3xl border-x border-t border-border-default overflow-hidden"
            style={[
              nativeWindFallbacks.borderDefault,
              nativeWindFallbacks.borderTopDefault,
              { maxHeight: "80%", width: "100%", zIndex: 1 },
            ]}
          >
            <View
              className="flex-row items-center justify-between px-3 py-3 border-b border-border-default"
              style={nativeWindFallbacks.borderBottomDefault}
            >
              <View className="flex-1 pr-3">
                <Text className="text-text-primary font-bold">Study Basket</Text>
                <Text className="text-text-muted text-xs" numberOfLines={1}>
                  Lookups, saved lines, and unclear marks
                </Text>
              </View>
              <TouchableOpacity
                onPress={() => setShowStudyBasketDrawer(false)}
                className="h-9 w-9 rounded-full bg-bg-surface border border-border-default items-center justify-center"
                style={nativeWindFallbacks.borderDefault}
              >
                <ArrowLeft size={16} color="#4b5563" />
              </TouchableOpacity>
            </View>

            <ScrollView
              contentContainerStyle={{
                paddingHorizontal: 12,
                paddingTop: 12,
                paddingBottom: 20,
              }}
            >
              <StudyBasketDrawerContent
                lookupItems={lookupItems}
                bookmarkedSentences={bookmarkedSentences}
                unclearMarks={unclearMarks}
                onFocusLookup={(item) => {
                  const target = adjustedSegments.find(
                    (segment) => segment.segmentIndex === item.sentenceIndex,
                  );
                  if (!target) return;
                  setSelectedSegmentId(target.id);
                  void seekAudio(target.startTime);
                }}
                onRemoveLookup={(key) =>
                  setLookupItems((prev) => prev.filter((item) => item.key !== key))
                }
                onFocusBookmark={(item) => {
                  setSelectedSegmentId(item.id);
                  void seekAudio(item.startTime);
                }}
                onRemoveBookmark={(id) =>
                  setBookmarkedSentences((prev) =>
                    prev.filter((entry) => entry.id !== id),
                  )
                }
                onPlayUnclearMark={(mark) => {
                  const target = findSegmentForMark(mark);
                  if (!target) {
                    Alert.alert("No segment", "Select a transcript segment to replay.");
                    return;
                  }
                  void startSegmentReplay(target, target.id);
                }}
                onRemoveUnclearMark={removeUnclearMark}
              />
            </ScrollView>
          </View>
        </View>
      </Modal>

      <Modal
        visible={showToolsModal}
        transparent
        animationType="fade"
        onRequestClose={() => setShowSessionTools(false)}
      >
        <View
          className="flex-1 items-center justify-center px-4"
          style={{ backgroundColor: "rgba(27, 31, 36, 0.28)" }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close session controls"
            onPress={() => setShowSessionTools(false)}
            style={StyleSheet.absoluteFillObject}
          />
          <View
            className="rounded-3xl border border-border-default bg-bg-base overflow-hidden"
            style={[
              nativeWindFallbacks.borderDefault,
              { maxWidth: 380, width: "100%", zIndex: 1 },
            ]}
          >
            <View
              className="flex-row items-center justify-between px-4 py-3 border-b border-border-default"
              style={nativeWindFallbacks.borderBottomDefault}
            >
              <View className="flex-1 pr-3">
                <Text className="text-text-primary font-bold">Session</Text>
                <Text className="text-text-muted text-xs" numberOfLines={1}>
                  Additional listening controls
                </Text>
              </View>
              <TouchableOpacity
                onPress={() => setShowSessionTools(false)}
                className="h-9 w-9 rounded-full bg-bg-surface border border-border-default items-center justify-center"
                style={nativeWindFallbacks.borderDefault}
              >
                <ArrowRight size={16} color="#4b5563" />
              </TouchableOpacity>
            </View>

            <ScrollView
              contentContainerStyle={{
                paddingHorizontal: 12,
                paddingTop: 12,
                paddingBottom: 8,
              }}
            >
              {modalToolSections.includes("collocations") ? (
                <CollocationPanel
                  collocationDisplayLevel={collocationDisplayLevel}
                  onChange={setCollocationDisplayLevel}
                />
              ) : null}
            </ScrollView>
          </View>
        </View>
      </Modal>

      <DictionaryModal
        visible={!!selectedWord}
        onClose={closeInspector}
        inspectorData={inspectorData}
        contextExplanation={contextExplanation}
        isInspecting={isInspecting}
        isExplaining={isExplaining}
        selectedWord={selectedWord}
        isPhrase={isPhrase}
        explainStyle={explainStyle}
        generatedImage={generatedImage}
        isGeneratingImage={isGeneratingImage}
        imagePrompt={imagePrompt}
        onExplainStyle={changeExplainStyle}
        onGenerateImage={generateImage}
        onMarkAsKnown={onMarkAsKnown}
        onAddToReview={onAddWordToReview}
        onPlayAudio={() => {}}
        currentSentenceContext={currentSentenceContext}
      />
    </SafeAreaView>
  );
}
