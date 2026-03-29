import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Image,
  Modal,
  SectionList,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  TouchableWithoutFeedback,
  useWindowDimensions,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSubscriptions, useTrendingPodcasts, usePodcastSearch } from "@lumoralingo/shared";
import { type ItunesSearchResult, type PodcastFeed } from "@lumoralingo/api";
import { podcastApi } from "@lumoralingo/api";
import { useDownloadStore } from "@lumoralingo/store";
import { downloadService } from "../../src/services/DownloadService";
import { usePodcastFavorites, usePodcastMutations } from "@lumoralingo/shared";
import { formatDuration } from "@lumoralingo/shared";
import {
  createPlaylist,
  deletePlaylist,
  getPlaylists,
  type PodcastPlaylist,
} from "../../src/utils/podcastPlaylists";
import {
  writeAsStringAsync,
  cacheDirectory,
  EncodingType,
} from "expo-file-system/legacy";
import * as DocumentPicker from "expo-document-picker";
import * as Sharing from "expo-sharing";
import {
  ChevronLeft,
  CloudOff,
  Download,
  Heart,
  Library,
  ListMusic,
  Clock,
  PlayCircle,
  RefreshCw,
  Rss,
  Search,
  Trash2,
  Upload,
  X,
  XCircle,
  Pause,
  Plus,
} from "lucide-react-native";
import { Chip, IconButton, SearchInput, SurfaceCard } from "../../src/components/ui";
import { colorTokens } from "../../src/styles/tokens";
import { surfaceStyles } from "../../src/styles/surfaces";
import { statusToViewStyle } from "../../src/styles/status";

type PodcastTopTab =
  | "library"
  | "search"
  | "downloads"
  | "favorites"
  | "playlists";

const CARD_IMAGE_PLACEHOLDER = "https://via.placeholder.com/300";

const readStringParam = (value: string | string[] | undefined) => {
  if (Array.isArray(value)) {
    return value[0] ?? "";
  }
  return value ?? "";
};

const normalizeTopTab = (value: string): PodcastTopTab => {
  switch (value) {
    case "search":
    case "downloads":
    case "favorites":
    case "playlists":
      return value;
    default:
      return "library";
  }
};

type PodcastCardItem = PodcastFeed | ItunesSearchResult;

interface RecentlyPlayedItem {
  episode: {
    id: number;
    title: string;
    duration_seconds?: number;
    image_url?: string;
  };
  feed: {
    id: number;
    title: string;
    image_url?: string;
  };
  last_position_seconds?: number;
}

const getItemImageUrl = (item: PodcastCardItem) => {
  if ("image_url" in item && item.image_url) {
    return item.image_url;
  }
  if ("artwork_url" in item && item.artwork_url) {
    return item.artwork_url;
  }
  return CARD_IMAGE_PLACEHOLDER;
};

const styles = StyleSheet.create({
  shadowSoft: {
    shadowColor: colorTokens.text.primary,
    shadowOpacity: 0.06,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 2,
  },
});

const topTabMeta: Array<{
  key: PodcastTopTab;
  label: string;
  Icon: typeof Library;
}> = [
  { key: "library", label: "Library", Icon: Library },
  { key: "search", label: "Search", Icon: Search },
  { key: "downloads", label: "Downloads", Icon: CloudOff },
  { key: "favorites", label: "Favorites", Icon: Heart },
  { key: "playlists", label: "Playlists", Icon: ListMusic },
];

const getEpisodeLabel = (item: PodcastCardItem) => {
  const count = item.episode_count;
  if (!count || count <= 0) return "NEW";
  return `${count} EPS`;
};

const formatSize = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

const formatClockTime = (seconds: number) => {
  if (!seconds || !Number.isFinite(seconds) || seconds < 0) return "0:00";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, "0")}`;
};

const getProgressPercent = (position: number, duration: number) => {
  if (!duration || duration <= 0) return 0;
  return Math.min(100, Math.round((position / duration) * 100));
};

const PodcastCard = ({
  item,
  onPress,
  horizontal = false,
}: {
  item: PodcastCardItem;
  onPress: () => void;
  horizontal?: boolean;
}) => {
  const imageUrl = getItemImageUrl(item);
  const title = item.title;
  const author = item.author || "Unknown Author";
  const imageSizeClass = horizontal ? "h-28 w-28" : "h-20 w-20";

  return (
    <TouchableOpacity
      onPress={onPress}
      className={`overflow-hidden rounded-xl border border-border-default bg-bg-surface ${horizontal ? "mr-3 w-28" : "mb-3 flex-row"}`}
    >
      <Image
        source={{ uri: imageUrl || CARD_IMAGE_PLACEHOLDER }}
        className={imageSizeClass}
        resizeMode="cover"
      />
      <View className={horizontal ? "p-2" : "flex-1 justify-center p-3"}>
        <Text className="text-text-primary text-sm font-bold" numberOfLines={2}>
          {title}
        </Text>
        <Text className="mt-1 text-text-secondary text-xs" numberOfLines={1}>
          {author}
        </Text>
      </View>
    </TouchableOpacity>
  );
};

const LibraryFeedCard = ({
  item,
  onPress,
  width,
}: {
  item: PodcastFeed;
  onPress: () => void;
  width: number;
}) => {
  const imageUrl = getItemImageUrl(item);
  return (
    <TouchableOpacity
      onPress={onPress}
      className="mb-3 overflow-hidden rounded-2xl bg-bg-surface"
      style={[{ width }, styles.shadowSoft]}
    >
      <View className="relative" style={{ aspectRatio: 1 }}>
        <Image
          source={{ uri: imageUrl }}
          resizeMode="cover"
          className="h-full w-full"
        />
        <View className="absolute inset-x-0 bottom-0 h-10 bg-bg-overlay/35" />
      </View>

      <View className="p-3">
        <Text className="text-text-primary text-sm font-bold" numberOfLines={1}>
          {item.title}
        </Text>
        <Text className="mt-1 text-text-muted text-xs" numberOfLines={1}>
          {item.author || "Unknown Author"}
        </Text>
        <Chip label={getEpisodeLabel(item)} className="mt-2 self-start" />
      </View>
    </TouchableOpacity>
  );
};

export default function PodcastScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{
    tab?: string | string[];
    from?: string | string[];
    collection?: string | string[];
  }>();
  const { width: viewportWidth } = useWindowDimensions();

  const isFromNavPodcastSource =
    readStringParam(params.from) === "nav" &&
    readStringParam(params.collection) === "podcast";

  const [activeTab, setActiveTab] = useState<PodcastTopTab>(
    normalizeTopTab(readStringParam(params.tab)),
  );
  const [searchInput, setSearchInput] = useState("");
  const [searchQuery, setSearchQuery] = useState("");

  useEffect(() => {
    setActiveTab(normalizeTopTab(readStringParam(params.tab)));
  }, [params.tab]);

  useEffect(() => {
    if (searchInput.trim().length === 0 && searchQuery.length > 0) {
      setSearchQuery("");
    }
  }, [searchInput, searchQuery]);

  const { feeds: subscriptions, isLoading: subsLoading, refetch } =
    useSubscriptions();
  const { trending, isLoading: trendingLoading } = useTrendingPodcasts();
  const {
    results: searchResults,
    isLoading: searchLoading,
    error: searchError,
  } = usePodcastSearch(searchQuery);
  const downloads = useDownloadStore((state) => Object.values(state.downloads));
  const activeDownloads = useDownloadStore((state) =>
    Object.values(state.activeDownloads),
  );
  const { items: favoriteItems, isLoading: favoritesLoading } =
    usePodcastFavorites(200, 0);
  const { removeFavorite } = usePodcastMutations();

  const [sortMode, setSortMode] = useState<"favorite-time" | "channel-grouped">(
    "favorite-time",
  );
  const [removingFavorite, setRemovingFavorite] = useState<
    Record<number, boolean>
  >({});
  const [playlists, setPlaylists] = useState<PodcastPlaylist[]>([]);
  const [createOpen, setCreateOpen] = useState(false);
  const [playlistName, setPlaylistName] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<PodcastPlaylist | null>(null);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [recentlyPlayed, setRecentlyPlayed] = useState<RecentlyPlayedItem[]>([]);
  const [recentlyPlayedLoading, setRecentlyPlayedLoading] = useState(false);
  const [importStatusText, setImportStatusText] = useState("");
  const [importReport, setImportReport] = useState<{
    imported: number;
    skipped: number;
    failed: number;
    total: number;
    errors?: Array<{ title?: string; rss_url: string; error: string }>;
  } | null>(null);

  const sortedDownloads = useMemo(
    () => [...downloads].sort((a, b) => b.downloadedAt - a.downloadedAt),
    [downloads],
  );

  const sortedByFavoriteTime = useMemo(() => {
    return [...favoriteItems].sort((a, b) => {
      const left = a.favorited_at ? Date.parse(a.favorited_at) : 0;
      const right = b.favorited_at ? Date.parse(b.favorited_at) : 0;
      return right - left;
    });
  }, [favoriteItems]);

  const groupedByFeed = useMemo(() => {
    const groups = new Map<
      number,
      {
        title: string;
        latestFavoritedAt: number;
        data: (typeof favoriteItems)[number][];
      }
    >();

    for (const item of sortedByFavoriteTime) {
      const favoritedAt = item.favorited_at ? Date.parse(item.favorited_at) : 0;
      const group = groups.get(item.feed.id);
      if (!group) {
        groups.set(item.feed.id, {
          title: item.feed.title,
          latestFavoritedAt: favoritedAt,
          data: [item],
        });
        continue;
      }

      group.data.push(item);
      group.latestFavoritedAt = Math.max(group.latestFavoritedAt, favoritedAt);
    }

    return [...groups.entries()]
      .map(([feedId, group]) => ({ feedId, ...group }))
      .sort((a, b) => {
        if (b.latestFavoritedAt !== a.latestFavoritedAt) {
          return b.latestFavoritedAt - a.latestFavoritedAt;
        }
        return a.title.localeCompare(b.title);
      });
  }, [favoriteItems, sortedByFavoriteTime]);

  const loadPlaylists = useCallback(async () => {
    const data = await getPlaylists();
    setPlaylists(data);
  }, []);

  useEffect(() => {
    void loadPlaylists();
  }, [loadPlaylists]);

  const loadRecentlyPlayed = useCallback(async () => {
    try {
      setRecentlyPlayedLoading(true);
      const payload = (await podcastApi.getRecentlyPlayed()) as unknown;
      const list = Array.isArray(payload) ? payload : [];
      const normalized = list
        .map((item) => {
          const candidate = item as Partial<RecentlyPlayedItem>;
          if (!candidate.episode || !candidate.feed || !candidate.episode.id) {
            return null;
          }
          return {
            episode: {
              id: candidate.episode.id,
              title: candidate.episode.title || `Episode ${candidate.episode.id}`,
              duration_seconds: candidate.episode.duration_seconds,
              image_url: candidate.episode.image_url,
            },
            feed: {
              id: candidate.feed.id,
              title: candidate.feed.title || "Unknown Feed",
              image_url: candidate.feed.image_url,
            },
            last_position_seconds: candidate.last_position_seconds || 0,
          } satisfies RecentlyPlayedItem;
        })
        .filter((item) => Boolean(item)) as RecentlyPlayedItem[];

      const filtered = normalized.filter((item) => {
          const duration = item.episode.duration_seconds || 0;
          if (!duration) return true;
          const remaining = Math.max(0, duration - (item.last_position_seconds || 0));
          return remaining > 10;
        });
      setRecentlyPlayed(filtered);
    } catch {
      setRecentlyPlayed([]);
    } finally {
      setRecentlyPlayedLoading(false);
    }
  }, []);

  useEffect(() => {
    if (activeTab !== "library") {
      return;
    }
    void loadRecentlyPlayed();
  }, [activeTab, loadRecentlyPlayed]);

  const cardWidth = Math.max(150, (viewportWidth - 32 - 8) / 2);

  const switchTab = (nextTab: PodcastTopTab) => {
    setActiveTab(nextTab);
    const nextParams: Record<string, string | undefined> = {};
    if (isFromNavPodcastSource) {
      nextParams.from = "nav";
      nextParams.collection = "podcast";
    }
    if (nextTab === "library") {
      nextParams.tab = undefined;
    } else {
      nextParams.tab = nextTab;
    }
    router.setParams(nextParams as never);
  };

  const openFeed = (item: PodcastCardItem) => {
    if ("id" in item && typeof item.id === "number") {
      router.push(`/podcast/${item.id}`);
      return;
    }

    const rssUrl = "rss_url" in item ? item.rss_url : undefined;
    if (rssUrl) {
      router.push(`/podcast/preview?rss_url=${encodeURIComponent(rssUrl)}`);
    }
  };

  const handlePlay = (episodeId: number) => {
    router.push({
      pathname: "/podcast/player",
      params: { episodeId: episodeId.toString() },
    });
  };

  const handleDeleteDownload = async (episodeId: number) => {
    await downloadService.deleteDownload(episodeId);
  };

  const handleCancelDownload = async (episodeId: number) => {
    await downloadService.cancelDownload(episodeId);
  };

  const handleRetryDownload = async (episodeId: number) => {
    await downloadService.retryDownload(episodeId);
  };

  const handleRemoveFavorite = async (episodeId: number) => {
    try {
      setRemovingFavorite((prev) => ({ ...prev, [episodeId]: true }));
      await removeFavorite(episodeId);
    } finally {
      setRemovingFavorite((prev) => ({ ...prev, [episodeId]: false }));
    }
  };

  const handleCreatePlaylist = async () => {
    const trimmed = playlistName.trim();
    if (!trimmed) return;
    const playlist = await createPlaylist(trimmed);
    setPlaylistName("");
    setCreateOpen(false);
    await loadPlaylists();
    router.push(`/podcast/playlist/${playlist.id}`);
  };

  const handleDeletePlaylist = async () => {
    if (!deleteTarget) return;
    await deletePlaylist(deleteTarget.id);
    setDeleteTarget(null);
    await loadPlaylists();
  };

  const handleExportOpml = async () => {
    setExporting(true);
    try {
      const xml = await podcastApi.exportOPMLText();
      const fileUri = `${cacheDirectory || ""}podcasts-export.opml`;
      await writeAsStringAsync(fileUri, xml, {
        encoding: EncodingType.UTF8,
      });
      const canShare = await Sharing.isAvailableAsync();
      if (canShare) {
        await Sharing.shareAsync(fileUri, {
          mimeType: "text/xml",
          dialogTitle: "Export Podcast OPML",
        });
      } else {
        Alert.alert("Exported", `OPML saved to ${fileUri}`);
      }
    } catch (e: any) {
      Alert.alert("Export failed", e?.message || "Unknown error");
    } finally {
      setExporting(false);
    }
  };

  const handleImportOpml = async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ["text/xml", "application/xml", "text/x-opml"],
        copyToCacheDirectory: true,
        multiple: false,
      });

      if (result.canceled || !result.assets?.[0]?.uri) {
        return;
      }

      const asset = result.assets[0];
      setImporting(true);
      setImportStatusText("Importing OPML...");
      const report = await podcastApi.importOPMLFromFile(
        asset.uri,
        asset.name || "podcasts.opml",
      );
      setImportReport(report as any);
      setImportStatusText("Import complete");
      await refetch();
      await loadPlaylists();
    } catch (e: any) {
      Alert.alert("Import failed", e?.message || "Unknown error");
    } finally {
      setImporting(false);
      setImportStatusText("");
    }
  };

  const handleOpenOpmlFromSearch = async () => {
    const action = await new Promise<"import" | "export" | "cancel">(
      (resolve) => {
        Alert.alert("OPML", "Choose an action", [
          { text: "Import OPML", onPress: () => resolve("import") },
          { text: "Export OPML", onPress: () => resolve("export") },
          {
            text: "Cancel",
            style: "cancel",
            onPress: () => resolve("cancel"),
          },
        ]);
      },
    );

    if (action === "import") {
      await handleImportOpml();
      return;
    }
    if (action === "export") {
      await handleExportOpml();
    }
  };

  const handleSubmitSearch = () => {
    setSearchQuery(searchInput.trim());
  };

  return (
    <SafeAreaView className="flex-1 bg-bg-base" edges={["top", "left", "right"]}>
      <View className="border-b bg-bg-base px-4 pb-2" style={surfaceStyles.headerBorder}>
        {isFromNavPodcastSource ? (
          <TouchableOpacity
            className="mb-2 mt-1 self-start rounded-lg border border-border-default bg-bg-surface px-2.5 py-1.5"
            onPress={() => router.push("/(tabs)/nav")}
            style={surfaceStyles.input}
          >
            <View className="flex-row items-center">
              <ChevronLeft size={14} color={colorTokens.text.secondary} />
              <Text className="ml-1 text-text-secondary text-[10px] font-bold uppercase">
                Back to Podcast Source
              </Text>
            </View>
          </TouchableOpacity>
        ) : null}

        <View className="mb-2">
          <Text className="text-text-primary text-2xl font-bold font-serif">Podcast</Text>
          <Text className="mt-0.5 text-text-muted text-xs uppercase">Audio Learning</Text>
        </View>

        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          {topTabMeta.map(({ key, label, Icon }) => {
            const active = activeTab === key;
            return (
              <TouchableOpacity
                key={key}
                className={`mr-2 border-b-2 px-2.5 py-2 ${active ? "border-accent-primary" : "border-transparent"}`}
                onPress={() => switchTab(key)}
              >
                <View className="flex-row items-center">
                  <Icon
                    size={14}
                    color={active ? colorTokens.text.primary : colorTokens.text.muted}
                  />
                  <Text
                    className={`ml-1.5 text-[11px] font-bold uppercase ${active ? "text-accent-primary" : "text-text-muted"}`}
                  >
                    {label}
                  </Text>
                </View>
              </TouchableOpacity>
            );
          })}

        </ScrollView>
      </View>

      {activeTab === "library" ? (
        <ScrollView className="flex-1 px-4 pt-4" contentContainerStyle={{ paddingBottom: 24 }}>
          <View className="mb-3 flex-row items-center justify-between">
            <Text className="text-text-muted text-xs">{subscriptions.length} subscriptions</Text>
            <View className="flex-row items-center">
              <IconButton
                onPress={() => refetch()}
                className="mr-2 h-8 w-8 rounded-full"
                icon={<RefreshCw size={14} color={colorTokens.text.muted} />}
              />
              <IconButton
                onPress={handleImportOpml}
                className="mr-2 h-8 w-8 rounded-full"
                icon={<Upload size={14} color={colorTokens.text.muted} />}
              />
              <IconButton
                onPress={handleExportOpml}
                className="h-8 w-8 rounded-full"
                icon={
                  exporting ? (
                    <ActivityIndicator size="small" color={colorTokens.text.muted} />
                  ) : (
                    <Download size={14} color={colorTokens.text.muted} />
                  )
                }
              />
            </View>
          </View>

          {recentlyPlayedLoading ? (
            <View className="mb-4 items-center py-2">
              <ActivityIndicator size="small" color={colorTokens.text.primary} />
            </View>
          ) : recentlyPlayed.length > 0 ? (
            <View className="mb-5">
              <View className="mb-2 flex-row items-center">
                <Clock size={13} color={colorTokens.text.primary} />
                <Text className="ml-2 text-text-muted text-xs font-bold uppercase">Continue Listening</Text>
              </View>

              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingRight: 4 }}>
                {recentlyPlayed.map((item) => {
                  const position = item.last_position_seconds || 0;
                  const duration = item.episode.duration_seconds || 0;
                  const progress = getProgressPercent(position, duration);
                  const remaining = Math.max(0, duration - position);

                  return (
                    <TouchableOpacity
                      key={`${item.feed.id}-${item.episode.id}`}
                      onPress={() => handlePlay(item.episode.id)}
                      className="mr-3 w-36 overflow-hidden rounded-xl border bg-bg-surface"
                      style={surfaceStyles.card}
                    >
                      <View className="relative" style={{ aspectRatio: 1 }}>
                        <Image
                          source={{
                            uri:
                              item.episode.image_url ||
                              item.feed.image_url ||
                              CARD_IMAGE_PLACEHOLDER,
                          }}
                          className="h-full w-full"
                          resizeMode="cover"
                        />
                        <View
                          className="absolute inset-0"
                          style={{ backgroundColor: "rgba(28, 28, 30, 0.16)" }}
                        />
                        <View
                          className="absolute bottom-0 left-0 right-0 h-1 overflow-hidden"
                          style={{ backgroundColor: "rgba(244, 245, 247, 0.82)" }}
                        >
                          <View
                            className="h-full bg-accent-primary"
                            style={{ width: `${Math.max(3, progress)}%` }}
                          />
                        </View>
                      </View>

                      <View className="p-2.5">
                        <Text className="text-text-primary text-xs font-semibold" numberOfLines={2}>
                          {item.episode.title}
                        </Text>
                        <Text className="mt-0.5 text-text-muted text-[10px]" numberOfLines={1}>
                          {item.feed.title}
                        </Text>
                        <Text className="mt-1 text-accent-primary text-[10px] font-mono uppercase">
                          {remaining > 0 ? `${formatClockTime(remaining)} left` : "Completed"}
                        </Text>
                      </View>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
            </View>
          ) : null}

          {subsLoading ? (
            <View className="items-center py-10">
              <ActivityIndicator color={colorTokens.text.primary} />
            </View>
          ) : subscriptions.length === 0 ? (
            <SurfaceCard className="items-center px-5 py-10">
              <View className="rounded-2xl p-4" style={{ backgroundColor: "rgba(28, 28, 30, 0.10)" }}>
                <Rss size={34} color={colorTokens.text.primary} />
              </View>
              <Text className="mt-4 text-text-primary text-xl font-bold">No podcasts yet</Text>
              <Text className="mt-2 text-center text-text-secondary text-sm">
                Search for your favorite podcasts or import existing subscriptions.
              </Text>
              <TouchableOpacity
                className="mt-5 rounded-xl bg-accent-primary px-4 py-2.5"
                onPress={() => switchTab("search")}
              >
                <View className="flex-row items-center">
                  <Search size={14} color={colorTokens.text.inverse} />
                  <Text className="ml-1.5 text-text-inverse text-[11px] font-bold uppercase">Find Podcasts</Text>
                </View>
              </TouchableOpacity>
            </SurfaceCard>
          ) : (
            <View className="flex-row flex-wrap justify-between">
              {subscriptions.map((feed) => (
                <View key={feed.id}>
                  <LibraryFeedCard
                    item={feed}
                    onPress={() => openFeed(feed)}
                    width={cardWidth}
                  />
                </View>
              ))}
            </View>
          )}
        </ScrollView>
      ) : activeTab === "search" ? (
        <View className="flex-1 px-4 pt-4">
          <View className="mb-4 flex-row items-center">
            <SearchInput
              className="flex-1 px-4 py-3.5"
              value={searchInput}
              onChangeText={setSearchInput}
              placeholder="Search podcasts..."
              onSubmitEditing={handleSubmitSearch}
            />
            <IconButton
              onPress={handleSubmitSearch}
              disabled={searchLoading}
              className="ml-2 h-12 w-12 rounded-xl"
              style={{
                backgroundColor: colorTokens.accent.primaryHex,
                borderColor: colorTokens.accent.primaryHex,
              }}
              icon={
                searchLoading ? (
                  <ActivityIndicator size="small" color={colorTokens.text.inverse} />
                ) : (
                  <Search size={15} color={colorTokens.text.inverse} />
                )
              }
            />
          </View>

          {searchQuery.trim().length > 0 ? (
            <>
              <View className="mb-3 flex-row items-center">
                <View className="mr-2 h-5 w-1 rounded-full bg-accent-primary" />
                <Text className="text-text-primary text-sm font-bold font-serif">Search Results</Text>
              </View>
              <FlatList
                data={searchResults}
                keyExtractor={(item, index) =>
                  item.rss_url
                    ? `rss-${item.rss_url}`
                    : item.itunes_id
                      ? `itunes-${item.itunes_id}`
                      : `search-${item.title || "unknown"}-${index}`
                }
                renderItem={({ item }) => <PodcastCard item={item} onPress={() => openFeed(item)} />}
                showsVerticalScrollIndicator={false}
                contentContainerStyle={{ paddingBottom: 24 }}
                ListEmptyComponent={
                  searchLoading ? (
                    <View className="items-center py-8">
                      <ActivityIndicator color={colorTokens.text.primary} />
                    </View>
                  ) : (
                    <Text className="mt-4 text-center text-text-muted text-sm">
                      {searchError || `No results found for "${searchQuery}".`}
                    </Text>
                  )
                }
              />
            </>
          ) : (
            <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 24 }}>
              <View className="mb-3 flex-row items-center">
                <View className="mr-2 h-5 w-1 rounded-full bg-accent-primary" />
                <Text className="text-text-primary text-sm font-bold font-serif">Trending Podcasts</Text>
              </View>
              {trendingLoading ? (
                <View className="items-center py-8">
                  <ActivityIndicator color={colorTokens.text.primary} />
                </View>
              ) : (
                trending.map((item) => (
                  <PodcastCard
                    key={item.rss_url || `trend-${item.itunes_id || item.title}`}
                    item={item}
                    onPress={() => openFeed(item)}
                  />
                ))
              )}

              <View className="mb-2 mt-2 flex-row">
                <TouchableOpacity
                  onPress={() => switchTab("downloads")}
                  className="mr-2 flex-1 rounded-xl border border-border-default bg-bg-surface px-3 py-3"
                  style={surfaceStyles.input}
                >
                  <View className="flex-row items-center justify-center">
                    <Download size={14} color={colorTokens.text.muted} />
                    <Text className="ml-1.5 text-text-secondary text-[11px] font-bold uppercase">Downloads</Text>
                  </View>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={handleOpenOpmlFromSearch}
                  className="flex-1 rounded-xl border border-border-default bg-bg-surface px-3 py-3"
                  style={surfaceStyles.input}
                >
                  <View className="flex-row items-center justify-center">
                    <Upload size={14} color={colorTokens.text.muted} />
                    <Text className="ml-1.5 text-text-secondary text-[11px] font-bold uppercase">Import OPML</Text>
                  </View>
                </TouchableOpacity>
              </View>
            </ScrollView>
          )}
        </View>
      ) : activeTab === "downloads" ? (
        <View className="flex-1 px-4 pt-4">
          {activeDownloads.length > 0 ? (
            <View className="mb-4">
              <Text className="mb-2 text-text-muted text-xs font-bold uppercase">In Progress</Text>
              {activeDownloads.map((item) => (
                <View
                  key={item.episodeId}
                  className="mb-2 flex-row items-center rounded-xl border border-border-default bg-bg-surface p-3"
                >
                  <View className="mr-3 h-11 w-11 items-center justify-center rounded bg-bg-elevated">
                    {item.status === "downloading" ? (
                      <Download color={colorTokens.text.primary} size={18} />
                    ) : item.status === "paused" ? (
                      <Pause color={colorTokens.semantic.warning} size={18} />
                    ) : (
                      <XCircle color={colorTokens.semantic.danger} size={18} />
                    )}
                  </View>
                  <View className="flex-1">
                    <Text className="text-text-primary text-sm font-bold" numberOfLines={1}>
                      {item.episode?.title || `Episode ${item.episodeId}`}
                    </Text>
                    <View className="mt-1 flex-row items-center">
                      <View className="mr-2 h-1.5 flex-1 overflow-hidden rounded-full bg-bg-elevated">
                        <View
                          className="h-full rounded-full bg-accent-primary"
                          style={{ width: `${(item.progress || 0) * 100}%` }}
                        />
                      </View>
                      <Text className="text-text-muted text-xs font-mono">
                        {Math.round((item.progress || 0) * 100)}%
                      </Text>
                    </View>
                  </View>
                  <View className="ml-2 flex-row items-center gap-1.5">
                    {(item.status === "paused" || item.status === "error") && (
                      <IconButton
                        onPress={() => handleRetryDownload(item.episodeId)}
                        icon={<RefreshCw color={colorTokens.semantic.danger} size={16} />}
                        style={statusToViewStyle("danger")}
                      />
                    )}
                    <IconButton
                      onPress={() => handleCancelDownload(item.episodeId)}
                      icon={<XCircle color={colorTokens.semantic.danger} size={16} />}
                      style={statusToViewStyle("danger")}
                    />
                  </View>
                </View>
              ))}
            </View>
          ) : null}

          <FlatList
            data={sortedDownloads}
            keyExtractor={(item) => item.episode.id.toString()}
            contentContainerStyle={{ paddingBottom: 24 }}
            ListEmptyComponent={
              <View className="mt-10 items-center">
                <Text className="text-text-muted text-sm">No downloaded episodes</Text>
              </View>
            }
            renderItem={({ item }) => (
              <View className="mb-2 flex-row items-center rounded-xl border border-border-default bg-bg-surface p-3">
                <Image
                  source={{ uri: item.episode.image_url || CARD_IMAGE_PLACEHOLDER }}
                  className="mr-3 h-12 w-12 rounded bg-bg-elevated"
                />
                <View className="flex-1">
                  <Text className="text-text-primary text-sm font-bold" numberOfLines={1}>
                    {item.episode.title}
                  </Text>
                  <Text className="mt-1 text-text-muted text-xs">
                    {formatSize(item.size)} • {formatDuration((item.episode.duration_seconds || 0) / 60)}m
                  </Text>
                </View>
                <View className="ml-2 flex-row items-center gap-1.5">
                  <IconButton
                    onPress={() => handlePlay(item.episode.id)}
                    icon={<PlayCircle size={17} color={colorTokens.text.primary} />}
                  />
                  <IconButton
                    onPress={() => handleDeleteDownload(item.episode.id)}
                    icon={<Trash2 size={16} color={colorTokens.semantic.danger} />}
                    style={statusToViewStyle("danger")}
                  />
                </View>
              </View>
            )}
          />
        </View>
      ) : activeTab === "favorites" ? (
        <View className="flex-1 px-4 pt-4">
          <View className="mb-3 flex-row gap-2">
            <TouchableOpacity
              className={`rounded-lg border px-3 py-2 ${sortMode === "favorite-time" ? "border-accent-primary bg-bg-surface" : "border-border-default bg-bg-surface"}`}
              onPress={() => setSortMode("favorite-time")}
            >
              <Text className={`text-xs ${sortMode === "favorite-time" ? "text-accent-primary" : "text-text-muted"}`}>
                By favorite time
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              className={`rounded-lg border px-3 py-2 ${sortMode === "channel-grouped" ? "border-accent-primary bg-bg-surface" : "border-border-default bg-bg-surface"}`}
              onPress={() => setSortMode("channel-grouped")}
            >
              <Text className={`text-xs ${sortMode === "channel-grouped" ? "text-accent-primary" : "text-text-muted"}`}>
                Group by channel
              </Text>
            </TouchableOpacity>
          </View>

          {favoritesLoading ? (
            <View className="items-center py-10">
              <ActivityIndicator color={colorTokens.text.primary} />
            </View>
          ) : sortMode === "favorite-time" ? (
            <FlatList
              data={sortedByFavoriteTime}
              keyExtractor={(item) => item.episode.id.toString()}
              contentContainerStyle={{ paddingBottom: 24 }}
              ListEmptyComponent={
                <View className="mt-10 items-center">
                  <Text className="text-text-muted text-sm">No favorite episodes yet</Text>
                </View>
              }
              renderItem={({ item }) => (
                <View className="mb-2 flex-row items-center rounded-xl border border-border-default bg-bg-surface p-3">
                  <Image
                    source={{
                      uri:
                        item.episode.image_url ||
                        item.feed.image_url ||
                        CARD_IMAGE_PLACEHOLDER,
                    }}
                    className="mr-3 h-12 w-12 rounded bg-bg-elevated"
                  />
                  <View className="flex-1">
                    <Text className="text-text-primary text-sm font-semibold" numberOfLines={2}>
                      {item.episode.title}
                    </Text>
                    <Text className="mt-1 text-text-muted text-xs" numberOfLines={1}>
                      {item.feed.title}
                    </Text>
                  </View>
                  <View className="ml-2 flex-row items-center gap-1.5">
                    <IconButton
                      onPress={() => handlePlay(item.episode.id)}
                      icon={<PlayCircle size={17} color={colorTokens.text.primary} />}
                    />
                    <IconButton
                      disabled={!!removingFavorite[item.episode.id]}
                      onPress={() => handleRemoveFavorite(item.episode.id)}
                      style={statusToViewStyle("danger")}
                      icon={
                        removingFavorite[item.episode.id] ? (
                          <ActivityIndicator size="small" color={colorTokens.text.muted} />
                        ) : (
                          <Trash2 size={16} color={colorTokens.semantic.danger} />
                        )
                      }
                    />
                  </View>
                </View>
              )}
            />
          ) : (
            <SectionList
              sections={groupedByFeed}
              keyExtractor={(item) => item.episode.id.toString()}
              contentContainerStyle={{ paddingBottom: 24 }}
              renderSectionHeader={({ section }) => (
                <View className="mb-1 mt-2 flex-row items-center justify-between px-1">
                  <Text className="mr-2 flex-1 text-text-primary text-sm font-semibold" numberOfLines={1}>
                    {section.title}
                  </Text>
                  <Text className="text-text-muted text-xs">{section.data.length} favorites</Text>
                </View>
              )}
              renderItem={({ item }) => (
                <View className="mb-2 flex-row items-center rounded-xl border border-border-default bg-bg-surface p-3">
                  <Image
                    source={{
                      uri:
                        item.episode.image_url ||
                        item.feed.image_url ||
                        CARD_IMAGE_PLACEHOLDER,
                    }}
                    className="mr-3 h-12 w-12 rounded bg-bg-elevated"
                  />
                  <View className="flex-1">
                    <Text className="text-text-primary text-sm font-semibold" numberOfLines={2}>
                      {item.episode.title}
                    </Text>
                  </View>
                  <View className="ml-2 flex-row items-center gap-1.5">
                    <IconButton
                      onPress={() => handlePlay(item.episode.id)}
                      icon={<PlayCircle size={17} color={colorTokens.text.primary} />}
                    />
                    <IconButton
                      disabled={!!removingFavorite[item.episode.id]}
                      onPress={() => handleRemoveFavorite(item.episode.id)}
                      style={statusToViewStyle("danger")}
                      icon={
                        removingFavorite[item.episode.id] ? (
                          <ActivityIndicator size="small" color={colorTokens.text.muted} />
                        ) : (
                          <Trash2 size={16} color={colorTokens.semantic.danger} />
                        )
                      }
                    />
                  </View>
                </View>
              )}
            />
          )}
        </View>
      ) : activeTab === "playlists" ? (
        <View className="flex-1 px-4 pt-4">
          <View className="mb-3 flex-row items-center justify-between">
            <Text className="text-text-muted text-xs">{playlists.length} playlists</Text>
            <TouchableOpacity
              onPress={() => setCreateOpen(true)}
              className="rounded-lg border px-3 py-1.5"
              style={statusToViewStyle("primary")}
            >
              <View className="flex-row items-center">
                <Plus size={13} color={colorTokens.text.primary} />
                <Text className="ml-1 text-accent-primary text-[11px] font-bold">New</Text>
              </View>
            </TouchableOpacity>
          </View>

          <FlatList
            data={playlists}
            keyExtractor={(item) => item.id}
            contentContainerStyle={{ paddingBottom: 24 }}
            ListEmptyComponent={
              <View className="items-center py-14">
                <ListMusic size={34} color={colorTokens.text.muted} />
                <Text className="mt-3 text-text-muted text-sm">No playlists yet</Text>
              </View>
            }
            renderItem={({ item }) => (
              <View className="mb-2 flex-row items-center rounded-xl border border-border-default bg-bg-surface p-3">
                <TouchableOpacity
                  className="flex-1"
                  onPress={() => router.push(`/podcast/playlist/${item.id}`)}
                >
                  <Text className="text-text-primary font-bold" numberOfLines={1}>
                    {item.name}
                  </Text>
                  <Text className="mt-1 text-text-muted text-xs">{item.items.length} episodes</Text>
                </TouchableOpacity>
                <TouchableOpacity className="p-2" onPress={() => setDeleteTarget(item)}>
                  <Trash2 size={16} color={colorTokens.semantic.danger} />
                </TouchableOpacity>
              </View>
            )}
          />
        </View>
      ) : null}

      <Modal visible={importing} transparent animationType="fade">
        <TouchableWithoutFeedback>
          <View className="flex-1 items-center justify-center bg-black/40 px-6">
            <View className="w-full rounded-2xl border border-border-default bg-bg-surface p-5">
              <View className="flex-row items-center">
                <ActivityIndicator size="small" color={colorTokens.text.primary} />
                <Text className="ml-3 text-text-primary font-semibold">
                  {importStatusText || "Importing OPML..."}
                </Text>
              </View>
            </View>
          </View>
        </TouchableWithoutFeedback>
      </Modal>

      <Modal visible={!!importReport} transparent animationType="fade">
        <View className="flex-1 items-center justify-center bg-black/50 px-5 py-10">
          <View className="w-full max-h-full rounded-2xl border border-border-default bg-bg-surface">
            <View className="flex-row items-center justify-between border-b border-border-default px-4 py-3">
              <Text className="text-text-primary text-base font-bold">Import Report</Text>
              <TouchableOpacity onPress={() => setImportReport(null)}>
                <X size={16} color={colorTokens.text.muted} />
              </TouchableOpacity>
            </View>

            <ScrollView className="max-h-[420px] px-4 py-3">
              <Text className="text-text-secondary text-sm">
                {importReport?.imported || 0} imported, {importReport?.skipped || 0} skipped, {importReport?.failed || 0} failed (Total: {importReport?.total || 0})
              </Text>

              {(importReport?.errors || []).length > 0 ? (
                <View className="mt-3">
                  {(importReport?.errors || []).map((err, index) => (
                    <View
                      key={`${err.rss_url}-${index}`}
                      className="mb-2 rounded-xl border p-3"
                      style={statusToViewStyle("dangerSoft")}
                    >
                      <Text className="text-text-primary text-sm font-semibold" numberOfLines={1}>
                        {err.title || "Unknown Feed"}
                      </Text>
                      <Text className="mt-1 text-text-muted text-xs" numberOfLines={1}>
                        {err.rss_url}
                      </Text>
                      <Text className="mt-1 text-accent-danger text-xs">Error: {err.error}</Text>
                    </View>
                  ))}
                </View>
              ) : (
                <Text className="mt-3 text-text-muted text-xs">No import errors.</Text>
              )}
            </ScrollView>

            <View className="border-t border-border-default px-4 py-3">
              <TouchableOpacity
                onPress={() => setImportReport(null)}
                className="items-center rounded-lg border border-border-default bg-bg-elevated py-2"
              >
                <Text className="text-text-primary text-xs font-semibold uppercase">Close</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      <Modal visible={createOpen} transparent animationType="fade">
        <View className="flex-1 items-center justify-center bg-black/60 px-6">
          <View className="w-full rounded-2xl border border-border-default bg-bg-surface p-4">
            <View className="mb-3 flex-row items-center justify-between">
              <Text className="text-text-primary font-bold">Create Playlist</Text>
              <TouchableOpacity onPress={() => setCreateOpen(false)}>
                <X size={18} color={colorTokens.text.muted} />
              </TouchableOpacity>
            </View>
            <TextInput
              value={playlistName}
              onChangeText={setPlaylistName}
              className="rounded-lg border border-border-default bg-bg-base px-3 py-2 text-text-primary"
              placeholder="Playlist name"
              placeholderTextColor={colorTokens.text.muted}
            />
            <TouchableOpacity
              onPress={handleCreatePlaylist}
              className="mt-3 items-center rounded-lg border py-2"
              style={statusToViewStyle("primary")}
            >
              <Text className="text-accent-primary text-xs font-bold uppercase">Create</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      <Modal visible={!!deleteTarget} transparent animationType="fade">
        <View className="flex-1 items-center justify-center bg-black/60 px-6">
          <View className="w-full rounded-2xl border border-border-default bg-bg-surface p-4">
            <Text className="mb-2 text-text-primary font-bold">Delete Playlist</Text>
            <Text className="text-text-secondary text-sm">
              Delete "{deleteTarget?.name}"?
            </Text>
            <View className="mt-4 flex-row gap-2">
              <TouchableOpacity
                onPress={() => setDeleteTarget(null)}
                className="flex-1 items-center rounded-lg border border-border-default bg-bg-base py-2"
              >
                <Text className="text-text-secondary text-xs font-bold uppercase">Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={handleDeletePlaylist}
                className="flex-1 items-center rounded-lg border py-2"
                style={statusToViewStyle("danger")}
              >
                <Text className="text-accent-danger text-xs font-bold uppercase">Delete</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}
