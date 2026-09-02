import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import {
  BookOpen,
  CheckCircle,
  CloudOff,
  Download,
  Heart,
  ListMusic,
  ListPlus,
  Pause,
  Play,
  PlayCircle,
  RefreshCw,
  Rss,
  Search,
  Trash2,
  XCircle,
} from "lucide-react-native";

import { podcastStylesByTheme } from "../../components/podcast/podcastStyles";
import { IconButton, SurfaceCard } from "../../components/ui";
import { rgbaToken } from "../../styles/tokens";
import { PodcastArtworkImage } from "./PodcastArtworkImage";
import { resolvePodcastFavoritePlaybackBadgeState } from "./podcastHomeHelpers";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";

type PressHandler = () => void;

export type PodcastHomeContinueItem = {
  id: string | number;
  title: string;
  feedTitle: string;
  artworkUris?: string[];
  progressPercent: number;
  remainingLabel: string;
};

export type PodcastHomeActiveDownloadStatus =
  "pending" | "downloading" | "paused" | "error";

export type PodcastHomeEmptyStateKind =
  "library" | "search" | "downloads" | "playlists";

const styles = createThemedStyles(({ colors, themeId }) => {
  const {
    STYLE_PODCAST_EPISODE_LIST_ROW,
    STYLE_PODCAST_EPISODE_LIST_ROW_CURRENT,
  } = podcastStylesByTheme[themeId];

  return {
    neutralBorder: {
      backgroundColor: colors.surface.card,
      borderColor: colors.border.default,
    },
    elevatedBorder: {
      backgroundColor: colors.surface.raised,
      borderColor: colors.border.default,
    },
    activeBorder: {
      borderColor: colors.action.primaryBg,
    },
    activeCoverBorder: {
      borderColor: colors.text.inverse,
    },
    downloadCoverShell: {
      backgroundColor: colors.surface.raised,
      borderColor: colors.border.default,
      borderWidth: 1,
    },
    continueOverlay: {
      backgroundColor: rgbaToken(colors.surface.inverseRgb, 0.16),
    },
    continueProgressTrack: {
      backgroundColor: rgbaToken(colors.surface.raisedRgb, 0.82),
    },
    imageOverlay: {
      backgroundColor: rgbaToken(colors.surface.inverseRgb, 0.34),
    },
    activeImageOverlay: {
      backgroundColor: rgbaToken(colors.action.primaryBgRgb, 0.64),
    },
    emptyIconShell: {
      backgroundColor: rgbaToken(colors.surface.inverseRgb, 0.1),
    },
    favoriteEpisodeRow: {
      ...STYLE_PODCAST_EPISODE_LIST_ROW,
      alignItems: "flex-start",
      flexDirection: "row",
      minHeight: 96,
      paddingHorizontal: 6,
      paddingVertical: 8,
    },
    favoriteEpisodeRowCurrent: {
      ...STYLE_PODCAST_EPISODE_LIST_ROW_CURRENT,
    },
    favoriteArtworkShell: {
      backgroundColor: colors.surface.raised,
      borderRadius: 10,
      height: 80,
      overflow: "hidden",
      position: "relative",
      width: 80,
    },
    favoriteArtwork: {
      height: 80,
      width: 80,
    },
    favoritePlayBadge: {
      alignItems: "center",
      backgroundColor: rgbaToken(colors.overlay.scrimRgb, 0.58),
      borderRadius: 999,
      bottom: 5,
      height: 24,
      justifyContent: "center",
      position: "absolute",
      right: 5,
      width: 24,
    },
    favoriteEpisodeBody: {
      flex: 1,
      justifyContent: "space-between",
      marginLeft: 10,
      minHeight: 80,
      minWidth: 0,
    },
    favoriteEpisodeCopyAction: {
      minWidth: 0,
    },
    favoriteEpisodeTitle: {
      color: colors.text.primary,
      fontSize: 14,
      lineHeight: 17,
    },
    favoriteEpisodeTitleCurrent: {
      color: colors.action.primaryBg,
    },
    favoriteEpisodeSubtitle: {
      color: colors.text.muted,
      fontSize: 12,
      lineHeight: 14,
      marginTop: 2,
    },
    favoriteActions: {
      alignSelf: "flex-end",
      flexDirection: "row",
      marginTop: 2,
    },
    favoriteActionButton: {
      alignItems: "center",
      height: 30,
      justifyContent: "center",
      width: 32,
    },
    favoriteActionDisabled: {
      opacity: 0.5,
    },
  };
});

const clampPercent = (value: number) => Math.max(0, Math.min(100, value));

function ActiveDownloadIcon({
  status,
}: {
  status: PodcastHomeActiveDownloadStatus;
}) {
  const { colors } = useMobileTheme();
  if (status === "downloading" || status === "pending") {
    return <Download color={colors.text.primary} size={18} />;
  }
  if (status === "paused") {
    return <Pause color={colors.status.warning} size={18} />;
  }
  return <XCircle color={colors.status.error} size={18} />;
}

export function PodcastHomeContinueRail({
  items,
  onPressItem,
}: {
  items: PodcastHomeContinueItem[];
  onPressItem: (item: PodcastHomeContinueItem) => void;
}) {
  const { surfaces } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  if (items.length === 0) return null;

  return (
    <View className="mb-5">
      <View className="mb-2 flex-row items-center">
        <Text className="text-text-muted text-xs font-bold uppercase">
          Continue Listening
        </Text>
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={surfaceRailContentStyle}
      >
        {items.map((item) => {
          const progress = clampPercent(item.progressPercent);
          return (
            <TouchableOpacity
              key={item.id}
              onPress={() => onPressItem(item)}
              className="mr-3 w-36 overflow-hidden rounded-xl border bg-surface-card"
              style={surfaces.card}
              activeOpacity={0.92}
            >
              <View className="relative" style={squareAspectStyle}>
                <PodcastArtworkImage
                  uris={item.artworkUris}
                  className="h-full w-full"
                />
                <View
                  className="absolute inset-0"
                  style={themedStyles.continueOverlay}
                />
                <View
                  className="absolute bottom-0 left-0 right-0 h-1 overflow-hidden"
                  style={themedStyles.continueProgressTrack}
                >
                  <View
                    className="h-full bg-action-primary-bg"
                    style={{ width: `${Math.max(3, progress)}%` }}
                  />
                </View>
              </View>

              <View className="p-2.5">
                <Text
                  className="text-text-primary text-xs font-semibold"
                  numberOfLines={2}
                >
                  {item.title}
                </Text>
                <Text
                  className="mt-0.5 text-text-muted text-[10px]"
                  numberOfLines={1}
                >
                  {item.feedTitle}
                </Text>
                <Text className="mt-1 text-action-primary-bg text-[10px] font-mono uppercase">
                  {item.remainingLabel}
                </Text>
              </View>
            </TouchableOpacity>
          );
        })}
      </ScrollView>
    </View>
  );
}

export function PodcastHomeActiveDownloadRow({
  title,
  progress,
  status,
  errorMessage,
  onRetry,
  onCancel,
}: {
  title: string;
  progress: number;
  status: PodcastHomeActiveDownloadStatus;
  errorMessage?: string;
  onRetry?: PressHandler;
  onCancel?: PressHandler;
}) {
  const { colors, statusViewStyle } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const progressPercent = clampPercent(progress * 100);
  const showRetry = status === "paused" || status === "error";

  return (
    <View
      className="mb-2 flex-row items-center rounded-xl border border-border-default bg-surface-card p-3"
      style={themedStyles.neutralBorder}
    >
      <View
        className="mr-3 h-11 w-11 items-center justify-center rounded bg-surface-raised"
        style={themedStyles.elevatedBorder}
      >
        <ActiveDownloadIcon status={status} />
      </View>
      <View className="flex-1">
        <Text className="text-text-primary text-sm font-bold" numberOfLines={1}>
          {title}
        </Text>
        <View className="mt-1 flex-row items-center">
          <View
            accessible
            accessibilityRole="progressbar"
            accessibilityLabel={`Download progress for ${title}`}
            accessibilityValue={{
              min: 0,
              max: 100,
              now: Math.round(progressPercent),
            }}
            className="mr-2 h-1.5 flex-1 overflow-hidden rounded-full bg-surface-raised"
            style={themedStyles.elevatedBorder}
          >
            <View
              className="h-full rounded-full bg-action-primary-bg"
              style={{ width: `${progressPercent}%` }}
            />
          </View>
          <Text className="text-text-muted text-xs font-mono">
            {Math.round(progressPercent)}%
          </Text>
        </View>
        {status === "error" && errorMessage ? (
          <Text
            className="mt-1 text-action-destructive-bg text-[11px]"
            numberOfLines={1}
          >
            {errorMessage}
          </Text>
        ) : null}
      </View>
      <View className="ml-2 flex-row items-center gap-1.5">
        {showRetry ? (
          <IconButton
            accessibilityLabel={`Retry download for ${title}`}
            onPress={onRetry}
            icon={<RefreshCw color={colors.status.error} size={16} />}
            style={statusViewStyle("danger")}
          />
        ) : null}
        <IconButton
          accessibilityLabel={`Cancel download for ${title}`}
          onPress={onCancel}
          icon={<XCircle color={colors.status.error} size={16} />}
          style={statusViewStyle("danger")}
        />
      </View>
    </View>
  );
}

export function PodcastHomeDownloadedEpisodeRow({
  title,
  metadata,
  artworkUris,
  isActive = false,
  isPlaying = false,
  isBuffering = false,
  isFinished = false,
  isFavorite = false,
  favoriteBusy = false,
  onPress,
  onToggleFavorite,
  onAddToPlaylist,
  onOpenIntensive,
  onDelete,
}: {
  title: string;
  metadata: string;
  artworkUris?: string[];
  isActive?: boolean;
  isPlaying?: boolean;
  isBuffering?: boolean;
  isFinished?: boolean;
  isFavorite?: boolean;
  favoriteBusy?: boolean;
  onPress?: PressHandler;
  onToggleFavorite?: PressHandler;
  onAddToPlaylist?: PressHandler;
  onOpenIntensive?: PressHandler;
  onDelete?: PressHandler;
}) {
  const { colors, statusViewStyle } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityLabel={`Play downloaded episode ${title}`}
      className="mb-2 flex-row items-center rounded-xl border border-border-default bg-surface-card p-3"
      activeOpacity={0.92}
      onPress={onPress}
      style={[
        themedStyles.neutralBorder,
        isActive ? themedStyles.activeBorder : null,
      ]}
    >
      <View
        className="mr-3 h-12 w-12 overflow-hidden rounded bg-surface-raised"
        style={[
          themedStyles.downloadCoverShell,
          isActive ? themedStyles.activeCoverBorder : null,
        ]}
      >
        <PodcastArtworkImage uris={artworkUris} className="h-full w-full" />
        <View
          className="absolute inset-0 items-center justify-center"
          style={
            isActive
              ? themedStyles.activeImageOverlay
              : themedStyles.imageOverlay
          }
        >
          {isBuffering ? (
            <ActivityIndicator size="small" color={colors.text.inverse} />
          ) : isPlaying ? (
            <Pause size={16} color={colors.text.inverse} />
          ) : isFinished ? (
            <CheckCircle size={16} color={colors.status.success} />
          ) : (
            <PlayCircle size={16} color={colors.text.inverse} />
          )}
        </View>
      </View>

      <View className="flex-1">
        <Text
          className={`text-sm font-bold ${isFinished ? "text-text-muted" : "text-text-primary"}`}
          numberOfLines={1}
        >
          {title}
        </Text>
        <View className="mt-1 flex-row flex-wrap items-center gap-2">
          <Text className="text-text-muted text-xs">{metadata}</Text>
          {isFinished ? (
            <View
              className="flex-row items-center rounded-md border px-2 py-0.5"
              style={statusViewStyle("success")}
            >
              <CheckCircle size={10} color={colors.status.success} />
              <Text className="ml-1 text-status-success-fg text-[10px] font-mono uppercase">
                Completed
              </Text>
            </View>
          ) : null}
        </View>
      </View>

      <View className="ml-2 flex-row items-center gap-1.5">
        <IconButton
          accessibilityLabel={
            isFavorite ? "Remove from favorites" : "Add to favorites"
          }
          disabled={favoriteBusy}
          onPress={onToggleFavorite}
          style={isFavorite ? statusViewStyle("danger") : undefined}
          icon={
            favoriteBusy ? (
              <ActivityIndicator size="small" color={colors.text.muted} />
            ) : (
              <Heart
                size={16}
                color={isFavorite ? colors.status.error : colors.text.muted}
                fill={isFavorite ? colors.status.error : "none"}
              />
            )
          }
        />
        <IconButton
          accessibilityLabel="Add episode to playlist"
          onPress={onAddToPlaylist}
          icon={<ListPlus size={16} color={colors.text.muted} />}
        />
        <IconButton
          accessibilityLabel="Open intensive listening"
          onPress={onOpenIntensive}
          icon={<BookOpen size={16} color={colors.action.primaryBg} />}
          style={statusViewStyle("primary")}
        />
        <IconButton
          accessibilityLabel="Delete downloaded episode"
          onPress={onDelete}
          icon={<Trash2 size={16} color={colors.status.error} />}
          style={statusViewStyle("danger")}
        />
      </View>
    </TouchableOpacity>
  );
}

export function PodcastHomeFavoriteEpisodeRow({
  title,
  feedTitle,
  artworkUris,
  isCurrent = false,
  isCurrentAndPlaying = false,
  isCurrentAndBuffering = false,
  isOffline = false,
  favoriteBusy = false,
  testID,
  onPress,
  onRemoveFavorite,
  onAddToPlaylist,
  onOpenIntensive,
  onToggleDownload,
}: {
  title: string;
  feedTitle?: string;
  artworkUris?: string[];
  isCurrent?: boolean;
  isCurrentAndPlaying?: boolean;
  isCurrentAndBuffering?: boolean;
  isOffline?: boolean;
  favoriteBusy?: boolean;
  testID?: string;
  onPress?: PressHandler;
  onRemoveFavorite?: PressHandler;
  onAddToPlaylist?: PressHandler;
  onOpenIntensive?: PressHandler;
  onToggleDownload?: PressHandler;
}) {
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const playbackBadgeState = resolvePodcastFavoritePlaybackBadgeState({
    isCurrent,
    isPlaying: isCurrentAndPlaying,
    isBuffering: isCurrentAndBuffering,
  });

  return (
    <View
      accessibilityState={{ selected: isCurrent }}
      style={[
        themedStyles.favoriteEpisodeRow,
        isCurrent ? themedStyles.favoriteEpisodeRowCurrent : null,
      ]}
      testID={testID}
    >
      <Pressable
        accessible={false}
        android_ripple={{ color: rgbaToken(colors.surface.cardRgb, 0.6) }}
        onPress={onPress}
        style={themedStyles.favoriteArtworkShell}
        testID={testID ? `${testID}-artwork-action` : undefined}
      >
        <PodcastArtworkImage
          fallbackIconSize={22}
          style={themedStyles.favoriteArtwork}
          testID={testID ? `${testID}-artwork` : undefined}
          uris={artworkUris}
        />
        <View
          style={themedStyles.favoritePlayBadge}
          testID={testID ? `${testID}-play-badge` : undefined}
        >
          {playbackBadgeState === "buffering" ? (
            <ActivityIndicator color={colors.text.inverse} size={12} />
          ) : playbackBadgeState === "playing" ? (
            <Pause size={12} color={colors.text.inverse} />
          ) : (
            <Play size={12} color={colors.text.inverse} />
          )}
        </View>
      </Pressable>

      <View style={themedStyles.favoriteEpisodeBody}>
        <Pressable
          accessibilityLabel={`Play episode ${title}`}
          accessibilityRole="button"
          onPress={onPress}
          style={themedStyles.favoriteEpisodeCopyAction}
        >
          <Text
            numberOfLines={2}
            style={[
              themedStyles.favoriteEpisodeTitle,
              isCurrent ? themedStyles.favoriteEpisodeTitleCurrent : null,
            ]}
          >
            {title}
          </Text>
          {feedTitle ? (
            <Text
              numberOfLines={1}
              style={themedStyles.favoriteEpisodeSubtitle}
            >
              {feedTitle}
            </Text>
          ) : null}
        </Pressable>

        <View
          style={themedStyles.favoriteActions}
          testID={testID ? `${testID}-actions` : undefined}
        >
          <Pressable
            accessibilityLabel={`Remove ${title} from favorites`}
            accessibilityRole="button"
            accessibilityState={{ disabled: favoriteBusy }}
            disabled={favoriteBusy}
            hitSlop={7}
            onPress={onRemoveFavorite}
            style={[
              themedStyles.favoriteActionButton,
              favoriteBusy ? themedStyles.favoriteActionDisabled : null,
            ]}
          >
            {favoriteBusy ? (
              <ActivityIndicator size="small" color={colors.text.muted} />
            ) : (
              <Heart
                size={16}
                color={colors.status.error}
                fill={colors.status.error}
              />
            )}
          </Pressable>
          <Pressable
            accessibilityLabel={`Add ${title} to playlist`}
            accessibilityRole="button"
            hitSlop={7}
            onPress={onAddToPlaylist}
            style={themedStyles.favoriteActionButton}
          >
            <ListPlus size={16} color={colors.text.muted} />
          </Pressable>
          <Pressable
            accessibilityLabel={`Open ${title} in Intensive Listening`}
            accessibilityRole="button"
            hitSlop={7}
            onPress={onOpenIntensive}
            style={themedStyles.favoriteActionButton}
          >
            <BookOpen size={16} color={colors.action.primaryBg} />
          </Pressable>
          <Pressable
            accessibilityLabel={
              isOffline ? `Delete download for ${title}` : `Download ${title}`
            }
            accessibilityRole="button"
            hitSlop={7}
            onPress={onToggleDownload}
            style={themedStyles.favoriteActionButton}
          >
            {isOffline ? (
              <CloudOff size={16} color={colors.status.success} />
            ) : (
              <Download size={16} color={colors.text.muted} />
            )}
          </Pressable>
        </View>
      </View>
    </View>
  );
}

export function PodcastHomePlaylistRow({
  name,
  episodeCount,
  onPress,
  onDelete,
}: {
  name: string;
  episodeCount: number;
  onPress?: PressHandler;
  onDelete?: PressHandler;
}) {
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  return (
    <View
      className="mb-2 flex-row items-center rounded-xl border border-border-default bg-surface-card p-3"
      style={themedStyles.neutralBorder}
    >
      <TouchableOpacity
        className="flex-1"
        onPress={onPress}
        activeOpacity={0.88}
      >
        <Text className="text-text-primary font-bold" numberOfLines={1}>
          {name}
        </Text>
        <Text className="mt-1 text-text-muted text-xs">
          {episodeCount} {episodeCount === 1 ? "episode" : "episodes"}
        </Text>
      </TouchableOpacity>
      <TouchableOpacity className="p-2" onPress={onDelete} activeOpacity={0.88}>
        <Trash2 size={16} color={colors.status.error} />
      </TouchableOpacity>
    </View>
  );
}

export function PodcastHomeEmptyState({
  kind,
  message,
  onAction,
}: {
  kind: PodcastHomeEmptyStateKind;
  message?: string;
  onAction?: PressHandler;
}) {
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const config = emptyStateConfig[kind];
  const Icon = config.Icon;

  return (
    <SurfaceCard className="items-center px-5 py-10">
      <View className="rounded-2xl p-4" style={themedStyles.emptyIconShell}>
        <Icon
          size={34}
          color={kind === "playlists" ? colors.text.muted : colors.text.primary}
        />
      </View>
      <Text className="mt-4 text-text-primary text-xl font-bold">
        {config.title}
      </Text>
      <Text className="mt-2 text-center text-text-secondary text-sm">
        {message || config.message}
      </Text>
      {config.actionLabel && onAction ? (
        <TouchableOpacity
          className="mt-5 rounded-xl bg-action-primary-bg px-4 py-2.5"
          onPress={onAction}
          activeOpacity={0.9}
        >
          <View className="flex-row items-center">
            <config.ActionIcon size={14} color={colors.text.inverse} />
            <Text className="ml-1.5 text-text-inverse text-[11px] font-bold uppercase">
              {config.actionLabel}
            </Text>
          </View>
        </TouchableOpacity>
      ) : null}
    </SurfaceCard>
  );
}

const emptyStateConfig = {
  library: {
    Icon: Rss,
    ActionIcon: Search,
    title: "No podcasts yet",
    message:
      "Search for your favorite podcasts or import existing subscriptions.",
    actionLabel: "Find Podcasts",
  },
  search: {
    Icon: Search,
    ActionIcon: Search,
    title: "No search results",
    message: "Try a different title, host, or topic.",
    actionLabel: undefined,
  },
  downloads: {
    Icon: CloudOff,
    ActionIcon: Download,
    title: "No downloaded episodes",
    message: "Save episodes for offline listening and they will appear here.",
    actionLabel: undefined,
  },
  playlists: {
    Icon: ListMusic,
    ActionIcon: ListMusic,
    title: "No playlists yet",
    message: "Create playlists to organize episodes for focused practice.",
    actionLabel: undefined,
  },
} satisfies Record<
  PodcastHomeEmptyStateKind,
  {
    Icon: typeof Rss;
    ActionIcon: typeof Search;
    title: string;
    message: string;
    actionLabel?: string;
  }
>;

const surfaceRailContentStyle = { paddingRight: 4 };
const squareAspectStyle = { aspectRatio: 1 };
