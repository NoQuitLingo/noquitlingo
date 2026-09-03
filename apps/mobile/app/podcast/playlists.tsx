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
import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  createPlaylist,
  deletePlaylist,
  getPlaylists,
  type PodcastPlaylist,
} from "../../src/utils/podcastPlaylists";
import { PodcastPlaylistList } from "../../src/features/podcast/PodcastPlaylistList";
import { PodcastNewPlaylistButton } from "../../src/features/podcast/PodcastNewPlaylistButton";
import { PodcastPlaylistEditorSheet } from "../../src/features/podcast/PodcastPlaylistEditorSheet";
import { usePodcastStyles } from "../../src/components/podcast/podcastStyles";
import { showNativeAlert } from "../../src/components/ui/nativeDialog";
import {
  getMobileActionFailureFeedback,
  reportMobileActionFailure,
} from "../../src/utils/mobileActionFailure";
import { useMobileTheme } from "../../src/theme/mobileThemeContext";

export default function PodcastPlaylistsScreen() {
  const { STYLE_BORDER_BOTTOM_DEFAULT } = usePodcastStyles();
  const { colors, surfaces } = useMobileTheme();
  const { formatter, t } = useI18n();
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
            titleDescriptor: describeMessage(
              "podcast:playlists.notDeletedTitle",
            ),
            messageDescriptor: describeMessage(
              "podcast:playlists.notDeletedMessage",
            ),
          },
          { operation: "podcast.playlist.delete" },
        ),
      );
    }
  }, []);

  return (
    <SafeAreaView className="flex-1 bg-surface-canvas" style={surfaces.page}>
      <View
        className="h-14 flex-row items-center px-4 border-b border-border-default bg-surface-card"
        style={STYLE_BORDER_BOTTOM_DEFAULT}
      >
        <TouchableOpacity
          accessibilityLabel={t("podcast:feed.back")}
          accessibilityRole="button"
          onPress={() => router.back()}
          className="p-2 -ml-2"
        >
          <ChevronLeft size={24} color={colors.text.primary} />
        </TouchableOpacity>
        <Text
          accessibilityRole="header"
          className="text-text-primary font-bold ml-2 flex-1"
        >
          {t("podcast:tabs.playlists")}
        </Text>
        <PodcastNewPlaylistButton onPress={() => setCreateOpen(true)} />
      </View>

      <Pressable className="px-4 pt-4" onPress={Keyboard.dismiss}>
        <Text className="text-text-muted text-xs">
          {t("podcast:counts.playlist", {
            count: playlists.length,
            formattedCount: formatter.formatNumber(playlists.length),
          })}
        </Text>
      </Pressable>

      {loading ? (
        <View
          accessible
          accessibilityRole="progressbar"
          accessibilityLabel={t("podcast:playlists.loading")}
          className="flex-1 items-center justify-center"
        >
          <ActivityIndicator color={colors.text.primary} size="large" />
        </View>
      ) : loadFailed ? (
        <View className="flex-1 items-center justify-center px-6">
          <Text
            accessibilityRole="header"
            className="text-text-primary text-lg font-semibold"
          >
            {t("podcast:playlists.unavailableTitle")}
          </Text>
          <Text className="text-text-secondary mt-2 mb-4 text-center">
            {t("podcast:playlists.unavailableMessage")}
          </Text>
          <TouchableOpacity
            accessibilityRole="button"
            onPress={() => void load()}
            className="rounded-xl bg-action-primary-bg px-4 py-3"
          >
            <Text className="text-action-primary-fg font-semibold">
              {t("podcast:actions.tryAgain")}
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
