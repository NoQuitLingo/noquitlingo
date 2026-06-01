import { ActivityIndicator, ScrollView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import {
  BookOpen,
  CheckCircle,
  CloudOff,
  Download,
  Heart,
  ListMusic,
  ListPlus,
  Pause,
  PlayCircle,
  RefreshCw,
  Rss,
  Search,
  Trash2,
  XCircle,
} from "lucide-react-native";

import { IconButton, SurfaceCard } from "../../components/ui";
import { colorTokens, rgbaToken } from "../../styles/tokens";
import { surfaceStyles } from "../../styles/surfaces";
import { statusToViewStyle } from "../../styles/status";
import { PodcastArtworkImage } from "./PodcastArtworkImage";

type PressHandler = () => void;

export type PodcastHomeContinueItem = {
  id: string | number;
  title: string;
  feedTitle: string;
  artworkUris?: string[];
  progressPercent: number;
  remainingLabel: string;
};

export type PodcastHomeActiveDownloadStatus = "pending" | "downloading" | "paused" | "error";

export type PodcastHomeEmptyStateKind = "library" | "search" | "downloads" | "playlists";

const styles = StyleSheet.create({
  neutralBorder: {
    backgroundColor: colorTokens.surface.card,
    borderColor: colorTokens.border.default,
  },
  elevatedBorder: {
    backgroundColor: colorTokens.surface.raised,
    borderColor: colorTokens.border.default,
  },
  activeBorder: {
    borderColor: colorTokens.action.primaryBg,
  },
  activeCoverBorder: {
    borderColor: colorTokens.text.inverse,
  },
  downloadCoverShell: {
    backgroundColor: colorTokens.surface.raised,
    borderColor: colorTokens.border.default,
    borderWidth: 1,
  },
  continueOverlay: {
    backgroundColor: rgbaToken(colorTokens.surface.inverseRgb, 0.16),
  },
  continueProgressTrack: {
    backgroundColor: rgbaToken(colorTokens.surface.raisedRgb, 0.82),
  },
  imageOverlay: {
    backgroundColor: rgbaToken(colorTokens.surface.inverseRgb, 0.34),
  },
  activeImageOverlay: {
    backgroundColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.64),
  },
  emptyIconShell: {
    backgroundColor: rgbaToken(colorTokens.surface.inverseRgb, 0.1),
  },
});

const clampPercent = (value: number) => Math.max(0, Math.min(100, value));

const getActiveDownloadIcon = (status: PodcastHomeActiveDownloadStatus) => {
  if (status === "downloading" || status === "pending") {
    return <Download color={colorTokens.text.primary} size={18} />;
  }
  if (status === "paused") {
    return <Pause color={colorTokens.status.warning} size={18} />;
  }
  return <XCircle color={colorTokens.status.error} size={18} />;
};

export function PodcastHomeContinueRail({
  items,
  onPressItem,
}: {
  items: PodcastHomeContinueItem[];
  onPressItem: (item: PodcastHomeContinueItem) => void;
}) {
  if (items.length === 0) return null;

  return (
    <View className="mb-5">
      <View className="mb-2 flex-row items-center">
        <Text className="text-text-muted text-xs font-bold uppercase">Continue Listening</Text>
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={surfaceRailContentStyle}>
        {items.map((item) => {
          const progress = clampPercent(item.progressPercent);
          return (
            <TouchableOpacity
              key={item.id}
              onPress={() => onPressItem(item)}
              className="mr-3 w-36 overflow-hidden rounded-xl border bg-surface-card"
              style={surfaceStyles.card}
              activeOpacity={0.92}
            >
              <View className="relative" style={squareAspectStyle}>
                <PodcastArtworkImage uris={item.artworkUris} className="h-full w-full" />
                <View className="absolute inset-0" style={styles.continueOverlay} />
                <View className="absolute bottom-0 left-0 right-0 h-1 overflow-hidden" style={styles.continueProgressTrack}>
                  <View className="h-full bg-action-primary-bg" style={{ width: `${Math.max(3, progress)}%` }} />
                </View>
              </View>

              <View className="p-2.5">
                <Text className="text-text-primary text-xs font-semibold" numberOfLines={2}>
                  {item.title}
                </Text>
                <Text className="mt-0.5 text-text-muted text-[10px]" numberOfLines={1}>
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
  const progressPercent = clampPercent(progress * 100);
  const showRetry = status === "paused" || status === "error";

  return (
    <View className="mb-2 flex-row items-center rounded-xl border border-border-default bg-surface-card p-3" style={styles.neutralBorder}>
      <View className="mr-3 h-11 w-11 items-center justify-center rounded bg-surface-raised" style={styles.elevatedBorder}>
        {getActiveDownloadIcon(status)}
      </View>
      <View className="flex-1">
        <Text className="text-text-primary text-sm font-bold" numberOfLines={1}>
          {title}
        </Text>
        <View className="mt-1 flex-row items-center">
          <View className="mr-2 h-1.5 flex-1 overflow-hidden rounded-full bg-surface-raised" style={styles.elevatedBorder}>
            <View className="h-full rounded-full bg-action-primary-bg" style={{ width: `${progressPercent}%` }} />
          </View>
          <Text className="text-text-muted text-xs font-mono">{Math.round(progressPercent)}%</Text>
        </View>
        {status === "error" && errorMessage ? (
          <Text className="mt-1 text-action-destructive-bg text-[11px]" numberOfLines={1}>
            {errorMessage}
          </Text>
        ) : null}
      </View>
      <View className="ml-2 flex-row items-center gap-1.5">
        {showRetry ? (
          <IconButton onPress={onRetry} icon={<RefreshCw color={colorTokens.status.error} size={16} />} style={statusToViewStyle("danger")} />
        ) : null}
        <IconButton onPress={onCancel} icon={<XCircle color={colorTokens.status.error} size={16} />} style={statusToViewStyle("danger")} />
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
  return (
    <TouchableOpacity
      className="mb-2 flex-row items-center rounded-xl border border-border-default bg-surface-card p-3"
      activeOpacity={0.92}
      onPress={onPress}
      style={[styles.neutralBorder, isActive ? styles.activeBorder : null]}
    >
      <View className="mr-3 h-12 w-12 overflow-hidden rounded bg-surface-raised" style={[styles.downloadCoverShell, isActive ? styles.activeCoverBorder : null]}>
        <PodcastArtworkImage uris={artworkUris} className="h-full w-full" />
        <View className="absolute inset-0 items-center justify-center" style={isActive ? styles.activeImageOverlay : styles.imageOverlay}>
          {isBuffering ? (
            <ActivityIndicator size="small" color={colorTokens.text.inverse} />
          ) : isPlaying ? (
            <Pause size={16} color={colorTokens.text.inverse} />
          ) : isFinished ? (
            <CheckCircle size={16} color={colorTokens.status.success} />
          ) : (
            <PlayCircle size={16} color={colorTokens.text.inverse} />
          )}
        </View>
      </View>

      <View className="flex-1">
        <Text className={`text-sm font-bold ${isFinished ? "text-text-muted" : "text-text-primary"}`} numberOfLines={1}>
          {title}
        </Text>
        <View className="mt-1 flex-row flex-wrap items-center gap-2">
          <Text className="text-text-muted text-xs">{metadata}</Text>
          {isFinished ? (
            <View className="flex-row items-center rounded-md border px-2 py-0.5" style={statusToViewStyle("success")}>
              <CheckCircle size={10} color={colorTokens.status.success} />
              <Text className="ml-1 text-status-success-fg text-[10px] font-mono uppercase">Completed</Text>
            </View>
          ) : null}
        </View>
      </View>

      <View className="ml-2 flex-row items-center gap-1.5">
        <IconButton
          disabled={favoriteBusy}
          onPress={onToggleFavorite}
          style={isFavorite ? statusToViewStyle("danger") : undefined}
          icon={
            favoriteBusy ? (
              <ActivityIndicator size="small" color={colorTokens.text.muted} />
            ) : (
              <Heart size={16} color={isFavorite ? colorTokens.status.error : colorTokens.text.muted} fill={isFavorite ? colorTokens.status.error : "none"} />
            )
          }
        />
        <IconButton onPress={onAddToPlaylist} icon={<ListPlus size={16} color={colorTokens.text.muted} />} />
        <IconButton onPress={onOpenIntensive} icon={<BookOpen size={16} color={colorTokens.action.primaryBg} />} style={statusToViewStyle("primary")} />
        <IconButton onPress={onDelete} icon={<Trash2 size={16} color={colorTokens.status.error} />} style={statusToViewStyle("danger")} />
      </View>
    </TouchableOpacity>
  );
}

export function PodcastHomeFavoriteEpisodeRow({
  title,
  feedTitle,
  artworkUris,
  isOffline = false,
  favoriteBusy = false,
  onPress,
  onRemoveFavorite,
  onAddToPlaylist,
  onOpenIntensive,
  onToggleDownload,
}: {
  title: string;
  feedTitle?: string;
  artworkUris?: string[];
  isOffline?: boolean;
  favoriteBusy?: boolean;
  onPress?: PressHandler;
  onRemoveFavorite?: PressHandler;
  onAddToPlaylist?: PressHandler;
  onOpenIntensive?: PressHandler;
  onToggleDownload?: PressHandler;
}) {
  return (
    <TouchableOpacity className="mb-2 flex-row items-center rounded-xl border border-border-default bg-surface-card p-3" activeOpacity={0.92} onPress={onPress} style={styles.neutralBorder}>
      <View className="mr-3 h-12 w-12 overflow-hidden rounded bg-surface-raised" style={styles.elevatedBorder}>
        <PodcastArtworkImage uris={artworkUris} className="h-full w-full" />
        <View className="absolute inset-0 items-center justify-center" style={styles.imageOverlay}>
          <PlayCircle size={16} color={colorTokens.text.inverse} />
        </View>
      </View>

      <View className="flex-1">
        <Text className="text-text-primary text-sm font-semibold" numberOfLines={2}>
          {title}
        </Text>
        {feedTitle ? (
          <Text className="mt-1 text-text-muted text-xs" numberOfLines={1}>
            {feedTitle}
          </Text>
        ) : null}
      </View>

      <View className="ml-2 flex-row items-center gap-1.5">
        <IconButton
          disabled={favoriteBusy}
          onPress={onRemoveFavorite}
          style={statusToViewStyle("danger")}
          icon={
            favoriteBusy ? (
              <ActivityIndicator size="small" color={colorTokens.text.muted} />
            ) : (
              <Heart size={16} color={colorTokens.status.error} fill={colorTokens.status.error} />
            )
          }
        />
        <IconButton onPress={onAddToPlaylist} icon={<ListPlus size={16} color={colorTokens.text.muted} />} />
        <IconButton onPress={onOpenIntensive} icon={<BookOpen size={16} color={colorTokens.action.primaryBg} />} style={statusToViewStyle("primary")} />
        <IconButton
          onPress={onToggleDownload}
          icon={isOffline ? <CloudOff size={16} color={colorTokens.status.success} /> : <Download size={16} color={colorTokens.text.muted} />}
          style={isOffline ? statusToViewStyle("success") : undefined}
        />
      </View>
    </TouchableOpacity>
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
  return (
    <View className="mb-2 flex-row items-center rounded-xl border border-border-default bg-surface-card p-3" style={styles.neutralBorder}>
      <TouchableOpacity className="flex-1" onPress={onPress} activeOpacity={0.88}>
        <Text className="text-text-primary font-bold" numberOfLines={1}>
          {name}
        </Text>
        <Text className="mt-1 text-text-muted text-xs">{episodeCount} {episodeCount === 1 ? "episode" : "episodes"}</Text>
      </TouchableOpacity>
      <TouchableOpacity className="p-2" onPress={onDelete} activeOpacity={0.88}>
        <Trash2 size={16} color={colorTokens.status.error} />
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
  const config = emptyStateConfig[kind];
  const Icon = config.Icon;

  return (
    <SurfaceCard className="items-center px-5 py-10">
      <View className="rounded-2xl p-4" style={styles.emptyIconShell}>
        <Icon size={34} color={kind === "playlists" ? colorTokens.text.muted : colorTokens.text.primary} />
      </View>
      <Text className="mt-4 text-text-primary text-xl font-bold">{config.title}</Text>
      <Text className="mt-2 text-center text-text-secondary text-sm">{message || config.message}</Text>
      {config.actionLabel && onAction ? (
        <TouchableOpacity className="mt-5 rounded-xl bg-action-primary-bg px-4 py-2.5" onPress={onAction} activeOpacity={0.9}>
          <View className="flex-row items-center">
            <config.ActionIcon size={14} color={colorTokens.text.inverse} />
            <Text className="ml-1.5 text-text-inverse text-[11px] font-bold uppercase">{config.actionLabel}</Text>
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
    message: "Search for your favorite podcasts or import existing subscriptions.",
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
} satisfies Record<PodcastHomeEmptyStateKind, { Icon: typeof Rss; ActionIcon: typeof Search; title: string; message: string; actionLabel?: string }>;

const surfaceRailContentStyle = { paddingRight: 4 };
const squareAspectStyle = { aspectRatio: 1 };
