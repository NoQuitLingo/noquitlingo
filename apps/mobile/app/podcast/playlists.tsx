import { useCallback, useEffect, useState } from "react";
import {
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
import { getMobileActionFailureFeedback } from "../../src/utils/mobileActionFailure";

const ICON_PRIMARY = colorTokens.text.primary;

export default function PodcastPlaylistsScreen() {
  const router = useRouter();
  const [playlists, setPlaylists] = useState<PodcastPlaylist[]>([]);
  const [createOpen, setCreateOpen] = useState(false);

  const load = useCallback(async () => {
    const data = await getPlaylists();
    setPlaylists(data);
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
        getMobileActionFailureFeedback(error, {
          title: "Delete failed",
          message: "Could not delete this playlist.",
        }),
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
        <TouchableOpacity onPress={() => router.back()} className="p-2 -ml-2">
          <ChevronLeft size={24} color={ICON_PRIMARY} />
        </TouchableOpacity>
        <Text className="text-text-primary font-bold ml-2 flex-1">
          Playlists
        </Text>
        <PodcastNewPlaylistButton onPress={() => setCreateOpen(true)} />
      </View>

      <Pressable className="px-4 pt-4" onPress={Keyboard.dismiss}>
        <Text className="text-text-muted text-xs">
          {playlists.length} playlists
        </Text>
      </Pressable>

      <PodcastPlaylistList
        playlists={playlists}
        contentContainerStyle={{
          padding: 16,
          paddingTop: 12,
          paddingBottom: 120,
        }}
        onDeletePlaylist={handleDelete}
      />

      <PodcastPlaylistEditorSheet
        visible={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreate={handleCreate}
      />
    </SafeAreaView>
  );
}
