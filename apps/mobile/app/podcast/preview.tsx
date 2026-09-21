import { View, ActivityIndicator, Text, TouchableOpacity } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  useFocusEffect,
  useLocalSearchParams,
  useRouter,
  Stack,
} from "expo-router";
import { usePodcastPreview } from "@lumoralingo/shared";
import type { PodcastEpisodeProgressFilter } from "@lumoralingo/api";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PodcastDetailView } from "../../src/components/podcast/PodcastDetailView";
import { ChevronLeft } from "lucide-react-native";
import { usePodcastStyles } from "../../src/components/podcast/podcastStyles";
import {
  addEpisodeToPlaylist,
  createPlaylistWithEpisode,
  getPlaylists,
  type PodcastPlaylist,
} from "../../src/utils/podcastPlaylists";
import { useActiveMobilePersistenceScopeKey } from "../../src/lib/useActiveMobilePersistenceScopeKey";
import { PodcastPlaylistModal } from "../../src/features/podcast/PodcastPlaylistModal";
import { showNativeAlert } from "../../src/components/ui/nativeDialog";
import {
  getMobileActionFailureFeedback,
  reportMobileActionFailure,
} from "../../src/utils/mobileActionFailure";
import { useMobileTheme } from "../../src/theme/mobileThemeContext";

export default function PodcastPreviewScreen() {
  const { STYLE_BORDER_BOTTOM_DEFAULT } = usePodcastStyles();
  const { colors, surfaces, nativeWindFallbacks } = useMobileTheme();
  const { t } = useI18n();
  const { rss_url } = useLocalSearchParams<{ rss_url: string }>();
  const router = useRouter();
  const [progressFilter, setProgressFilter] =
    useState<PodcastEpisodeProgressFilter>("all");
  const [playlistModalOpen, setPlaylistModalOpen] = useState(false);
  const [playlistTargetEpisodeId, setPlaylistTargetEpisodeId] = useState<
    number | null
  >(null);
  const [playlistSaving, setPlaylistSaving] = useState(false);
  const [playlistFeedback, setPlaylistFeedback] =
    useState<MessageDescriptor | null>(null);
  const [playlists, setPlaylists] = useState<PodcastPlaylist[]>([]);
  const podcastScopeKey = useActiveMobilePersistenceScopeKey();
  const podcastQueryOptions = useMemo(
    () => ({ scopeKey: podcastScopeKey, enabled: Boolean(podcastScopeKey) }),
    [podcastScopeKey],
  );

  const { data, isLoading, hasError, failure, refetch } = usePodcastPreview(
    rss_url as string,
    podcastQueryOptions,
  );
  const previewIdentity =
    podcastScopeKey && rss_url
      ? JSON.stringify([podcastScopeKey, rss_url])
      : null;
  const lastFocusedPreviewRef = useRef<string | null>(null);

  useFocusEffect(
    useCallback(() => {
      if (!previewIdentity) {
        lastFocusedPreviewRef.current = null;
        return;
      }
      if (lastFocusedPreviewRef.current !== previewIdentity) {
        lastFocusedPreviewRef.current = previewIdentity;
        return;
      }
      void refetch();
    }, [previewIdentity, refetch]),
  );

  const filteredData = useMemo(() => {
    if (!data || progressFilter === "all") return data;
    const showFinished = progressFilter === "finished";
    const episodes = data.episodes.filter(
      (episode) => Boolean(episode.is_finished) === showFinished,
    );
    return {
      ...data,
      episodes,
      total_episodes: episodes.length,
    };
  }, [data, progressFilter]);

  useEffect(() => {
    if (!failure) return;
    reportMobileActionFailure(failure, {
      operation: "podcast.preview.load",
    });
  }, [failure]);

  if (hasError && !data) {
    return (
      <View
        className="flex-1 justify-center items-center bg-surface-canvas"
        style={surfaces.page}
      >
        <Text
          accessibilityRole="header"
          className="text-text-primary text-lg font-semibold"
        >
          {t("podcast:feed.unavailableTitle")}
        </Text>
        <Text className="text-text-secondary mt-2 mb-4 text-center px-6">
          {t("podcast:feed.previewUnavailableMessage")}
        </Text>
        <View className="flex-row gap-3">
          <TouchableOpacity
            accessibilityRole="button"
            onPress={() => void refetch()}
            className="rounded-xl bg-action-primary-bg px-4 py-3"
          >
            <Text className="text-action-primary-fg font-semibold">
              {t("podcast:actions.tryAgain")}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            accessibilityRole="button"
            onPress={() => router.back()}
            className="rounded-xl border border-border-default bg-surface-card px-4 py-3"
            style={nativeWindFallbacks.borderDefault}
          >
            <Text className="text-text-primary font-semibold">
              {t("common:actions.back")}
            </Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  if (isLoading || !data) {
    return (
      <View
        className="flex-1 justify-center items-center bg-surface-canvas"
        style={surfaces.page}
      >
        <View
          accessible
          accessibilityRole="progressbar"
          accessibilityLabel={t("podcast:feed.opening")}
        >
          <ActivityIndicator color={colors.text.primary} size="large" />
        </View>
      </View>
    );
  }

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
            titleDescriptor: describeMessage(
              "podcast:playlists.unavailableTitle",
            ),
            messageDescriptor: describeMessage(
              "podcast:playlists.unavailableMessage",
            ),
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
            titleDescriptor: describeMessage(
              "podcast:playlists.episodeNotAddedTitle",
            ),
            messageDescriptor: describeMessage(
              "podcast:playlists.episodeNotAddedMessage",
            ),
          },
          { operation: "podcast.playlist.episode_add" },
        ).messageDescriptor,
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
            titleDescriptor: describeMessage(
              "podcast:playlists.notCreatedTitle",
            ),
            messageDescriptor: describeMessage(
              "podcast:playlists.notCreatedMessage",
            ),
          },
          { operation: "podcast.playlist.create_with_episode" },
        ).messageDescriptor,
      );
    } finally {
      setPlaylistSaving(false);
    }
  };

  return (
    <SafeAreaView className="flex-1 bg-surface-canvas" style={surfaces.page}>
      <Stack.Screen options={{ headerShown: false }} />

      {/* Header */}
      <View
        className="h-14 flex-row items-center px-4 border-b border-border-default bg-surface-card"
        style={STYLE_BORDER_BOTTOM_DEFAULT}
      >
        <TouchableOpacity
          accessibilityLabel={t("podcast:feed.backToSearch")}
          accessibilityRole="button"
          onPress={() => router.back()}
          className="p-2 -ml-2"
        >
          <ChevronLeft color={colors.text.primary} size={24} />
        </TouchableOpacity>
        <Text
          className="text-text-primary font-bold ml-2 text-sm"
          numberOfLines={1}
        >
          {t("podcast:feed.previewTitle", { title: data.feed.title })}
        </Text>
      </View>

      <PodcastDetailView
        data={filteredData}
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
