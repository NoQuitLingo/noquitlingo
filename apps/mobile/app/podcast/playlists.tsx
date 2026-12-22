import { useCallback, useState } from "react";
import { useMobilePodcastPlaylists } from "../../src/features/podcast/useMobilePodcastPlaylists";
import {
  Keyboard,
  Pressable,
  ScrollView,
  View,
  Text,
  TouchableOpacity,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { ChevronLeft, ListMusic } from "lucide-react-native";
import { message as describeMessage } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  createPlaylist,
  deletePlaylist,
  type PodcastPlaylist,
} from "../../src/utils/podcastPlaylists";
import {
  PodcastContentState,
  PodcastLoadFailure,
} from "../../src/features/podcast/PodcastContentState";
import { PodcastPlaylistList } from "../../src/features/podcast/PodcastPlaylistList";
import { PodcastNewPlaylistButton } from "../../src/features/podcast/PodcastNewPlaylistButton";
import { PodcastPlaylistEditorSheet } from "../../src/features/podcast/PodcastPlaylistEditorSheet";
import { usePodcastStyles } from "../../src/components/podcast/podcastStyles";
import { showNativeAlert } from "../../src/components/ui/nativeDialog";
import { getMobileActionFailureFeedback } from "../../src/utils/mobileActionFailure";
import { useMobileTheme } from "../../src/theme/mobileThemeContext";

export default function PodcastPlaylistsScreen() {
  const { STYLE_BORDER_BOTTOM_DEFAULT } = usePodcastStyles();
  const { colors, surfaces } = useMobileTheme();
  const { formatter, t } = useI18n();
  const router = useRouter();
  const {
    playlists,
    setPlaylists,
    loading,
    loadFailed,
    load,
    retry,
    retrying,
  } = useMobilePodcastPlaylists();
  const [createOpen, setCreateOpen] = useState(false);

  const handleCreate = async (name: string) => {
    const playlist = await createPlaylist(name);
    await load();
    router.push(`/podcast/playlist/${playlist.id}`);
  };

  const handleDelete = useCallback(
    async (playlist: PodcastPlaylist) => {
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
    },
    [setPlaylists],
  );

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

      {!loading && !loadFailed && !retrying ? (
        <Pressable className="px-4 pt-4" onPress={Keyboard.dismiss}>
          <Text className="text-text-muted text-xs">
            {t("podcast:counts.playlist", {
              count: playlists.length,
              formattedCount: formatter.formatNumber(playlists.length),
            })}
          </Text>
        </Pressable>
      ) : null}

      {loadFailed || retrying || loading ? (
        <ScrollView>
          {loadFailed || retrying ? (
            <PodcastLoadFailure
              Icon={ListMusic}
              message={t("podcast:playlists.mobile.loadFailed")}
              onRetry={retry}
              retryAccessibilityLabel={t("podcast:playlists.mobile.reload")}
              retrying={retrying}
            />
          ) : (
            <PodcastContentState
              kind="loading"
              message={t("podcast:playlists.loading")}
            />
          )}
        </ScrollView>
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
