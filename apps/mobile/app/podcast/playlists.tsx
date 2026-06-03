import { useCallback, useEffect, useState } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  TextInput,
  Modal,
  StyleSheet,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { ChevronLeft, Plus, X } from "lucide-react-native";
import {
  createPlaylist,
  deletePlaylist,
  getPlaylists,
  type PodcastPlaylist,
} from "../../src/utils/podcastPlaylists";
import { PodcastPlaylistList } from "../../src/features/podcast/PodcastPlaylistList";
import {
  STYLE_BORDER_BOTTOM_DEFAULT,
  STYLE_BORDER_DEFAULT,
  STYLE_TINT_DANGER,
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
  const [deleteTarget, setDeleteTarget] = useState<PodcastPlaylist | null>(
    null,
  );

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

  const handleDelete = async () => {
    if (!deleteTarget) return;
    await deletePlaylist(deleteTarget.id);
    setDeleteTarget(null);
    await load();
  };

  return (
    <SafeAreaView className="flex-1 bg-surface-canvas" style={surfaceStyles.page}>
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
        <TouchableOpacity
          onPress={() => setCreateOpen(true)}
          className="px-3 py-1.5 rounded-lg border"
          style={STYLE_TINT_PRIMARY}
        >
          <View className="flex-row items-center">
            <Plus size={14} color={ICON_PRIMARY} />
            <Text className="text-action-primary-bg text-xs font-bold ml-1">
              New
            </Text>
          </View>
        </TouchableOpacity>
      </View>

      <PodcastPlaylistList
        playlists={playlists}
        contentContainerStyle={{ padding: 16, paddingBottom: 120 }}
        onDeletePlaylist={setDeleteTarget}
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

      <Modal visible={!!deleteTarget} transparent animationType="fade">
        <View
          className="flex-1 items-center justify-center px-6"
          style={styles.modalBackdrop}
        >
          <View
            className="w-full bg-surface-card border border-border-default rounded-2xl p-4"
            style={STYLE_BORDER_DEFAULT}
          >
            <Text className="text-text-primary font-bold mb-2">
              Delete Playlist
            </Text>
            <Text className="text-text-secondary text-sm">
              Delete "{deleteTarget?.name}"?
            </Text>
            <View className="flex-row gap-2 mt-4">
              <TouchableOpacity
                onPress={() => setDeleteTarget(null)}
                className="flex-1 py-2 rounded-lg bg-surface-canvas border border-border-default items-center"
                style={STYLE_BORDER_DEFAULT}
              >
                <Text className="text-text-secondary text-xs font-bold uppercase">
                  Cancel
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={handleDelete}
                className="flex-1 py-2 rounded-lg border items-center"
                style={STYLE_TINT_DANGER}
              >
                <Text className="text-action-destructive-bg text-xs font-bold uppercase">
                  Delete
                </Text>
              </TouchableOpacity>
            </View>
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
