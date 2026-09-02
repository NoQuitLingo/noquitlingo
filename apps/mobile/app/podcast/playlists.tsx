import { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Keyboard,
  Pressable,
  View,
  Text,
  TouchableOpacity,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { ChevronLeft } from "lucide-react-native";
import {
  createPlaylist,
  deletePlaylist,
  getPlaylists,
  type PodcastPlaylist,
} from "../../src/utils/podcastPlaylists";
import { PodcastPlaylistList } from "../../src/features/podcast/PodcastPlaylistList";
import { PodcastNewPlaylistButton } from "../../src/features/podcast/PodcastNewPlaylistButton";
import { PodcastPlaylistEditorSheet } from "../../src/features/podcast/PodcastPlaylistEditorSheet";
import { STYLE_BORDER_BOTTOM_DEFAULT } from "../../src/components/podcast/podcastStyles";
import { surfaceStyles } from "../../src/styles/surfaces";
import { colorTokens } from "../../src/styles/tokens";
import { showNativeAlert } from "../../src/components/ui/nativeDialog";
import {
  getMobileActionFailureFeedback,
  reportMobileActionFailure,
} from "../../src/utils/mobileActionFailure";

const ICON_PRIMARY = colorTokens.text.primary;

export default function PodcastPlaylistsScreen() {
  const router = useRouter();
  const [playlists, setPlaylists] = useState<PodcastPlaylist[]>([]);
  const [createOpen, setCreateOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadFailed(false);
    try {
      const data = await getPlaylists();
      setPlaylists(data);
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "podcast.playlists.load",
      });
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async (name: string) => {
    const playlist = await createPlaylist(name);
    await load();
    router.push(`/podcast/playlist/${playlist.id}`);
  };

  const handleDelete = useCallback(async (playlist: PodcastPlaylist) => {
    try {
      await deletePlaylist(playlist.id, playlist.name);
      setPlaylists((current) =>
        current.filter((item) => item.id !== playlist.id),
      );
    } catch (error) {
      void showNativeAlert(
        getMobileActionFailureFeedback(
          error,
          {
            title: "Playlist not deleted",
            message: "The playlist wasn't deleted. Try again.",
          },
          { operation: "podcast.playlist.delete" },
        ),
      );
    }
  }, []);

  return (
    <SafeAreaView
      className="flex-1 bg-surface-canvas"
      style={surfaceStyles.page}
    >
      <View
        className="h-14 flex-row items-center px-4 border-b border-border-default bg-surface-card"
        style={STYLE_BORDER_BOTTOM_DEFAULT}
      >
        <TouchableOpacity
          accessibilityLabel="Back to podcasts"
          accessibilityRole="button"
          onPress={() => router.back()}
          className="p-2 -ml-2"
        >
          <ChevronLeft size={24} color={ICON_PRIMARY} />
        </TouchableOpacity>
        <Text
          accessibilityRole="header"
          className="text-text-primary font-bold ml-2 flex-1"
        >
          Playlists
        </Text>
        <PodcastNewPlaylistButton onPress={() => setCreateOpen(true)} />
      </View>

      <Pressable className="px-4 pt-4" onPress={Keyboard.dismiss}>
        <Text className="text-text-muted text-xs">
          {playlists.length} playlists
        </Text>
      </Pressable>

      {loading ? (
        <View
          accessible
          accessibilityRole="progressbar"
          accessibilityLabel="Loading playlists"
          className="flex-1 items-center justify-center"
        >
          <ActivityIndicator color={ICON_PRIMARY} size="large" />
        </View>
      ) : loadFailed ? (
        <View className="flex-1 items-center justify-center px-6">
          <Text
            accessibilityRole="header"
            className="text-text-primary text-lg font-semibold"
          >
            Playlists unavailable
          </Text>
          <Text className="text-text-secondary mt-2 mb-4 text-center">
            We couldn't load your playlists. Try again.
          </Text>
          <TouchableOpacity
            accessibilityRole="button"
            onPress={() => void load()}
            className="rounded-xl bg-action-primary-bg px-4 py-3"
          >
            <Text className="text-action-primary-fg font-semibold">
              Try Again
            </Text>
          </TouchableOpacity>
        </View>
      ) : (
        <PodcastPlaylistList
          playlists={playlists}
          contentContainerStyle={{
            padding: 16,
            paddingTop: 12,
            paddingBottom: 120,
          }}
          onDeletePlaylist={handleDelete}
        />
      )}

      <PodcastPlaylistEditorSheet
        visible={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreate={handleCreate}
      />
    </SafeAreaView>
  );
}
