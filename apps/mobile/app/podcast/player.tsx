import {
  View,
  Text,
  TouchableOpacity,
  ActivityIndicator,
  StyleSheet,
  ScrollView,
  useWindowDimensions,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { showNativeAlert } from "../../src/components/ui/nativeDialog";
import { showNativeNotice } from "../../src/components/ui/nativeNotice";
import { getMobileActionFailureFeedback } from "../../src/utils/mobileActionFailure";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import {
  podcastApi,
  type PodcastCurrentListItem,
  type PodcastCurrentListResponse,
  type PodcastEpisode,
} from "@lumoralingo/api";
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
  SkipBack,
  SkipForward,
  Gauge,
  Heart,
  ListMusic,
  Download,
  CircleCheck,
  ListPlus,
  Minus,
  Plus,
} from "lucide-react-native";
import {
  formatPodcastSkipSeconds,
  getPodcastSkipStepsForPlaybackRate,
  useFavoriteEpisodeIds,
  usePodcastMutations,
} from "@lumoralingo/shared";
import type { ActivityContributionV1 } from "@lumoralingo/shared/current-activity";
import {
  usePodcastStore,
  selectCurrentEpisode,
  useDownloadStore,
  useSettingsStore,
} from "@lumoralingo/store";
import { audioService } from "../../src/services/AudioService";
import { downloadService } from "../../src/services/DownloadService";
import {
  shouldRefreshEpisodeMetadata,
  withFeedImageFallback,
} from "../../src/features/podcast/episodeMetadata";
import { usePodcastStyles } from "../../src/components/podcast/podcastStyles";
import {
  getPodcastPlayerCollapseFallback,
  mobileRoutes,
} from "../../src/navigation/routes";
import {
  getPodcastDownloadActionPresentation,
  getPodcastLiveCaptionButtonText,
  shouldCollapsePodcastAdjustmentOnPlayToggle,
  type PodcastPlayerAdjustmentMode,
} from "../../src/features/podcast/playerControls";
import { PodcastPlayerAdjustmentModal } from "../../src/features/podcast/PodcastPlayerAdjustmentModal";
import {
  getPodcastPlayerVisibleProgressSnapshot,
  PodcastPlayerPlayButton,
  PodcastPlayerProgress,
  PodcastPlayerStatus,
  type PodcastPlayerToggleIntent,
} from "../../src/features/podcast/PodcastPlayerPlaybackSurface";
import {
  PodcastCurrentListModal,
  playPodcastCurrentListItem,
} from "../../src/features/podcast/PodcastCurrentListModal";
import { PodcastPlaylistModal } from "../../src/features/podcast/PodcastPlaylistModal";
import { useActiveMobilePersistenceScopeKey } from "../../src/lib/useActiveMobilePersistenceScopeKey";
import {
  getScopedPodcastActiveDownload,
  getScopedPodcastDownload,
} from "../../src/features/podcast/downloadScope";
import {
  resolvePodcastPlayerArtworkUrls,
  resolvePodcastPlayerDisplayEpisode,
} from "../../src/features/podcast/playerDisplayEpisode";
import { PodcastArtworkImage } from "../../src/features/podcast/PodcastArtworkImage";
import { resolvePodcastPlayerRouteSyncAction } from "../../src/features/podcast/playerRouteSync";
import { resolveTranscriptStatus } from "../../src/components/podcast/transcriptStatus";
import { getPodcastTranscriptAction } from "../../src/features/podcast/transcriptionAction";
import { PodcastTranscriptActionButton } from "../../src/features/podcast/PodcastTranscriptActionButton";
import { getPodcastPlayerArtworkSize } from "../../src/features/podcast/playerLayout";
import {
  createInitialMobileLiveCaptionState,
  getMobileLiveCaptionDisplay,
  reduceMobileLiveCaptionState,
  type MobileLiveCaptionState,
} from "../../src/features/podcast/liveCaptions";
import {
  MobileLiveCaptionController,
  getMobileLiveCaptionAvailability,
} from "../../src/features/podcast/mobileLiveCaptionController";
import { usePodcastIntensiveListeningAction } from "../../src/features/podcast/usePodcastIntensiveListeningAction";
import { rgbaToken } from "../../src/styles/tokens";
import {
  addEpisodeToPlaylist,
  createPlaylistWithEpisode,
  getPlaylists,
  type PodcastPlaylist,
} from "../../src/utils/podcastPlaylists";
import { useFocusedActivitySource } from "../../src/currentActivity/useFocusedActivitySource";
import {
  clearMobilePodcastLiveCaptionMetadata,
  setMobilePodcastActivityMetadata,
} from "../../src/currentActivity/mobilePodcastActivityMetadata";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../src/theme/mobileThemeContext";
import { createThemedStyles } from "../../src/theme/mobileTheme";

const SPEED_MIN = 0.5;
const SPEED_MAX = 2;
const SPEED_STEP = 0.1;
const CAPTION_LOOKAHEAD_MIN = -3;
const CAPTION_LOOKAHEAD_MAX = 8;
const CAPTION_LOOKAHEAD_STEP = 0.5;
const CAPTION_LOOKAHEAD_DEFAULT = 4;

type AdjustmentMode = PodcastPlayerAdjustmentMode;

const normalizePlaybackRate = (rate: number) =>
  Math.max(SPEED_MIN, Math.min(SPEED_MAX, Math.round(rate * 100) / 100));

const formatPlaybackRateLabel = (rate: number) => {
  const normalizedRate = normalizePlaybackRate(rate);
  const fractionDigits = Number.isInteger(normalizedRate * 10) ? 1 : 2;
  return `${normalizedRate.toFixed(fractionDigits)}x`;
};

const normalizeCaptionLookahead = (seconds: number) => {
  if (!Number.isFinite(seconds)) return CAPTION_LOOKAHEAD_DEFAULT;
  const snapped =
    Math.round(seconds / CAPTION_LOOKAHEAD_STEP) * CAPTION_LOOKAHEAD_STEP;
  return Math.max(
    CAPTION_LOOKAHEAD_MIN,
    Math.min(CAPTION_LOOKAHEAD_MAX, Math.round(snapped * 10) / 10),
  );
};

const formatCaptionLookaheadLabel = (seconds: number) => {
  const normalizedSeconds = normalizeCaptionLookahead(seconds);
  const formatted = Number.isInteger(normalizedSeconds)
    ? normalizedSeconds.toFixed(0)
    : normalizedSeconds.toFixed(1);
  if (normalizedSeconds > 0) return `+${formatted}s`;
  return `${formatted}s`;
};

function ArtworkTitleStage({ episode }: { episode: PodcastEpisode }) {
  const { STYLE_BORDER_DEFAULT } = usePodcastStyles();
  const { width: viewportWidth, height: viewportHeight } =
    useWindowDimensions();
  const artworkSize = getPodcastPlayerArtworkSize({
    width: viewportWidth,
    height: viewportHeight,
  });
  const artworkUrls = resolvePodcastPlayerArtworkUrls(episode);

  return (
    <>
      <View
        className="rounded-2xl bg-surface-card border border-border-default shadow-xl mb-8 overflow-hidden"
        style={[
          STYLE_BORDER_DEFAULT,
          { width: artworkSize, height: artworkSize },
        ]}
      >
        <PodcastArtworkImage
          uris={artworkUrls}
          className="w-full h-full"
          fallbackIconSize={44}
        />
      </View>

      <View className="w-full mb-8">
        <Text
          className="text-text-primary text-2xl font-bold font-serif text-center mb-2"
          numberOfLines={3}
        >
          {episode.title}
        </Text>
        <Text
          className="text-text-secondary text-sm text-center"
          numberOfLines={1}
        >
          Podcast Episode
        </Text>
      </View>
    </>
  );
}

function LiveCaptionGlyph({
  active,
  color: colorOverride,
}: {
  active: boolean;
  color?: string;
}) {
  const { colors } = useMobileTheme();
  const color =
    colorOverride || (active ? colors.text.primary : colors.text.muted);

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
  const { STYLE_BORDER_DEFAULT } = usePodcastStyles();
  const themedStyles = useThemedStyles(styles);
  const { contextSegments, currentCaption } =
    getMobileLiveCaptionDisplay(liveCaptions);

  return (
    <View
      className="mb-4 w-full flex-1 min-h-[320px] rounded-3xl border px-5 pt-2 pb-4"
      style={[STYLE_BORDER_DEFAULT, themedStyles.liveCaptionStage]}
    >
      <Text
        className="mb-4 text-center text-[10px] font-bold uppercase tracking-widest"
        style={themedStyles.liveCaptionStatusText}
      >
        Live captions · {liveCaptions.status}
      </Text>
      <View
        className="flex-1 justify-end"
        style={themedStyles.liveCaptionViewport}
      >
        {contextSegments.map((segment, index) => (
          <Text
            key={`${segment}-${index}`}
            className="mb-2 text-center text-sm leading-5"
            style={themedStyles.liveCaptionContextText}
          >
            {segment}
          </Text>
        ))}
        <Text
          className="text-center text-[22px] font-bold leading-8"
          style={themedStyles.liveCaptionCurrentText}
        >
          {currentCaption}
        </Text>
      </View>
      <Text
        className="mt-5 text-center text-xs"
        style={themedStyles.liveCaptionEpisodeText}
        numberOfLines={1}
      >
        {episodeTitle}
      </Text>
    </View>
  );
}

export default function PodcastPlayerScreen() {
  const { STYLE_PLAYER_SPEED_OPTION, STYLE_TINT_PRIMARY } = usePodcastStyles();
  const { colors, surfaces } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const { episodeId, resume, returnTo, sourceType, sourceId, sourceName } =
    useLocalSearchParams<{
      episodeId: string;
      resume?: string;
      returnTo?: string;
      sourceType?: string;
      sourceId?: string;
      sourceName?: string;
    }>();
  const router = useRouter();
  const parsedEpisodeId = Number.parseInt(
    typeof episodeId === "string" ? episodeId : "",
    10,
  );
  const isInvalidEpisodeId = !Number.isFinite(parsedEpisodeId);
  const id = isInvalidEpisodeId ? 0 : parsedEpisodeId;
  const collapseTarget = getPodcastPlayerCollapseFallback(returnTo);
  const [activeAdjustment, setActiveAdjustment] =
    useState<AdjustmentMode>(null);
  const [favoriteLoading, setFavoriteLoading] = useState(false);
  const [favoriteOverride, setFavoriteOverride] = useState<boolean | null>(
    null,
  );
  const [playlistModalOpen, setPlaylistModalOpen] = useState(false);
  const [currentListModalOpen, setCurrentListModalOpen] = useState(false);
  const [playlistSaving, setPlaylistSaving] = useState(false);
  const [playlistFeedback, setPlaylistFeedback] = useState<string | null>(null);
  const [playlistFeedbackTone, setPlaylistFeedbackTone] = useState<
    "error" | "info"
  >("info");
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
  const routeSyncRef = useRef({
    hasInitializedRoute: false,
    routeEpisodeId: id,
  });
  const liveCaptionReanchorTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const liveCaptionControllerGenerationRef = useRef(0);
  const liveCaptionReanchorGenerationRef = useRef(0);
  const liveCaptionControllerRef = useRef<MobileLiveCaptionController | null>(
    null,
  );
  const scopeKey = useActiveMobilePersistenceScopeKey();
  const podcastQueryOptions = useMemo(
    () => ({ scopeKey, enabled: Boolean(scopeKey) }),
    [scopeKey],
  );
  const routePlaybackContext = useMemo(() => {
    const normalizedSourceType =
      typeof sourceType === "string" ? sourceType.toLowerCase() : "";
    if (normalizedSourceType === "playlist" && typeof sourceId === "string") {
      return {
        mode: "playlist" as const,
        playlistId: sourceId,
        playlistName: typeof sourceName === "string" ? sourceName : undefined,
        sourceName: typeof sourceName === "string" ? sourceName : undefined,
        entryPoint: "playlist",
      };
    }
    if (normalizedSourceType === "channel" && typeof sourceId === "string") {
      const feedId = Number(sourceId);
      if (Number.isFinite(feedId) && feedId > 0) {
        return {
          mode: "channel" as const,
          feedId,
          feedTitle: typeof sourceName === "string" ? sourceName : undefined,
          sourceName: typeof sourceName === "string" ? sourceName : undefined,
          entryPoint: "channel",
        };
      }
    }
    if (
      normalizedSourceType === "favorites" ||
      normalizedSourceType === "downloads" ||
      normalizedSourceType === "library" ||
      normalizedSourceType === "search"
    ) {
      return {
        mode: "single" as const,
        sourceName:
          typeof sourceName === "string"
            ? sourceName
            : normalizedSourceType.charAt(0).toUpperCase() +
              normalizedSourceType.slice(1),
        entryPoint: normalizedSourceType,
      };
    }
    return undefined;
  }, [sourceId, sourceName, sourceType]);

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
    enabled: !isInvalidEpisodeId,
  });

  // Global State
  const currentEpisode = usePodcastStore(selectCurrentEpisode);
  const playbackRate = usePodcastStore((state) => state.playbackRate);
  const captionLookaheadSeconds = useSettingsStore((state) =>
    normalizeCaptionLookahead(
      state.podcastLiveCaptionLookaheadSeconds ?? CAPTION_LOOKAHEAD_DEFAULT,
    ),
  );
  const setCaptionLookaheadSeconds = useSettingsStore(
    (state) => state.setPodcastLiveCaptionLookaheadSeconds,
  );
  const { addFavorite, removeFavorite } =
    usePodcastMutations(podcastQueryOptions);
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
      freshEpisodeRequestInFlight:
        Boolean(downloadedEpisode) &&
        (isLoading || isEpisodeFetching) &&
        !isEpisodeError,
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
  const episodePositionMillis =
    Number(displayEpisode?.position_seconds ?? 0) * 1000;
  const episodeDurationMillis =
    Number(displayEpisode?.duration_seconds ?? 0) * 1000;
  const episodeIsFinished = Boolean(displayEpisode?.is_finished);
  const liveCaptionAudioUri =
    download?.localPath ?? displayEpisode?.audio_url ?? null;

  useEffect(() => {
    if (!scopeKey || !download || !displayEpisode || displayEpisode.id !== id) {
      return;
    }

    const episodeWithArtwork = withFeedImageFallback(displayEpisode);
    const imageUrl = episodeWithArtwork.image_url?.trim();
    const currentImageUrl = download.episode.image_url?.trim();
    if (!imageUrl || imageUrl === currentImageUrl) {
      return;
    }

    useDownloadStore
      .getState()
      .updateDownloadEpisode(id, { image_url: imageUrl }, scopeKey);
  }, [
    displayEpisode,
    download?.episode.id,
    download?.episode.image_url,
    id,
    scopeKey,
  ]);

  // Initialize Audio if needed
  useEffect(() => {
    const routeChanged = routeSyncRef.current.routeEpisodeId !== id;
    if (routeChanged) {
      routeSyncRef.current = {
        hasInitializedRoute: false,
        routeEpisodeId: id,
      };
    }

    const action = resolvePodcastPlayerRouteSyncAction({
      currentEpisodeId: currentEpisode?.id,
      displayEpisodeId: displayEpisode?.id,
      hasInitializedRoute: routeSyncRef.current.hasInitializedRoute,
      routeChanged,
      routeEpisodeId: id,
    });

    if (action === "wait" || !displayEpisode) return;

    if (action === "replace-route-with-current" && currentEpisode?.id) {
      router.replace(
        mobileRoutes.podcastPlayer(currentEpisode.id, returnTo) as never,
      );
      return;
    }

    if (action === "start-route-episode") {
      routeSyncRef.current.hasInitializedRoute = true;
      audioService.playEpisode(
        displayEpisode,
        undefined,
        "normal",
        routePlaybackContext,
      );
      return;
    }

    routeSyncRef.current.hasInitializedRoute = true;

    if (shouldRefreshEpisodeMetadata(currentEpisode, displayEpisode)) {
      const episodeWithArtwork = withFeedImageFallback(displayEpisode);
      usePodcastStore.getState().setEpisode(episodeWithArtwork);
      audioService.updateEpisodeMetadata(episodeWithArtwork);
    }
  }, [
    currentEpisode,
    displayEpisode,
    id,
    returnTo,
    routePlaybackContext,
    router,
  ]);

  useEffect(() => {
    setFavoriteOverride(null);
  }, [favoriteIdSet, id]);

  useEffect(() => {
    setTranscriptStatusOverride(null);
    setIsTranscriptionStarting(false);
    activeEpisodeIdRef.current = id;
    liveCaptionControllerGenerationRef.current += 1;
    liveCaptionReanchorGenerationRef.current += 1;
    if (liveCaptionReanchorTimerRef.current) {
      clearTimeout(liveCaptionReanchorTimerRef.current);
      liveCaptionReanchorTimerRef.current = null;
    }
    const controller = liveCaptionControllerRef.current;
    liveCaptionControllerRef.current = null;
    void controller?.dispose();
    liveCaptionDispatch({ type: "clear" });
  }, [id]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      liveCaptionControllerGenerationRef.current += 1;
      liveCaptionReanchorGenerationRef.current += 1;
      if (liveCaptionReanchorTimerRef.current) {
        clearTimeout(liveCaptionReanchorTimerRef.current);
        liveCaptionReanchorTimerRef.current = null;
      }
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
  const collapseAdjustmentControl = useCallback(() => {
    setActiveAdjustment(null);
  }, []);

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
  const activityCaptionStatus =
    liveCaptions.status === "unavailable" ? "error" : liveCaptions.status;
  const activityPlaybackSource = useMemo(
    () =>
      routePlaybackContext ??
      (download
        ? {
            mode: "single" as const,
            sourceName: "Downloads",
            entryPoint: "downloads",
          }
        : {
            mode: "single" as const,
            sourceName: "Podcast player",
            entryPoint: "player",
          }),
    [download, routePlaybackContext],
  );
  const foregroundActivityContribution = useMemo<ActivityContributionV1 | null>(
    () =>
      displayEpisode
        ? {
            id: "mobile:podcast-player",
            platform: "mobile",
            domain: "podcast",
            activity: download
              ? "browsing_downloads"
              : "viewing_podcast_player",
            title: download ? "Downloads" : "Podcast player",
            priority: 50,
            updatedAt: new Date().toISOString(),
            resource: {
              type: "podcast_episode",
              id: String(displayEpisode.id),
              title: displayEpisode.title,
              sourceTitle: displayEpisode.feed_title,
            },
            state: {
              type: "generic",
              kind: "podcast_player",
              data: {
                sourceMode: activityPlaybackSource.mode,
                entryPoint: activityPlaybackSource.entryPoint,
                offline: Boolean(download),
                liveCaptionStatus: activityCaptionStatus,
                activeAdjustment: activeAdjustment ?? undefined,
              },
            },
          }
        : null,
    [
      activeAdjustment,
      activityCaptionStatus,
      activityPlaybackSource.entryPoint,
      activityPlaybackSource.mode,
      displayEpisode,
      download,
    ],
  );

  useFocusedActivitySource(
    "mobile:podcast-player",
    foregroundActivityContribution
      ? {
          contribution: foregroundActivityContribution,
          role: "primary",
          attention: "focused",
          signature: JSON.stringify(foregroundActivityContribution.state),
        }
      : null,
  );

  useEffect(() => {
    setMobilePodcastActivityMetadata({
      currentFeed: displayEpisode?.feed_title
        ? {
            id:
              routePlaybackContext?.mode === "channel"
                ? routePlaybackContext.feedId
                : undefined,
            title: displayEpisode.feed_title,
          }
        : undefined,
      playbackSource: activityPlaybackSource,
      liveCaptions: {
        enabled:
          liveCaptions.status === "listening" ||
          liveCaptions.status === "paused",
        status: activityCaptionStatus,
        source: "realtime",
        partialText: liveCaptions.partialText,
        recentSegments: liveCaptions.recentSegments,
      },
    });
  }, [
    activityCaptionStatus,
    activityPlaybackSource,
    displayEpisode?.feed_title,
    liveCaptions.partialText,
    liveCaptions.recentSegments,
    liveCaptions.status,
    routePlaybackContext,
  ]);

  useEffect(() => () => {
    clearMobilePodcastLiveCaptionMetadata();
  });

  const cancelPendingLiveCaptionReanchor = useCallback(() => {
    liveCaptionReanchorGenerationRef.current += 1;
    if (liveCaptionReanchorTimerRef.current) {
      clearTimeout(liveCaptionReanchorTimerRef.current);
      liveCaptionReanchorTimerRef.current = null;
    }
  }, []);

  const stopMobileLiveCaptions = useCallback(async () => {
    const controller = liveCaptionControllerRef.current;
    liveCaptionControllerGenerationRef.current += 1;
    liveCaptionControllerRef.current = null;
    if (controller) {
      await controller.stop();
    }
    liveCaptionDispatch({ type: "clear" });
  }, []);

  const startMobileLiveCaptions = useCallback(
    async (lookaheadSeconds?: number) => {
      const effectiveLookaheadSeconds = normalizeCaptionLookahead(
        lookaheadSeconds ?? captionLookaheadSeconds,
      );
      const controllerGeneration =
        liveCaptionControllerGenerationRef.current + 1;
      liveCaptionControllerGenerationRef.current = controllerGeneration;
      let controller!: MobileLiveCaptionController;
      const isCurrentLiveCaptionController = () =>
        liveCaptionControllerGenerationRef.current === controllerGeneration &&
        liveCaptionControllerRef.current === controller &&
        isActivePlayerRequest(id);

      controller = new MobileLiveCaptionController({
        canStartLiveCaptions: () =>
          liveCaptionAvailability.canStartLiveCaptions,
        unavailableMessage: liveCaptionAvailability.unavailableMessage,
        startAudioSampleStream: (listener) =>
          audioService.startLiveCaptionSampleStream(
            listener,
            liveCaptionAudioUri,
            effectiveLookaheadSeconds,
          ),
        onStatus: (status) => {
          if (!isCurrentLiveCaptionController()) return;
          liveCaptionDispatch({ type: "status", status });
        },
        onPartial: (text) => {
          if (!isCurrentLiveCaptionController()) return;
          liveCaptionDispatch({ type: "partial", text });
        },
        onDone: (text) => {
          if (!isCurrentLiveCaptionController()) return;
          liveCaptionDispatch({ type: "done", text: text || "" });
        },
        onError: (message) => {
          if (!isCurrentLiveCaptionController()) return;
          const feedback = getMobileActionFailureFeedback(
            new Error(message),
            {
              title: "Live captions stopped",
              message: "Live captions stopped unexpectedly. Try again.",
            },
            { operation: "podcast.live_captions.stream" },
          );
          liveCaptionDispatch({ type: "error", message: feedback.message });
          liveCaptionControllerGenerationRef.current += 1;
          liveCaptionControllerRef.current = null;
          void controller.dispose();
          void showNativeAlert(feedback);
        },
        onUnavailable: (message) => {
          if (!isCurrentLiveCaptionController()) return;
          liveCaptionDispatch({ type: "unavailable", message });
        },
        onClearPartial: () => {
          if (!isCurrentLiveCaptionController()) return;
          liveCaptionDispatch({ type: "clear-partial" });
        },
      });

      liveCaptionControllerRef.current = controller;
      try {
        await controller.start();
      } catch (error) {
        if (isCurrentLiveCaptionController()) {
          liveCaptionControllerGenerationRef.current += 1;
          liveCaptionControllerRef.current = null;
          setActiveAdjustment(null);
          const feedback = getMobileActionFailureFeedback(
            error,
            {
              title: "Live captions not started",
              message: "We couldn't start live captions. Try again later.",
            },
            { operation: "podcast.live_captions.start" },
          );
          liveCaptionDispatch({ type: "error", message: feedback.message });
          void showNativeAlert(feedback);
        }
      }
    },
    [
      id,
      isActivePlayerRequest,
      liveCaptionAvailability.canStartLiveCaptions,
      liveCaptionAvailability.unavailableMessage,
      liveCaptionAudioUri,
      captionLookaheadSeconds,
    ],
  );

  const hardReanchorMobileLiveCaptions = useCallback(
    async (lookaheadSeconds: number, generation: number) => {
      if (!isActivePlayerRequest(id)) return;

      const controller = liveCaptionControllerRef.current;
      liveCaptionControllerRef.current = null;
      if (controller) {
        await controller.dispose();
      }

      if (
        generation !== liveCaptionReanchorGenerationRef.current ||
        !isActivePlayerRequest(id)
      ) {
        return;
      }

      liveCaptionDispatch({ type: "clear" });
      await startMobileLiveCaptions(lookaheadSeconds);
    },
    [id, isActivePlayerRequest, startMobileLiveCaptions],
  );

  const scheduleLiveCaptionReanchor = useCallback(
    (lookaheadSeconds: number) => {
      if (!liveCaptionControllerRef.current && !liveCaptionsOpen) {
        return;
      }

      const generation = liveCaptionReanchorGenerationRef.current + 1;
      liveCaptionReanchorGenerationRef.current = generation;
      if (liveCaptionReanchorTimerRef.current) {
        clearTimeout(liveCaptionReanchorTimerRef.current);
      }
      liveCaptionReanchorTimerRef.current = setTimeout(() => {
        liveCaptionReanchorTimerRef.current = null;
        if (generation !== liveCaptionReanchorGenerationRef.current) {
          return;
        }
        void hardReanchorMobileLiveCaptions(lookaheadSeconds, generation);
      }, 220);
    },
    [hardReanchorMobileLiveCaptions, liveCaptionsOpen],
  );

  const handleToggleLiveCaptions = useCallback(async () => {
    if (liveCaptionsOpen || liveCaptionControllerRef.current) {
      if (activeAdjustment !== "caption-offset") {
        setActiveAdjustment("caption-offset");
        return;
      }
      collapseAdjustmentControl();
      cancelPendingLiveCaptionReanchor();
      await stopMobileLiveCaptions();
      return;
    }

    if (!liveCaptionAvailability.canStartLiveCaptions) {
      const message =
        liveCaptionAvailability.unavailableMessage ||
        "Live captions are unavailable on this device.";
      liveCaptionDispatch({ type: "unavailable", message });
      showNativeNotice({ title: "Live CC", message, tone: "warning" });
      return;
    }

    cancelPendingLiveCaptionReanchor();
    setActiveAdjustment("caption-offset");
    await startMobileLiveCaptions();
  }, [
    activeAdjustment,
    cancelPendingLiveCaptionReanchor,
    collapseAdjustmentControl,
    liveCaptionAvailability.canStartLiveCaptions,
    liveCaptionAvailability.unavailableMessage,
    liveCaptionsOpen,
    startMobileLiveCaptions,
    stopMobileLiveCaptions,
  ]);

  const handlePlaybackToggle = useCallback(
    (intent: PodcastPlayerToggleIntent) => {
      if (
        shouldCollapsePodcastAdjustmentOnPlayToggle({
          activeAdjustment,
          liveCaptionsOpen,
        })
      ) {
        collapseAdjustmentControl();
      }

      if (intent === "pause") {
        liveCaptionControllerRef.current?.pause();
        void audioService.pause();
        return;
      }

      liveCaptionControllerRef.current?.resume();
      void audioService.resume();
    },
    [activeAdjustment, collapseAdjustmentControl, liveCaptionsOpen],
  );

  const seek = useCallback(
    async (millis: number) => {
      collapseAdjustmentControl();
      await audioService.seek(millis);
      liveCaptionControllerRef.current?.seek(millis / 1000);
    },
    [collapseAdjustmentControl],
  );

  const seekBy = useCallback(
    (deltaMillis: number) => {
      const progress = getPodcastPlayerVisibleProgressSnapshot({
        episodeId: id,
        episodePositionMillis,
        episodeDurationMillis,
        episodeIsFinished,
      });
      void seek(progress.positionMillis + deltaMillis);
    },
    [episodeDurationMillis, episodeIsFinished, episodePositionMillis, id, seek],
  );

  const setPlaybackRate = (rate: number) => {
    liveCaptionControllerRef.current?.setPlaybackRate(rate);
    void audioService.setRate(rate);
  };

  const currentPlaybackRate = normalizePlaybackRate(playbackRate);
  const playbackRateLabel = formatPlaybackRateLabel(currentPlaybackRate);
  const {
    backwardSeconds: skipBackSeconds,
    forwardSeconds: skipForwardSeconds,
  } = getPodcastSkipStepsForPlaybackRate(currentPlaybackRate);
  const skipBackAccessibilityLabel = `Back ${formatPodcastSkipSeconds(skipBackSeconds)} seconds`;
  const skipForwardAccessibilityLabel = `Forward ${formatPodcastSkipSeconds(skipForwardSeconds)} seconds`;
  const canDecreaseSpeed = currentPlaybackRate > SPEED_MIN + 0.001;
  const canIncreaseSpeed = currentPlaybackRate < SPEED_MAX - 0.001;
  const captionLookaheadLabel = formatCaptionLookaheadLabel(
    captionLookaheadSeconds,
  );
  const canDecreaseCaptionLookahead =
    captionLookaheadSeconds > CAPTION_LOOKAHEAD_MIN + 0.001;
  const canIncreaseCaptionLookahead =
    captionLookaheadSeconds < CAPTION_LOOKAHEAD_MAX - 0.001;

  const stepPlaybackRate = (direction: -1 | 1) => {
    const nextStep =
      direction === 1
        ? Math.ceil((currentPlaybackRate + 0.001) / SPEED_STEP) * SPEED_STEP
        : Math.floor((currentPlaybackRate - 0.001) / SPEED_STEP) * SPEED_STEP;
    const nextRate = normalizePlaybackRate(nextStep);
    if (Math.abs(nextRate - currentPlaybackRate) < 0.001) {
      return;
    }
    setPlaybackRate(nextRate);
  };

  const stepCaptionLookahead = (direction: -1 | 1) => {
    const nextLookahead = normalizeCaptionLookahead(
      captionLookaheadSeconds + direction * CAPTION_LOOKAHEAD_STEP,
    );
    if (Math.abs(nextLookahead - captionLookaheadSeconds) < 0.001) {
      return;
    }
    setCaptionLookaheadSeconds(nextLookahead);
    scheduleLiveCaptionReanchor(nextLookahead);
  };

  const handleStopLiveCaptionsFromModal = () => {
    collapseAdjustmentControl();
    cancelPendingLiveCaptionReanchor();
    void stopMobileLiveCaptions();
  };

  const handleAddToPlaylist = async () => {
    collapseAdjustmentControl();
    setPlaylistFeedback(null);
    setPlaylists(await getPlaylists());
    setPlaylistModalOpen(true);
  };

  const handleClosePlaylistModal = () => {
    setPlaylistFeedback(null);
    setPlaylistModalOpen(false);
  };

  const handleSelectCurrentListItem = async (
    item: PodcastCurrentListItem,
    list: PodcastCurrentListResponse,
  ) => {
    collapseAdjustmentControl();
    if (item.episode.id === currentEpisode?.id) return;
    await playPodcastCurrentListItem(audioService, item, list);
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

      await addEpisodeToPlaylist(playlistId, id, {
        title: displayEpisode?.title,
        feed_title: displayEpisode?.feed_title,
      });
      setPlaylists(await getPlaylists());
      setPlaylistFeedback(null);
    } catch (error) {
      setPlaylistFeedbackTone("error");
      setPlaylistFeedback(
        getMobileActionFailureFeedback(
          error,
          {
            title: "Episode not added",
            message: "We couldn't add this episode to the playlist. Try again.",
          },
          { operation: "podcast.playlist.episode_add" },
        ).message,
      );
    } finally {
      setPlaylistSaving(false);
    }
  };

  const handleCreatePlaylistFromModal = async (name: string) => {
    if (playlistSaving) return;

    try {
      setPlaylistSaving(true);
      await createPlaylistWithEpisode(name, id);
      setPlaylists(await getPlaylists());
      setPlaylistFeedback(null);
    } catch (error) {
      setPlaylistFeedbackTone("error");
      setPlaylistFeedback(
        getMobileActionFailureFeedback(
          error,
          {
            title: "Playlist not created",
            message: "The playlist wasn't created. Try again.",
          },
          { operation: "podcast.playlist.create_with_episode" },
        ).message,
      );
    } finally {
      setPlaylistSaving(false);
    }
  };

  const isFavorite = favoriteOverride ?? favoriteIdSet.has(id);

  const handleToggleFavorite = async () => {
    const nextFavorite = !isFavorite;

    try {
      collapseAdjustmentControl();
      setFavoriteLoading(true);
      setFavoriteOverride(nextFavorite);
      const activityTarget = {
        title: displayEpisode?.title,
        feedTitle: displayEpisode?.feed_title,
      };
      if (nextFavorite) {
        await addFavorite(id, activityTarget);
      } else {
        await removeFavorite(id, activityTarget);
      }
    } catch (error) {
      setFavoriteOverride(!nextFavorite);
      void showNativeAlert(
        getMobileActionFailureFeedback(
          error,
          {
            title: "Favorite not updated",
            message: nextFavorite
              ? "We couldn't add this episode to favorites. Try again."
              : "We couldn't remove this episode from favorites. Try again.",
          },
          { operation: "podcast.favorite.update" },
        ),
      );
    } finally {
      setFavoriteLoading(false);
    }
  };

  const handleDownload = () => {
    collapseAdjustmentControl();
    if (download) {
      downloadService.deleteDownload(id);
    } else if (displayEpisode) {
      downloadService.downloadEpisode(displayEpisode);
    }
  };

  const handleTranscriptAction = async () => {
    collapseAdjustmentControl();
    if (!displayEpisode) return;
    await openIntensiveListening(displayEpisode);
  };

  const handleCollapse = () => {
    collapseAdjustmentControl();
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace(collapseTarget as never);
  };

  if (isInvalidEpisodeId) {
    return (
      <SafeAreaView
        className="flex-1 bg-surface-canvas items-center justify-center px-4"
        style={surfaces.page}
      >
        <Text className="text-action-destructive-bg text-center mb-4">
          Invalid episode ID
        </Text>
        <TouchableOpacity
          onPress={() => router.back()}
          className="bg-surface-card px-6 py-3 rounded-xl"
        >
          <Text className="text-text-primary">Go Back</Text>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }

  if (isLoading && !displayEpisode) {
    return (
      <View
        className="flex-1 bg-surface-canvas justify-center items-center"
        style={surfaces.page}
      >
        <ActivityIndicator color={colors.text.primary} size="large" />
      </View>
    );
  }

  if (!displayEpisode) return null;

  const transcriptAction = getPodcastTranscriptAction(
    transcriptStatusOverride || displayEpisode.transcript_status,
  );
  const liveCaptionButtonLabel = getPodcastLiveCaptionButtonText();
  const liveCaptionButtonUnavailable =
    !liveCaptionsOpen && !liveCaptionAvailability.canStartLiveCaptions;
  const downloadPresentation = getPodcastDownloadActionPresentation({
    isDownloaded: Boolean(download),
    isDownloading: Boolean(activeDownload),
  });

  return (
    <SafeAreaView className="flex-1 bg-surface-canvas" style={surfaces.page}>
      {/* Header */}
      <View className="p-4 flex-row justify-between items-center">
        <TouchableOpacity onPress={handleCollapse} hitSlop={12}>
          <ChevronDown color={colors.text.primary} size={30} />
        </TouchableOpacity>
        <PodcastPlayerStatus
          episodeId={id}
          episodeDurationMillis={episodeDurationMillis}
          isEpisodeLoading={isLoading && !displayEpisode}
        />
        <View className="h-6 w-6" />
      </View>

      <View
        className={`flex-1 items-center px-8 ${
          liveCaptions.stageVisible ? "justify-start pb-2" : "justify-center"
        }`}
      >
        {liveCaptions.stageVisible ? (
          <LiveCaptionStage
            episodeTitle={displayEpisode.title}
            liveCaptions={liveCaptions}
          />
        ) : (
          <ArtworkTitleStage episode={displayEpisode} />
        )}

        <View className="w-full mb-6">
          <ScrollView
            horizontal
            bounces={false}
            overScrollMode="never"
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={themedStyles.actionRow}
            style={themedStyles.actionScroller}
          >
            {activeAdjustment === "speed" ? (
              <View
                testID="playback-speed-inline-control"
                className="h-11 rounded-full border flex-row items-center justify-center"
                style={[
                  themedStyles.inlineSpeedControl,
                  STYLE_PLAYER_SPEED_OPTION,
                ]}
              >
                <TouchableOpacity
                  testID="playback-speed-inline-decrease"
                  accessibilityRole="button"
                  accessibilityLabel="Decrease playback speed"
                  accessibilityState={{ disabled: !canDecreaseSpeed }}
                  disabled={!canDecreaseSpeed}
                  onPress={() => stepPlaybackRate(-1)}
                  className="h-9 w-9 items-center justify-center rounded-full"
                >
                  <Minus
                    size={15}
                    color={
                      canDecreaseSpeed ? colors.text.primary : colors.text.muted
                    }
                  />
                </TouchableOpacity>
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel="Collapse playback speed controls"
                  onPress={collapseAdjustmentControl}
                  className="h-9 flex-row items-center justify-center gap-1 px-1"
                >
                  <View style={themedStyles.actionIconSlot}>
                    <Gauge size={18} color={colors.text.muted} />
                  </View>
                  <Text
                    className="font-mono text-[11px] font-bold"
                    style={themedStyles.primaryActionText}
                  >
                    Speed {playbackRateLabel}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  testID="playback-speed-inline-increase"
                  accessibilityRole="button"
                  accessibilityLabel="Increase playback speed"
                  accessibilityState={{ disabled: !canIncreaseSpeed }}
                  disabled={!canIncreaseSpeed}
                  onPress={() => stepPlaybackRate(1)}
                  className="h-9 w-9 items-center justify-center rounded-full"
                >
                  <Plus
                    size={15}
                    color={
                      canIncreaseSpeed ? colors.text.primary : colors.text.muted
                    }
                  />
                </TouchableOpacity>
              </View>
            ) : (
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel={`Playback speed ${playbackRateLabel}`}
                accessibilityState={{ expanded: false }}
                onPress={() => {
                  setActiveAdjustment("speed");
                }}
                className="h-11 rounded-full border flex-row items-center justify-center gap-1"
                style={[
                  themedStyles.actionButton,
                  themedStyles.actionButtonWide,
                  STYLE_PLAYER_SPEED_OPTION,
                ]}
              >
                <View style={themedStyles.actionIconSlot}>
                  <Gauge size={18} color={colors.text.muted} />
                </View>
                <Text
                  className="font-mono text-[11px] font-bold"
                  style={themedStyles.primaryActionText}
                  numberOfLines={1}
                >
                  Speed
                </Text>
              </TouchableOpacity>
            )}

            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={
                liveCaptionsOpen && activeAdjustment === "caption-offset"
                  ? "Turn off Live CC"
                  : liveCaptionsOpen
                    ? "Adjust Live CC offset"
                    : "Live CC"
              }
              accessibilityState={{
                selected: liveCaptionsOpen,
                disabled: liveCaptionButtonUnavailable,
                busy: liveCaptions.status === "connecting",
              }}
              onPress={() => {
                void handleToggleLiveCaptions();
              }}
              className="h-11 rounded-full border flex-row items-center justify-center gap-1"
              style={[
                themedStyles.actionButton,
                themedStyles.actionButtonWide,
                liveCaptionsOpen
                  ? STYLE_TINT_PRIMARY
                  : STYLE_PLAYER_SPEED_OPTION,
              ]}
            >
              <View
                testID="podcast-live-caption-action-icon-slot"
                style={themedStyles.actionIconSlot}
              >
                {liveCaptions.status === "connecting" ? (
                  <ActivityIndicator size="small" color={colors.text.muted} />
                ) : (
                  <LiveCaptionGlyph
                    active={liveCaptionsOpen}
                    color={
                      liveCaptionsOpen ? colors.text.primary : colors.text.muted
                    }
                  />
                )}
              </View>
              <Text
                className="font-mono text-[11px] font-bold"
                style={themedStyles.primaryActionText}
              >
                {liveCaptionButtonLabel}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Favorite podcast episode"
              accessibilityState={{
                selected: isFavorite,
                busy: favoriteLoading,
              }}
              disabled={favoriteLoading}
              onPress={() => {
                void handleToggleFavorite();
              }}
              className="h-11 rounded-full border flex-row items-center justify-center gap-1"
              style={[
                themedStyles.actionButton,
                themedStyles.actionButtonWide,
                STYLE_PLAYER_SPEED_OPTION,
              ]}
            >
              <View
                testID="podcast-favorite-action-icon-slot"
                style={themedStyles.actionIconSlot}
              >
                {favoriteLoading ? (
                  <ActivityIndicator size="small" color={colors.text.muted} />
                ) : (
                  <Heart
                    size={15}
                    color={colors.text.muted}
                    fill={isFavorite ? colors.text.muted : "none"}
                  />
                )}
              </View>
              <Text
                className="font-mono text-[11px] font-bold"
                style={themedStyles.primaryActionText}
                numberOfLines={1}
              >
                Favorite
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Open current podcast list"
              onPress={() => {
                collapseAdjustmentControl();
                setCurrentListModalOpen(true);
              }}
              className="h-11 rounded-full border flex-row items-center justify-center gap-1"
              style={[
                themedStyles.actionButton,
                themedStyles.actionButtonWide,
                STYLE_PLAYER_SPEED_OPTION,
              ]}
            >
              <View style={themedStyles.actionIconSlot}>
                <ListMusic color={colors.text.muted} size={18} />
              </View>
              <Text
                className="font-mono text-[11px] font-bold"
                style={themedStyles.primaryActionText}
                numberOfLines={1}
              >
                List
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={downloadPresentation.accessibilityLabel}
              accessibilityState={{
                busy: Boolean(activeDownload),
                selected: downloadPresentation.selected,
              }}
              disabled={Boolean(activeDownload)}
              onPress={() => {
                handleDownload();
              }}
              className="h-11 rounded-full border flex-row items-center justify-center gap-1"
              style={[
                themedStyles.actionButton,
                themedStyles.actionButtonWide,
                STYLE_PLAYER_SPEED_OPTION,
              ]}
            >
              <View style={themedStyles.actionIconSlot}>
                {activeDownload ? (
                  <ActivityIndicator size="small" color={colors.text.muted} />
                ) : downloadPresentation.selected ? (
                  <CircleCheck size={15} color={colors.text.primary} />
                ) : (
                  <Download size={15} color={colors.text.muted} />
                )}
              </View>
              <Text
                className="font-mono text-[11px] font-bold"
                style={themedStyles.primaryActionText}
                numberOfLines={1}
              >
                {downloadPresentation.label}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Add podcast episode to playlist"
              onPress={() => {
                void handleAddToPlaylist();
              }}
              className="h-11 rounded-full border flex-row items-center justify-center gap-1"
              style={[
                themedStyles.actionButton,
                themedStyles.actionButtonWide,
                STYLE_PLAYER_SPEED_OPTION,
              ]}
            >
              <View style={themedStyles.actionIconSlot}>
                <ListPlus size={15} color={colors.text.muted} />
              </View>
              <Text
                className="font-mono text-[11px] font-bold"
                style={themedStyles.primaryActionText}
                numberOfLines={1}
              >
                Playlist
              </Text>
            </TouchableOpacity>

            <PodcastTranscriptActionButton
              action={transcriptAction}
              isStarting={isTranscriptionStarting}
              onPress={handleTranscriptAction}
            />
          </ScrollView>
        </View>

        {/* Progress updates stay inside this small subtree so Media3's 500 ms
            status cadence never rerenders the full player screen. */}
        <PodcastPlayerProgress
          episodeId={id}
          episodePositionMillis={episodePositionMillis}
          episodeDurationMillis={episodeDurationMillis}
          episodeIsFinished={episodeIsFinished}
          onSeek={seek}
        />

        {/* Controls */}
        <View
          className="flex-row items-center justify-center w-full px-4"
          style={themedStyles.transportControls}
        >
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={skipBackAccessibilityLabel}
            onPress={() => seekBy(-skipBackSeconds * 1000)}
            className="h-14 w-14 items-center justify-center rounded-full"
          >
            <SkipBack color={colors.text.primary} size={32} />
          </TouchableOpacity>

          <PodcastPlayerPlayButton
            episodeId={id}
            onToggle={handlePlaybackToggle}
          />

          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={skipForwardAccessibilityLabel}
            onPress={() => seekBy(skipForwardSeconds * 1000)}
            className="h-14 w-14 items-center justify-center rounded-full"
          >
            <SkipForward color={colors.text.primary} size={32} />
          </TouchableOpacity>
        </View>
      </View>

      {playlistModalOpen ? (
        <PodcastPlaylistModal
          visible={true}
          episodeId={id}
          playlists={playlists}
          isSaving={playlistSaving}
          feedbackMessage={playlistFeedback}
          feedbackTone={playlistFeedbackTone}
          onClose={handleClosePlaylistModal}
          onCreatePlaylist={handleCreatePlaylistFromModal}
          onSelectPlaylist={handleSelectPlaylist}
        />
      ) : null}
      {currentListModalOpen ? (
        <PodcastCurrentListModal
          visible={true}
          currentEpisodeId={currentEpisode?.id ?? id}
          onClose={() => setCurrentListModalOpen(false)}
          onSelectItem={handleSelectCurrentListItem}
        />
      ) : null}
      {activeAdjustment === "caption-offset" ? (
        <PodcastPlayerAdjustmentModal
          visible={true}
          mode={activeAdjustment}
          playbackRateLabel={playbackRateLabel}
          canDecreaseSpeed={canDecreaseSpeed}
          canIncreaseSpeed={canIncreaseSpeed}
          captionLookaheadLabel={captionLookaheadLabel}
          canDecreaseCaptionLookahead={canDecreaseCaptionLookahead}
          canIncreaseCaptionLookahead={canIncreaseCaptionLookahead}
          liveCaptionsOpen={liveCaptionsOpen}
          liveCaptionStatus={liveCaptions.status}
          onClose={collapseAdjustmentControl}
          onDecreaseSpeed={() => stepPlaybackRate(-1)}
          onIncreaseSpeed={() => stepPlaybackRate(1)}
          onDecreaseCaptionLookahead={() => stepCaptionLookahead(-1)}
          onIncreaseCaptionLookahead={() => stepCaptionLookahead(1)}
          onStopLiveCaptions={handleStopLiveCaptionsFromModal}
        />
      ) : null}
    </SafeAreaView>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  actionScroller: {
    overflow: "hidden",
    width: "100%",
  },
  actionRow: {
    flexDirection: "row",
    gap: 6,
    paddingLeft: 1,
    paddingRight: 1,
  },
  actionButton: {
    flexGrow: 0,
    flexShrink: 0,
    minWidth: 58,
    paddingHorizontal: 6,
  },
  actionButtonWide: {
    minWidth: 92,
    paddingHorizontal: 8,
  },
  actionIconSlot: {
    alignItems: "center",
    height: 18,
    justifyContent: "center",
    width: 18,
  },
  inlineSpeedControl: {
    flexGrow: 0,
    flexShrink: 0,
    minWidth: 154,
    paddingHorizontal: 3,
  },
  transportControls: {
    columnGap: 40,
  },
  liveCaptionViewport: {
    overflow: "hidden",
  },
  liveCaptionStage: {
    backgroundColor: colors.text.primary,
  },
  liveCaptionStatusText: {
    color: rgbaToken(colors.overlay.whiteRgb, 0.7),
  },
  liveCaptionContextText: {
    color: rgbaToken(colors.overlay.whiteRgb, 0.6),
  },
  liveCaptionCurrentText: {
    color: colors.text.inverse,
  },
  liveCaptionEpisodeText: {
    color: rgbaToken(colors.overlay.whiteRgb, 0.5),
  },
  primaryActionText: {
    color: colors.text.primary,
  },
}));
