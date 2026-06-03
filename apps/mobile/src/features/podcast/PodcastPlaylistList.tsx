import { useCallback, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Text,
  TouchableOpacity,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { useRouter } from "expo-router";
import { podcastApi, type PodcastEpisode } from "@lumoralingo/api";
import { ListMusic, PlayCircle, Trash2 } from "lucide-react-native";

import { audioService } from "../../services/AudioService";
import {
  STYLE_BORDER_DEFAULT,
  STYLE_TINT_PRIMARY,
} from "../../components/podcast/podcastStyles";
import { colorTokens } from "../../styles/tokens";
import type { PodcastPlaylist } from "../../utils/podcastPlaylists";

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
  onDeletePlaylist?: (playlist: PodcastPlaylist) => void;
}

const DEFAULT_CONTENT_CONTAINER_STYLE: ViewStyle = { paddingBottom: 24 };

const getPlaylistKey = (item: PodcastPlaylist) => item.id;

export function PodcastPlaylistList({
  playlists,
  contentContainerStyle = DEFAULT_CONTENT_CONTAINER_STYLE,
  onDeletePlaylist,
}: PodcastPlaylistListProps) {
  const router = useRouter();
  const [playingPlaylistId, setPlayingPlaylistId] = useState<string | null>(null);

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
          queue: sorted.map((entry) => entry.episode),
        });
        router.push({
          pathname: "/podcast/player",
          params: { episodeId: firstItem.episode.id.toString() },
        });
      } finally {
        setPlayingPlaylistId(null);
      }
    },
    [playingPlaylistId, router],
  );

  const renderItem = useCallback(
    ({ item }: { item: PodcastPlaylist }) => (
      <View
        className="mb-3 flex-row items-center rounded-xl border border-border-default bg-surface-card p-4"
        style={STYLE_BORDER_DEFAULT}
      >
        <TouchableOpacity
          className="flex-1"
          onPress={() => router.push(`/podcast/playlist/${item.id}`)}
        >
          <View className="flex-row items-center gap-2">
            <Text
              className="text-text-primary font-bold flex-shrink"
              numberOfLines={1}
            >
              {item.name}
            </Text>
            {item.isDefault && (
              <View className="rounded-full border px-2 py-0.5" style={STYLE_TINT_PRIMARY}>
                <Text className="text-action-primary-bg text-[10px] font-bold uppercase">
                  Default queue
                </Text>
              </View>
            )}
          </View>
          <Text className="mt-1 text-text-muted text-xs">
            {item.items.length} episodes
          </Text>
        </TouchableOpacity>

        {item.items.length > 0 && (
          <TouchableOpacity
            className="mr-1 min-w-[72px] flex-row items-center justify-center rounded-full border px-3 py-2"
            style={STYLE_TINT_PRIMARY}
            disabled={playingPlaylistId !== null}
            onPress={() => void handlePlayFromTop(item)}
          >
            {playingPlaylistId === item.id ? (
              <ActivityIndicator size="small" color={colorTokens.text.primary} />
            ) : (
              <>
                <PlayCircle size={15} color={colorTokens.text.primary} />
                <Text className="ml-1 text-action-primary-bg text-xs font-bold">
                  Play
                </Text>
              </>
            )}
          </TouchableOpacity>
        )}

        {onDeletePlaylist && !item.isDefault && (
          <TouchableOpacity className="p-2" onPress={() => onDeletePlaylist(item)}>
            <Trash2 size={16} color={colorTokens.status.error} />
          </TouchableOpacity>
        )}
      </View>
    ),
    [handlePlayFromTop, onDeletePlaylist, playingPlaylistId, router],
  );

  return (
    <FlatList
      data={playlists}
      keyExtractor={getPlaylistKey}
      contentContainerStyle={contentContainerStyle}
      ListEmptyComponent={
        <View className="items-center py-14">
          <ListMusic size={34} color={colorTokens.text.muted} />
          <Text className="mt-3 text-text-muted text-sm">No playlists yet</Text>
        </View>
      }
      renderItem={renderItem}
    />
  );
}
