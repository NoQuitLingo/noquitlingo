import {
  ActivityIndicator,
  Pressable,
  useWindowDimensions,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
  View,
} from "react-native";
import {
  Clock,
  CloudOff,
  Download,
  Heart,
  ListMusic,
  ListPlus,
  Pause,
  Play,
  Rss,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react-native";
import { useI18n } from "@noquitlingo/i18n/react";
import { memo, useCallback, useContext } from "react";
import { FlatList as GestureFlatList } from "react-native-gesture-handler";
import { useEventCallback } from "../../hooks/useEventCallback";
import {
  ChromeFontScale,
  ChromeText as Text,
} from "../../components/ui/ChromeText";
import { StateTransition } from "../../components/ui/StateTransition";

import { MobileLibraryEmptyState } from "../../components/library/MobileLibraryEmptyState";
import {
  podcastStylesByTheme,
  usePodcastEpisodeTitleStyle,
} from "../../components/podcast/podcastStyles";
import { SurfaceCard } from "../../components/ui";
import { rgbaToken } from "../../styles/tokens";
import { PodcastArtworkImage } from "./PodcastArtworkImage";
import {
  episodeActionIconSize,
  PodcastDownloadedIcon,
  PodcastEpisodeTranscriptIcon,
} from "./PodcastControlIcons";
import { resolvePodcastFavoritePlaybackBadgeState } from "./podcastHomeHelpers";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";
import { getPodcastTranscriptAction } from "./transcriptionAction";
import type { PodcastDownloadTaskStatus } from "./PodcastDownloadTaskRow";

type PressHandler = () => void;

export type PodcastHomeContinueItem = {
  id: string | number;
  title: string;
  feedTitle: string;
  artworkUris?: string[];
  progressPercent: number;
  remainingLabel: string;
};

export {
  PodcastDownloadTaskRow as PodcastHomeActiveDownloadRow,
  type PodcastDownloadTaskStatus as PodcastHomeActiveDownloadStatus,
} from "./PodcastDownloadTaskRow";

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
    continueProgressTrack: {
      backgroundColor: rgbaToken(colors.surface.canvasRgb, 0.82),
    },
    emptyIconShell: {
      backgroundColor: rgbaToken(colors.surface.inverseRgb, 0.1),
    },
    episodeRow: {
      ...STYLE_PODCAST_EPISODE_LIST_ROW,
      alignItems: "flex-start",
      flexDirection: "row",
      minHeight: 96,
      paddingHorizontal: 6,
      paddingVertical: 8,
    },
    episodeRowCurrent: {
      ...STYLE_PODCAST_EPISODE_LIST_ROW_CURRENT,
    },
    artworkShell: {
      backgroundColor: colors.surface.raised,
      borderRadius: 10,
      borderCurve: "continuous",
      height: 80,
      overflow: "hidden",
      position: "relative",
      width: 80,
    },
    artwork: {
      height: 80,
      width: 80,
    },
    playBadge: {
      alignItems: "center",
      backgroundColor: rgbaToken(colors.overlay.scrimRgb, 0.58),
      borderRadius: 999,
      bottom: 5,
      height: 24,
      justifyContent: "center",
      position: "absolute",
      end: 5,
      width: 24,
    },
    episodeBody: {
      flex: 1,
      justifyContent: "space-between",
      marginStart: 10,
      minHeight: 80,
      minWidth: 0,
    },
    episodeCopyAction: {
      minWidth: 0,
    },
    episodeTitle: {
      fontSize: 14,
      lineHeight: 17,
    },
    episodeMetadata: {
      alignItems: "center",
      columnGap: 6,
      flexDirection: "row",
      flexWrap: "wrap",
      marginTop: 2,
      rowGap: 2,
    },
    episodeSubtitle: {
      color: colors.text.muted,
      flexShrink: 1,
      fontSize: 12,
      lineHeight: 14,
    },
    downloadStatus: {
      marginTop: 4,
    },
    downloadStatusText: {
      color: colors.text.secondary,
      fontSize: 11,
      lineHeight: 16,
    },
    downloadStatusFailed: {
      color: colors.status.error,
    },
    episodeActions: {
      alignSelf: "flex-end",
      flexDirection: "row",
      marginTop: 2,
    },
    episodeActionButton: {
      alignItems: "center",
      height: 30,
      justifyContent: "center",
      width: 32,
    },
    episodeActionDisabled: {
      opacity: 0.5,
    },
  };
});

const clampPercent = (value: number) => Math.max(0, Math.min(100, value));

export const PodcastHomeContinueRail = memo(function PodcastHomeContinueRail({
  items,
  onPressItem,
}: {
  items: PodcastHomeContinueItem[];
  onPressItem: (item: PodcastHomeContinueItem) => void;
}) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const { width } = useWindowDimensions();
  const onPress = useEventCallback(onPressItem);
  const renderItem = useCallback(
    ({ item }: { item: PodcastHomeContinueItem }) => (
      <PodcastContinueCard item={item} onPressItem={onPress} />
    ),
    [onPress],
  );
  if (items.length === 0) return null;

  return (
    <View className="mb-5">
      <View className="mb-2 flex-row items-center">
        <Clock size={13} color={colors.text.primary} />
        <Text className="ml-2 shrink text-text-muted text-xs font-bold uppercase">
          {t("podcast:continueListening.title")}
        </Text>
      </View>
      <GestureFlatList
        testID="podcast-continue-listening-rail"
        horizontal
        data={items}
        keyExtractor={continueItemKey}
        renderItem={renderItem}
        // Seed about one viewport, but let native layout own exact offsets:
        // NativeWind rem-based widths are not web's 16px rem geometry.
        initialNumToRender={Math.max(1, Math.ceil((width - 32) / 140))}
        maxToRenderPerBatch={1}
        windowSize={3}
        // Preserve the rail's ownership at both horizontal edges, without
        // stealing episode taps before a drag begins.
        disallowInterruption
        shouldActivateOnStart={false}
        nestedScrollEnabled
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={surfaceRailContentStyle}
      />
    </View>
  );
});

const PodcastContinueCard = memo(function PodcastContinueCard({
  item,
  onPressItem,
}: {
  item: PodcastHomeContinueItem;
  onPressItem: (item: PodcastHomeContinueItem) => void;
}) {
  const { surfaces } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const progress = clampPercent(item.progressPercent);
  const largeType = useContext(ChromeFontScale) > 1.3;
  return (
    <TouchableOpacity
      onPress={() => onPressItem(item)}
      className="mr-3 overflow-hidden rounded-xl border bg-surface-card"
      style={[surfaces.card, { width: largeType ? 174 : 126 }]}
    >
      <View className="relative" style={squareAspectStyle}>
        <PodcastArtworkImage
          uris={item.artworkUris}
          style={StyleSheet.absoluteFill}
          revealOnDisplay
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
          maxFontSizeMultiplier={1.8}
          numberOfLines={2}
        >
          {item.title}
        </Text>
        <Text
          className="mt-0.5 text-text-muted text-[10px]"
          maxFontSizeMultiplier={1.7}
          numberOfLines={1}
        >
          {item.feedTitle}
        </Text>
        <Text
          className="mt-1 text-action-primary-bg text-[10px] font-mono uppercase"
          maxFontSizeMultiplier={1.7}
        >
          {item.remainingLabel}
        </Text>
      </View>
    </TouchableOpacity>
  );
});

export function PodcastHomeDownloadedEpisodeRow({
  title,
  metadata,
  artworkUris,
  onArtworkSourceDisplay,
  isActive = false,
  isPlaying = false,
  isBuffering = false,
  isFinished = false,
  transcriptStatus,
  isFavorite = false,
  favoriteBusy = false,
  deletingDownload,
  testID,
  onPress,
  onToggleFavorite,
  onAddToPlaylist,
  onOpenIntensive,
  onDelete,
}: {
  title: string;
  metadata: string;
  artworkUris?: string[];
  onArtworkSourceDisplay?: (uri: string) => void;
  isActive?: boolean;
  isPlaying?: boolean;
  isBuffering?: boolean;
  isFinished?: boolean;
  transcriptStatus?: string;
  isFavorite?: boolean;
  favoriteBusy?: boolean;
  deletingDownload?: boolean;
  testID?: string;
  onPress?: PressHandler;
  onToggleFavorite?: PressHandler;
  onAddToPlaylist?: PressHandler;
  onOpenIntensive?: PressHandler;
  onDelete?: PressHandler;
}) {
  return (
    <PodcastHomeEpisodeRow
      title={title}
      subtitle={metadata}
      artworkUris={artworkUris}
      onArtworkSourceDisplay={onArtworkSourceDisplay}
      isCurrent={isActive}
      isPlaying={isPlaying}
      isBuffering={isBuffering}
      isFinished={isFinished}
      transcriptStatus={transcriptStatus}
      isFavorite={isFavorite}
      favoriteBusy={favoriteBusy}
      downloadAction="delete"
      deletingDownload={deletingDownload}
      testID={testID}
      onPress={onPress}
      onToggleFavorite={onToggleFavorite}
      onAddToPlaylist={onAddToPlaylist}
      onOpenIntensive={onOpenIntensive}
      onToggleDownload={onDelete}
    />
  );
}

export function PodcastHomeFavoriteEpisodeRow({
  title,
  feedTitle,
  artworkUris,
  onArtworkSourceDisplay,
  isCurrent = false,
  isCurrentAndPlaying = false,
  isCurrentAndBuffering = false,
  isFinished = false,
  isOffline = false,
  deletingDownload,
  downloadStatus,
  downloadProgress = 0,
  transcriptStatus,
  transcriptTracked,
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
  onArtworkSourceDisplay?: (uri: string) => void;
  isCurrent?: boolean;
  isCurrentAndPlaying?: boolean;
  isCurrentAndBuffering?: boolean;
  isFinished?: boolean;
  isOffline?: boolean;
  deletingDownload?: boolean;
  downloadStatus?: PodcastDownloadTaskStatus;
  downloadProgress?: number;
  transcriptStatus?: string;
  transcriptTracked?: boolean;
  favoriteBusy?: boolean;
  testID?: string;
  onPress?: PressHandler;
  onRemoveFavorite?: PressHandler;
  onAddToPlaylist?: PressHandler;
  onOpenIntensive?: PressHandler;
  onToggleDownload?: PressHandler;
}) {
  return (
    <PodcastHomeEpisodeRow
      title={title}
      subtitle={feedTitle}
      artworkUris={artworkUris}
      onArtworkSourceDisplay={onArtworkSourceDisplay}
      isCurrent={isCurrent}
      isPlaying={isCurrentAndPlaying}
      isBuffering={isCurrentAndBuffering}
      isFinished={isFinished}
      isFavorite
      favoriteBusy={favoriteBusy}
      downloadAction={isOffline ? "downloaded" : "download"}
      deletingDownload={deletingDownload}
      downloadStatus={isOffline ? undefined : downloadStatus}
      downloadProgress={downloadProgress}
      transcriptStatus={transcriptStatus}
      transcriptTracked={transcriptTracked}
      testID={testID}
      onPress={onPress}
      onToggleFavorite={onRemoveFavorite}
      onAddToPlaylist={onAddToPlaylist}
      onOpenIntensive={onOpenIntensive}
      onToggleDownload={onToggleDownload}
    />
  );
}

function PodcastHomeEpisodeRow({
  title,
  subtitle,
  artworkUris,
  onArtworkSourceDisplay,
  isCurrent,
  isPlaying,
  isBuffering,
  isFinished = false,
  isFavorite,
  favoriteBusy,
  downloadAction,
  deletingDownload = false,
  downloadStatus,
  downloadProgress = 0,
  transcriptStatus,
  transcriptTracked,
  testID,
  onPress,
  onToggleFavorite,
  onAddToPlaylist,
  onOpenIntensive,
  onToggleDownload,
}: {
  title: string;
  subtitle?: string;
  artworkUris?: string[];
  onArtworkSourceDisplay?: (uri: string) => void;
  isCurrent: boolean;
  isPlaying: boolean;
  isBuffering: boolean;
  isFinished?: boolean;
  isFavorite: boolean;
  favoriteBusy: boolean;
  downloadAction: "download" | "downloaded" | "delete";
  deletingDownload?: boolean;
  downloadStatus?: PodcastDownloadTaskStatus;
  downloadProgress?: number;
  transcriptStatus?: string;
  transcriptTracked?: boolean;
  testID?: string;
  onPress?: PressHandler;
  onToggleFavorite?: PressHandler;
  onAddToPlaylist?: PressHandler;
  onOpenIntensive?: PressHandler;
  onToggleDownload?: PressHandler;
}) {
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const titleStyle = usePodcastEpisodeTitleStyle(isFinished, isCurrent);
  const { t, formatter, formatMessage } = useI18n();
  const transcriptAction = getPodcastTranscriptAction(transcriptStatus);
  const transcriptWait =
    (downloadAction === "delete" || transcriptTracked) &&
    transcriptAction.kind === "wait"
      ? transcriptAction.status
      : null;
  const downloadBusy =
    downloadStatus === "pending" || downloadStatus === "downloading";
  const actionBusy = downloadBusy || deletingDownload;
  const downloadRetry =
    downloadStatus === "error" || downloadStatus === "paused";
  const progress = Number.isFinite(downloadProgress)
    ? Math.max(0, Math.min(1, downloadProgress))
    : 0;
  const downloadStatusLabel =
    downloadStatus === "error"
      ? t("podcast:feed.episodeState.downloadFailed")
      : downloadStatus === "paused"
        ? t("podcast:feed.episodeState.downloadPaused")
        : downloadStatus === "pending"
          ? t("podcast:player.download.queued")
          : t("podcast:feed.episodeState.downloading", {
              progress: formatter.formatNumber(progress, {
                style: "percent",
                maximumFractionDigits: 0,
              }),
            });
  const playbackBadgeState = resolvePodcastFavoritePlaybackBadgeState({
    isCurrent,
    isPlaying,
    isBuffering,
  });

  return (
    <View
      accessibilityState={{ selected: isCurrent }}
      style={[
        themedStyles.episodeRow,
        isCurrent ? themedStyles.episodeRowCurrent : null,
      ]}
      testID={testID}
    >
      <Pressable
        accessible={false}
        android_ripple={{ color: rgbaToken(colors.surface.cardRgb, 0.6) }}
        onPress={onPress}
        style={themedStyles.artworkShell}
        testID={testID ? `${testID}-artwork-action` : undefined}
      >
        <PodcastArtworkImage
          fallbackIconSize={22}
          style={themedStyles.artwork}
          testID={testID ? `${testID}-artwork` : undefined}
          uris={artworkUris}
          onSourceDisplay={onArtworkSourceDisplay}
        />
        <View
          style={themedStyles.playBadge}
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

      <View style={themedStyles.episodeBody}>
        <Pressable
          accessibilityLabel={t(
            downloadAction === "delete"
              ? "podcast:actions.playDownloadedEpisode"
              : "podcast:actions.playEpisode",
            { title },
          )}
          accessibilityRole="button"
          accessibilityState={{ busy: isCurrent && isBuffering }}
          accessibilityValue={
            isFinished ? { text: t("podcast:status.completed") } : undefined
          }
          onPress={onPress}
          style={themedStyles.episodeCopyAction}
        >
          <Text
            numberOfLines={2}
            style={[themedStyles.episodeTitle, titleStyle]}
          >
            {title}
          </Text>
          {subtitle ? (
            <View style={themedStyles.episodeMetadata}>
              <Text numberOfLines={1} style={themedStyles.episodeSubtitle}>
                {subtitle}
              </Text>
            </View>
          ) : null}
        </Pressable>

        {downloadStatus ? (
          <View
            style={themedStyles.downloadStatus}
            accessible
            accessibilityRole={
              downloadStatus === "downloading" ? "progressbar" : "text"
            }
            accessibilityLabel={
              downloadStatus === "downloading"
                ? t("podcast:downloads.progress", { title })
                : downloadStatusLabel
            }
            accessibilityValue={
              downloadStatus === "downloading"
                ? {
                    min: 0,
                    max: 100,
                    now: Math.round(progress * 100),
                    text: downloadStatusLabel,
                  }
                : undefined
            }
          >
            <Text
              accessibilityLiveRegion={
                downloadStatus === "error" ? "polite" : "none"
              }
              style={[
                themedStyles.downloadStatusText,
                downloadStatus === "error" && themedStyles.downloadStatusFailed,
              ]}
            >
              {downloadStatusLabel}
            </Text>
          </View>
        ) : null}

        {downloadAction === "delete" && transcriptWait ? (
          <View style={themedStyles.downloadStatus}>
            <Text
              accessibilityLiveRegion="polite"
              style={themedStyles.downloadStatusText}
            >
              {t(
                transcriptWait === "pending"
                  ? "podcast:transcription.queuedTitle"
                  : "podcast:feed.transcript.transcribing",
              )}
            </Text>
          </View>
        ) : null}

        <View
          style={themedStyles.episodeActions}
          testID={testID ? `${testID}-actions` : undefined}
        >
          <Pressable
            accessibilityLabel={t(
              isFavorite
                ? "podcast:actions.removeNamedFromFavorites"
                : "podcast:actions.addNamedToFavorites",
              { title },
            )}
            accessibilityRole="button"
            accessibilityState={{ disabled: favoriteBusy }}
            disabled={favoriteBusy}
            hitSlop={7}
            onPress={onToggleFavorite}
            style={[
              themedStyles.episodeActionButton,
              favoriteBusy ? themedStyles.episodeActionDisabled : null,
            ]}
          >
            <StateTransition
              stateKey={
                favoriteBusy
                  ? "saving"
                  : isFavorite
                    ? "favorite"
                    : "not-favorite"
              }
              animate={!favoriteBusy}
            >
              {favoriteBusy ? (
                <ActivityIndicator size="small" color={colors.text.muted} />
              ) : (
                <Heart
                  size={episodeActionIconSize}
                  color={isFavorite ? colors.status.error : colors.text.muted}
                  fill={isFavorite ? colors.status.error : "none"}
                />
              )}
            </StateTransition>
          </Pressable>
          <Pressable
            accessibilityLabel={t("podcast:actions.addNamedToPlaylist", {
              title,
            })}
            accessibilityRole="button"
            hitSlop={7}
            onPress={onAddToPlaylist}
            style={themedStyles.episodeActionButton}
          >
            <ListPlus size={episodeActionIconSize} color={colors.text.muted} />
          </Pressable>
          {onOpenIntensive ? (
            <Pressable
              accessibilityLabel={t("podcast:actions.openNamedIntensive", {
                title,
              })}
              accessibilityHint={formatMessage(
                transcriptAction.descriptionDescriptor,
              )}
              accessibilityRole="button"
              accessibilityState={{
                busy: Boolean(transcriptWait),
                disabled: Boolean(transcriptWait),
              }}
              disabled={Boolean(transcriptWait)}
              hitSlop={7}
              onPress={onOpenIntensive}
              style={themedStyles.episodeActionButton}
            >
              {transcriptWait ? (
                <ActivityIndicator
                  accessible={false}
                  color={colors.text.muted}
                  size="small"
                  testID={testID ? `${testID}-transcript-spinner` : undefined}
                />
              ) : (
                <PodcastEpisodeTranscriptIcon kind={transcriptAction.kind} />
              )}
            </Pressable>
          ) : null}
          <Pressable
            accessibilityLabel={t(
              downloadBusy
                ? "podcast:downloads.progress"
                : downloadRetry
                  ? "podcast:actions.retryDownload"
                  : downloadAction === "download"
                    ? "podcast:actions.downloadNamed"
                    : "podcast:actions.deleteNamedDownload",
              { title },
            )}
            accessibilityRole="button"
            accessibilityState={{ busy: actionBusy, disabled: actionBusy }}
            disabled={actionBusy}
            hitSlop={7}
            onPress={onToggleDownload}
            style={themedStyles.episodeActionButton}
          >
            {actionBusy ? (
              <ActivityIndicator size="small" color={colors.text.muted} />
            ) : downloadRetry ? (
              <RefreshCw
                size={episodeActionIconSize}
                color={colors.text.muted}
              />
            ) : downloadAction === "delete" ? (
              <Trash2
                size={episodeActionIconSize}
                color={colors.status.error}
              />
            ) : downloadAction === "downloaded" ? (
              <PodcastDownloadedIcon />
            ) : (
              <Download
                size={episodeActionIconSize}
                color={colors.text.muted}
              />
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
  const { formatter, t } = useI18n();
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
          {t("podcast:counts.episode", {
            count: episodeCount,
            formattedCount: formatter.formatNumber(episodeCount),
          })}
        </Text>
      </TouchableOpacity>
      <TouchableOpacity
        accessibilityLabel={t("podcast:actions.deletePlaylist", {
          title: name,
        })}
        className="p-2"
        onPress={onDelete}
        activeOpacity={0.88}
      >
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
  const { t } = useI18n();
  if (kind === "library") {
    return (
      <MobileLibraryEmptyState
        icon={Rss}
        title={t("podcast:library.emptyTitle")}
        message={message || t("podcast:library.emptyMessage")}
        action={
          onAction
            ? {
                label: t("podcast:actions.findPodcasts"),
                onPress: onAction,
                icon: Search,
              }
            : undefined
        }
      />
    );
  }

  const copy =
    kind === "search"
      ? {
          title: t("podcast:discovery.emptyTitle"),
          message: t("podcast:discovery.emptyMessage"),
        }
      : kind === "downloads"
        ? {
            title: t("podcast:downloads.emptyTitle"),
            message: t("podcast:downloads.emptyMessage"),
          }
        : {
            title: t("podcast:playlists.emptyTitle"),
            message: t("podcast:playlists.emptyMessage"),
          };
  const Icon = emptyStateIcons[kind];

  return (
    <SurfaceCard className="items-center px-5 py-10">
      <View className="rounded-2xl p-4" style={themedStyles.emptyIconShell}>
        <Icon
          size={34}
          color={kind === "playlists" ? colors.text.muted : colors.text.primary}
        />
      </View>
      <Text className="mt-4 text-text-primary text-xl font-bold">
        {copy.title}
      </Text>
      <Text className="mt-2 text-center text-text-secondary text-sm">
        {message || copy.message}
      </Text>
    </SurfaceCard>
  );
}

const emptyStateIcons = {
  search: Search,
  downloads: CloudOff,
  playlists: ListMusic,
};

const continueItemKey = (item: PodcastHomeContinueItem) => String(item.id);
const surfaceRailContentStyle = { paddingEnd: 4 };
const squareAspectStyle = { aspectRatio: 1 };
