import {
  View,
  Text,
  Image,
  TouchableOpacity,
  ActivityIndicator,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { podcastApi } from "@lumoralingo/api";
import { useEffect, useMemo, useState } from "react";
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
} from "lucide-react-native";
import { formatDuration } from "@lumoralingo/shared";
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
} from "../../src/components/podcast/podcastStyles";
import {
  getPodcastPlayerCollapseFallback,
  mobileRoutes,
} from "../../src/navigation/routes";
import {
  getPodcastPlayerPrimaryActions,
  getPodcastPlayerStatusLabel,
  PODCAST_PLAYBACK_SPEED_OPTIONS,
} from "../../src/features/podcast/playerControls";
import { useActiveMobilePersistenceScopeKey } from "../../src/lib/useActiveMobilePersistenceScopeKey";
import {
  getScopedPodcastActiveDownload,
  getScopedPodcastDownload,
} from "../../src/features/podcast/downloadScope";
import { surfaceStyles } from "../../src/styles/surfaces";

const PLAYER_ICON_COLOR = "#ffffff";

export default function PodcastPlayerScreen() {
  const { episodeId, returnTo } = useLocalSearchParams<{
    episodeId: string;
    returnTo?: string;
  }>();
  const router = useRouter();
  const id = parseInt(episodeId, 10);
  const collapseTarget = getPodcastPlayerCollapseFallback(returnTo);
  const [openPanel, setOpenPanel] = useState<"speed" | null>(null);
  const downloadScopeKey = useActiveMobilePersistenceScopeKey();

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
    isLoading,
    error,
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

  // Download State
  const downloadMap = useDownloadStore((state) => state.downloads);
  const activeDownloadMap = useDownloadStore((state) => state.activeDownloads);
  const download = getScopedPodcastDownload(downloadMap, id, downloadScopeKey);
  const activeDownload = getScopedPodcastActiveDownload(
    activeDownloadMap,
    id,
    downloadScopeKey,
  );

  // Display Episode: Prefer podcast store > downloaded episode > fetched from API
  const displayEpisode = useMemo(() => {
    const downloadedEpisode = download?.episode;
    if (currentEpisode?.id === id) {
      const imageUrl =
        episode?.image_url ||
        downloadedEpisode?.image_url ||
        currentEpisode.image_url;
      return imageUrl === currentEpisode.image_url
        ? currentEpisode
        : { ...currentEpisode, image_url: imageUrl };
    }
    return downloadedEpisode || episode;
  }, [currentEpisode, download?.episode, episode, id]);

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

  const togglePlay = () => {
    if (isPlaying) {
      void audioService.pause();
    } else {
      void audioService.resume();
    }
  };

  const seek = async (millis: number) => {
    await audioService.seek(millis);
  };

  const setPlaybackRate = (rate: number) => {
    void audioService.setRate(rate);
    setOpenPanel(null);
  };

  const handleDownload = () => {
    if (download) {
      downloadService.deleteDownload(id);
    } else if (displayEpisode) {
      downloadService.downloadEpisode(displayEpisode);
    }
  };

  const handleCollapse = () => {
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
  const progressPercent = duration > 0 ? (position / duration) * 100 : 0;
  const activeSpeed = playbackRate;
  const primaryActions = getPodcastPlayerPrimaryActions({ playbackRate });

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
        <TouchableOpacity onPress={handleDownload}>
          {download ? (
            <CheckCircle color="#1b1f24" size={24} />
          ) : activeDownload ? (
            <ActivityIndicator size="small" color="#1b1f24" />
          ) : (
            <Download color="#1b1f24" size={24} />
          )}
        </TouchableOpacity>
      </View>

      <View className="flex-1 justify-center items-center px-8">
        {/* Artwork */}
        <View
          className="w-64 h-64 rounded-2xl bg-bg-surface border border-border-default shadow-xl mb-8 overflow-hidden"
          style={STYLE_BORDER_DEFAULT}
        >
          {displayEpisode.image_url ? (
            <Image
              source={{ uri: displayEpisode.image_url }}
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

        {/* Info */}
        <View className="w-full mb-8">
          <Text
            className="text-text-primary text-2xl font-bold font-serif text-center mb-2"
            numberOfLines={2}
          >
            {displayEpisode.title}
          </Text>
          <Text
            className="text-text-secondary text-sm text-center"
            numberOfLines={1}
          >
            Podcast Episode
          </Text>
        </View>

        {/* Progress */}
        <View className="w-full mb-6">
          <View className="h-1 bg-bg-elevated rounded-full mb-2 overflow-hidden">
            <View
              className="h-full bg-accent-primary"
              style={{ width: `${progressPercent}%` }}
            />
          </View>
          <View className="flex-row justify-between">
            <Text className="text-text-muted text-xs font-mono">
              {formatDuration(position / 60000)}
            </Text>
            <Text className="text-text-muted text-xs font-mono">
              {formatDuration((duration - position) / 60000)}
            </Text>
          </View>
        </View>

        {/* Actions */}
        <View className="w-full mb-8">
          <View className="flex-row justify-center gap-2">
            {primaryActions.map((action) => (
              <TouchableOpacity
                key={action.key}
                accessibilityRole="button"
                accessibilityState={{ expanded: openPanel === action.key }}
                onPress={() =>
                  setOpenPanel((current) =>
                    current === action.key ? null : action.key,
                  )
                }
                className="h-10 rounded-full border px-4 flex-row items-center justify-center gap-2"
                style={
                  openPanel === action.key
                    ? STYLE_PLAYER_SPEED_ACTIVE
                    : STYLE_PLAYER_SPEED_OPTION
                }
              >
                <Gauge
                  size={15}
                  color={openPanel === action.key ? "#ffffff" : "#6b7280"}
                />
                <Text
                  className={`text-xs font-bold ${
                    openPanel === action.key ? "text-white" : "text-text-muted"
                  }`}
                >
                  {action.label}
                </Text>
                <Text
                  className={`font-mono text-xs font-bold ${
                    openPanel === action.key ? "text-white" : "text-text-primary"
                  }`}
                >
                  {action.value}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          {openPanel === "speed" ? (
            <View
              className="mt-3 rounded-2xl border p-3"
              style={STYLE_PLAYER_SPEED_OPTION}
            >
              <View className="mb-3 flex-row items-center justify-between">
                <Text className="text-text-primary text-sm font-bold">
                  Playback speed
                </Text>
                <Text className="text-text-muted text-xs">
                  Applies to this and future episodes
                </Text>
              </View>
              <View className="flex-row flex-wrap justify-center gap-2">
                {PODCAST_PLAYBACK_SPEED_OPTIONS.map((speed) => {
                  const selected = Math.abs(activeSpeed - speed) < 0.001;
                  return (
                    <TouchableOpacity
                      key={speed}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      onPress={() => setPlaybackRate(speed)}
                      className="h-9 min-w-[48px] rounded-full border px-3 items-center justify-center"
                      style={
                        selected
                          ? STYLE_PLAYER_SPEED_ACTIVE
                          : STYLE_PLAYER_SPEED_OPTION
                      }
                    >
                      <Text
                        className={`font-mono text-xs font-bold ${
                          selected ? "text-white" : "text-text-secondary"
                        }`}
                      >
                        {speed}x
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>
          ) : null}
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
    </SafeAreaView>
  );
}
