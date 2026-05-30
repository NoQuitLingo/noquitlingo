import {
  View,
  Text,
  TouchableOpacity,
  Image,
  Pressable,
  ActivityIndicator,
} from "react-native";
import { useRouter, usePathname } from "expo-router";
import {
  usePodcastStore,
  selectCurrentEpisode,
  selectIsPlaying,
  useDownloadStore,
} from "@lumoralingo/store";
import { Music, Play, Pause, X } from "lucide-react-native";
import { audioService } from "../services/AudioService";
import { getActiveMobilePersistenceScope } from "../lib/persistenceScope";
import {
  isTabNavigatorPath,
  mobileRoutes,
  shouldHideGlobalPlayerBar,
} from "../navigation/routes";
import {
  getPodcastPlayerStatusLabel,
  shouldPausePodcastPlayerOnToggle,
} from "../features/podcast/playerControls";
import {
  STYLE_PLAYER_COVER_FALLBACK,
  STYLE_PLAYER_FLOATING_SURFACE,
  STYLE_PLAYER_PRIMARY_BUTTON,
} from "./podcast/podcastStyles";

const PLAYER_ICON_COLOR = "#ffffff";

function persistCurrentDownloadedEpisodeCover(
  episodeId: number,
  imageUrl: string,
) {
  const store = useDownloadStore.getState();
  const matchingDownloads = Object.values(store.downloads).filter(
    (download) => download.episode?.id === episodeId,
  );

  if (matchingDownloads.length === 0) {
    return;
  }

  if (matchingDownloads.length === 1) {
    if (matchingDownloads[0]?.episode.image_url?.trim() === imageUrl) {
      return;
    }
    store.updateDownloadEpisode(
      episodeId,
      { image_url: imageUrl },
      matchingDownloads[0]?.scopeId,
    );
    return;
  }

  void getActiveMobilePersistenceScope().then((scope) => {
    const scopedDownload = matchingDownloads.find(
      (download) => download.scopeId === scope.scopeId,
    );
    if (scopedDownload?.episode.image_url?.trim() === imageUrl) {
      return;
    }
    useDownloadStore
      .getState()
      .updateDownloadEpisode(episodeId, { image_url: imageUrl }, scope.scopeId);
  });
}

export default function PlayerBar() {
  const router = useRouter();
  const pathname = usePathname();
  const currentEpisode = usePodcastStore(selectCurrentEpisode);
  const isPlaying = usePodcastStore(selectIsPlaying);
  const playbackDuration = usePodcastStore((state) => state.duration);
  const isBuffering = usePodcastStore((state) => state.isBuffering);

  // Hide on player screen and auth screens
  const isHidden = shouldHideGlobalPlayerBar(pathname);

  if (!currentEpisode || isHidden) return null;

  const shouldPauseOnToggle = shouldPausePodcastPlayerOnToggle({
    isCurrentEpisode: true,
    isBuffering,
    isPlaying,
  });

  const handlePress = () => {
    router.push(mobileRoutes.podcastPlayer(currentEpisode.id, pathname) as never);
  };

  const togglePlay = () => {
    if (shouldPauseOnToggle) {
      void audioService.pause();
    } else {
      void audioService.resume();
    }
  };

  const closePlayer = () => {
    const imageUrl = currentEpisode.image_url?.trim();
    if (imageUrl) {
      persistCurrentDownloadedEpisodeCover(currentEpisode.id, imageUrl);
    }
    usePodcastStore.getState().reset();
    void audioService.unload();
  };

  // Adjust bottom position based on if we are likely showing a tab bar
  // Routes inside (tabs) usually show tab bar
  // Note: pathname often doesn't include group name in Expo Router v3, check your version behavior
  // Assuming standard tabs are: /library, /podcast, /, /voice, /stats
  const isTabScreen = isTabNavigatorPath(pathname);

  const bottomClass = isTabScreen ? "bottom-[85px]" : "bottom-6";
  const playerStatusLabel = getPodcastPlayerStatusLabel({
    isEpisodeLoading: false,
    isBuffering,
    hasPlaybackTiming: playbackDuration > 1,
    isPlaying,
  });
  const isLoading = playerStatusLabel === "LOADING";
  const playbackLabel = isLoading
    ? "Loading"
    : isPlaying
      ? "Playing"
      : "Paused";

  return (
    <View className={`absolute ${bottomClass} left-0 right-0 px-3 z-50`}>
      <View
        className="border rounded-2xl p-2 flex-row items-center"
        style={STYLE_PLAYER_FLOATING_SURFACE}
      >
        <Pressable
          onPress={handlePress}
          className="flex-1 flex-row items-center mr-2"
          accessibilityRole="button"
          accessibilityLabel="Open podcast player"
        >
          {currentEpisode.image_url ? (
            <Image
              source={{ uri: currentEpisode.image_url }}
              resizeMode="cover"
              className="w-10 h-10 rounded-md mr-3"
            />
          ) : (
            <View
              className="w-10 h-10 rounded-md mr-3 items-center justify-center"
              style={STYLE_PLAYER_COVER_FALLBACK}
            >
              <Music size={16} color="#6b7280" />
            </View>
          )}

          <View className="flex-1">
            <Text
              className="text-text-primary text-xs font-bold font-sans"
              numberOfLines={1}
            >
              {currentEpisode.title}
            </Text>
            <Text
              className="text-accent-primary text-[10px] font-mono"
              numberOfLines={1}
            >
              {playbackLabel} •{" "}
              {Math.floor(
                currentEpisode.duration_seconds
                  ? currentEpisode.duration_seconds / 60
                  : 0,
              )}
              m
            </Text>
          </View>
        </Pressable>

        <TouchableOpacity
          onPress={togglePlay}
          accessibilityRole="button"
          accessibilityLabel={
            shouldPauseOnToggle ? "Pause podcast" : "Resume podcast"
          }
          accessibilityState={{ busy: isLoading }}
          className="w-8 h-8 rounded-full items-center justify-center mr-2"
          style={STYLE_PLAYER_PRIMARY_BUTTON}
        >
          {isLoading ? (
            <ActivityIndicator size="small" color={PLAYER_ICON_COLOR} />
          ) : isPlaying ? (
            <Pause size={16} color={PLAYER_ICON_COLOR} fill={PLAYER_ICON_COLOR} />
          ) : (
            <Play
              size={16}
              color={PLAYER_ICON_COLOR}
              fill={PLAYER_ICON_COLOR}
              className="ml-0.5"
            />
          )}
        </TouchableOpacity>

        <TouchableOpacity
          onPress={closePlayer}
          accessibilityRole="button"
          accessibilityLabel="Close podcast mini player"
          hitSlop={{ top: 10, right: 10, bottom: 10, left: 10 }}
          className="p-1"
        >
          <X size={16} color="#6b7280" />
        </TouchableOpacity>
      </View>
    </View>
  );
}
