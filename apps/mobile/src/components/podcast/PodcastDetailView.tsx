import {
  View,
  Text,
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
import type { TextStyle } from "react-native";
import type {
  FeedDetailResponse,
  PodcastEpisode,
  PodcastEpisodeProgressFilter,
} from "@lumoralingo/api";
import {
  Play,
  Pause,
  Check,
  Plus,
  CheckCircle2,
  Heart,
  Info,
  ListPlus,
  ExternalLink,
  Search,
  MinusCircle,
  AlertCircle,
  CheckCheck,
  RotateCcw,
  Download,
  BookOpen,
  RefreshCw,
} from "lucide-react-native";
import { useDownloadStore, usePodcastStore } from "@lumoralingo/store";
import { useI18n } from "@lumoralingo/i18n/react";
import { downloadService } from "../../services/DownloadService";
import { useActiveMobilePersistenceScopeKey } from "../../lib/useActiveMobilePersistenceScopeKey";
import {
  getScopedPodcastActiveDownload,
  selectScopedPodcastDownloads,
} from "../../features/podcast/downloadScope";
import { withFeedImageFallback } from "../../features/podcast/episodeMetadata";
import { PodcastArtworkImage } from "../../features/podcast/PodcastArtworkImage";
import {
  resolvePodcastArtworkImageUrl,
  resolvePodcastArtworkSourceUrl,
} from "../../features/podcast/podcastHomeHelpers";
import * as Linking from "expo-linking";
import { resolveTranscriptStatus } from "./transcriptStatus";
import { resolveAssetUrl } from "../../utils/navHelpers";
import { usePodcastStyles } from "./podcastStyles";
import { rgbaToken } from "../../styles/tokens";
import {
  getPodcastTranscriptAction,
  isPodcastTranscriptActionPressDisabled,
} from "../../features/podcast/transcriptionAction";
import { resolvePodcastEpisodeProgress } from "./podcastEpisodeProgress";
import {
  useMobileTheme,
  useThemedStyles,
  useThemedValue,
} from "../../theme/mobileThemeContext";
import {
  createThemedStyles,
  createThemedValues,
} from "../../theme/mobileTheme";

interface Props {
  data: FeedDetailResponse;
  isRefreshing?: boolean;
  isUpdating?: boolean;
  updateFailed?: boolean;
  onRetryUpdate?: () => void;
  isRefreshDisabled?: boolean;
  onRefresh?: () => void;
  onSubscribe?: () => void;
  isSubscribing?: boolean;
  onPlayEpisode: (episode: PodcastEpisode) => void;
  onDownloadEpisode?: (episode: PodcastEpisode) => void;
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
  loadMoreFailed?: boolean;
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
  accessibilityLabel: string;
  icon: ReactNode;
  onPress: () => void;
  disabled?: boolean;
}

interface TranscriptMeta {
  label: string;
  icon: React.ComponentType<{ size?: number; color?: string }>;
  iconColor: string;
  labelColor: string;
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
  /** Optional presentational action for isolated previews or host-owned downloads. */
  downloadActionOverride?: SwipeActionItem;
  isFavorite?: boolean;
  isFavoriteLoading?: boolean;
  onPlayEpisode: (episode: PodcastEpisode) => void;
  onDownloadEpisode?: (episode: PodcastEpisode) => void;
  onIntensiveEpisode?: (episode: PodcastEpisode) => void;
  onToggleFavorite?: (episodeId: number, nextFavorite: boolean) => void;
  onAddToPlaylist?: (episodeId: number) => void;
}

const stripHtml = (value?: string) => (value || "").replace(/<[^>]*>/g, "");

interface PodcastSubscriptionActionProps {
  title: string;
  isSubscribed: boolean;
  isSubscribing?: boolean;
  onSubscribe?: () => void;
}

export function PodcastSubscriptionAction({
  title,
  isSubscribed,
  isSubscribing = false,
  onSubscribe,
}: PodcastSubscriptionActionProps) {
  const { ACCENT_PRIMARY_HEX, STYLE_TINT_PRIMARY } = usePodcastStyles();
  const { t } = useI18n();
  const themedStyles = useThemedStyles(styles);
  if (isSubscribed || !onSubscribe) {
    return null;
  }

  return (
    <Pressable
      onPress={onSubscribe}
      disabled={isSubscribing}
      accessibilityRole="button"
      accessibilityLabel={t("podcast:actions.subscribeTo", { title })}
      accessibilityState={{
        busy: isSubscribing,
        disabled: isSubscribing,
      }}
      className="flex-row items-center"
      style={[
        themedStyles.subscriptionAction,
        STYLE_TINT_PRIMARY,
        isSubscribing ? themedStyles.disabledAction : undefined,
      ]}
    >
      {isSubscribing ? (
        <ActivityIndicator size="small" color={ACCENT_PRIMARY_HEX} />
      ) : (
        <>
          <Plus size={12} color={ACCENT_PRIMARY_HEX} />
          <Text className="ml-1 text-action-primary-bg text-[10px] font-bold uppercase">
            {t("podcast:feed.subscribe")}
          </Text>
        </>
      )}
    </Pressable>
  );
}

const getTranscriptMeta = (
  status: string | undefined,
  iconColors: {
    accent: string;
    danger: string;
    muted: string;
    success: string;
  },
  t: ReturnType<typeof useI18n>["t"],
): TranscriptMeta => {
  const normalized = resolveTranscriptStatus(status);
  if (normalized === "completed") {
    return {
      label: t("podcast:feed.transcript.ready"),
      icon: CheckCircle2,
      iconColor: iconColors.success,
      labelColor: iconColors.success,
    };
  }
  if (normalized === "pending" || normalized === "processing") {
    return {
      label: t("podcast:feed.transcript.transcribing"),
      icon: Info,
      iconColor: iconColors.accent,
      labelColor: iconColors.accent,
    };
  }
  if (normalized === "failed") {
    return {
      label: t("podcast:feed.transcript.failed"),
      icon: AlertCircle,
      iconColor: iconColors.danger,
      labelColor: iconColors.danger,
    };
  }
  return {
    label: t("podcast:feed.transcript.none"),
    icon: MinusCircle,
    iconColor: iconColors.muted,
    labelColor: iconColors.muted,
  };
};

const styles = createThemedStyles(({ colors }) => ({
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
  episodeRow: {
    alignItems: "flex-start",
    flexDirection: "row",
    marginHorizontal: 16,
    minHeight: 80,
    paddingHorizontal: 6,
    paddingVertical: 6,
    position: "relative",
  },
  episodeArtworkShell: {
    backgroundColor: colors.surface.raised,
    borderRadius: 10,
    height: 64,
    overflow: "hidden",
    position: "relative",
    width: 64,
  },
  episodeArtwork: {
    height: 64,
    width: 64,
  },
  episodePlayBadge: {
    alignItems: "center",
    backgroundColor: rgbaToken(colors.overlay.scrimRgb, 0.58),
    borderRadius: 999,
    bottom: 4,
    height: 22,
    justifyContent: "center",
    position: "absolute",
    end: 4,
    width: 22,
  },
  episodeBody: {
    flex: 1,
    justifyContent: "space-between",
    marginStart: 10,
    minHeight: 64,
    minWidth: 0,
  },
  episodeCopyAction: {
    minWidth: 0,
  },
  episodeTitle: {
    color: colors.text.primary,
    fontSize: 13,
    fontWeight: "500",
    lineHeight: 16,
  },
  episodeTitleCurrent: {
    color: colors.action.primaryBg,
  },
  episodeTitleFinished: {
    color: colors.text.muted,
  },
  episodeMetadata: {
    color: colors.text.muted,
    fontSize: 10,
    lineHeight: 12,
    marginTop: 2,
  },
  episodeFooter: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: 2,
    minHeight: 28,
  },
  episodeTranscriptStatus: {
    alignItems: "center",
    flex: 1,
    flexDirection: "row",
    marginEnd: 4,
    minWidth: 0,
  },
  episodeTranscriptLabel: {
    fontSize: 9,
    lineHeight: 11,
    marginStart: 4,
  },
  episodeActions: {
    alignSelf: "flex-end",
    flexDirection: "row",
  },
  episodeActionButton: {
    alignItems: "center",
    height: 28,
    justifyContent: "center",
    width: 30,
  },
  episodeProgressTrack: {
    backgroundColor: colors.surface.raised,
    bottom: 0,
    height: 2,
    left: 0,
    overflow: "hidden",
    position: "absolute",
    right: 0,
  },
  episodeProgressFill: {
    backgroundColor: colors.action.primaryBg,
    height: "100%",
  },
  descriptionScroll: {
    maxHeight: 180,
  },
}));

const episodePressRippleByTheme = createThemedValues(({ colors }) => ({
  color: rgbaToken(colors.surface.cardRgb, 0.6),
}));
const EPISODE_ACTION_HIT_SLOP = 7;
const LIST_CONTENT_CONTAINER_STYLE = { paddingBottom: 24 };

const PROGRESS_FILTER_OPTIONS: PodcastEpisodeProgressFilter[] = [
  "all",
  "unfinished",
  "finished",
];

function EpisodeCoverPlayButton({
  imageUrl,
  isPlaying,
  isBuffering,
  isFinished,
  isDownloading,
  onPress,
  testID,
}: {
  imageUrl?: string;
  isPlaying: boolean;
  isBuffering: boolean;
  isFinished: boolean;
  isDownloading: boolean;
  onPress: () => void;
  testID: string;
}) {
  const { colors } = useMobileTheme();
  const episodePressRipple = useThemedValue(episodePressRippleByTheme);
  const themedStyles = useThemedStyles(styles);
  return (
    <Pressable
      accessible={false}
      android_ripple={episodePressRipple}
      onPress={onPress}
      style={themedStyles.episodeArtworkShell}
      testID={`${testID}-artwork-action`}
    >
      <PodcastArtworkImage
        fallbackIconSize={18}
        fallbackTestID={`${testID}-artwork`}
        style={themedStyles.episodeArtwork}
        testID={`${testID}-artwork`}
        uri={imageUrl}
      />
      <View
        style={themedStyles.episodePlayBadge}
        testID={`${testID}-play-badge`}
      >
        {isDownloading || isBuffering ? (
          <ActivityIndicator size="small" color={colors.text.inverse} />
        ) : isPlaying ? (
          <Pause size={12} color={colors.text.inverse} />
        ) : isFinished ? (
          <Check size={12} color={colors.status.success} strokeWidth={3} />
        ) : (
          <Play size={12} color={colors.text.inverse} />
        )}
      </View>
    </Pressable>
  );
}

function EpisodeProgressBar({ progressPercent }: { progressPercent: number }) {
  const themedStyles = useThemedStyles(styles);
  return (
    <View style={themedStyles.episodeProgressTrack}>
      <View
        style={[
          themedStyles.episodeProgressFill,
          { width: `${progressPercent}%` },
        ]}
      />
    </View>
  );
}

const PodcastEpisodeLiveProgress = memo(function PodcastEpisodeLiveProgress({
  currentDurationSeconds,
  currentPositionSeconds,
  episode,
}: {
  currentDurationSeconds?: number;
  currentPositionSeconds?: number;
  episode: PodcastEpisode;
}) {
  const livePositionMillis = usePodcastStore((state) =>
    state.currentEpisode?.id === episode.id ? state.position : undefined,
  );
  const liveDurationMillis = usePodcastStore((state) =>
    state.currentEpisode?.id === episode.id ? state.duration : undefined,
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
      episode,
      isCurrentEpisode: true,
      currentPositionSeconds: livePositionSeconds,
      currentDurationSeconds: liveDurationSeconds,
    });

  if (effectivePosition <= 0 || isFinished) return null;
  return <EpisodeProgressBar progressPercent={progressPercent} />;
});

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
  downloadActionOverride,
  isFavorite,
  isFavoriteLoading,
  onPlayEpisode,
  onDownloadEpisode,
  onIntensiveEpisode,
  onToggleFavorite,
  onAddToPlaylist,
}: PodcastEpisodeRowProps) {
  const { colors } = useMobileTheme();
  const { formatter, t } = useI18n();
  const {
    ACCENT_PRIMARY_HEX,
    STYLE_PODCAST_EPISODE_LIST_ROW,
    STYLE_PODCAST_EPISODE_LIST_ROW_CURRENT,
  } = usePodcastStyles();
  const episodePressRipple = useThemedValue(episodePressRippleByTheme);
  const themedStyles = useThemedStyles(styles);
  const playableEpisode = useMemo(
    () => withFeedImageFallback(item, feedImageUrl, feedImageSourceUrl),
    [feedImageSourceUrl, feedImageUrl, item],
  );
  const mergedTranscriptStatus = transcriptStatus || item.transcript_status;
  const transcriptMeta = getTranscriptMeta(
    mergedTranscriptStatus,
    {
      accent: colors.action.primaryBg,
      danger: colors.status.error,
      muted: colors.text.muted,
      success: colors.status.success,
    },
    t,
  );
  const transcriptAction = getPodcastTranscriptAction(mergedTranscriptStatus);
  const TranscriptIcon = transcriptMeta.icon;
  const { effectivePosition, progressPercent, isFinished } =
    resolvePodcastEpisodeProgress({
      episode: item,
      isCurrentEpisode,
      currentPositionSeconds,
      currentDurationSeconds,
    });

  const isDownloading = activeDownload?.status === "downloading";
  const isDownloadError = activeDownload?.status === "error";
  const episodeStateLabel = isDownloading
    ? t("podcast:feed.episodeState.downloading", {
        progress: formatter.formatNumber(activeDownload?.progress || 0, {
          style: "percent",
          maximumFractionDigits: 0,
        }),
      })
    : isDownloadError
      ? t("podcast:feed.episodeState.downloadFailed")
      : activeDownload?.status === "paused"
        ? t("podcast:feed.episodeState.downloadPaused")
        : isOffline
          ? t("podcast:feed.episodeState.offline")
          : isFinished
            ? t("podcast:feed.episodeState.completed")
            : effectivePosition > 0
              ? t("podcast:feed.episodeState.progress", {
                  progress: formatter.formatNumber(progressPercent / 100, {
                    style: "percent",
                    maximumFractionDigits: 0,
                  }),
                })
              : "";
  const staticMetadataLabels = useMemo(
    () => [
      item.published_at
        ? formatter.formatInstant(item.published_at, {
            year: "numeric",
            month: "short",
            day: "numeric",
          })
        : "",
      item.duration_seconds && item.duration_seconds > 0
        ? formatter.formatDuration(item.duration_seconds, {
            maxUnits: 2,
            unitDisplay: "short",
          })
        : "",
    ],
    [formatter, item.duration_seconds, item.published_at],
  );
  const metadataParts = [...staticMetadataLabels, episodeStateLabel].filter(
    Boolean,
  );
  const metadataLabel = formatter.formatList(metadataParts, {
    style: "short",
    type: "unit",
  });
  const rowTestID = `podcast-detail-episode-row-${item.id}`;
  const actions: SwipeActionItem[] = [];

  if (onToggleFavorite) {
    actions.push({
      key: "favorite",
      accessibilityLabel: t(
        isFavorite
          ? "podcast:actions.removeNamedFromFavorites"
          : "podcast:actions.addNamedToFavorites",
        { title: item.title },
      ),
      icon: isFavoriteLoading ? (
        <ActivityIndicator size="small" color={ACCENT_PRIMARY_HEX} />
      ) : (
        <Heart
          size={15}
          color={isFavorite ? colors.status.error : colors.text.muted}
          fill={isFavorite ? colors.status.error : "none"}
        />
      ),
      onPress: () => {
        onToggleFavorite(item.id, !isFavorite);
      },
      disabled: !!isFavoriteLoading,
    });
  }

  if (onAddToPlaylist) {
    actions.push({
      key: "playlist",
      accessibilityLabel: t("podcast:actions.addNamedToPlaylist", {
        title: item.title,
      }),
      icon: <ListPlus size={15} color={colors.text.muted} />,
      onPress: () => {
        onAddToPlaylist(item.id);
      },
    });
  }

  if (onIntensiveEpisode) {
    actions.push({
      key: "intensive",
      accessibilityLabel: t("podcast:actions.openNamedIntensive", {
        title: item.title,
      }),
      icon:
        mergedTranscriptStatus === "pending" ||
        mergedTranscriptStatus === "processing" ? (
          <ActivityIndicator size="small" color={ACCENT_PRIMARY_HEX} />
        ) : (
          <BookOpen size={15} color={transcriptMeta.iconColor} />
        ),
      onPress: () => {
        onIntensiveEpisode(item);
      },
      disabled: isPodcastTranscriptActionPressDisabled(transcriptAction),
    });
  }

  if (downloadActionOverride) {
    actions.push(downloadActionOverride);
  } else if (isOffline) {
    actions.push({
      key: "remove-download",
      accessibilityLabel: t("podcast:actions.deleteNamedDownload", {
        title: item.title,
      }),
      icon: <CheckCheck size={19} color={colors.status.success} />,
      onPress: () => {
        void downloadService.deleteDownload(item.id);
      },
    });
  } else if (isDownloading) {
    actions.push({
      key: "cancel-download",
      accessibilityLabel: t("podcast:actions.cancelDownload", {
        title: item.title,
      }),
      icon: <ActivityIndicator size="small" color={ACCENT_PRIMARY_HEX} />,
      onPress: () => {
        void downloadService.cancelDownload(item.id);
      },
    });
  } else if (
    activeDownload?.status === "error" ||
    activeDownload?.status === "paused"
  ) {
    actions.push({
      key: "retry-download",
      accessibilityLabel: t("podcast:actions.retryDownload", {
        title: item.title,
      }),
      icon: <RotateCcw size={15} color={colors.status.error} />,
      onPress: () => {
        void downloadService.retryDownload(item.id);
      },
    });
  } else {
    actions.push({
      key: "download",
      accessibilityLabel: t("podcast:actions.downloadNamed", {
        title: item.title,
      }),
      icon: <Download size={15} color={colors.text.muted} />,
      onPress: () => {
        if (onDownloadEpisode) onDownloadEpisode(playableEpisode);
        else void downloadService.downloadEpisode(playableEpisode);
      },
    });
  }

  return (
    <View
      accessibilityState={{ selected: isCurrentEpisode }}
      style={[
        STYLE_PODCAST_EPISODE_LIST_ROW,
        themedStyles.episodeRow,
        isCurrentEpisode ? STYLE_PODCAST_EPISODE_LIST_ROW_CURRENT : null,
      ]}
      testID={rowTestID}
    >
      <EpisodeCoverPlayButton
        imageUrl={playableEpisode.image_url || feedImageUrl}
        isPlaying={isCurrentEpisode && isCurrentEpisodePlaying}
        isBuffering={isCurrentEpisode && isCurrentEpisodeBuffering}
        isFinished={isFinished}
        isDownloading={isDownloading}
        onPress={() => onPlayEpisode(playableEpisode)}
        testID={rowTestID}
      />

      <View style={themedStyles.episodeBody}>
        <Pressable
          accessibilityLabel={t("podcast:actions.playEpisode", {
            title: item.title,
          })}
          accessibilityRole="button"
          android_ripple={episodePressRipple}
          onPress={() => onPlayEpisode(playableEpisode)}
          style={themedStyles.episodeCopyAction}
        >
          <Text
            numberOfLines={2}
            style={[
              themedStyles.episodeTitle,
              isCurrentEpisode ? themedStyles.episodeTitleCurrent : null,
              !isCurrentEpisode && isFinished
                ? themedStyles.episodeTitleFinished
                : null,
            ]}
          >
            {item.title}
          </Text>
          {metadataLabel ? (
            <Text numberOfLines={1} style={themedStyles.episodeMetadata}>
              {metadataLabel}
            </Text>
          ) : null}
        </Pressable>

        <View style={themedStyles.episodeFooter}>
          <View
            style={themedStyles.episodeTranscriptStatus}
            testID={`${rowTestID}-transcript-status`}
          >
            <TranscriptIcon size={10} color={transcriptMeta.iconColor} />
            <Text
              numberOfLines={1}
              style={[
                themedStyles.episodeTranscriptLabel,
                { color: transcriptMeta.labelColor } as TextStyle,
              ]}
            >
              {transcriptMeta.label}
            </Text>
          </View>
          <View
            style={themedStyles.episodeActions}
            testID={`${rowTestID}-actions`}
          >
            {actions.map((action) => (
              <Pressable
                key={action.key}
                accessibilityLabel={action.accessibilityLabel}
                accessibilityRole="button"
                accessibilityState={{ disabled: Boolean(action.disabled) }}
                android_ripple={episodePressRipple}
                disabled={action.disabled}
                hitSlop={EPISODE_ACTION_HIT_SLOP}
                onPress={action.onPress}
                style={themedStyles.episodeActionButton}
                testID={`${rowTestID}-action-${action.key}`}
              >
                {action.icon}
              </Pressable>
            ))}
          </View>
        </View>
      </View>

      {isCurrentEpisode ? (
        <PodcastEpisodeLiveProgress
          currentDurationSeconds={currentDurationSeconds}
          currentPositionSeconds={currentPositionSeconds}
          episode={item}
        />
      ) : effectivePosition > 0 && !isFinished ? (
        <EpisodeProgressBar progressPercent={progressPercent} />
      ) : null}
    </View>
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
    prev.downloadActionOverride === next.downloadActionOverride &&
    prev.onDownloadEpisode === next.onDownloadEpisode &&
    prev.onPlayEpisode === next.onPlayEpisode &&
    prev.onIntensiveEpisode === next.onIntensiveEpisode &&
    prev.onToggleFavorite === next.onToggleFavorite &&
    prev.onAddToPlaylist === next.onAddToPlaylist &&
    prev.isFavorite === next.isFavorite &&
    prev.isFavoriteLoading === next.isFavoriteLoading
  );
}

export const PodcastDetailView = ({
  data,
  isRefreshing,
  isUpdating = false,
  updateFailed = false,
  onRetryUpdate,
  isRefreshDisabled,
  onRefresh,
  onSubscribe,
  isSubscribing,
  onPlayEpisode,
  onDownloadEpisode,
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
  loadMoreFailed,
  onLoadMore,
  transcriptStatus,
  currentEpisodeId,
  isCurrentEpisodePlaying,
  isCurrentEpisodeBuffering,
  currentPositionSeconds,
  currentDurationSeconds,
}: Props) => {
  const { colors } = useMobileTheme();
  const { formatter, t } = useI18n();
  const {
    STYLE_BORDER_DEFAULT,
    STYLE_BORDER_PRIMARY,
    STYLE_BORDER_SUBTLE,
    STYLE_TINT_PRIMARY,
    STYLE_TINT_SUCCESS,
  } = usePodcastStyles();
  const themedStyles = useThemedStyles(styles);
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
    ? t("podcast:feed.empty.search")
    : progressFilter === "unfinished"
      ? t("podcast:feed.empty.unfinished")
      : progressFilter === "finished"
        ? t("podcast:feed.empty.finished")
        : t("podcast:feed.empty.all");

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
            accessibilityLabel={t(
              isRefreshing ? "podcast:feed.refreshing" : "podcast:feed.refresh",
            )}
          >
            {isRefreshing ? (
              <ActivityIndicator size="small" color={colors.text.muted} />
            ) : (
              <RefreshCw size={15} color={colors.text.muted} />
            )}
          </TouchableOpacity>
        ) : null}

        <View className="mb-3 flex-row">
          <PodcastArtworkImage
            uri={feedArtworkUrl}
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
                  {t("podcast:counts.episode", {
                    count: totalCount,
                    formattedCount: formatter.formatNumber(totalCount),
                  })}
                </Text>
              </View>
              {offlineEpisodeIds.size > 0 ? (
                <View
                  className="flex-row items-center rounded-md border bg-surface-raised px-2 py-1"
                  style={[STYLE_BORDER_DEFAULT, STYLE_TINT_SUCCESS]}
                >
                  <CheckCheck size={11} color={colors.status.success} />
                  <Text className="ml-1 text-status-success-fg text-[10px] font-mono uppercase">
                    {t("podcast:feed.offlineCount", {
                      count: offlineEpisodeIds.size,
                      formattedCount: formatter.formatNumber(
                        offlineEpisodeIds.size,
                      ),
                    })}
                  </Text>
                </View>
              ) : null}
              <PodcastSubscriptionAction
                title={feed.title}
                isSubscribed={is_subscribed}
                isSubscribing={isSubscribing}
                onSubscribe={onSubscribe}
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
              <ExternalLink size={13} color={colors.text.muted} />
              <Text className="ml-1.5 text-text-secondary text-[10px] font-bold uppercase">
                {t("podcast:feed.website")}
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
                style={themedStyles.descriptionScroll}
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
                  {t(
                    descriptionExpanded
                      ? "podcast:feed.showLess"
                      : "podcast:feed.showMore",
                  )}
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
          {t("podcast:feed.episodePosition", {
            visible: formatter.formatNumber(visibleEpisodes.length),
            total: formatter.formatNumber(totalCount),
          })}
        </Text>
        <View className="flex-row items-center">
          <Info size={12} color={colors.text.muted} />
          <Text className="ml-1 text-text-muted text-[10px] font-mono uppercase">
            {t("podcast:feed.feedLimit")}
          </Text>
        </View>
      </View>

      <View
        className="mb-2 flex-row items-center rounded-xl border bg-surface-card px-3 py-2.5"
        style={STYLE_BORDER_DEFAULT}
      >
        <Search size={14} color={colors.text.muted} />
        <TextInput
          maxLength={256}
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
          placeholder={t("podcast:feed.searchPlaceholder")}
          placeholderTextColor={colors.text.muted}
          className="ml-2 flex-1 text-text-primary text-sm"
        />
      </View>

      <View className="mb-2 flex-row flex-wrap items-center gap-2">
        {PROGRESS_FILTER_OPTIONS.map((value) => {
          const isActive = progressFilter === value;
          return (
            <Pressable
              key={value}
              accessibilityRole="tab"
              accessibilityState={{ selected: isActive }}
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
                {t(`podcast:feed.filters.${value}`)}
              </Text>
            </Pressable>
          );
        })}
        <View
          style={{
            width: 44,
            height: 44,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {updateFailed ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("podcast:actions.tryAgain")}
              accessibilityHint={t("podcast:feed.unavailableMessage")}
              onPress={onRetryUpdate}
              style={{
                width: 44,
                height: 44,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <RotateCcw size={18} color={colors.text.primary} />
            </Pressable>
          ) : isUpdating ? (
            <ActivityIndicator
              accessibilityRole="progressbar"
              accessibilityLabel={t("podcast:feed.loading")}
              color={colors.text.muted}
            />
          ) : null}
        </View>
      </View>

      {normalizedQuery ? (
        <Text className="mb-2 text-text-muted text-[10px] font-mono uppercase">
          {t("podcast:feed.searchQuery", { query: searchInput.trim() })}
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
      isUpdating,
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
      isUpdating,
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
        <View
          pointerEvents={isUpdating ? "none" : "auto"}
          accessibilityElementsHidden={isUpdating}
          importantForAccessibility={
            isUpdating ? "no-hide-descendants" : "auto"
          }
        >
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
            onDownloadEpisode={onDownloadEpisode}
            onIntensiveEpisode={onIntensiveEpisode}
            onToggleFavorite={onToggleFavorite}
            onAddToPlaylist={onAddToPlaylist}
          />
        </View>
      );
    },
    [
      activeDownloads,
      currentDurationSeconds,
      currentEpisodeId,
      currentPositionSeconds,
      isUpdating,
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
      onDownloadEpisode,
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
      estimatedItemSize={88}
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
                <ActivityIndicator size="small" color={colors.text.muted} />
              ) : null}
              <Text className="ml-2 text-text-primary text-xs font-mono uppercase">
                {t(
                  loadingMore
                    ? "podcast:feed.loadingMore"
                    : loadMoreFailed
                      ? "podcast:actions.tryAgain"
                      : "podcast:feed.loadMore",
                )}
              </Text>
            </TouchableOpacity>
          </View>
        ) : null
      }
      renderItem={renderEpisodeItem}
    />
  );
};
