import {
  View,
  Text,
  FlatList,
  TouchableOpacity,
  Image,
  ActivityIndicator,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useDownloadStore } from "@lumoralingo/store";
import { downloadService } from "../../src/services/DownloadService";
import { useRouter } from "expo-router";
import {
  Trash2,
  PlayCircle,
  ChevronLeft,
  XCircle,
  Download,
  RefreshCw,
  Pause,
} from "lucide-react-native";
import { formatDuration } from "@lumoralingo/shared";
import { IconButton } from "../../src/components/ui";
import { colorTokens } from "../../src/styles/tokens";
import {
  STYLE_TINT_DANGER,
  STYLE_TINT_PRIMARY,
} from "../../src/components/podcast/podcastStyles";

const STYLE_TINT_WARNING = {
  borderColor: "rgba(178, 106, 0, 0.25)",
  backgroundColor: "rgba(178, 106, 0, 0.10)",
};

export default function DownloadsScreen() {
  const router = useRouter();
  const downloads = useDownloadStore((state) => Object.values(state.downloads));
  const activeDownloads = useDownloadStore((state) =>
    Object.values(state.activeDownloads),
  );

  // Sort by recent
  const sortedDownloads = downloads.sort(
    (a, b) => b.downloadedAt - a.downloadedAt,
  );

  const handlePlay = (episodeId: number) => {
    router.push({
      pathname: "/podcast/player",
      params: { episodeId: episodeId.toString() },
    });
  };

  const handleDelete = async (episodeId: number) => {
    await downloadService.deleteDownload(episodeId);
  };

  const handleCancelDownload = async (episodeId: number) => {
    await downloadService.cancelDownload(episodeId);
  };

  const handleRetryDownload = async (episodeId: number) => {
    await downloadService.retryDownload(episodeId);
  };

  const formatSize = (bytes: number) => {
    return (bytes / 1024 / 1024).toFixed(1) + " MB";
  };

  return (
    <SafeAreaView className="flex-1 bg-bg-base">
      <View className="p-4 flex-row items-center border-b border-border-default">
        <TouchableOpacity onPress={() => router.back()} className="mr-4">
          <ChevronLeft color={colorTokens.text.primary} size={24} />
        </TouchableOpacity>
        <Text className="text-xl font-bold text-text-primary">Downloads</Text>
      </View>

      {/* Active Downloads Section */}
      {activeDownloads.length > 0 && (
        <View className="px-4 pt-4">
          <Text className="text-text-muted text-xs font-bold uppercase tracking-wider mb-3">
            In Progress
          </Text>
          {activeDownloads.map((item) => (
            <View
              key={item.episodeId}
              className="mb-3 flex-row items-center rounded-2xl border bg-bg-surface p-3"
              style={
                item.status === "error"
                  ? STYLE_TINT_DANGER
                  : item.status === "paused"
                    ? STYLE_TINT_WARNING
                    : STYLE_TINT_PRIMARY
              }
            >
              <View className="w-12 h-12 rounded bg-bg-elevated mr-3 items-center justify-center">
                {item.status === "downloading" ? (
                  <Download color={colorTokens.text.primary} size={20} />
                ) : item.status === "paused" ? (
                  <Pause color={colorTokens.semantic.warning} size={20} />
                ) : (
                  <XCircle color={colorTokens.semantic.danger} size={20} />
                )}
              </View>

              <View className="flex-1 mr-2">
                <Text
                  className="text-text-primary font-bold text-sm"
                  numberOfLines={1}
                >
                  {item.episode?.title || `Episode ${item.episodeId}`}
                </Text>
                <View className="flex-row items-center mt-1">
                  {item.status === "downloading" ? (
                    <>
                      <View className="flex-1 h-1.5 bg-bg-elevated rounded-full mr-2 overflow-hidden">
                        <View
                          className="h-full bg-accent-primary rounded-full"
                          style={{ width: `${(item.progress || 0) * 100}%` }}
                        />
                      </View>
                      <Text className="text-accent-primary text-xs font-mono">
                        {Math.round((item.progress || 0) * 100)}%
                      </Text>
                    </>
                  ) : item.status === "error" ? (
                    <Text className="text-accent-danger text-xs">
                      {item.error || "Download failed"}
                    </Text>
                  ) : item.status === "paused" ? (
                    <Text className="text-accent-warning text-xs">
                      {item.error || "Paused"} - Tap retry to resume
                    </Text>
                  ) : (
                    <Text className="text-text-muted text-xs capitalize">
                      {item.status}
                    </Text>
                  )}
                </View>
              </View>

              <View className="ml-2 flex-row items-center gap-1.5">
                {(item.status === "paused" || item.status === "error") && (
                  <IconButton
                    onPress={() => handleRetryDownload(item.episodeId)}
                    icon={
                      <RefreshCw
                        color={colorTokens.semantic.danger}
                        size={16}
                      />
                    }
                    style={STYLE_TINT_DANGER}
                  />
                )}
                <IconButton
                  onPress={() => handleCancelDownload(item.episodeId)}
                  icon={
                    <XCircle color={colorTokens.semantic.danger} size={16} />
                  }
                  style={STYLE_TINT_DANGER}
                />
              </View>
            </View>
          ))}
        </View>
      )}

      {/* Completed Downloads Section */}
      {(sortedDownloads.length > 0 || activeDownloads.length === 0) && (
        <View className="flex-1">
          {activeDownloads.length > 0 && sortedDownloads.length > 0 && (
            <Text className="text-text-muted text-xs font-bold uppercase tracking-wider px-4 pt-4 mb-3">
              Completed
            </Text>
          )}
          <FlatList
            data={sortedDownloads}
            keyExtractor={(item) => item.episode.id.toString()}
            contentContainerStyle={{
              padding: 16,
              paddingTop: activeDownloads.length > 0 ? 0 : 16,
            }}
            ListEmptyComponent={
              activeDownloads.length === 0 ? (
                <View className="mt-20 items-center">
                  <Text className="text-text-muted">
                    No downloaded episodes
                  </Text>
                </View>
              ) : null
            }
            renderItem={({ item }) => (
              <View className="mb-3 flex-row items-center rounded-2xl border border-border-default bg-bg-surface p-3">
                <Image
                  source={{
                    uri:
                      item.episode.image_url ||
                      "https://via.placeholder.com/50",
                  }}
                  className="w-12 h-12 rounded bg-bg-elevated mr-3"
                />

                <View className="flex-1 mr-2">
                  <Text
                    className="text-text-primary font-bold text-sm"
                    numberOfLines={1}
                  >
                    {item.episode.title}
                  </Text>
                  <Text className="text-text-muted text-xs mt-1">
                    {formatSize(item.size)} •{" "}
                    {formatDuration((item.episode.duration_seconds || 0) / 60)}m
                  </Text>
                </View>

                <View className="ml-2 flex-row items-center gap-1.5">
                  <IconButton
                    onPress={() => handlePlay(item.episode.id)}
                    icon={
                      <PlayCircle color={colorTokens.text.primary} size={17} />
                    }
                  />

                  <IconButton
                    onPress={() => handleDelete(item.episode.id)}
                    icon={
                      <Trash2 color={colorTokens.semantic.danger} size={16} />
                    }
                    style={STYLE_TINT_DANGER}
                  />
                </View>
              </View>
            )}
          />
        </View>
      )}
    </SafeAreaView>
  );
}
