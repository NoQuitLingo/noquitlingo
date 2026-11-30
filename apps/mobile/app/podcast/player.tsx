import { playMobileHaptic } from "../../src/lib/mobileHaptics";
import {
  View,
  Text,
  TouchableOpacity,
  ActivityIndicator,
  BackHandler,
  Platform,
} from "react-native";
import {
  SafeAreaView,
  useSafeAreaInsets,
} from "react-native-safe-area-context";
import { showNativeAlert } from "../../src/components/ui/nativeDialog";
import { showNativeNotice } from "../../src/components/ui/nativeNotice";
import { useAiFeaturePermission } from "../../src/features/ai-consent/useAiPermissions";
import { getMobileActionFailureFeedback } from "../../src/utils/mobileActionFailure";
import {
  useFocusEffect,
  useIsFocused,
  useLocalSearchParams,
  useRouter,
} from "expo-router";
import { onlineManager, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  authService,
  podcastApi,
  type PodcastCurrentListItem,
  type PodcastCurrentListResponse,
  type PodcastEpisode,
} from "@lumoralingo/api";
import {
  message as describeMessage,
  type LocaleFormatter,
  type MessageDescriptor,
} from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { StateTransition } from "../../src/components/ui/StateTransition";
import { useDelayedPending } from "../../src/components/ui/useDelayedPending";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  Heart,
  ListMusic,
  Download,
  CircleCheck,
  ListPlus,
} from "lucide-react-native";
import {
  formatPodcastSkipSeconds,
  getPodcastSkipStepsForPlaybackRate,
  useFavoriteEpisodeIds,
  usePodcastMutations,
  usePodcastEpisodeReadModel,
} from "@lumoralingo/shared";
import { getMobileClientCache } from "../../src/lib/mobileClientCache";
import type { ActivityContributionV1 } from "@lumoralingo/shared/current-activity";
import {
  usePodcastStore,
  selectCurrentEpisode,
  useDownloadStore,
  useSettingsStore,
} from "@lumoralingo/store";
import { audioService } from "../../src/services/AudioService";
import { downloadService } from "../../src/services/DownloadService";
import { confirmPodcastDownloadDeletion } from "../../src/features/podcast/downloadDeletion";
import {
  shouldRefreshEpisodeMetadata,
  withFeedImageFallback,
} from "../../src/features/podcast/episodeMetadata";
import { usePodcastStyles } from "../../src/components/podcast/podcastStyles";
import {
  getPodcastPlayerCollapseFallback,
  mobileRoutes,
  shouldHideGlobalPlayerBar,
} from "../../src/navigation/routes";
import {
  getPodcastDownloadActionPresentation,
  getPodcastSpeedSteps,
  shouldCollapsePodcastAdjustmentOnPlayToggle,
} from "../../src/features/podcast/playerControls";
import { usePodcastPlayerAdjustment } from "../../src/features/podcast/usePodcastPlayerAdjustment";
import { PodcastPlaybackSpeedControl } from "../../src/features/podcast/PodcastPlaybackSpeedControl";
import { PodcastLiveCaptionControl } from "../../src/features/podcast/PodcastLiveCaptionControl";
import { PodcastRecentClip } from "../../src/features/podcast/PodcastRecentClip";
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
import { upsertPodcastPlaylist } from "../../src/features/podcast/podcastPlaylistState";
import { useActiveMobilePersistenceScopeKey } from "../../src/lib/useActiveMobilePersistenceScopeKey";
import { refreshMobileQueryConnectivity } from "../../src/lib/queryLifecycle";
import { getIosPodcastResumeEpisode } from "@lumoralingo/shared/local-data";
import {
  getScopedPodcastActiveDownload,
  getScopedPodcastDownload,
} from "../../src/features/podcast/downloadScope";
import { resolvePodcastPlayerDisplayEpisode } from "../../src/features/podcast/playerDisplayEpisode";
import { CurrentPodcastArtworkImage } from "../../src/features/podcast/CurrentPodcastArtwork";
import {
  FullPlayerSurface,
  useFullPlayerCover,
  usePlayerCoverTransition,
} from "../../src/features/player/PlayerCoverTransition";
import { podcastPlayerKey } from "../../src/features/player/normalPlayback";
import { resolvePodcastPlayerRouteSyncAction } from "../../src/features/podcast/playerRouteSync";
import { resolveTranscriptStatus } from "../../src/components/podcast/transcriptStatus";
import { getPodcastTranscriptAction } from "../../src/features/podcast/transcriptionAction";
import { PodcastTranscriptActionButton } from "../../src/features/podcast/PodcastTranscriptActionButton";
import {
  PodcastArtworkTitleStage,
  PodcastListenBody,
  PodcastListenHeader,
  PodcastSkipButton,
} from "../../src/features/podcast/PodcastListenLayout";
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
import {
  addEpisodeToPlaylist,
  createPlaylistWithEpisode,
  getPlaylists,
  removeEpisodeFromPlaylist,
  type PodcastPlaylist,
} from "../../src/utils/podcastPlaylists";
import { useFocusedActivitySource } from "../../src/currentActivity/useFocusedActivitySource";
import {
  usePublishMobilePodcastActivityMetadata,
  type MobilePodcastActivityMetadata,
} from "../../src/currentActivity/mobilePodcastActivityMetadata";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../src/theme/mobileThemeContext";
import { createThemedStyles } from "../../src/theme/mobileTheme";

const CAPTION_LOOKAHEAD_MIN = -3;
const CAPTION_LOOKAHEAD_MAX = 8;
const CAPTION_LOOKAHEAD_STEP = 0.5;
const CAPTION_LOOKAHEAD_DEFAULT = 4;
const ANDROID_DOWNLOAD_PROGRESS_GRACE_MS = 1_000;

const subscribeOnline = (notify: () => void) => onlineManager.subscribe(notify);
const getIsOnline = () => onlineManager.isOnline();

const formatPlaybackRateLabel = (rate: number, formatter: LocaleFormatter) => {
  const fractionDigits = Number.isInteger(rate * 10) ? 1 : 2;
  return `${formatter.formatNumber(rate, {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  })}×`;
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

const formatCaptionLookaheadLabel = (
  seconds: number,
  formatter: LocaleFormatter,
) => {
  const normalizedSeconds = normalizeCaptionLookahead(seconds);
  const formatted = formatter.formatNumber(normalizedSeconds, {
    minimumFractionDigits: Number.isInteger(normalizedSeconds) ? 0 : 1,
    maximumFractionDigits: 1,
    signDisplay: normalizedSeconds > 0 ? "always" : "auto",
    style: "unit",
    unit: "second",
    unitDisplay: "short",
  });
  return formatted;
};

function ArtworkTitleStage({
  episode,
  previewToken,
  onSwipeToCollapse,
  artworkHeightBudget,
}: {
  episode: PodcastEpisode;
  previewToken?: string;
  onSwipeToCollapse?: () => void;
  artworkHeightBudget: number;
}) {
  const {
    artworkRef,
    onArtworkLayout,
    artworkVisibilityStyle,
    onArtworkDisplay,
  } = useFullPlayerCover(podcastPlayerKey(episode.id), episode.image_url);

  return (
    <PodcastArtworkTitleStage
      onSwipeToCollapse={onSwipeToCollapse}
      artworkRef={artworkRef}
      onArtworkLayout={onArtworkLayout}
      artworkVisibilityStyle={artworkVisibilityStyle}
      artworkHeightBudget={artworkHeightBudget}
      title={episode.title}
      artwork={
        <CurrentPodcastArtworkImage
          episode={episode}
          previewToken={previewToken}
          className="w-full h-full"
          fallbackIconSize={44}
          onDisplay={onArtworkDisplay}
        />
      }
    />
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
  const { t } = useI18n();
  const themedStyles = useThemedStyles(styles);
  const { contextSegments, currentCaption } = getMobileLiveCaptionDisplay(
    liveCaptions,
    t("podcast:player.liveCaptions.listening"),
  );

  return (
    <View
      className="mb-4 w-full flex-1 rounded-3xl border px-5 pt-2 pb-4"
      style={[STYLE_BORDER_DEFAULT, themedStyles.liveCaptionStage]}
    >
      <Text
        className="mb-4 text-center text-[10px] font-bold uppercase tracking-widest"
        style={themedStyles.liveCaptionStatusText}
      >
        {t("podcast:player.liveCaptions.status", {
          status: t(
            `podcast:player.liveCaptions.statuses.${liveCaptions.status}`,
          ),
        })}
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

function PodcastPlayerScreen() {
  const { STYLE_PLAYER_SPEED_OPTION } = usePodcastStyles();
  const { colors, surfaces } = useMobileTheme();
  const { formatter, locale, t } = useI18n();
  const themedStyles = useThemedStyles(styles);
  const {
    episodeId,
    resume,
    returnTo,
    sourceType,
    sourceId,
    sourceName,
    artworkPreview,
  } = useLocalSearchParams<{
    episodeId: string;
    resume?: string;
    returnTo?: string;
    sourceType?: string;
    sourceId?: string;
    sourceName?: string;
    artworkPreview?: string;
  }>();
  const router = useRouter();
  const returnToMiniPlayer = usePlayerCoverTransition()?.returnToMiniPlayer;
  const parsedEpisodeId = Number.parseInt(
    typeof episodeId === "string" ? episodeId : "",
    10,
  );
  const isInvalidEpisodeId = !Number.isFinite(parsedEpisodeId);
  const id = isInvalidEpisodeId ? 0 : parsedEpisodeId;
  const {
    allowed: liveCCAllowed,
    canUse: canUseLiveCC,
    confirm: confirmLiveCC,
  } = useAiFeaturePermission("live_cc", !isInvalidEpisodeId);
  const queryClient = useQueryClient();
  const currentEpisode = usePodcastStore(selectCurrentEpisode);
  const isFocused = useIsFocused();
  const observeEpisode = isFocused || currentEpisode?.id === id;
  const insets = useSafeAreaInsets();
  const collapseTarget = getPodcastPlayerCollapseFallback(returnTo);
  const {
    activeAdjustment,
    expandAdjustmentControl,
    collapseAdjustmentControl,
    resetAdjustmentAutoFold,
  } = usePodcastPlayerAdjustment();
  const [favoriteLoading, setFavoriteLoading] = useState(false);
  const showFavoriteLoading = useDelayedPending(favoriteLoading);
  const [favoriteOverride, setFavoriteOverride] = useState<boolean | null>(
    null,
  );
  const [playlistModalOpen, setPlaylistModalOpen] = useState(false);
  const [currentListModalOpen, setCurrentListModalOpen] = useState(false);
  const [playlistSaving, setPlaylistSaving] = useState(false);
  const [playlistFeedback, setPlaylistFeedback] =
    useState<MessageDescriptor | null>(null);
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
    () => ({ scopeKey, enabled: Boolean(scopeKey) && observeEpisode }),
    [observeEpisode, scopeKey],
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
            : t(
                normalizedSourceType === "favorites"
                  ? "podcast:tabs.favorites"
                  : normalizedSourceType === "downloads"
                    ? "podcast:tabs.downloads"
                    : normalizedSourceType === "search"
                      ? "podcast:tabs.search"
                      : "podcast:tabs.listen",
              ),
        entryPoint: normalizedSourceType,
      };
    }
    return undefined;
  }, [locale, sourceId, sourceName, sourceType, t]);

  const retainedEpisode = usePodcastEpisodeReadModel(
    getMobileClientCache(),
    id,
    { enabled: !isInvalidEpisodeId && observeEpisode, observeOnly: true },
  );
  const isResumeRoute = resume === "1" || resume === "true";
  // Online playback authority is separate from the retained display metadata.
  const {
    data: episode,
    isError: isEpisodeError,
    isFetching: isEpisodeFetching,
    fetchStatus: episodeFetchStatus,
    refetch: refetchEpisode,
  } = useQuery({
    queryKey: ["podcast", scopeKey, "episode", id],
    queryFn: () =>
      Platform.OS === "ios" && isResumeRoute && currentEpisode?.id !== id
        ? getIosPodcastResumeEpisode(id)
        : podcastApi.getEpisode(id),
    enabled: !isInvalidEpisodeId && observeEpisode,
  });

  // Global State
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
  const isInitializingRoute =
    routeSyncRef.current.routeEpisodeId !== id ||
    !routeSyncRef.current.hasInitializedRoute;
  const isOnline = useSyncExternalStore(
    subscribeOnline,
    getIsOnline,
    getIsOnline,
  );
  // A connected interface (including a VPN) doesn't prove that the server
  // can answer. Give Android downloads a short window for fresh progress;
  // the retained file should not have to wait for the API request to fail.
  const downloadRefreshKey =
    Platform.OS === "android" &&
    isInitializingRoute &&
    download &&
    isOnline &&
    isEpisodeFetching
      ? `${scopeKey}:${id}`
      : null;
  const [expiredDownloadRefreshKey, setExpiredDownloadRefreshKey] = useState<
    string | null
  >(null);
  useEffect(() => {
    if (!downloadRefreshKey) {
      setExpiredDownloadRefreshKey(null);
      return;
    }
    const timer = setTimeout(
      () => setExpiredDownloadRefreshKey(downloadRefreshKey),
      ANDROID_DOWNLOAD_PROGRESS_GRACE_MS,
    );
    return () => clearTimeout(timer);
  }, [downloadRefreshKey]);
  const startFromLocalDownload =
    isInitializingRoute &&
    !!download &&
    (!isOnline ||
      (downloadRefreshKey !== null &&
        expiredDownloadRefreshKey === downloadRefreshKey));
  const isInitialEpisodeRefresh =
    isInitializingRoute && isEpisodeFetching && !startFromLocalDownload;
  // Cached server data cannot choose the initial position of a retained
  // download or a Home Resume whose refresh failed/paused.
  const episodeForPlayback =
    startFromLocalDownload ||
    (isResumeRoute &&
      isInitializingRoute &&
      (isEpisodeError || episodeFetchStatus === "paused"))
      ? undefined
      : episode;
  const routeEpisode = useMemo(() => {
    const downloadedEpisode = download?.episode;
    const saved = retainedEpisode.data;
    const metadataPreview = saved
      ? {
          ...saved,
          transcript_status: saved.transcript_available ? "completed" : "none",
          // Display placeholders only. The start effect below requires the live or
          // retained-audio owner before any playback/progress mutation can occur.
          position_seconds: saved.preview?.position_seconds ?? 0,
          is_finished: saved.preview?.is_finished ?? false,
        }
      : undefined;
    return resolvePodcastPlayerDisplayEpisode({
      currentEpisode,
      episode:
        episodeForPlayback ?? (downloadedEpisode ? undefined : metadataPreview),
      downloadedEpisode,
      episodeId: id,
      freshEpisodeRequestInFlight:
        Boolean(downloadedEpisode) && isInitialEpisodeRefresh,
      waitForFreshEpisode: isResumeRoute && isInitialEpisodeRefresh,
    });
  }, [
    currentEpisode,
    download?.episode,
    episodeForPlayback,
    retainedEpisode.data,
    id,
    isInitialEpisodeRefresh,
    isResumeRoute,
  ]);
  // A scoped download can paint the full player immediately without letting its
  // stale progress start playback. Only routeEpisode drives initialization below.
  const displayEpisode = routeEpisode ?? download?.episode;
  const isEpisodeInitializing = Boolean(download && currentEpisode?.id !== id);
  const episodePositionMillis =
    Number(displayEpisode?.position_seconds ?? 0) * 1000;
  const episodeDurationMillis =
    Number(displayEpisode?.duration_seconds ?? 0) * 1000;
  const episodeIsFinished = Boolean(displayEpisode?.is_finished);
  const hasPlaybackAuthority =
    currentEpisode?.id === id || Boolean(episodeForPlayback || download);
  const isMissingEpisodeAudio =
    Boolean(displayEpisode) && !hasPlaybackAuthority && !isEpisodeFetching;
  const liveCaptionAudioUri =
    download?.localPath ??
    (hasPlaybackAuthority ? displayEpisode?.audio_url : null) ??
    null;
  const missingAudioNoticeRef = useRef<string | null>(null);

  useFocusEffect(
    useCallback(() => {
      if (!isMissingEpisodeAudio) {
        if (hasPlaybackAuthority) missingAudioNoticeRef.current = null;
        return;
      }
      const noticeKey = `podcast-missing-audio:${scopeKey}:${id}`;
      if (missingAudioNoticeRef.current === noticeKey) return;
      missingAudioNoticeRef.current = noticeKey;
      showNativeNotice({
        message: describeMessage("podcast:player.episodeUnavailableNotice"),
        tone: "warning",
        placement: "top",
        dedupeKey: noticeKey,
      });
    }, [hasPlaybackAuthority, id, isMissingEpisodeAudio, scopeKey]),
  );

  useFocusEffect(
    useCallback(() => {
      if (
        !scopeKey ||
        !download ||
        !displayEpisode ||
        displayEpisode.id !== id
      ) {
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
    ]),
  );

  // The query becomes enabled on focus; don't refetch here and cancel its
  // in-flight refresh. Only a focused screen can act on the result.
  useFocusEffect(
    useCallback(() => {
      const routeChanged = routeSyncRef.current.routeEpisodeId !== id;
      if (routeChanged) {
        routeSyncRef.current = {
          hasInitializedRoute: false,
          routeEpisodeId: id,
        };
      }

      const action = resolvePodcastPlayerRouteSyncAction({
        currentEpisodeId: currentEpisode?.id,
        displayEpisodeId: routeEpisode?.id,
        hasInitializedRoute: routeSyncRef.current.hasInitializedRoute,
        routeChanged,
        routeEpisodeId: id,
      });

      if (action === "wait" || !routeEpisode) return;

      if (action === "leave-dismissed-route") {
        if (router.canGoBack()) router.back();
        else router.replace(collapseTarget as never);
        return;
      }

      if (action === "replace-route-with-current" && currentEpisode?.id) {
        router.replace(
          mobileRoutes.podcastPlayer(currentEpisode.id, returnTo) as never,
        );
        return;
      }

      if (action === "start-route-episode") {
        if (!episodeForPlayback && !download) return;
        routeSyncRef.current.hasInitializedRoute = true;
        audioService.playEpisode(
          routeEpisode,
          undefined,
          "normal",
          routePlaybackContext,
          ...(Platform.OS === "android" && startFromLocalDownload
            ? [{ preferLocalDownloadProgress: true }]
            : []),
        );
        return;
      }

      const resumeCurrent =
        isResumeRoute && !routeSyncRef.current.hasInitializedRoute;
      routeSyncRef.current.hasInitializedRoute = true;
      if (resumeCurrent) {
        const state = usePodcastStore.getState();
        if (!state.isPlaying && !state.isBuffering && !state.playbackError)
          void audioService.resume();
      }

      if (
        (episodeForPlayback || download) &&
        shouldRefreshEpisodeMetadata(currentEpisode, routeEpisode)
      ) {
        const episodeWithArtwork = withFeedImageFallback(routeEpisode);
        usePodcastStore.getState().setEpisode(episodeWithArtwork);
        audioService.updateEpisodeMetadata(episodeWithArtwork);
      }
    }, [
      currentEpisode,
      routeEpisode,
      episodeForPlayback,
      download,
      id,
      collapseTarget,
      returnTo,
      isResumeRoute,
      routePlaybackContext,
      startFromLocalDownload,
      router,
    ]),
  );

  useEffect(() => {
    setFavoriteOverride(null);
  }, [favoriteIdSet, id]);

  useEffect(() => {
    collapseAdjustmentControl();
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
  }, [collapseAdjustmentControl, id]);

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

  const handleRetryEpisode = useCallback(() => {
    if (!isActivePlayerRequest(id)) return;
    refreshMobileQueryConnectivity();
    void refetchEpisode();
  }, [id, isActivePlayerRequest, refetchEpisode]);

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

  useFocusEffect(
    useCallback(() => {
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
    ]),
  );
  const getLiveCaptionSamplingAvailable = useCallback(
    () => audioService.isLiveCaptionSamplingAvailable(liveCaptionAudioUri),
    [liveCaptionAudioUri],
  );
  // Observe the derived boolean, not every playhead tick. Native readiness can
  // change without changing this screen's episode metadata or playback rate.
  const isLiveCaptionSamplingAvailable = useSyncExternalStore(
    usePodcastStore.subscribe,
    getLiveCaptionSamplingAvailable,
  );
  const liveCaptionAvailability = getMobileLiveCaptionAvailability({
    hasAudioSource: Boolean(liveCaptionAudioUri),
    isAudioSamplingAvailable: isLiveCaptionSamplingAvailable,
  });
  const canStartLiveCaptions = useCallback(
    () => Boolean(liveCaptionAudioUri) && getLiveCaptionSamplingAvailable(),
    [getLiveCaptionSamplingAvailable, liveCaptionAudioUri],
  );
  const liveCaptionUnavailableMessage = t(
    liveCaptionAvailability.unavailableReason === "missing-source"
      ? "podcast:player.liveCaptions.requiresSourceMessage"
      : "podcast:player.liveCaptions.unavailableMessage",
  );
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
            sourceName: t("podcast:tabs.downloads"),
            entryPoint: "downloads",
          }
        : {
            mode: "single" as const,
            sourceName: t("podcast:player.activityTitle"),
            entryPoint: "player",
          }),
    [download, locale, routePlaybackContext, t],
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
            title: download
              ? t("podcast:tabs.downloads")
              : t("podcast:player.activityTitle"),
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
      locale,
      t,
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

  const activityMetadata = useMemo<MobilePodcastActivityMetadata>(
    () => ({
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
    }),
    [
      activityCaptionStatus,
      activityPlaybackSource,
      displayEpisode?.feed_title,
      liveCaptions.partialText,
      liveCaptions.recentSegments,
      liveCaptions.status,
      routePlaybackContext,
    ],
  );

  usePublishMobilePodcastActivityMetadata(activityMetadata);

  const cancelPendingLiveCaptionReanchor = useCallback(() => {
    liveCaptionReanchorGenerationRef.current += 1;
    if (liveCaptionReanchorTimerRef.current) {
      clearTimeout(liveCaptionReanchorTimerRef.current);
      liveCaptionReanchorTimerRef.current = null;
    }
  }, []);

  // Native controls, buffering and episode completion can pause playback without
  // going through this screen's Play/Pause handler. Follow the playback owner.
  useEffect(
    () =>
      usePodcastStore.subscribe((state, previous) => {
        const playing =
          state.isPlaying && selectCurrentEpisode(state)?.id === id;
        const wasPlaying =
          previous.isPlaying && selectCurrentEpisode(previous)?.id === id;
        if (playing === wasPlaying) return;
        if (playing) liveCaptionControllerRef.current?.resume();
        else liveCaptionControllerRef.current?.pause();
      }),
    [id],
  );

  useLayoutEffect(() => {
    const retireCaptions = () => {
      // A timing restart can be awaiting disposal with no current controller.
      cancelPendingLiveCaptionReanchor();
      const controller = liveCaptionControllerRef.current;
      if (!controller && !liveCaptionsOpen) return;
      liveCaptionControllerRef.current = null;
      liveCaptionControllerGenerationRef.current += 1;
      collapseAdjustmentControl();
      liveCaptionDispatch({ type: "clear" });
      void controller?.dispose();
    };

    let granted = canUseLiveCC();
    if (!granted) retireCaptions();
    // Cancel on the cache transition itself: React can batch off → on into one render.
    return queryClient.getQueryCache().subscribe(() => {
      const next = canUseLiveCC();
      const withdrew = granted && !next;
      granted = next;
      if (withdrew) retireCaptions();
    });
  }, [
    cancelPendingLiveCaptionReanchor,
    canUseLiveCC,
    collapseAdjustmentControl,
    liveCaptionsOpen,
    liveCCAllowed,
    queryClient,
  ]);

  const stopMobileLiveCaptions = useCallback(async () => {
    const controller = liveCaptionControllerRef.current;
    liveCaptionControllerGenerationRef.current += 1;
    liveCaptionControllerRef.current = null;
    liveCaptionDispatch({ type: "clear" });
    if (controller) {
      await controller.stop();
    }
  }, []);

  const startMobileLiveCaptions = useCallback(
    async (lookaheadSeconds?: number) => {
      if (!canUseLiveCC() || !isActivePlayerRequest(id)) return;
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
        canStartLiveCaptions,
        canUse: canUseLiveCC,
        isPlaybackActive: () => {
          const state = usePodcastStore.getState();
          return state.isPlaying && selectCurrentEpisode(state)?.id === id;
        },
        unavailableMessage: liveCaptionUnavailableMessage,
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
        onError: (message, failure) => {
          if (!isCurrentLiveCaptionController()) return;

          const feedback = getMobileActionFailureFeedback(
            failure ?? { code: message },
            {
              titleDescriptor: describeMessage(
                "podcast:player.liveCaptions.stoppedTitle",
              ),
              messageDescriptor: describeMessage(
                "podcast:player.liveCaptions.stoppedMessage",
              ),
            },
            { operation: "podcast.live_captions.stream" },
          );
          collapseAdjustmentControl();
          liveCaptionDispatch({ type: "error", message: feedback.message });
          liveCaptionControllerGenerationRef.current += 1;
          liveCaptionControllerRef.current = null;
          void controller.dispose();
          showNativeNotice({
            title: feedback.titleDescriptor,
            message: feedback.messageDescriptor,
            tone: "warning",
          });
        },
        onUnavailable: (message) => {
          if (!isCurrentLiveCaptionController()) return;
          collapseAdjustmentControl();
          liveCaptionDispatch({ type: "unavailable", message });
          liveCaptionControllerGenerationRef.current += 1;
          liveCaptionControllerRef.current = null;
          void controller.dispose();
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
          void controller.dispose();
          collapseAdjustmentControl();
          const feedback = getMobileActionFailureFeedback(
            error,
            {
              titleDescriptor: describeMessage(
                "podcast:player.liveCaptions.notStartedTitle",
              ),
              messageDescriptor: describeMessage(
                "podcast:player.liveCaptions.notStartedMessage",
              ),
            },
            { operation: "podcast.live_captions.start" },
          );
          liveCaptionDispatch({ type: "error", message: feedback.message });
          showNativeNotice({
            title: feedback.titleDescriptor,
            message: feedback.messageDescriptor,
            tone: "warning",
          });
        }
      }
    },
    [
      collapseAdjustmentControl,
      id,
      isActivePlayerRequest,
      canStartLiveCaptions,
      canUseLiveCC,
      liveCaptionUnavailableMessage,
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
        expandAdjustmentControl("caption-offset");
        return;
      }
      collapseAdjustmentControl();
      cancelPendingLiveCaptionReanchor();
      await stopMobileLiveCaptions();
      return;
    }

    if (!canStartLiveCaptions()) {
      const message = liveCaptionUnavailableMessage;
      liveCaptionDispatch({ type: "unavailable", message });
      showNativeNotice({
        title: describeMessage("podcast:player.liveCaptions.label"),
        message,
        tone: "warning",
      });
      return;
    }

    const current = authService.captureRuntimeGuard();
    const generation = ++liveCaptionControllerGenerationRef.current;
    const permitted = canUseLiveCC() && (await confirmLiveCC());
    if (
      !current() ||
      !isActivePlayerRequest(id) ||
      generation !== liveCaptionControllerGenerationRef.current
    )
      return;
    if (!permitted || !canUseLiveCC()) {
      showNativeNotice({
        message: describeMessage("settings:aiConsent.permissionRequired"),
        dedupeKey: "live-cc-permission",
      });
      return;
    }
    cancelPendingLiveCaptionReanchor();
    expandAdjustmentControl("caption-offset");
    await startMobileLiveCaptions();
  }, [
    activeAdjustment,
    cancelPendingLiveCaptionReanchor,
    collapseAdjustmentControl,
    expandAdjustmentControl,
    canStartLiveCaptions,
    canUseLiveCC,
    confirmLiveCC,
    id,
    isActivePlayerRequest,
    liveCaptionUnavailableMessage,
    liveCaptionsOpen,
    startMobileLiveCaptions,
    stopMobileLiveCaptions,
  ]);

  const handlePlaybackToggle = useCallback(
    (intent: PodcastPlayerToggleIntent) => {
      // Retained metadata is not a loaded player. Never resume another episode
      // (or manufacture playback authority) while this route awaits live audio.
      if (
        !isActivePlayerRequest(id) ||
        usePodcastStore.getState().currentEpisode?.id !== id
      ) {
        return;
      }
      if (
        shouldCollapsePodcastAdjustmentOnPlayToggle({
          activeAdjustment,
          liveCaptionsOpen,
        })
      ) {
        collapseAdjustmentControl();
      }

      if (intent === "pause") {
        void audioService.pause();
        return;
      }

      void audioService.resume();
    },
    [
      activeAdjustment,
      collapseAdjustmentControl,
      id,
      isActivePlayerRequest,
      liveCaptionsOpen,
    ],
  );

  const seek = useCallback(
    async (millis: number) => {
      if (
        !isActivePlayerRequest(id) ||
        usePodcastStore.getState().currentEpisode?.id !== id
      )
        return;
      collapseAdjustmentControl();
      await audioService.seek(millis);
      liveCaptionControllerRef.current?.seek(millis / 1000);
    },
    [collapseAdjustmentControl, id, isActivePlayerRequest],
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

  const {
    current: currentPlaybackRate,
    slower,
    faster,
  } = getPodcastSpeedSteps(playbackRate);
  const playbackRateLabel = formatPlaybackRateLabel(
    currentPlaybackRate,
    formatter,
  );
  const {
    backwardSeconds: skipBackSeconds,
    forwardSeconds: skipForwardSeconds,
  } = getPodcastSkipStepsForPlaybackRate(currentPlaybackRate);
  const skipBackAccessibilityLabel = t("podcast:player.skipBack", {
    time: formatter.formatDuration(
      Number(formatPodcastSkipSeconds(skipBackSeconds)),
      { maxUnits: 1, unitDisplay: "long" },
    ),
  });
  const skipForwardAccessibilityLabel = t("podcast:player.skipForward", {
    time: formatter.formatDuration(
      Number(formatPodcastSkipSeconds(skipForwardSeconds)),
      { maxUnits: 1, unitDisplay: "long" },
    ),
  });
  const captionLookaheadLabel = formatCaptionLookaheadLabel(
    captionLookaheadSeconds,
    formatter,
  );
  const canDecreaseCaptionLookahead =
    captionLookaheadSeconds > CAPTION_LOOKAHEAD_MIN + 0.001;
  const canIncreaseCaptionLookahead =
    captionLookaheadSeconds < CAPTION_LOOKAHEAD_MAX - 0.001;

  const stepPlaybackRate = (direction: -1 | 1) => {
    resetAdjustmentAutoFold();
    const nextRate = direction === 1 ? faster : slower;
    if (nextRate === currentPlaybackRate) {
      return;
    }
    setPlaybackRate(nextRate);
  };

  const stepCaptionLookahead = (direction: -1 | 1) => {
    resetAdjustmentAutoFold();
    const nextLookahead = normalizeCaptionLookahead(
      captionLookaheadSeconds + direction * CAPTION_LOOKAHEAD_STEP,
    );
    if (Math.abs(nextLookahead - captionLookaheadSeconds) < 0.001) {
      return;
    }
    setCaptionLookaheadSeconds(nextLookahead);
    scheduleLiveCaptionReanchor(nextLookahead);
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

  const handleSelectPlaylist = async (
    playlistId: string,
    shouldInclude: boolean,
  ) => {
    if (playlistSaving) return;
    const isCurrentRuntime = authService.captureRuntimeGuard();

    try {
      setPlaylistSaving(true);
      setPlaylistFeedback(null);
      const updatedPlaylist = shouldInclude
        ? await addEpisodeToPlaylist(playlistId, id, {
            title: displayEpisode?.title,
            feed_title: displayEpisode?.feed_title,
          })
        : await removeEpisodeFromPlaylist(playlistId, id, {
            episodeTitle: displayEpisode?.title,
          });
      if (!isCurrentRuntime()) return;
      playMobileHaptic("selection", isCurrentRuntime);
      setPlaylists((current) =>
        upsertPodcastPlaylist(current, updatedPlaylist),
      );
    } catch (error) {
      if (!isCurrentRuntime()) return;
      playMobileHaptic("error", isCurrentRuntime);
      setPlaylistFeedbackTone("error");
      setPlaylistFeedback(
        getMobileActionFailureFeedback(
          error,
          {
            titleDescriptor: describeMessage(
              shouldInclude
                ? "podcast:playlists.episodeNotAddedTitle"
                : "podcast:playlists.detail.episodeNotRemovedTitle",
            ),
            messageDescriptor: describeMessage(
              shouldInclude
                ? "podcast:playlists.episodeNotAddedMessage"
                : "podcast:playlists.detail.episodeNotRemovedMessage",
            ),
          },
          {
            operation: shouldInclude
              ? "podcast.playlist.episode_add"
              : "podcast.playlist.episode_remove",
          },
        ).messageDescriptor,
      );
    } finally {
      setPlaylistSaving(false);
    }
  };

  const handleCreatePlaylistFromModal = async (name: string) => {
    if (playlistSaving) return false;
    const isCurrentRuntime = authService.captureRuntimeGuard();

    try {
      setPlaylistSaving(true);
      const playlist = await createPlaylistWithEpisode(name, id);
      if (!isCurrentRuntime()) return false;
      setPlaylists((current) => upsertPodcastPlaylist(current, playlist));
      setPlaylistFeedback(null);
      return true;
    } catch (error) {
      if (!isCurrentRuntime()) return false;
      setPlaylistFeedbackTone("error");
      setPlaylistFeedback(
        getMobileActionFailureFeedback(
          error,
          {
            titleDescriptor: describeMessage(
              "podcast:playlists.notCreatedTitle",
            ),
            messageDescriptor: describeMessage(
              "podcast:playlists.notCreatedMessage",
            ),
          },
          { operation: "podcast.playlist.create_with_episode" },
        ).messageDescriptor,
      );
      return false;
    } finally {
      setPlaylistSaving(false);
    }
  };

  const isFavorite = favoriteOverride ?? favoriteIdSet.has(id);

  const handleToggleFavorite = async () => {
    if (favoriteLoading) return;
    const current = authService.captureRuntimeGuard();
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
      playMobileHaptic("selection", current);
    } catch (error) {
      playMobileHaptic("error", current);
      setFavoriteOverride(!nextFavorite);
      void showNativeAlert(
        getMobileActionFailureFeedback(
          error,
          {
            titleDescriptor: describeMessage(
              "podcast:favorite.notUpdatedTitle",
            ),
            messageDescriptor: describeMessage(
              nextFavorite
                ? "podcast:favorite.addFailedMessage"
                : "podcast:favorite.removeFailedMessage",
            ),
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
      const isRuntimeCurrent = authService.captureRuntimeGuard();
      void confirmPodcastDownloadDeletion({
        episodeTitle: download.episode.title,
        onConfirm: () => {
          if (isRuntimeCurrent()) void downloadService.deleteDownload(id);
        },
      });
    } else if (episode) {
      void downloadService.downloadEpisode(episode, true);
    }
  };

  const handleTranscriptAction = async () => {
    collapseAdjustmentControl();
    if (!displayEpisode || !hasPlaybackAuthority) return;
    await openIntensiveListening(displayEpisode);
  };

  const handleCollapse = useCallback(() => {
    const navigate = () => {
      collapseAdjustmentControl();
      if (router.canGoBack()) router.back();
      else router.replace(collapseTarget as never);
    };
    if (
      !returnToMiniPlayer ||
      currentEpisode?.id !== id ||
      shouldHideGlobalPlayerBar(collapseTarget)
    ) {
      navigate();
      return;
    }
    returnToMiniPlayer(podcastPlayerKey(id), navigate);
  }, [
    collapseAdjustmentControl,
    collapseTarget,
    currentEpisode?.id,
    id,
    returnToMiniPlayer,
    router,
  ]);

  useFocusEffect(
    useCallback(() => {
      const subscription = BackHandler.addEventListener(
        "hardwareBackPress",
        () => {
          handleCollapse();
          return true;
        },
      );
      return () => subscription.remove();
    }, [handleCollapse]),
  );

  if (isInvalidEpisodeId) {
    return (
      <SafeAreaView
        className="flex-1 bg-surface-canvas items-center justify-center px-4"
        style={surfaces.page}
      >
        <Text className="text-action-destructive-bg text-center mb-4">
          {t("podcast:player.invalidEpisodeTitle")}
        </Text>
        <TouchableOpacity
          onPress={() => router.back()}
          className="bg-surface-card px-6 py-3 rounded-xl"
        >
          <Text className="text-text-primary">
            {t("podcast:player.goBack")}
          </Text>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }

  if (!displayEpisode) {
    // Resume can wait for fresh progress even when cached data makes
    // isLoading false. A paused/offline request is not actively loading.
    return (
      <SafeAreaView style={[surfaces.page, themedStyles.entryState]}>
        {isEpisodeFetching ? (
          <View
            accessible
            accessibilityRole="progressbar"
            accessibilityLabel={t("podcast:player.status.loading")}
            style={themedStyles.entryStateContent}
          >
            <ActivityIndicator color={colors.text.primary} size="large" />
            <Text style={themedStyles.entryStateMessage}>
              {t("podcast:player.status.loading")}
            </Text>
          </View>
        ) : (
          <View style={themedStyles.entryStateContent}>
            <Text
              accessibilityRole="header"
              style={themedStyles.entryStateTitle}
            >
              {t("podcast:player.episodeUnavailableTitle")}
            </Text>
            <Text style={themedStyles.entryStateMessage}>
              {t("podcast:player.episodeUnavailableMessage")}
            </Text>
            <TouchableOpacity
              accessibilityRole="button"
              onPress={handleRetryEpisode}
              style={themedStyles.entryRetryButton}
            >
              <Text style={themedStyles.entryRetryText}>
                {t("podcast:actions.tryAgain")}
              </Text>
            </TouchableOpacity>
          </View>
        )}
        <TouchableOpacity
          accessibilityRole="button"
          onPress={handleCollapse}
          style={themedStyles.entryBackButton}
        >
          <Text style={themedStyles.entryStateMessage}>
            {t("podcast:player.goBack")}
          </Text>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }

  const transcriptAction = getPodcastTranscriptAction(
    transcriptStatusOverride || displayEpisode.transcript_status,
  );
  const liveCaptionButtonUnavailable =
    !liveCaptionsOpen && !liveCaptionAvailability.canStartLiveCaptions;
  const downloadPresentation = getPodcastDownloadActionPresentation({
    isDownloaded: Boolean(download),
    status: activeDownload?.status,
  });
  const onSwipeToCollapse =
    Platform.OS === "ios" && !Platform.isPad && !Platform.isTV
      ? handleCollapse
      : undefined;

  return (
    // Native SafeAreaView reports different insets while preloaded/offscreen.
    // Root-provided insets keep the prepared artwork pose identical on focus.
    <FullPlayerSurface>
      <View
        className="flex-1 bg-surface-canvas"
        style={[
          surfaces.page,
          {
            paddingTop: insets.top,
            paddingBottom: insets.bottom,
            paddingLeft: insets.left,
            paddingRight: insets.right,
          },
        ]}
      >
        <PodcastListenHeader
          onCollapse={handleCollapse}
          onSwipeToCollapse={onSwipeToCollapse}
          collapseLabel={t("podcast:player.collapse")}
          status={
            <PodcastPlayerStatus
              episodeId={id}
              episodeDurationMillis={episodeDurationMillis}
              isEpisodeLoading={isEpisodeInitializing}
            />
          }
        />
        <PodcastListenBody
          pinPlayback
          liveCaptionsVisible={liveCaptions.stageVisible}
          stage={(artworkHeightBudget) =>
            liveCaptions.stageVisible ? (
              <LiveCaptionStage
                episodeTitle={displayEpisode.title}
                liveCaptions={liveCaptions}
              />
            ) : (
              <ArtworkTitleStage
                onSwipeToCollapse={onSwipeToCollapse}
                artworkHeightBudget={artworkHeightBudget}
                episode={displayEpisode}
                previewToken={
                  typeof artworkPreview === "string"
                    ? artworkPreview
                    : undefined
                }
              />
            )
          }
          actions={
            <>
              <PodcastPlaybackSpeedControl
                expanded={activeAdjustment === "speed"}
                rateLabel={playbackRateLabel}
                canDecrease={slower < currentPlaybackRate}
                canIncrease={faster > currentPlaybackRate}
                onExpand={() => expandAdjustmentControl("speed")}
                onCollapse={collapseAdjustmentControl}
                onDecrease={() => stepPlaybackRate(-1)}
                onIncrease={() => stepPlaybackRate(1)}
              />

              <PodcastLiveCaptionControl
                enabled={liveCaptionsOpen}
                expanded={activeAdjustment === "caption-offset"}
                connecting={liveCaptions.status === "connecting"}
                unavailable={liveCaptionButtonUnavailable}
                unavailableMessage={liveCaptionUnavailableMessage}
                timingLabel={captionLookaheadLabel}
                canDecrease={canDecreaseCaptionLookahead}
                canIncrease={canIncreaseCaptionLookahead}
                onPress={() => {
                  void handleToggleLiveCaptions();
                }}
                onDecrease={() => stepCaptionLookahead(-1)}
                onIncrease={() => stepCaptionLookahead(1)}
              />

              {displayEpisode ? (
                <PodcastRecentClip
                  episodeId={displayEpisode.id}
                  sourceIdentity={liveCaptionAudioUri}
                  title={displayEpisode.title}
                  shakeEnabled={
                    isFocused && !playlistModalOpen && !currentListModalOpen
                  }
                />
              ) : null}

              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel={t("podcast:player.favoriteA11y")}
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
                  <StateTransition
                    stateKey={
                      showFavoriteLoading
                        ? "saving"
                        : isFavorite
                          ? "favorite"
                          : "not-favorite"
                    }
                    animate={!showFavoriteLoading}
                  >
                    {showFavoriteLoading ? (
                      <ActivityIndicator
                        size="small"
                        color={colors.text.muted}
                      />
                    ) : (
                      <Heart
                        size={15}
                        color={colors.text.muted}
                        fill={isFavorite ? colors.text.muted : "none"}
                      />
                    )}
                  </StateTransition>
                </View>
                <Text
                  className="font-mono text-[11px] font-bold"
                  style={themedStyles.primaryActionText}
                  numberOfLines={1}
                >
                  {t("podcast:player.favorite")}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel={t("podcast:player.openList")}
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
                  {t("podcast:player.list")}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel={t(
                  downloadPresentation.accessibilityLabelKey,
                )}
                accessibilityState={{
                  busy: downloadPresentation.busy,
                  selected: downloadPresentation.selected,
                }}
                disabled={Boolean(activeDownload) || (!download && !episode)}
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
                  {downloadPresentation.busy ? (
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
                  {t(downloadPresentation.labelKey)}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel={t("podcast:player.addToPlaylist")}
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
                  {t("podcast:player.playlist")}
                </Text>
              </TouchableOpacity>

              <PodcastTranscriptActionButton
                action={
                  hasPlaybackAuthority
                    ? transcriptAction
                    : { ...transcriptAction, disabled: true }
                }
                isStarting={isTranscriptionStarting}
                onPress={handleTranscriptAction}
              />
            </>
          }
          progress={
            <>
              {isMissingEpisodeAudio ? (
                <View
                  accessibilityLiveRegion="polite"
                  style={[
                    themedStyles.entryStateContent,
                    themedStyles.audioRecovery,
                  ]}
                >
                  <Text
                    accessibilityRole="header"
                    style={themedStyles.entryStateTitle}
                  >
                    {t("podcast:player.audioUnavailableTitle")}
                  </Text>
                </View>
              ) : null}
              <PodcastPlayerProgress
                episodeId={id}
                episodePositionMillis={episodePositionMillis}
                episodeDurationMillis={episodeDurationMillis}
                episodeIsFinished={episodeIsFinished}
                onSeek={seek}
              />
            </>
          }
          transport={
            <>
              <PodcastSkipButton
                direction="back"
                label={skipBackAccessibilityLabel}
                onPress={() => seekBy(-skipBackSeconds * 1000)}
              />

              <PodcastPlayerPlayButton
                episodeId={id}
                isInitializing={isEpisodeInitializing}
                onToggle={handlePlaybackToggle}
                onRetry={isMissingEpisodeAudio ? handleRetryEpisode : undefined}
              />

              <PodcastSkipButton
                direction="forward"
                label={skipForwardAccessibilityLabel}
                onPress={() => seekBy(skipForwardSeconds * 1000)}
              />
            </>
          }
        />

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
        {currentListModalOpen ? (
          <PodcastCurrentListModal
            visible={true}
            currentEpisodeId={currentEpisode?.id ?? id}
            onClose={() => setCurrentListModalOpen(false)}
            onSelectItem={handleSelectCurrentListItem}
          />
        ) : null}
      </View>
    </FullPlayerSurface>
  );
}

export default memo(PodcastPlayerScreen);

const styles = createThemedStyles(({ colors }) => ({
  entryState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
    gap: 16,
  },
  entryStateContent: {
    alignItems: "center",
    gap: 16,
  },
  entryStateTitle: {
    color: colors.text.primary,
    fontSize: 20,
    fontWeight: "700",
    textAlign: "center",
  },
  entryStateMessage: {
    color: colors.text.secondary,
    textAlign: "center",
  },
  entryRetryButton: {
    backgroundColor: colors.action.primaryBg,
    borderRadius: 12,
    minHeight: 44,
    paddingHorizontal: 24,
    justifyContent: "center",
  },
  entryRetryText: {
    color: colors.action.primaryFg,
    fontWeight: "600",
  },
  entryBackButton: {
    minHeight: 44,
    paddingHorizontal: 24,
    justifyContent: "center",
  },
  audioRecovery: {
    gap: 8,
    marginBottom: 16,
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

  liveCaptionViewport: {
    overflow: "hidden",
  },
  liveCaptionStage: {
    minHeight: 0,
    overflow: "hidden",
    backgroundColor: colors.text.primary,
  },
  liveCaptionStatusText: {
    color: colors.text.inverse,
    opacity: 0.7,
  },
  liveCaptionContextText: {
    color: colors.text.inverse,
    opacity: 0.7,
  },
  liveCaptionCurrentText: {
    color: colors.text.inverse,
  },
  liveCaptionEpisodeText: {
    color: colors.text.inverse,
    opacity: 0.7,
  },
  primaryActionText: {
    color: colors.text.primary,
  },
}));
