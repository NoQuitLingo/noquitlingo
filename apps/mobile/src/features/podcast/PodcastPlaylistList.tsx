import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { useRouter } from "expo-router";
import { podcastApi, type PodcastEpisode } from "@lumoralingo/api";
import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { ListMusic } from "lucide-react-native";

import { audioService } from "../../services/AudioService";
import { showNativeAlert } from "../../components/ui/nativeDialog";
import { getMobileActionFailureFeedback } from "../../utils/mobileActionFailure";
import { resolveAssetUrl } from "../../utils/navHelpers";
import type { PodcastPlaylist } from "../../utils/podcastPlaylists";
import { PodcastPlaylistCard } from "./PodcastPlaylistCard";
import {
  buildPodcastPlaylistCoverMap,
  getPodcastPlaylistCoverDataKey,
  getPodcastPlaylistCoverEpisodeIds,
  type PodcastPlaylistCoverBatchItem,
} from "./podcastPlaylistCovers";
import { useMobileTheme } from "../../theme/mobileThemeContext";

interface EpisodeBatchItem {
  episode: PodcastEpisode;
  feed: {
    id: number;
    title: string;
    image_url?: string | null;
  };
}

interface PodcastPlaylistListProps {
  playlists: PodcastPlaylist[];
  contentContainerStyle?: StyleProp<ViewStyle>;
  onDeletePlaylist?: (playlist: PodcastPlaylist) => Promise<void> | void;
}

interface PodcastPlaylistListSurfaceProps extends PodcastPlaylistListProps {
  coverImageUrls?: Record<string, string[]>;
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
  contentContainerStyle = DEFAULT_CONTENT_CONTAINER_STYLE,
  onDeletePlaylist,
}: PodcastPlaylistListProps) {
  const router = useRouter();
  const [playingPlaylistId, setPlayingPlaylistId] = useState<string | null>(
    null,
  );
  const [coverImageUrls, setCoverImageUrls] = useState<
    Record<string, string[]>
  >({});
  const coverBatchItemByEpisodeIdRef = useRef(
    new Map<number, PodcastPlaylistCoverBatchItem | null>(),
  );
  const coverDataKey = getPodcastPlaylistCoverDataKey(playlists);
  const coverPlaylists = useMemo(() => playlists, [coverDataKey]);

  useEffect(() => {
    let cancelled = false;
    const episodeIds = getPodcastPlaylistCoverEpisodeIds(coverPlaylists);
    if (episodeIds.length === 0) {
      setCoverImageUrls({});
      return;
    }

    const loadPlaylistCovers = async () => {
      try {
        const missingEpisodeIds = episodeIds.filter(
          (episodeId) => !coverBatchItemByEpisodeIdRef.current.has(episodeId),
        );
        if (missingEpisodeIds.length > 0) {
          const data = (await podcastApi.getEpisodesBatch(
            missingEpisodeIds,
          )) as PodcastPlaylistCoverBatchItem[];
          missingEpisodeIds.forEach((episodeId) =>
            coverBatchItemByEpisodeIdRef.current.set(episodeId, null),
          );
          data.forEach((item) =>
            coverBatchItemByEpisodeIdRef.current.set(item.episode.id, item),
          );
        }
        if (!cancelled) {
          setCoverImageUrls(
            buildPodcastPlaylistCoverMap(
              coverPlaylists,
              episodeIds
                .map((episodeId) =>
                  coverBatchItemByEpisodeIdRef.current.get(episodeId),
                )
                .filter((item): item is PodcastPlaylistCoverBatchItem =>
                  Boolean(item),
                ),
              resolveAssetUrl,
            ),
          );
        }
      } catch {
        // Keep already-rendered artwork while a refresh is temporarily unavailable.
      }
    };

    void loadPlaylistCovers();
    return () => {
      cancelled = true;
    };
  }, [coverDataKey, coverPlaylists]);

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
      try {
        const episodeIds = playlist.items.map((item) => item.episodeId);
        const data = (await podcastApi.getEpisodesBatch(
          episodeIds,
        )) as EpisodeBatchItem[];
        const indexMap = new Map<number, number>();
        episodeIds.forEach((id, index) => indexMap.set(id, index));
        const sorted = [...data].sort(
          (a, b) =>
            (indexMap.get(a.episode.id) ?? Number.MAX_SAFE_INTEGER) -
            (indexMap.get(b.episode.id) ?? Number.MAX_SAFE_INTEGER),
        );
        const firstItem = sorted[0];
        if (!firstItem) return;

        await audioService.playEpisode(firstItem.episode, 0, "normal", {
          mode: "playlist",
          playlistId: playlist.id,
          playlistName: playlist.name,
          sourceName: playlist.name,
          queue: sorted.map((entry) => entry.episode),
        });
        router.push({
          pathname: "/podcast/player",
          params: { episodeId: firstItem.episode.id.toString() },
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
