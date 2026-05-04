import {
  View,
  Text,
  Image,
  TouchableOpacity,
  ActivityIndicator,
  Animated,
  Easing,
  Alert,
  ScrollView,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { podcastApi, type PodcastEpisode } from "@lumoralingo/api";
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import {
  ChevronDown,
  Play,
  Pause,
  Music,
  SkipBack,
  SkipForward,
  Download,
  CheckCircle,
  Gauge,
  Heart,
  ListPlus,
  Minus,
  Plus,
  BookOpen,
} from "lucide-react-native";
import {
  formatDuration,
  useFavoriteEpisodeIds,
  usePodcastMutations,
} from "@lumoralingo/shared";
import {
  usePodcastStore,
  selectCurrentEpisode,
  selectIsPlaying,
  selectProgress,
  useDownloadStore,
} from "@lumoralingo/store";
import { audioService } from "../../src/services/AudioService";
import { downloadService } from "../../src/services/DownloadService";
import {
  shouldRefreshEpisodeMetadata,
  withFeedImageFallback,
} from "../../src/features/podcast/episodeMetadata";
import {
  STYLE_BORDER_DEFAULT,
  STYLE_PLAYER_COVER_FALLBACK,
  STYLE_PLAYER_PRIMARY_BUTTON,
  STYLE_PLAYER_SPEED_ACTIVE,
  STYLE_PLAYER_SPEED_OPTION,
  STYLE_TINT_DANGER,
  STYLE_TINT_PRIMARY,
} from "../../src/components/podcast/podcastStyles";
import { getPodcastPlayerCollapseFallback } from "../../src/navigation/routes";
import {
  getPodcastLiveCaptionButtonText,
  getPodcastPlayerStatusLabel,
} from "../../src/features/podcast/playerControls";
import { PodcastSeekBar } from "../../src/features/podcast/PodcastSeekBar";
import { PodcastPlaylistModal } from "../../src/features/podcast/PodcastPlaylistModal";
import { useActiveMobilePersistenceScopeKey } from "../../src/lib/useActiveMobilePersistenceScopeKey";
import {
  getScopedPodcastActiveDownload,
  getScopedPodcastDownload,
} from "../../src/features/podcast/downloadScope";
import { resolvePodcastPlayerDisplayEpisode } from "../../src/features/podcast/playerDisplayEpisode";
import { resolveTranscriptStatus } from "../../src/components/podcast/transcriptStatus";
import { getPodcastTranscriptAction } from "../../src/features/podcast/transcriptionAction";
import {
  createInitialMobileLiveCaptionState,
  getMobileLiveCaptionDisplay,
  reduceMobileLiveCaptionState,
  type MobileLiveCaptionState,
} from "../../src/features/podcast/liveCaptions";
import {
  MobileLiveCaptionController,
  getMobileLiveCaptionAvailability,
  resolveMobileRealtimeCaptionWsUrl,
} from "../../src/features/podcast/mobileLiveCaptionController";
import { usePodcastIntensiveListeningAction } from "../../src/features/podcast/usePodcastIntensiveListeningAction";
import { getApiBaseUrl } from "../../src/lib/platform-init";
import { surfaceStyles } from "../../src/styles/surfaces";
import {
  addEpisodeToPlaylist,
  createPlaylistWithEpisode,
  getPlaylists,
  type PodcastPlaylist,
} from "../../src/utils/podcastPlaylists";

const PLAYER_ICON_COLOR = "#ffffff";
const SPEED_MIN = 0.5;
const SPEED_MAX = 2;
const SPEED_STEP = 0.25;
const SPEED_CENTER_WIDTH = 84;
const SPEED_SIDE_BUTTON_WIDTH = 34;
const SPEED_COLLAPSED_WIDTH = SPEED_CENTER_WIDTH;
const SPEED_EXPANDED_WIDTH =
  SPEED_CENTER_WIDTH + SPEED_SIDE_BUTTON_WIDTH * 2;

const normalizePlaybackRate = (rate: number) =>
  Math.max(SPEED_MIN, Math.min(SPEED_MAX, Math.round(rate * 100) / 100));

const snapPlaybackRateToStep = (rate: number) =>
  normalizePlaybackRate(Math.round(rate / SPEED_STEP) * SPEED_STEP);

const formatPlaybackRateLabel = (rate: number) => {
  const normalizedRate = normalizePlaybackRate(rate);
  const fractionDigits = Number.isInteger(normalizedRate * 10) ? 1 : 2;
  return `${normalizedRate.toFixed(fractionDigits)}x`;
};

function ArtworkTitleStage({ episode }: { episode: PodcastEpisode }) {
  return (
    <>
      <View
        className="w-64 h-64 rounded-2xl bg-bg-surface border border-border-default shadow-xl mb-8 overflow-hidden"
        style={STYLE_BORDER_DEFAULT}
      >
        {episode.image_url ? (
          <Image
            source={{ uri: episode.image_url }}
            resizeMode="cover"
            className="w-full h-full"
          />
        ) : (
          <View
            className="h-full w-full items-center justify-center"
            style={STYLE_PLAYER_COVER_FALLBACK}
          >
            <Music size={44} color="#6b7280" />
          </View>
        )}
      </View>

      <View className="w-full mb-8">
        <Text
          className="text-text-primary text-2xl font-bold font-serif text-center mb-2"
          numberOfLines={2}
        >
          {episode.title}
        </Text>
        <Text className="text-text-secondary text-sm text-center" numberOfLines={1}>
          Podcast Episode
        </Text>
      </View>
    </>
  );
}

function LiveCaptionGlyph({ active }: { active: boolean }) {
  const color = active ? "#1b1f24" : "#6b7280";

  return (
    <View
      style={{
        width: 18,
        height: 14,
        borderRadius: 4,
        borderWidth: 1.5,
        borderColor: color,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <View
        style={{
          width: 10,
          height: 1.5,
          borderRadius: 999,
          backgroundColor: color,
          marginBottom: 2,
        }}
      />
      <View
        style={{
          width: 7,
          height: 1.5,
          borderRadius: 999,
          backgroundColor: color,
        }}
      />
    </View>
  );
}

function LiveCaptionStage({
  episodeTitle,
  liveCaptions,
}: {
  episodeTitle: string;
  liveCaptions: MobileLiveCaptionState;
}) {
  const scrollViewRef = useRef<ScrollView | null>(null);
  const { contextSegments, currentCaption } =
    getMobileLiveCaptionDisplay(liveCaptions);

  return (
    <View
      className="mb-8 w-full min-h-[320px] rounded-3xl border px-5 py-6"
      style={[STYLE_BORDER_DEFAULT, { backgroundColor: "#111827" }]}
    >
      <Text className="mb-4 text-center text-[10px] font-bold uppercase tracking-widest text-white/70">
        Live captions · {liveCaptions.status}
      </Text>
      <ScrollView
        ref={scrollViewRef}
        className="flex-1"
        contentContainerStyle={{ flexGrow: 1, justifyContent: "flex-end" }}
        onContentSizeChange={() => {
          scrollViewRef.current?.scrollToEnd({ animated: true });
        }}
        showsVerticalScrollIndicator={false}
      >
        {contextSegments.map((segment, index) => (
          <Text
            key={`${segment}-${index}`}
            className="mb-2 text-center text-sm leading-5 text-white/60"
            numberOfLines={2}
          >
            {segment}
          </Text>
        ))}
        <Text className="text-center text-3xl font-bold leading-10 text-white">
          {currentCaption}
        </Text>
      </ScrollView>
      <Text
        className="mt-5 text-center text-xs text-white/50"
        numberOfLines={1}
      >
        {episodeTitle}
      </Text>
    </View>
  );
}

export default function PodcastPlayerScreen() {
  const { episodeId, resume, returnTo } = useLocalSearchParams<{
    episodeId: string;
    resume?: string;
    returnTo?: string;
  }>();
  const router = useRouter();
  const id = parseInt(episodeId, 10);
  const collapseTarget = getPodcastPlayerCollapseFallback(returnTo);
  const [isSpeedExpanded, setIsSpeedExpanded] = useState(false);
  const [favoriteLoading, setFavoriteLoading] = useState(false);
  const [favoriteOverride, setFavoriteOverride] = useState<boolean | null>(null);
  const [playlistModalOpen, setPlaylistModalOpen] = useState(false);
  const [playlistSaving, setPlaylistSaving] = useState(false);
  const [playlistFeedback, setPlaylistFeedback] = useState<string | null>(null);
  const [playlistFeedbackTone, setPlaylistFeedbackTone] = useState<
    "success" | "error" | "info"
  >("success");
  const [isTranscriptionStarting, setIsTranscriptionStarting] = useState(false);
  const [liveCaptions, liveCaptionDispatch] = useReducer(
    reduceMobileLiveCaptionState,
    undefined,
    createInitialMobileLiveCaptionState,
  );
  const [transcriptStatusOverride, setTranscriptStatusOverride] = useState<
    string | null
  >(null);
  const [playlists, setPlaylists] = useState<PodcastPlaylist[]>([]);
  const isMountedRef = useRef(true);
  const activeEpisodeIdRef = useRef(id);
  activeEpisodeIdRef.current = id;
  const speedWidth = useRef(
    new Animated.Value(SPEED_COLLAPSED_WIDTH),
  ).current;
  const playlistCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const liveCaptionControllerRef = useRef<MobileLiveCaptionController | null>(
    null,
  );
  const scopeKey = useActiveMobilePersistenceScopeKey();
  const podcastQueryOptions = useMemo(
    () => ({ scopeKey, enabled: Boolean(scopeKey) }),
    [scopeKey],
  );

  // Guard against invalid ID
  if (!episodeId || isNaN(id)) {
    return (
      <SafeAreaView
        className="flex-1 bg-bg-base items-center justify-center px-4"
        style={surfaceStyles.page}
      >
        <Text className="text-accent-danger text-center mb-4">
          Invalid episode ID
        </Text>
        <TouchableOpacity
          onPress={() => router.back()}
          className="bg-bg-surface px-6 py-3 rounded-xl"
        >
          <Text className="text-text-primary">Go Back</Text>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }

  // Fetch Episode Details (ensure we have full data)
  const {
    data: episode,
    isError: isEpisodeError,
    isFetching: isEpisodeFetching,
    isLoading,
    refetch: refetchEpisode,
  } = useQuery({
    queryKey: ["podcast", "episode", id],
    queryFn: () => podcastApi.getEpisode(id),
    enabled: true, // Always enabled since we validated ID above
  });

  // Global State
  const currentEpisode = usePodcastStore(selectCurrentEpisode);
  const isPlaying = usePodcastStore(selectIsPlaying);
  const { position, duration } = usePodcastStore(selectProgress);
  const isBuffering = usePodcastStore((state) => state.isBuffering);
  const playbackRate = usePodcastStore((state) => state.playbackRate);
  const { addFavorite, removeFavorite } = usePodcastMutations(
    podcastQueryOptions,
  );
  const { ids: favoriteIds } = useFavoriteEpisodeIds(podcastQueryOptions);
  const favoriteIdSet = useMemo(
    () => new Set(Array.isArray(favoriteIds) ? favoriteIds : []),
    [favoriteIds],
  );

  // Download State
  const downloadMap = useDownloadStore((state) => state.downloads);
  const activeDownloadMap = useDownloadStore((state) => state.activeDownloads);
  const download = getScopedPodcastDownload(downloadMap, id, scopeKey);
  const activeDownload = getScopedPodcastActiveDownload(
    activeDownloadMap,
    id,
    scopeKey,
  );

  // Display Episode: active player state, fresh API progress, then offline download fallback.
  const displayEpisode = useMemo(() => {
    const downloadedEpisode = download?.episode;
    const isResumeRoute = resume === "1" || resume === "true";
    return resolvePodcastPlayerDisplayEpisode({
      currentEpisode,
      episode,
      downloadedEpisode,
      episodeId: id,
      waitForFreshEpisode:
        isResumeRoute && (isLoading || isEpisodeFetching) && !isEpisodeError,
    });
  }, [
    currentEpisode,
    download?.episode,
    episode,
    id,
    isEpisodeError,
    isEpisodeFetching,
    isLoading,
    resume,
  ]);
  const liveCaptionAudioUri =
    download?.localPath ?? displayEpisode?.audio_url ?? null;

  // Initialize Audio if needed
  useEffect(() => {
    // Use displayEpisode which includes download.episode fallback
    if (!displayEpisode) return;

    // If no episode playing, or playing different episode, start this one
    if (!currentEpisode || currentEpisode.id !== displayEpisode.id) {
      audioService.playEpisode(displayEpisode);
      return;
    }

    if (shouldRefreshEpisodeMetadata(currentEpisode, displayEpisode)) {
      const episodeWithArtwork = withFeedImageFallback(displayEpisode);
      usePodcastStore.getState().setEpisode(episodeWithArtwork);
      audioService.updateEpisodeMetadata(episodeWithArtwork);
    }
  }, [displayEpisode, currentEpisode]);

  useEffect(() => {
    setFavoriteOverride(null);
  }, [favoriteIdSet, id]);

  useEffect(() => {
    setTranscriptStatusOverride(null);
    setIsTranscriptionStarting(false);
    activeEpisodeIdRef.current = id;
    const controller = liveCaptionControllerRef.current;
    liveCaptionControllerRef.current = null;
    void controller?.dispose();
    liveCaptionDispatch({ type: "clear" });
  }, [id]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      const controller = liveCaptionControllerRef.current;
      liveCaptionControllerRef.current = null;
      void controller?.dispose();
    };
  }, []);

  const isActivePlayerRequest = useCallback(
    (requestEpisodeId: number) =>
      isMountedRef.current && activeEpisodeIdRef.current === requestEpisodeId,
    [],
  );

  const { openIntensiveListening } = usePodcastIntensiveListeningAction({
    podcastScopeKey: scopeKey,
    transcriptStatusByEpisodeId:
      transcriptStatusOverride !== null
        ? { [id]: transcriptStatusOverride }
        : undefined,
    upsertEpisodeTranscriptStatus: (episodeId, status) => {
      if (episodeId === id) {
        setTranscriptStatusOverride(status);
      }
    },
    isStillActive: isActivePlayerRequest,
    onStartingChange: setIsTranscriptionStarting,
    onTranscriptStatusPolled: () => {
      void refetchEpisode();
    },
  });

  useEffect(() => {
    const resolved = resolveTranscriptStatus(
      transcriptStatusOverride || episode?.transcript_status,
    );

    if (resolved !== "pending" && resolved !== "processing") {
      return;
    }

    const pollEpisodeId = id;
    const timer = setInterval(() => {
      void refetchEpisode().then((result) => {
        if (!isActivePlayerRequest(pollEpisodeId)) {
          return;
        }
        const nextStatus = result.data?.transcript_status;
        if (nextStatus) {
          setTranscriptStatusOverride(resolveTranscriptStatus(nextStatus));
        }
      });
    }, 5000);

    return () => {
      clearInterval(timer);
    };
  }, [
    episode?.transcript_status,
    id,
    isActivePlayerRequest,
    refetchEpisode,
    transcriptStatusOverride,
  ]);

  useEffect(() => {
    Animated.timing(speedWidth, {
      toValue: isSpeedExpanded ? SPEED_EXPANDED_WIDTH : SPEED_COLLAPSED_WIDTH,
      duration: 200,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    }).start();
  }, [isSpeedExpanded, speedWidth]);

  useEffect(() => {
    return () => {
      if (playlistCloseTimer.current) {
        clearTimeout(playlistCloseTimer.current);
      }
    };
  }, []);

  const collapseSpeedControl = () => {
    setIsSpeedExpanded(false);
  };

  const liveCaptionAvailability = getMobileLiveCaptionAvailability({
    hasAudioSource: Boolean(liveCaptionAudioUri),
    isAudioSamplingAvailable:
      audioService.isLiveCaptionSamplingAvailable(liveCaptionAudioUri),
  });
  const liveCaptionsActive =
    liveCaptions.status === "connecting" ||
    liveCaptions.status === "listening" ||
    liveCaptions.status === "paused";
  const liveCaptionsOpen = liveCaptionsActive || liveCaptions.stageVisible;

  const stopMobileLiveCaptions = useCallback(async () => {
    const controller = liveCaptionControllerRef.current;
    liveCaptionControllerRef.current = null;
    if (controller) {
      await controller.stop();
    }
    liveCaptionDispatch({ type: "clear" });
  }, []);

  const startMobileLiveCaptions = useCallback(async () => {
    const apiBaseUrl = getApiBaseUrl() || "http://localhost:8000";
    const controller = new MobileLiveCaptionController({
      wsUrl: resolveMobileRealtimeCaptionWsUrl({ apiBaseUrl }),
      canStartLiveCaptions: () => liveCaptionAvailability.canStartLiveCaptions,
      unavailableMessage: liveCaptionAvailability.unavailableMessage,
      startAudioSampleStream: (listener) =>
        audioService.startLiveCaptionSampleStream(
          listener,
          liveCaptionAudioUri,
        ),
      onStatus: (status) => {
        liveCaptionDispatch({ type: "status", status });
      },
      onDelta: (delta) => {
        liveCaptionDispatch({ type: "delta", delta });
      },
      onDone: (text) => {
        liveCaptionDispatch({ type: "done", text: text || "" });
      },
      onError: (message) => {
        liveCaptionDispatch({ type: "error", message });
        void liveCaptionControllerRef.current?.dispose();
        liveCaptionControllerRef.current = null;
      },
      onUnavailable: (message) => {
        liveCaptionDispatch({ type: "unavailable", message });
      },
      onClearPartial: () => {
        liveCaptionDispatch({ type: "clear-partial" });
      },
    });

    liveCaptionControllerRef.current = controller;
    try {
      await controller.start();
    } catch (error) {
      liveCaptionControllerRef.current = null;
      const message =
        error instanceof Error && error.message
          ? error.message
          : "Live captions unavailable. Try again later.";
      liveCaptionDispatch({ type: "error", message });
      Alert.alert("Live CC", message);
    }
  }, [
    liveCaptionAvailability.canStartLiveCaptions,
    liveCaptionAvailability.unavailableMessage,
    liveCaptionAudioUri,
  ]);

  const handleToggleLiveCaptions = useCallback(async () => {
    collapseSpeedControl();
    if (liveCaptionsOpen || liveCaptionControllerRef.current) {
      await stopMobileLiveCaptions();
      return;
    }

    if (!liveCaptionAvailability.canStartLiveCaptions) {
      const message =
        liveCaptionAvailability.unavailableMessage ||
        "Live captions are unavailable on this device.";
      liveCaptionDispatch({ type: "unavailable", message });
      Alert.alert("Live CC", message);
      return;
    }

    await startMobileLiveCaptions();
  }, [
    liveCaptionAvailability.canStartLiveCaptions,
    liveCaptionAvailability.unavailableMessage,
    liveCaptionsOpen,
    startMobileLiveCaptions,
    stopMobileLiveCaptions,
  ]);

  const togglePlay = () => {
    collapseSpeedControl();
    if (isPlaying) {
      liveCaptionControllerRef.current?.pause();
      void audioService.pause();
    } else {
      liveCaptionControllerRef.current?.resume();
      void audioService.resume();
    }
  };

  const seek = async (millis: number) => {
    collapseSpeedControl();
    await audioService.seek(millis);
    liveCaptionControllerRef.current?.seek(millis / 1000);
  };

  const setPlaybackRate = (rate: number) => {
    liveCaptionControllerRef.current?.setPlaybackRate(rate);
    void audioService.setRate(rate);
  };

  const currentPlaybackRate = normalizePlaybackRate(playbackRate);
  const steppedPlaybackRate = snapPlaybackRateToStep(currentPlaybackRate);
  const playbackRateLabel = formatPlaybackRateLabel(currentPlaybackRate);
  const canDecreaseSpeed = steppedPlaybackRate > SPEED_MIN + 0.001;
  const canIncreaseSpeed = steppedPlaybackRate < SPEED_MAX - 0.001;
  const speedSideOpacity = speedWidth.interpolate({
    inputRange: [SPEED_COLLAPSED_WIDTH, SPEED_EXPANDED_WIDTH],
    outputRange: [0, 1],
  });
  const speedSideWidth = speedWidth.interpolate({
    inputRange: [SPEED_COLLAPSED_WIDTH, SPEED_EXPANDED_WIDTH],
    outputRange: [0, SPEED_SIDE_BUTTON_WIDTH],
  });

  const stepPlaybackRate = (direction: -1 | 1) => {
    const nextRate = snapPlaybackRateToStep(
      steppedPlaybackRate + direction * SPEED_STEP,
    );
    if (Math.abs(nextRate - steppedPlaybackRate) < 0.001) {
      return;
    }
    setPlaybackRate(nextRate);
  };

  const handleAddToPlaylist = async () => {
    collapseSpeedControl();
    if (playlistCloseTimer.current) {
      clearTimeout(playlistCloseTimer.current);
      playlistCloseTimer.current = null;
    }
    setPlaylistFeedback(null);
    setPlaylistFeedbackTone("success");
    setPlaylists(await getPlaylists());
    setPlaylistModalOpen(true);
  };

  const handleClosePlaylistModal = () => {
    if (playlistCloseTimer.current) {
      clearTimeout(playlistCloseTimer.current);
      playlistCloseTimer.current = null;
    }
    setPlaylistFeedback(null);
    setPlaylistModalOpen(false);
  };

  const schedulePlaylistModalClose = () => {
    if (playlistCloseTimer.current) {
      clearTimeout(playlistCloseTimer.current);
    }
    playlistCloseTimer.current = setTimeout(() => {
      setPlaylistFeedback(null);
      setPlaylistModalOpen(false);
      playlistCloseTimer.current = null;
    }, 650);
  };

  const handleSelectPlaylist = async (playlistId: string) => {
    if (playlistSaving) return;

    try {
      setPlaylistSaving(true);
      const latestPlaylists = await getPlaylists();
      const existingPlaylist = latestPlaylists.find(
        (playlist) => playlist.id === playlistId,
      );
      const alreadyAdded = existingPlaylist?.items.some(
        (item) => item.episodeId === id,
      );
      if (existingPlaylist && alreadyAdded) {
        setPlaylists(latestPlaylists);
        setPlaylistFeedbackTone("info");
        setPlaylistFeedback(`Already in ${existingPlaylist.name}`);
        return;
      }

      const playlist = await addEpisodeToPlaylist(playlistId, id);
      setPlaylists(await getPlaylists());
      setPlaylistFeedbackTone("success");
      setPlaylistFeedback(`Added to ${playlist.name}`);
      schedulePlaylistModalClose();
    } catch (error) {
      console.error(error);
      setPlaylistFeedbackTone("error");
      setPlaylistFeedback("Could not add this episode. Try again.");
    } finally {
      setPlaylistSaving(false);
    }
  };

  const handleCreatePlaylistFromModal = async (name: string) => {
    if (playlistSaving) return;

    try {
      setPlaylistSaving(true);
      const playlist = await createPlaylistWithEpisode(name, id);
      setPlaylists(await getPlaylists());
      setPlaylistFeedbackTone("success");
      setPlaylistFeedback(`Added to ${playlist.name}`);
      schedulePlaylistModalClose();
    } catch (error) {
      console.error(error);
      setPlaylistFeedbackTone("error");
      setPlaylistFeedback("Could not create the playlist. Try again.");
    } finally {
      setPlaylistSaving(false);
    }
  };

  const isFavorite = favoriteOverride ?? favoriteIdSet.has(id);

  const handleToggleFavorite = async () => {
    const nextFavorite = !isFavorite;

    try {
      collapseSpeedControl();
      setFavoriteLoading(true);
      setFavoriteOverride(nextFavorite);
      if (nextFavorite) {
        await addFavorite(id);
      } else {
        await removeFavorite(id);
      }
    } catch (error) {
      setFavoriteOverride(!nextFavorite);
      console.error(error);
    } finally {
      setFavoriteLoading(false);
    }
  };

  const handleDownload = () => {
    collapseSpeedControl();
    if (download) {
      downloadService.deleteDownload(id);
    } else if (displayEpisode) {
      downloadService.downloadEpisode(displayEpisode);
    }
  };

  const handleTranscriptAction = async () => {
    collapseSpeedControl();
    if (!displayEpisode) return;
    await openIntensiveListening(displayEpisode);
  };

  const handleCollapse = () => {
    collapseSpeedControl();
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace(collapseTarget as never);
  };

  if (isLoading && !displayEpisode) {
    return (
      <View
        className="flex-1 bg-bg-base justify-center items-center"
        style={surfaceStyles.page}
      >
        <ActivityIndicator color="#1b1f24" size="large" />
      </View>
    );
  }

  if (!displayEpisode) return null;

  const isCurrentEpisode = currentEpisode?.id === id;
  const hasPlaybackTiming = isCurrentEpisode && duration > 1;
  const playerStatusLabel = getPodcastPlayerStatusLabel({
    isEpisodeLoading: isLoading && !displayEpisode,
    isBuffering: isCurrentEpisode && isBuffering,
    hasPlaybackTiming,
    isPlaying: isCurrentEpisode && isPlaying,
  });
  const transcriptAction = getPodcastTranscriptAction(
    transcriptStatusOverride || displayEpisode.transcript_status,
  );
  const isTranscriptBusy =
    isTranscriptionStarting || transcriptAction.kind === "wait";
  const transcriptActionStyle =
    transcriptAction.kind === "open"
      ? STYLE_TINT_PRIMARY
      : transcriptAction.kind === "retry"
        ? STYLE_TINT_DANGER
        : STYLE_PLAYER_SPEED_OPTION;
  const liveCaptionButtonLabel = getPodcastLiveCaptionButtonText();
  const liveCaptionButtonUnavailable =
    !liveCaptionsOpen && !liveCaptionAvailability.canStartLiveCaptions;

  return (
    <SafeAreaView className="flex-1 bg-bg-base" style={surfaceStyles.page}>
      {/* Header */}
      <View className="p-4 flex-row justify-between items-center">
        <TouchableOpacity onPress={handleCollapse} hitSlop={12}>
          <ChevronDown color="#1b1f24" size={30} />
        </TouchableOpacity>
        <Text className="text-text-muted text-xs font-bold tracking-widest">
          {playerStatusLabel}
        </Text>
        <View className="h-6 w-6" />
      </View>

      <View className="flex-1 justify-center items-center px-8">
        {liveCaptions.stageVisible ? (
          <LiveCaptionStage
            episodeTitle={displayEpisode.title}
            liveCaptions={liveCaptions}
          />
        ) : (
          <ArtworkTitleStage episode={displayEpisode} />
        )}

        <TouchableOpacity
          accessibilityRole="button"
          accessibilityState={{
            disabled: transcriptAction.disabled || isTranscriptionStarting,
            busy: isTranscriptBusy,
          }}
          disabled={transcriptAction.disabled || isTranscriptionStarting}
          onPress={() => {
            void handleTranscriptAction();
          }}
          className="mb-4 w-full flex-row items-center rounded-2xl border px-4 py-3"
          style={transcriptActionStyle}
        >
          {isTranscriptBusy ? (
            <ActivityIndicator size="small" color="#1b1f24" />
          ) : (
            <BookOpen size={18} color="#1b1f24" />
          )}
          <View className="ml-3 flex-1">
            <Text className="text-text-primary text-xs font-bold uppercase tracking-wide">
              {transcriptAction.label}
            </Text>
            <Text className="text-text-muted text-xs" numberOfLines={1}>
              {transcriptAction.description}
            </Text>
          </View>
        </TouchableOpacity>

        {/* Actions */}
        <View className="w-full mb-6">
          <View className="flex-row flex-wrap justify-end gap-1">
            <Animated.View
              className="h-10 flex-row items-center overflow-hidden rounded-full border"
              style={[
                { width: speedWidth },
                isSpeedExpanded
                  ? STYLE_PLAYER_SPEED_ACTIVE
                  : STYLE_PLAYER_SPEED_OPTION,
              ]}
            >
              <Animated.View
                style={{ width: speedSideWidth, opacity: speedSideOpacity }}
              >
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel="Decrease playback speed"
                  accessibilityState={{ disabled: !canDecreaseSpeed }}
                  disabled={!isSpeedExpanded || !canDecreaseSpeed}
                  onPress={() => stepPlaybackRate(-1)}
                  style={{
                    width: SPEED_SIDE_BUTTON_WIDTH,
                    height: 40,
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Minus
                    size={15}
                    color={
                      canDecreaseSpeed ? "#ffffff" : "rgba(255,255,255,0.45)"
                    }
                  />
                </TouchableOpacity>
              </Animated.View>

              <TouchableOpacity
                accessibilityRole="button"
                accessibilityState={{ expanded: isSpeedExpanded }}
                onPress={() => setIsSpeedExpanded((current) => !current)}
                className="h-full flex-1 flex-row items-center justify-center gap-2"
              >
                <Gauge
                  size={15}
                  color={isSpeedExpanded ? "#ffffff" : "#6b7280"}
                />
                <Text
                  className={`font-mono text-xs font-bold ${
                    isSpeedExpanded ? "text-white" : "text-text-primary"
                  }`}
                >
                  {playbackRateLabel}
                </Text>
              </TouchableOpacity>

              <Animated.View
                style={{ width: speedSideWidth, opacity: speedSideOpacity }}
              >
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel="Increase playback speed"
                  accessibilityState={{ disabled: !canIncreaseSpeed }}
                  disabled={!isSpeedExpanded || !canIncreaseSpeed}
                  onPress={() => stepPlaybackRate(1)}
                  style={{
                    width: SPEED_SIDE_BUTTON_WIDTH,
                    height: 40,
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Plus
                    size={15}
                    color={
                      canIncreaseSpeed ? "#ffffff" : "rgba(255,255,255,0.45)"
                    }
                  />
                </TouchableOpacity>
              </Animated.View>
            </Animated.View>

            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={
                liveCaptionsOpen ? "Turn off Live CC" : "Live CC"
              }
              accessibilityState={{
                selected: liveCaptionsOpen,
                disabled: liveCaptionButtonUnavailable,
                busy: liveCaptions.status === "connecting",
              }}
              onPress={() => {
                void handleToggleLiveCaptions();
              }}
              className="h-10 rounded-full border px-3 flex-row items-center justify-center gap-1"
              style={
                liveCaptionsOpen ? STYLE_TINT_PRIMARY : STYLE_PLAYER_SPEED_OPTION
              }
            >
              {liveCaptions.status === "connecting" ? (
                <ActivityIndicator size="small" color="#1b1f24" />
              ) : (
                <LiveCaptionGlyph active={liveCaptionsOpen} />
              )}
              <Text
                className={`font-mono text-xs font-bold ${
                    liveCaptionsOpen ? "text-text-primary" : "text-text-muted"
                }`}
              >
                {liveCaptionButtonLabel}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              accessibilityRole="button"
              accessibilityState={{ selected: isFavorite, busy: favoriteLoading }}
              disabled={favoriteLoading}
              onPress={() => {
                void handleToggleFavorite();
              }}
              className="h-10 rounded-full border px-4 flex-row items-center justify-center gap-2"
              style={isFavorite ? STYLE_TINT_DANGER : STYLE_PLAYER_SPEED_OPTION}
            >
              {favoriteLoading ? (
                <ActivityIndicator
                  size="small"
                  color={isFavorite ? "#dc2626" : "#6b7280"}
                />
              ) : (
                <Heart
                  size={15}
                  color={isFavorite ? "#dc2626" : "#6b7280"}
                  fill={isFavorite ? "#dc2626" : "none"}
                />
              )}
            </TouchableOpacity>

            <TouchableOpacity
              accessibilityRole="button"
              onPress={() => {
                void handleAddToPlaylist();
              }}
              className="h-10 rounded-full border px-4 flex-row items-center justify-center gap-2"
              style={STYLE_TINT_PRIMARY}
            >
              <ListPlus size={16} color="#1b1f24" />
            </TouchableOpacity>

            <TouchableOpacity
              accessibilityRole="button"
              accessibilityState={{ busy: !!activeDownload }}
              onPress={handleDownload}
              className="h-10 rounded-full border px-4 flex-row items-center justify-center gap-2"
              style={download ? STYLE_TINT_PRIMARY : STYLE_PLAYER_SPEED_OPTION}
            >
              {download ? (
                <CheckCircle color="#1b1f24" size={18} />
              ) : activeDownload ? (
                <ActivityIndicator size="small" color="#1b1f24" />
              ) : (
                <Download color="#6b7280" size={18} />
              )}
            </TouchableOpacity>
          </View>
        </View>

        {/* Progress */}
        <View className="w-full mb-8">
          <PodcastSeekBar
            positionMillis={position}
            durationMillis={duration}
            onSeek={seek}
          />
          <View className="flex-row justify-between">
            <Text className="text-text-muted text-xs font-mono">
              {formatDuration(position / 60000)}
            </Text>
            <Text className="text-text-muted text-xs font-mono">
              {formatDuration((duration - position) / 60000)}
            </Text>
          </View>
        </View>

        {/* Controls */}
        <View className="flex-row items-center justify-between w-full px-4">
          <TouchableOpacity onPress={() => seek(position - 15000)}>
            <SkipBack color="#1b1f24" size={32} />
          </TouchableOpacity>

          <TouchableOpacity
            onPress={togglePlay}
            className="w-20 h-20 rounded-full items-center justify-center"
            style={STYLE_PLAYER_PRIMARY_BUTTON}
          >
            {isBuffering ? (
              <ActivityIndicator color={PLAYER_ICON_COLOR} />
            ) : isPlaying ? (
              <Pause
                color={PLAYER_ICON_COLOR}
                size={32}
                fill={PLAYER_ICON_COLOR}
              />
            ) : (
              <Play
                color={PLAYER_ICON_COLOR}
                size={32}
                fill={PLAYER_ICON_COLOR}
                className="ml-1"
              />
            )}
          </TouchableOpacity>

          <TouchableOpacity onPress={() => seek(position + 30000)}>
            <SkipForward color="#1b1f24" size={32} />
          </TouchableOpacity>
        </View>
      </View>

      <PodcastPlaylistModal
        visible={playlistModalOpen}
        episodeId={id}
        playlists={playlists}
        isSaving={playlistSaving}
        feedbackMessage={playlistFeedback}
        feedbackTone={playlistFeedbackTone}
        onClose={handleClosePlaylistModal}
        onCreatePlaylist={handleCreatePlaylistFromModal}
        onSelectPlaylist={handleSelectPlaylist}
      />
    </SafeAreaView>
  );
}
