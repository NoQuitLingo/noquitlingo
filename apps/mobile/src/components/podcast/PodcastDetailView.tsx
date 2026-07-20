import {
  View,
  Text,
  Image,
  TouchableOpacity,
  Pressable,
  ScrollView,
  ActivityIndicator,
  TextInput,
  StyleSheet,
} from "react-native";
import { LegendList } from "@legendapp/list/react-native";
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import type { TextStyle, ViewStyle } from "react-native";
import type {
  FeedDetailResponse,
  PodcastEpisode,
  PodcastEpisodeProgressFilter,
} from "@lumoralingo/api";
import {
  Play,
  Pause,
  Check,
  Music,
  Plus,
  CheckCircle2,
  Heart,
  Info,
  ListPlus,
  ExternalLink,
  Search,
  MinusCircle,
  AlertCircle,
  CloudOff,
  RotateCcw,
  Download,
  BookOpen,
  RefreshCw,
} from "lucide-react-native";
import { useDownloadStore, usePodcastStore } from "@lumoralingo/store";
import { downloadService } from "../../services/DownloadService";
import { useActiveMobilePersistenceScopeKey } from "../../lib/useActiveMobilePersistenceScopeKey";
import {
  getScopedPodcastActiveDownload,
  selectScopedPodcastDownloads,
} from "../../features/podcast/downloadScope";
import { withFeedImageFallback } from "../../features/podcast/episodeMetadata";
import {
  resolvePodcastArtworkImageUrl,
  resolvePodcastArtworkSourceUrl,
} from "../../features/podcast/podcastHomeHelpers";
import * as Linking from "expo-linking";
import { resolveTranscriptStatus } from "./transcriptStatus";
import { resolveAssetUrl } from "../../utils/navHelpers";
import {
  ACCENT_PRIMARY_HEX,
  ACCENT_PRIMARY_RGB,
  STYLE_BORDER_DEFAULT,
  STYLE_BORDER_PRIMARY,
  STYLE_BORDER_SUBTLE,
  STYLE_TINT_DANGER,
  STYLE_TINT_PRIMARY,
  STYLE_TINT_SUCCESS,
} from "./podcastStyles";
import { colorTokens, rgbaToken } from "../../styles/tokens";
import { getEpisodeCardPresentation } from "./episodeCardPresentation";
import {
  getPodcastTranscriptAction,
  isPodcastTranscriptActionPressDisabled,
} from "../../features/podcast/transcriptionAction";
import { resolvePodcastEpisodeProgress } from "./podcastEpisodeProgress";

interface Props {
  data: FeedDetailResponse;
  isRefreshing?: boolean;
  isRefreshDisabled?: boolean;
  onRefresh?: () => void;
  onSubscribe?: () => void;
  onUnsubscribe?: () => void;
  isSubscribing?: boolean;
  isUnsubscribing?: boolean;
  onPlayEpisode: (episode: PodcastEpisode) => void;
  onIntensiveEpisode?: (episode: PodcastEpisode) => void;
  favoriteEpisodeIds?: Set<number>;
  favoriteLoading?: Record<number, boolean>;
  onToggleFavorite?: (episodeId: number, nextFavorite: boolean) => void;
  onAddToPlaylist?: (episodeId: number) => void;
  query?: string;
  onQueryChange?: (query: string) => void;
  progressFilter: PodcastEpisodeProgressFilter;
  onProgressFilterChange: (filter: PodcastEpisodeProgressFilter) => void;
  totalEpisodes?: number;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  transcriptStatus?: Record<number, string>;
  currentEpisodeId?: number | null;
  isCurrentEpisodePlaying?: boolean;
  isCurrentEpisodeBuffering?: boolean;
  currentPositionSeconds?: number;
  currentDurationSeconds?: number;
}

interface SwipeActionItem {
  key: string;
  icon: ReactNode;
  onPress: () => void;
  style?: ViewStyle;
  disabled?: boolean;
}

interface TranscriptMeta {
  label: string;
  icon: React.ComponentType<{ size?: number; color?: string }>;
  iconColor: string;
  labelColor: string;
  badgeStyle: ViewStyle;
  actionStyle: ViewStyle;
}

interface EpisodeDownloadState {
  status?: string;
  progress?: number;
}

interface PodcastEpisodeRowProps {
  item: PodcastEpisode;
  feedImageUrl?: string;
  feedImageSourceUrl?: string;
  transcriptStatus?: string;
  isCurrentEpisode: boolean;
  isCurrentEpisodePlaying: boolean;
  isCurrentEpisodeBuffering: boolean;
  currentPositionSeconds?: number;
  currentDurationSeconds?: number;
  isOffline: boolean;
  activeDownload?: EpisodeDownloadState;
  isFavorite?: boolean;
  isFavoriteLoading?: boolean;
  onPlayEpisode: (episode: PodcastEpisode) => void;
  onIntensiveEpisode?: (episode: PodcastEpisode) => void;
  onToggleFavorite?: (episodeId: number, nextFavorite: boolean) => void;
  onAddToPlaylist?: (episodeId: number) => void;
}

const stripHtml = (value?: string) => (value || "").replace(/<[^>]*>/g, "");
const ICON_DANGER = colorTokens.status.error;
const ICON_INVERSE = colorTokens.text.inverse;
const ICON_MUTED = colorTokens.text.muted;
const ICON_PRIMARY = colorTokens.text.primary;
const ICON_SUCCESS = colorTokens.status.success;

interface PodcastSubscriptionActionProps {
  title: string;
  isSubscribed: boolean;
  isSubscribing?: boolean;
  isUnsubscribing?: boolean;
  onSubscribe?: () => void;
  onUnsubscribe?: () => void;
}

export function PodcastSubscriptionAction({
  title,
  isSubscribed,
  isSubscribing = false,
  isUnsubscribing = false,
  onSubscribe,
  onUnsubscribe,
}: PodcastSubscriptionActionProps) {
  const onPress = isSubscribed ? onUnsubscribe : onSubscribe;
  if (!onPress) {
    return null;
  }

  const isPending = isSubscribed ? isUnsubscribing : isSubscribing;
  const accessibilityLabel = isSubscribed
    ? `Unsubscribe from ${title}`
    : `Subscribe to ${title}`;

  return (
    <Pressable
      onPress={onPress}
      disabled={isPending}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ busy: isPending, disabled: isPending }}
      className="flex-row items-center"
      style={[
        styles.subscriptionAction,
        isSubscribed ? STYLE_TINT_SUCCESS : STYLE_TINT_PRIMARY,
        isPending ? styles.disabledAction : undefined,
      ]}
    >
      {isPending ? (
        <ActivityIndicator
          size="small"
          color={isSubscribed ? ICON_SUCCESS : ACCENT_PRIMARY_HEX}
        />
      ) : isSubscribed ? (
        <>
          <Check size={12} color={ICON_SUCCESS} />
          <Text className="ml-1 text-status-success-fg text-[10px] font-bold uppercase">
            Subscribed
          </Text>
        </>
      ) : (
        <>
          <Plus size={12} color={ACCENT_PRIMARY_HEX} />
          <Text className="ml-1 text-action-primary-bg text-[10px] font-bold uppercase">
            Subscribe
          </Text>
        </>
      )}
    </Pressable>
  );
}

const formatDurationLabel = (seconds?: number) => {
  if (!seconds || seconds <= 0) return "";
  const hours = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins} min`;
};

const formatDateLabel = (dateStr?: string) => {
  if (!dateStr) return "";
  return new Date(dateStr).toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
};

const getTranscriptMeta = (status?: string): TranscriptMeta => {
  const normalized = resolveTranscriptStatus(status);
  if (normalized === "completed") {
    return {
      label: "Transcript Ready",
      icon: CheckCircle2,
      iconColor: ICON_SUCCESS,
      labelColor: ICON_SUCCESS,
      badgeStyle: STYLE_TINT_SUCCESS,
      actionStyle: STYLE_TINT_SUCCESS,
    };
  }
  if (normalized === "pending" || normalized === "processing") {
    return {
      label: "Transcribing",
      icon: Info,
      iconColor: ACCENT_PRIMARY_HEX,
      labelColor: ACCENT_PRIMARY_HEX,
      badgeStyle: STYLE_TINT_PRIMARY,
      actionStyle: STYLE_TINT_PRIMARY,
    };
  }
  if (normalized === "failed") {
    return {
      label: "Transcript Failed",
      icon: AlertCircle,
      iconColor: ICON_DANGER,
      labelColor: ICON_DANGER,
      badgeStyle: STYLE_TINT_DANGER,
      actionStyle: STYLE_TINT_DANGER,
    };
  }
  return {
    label: "No Transcript",
    icon: MinusCircle,
    iconColor: ICON_MUTED,
    labelColor: ICON_MUTED,
    badgeStyle: {},
    actionStyle: {},
  };
};

const styles = StyleSheet.create({
  subscriptionAction: {
    alignItems: "center",
    borderRadius: 8,
    borderWidth: 1,
    flexDirection: "row",
    minHeight: 28,
    paddingHorizontal: 8,
  },
  disabledAction: {
    opacity: 0.6,
  },
  episodeCardShadow: {
    shadowColor: colorTokens.text.primary,
    shadowOpacity: 0.05,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 1,
  },
  descriptionScroll: {
    maxHeight: 180,
  },
});

const LIST_CONTENT_CONTAINER_STYLE = { paddingBottom: 24 };

const PROGRESS_FILTER_OPTIONS: Array<{
  value: PodcastEpisodeProgressFilter;
  label: string;
}> = [
  { value: "all", label: "All" },
  { value: "unfinished", label: "Unfinished" },
  { value: "finished", label: "Finished" },
];

function EpisodeCoverPlayButton({
  imageUrl,
  isCurrent,
  isPlaying,
  isBuffering,
  isFinished,
  isDownloading,
  onPress,
}: {
  imageUrl?: string;
  isCurrent: boolean;
  isPlaying: boolean;
  isBuffering: boolean;
  isFinished: boolean;
  isDownloading: boolean;
  onPress: () => void;
}) {
  return (
    <TouchableOpacity
      onPress={onPress}
      disabled={isDownloading}
      accessibilityState={{ busy: isDownloading || isBuffering }}
      activeOpacity={0.9}
      className="relative h-10 w-10 overflow-hidden rounded-xl border"
      style={
        isCurrent
          ? { borderColor: rgbaToken(ACCENT_PRIMARY_RGB, 0.5) }
          : STYLE_BORDER_DEFAULT
      }
    >
      {imageUrl ? (
        <Image source={{ uri: imageUrl }} className="h-full w-full" />
      ) : (
        <View className="h-full w-full items-center justify-center bg-surface-raised">
          <Music size={14} color={ICON_MUTED} />
        </View>
      )}

      <View
        className="absolute inset-0 items-center justify-center"
        style={{
          backgroundColor: isCurrent
            ? rgbaToken(ACCENT_PRIMARY_RGB, 0.35)
            : rgbaToken(ACCENT_PRIMARY_RGB, 0.55),
        }}
      >
        {isDownloading ? (
          <ActivityIndicator size="small" color={ICON_INVERSE} />
        ) : isBuffering ? (
          <ActivityIndicator size="small" color={ICON_INVERSE} />
        ) : isPlaying ? (
          <Pause size={14} color={ICON_INVERSE} fill={ICON_INVERSE} />
        ) : isFinished ? (
          <Check size={14} color={ICON_SUCCESS} strokeWidth={3} />
        ) : (
          <Play size={14} color={ICON_INVERSE} fill={ICON_INVERSE} />
        )}
      </View>
    </TouchableOpacity>
  );
}

export const PodcastEpisodeRow = memo(function PodcastEpisodeRow({
  item,
  feedImageUrl,
  feedImageSourceUrl,
  transcriptStatus,
  isCurrentEpisode,
  isCurrentEpisodePlaying,
  isCurrentEpisodeBuffering,
  currentPositionSeconds,
  currentDurationSeconds,
  isOffline,
  activeDownload,
  isFavorite,
  isFavoriteLoading,
  onPlayEpisode,
  onIntensiveEpisode,
  onToggleFavorite,
  onAddToPlaylist,
}: PodcastEpisodeRowProps) {
  const playableEpisode = withFeedImageFallback(
    item,
    feedImageUrl,
    feedImageSourceUrl,
  );
  const mergedTranscriptStatus = transcriptStatus || item.transcript_status;
  const transcriptMeta = getTranscriptMeta(mergedTranscriptStatus);
  const transcriptAction = getPodcastTranscriptAction(mergedTranscriptStatus);
  const TranscriptIcon = transcriptMeta.icon;
  const livePositionMillis = usePodcastStore((state) =>
    state.currentEpisode?.id === item.id ? state.position : undefined,
  );
  const liveDurationMillis = usePodcastStore((state) =>
    state.currentEpisode?.id === item.id ? state.duration : undefined,
  );
  const livePositionSeconds =
    typeof livePositionMillis === "number" &&
    Number.isFinite(livePositionMillis)
      ? livePositionMillis / 1000
      : currentPositionSeconds;
  const liveDurationSeconds =
    typeof liveDurationMillis === "number" &&
    Number.isFinite(liveDurationMillis) &&
    liveDurationMillis > 1
      ? liveDurationMillis / 1000
      : currentDurationSeconds;

  const { effectivePosition, progressPercent, isFinished } =
    resolvePodcastEpisodeProgress({
      episode: item,
      isCurrentEpisode,
      currentPositionSeconds: livePositionSeconds,
      currentDurationSeconds: liveDurationSeconds,
    });

  const isDownloading = activeDownload?.status === "downloading";
  const isDownloadError = activeDownload?.status === "error";
  const actions: SwipeActionItem[] = [];
  const cardPresentation = getEpisodeCardPresentation(
    isCurrentEpisode,
    isFinished,
    styles.episodeCardShadow,
  );

  if (onToggleFavorite) {
    actions.push({
      key: "favorite",
      icon: isFavoriteLoading ? (
        <ActivityIndicator size="small" color={ACCENT_PRIMARY_HEX} />
      ) : (
        <Heart
          size={16}
          color={isFavorite ? ICON_DANGER : ICON_MUTED}
          fill={isFavorite ? ICON_DANGER : "none"}
        />
      ),
      onPress: () => {
        onToggleFavorite(item.id, !isFavorite);
      },
      style: isFavorite && !isFavoriteLoading ? STYLE_TINT_DANGER : undefined,
      disabled: !!isFavoriteLoading,
    });
  }

  if (onAddToPlaylist) {
    actions.push({
      key: "playlist",
      icon: <ListPlus size={16} color={ICON_MUTED} />,
      onPress: () => {
        onAddToPlaylist(item.id);
      },
    });
  }

  if (onIntensiveEpisode) {
    actions.push({
      key: "intensive",
      icon:
        mergedTranscriptStatus === "pending" ||
        mergedTranscriptStatus === "processing" ? (
          <ActivityIndicator size="small" color={ACCENT_PRIMARY_HEX} />
        ) : (
          <BookOpen size={16} color={transcriptMeta.iconColor} />
        ),
      onPress: () => {
        onIntensiveEpisode(item);
      },
      style: transcriptMeta.actionStyle,
      disabled: isPodcastTranscriptActionPressDisabled(transcriptAction),
    });
  }

  if (isOffline) {
    actions.push({
      key: "remove-download",
      icon: <CloudOff size={16} color={ICON_SUCCESS} />,
      onPress: () => {
        void downloadService.deleteDownload(item.id);
      },
      style: STYLE_TINT_PRIMARY,
    });
  } else if (isDownloading) {
    actions.push({
      key: "cancel-download",
      icon: <ActivityIndicator size="small" color={ACCENT_PRIMARY_HEX} />,
      onPress: () => {
        void downloadService.cancelDownload(item.id);
      },
      style: STYLE_TINT_PRIMARY,
    });
  } else if (
    activeDownload?.status === "error" ||
    activeDownload?.status === "paused"
  ) {
    actions.push({
      key: "retry-download",
      icon: <RotateCcw size={16} color={ICON_DANGER} />,
      onPress: () => {
        void downloadService.retryDownload(item.id);
      },
      style: STYLE_TINT_DANGER,
    });
  } else {
    actions.push({
      key: "download",
      icon: <Download size={16} color={ICON_MUTED} />,
      onPress: () => {
        void downloadService.downloadEpisode(playableEpisode);
      },
    });
  }

  return (
    <TouchableOpacity
      className="mx-4 mb-1.5"
      activeOpacity={0.9}
      onPress={() => onPlayEpisode(playableEpisode)}
    >
      <View
        className={cardPresentation.className}
        style={cardPresentation.style}
      >
        <View className="flex-row items-center gap-3">
          <EpisodeCoverPlayButton
            imageUrl={playableEpisode.image_url || feedImageUrl}
            isCurrent={isCurrentEpisode}
            isPlaying={isCurrentEpisode && isCurrentEpisodePlaying}
            isBuffering={isCurrentEpisode && isCurrentEpisodeBuffering}
            isFinished={isFinished}
            isDownloading={isDownloading}
            onPress={() => onPlayEpisode(playableEpisode)}
          />

          <View className="flex-1 min-w-0">
            <View className="flex-row items-start">
              <Text
                className={`flex-1 mb-1.5 text-sm font-medium leading-snug ${
                  isCurrentEpisode
                    ? "text-action-primary-bg"
                    : isFinished
                      ? "text-text-muted"
                      : "text-text-primary"
                }`}
                numberOfLines={2}
              >
                {item.title}
              </Text>
            </View>

            <View className="flex-row flex-wrap items-center gap-2">
              {formatDateLabel(item.published_at) ? (
                <Text className="text-text-muted text-[10px] font-mono uppercase tracking-wider">
                  {formatDateLabel(item.published_at)}
                </Text>
              ) : null}
              {formatDurationLabel(item.duration_seconds) ? (
                <Text className="text-text-muted text-[10px] font-mono uppercase tracking-wider">
                  {formatDurationLabel(item.duration_seconds)}
                </Text>
              ) : null}
              {isOffline ? (
                <View
                  className="flex-row items-center rounded-md border bg-surface-raised px-2 py-0.5"
                  style={[STYLE_BORDER_DEFAULT, STYLE_TINT_SUCCESS]}
                >
                  <CloudOff size={10} color={ICON_SUCCESS} />
                  <Text className="ml-1 text-status-success-fg text-[10px] font-mono uppercase">
                    Offline
                  </Text>
                </View>
              ) : null}
              {!isFinished && effectivePosition > 0 ? (
                <Text className="ml-auto text-action-primary-bg text-[10px] font-mono uppercase tracking-wider">
                  {progressPercent}% COMPLETE
                </Text>
              ) : null}
            </View>

            {isDownloading ? (
              <Text className="mt-1 text-action-primary-bg text-[10px] font-mono uppercase tracking-wider">
                DOWNLOADING {Math.round((activeDownload?.progress || 0) * 100)}%
              </Text>
            ) : isDownloadError ? (
              <Text className="mt-1 text-status-error-fg text-[10px] font-mono uppercase tracking-wider">
                DOWNLOAD FAILED
              </Text>
            ) : null}
          </View>
        </View>

        <View className="mt-2 flex-row items-center">
          <View
            className="rounded-md border bg-surface-raised px-2 py-0.5 flex-row items-center"
            style={[STYLE_BORDER_DEFAULT, transcriptMeta.badgeStyle]}
          >
            <TranscriptIcon size={11} color={transcriptMeta.iconColor} />
            <Text
              className="ml-1 text-[10px] font-mono uppercase"
              style={{ color: transcriptMeta.labelColor } as TextStyle}
            >
              {transcriptMeta.label}
            </Text>
          </View>
          <View className="ml-auto flex-row items-center gap-1.5">
            {actions.map((action) => (
              <TouchableOpacity
                key={action.key}
                onPress={(e) => {
                  e.stopPropagation();
                  action.onPress();
                }}
                disabled={action.disabled}
                activeOpacity={action.key === "favorite" ? 1 : undefined}
                className={`h-9 w-9 items-center justify-center rounded-lg border bg-surface-raised ${
                  action.disabled && action.key !== "favorite"
                    ? "opacity-50"
                    : ""
                }`}
                style={[STYLE_BORDER_DEFAULT, action.style]}
              >
                {action.icon}
              </TouchableOpacity>
            ))}
          </View>
        </View>

        {effectivePosition > 0 && !isFinished ? (
          <View className="mt-2 h-1 rounded-full bg-surface-raised overflow-hidden">
            <View
              className="h-full bg-action-primary-bg"
              style={{ width: `${progressPercent}%` }}
            />
          </View>
        ) : null}
      </View>
    </TouchableOpacity>
  );
}, areEpisodeRowsEqual);

function areEpisodeRowsEqual(
  prev: PodcastEpisodeRowProps,
  next: PodcastEpisodeRowProps,
) {
  return (
    prev.item === next.item &&
    prev.feedImageUrl === next.feedImageUrl &&
    prev.feedImageSourceUrl === next.feedImageSourceUrl &&
    prev.transcriptStatus === next.transcriptStatus &&
    prev.isCurrentEpisode === next.isCurrentEpisode &&
    prev.isCurrentEpisodePlaying === next.isCurrentEpisodePlaying &&
    prev.isCurrentEpisodeBuffering === next.isCurrentEpisodeBuffering &&
    prev.currentPositionSeconds === next.currentPositionSeconds &&
    prev.currentDurationSeconds === next.currentDurationSeconds &&
    prev.isOffline === next.isOffline &&
    prev.activeDownload === next.activeDownload &&
    prev.isFavorite === next.isFavorite &&
    prev.isFavoriteLoading === next.isFavoriteLoading
  );
}

export const PodcastDetailView = ({
  data,
  isRefreshing,
  isRefreshDisabled,
  onRefresh,
  onSubscribe,
  onUnsubscribe,
  isSubscribing,
  isUnsubscribing,
  onPlayEpisode,
  onIntensiveEpisode,
  favoriteEpisodeIds,
  favoriteLoading,
  onToggleFavorite,
  onAddToPlaylist,
  query,
  onQueryChange,
  progressFilter,
  onProgressFilterChange,
  totalEpisodes,
  hasMore,
  loadingMore,
  onLoadMore,
  transcriptStatus,
  currentEpisodeId,
  isCurrentEpisodePlaying,
  isCurrentEpisodeBuffering,
  currentPositionSeconds,
  currentDurationSeconds,
}: Props) => {
  const { feed, episodes, is_subscribed } = data;
  const feedArtworkUrl = resolvePodcastArtworkImageUrl(feed, resolveAssetUrl);
  const feedImageSourceUrl = resolvePodcastArtworkSourceUrl(feed);
  const [localSearchInput, setLocalSearchInput] = useState("");
  const [descriptionExpanded, setDescriptionExpanded] = useState(false);
  const offlineDownloads = useDownloadStore((s) => s.downloads);
  const activeDownloads = useDownloadStore((s) => s.activeDownloads);
  const downloadScopeKey = useActiveMobilePersistenceScopeKey();
  const scopedOfflineDownloads = useMemo(
    () => selectScopedPodcastDownloads(offlineDownloads, downloadScopeKey),
    [downloadScopeKey, offlineDownloads],
  );
  const offlineEpisodeIds = useMemo(
    () => new Set(scopedOfflineDownloads.map((item) => item.episode.id)),
    [scopedOfflineDownloads],
  );

  const searchInput = typeof query === "string" ? query : localSearchInput;
  const normalizedQuery = searchInput.trim().toLowerCase();
  const feedDescription = stripHtml(feed.description).trim();
  const canExpandFeedDescription = feedDescription.length > 180;

  useEffect(() => {
    setDescriptionExpanded(false);
  }, [feed.id]);

  const visibleEpisodes = useMemo(() => {
    if (onQueryChange) return episodes;
    if (!normalizedQuery) return episodes;
    return episodes.filter((episode) => {
      const title = (episode.title || "").toLowerCase();
      const description = stripHtml(episode.description).toLowerCase();
      return (
        title.includes(normalizedQuery) || description.includes(normalizedQuery)
      );
    });
  }, [episodes, normalizedQuery, onQueryChange]);

  const totalCount = totalEpisodes || episodes.length;
  const emptyMessage = normalizedQuery
    ? "No episodes match this keyword."
    : progressFilter === "unfinished"
      ? "No unfinished episodes in this feed."
      : progressFilter === "finished"
        ? "No finished episodes in this feed."
        : "No episodes available in this feed.";

  const renderHeader = () => (
    <View className="p-3 pb-2">
      <View
        className="relative mb-3 rounded-2xl border bg-surface-card p-3"
        style={STYLE_BORDER_DEFAULT}
      >
        {onRefresh ? (
          <TouchableOpacity
            onPress={onRefresh}
            disabled={!!isRefreshDisabled || !!isRefreshing}
            className="absolute right-3 top-3 z-10 h-9 w-9 items-center justify-center rounded-full border bg-surface-raised"
            style={STYLE_BORDER_DEFAULT}
            accessibilityLabel={
              isRefreshing ? "Refreshing podcast" : "Refresh podcast"
            }
          >
            {isRefreshing ? (
              <ActivityIndicator size="small" color={ICON_MUTED} />
            ) : (
              <RefreshCw size={15} color={ICON_MUTED} />
            )}
          </TouchableOpacity>
        ) : null}

        <View className="mb-3 flex-row">
          <Image
            source={{
              uri: feedArtworkUrl || "https://via.placeholder.com/150",
            }}
            className="h-20 w-20 rounded-xl bg-surface-card"
          />

          <View className="ml-3 flex-1 justify-center pr-10">
            <Text
              className="mb-1 text-text-primary text-lg font-bold font-serif"
              numberOfLines={2}
            >
              {feed.title}
            </Text>
            {feed.author ? (
              <Text className="text-text-secondary text-xs font-mono uppercase">
                {feed.author}
              </Text>
            ) : null}

            <View className="mt-2 flex-row items-center flex-wrap gap-1.5">
              <View
                className="rounded-md border bg-surface-raised px-2 py-1"
                style={[STYLE_BORDER_DEFAULT, STYLE_TINT_PRIMARY]}
              >
                <Text className="text-action-primary-bg text-[10px] font-mono uppercase">
                  {totalCount} episodes
                </Text>
              </View>
              {offlineEpisodeIds.size > 0 ? (
                <View
                  className="flex-row items-center rounded-md border bg-surface-raised px-2 py-1"
                  style={[STYLE_BORDER_DEFAULT, STYLE_TINT_SUCCESS]}
                >
                  <CloudOff size={11} color={ICON_SUCCESS} />
                  <Text className="ml-1 text-status-success-fg text-[10px] font-mono uppercase">
                    {offlineEpisodeIds.size} offline
                  </Text>
                </View>
              ) : null}
              <PodcastSubscriptionAction
                title={feed.title}
                isSubscribed={is_subscribed}
                isSubscribing={isSubscribing}
                isUnsubscribing={isUnsubscribing}
                onSubscribe={onSubscribe}
                onUnsubscribe={onUnsubscribe}
              />
            </View>
          </View>
        </View>

        {feed.website_url ? (
          <View className="flex-row flex-wrap gap-2">
            <TouchableOpacity
              className="flex-row items-center rounded-xl border bg-surface-raised px-2.5 py-1.5"
              style={STYLE_BORDER_DEFAULT}
              onPress={() => Linking.openURL(feed.website_url || "")}
            >
              <ExternalLink size={13} color={ICON_MUTED} />
              <Text className="ml-1.5 text-text-secondary text-[10px] font-bold uppercase">
                Website
              </Text>
            </TouchableOpacity>
          </View>
        ) : null}

        {feedDescription ? (
          <View className="mt-3">
            {canExpandFeedDescription && descriptionExpanded ? (
              <ScrollView
                nestedScrollEnabled
                showsVerticalScrollIndicator
                style={styles.descriptionScroll}
              >
                <Text className="text-text-secondary text-sm leading-relaxed">
                  {feedDescription}
                </Text>
              </ScrollView>
            ) : (
              <Text
                className="text-text-secondary text-sm leading-relaxed"
                numberOfLines={canExpandFeedDescription ? 3 : undefined}
              >
                {feedDescription}
              </Text>
            )}
            {canExpandFeedDescription ? (
              <TouchableOpacity
                className="mt-1 self-start"
                onPress={() => setDescriptionExpanded((prev) => !prev)}
              >
                <Text className="text-action-primary-bg text-[10px] font-bold uppercase tracking-wider">
                  {descriptionExpanded ? "Show less" : "Show more"}
                </Text>
              </TouchableOpacity>
            ) : null}
          </View>
        ) : null}
      </View>

      <View
        className="mb-2 flex-row items-center justify-between border-b pb-2"
        style={STYLE_BORDER_SUBTLE}
      >
        <Text className="text-text-primary font-bold uppercase text-xs tracking-wider">
          Episodes ({visibleEpisodes.length}/{totalCount})
        </Text>
        <View className="flex-row items-center">
          <Info size={12} color={ICON_MUTED} />
          <Text className="ml-1 text-text-muted text-[10px] font-mono uppercase">
            RSS limit
          </Text>
        </View>
      </View>

      <View
        className="mb-2 flex-row items-center rounded-xl border bg-surface-card px-3 py-2.5"
        style={STYLE_BORDER_DEFAULT}
      >
        <Search size={14} color={ICON_MUTED} />
        <TextInput
          value={searchInput}
          underlineColorAndroid="transparent"
          style={{ paddingVertical: 0, borderWidth: 0 }}
          onChangeText={(next) => {
            if (onQueryChange) {
              onQueryChange(next);
              return;
            }
            setLocalSearchInput(next);
          }}
          placeholder="Search episodes by keyword"
          placeholderTextColor={ICON_MUTED}
          className="ml-2 flex-1 text-text-primary text-sm"
        />
      </View>

      <View className="mb-2 flex-row flex-wrap items-center gap-2">
        {PROGRESS_FILTER_OPTIONS.map(({ value, label }) => {
          const isActive = progressFilter === value;
          return (
            <TouchableOpacity
              key={value}
              onPress={() => onProgressFilterChange(value)}
              className="rounded-full border px-3 py-1.5"
              style={
                isActive
                  ? [STYLE_BORDER_PRIMARY, STYLE_TINT_PRIMARY]
                  : STYLE_BORDER_DEFAULT
              }
            >
              <Text
                className={`text-[10px] font-mono uppercase tracking-wider ${
                  isActive ? "text-action-primary-bg" : "text-text-muted"
                }`}
              >
                {label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {normalizedQuery ? (
        <Text className="mb-2 text-text-muted text-[10px] font-mono uppercase">
          Search: "{normalizedQuery}"
        </Text>
      ) : null}
    </View>
  );

  const keyExtractor = useCallback(
    (item: PodcastEpisode) => String(item.guid || item.id),
    [],
  );

  const listExtraData = useMemo(
    () => ({
      currentEpisodeId,
      isCurrentEpisodePlaying: Boolean(isCurrentEpisodePlaying),
      isCurrentEpisodeBuffering: Boolean(isCurrentEpisodeBuffering),
      offlineEpisodeIds,
      activeDownloads,
      favoriteEpisodeIds,
      favoriteLoading,
    }),
    [
      activeDownloads,
      currentEpisodeId,
      favoriteEpisodeIds,
      favoriteLoading,
      isCurrentEpisodeBuffering,
      isCurrentEpisodePlaying,
      offlineEpisodeIds,
    ],
  );

  const renderEpisodeItem = useCallback(
    ({ item }: { item: PodcastEpisode }) => {
      const isCurrentEpisode = currentEpisodeId === item.id;
      return (
        <PodcastEpisodeRow
          item={item}
          feedImageUrl={feedArtworkUrl}
          feedImageSourceUrl={feedImageSourceUrl}
          transcriptStatus={transcriptStatus?.[item.id]}
          isCurrentEpisode={isCurrentEpisode}
          isCurrentEpisodePlaying={
            isCurrentEpisode && Boolean(isCurrentEpisodePlaying)
          }
          isCurrentEpisodeBuffering={
            isCurrentEpisode && Boolean(isCurrentEpisodeBuffering)
          }
          currentPositionSeconds={currentPositionSeconds}
          currentDurationSeconds={currentDurationSeconds}
          isOffline={offlineEpisodeIds.has(item.id)}
          activeDownload={getScopedPodcastActiveDownload(
            activeDownloads,
            item.id,
            downloadScopeKey,
          )}
          isFavorite={favoriteEpisodeIds?.has(item.id)}
          isFavoriteLoading={!!favoriteLoading?.[item.id]}
          onPlayEpisode={onPlayEpisode}
          onIntensiveEpisode={onIntensiveEpisode}
          onToggleFavorite={onToggleFavorite}
          onAddToPlaylist={onAddToPlaylist}
        />
      );
    },
    [
      activeDownloads,
      currentDurationSeconds,
      currentEpisodeId,
      currentPositionSeconds,
      downloadScopeKey,
      favoriteEpisodeIds,
      favoriteLoading,
      feedArtworkUrl,
      feedImageSourceUrl,
      isCurrentEpisodeBuffering,
      isCurrentEpisodePlaying,
      offlineEpisodeIds,
      onAddToPlaylist,
      onIntensiveEpisode,
      onPlayEpisode,
      onToggleFavorite,
      transcriptStatus,
    ],
  );

  return (
    <LegendList<PodcastEpisode>
      data={visibleEpisodes}
      keyExtractor={keyExtractor}
      ListHeaderComponent={renderHeader()}
      extraData={listExtraData}
      contentContainerStyle={LIST_CONTENT_CONTAINER_STYLE}
      recycleItems
      maintainVisibleContentPosition={false}
      drawDistance={900}
      estimatedItemSize={150}
      ListEmptyComponent={
        <View className="px-6 py-8">
          <Text className="text-center text-text-muted text-sm">
            {emptyMessage}
          </Text>
        </View>
      }
      ListFooterComponent={
        hasMore ? (
          <View className="px-4 pt-3">
            <TouchableOpacity
              onPress={onLoadMore}
              disabled={!!loadingMore}
              className="flex-row items-center justify-center rounded-xl border bg-surface-card px-4 py-3"
              style={STYLE_BORDER_DEFAULT}
            >
              {loadingMore ? (
                <ActivityIndicator size="small" color={ICON_MUTED} />
              ) : null}
              <Text className="ml-2 text-text-primary text-xs font-mono uppercase">
                {loadingMore ? "Loading..." : "Load more episodes"}
              </Text>
            </TouchableOpacity>
          </View>
        ) : null
      }
      renderItem={renderEpisodeItem}
    />
  );
};
