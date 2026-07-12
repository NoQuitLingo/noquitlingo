import { useCallback, useEffect, useState } from "react";
import {
  Alert,
  Keyboard,
  Pressable,
  View,
  Text,
  TouchableOpacity,
  TextInput,
  Modal,
  StyleSheet,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { ChevronLeft, X } from "lucide-react-native";
import {
  createPlaylist,
  deletePlaylist,
  getPlaylists,
  type PodcastPlaylist,
} from "../../src/utils/podcastPlaylists";
import { PodcastPlaylistList } from "../../src/features/podcast/PodcastPlaylistList";
import { PodcastNewPlaylistButton } from "../../src/features/podcast/PodcastNewPlaylistButton";
import {
  STYLE_BORDER_BOTTOM_DEFAULT,
  STYLE_BORDER_DEFAULT,
  STYLE_TINT_PRIMARY,
} from "../../src/components/podcast/podcastStyles";
import { surfaceStyles } from "../../src/styles/surfaces";
import { colorTokens, rgbaToken } from "../../src/styles/tokens";

const ICON_MUTED = colorTokens.text.muted;
const ICON_PRIMARY = colorTokens.text.primary;

export default function PodcastPlaylistsScreen() {
  const router = useRouter();
  const [playlists, setPlaylists] = useState<PodcastPlaylist[]>([]);
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");

  const load = useCallback(async () => {
    const data = await getPlaylists();
    setPlaylists(data);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const playlist = await createPlaylist(trimmed);
    setName("");
    setCreateOpen(false);
    await load();
    router.push(`/podcast/playlist/${playlist.id}`);
  };

  const handleDelete = useCallback(async (playlist: PodcastPlaylist) => {
    try {
      await deletePlaylist(playlist.id);
      setPlaylists((current) =>
        current.filter((item) => item.id !== playlist.id),
      );
    } catch (error) {
      Alert.alert(
        "Delete failed",
        error instanceof Error
          ? error.message
          : "Could not delete this playlist.",
      );
      throw error;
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

      <Modal visible={createOpen} transparent animationType="fade">
        <View
          className="flex-1 items-center justify-center px-6"
          style={styles.modalBackdrop}
        >
          <View
            className="w-full bg-surface-card border border-border-default rounded-2xl p-4"
            style={STYLE_BORDER_DEFAULT}
          >
            <View className="flex-row items-center justify-between mb-3">
              <Text className="text-text-primary font-bold">
                Create Playlist
              </Text>
              <TouchableOpacity onPress={() => setCreateOpen(false)}>
                <X size={18} color={ICON_MUTED} />
              </TouchableOpacity>
            </View>
            <TextInput
              value={name}
              onChangeText={setName}
              className="bg-surface-canvas border border-border-default rounded-lg px-3 py-2 text-text-primary"
              style={STYLE_BORDER_DEFAULT}
              placeholder="Playlist name"
              placeholderTextColor={ICON_MUTED}
            />
            <TouchableOpacity
              onPress={handleCreate}
              className="mt-3 py-2 rounded-lg border items-center"
              style={STYLE_TINT_PRIMARY}
            >
              <Text className="text-action-primary-bg text-xs font-bold uppercase">
                Create
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  modalBackdrop: {
    backgroundColor: rgbaToken(colorTokens.overlay.scrimRgb, 0.6),
  },
});
