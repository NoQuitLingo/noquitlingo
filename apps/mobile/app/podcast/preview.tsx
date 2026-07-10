import {
  View,
  ActivityIndicator,
  Text,
  TouchableOpacity,
  Alert,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter, Stack } from "expo-router";
import { usePodcastPreview, usePodcastMutations } from "@lumoralingo/shared";
import type { PodcastEpisodeProgressFilter } from "@lumoralingo/api";
import { useMemo, useState } from "react";
import { PodcastDetailView } from "../../src/components/podcast/PodcastDetailView";
import { ChevronLeft } from "lucide-react-native";
import { STYLE_BORDER_BOTTOM_DEFAULT } from "../../src/components/podcast/podcastStyles";
import {
  addEpisodeToPlaylist,
  getPlaylists,
} from "../../src/utils/podcastPlaylists";
import { surfaceStyles } from "../../src/styles/surfaces";
import { colorTokens } from "../../src/styles/tokens";
import { useActiveMobilePersistenceScopeKey } from "../../src/lib/useActiveMobilePersistenceScopeKey";
import { mobileRoutes } from "../../src/navigation/routes";
import { getPodcastSubscriptionErrorMessage } from "../../src/features/podcast/podcastSubscriptionFeedback";

const ICON_PRIMARY = colorTokens.text.primary;

export default function PodcastPreviewScreen() {
  const { rss_url } = useLocalSearchParams<{ rss_url: string }>();
  const router = useRouter();
  const [progressFilter, setProgressFilter] =
    useState<PodcastEpisodeProgressFilter>("all");
  const podcastScopeKey = useActiveMobilePersistenceScopeKey();
  const podcastQueryOptions = useMemo(
    () => ({ scopeKey: podcastScopeKey, enabled: Boolean(podcastScopeKey) }),
    [podcastScopeKey],
  );

  const { data, isLoading, error } = usePodcastPreview(
    rss_url as string,
    podcastQueryOptions,
  );
  const { subscribe, isSubscribing } = usePodcastMutations(podcastQueryOptions);

  if (error) {
    return (
      <View
        className="flex-1 justify-center items-center bg-surface-canvas"
        style={surfaceStyles.page}
      >
        <Text className="text-action-destructive-bg">{error}</Text>
      </View>
    );
  }

  if (isLoading || !data) {
    return (
      <View
        className="flex-1 justify-center items-center bg-surface-canvas"
        style={surfaceStyles.page}
      >
        <ActivityIndicator color={ICON_PRIMARY} size="large" />
      </View>
    );
  }

  const handleSubscribe = async () => {
    try {
      const feed = await subscribe(data.feed.rss_url);
      router.replace(
        mobileRoutes.podcastFeed(feed.id, { title: feed.title }) as never,
      );
    } catch (error) {
      Alert.alert(
        "Couldn't subscribe",
        getPodcastSubscriptionErrorMessage(error, "subscribe"),
      );
    }
  };

  const handleAddToPlaylist = async (episodeId: number) => {
    const playlists = await getPlaylists();
    if (playlists.length === 0) {
      Alert.alert(
        "No playlists",
        "Create a playlist first from Podcast > Playlists.",
      );
      return;
    }

    Alert.alert(
      "Add to playlist",
      "Choose destination",
      [
        ...playlists.slice(0, 6).map((playlist) => ({
          text: playlist.name,
          onPress: async () => {
            await addEpisodeToPlaylist(playlist.id, episodeId);
          },
        })),
        { text: "Cancel", style: "cancel" as const },
      ],
      { cancelable: true },
    );
  };

  return (
    <SafeAreaView className="flex-1 bg-surface-canvas" style={surfaceStyles.page}>
      <Stack.Screen options={{ headerShown: false }} />

      {/* Header */}
      <View
        className="h-14 flex-row items-center px-4 border-b border-border-default bg-surface-card"
        style={STYLE_BORDER_BOTTOM_DEFAULT}
      >
        <TouchableOpacity onPress={() => router.back()} className="p-2 -ml-2">
          <ChevronLeft color={ICON_PRIMARY} size={24} />
        </TouchableOpacity>
        <Text
          className="text-text-primary font-bold ml-2 text-sm"
          numberOfLines={1}
        >
          Preview: {data.feed.title}
        </Text>
      </View>

      <PodcastDetailView
        data={data}
        onSubscribe={handleSubscribe}
        isSubscribing={isSubscribing}
        progressFilter={progressFilter}
        onProgressFilterChange={setProgressFilter}
        onPlayEpisode={(episode) => {
          router.push({
            pathname: "/podcast/player",
            params: {
              episodeId: episode.id,
              // Pass initial data if not yet in DB?
              // Ideally player fetches from DB, but preview episodes might not be fully indexed?
              // Backend preview saves feed and episodes to DB, so IDs are valid.
            },
          });
        }}
        onAddToPlaylist={handleAddToPlaylist}
      />
    </SafeAreaView>
  );
}
