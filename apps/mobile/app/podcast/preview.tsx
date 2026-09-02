import { View, ActivityIndicator, Text, TouchableOpacity } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter, Stack } from "expo-router";
import { usePodcastPreview, usePodcastMutations } from "@lumoralingo/shared";
import type { PodcastEpisodeProgressFilter } from "@lumoralingo/api";
import { useEffect, useMemo, useState } from "react";
import { PodcastDetailView } from "../../src/components/podcast/PodcastDetailView";
import { ChevronLeft } from "lucide-react-native";
import { STYLE_BORDER_BOTTOM_DEFAULT } from "../../src/components/podcast/podcastStyles";
import {
  addEpisodeToPlaylist,
  createPlaylistWithEpisode,
  getPlaylists,
  type PodcastPlaylist,
} from "../../src/utils/podcastPlaylists";
import { nativeWindFallbacks } from "../../src/styles/nativeWindFallbacks";
import { surfaceStyles } from "../../src/styles/surfaces";
import { colorTokens } from "../../src/styles/tokens";
import { useActiveMobilePersistenceScopeKey } from "../../src/lib/useActiveMobilePersistenceScopeKey";
import { mobileRoutes } from "../../src/navigation/routes";
import { getPodcastSubscriptionErrorMessage } from "../../src/features/podcast/podcastSubscriptionFeedback";
import { PodcastPlaylistModal } from "../../src/features/podcast/PodcastPlaylistModal";
import { showNativeAlert } from "../../src/components/ui/nativeDialog";
import {
  getMobileActionFailureFeedback,
  reportMobileActionFailure,
} from "../../src/utils/mobileActionFailure";

const ICON_PRIMARY = colorTokens.text.primary;

export default function PodcastPreviewScreen() {
  const { rss_url } = useLocalSearchParams<{ rss_url: string }>();
  const router = useRouter();
  const [progressFilter, setProgressFilter] =
    useState<PodcastEpisodeProgressFilter>("all");
  const [playlistModalOpen, setPlaylistModalOpen] = useState(false);
  const [playlistTargetEpisodeId, setPlaylistTargetEpisodeId] = useState<
    number | null
  >(null);
  const [playlistSaving, setPlaylistSaving] = useState(false);
  const [playlistFeedback, setPlaylistFeedback] = useState<string | null>(null);
  const [playlists, setPlaylists] = useState<PodcastPlaylist[]>([]);
  const podcastScopeKey = useActiveMobilePersistenceScopeKey();
  const podcastQueryOptions = useMemo(
    () => ({ scopeKey: podcastScopeKey, enabled: Boolean(podcastScopeKey) }),
    [podcastScopeKey],
  );

  const { data, isLoading, error, failure, refetch } = usePodcastPreview(
    rss_url as string,
    podcastQueryOptions,
  );
  const { subscribe, isSubscribing } = usePodcastMutations(podcastQueryOptions);

  useEffect(() => {
    if (!failure) return;
    reportMobileActionFailure(failure, {
      operation: "podcast.preview.load",
    });
  }, [failure]);

  if (error) {
    return (
      <View
        className="flex-1 justify-center items-center bg-surface-canvas"
        style={surfaceStyles.page}
      >
        <Text
          accessibilityRole="header"
          className="text-text-primary text-lg font-semibold"
        >
          Podcast unavailable
        </Text>
        <Text className="text-text-secondary mt-2 mb-4 text-center px-6">
          We couldn't open this podcast. Check your connection and try again.
        </Text>
        <View className="flex-row gap-3">
          <TouchableOpacity
            accessibilityRole="button"
            onPress={() => void refetch()}
            className="rounded-xl bg-action-primary-bg px-4 py-3"
          >
            <Text className="text-action-primary-fg font-semibold">
              Try Again
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            accessibilityRole="button"
            onPress={() => router.back()}
            className="rounded-xl border border-border-default bg-surface-card px-4 py-3"
            style={nativeWindFallbacks.borderDefault}
          >
            <Text className="text-text-primary font-semibold">Back</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  if (isLoading || !data) {
    return (
      <View
        className="flex-1 justify-center items-center bg-surface-canvas"
        style={surfaceStyles.page}
      >
        <View
          accessible
          accessibilityRole="progressbar"
          accessibilityLabel="Opening podcast"
        >
          <ActivityIndicator color={ICON_PRIMARY} size="large" />
        </View>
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
      reportMobileActionFailure(error, {
        operation: "podcast.subscription.subscribe",
      });
      void showNativeAlert({
        title: "Subscription not added",
        message: getPodcastSubscriptionErrorMessage(error, "subscribe"),
      });
    }
  };

  const handleAddToPlaylist = async (episodeId: number) => {
    setPlaylistTargetEpisodeId(episodeId);
    setPlaylistFeedback(null);
    try {
      setPlaylists(await getPlaylists());
      setPlaylistModalOpen(true);
    } catch (playlistError) {
      void showNativeAlert(
        getMobileActionFailureFeedback(
          playlistError,
          {
            title: "Playlists unavailable",
            message: "We couldn't load your playlists. Try again.",
          },
          { operation: "podcast.playlists.load_for_episode" },
        ),
      );
    }
  };

  const handleSelectPlaylist = async (playlistId: string) => {
    if (playlistSaving || playlistTargetEpisodeId == null) return;
    try {
      setPlaylistSaving(true);
      await addEpisodeToPlaylist(playlistId, playlistTargetEpisodeId);
      setPlaylists(await getPlaylists());
      setPlaylistFeedback(null);
    } catch (playlistError) {
      setPlaylistFeedback(
        getMobileActionFailureFeedback(
          playlistError,
          {
            title: "Episode not added",
            message: "We couldn't add this episode to the playlist. Try again.",
          },
          { operation: "podcast.playlist.episode_add" },
        ).message,
      );
    } finally {
      setPlaylistSaving(false);
    }
  };

  const handleCreatePlaylist = async (name: string) => {
    if (playlistSaving || playlistTargetEpisodeId == null) return;
    try {
      setPlaylistSaving(true);
      await createPlaylistWithEpisode(name, playlistTargetEpisodeId);
      setPlaylists(await getPlaylists());
      setPlaylistFeedback(null);
    } catch (playlistError) {
      setPlaylistFeedback(
        getMobileActionFailureFeedback(
          playlistError,
          {
            title: "Playlist not created",
            message: "The playlist wasn't created. Try again.",
          },
          { operation: "podcast.playlist.create_with_episode" },
        ).message,
      );
    } finally {
      setPlaylistSaving(false);
    }
  };

  return (
    <SafeAreaView
      className="flex-1 bg-surface-canvas"
      style={surfaceStyles.page}
    >
      <Stack.Screen options={{ headerShown: false }} />

      {/* Header */}
      <View
        className="h-14 flex-row items-center px-4 border-b border-border-default bg-surface-card"
        style={STYLE_BORDER_BOTTOM_DEFAULT}
      >
        <TouchableOpacity
          accessibilityLabel="Back to podcast search"
          accessibilityRole="button"
          onPress={() => router.back()}
          className="p-2 -ml-2"
        >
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
      <PodcastPlaylistModal
        visible={playlistModalOpen}
        episodeId={playlistTargetEpisodeId ?? undefined}
        playlists={playlists}
        isSaving={playlistSaving}
        feedbackMessage={playlistFeedback}
        feedbackTone="error"
        onClose={() => {
          setPlaylistFeedback(null);
          setPlaylistModalOpen(false);
        }}
        onCreatePlaylist={handleCreatePlaylist}
        onSelectPlaylist={handleSelectPlaylist}
      />
    </SafeAreaView>
  );
}
