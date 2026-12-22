import { useCallback, useState } from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { FlatList } from "react-native-gesture-handler";
import { useRouter } from "expo-router";
import { authService } from "@noquitlingo/api";
import { readMobilePodcastLibraryEpisodes } from "./libraryQueries";
import { resolvePodcastReadAction } from "./resolvePodcastReadAction";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import { message as describeMessage } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import { ListMusic } from "lucide-react-native";

import { audioService } from "../../services/AudioService";
import { showNativeAlert } from "../../components/ui/nativeDialog";
import { getMobileActionFailureFeedback } from "../../utils/mobileActionFailure";
import type { PodcastPlaylist } from "../../utils/podcastPlaylists";
import { PodcastPlaylistCard } from "./PodcastPlaylistCard";
import { usePodcastPlaylistCovers } from "./usePodcastPlaylistCovers";
import { useMobileTheme } from "../../theme/mobileThemeContext";

interface PodcastPlaylistListProps {
  playlists: PodcastPlaylist[];
  coverImageUrls?: Record<string, string[]>;
  coverCacheOnly?: boolean;
  contentContainerStyle?: StyleProp<ViewStyle>;
  onDeletePlaylist?: (playlist: PodcastPlaylist) => Promise<void> | void;
}

interface PodcastPlaylistListSurfaceProps extends PodcastPlaylistListProps {
  playingPlaylistId?: string | null;
  onOpenPlaylist: (playlist: PodcastPlaylist) => void;
  onPlayFromTop: (playlist: PodcastPlaylist) => void;
}

const DEFAULT_CONTENT_CONTAINER_STYLE: ViewStyle = { paddingBottom: 24 };

const getPlaylistKey = (item: PodcastPlaylist) => item.id;

export function PodcastPlaylistListSurface({
  playlists,
  contentContainerStyle = DEFAULT_CONTENT_CONTAINER_STYLE,
  onDeletePlaylist,
  coverImageUrls = {},
  coverCacheOnly = false,
  playingPlaylistId = null,
  onOpenPlaylist,
  onPlayFromTop,
}: PodcastPlaylistListSurfaceProps) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const [deletePlaylistId, setDeletePlaylistId] = useState<string | null>(null);
  const showDelete = useCallback((playlist: PodcastPlaylist) => {
    setDeletePlaylistId(playlist.id);
  }, []);
  const dismissDelete = useCallback(() => setDeletePlaylistId(null), []);
  const renderItem = useCallback(
    ({ item }: { item: PodcastPlaylist }) => (
      <PodcastPlaylistCard
        coverImageUrls={coverImageUrls[item.id]}
        coverCacheOnly={coverCacheOnly}
        isDeleteVisible={deletePlaylistId === item.id}
        onShowDelete={showDelete}
        onDismissDelete={dismissDelete}
        isPlaybackDisabled={playingPlaylistId !== null}
        isPlaying={playingPlaylistId === item.id}
        onDeletePlaylist={onDeletePlaylist}
        onOpenPlaylist={onOpenPlaylist}
        onPlayFromTop={onPlayFromTop}
        playlist={item}
      />
    ),
    [
      coverImageUrls,
      coverCacheOnly,
      deletePlaylistId,
      dismissDelete,
      showDelete,
      onDeletePlaylist,
      onOpenPlaylist,
      onPlayFromTop,
      playingPlaylistId,
    ],
  );

  return (
    <Pressable
      accessible={false}
      focusable={false}
      onPress={dismissDelete}
      style={styles.listSurface}
    >
      <FlatList
        testID="playlist-grid"
        showsVerticalScrollIndicator={false}
        // Keep diagonal vertical drags from being stolen by the tab pager,
        // while leaving touch-down available to card taps and long presses.
        disallowInterruption
        shouldActivateOnStart={false}
        data={playlists}
        onScrollBeginDrag={dismissDelete}
        numColumns={2}
        initialNumToRender={3}
        maxToRenderPerBatch={2}
        windowSize={5}
        removeClippedSubviews={false}
        keyExtractor={getPlaylistKey}
        contentContainerStyle={contentContainerStyle}
        columnWrapperStyle={styles.gridRow}
        ListEmptyComponent={
          <View className="items-center py-14">
            <ListMusic size={34} color={colors.text.muted} />
            <Text className="mt-3 text-text-muted text-sm">
              {t("podcast:playlists.emptyTitle")}
            </Text>
            <Text className="mt-2 text-center text-text-muted text-xs">
              {t("podcast:playlists.emptyFeedMessage")}
            </Text>
          </View>
        }
        keyboardShouldPersistTaps="handled"
        renderItem={renderItem}
      />
    </Pressable>
  );
}

export function PodcastPlaylistList({
  playlists,
  coverImageUrls: providedCoverImageUrls,
  coverCacheOnly = false,
  contentContainerStyle = DEFAULT_CONTENT_CONTAINER_STYLE,
  onDeletePlaylist,
}: PodcastPlaylistListProps) {
  const router = useRouter();
  const [playingPlaylistId, setPlayingPlaylistId] = useState<string | null>(
    null,
  );
  const loadedCoverImageUrls = usePodcastPlaylistCovers(
    playlists,
    providedCoverImageUrls !== undefined
      ? "disabled"
      : coverCacheOnly
        ? "cache-only"
        : "online",
  );
  const coverImageUrls = providedCoverImageUrls ?? loadedCoverImageUrls;

  const handleOpenPlaylist = useCallback(
    (playlist: PodcastPlaylist) => {
      router.push(`/podcast/playlist/${playlist.id}`);
    },
    [router],
  );

  const handlePlayFromTop = useCallback(
    async (playlist: PodcastPlaylist) => {
      if (playingPlaylistId || playlist.items.length === 0) return;

      setPlayingPlaylistId(playlist.id);
      const isCurrent = authService.captureRuntimeGuard();
      try {
        const episodeIds = playlist.items.map((item) => item.episodeId);
        const firstEpisode = await resolvePodcastReadAction(episodeIds[0], {
          allowDownloadedAudio: true,
          signal: new AbortController().signal,
          expectedScope: getMobileClientCache().getScope(),
        });
        if (!isCurrent()) return;
        // Optional queue metadata must not prevent a retained first episode
        // from playing when this exact batch has never been viewed online.
        const data = await readMobilePodcastLibraryEpisodes(episodeIds)
          .then((result) => result.data)
          .catch((error) => {
            if (error?.code !== "unavailable") throw error;
            return [{ episode: firstEpisode }];
          });
        if (!isCurrent()) return;
        const indexMap = new Map<number, number>();
        episodeIds.forEach((id, index) => indexMap.set(id, index));
        const sorted = [...data].sort(
          (a, b) =>
            (indexMap.get(a.episode.id) ?? Number.MAX_SAFE_INTEGER) -
            (indexMap.get(b.episode.id) ?? Number.MAX_SAFE_INTEGER),
        );
        await audioService.playEpisode(firstEpisode, 0, "normal", {
          mode: "playlist",
          playlistId: playlist.id,
          playlistName: playlist.name,
          sourceName: playlist.name,
          queue: sorted.map((entry) => entry.episode),
        });
        if (!isCurrent()) return;
        router.push({
          pathname: "/podcast/player",
          params: { episodeId: firstEpisode.id.toString() },
        });
      } catch (error) {
        void showNativeAlert(
          getMobileActionFailureFeedback(
            error,
            {
              titleDescriptor: describeMessage(
                "podcast:playlists.playFailedTitle",
              ),
              messageDescriptor: describeMessage(
                "podcast:playlists.playFailedMessage",
              ),
            },
            { operation: "podcast.playlist.play" },
          ),
        );
      } finally {
        setPlayingPlaylistId(null);
      }
    },
    [playingPlaylistId, router],
  );

  return (
    <PodcastPlaylistListSurface
      playlists={playlists}
      contentContainerStyle={contentContainerStyle}
      coverImageUrls={coverImageUrls}
      coverCacheOnly={coverCacheOnly}
      onDeletePlaylist={onDeletePlaylist}
      playingPlaylistId={playingPlaylistId}
      onOpenPlaylist={handleOpenPlaylist}
      onPlayFromTop={handlePlayFromTop}
    />
  );
}

const styles = StyleSheet.create({
  listSurface: {
    flex: 1,
  },
  gridRow: {
    alignItems: "flex-start",
    justifyContent: "space-between",
  },
});
