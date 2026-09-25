import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  Pressable,
  ScrollView,
  TextInput,
  ActivityIndicator,
  StyleSheet,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";
import Sortable, {
  type SortableGridDragEndCallback,
  type SortableGridRenderItem,
} from "react-native-sortables";
import { Check, GripVertical, Pencil, Play, X } from "lucide-react-native";
import { authService, type PodcastEpisode } from "@lumoralingo/api";
import { useCacheAdmission } from "@lumoralingo/shared";
import { getMobileClientCache } from "../../../lib/mobileClientCache";
import { resolvePodcastReadAction } from "../resolvePodcastReadAction";
import { readMobilePodcastLibraryEpisodes } from "../libraryQueries";
import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  usePodcastStore,
  selectCurrentEpisode,
  selectIsPlaying,
} from "@lumoralingo/store";
import {
  getPlaylistById,
  pruneMissingEpisodesFromPlaylist,
  removeEpisodeFromPlaylist,
  renamePlaylist,
  reorderEpisodeInPlaylist,
  type PodcastPlaylist,
} from "../../../utils/podcastPlaylists";
import { audioService } from "../../../services/AudioService";
import { usePodcastStyles } from "../../../components/podcast/podcastStyles";
import { PodcastArtworkImage } from "../PodcastArtworkImage";
import {
  resolvePodcastEpisodeArtworkImageUrls,
  type PodcastArtworkCandidate,
} from "../podcastHomeHelpers";
import { rgbaToken } from "../../../styles/tokens";
import { resolveAssetUrl } from "../../../utils/navHelpers";
import { showNativeAlert } from "../../../components/ui/nativeDialog";
import { showNativeNotice } from "../../../components/ui/nativeNotice";
import {
  getMobileActionFailureFeedback,
  reportMobileActionFailure,
} from "../../../utils/mobileActionFailure";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";
import { BackChevronIcon } from "../../../components/ui/DirectionalIcons";

interface EpisodeBatchItem {
  episode: PodcastEpisode;
  feed: PodcastArtworkCandidate & {
    id: number;
    title: string;
  };
}

function getEpisodeMembershipKey(episodeIds: number[]): string {
  return [...episodeIds].sort((a, b) => a - b).join(",");
}

function sortEpisodeBatchItems(
  items: EpisodeBatchItem[],
  episodeIds: number[],
): EpisodeBatchItem[] {
  const indexMap = new Map<number, number>();
  episodeIds.forEach((id, index) => indexMap.set(id, index));
  return [...items].sort(
    (a, b) =>
      (indexMap.get(a.episode.id) ?? Number.MAX_SAFE_INTEGER) -
      (indexMap.get(b.episode.id) ?? Number.MAX_SAFE_INTEGER),
  );
}

const getEpisodeKey = (item: EpisodeBatchItem) => item.episode.id.toString();

export default function PodcastPlaylistDetailScreen() {
  const admission = useCacheAdmission(getMobileClientCache());
  return <PodcastPlaylistDetailContent key={admission.epoch} />;
}

function PodcastPlaylistDetailContent() {
  const { STYLE_BORDER_DEFAULT, STYLE_BORDER_BOTTOM_DEFAULT } =
    usePodcastStyles();
  const { surfaces, colors } = useMobileTheme();
  const { t } = useI18n();
  const themedStyles = useThemedStyles(styles);
  const { playlistId = "" } = useLocalSearchParams<{
    playlistId: string;
  }>();
  const router = useRouter();
  const currentEpisode = usePodcastStore(selectCurrentEpisode);
  const isPlaying = usePodcastStore(selectIsPlaying);
  const [playlist, setPlaylist] = useState<PodcastPlaylist | null>(null);
  const [playlistLoaded, setPlaylistLoaded] = useState(false);
  const [playlistLoadFailed, setPlaylistLoadFailed] = useState(false);
  const [items, setItems] = useState<EpisodeBatchItem[]>([]);
  const [itemsLoading, setItemsLoading] = useState(false);
  const [itemsLoadFailed, setItemsLoadFailed] = useState(false);
  const [itemsLoadAttempt, setItemsLoadAttempt] = useState(0);
  const [isEditingName, setIsEditingName] = useState(false);
  const [isRenaming, setIsRenaming] = useState(false);
  const [isReordering, setIsReordering] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const loadedEpisodeDataKeyRef = useRef<string | null>(null);
  const reorderInFlightRef = useRef(false);
  const scrollViewRef = useRef<ScrollView>(null);
  const pendingScrollUnlockFrameRef = useRef<number | null>(null);
  const loadVersion = useRef(0);

  const episodeIds = useMemo(
    () => playlist?.items.map((item) => item.episodeId) ?? [],
    [playlist],
  );
  const episodeIdsKey = useMemo(() => episodeIds.join(","), [episodeIds]);
  const episodeDataKey = getEpisodeMembershipKey(episodeIds);
  const loadPlaylist = useCallback(async () => {
    setPlaylistLoaded(false);
    setPlaylistLoadFailed(false);
    loadedEpisodeDataKeyRef.current = null;
    const version = ++loadVersion.current;
    const runtimeCurrent = authService.captureRuntimeGuard();
    const publish = (current: PodcastPlaylist | null) => {
      if (version !== loadVersion.current || !runtimeCurrent()) return;
      setPlaylist(current);
      setRenameValue(current?.name ?? "");
      setIsEditingName(false);
      setPlaylistLoaded(true);
    };
    try {
      publish(await getPlaylistById(playlistId, { onCached: publish }));
    } catch (error) {
      if (version !== loadVersion.current || !runtimeCurrent()) return;
      reportMobileActionFailure(error, {
        operation: "podcast.playlist.load",
      });
      setItems([]);
      setItemsLoading(false);
      setPlaylist(null);
      setPlaylistLoadFailed(true);
    } finally {
      if (version === loadVersion.current && runtimeCurrent())
        setPlaylistLoaded(true);
    }
  }, [playlistId]);

  useEffect(() => {
    void loadPlaylist();
    const cache = getMobileClientCache();
    const scope = cache.getScope();
    const unsubscribe = cache.subscribe((event) => {
      if (
        event.kind === "scope" ||
        event.scope !== scope ||
        event.mode === "refresh" ||
        event.mode === "repair"
      )
        return;
      if (event.domains && !event.domains.includes("podcast-catalog")) return;
      loadVersion.current += 1;
      setPlaylist(null);
      setItems([]);
      setPlaylistLoaded(true);
      setPlaylistLoadFailed(true);
    });
    return () => {
      loadVersion.current += 1;
      unsubscribe();
    };
  }, [loadPlaylist]);

  useEffect(
    () => () => {
      if (pendingScrollUnlockFrameRef.current !== null) {
        cancelAnimationFrame(pendingScrollUnlockFrameRef.current);
      }
    },
    [],
  );

  useEffect(() => {
    const controller = new AbortController();
    const version = loadVersion.current;
    const isCurrentRuntime = authService.captureRuntimeGuard();
    const isCurrent = () =>
      !controller.signal.aborted &&
      isCurrentRuntime() &&
      version === loadVersion.current;
    const loadItems = async () => {
      if (!playlist || episodeIds.length === 0) {
        loadedEpisodeDataKeyRef.current = episodeDataKey;
        setItems([]);
        setItemsLoading(false);
        setItemsLoadFailed(false);
        return;
      }

      if (loadedEpisodeDataKeyRef.current === episodeDataKey) {
        setItems((current) => {
          const sorted = sortEpisodeBatchItems(current, episodeIds);
          return sorted.every((item, index) => item === current[index])
            ? current
            : sorted;
        });
        return;
      }

      setItemsLoading(true);
      setItemsLoadFailed(false);
      try {
        const result = await readMobilePodcastLibraryEpisodes(episodeIds, {
          signal: controller.signal,
          onCached: (cached) => {
            if (!isCurrent()) return;
            setItems(sortEpisodeBatchItems(cached.data, episodeIds));
            setItemsLoading(false);
          },
        });
        if (!isCurrent()) return;
        const data = result.data;
        const existingIds = data.map((item) => item.episode.id);
        // Only a live response can prove that an episode was removed. Offline
        // metadata must never trigger a destructive membership reconciliation.
        const { playlist: prunedPlaylist, removedCount } =
          result.source === "network" && !result.refreshFailed
            ? await pruneMissingEpisodesFromPlaylist(playlist.id, existingIds)
            : { playlist, removedCount: 0 };
        if (!isCurrent()) return;
        const orderedEpisodeIds = prunedPlaylist.items.map(
          (item) => item.episodeId,
        );
        loadedEpisodeDataKeyRef.current =
          getEpisodeMembershipKey(orderedEpisodeIds);
        if (removedCount > 0) {
          setPlaylist(prunedPlaylist);
          showNativeNotice({
            title: describeMessage("podcast:playlists.detail.updatedTitle"),
            message: describeMessage(
              "podcast:playlists.detail.unavailableRemoved",
              {
                count: removedCount,
                formattedCount: removedCount,
              },
            ),
            tone: "info",
          });
        }
        setItems(sortEpisodeBatchItems(data, orderedEpisodeIds));
      } catch (error) {
        if (!isCurrent()) return;
        reportMobileActionFailure(error, {
          operation: "podcast.playlist.episodes_load",
        });
        setItemsLoadFailed(true);
      } finally {
        if (isCurrent()) setItemsLoading(false);
      }
    };

    void loadItems();
    return () => controller.abort();
  }, [episodeDataKey, episodeIdsKey, itemsLoadAttempt, playlist?.id]);

  const handleRemove = useCallback(
    async (episodeId: number) => {
      if (!playlist || reorderInFlightRef.current) return;
      try {
        const updatedPlaylist = await removeEpisodeFromPlaylist(
          playlist.id,
          episodeId,
        );
        loadedEpisodeDataKeyRef.current = getEpisodeMembershipKey(
          updatedPlaylist.items.map((item) => item.episodeId),
        );
        setPlaylist(updatedPlaylist);
        setItems((current) =>
          current.filter((item) => item.episode.id !== episodeId),
        );
      } catch (error) {
        void showNativeAlert(
          getMobileActionFailureFeedback(
            error,
            {
              titleDescriptor: describeMessage(
                "podcast:playlists.detail.episodeNotRemovedTitle",
              ),
              messageDescriptor: describeMessage(
                "podcast:playlists.detail.episodeNotRemovedMessage",
              ),
            },
            { operation: "podcast.playlist.episode_remove" },
          ),
        );
      }
    },
    [playlist],
  );

  const handleRename = useCallback(async () => {
    if (!playlist || isRenaming) return;
    const name = renameValue.trim();
    if (!name) return;
    if (name === playlist.name) {
      setRenameValue(playlist.name);
      setIsEditingName(false);
      return;
    }

    setIsRenaming(true);
    try {
      const renamedPlaylist = await renamePlaylist(playlist.id, name);
      setPlaylist(renamedPlaylist);
      setRenameValue(renamedPlaylist.name);
      setIsEditingName(false);
    } catch (error) {
      void showNativeAlert(
        getMobileActionFailureFeedback(
          error,
          {
            titleDescriptor: describeMessage(
              "podcast:playlists.detail.notRenamedTitle",
            ),
            messageDescriptor: describeMessage(
              "podcast:playlists.detail.notRenamedMessage",
            ),
          },
          { operation: "podcast.playlist.rename" },
        ),
      );
    } finally {
      setIsRenaming(false);
    }
  }, [isRenaming, playlist, renameValue]);

  const commitEpisodeReorder = useCallback(
    async (
      nextItems: EpisodeBatchItem[],
      fromIndex: number,
      toIndex: number,
    ) => {
      if (!playlist || reorderInFlightRef.current || fromIndex === toIndex) {
        return;
      }
      const movedItem = items[fromIndex];
      if (!movedItem) return;

      const previousPlaylist = playlist;
      const previousItems = items;
      const playlistItemByEpisodeId = new Map(
        playlist.items.map((item) => [item.episodeId, item]),
      );
      const nextPlaylistItems = nextItems
        .map((item) => playlistItemByEpisodeId.get(item.episode.id))
        .filter((item): item is PodcastPlaylist["items"][number] =>
          Boolean(item),
        );
      if (nextPlaylistItems.length !== playlist.items.length) return;

      reorderInFlightRef.current = true;
      setIsReordering(true);
      setItems(nextItems);
      setPlaylist({ ...playlist, items: nextPlaylistItems });

      try {
        const updatedPlaylist = await reorderEpisodeInPlaylist(
          previousPlaylist,
          movedItem.episode.id,
          fromIndex,
          toIndex,
        );
        const updatedEpisodeIds = updatedPlaylist.items.map(
          (item) => item.episodeId,
        );
        loadedEpisodeDataKeyRef.current =
          getEpisodeMembershipKey(updatedEpisodeIds);
        setPlaylist(updatedPlaylist);
        setItems((current) =>
          sortEpisodeBatchItems(current, updatedEpisodeIds),
        );
      } catch (error) {
        let restoredPlaylist = previousPlaylist;
        try {
          restoredPlaylist =
            (await getPlaylistById(previousPlaylist.id)) ?? previousPlaylist;
        } catch (recoveryError) {
          reportMobileActionFailure(recoveryError, {
            operation: "podcast.playlist.reorder_recovery",
            severity: "warning",
          });
          // Fall back to the pre-drag snapshot when recovery is unavailable.
        }
        const restoredEpisodeIds = restoredPlaylist.items.map(
          (item) => item.episodeId,
        );
        loadedEpisodeDataKeyRef.current =
          getEpisodeMembershipKey(restoredEpisodeIds);
        setPlaylist(restoredPlaylist);
        setItems(sortEpisodeBatchItems(previousItems, restoredEpisodeIds));
        void showNativeAlert(
          getMobileActionFailureFeedback(
            error,
            {
              titleDescriptor: describeMessage(
                "podcast:playlists.detail.episodeNotMovedTitle",
              ),
              messageDescriptor: describeMessage(
                "podcast:playlists.detail.episodeNotMovedMessage",
              ),
            },
            { operation: "podcast.playlist.episode_reorder" },
          ),
        );
      } finally {
        reorderInFlightRef.current = false;
        setIsReordering(false);
      }
    },
    [items, playlist],
  );

  const handleEpisodeDragEnd = useCallback<
    SortableGridDragEndCallback<EpisodeBatchItem>
  >(
    ({ data, fromIndex, toIndex }) => {
      void commitEpisodeReorder(data, fromIndex, toIndex);
    },
    [commitEpisodeReorder],
  );

  const handleEpisodeDragStart = useCallback(() => {
    if (pendingScrollUnlockFrameRef.current !== null) {
      cancelAnimationFrame(pendingScrollUnlockFrameRef.current);
      pendingScrollUnlockFrameRef.current = null;
    }
    scrollViewRef.current?.setNativeProps({ scrollEnabled: false });
  }, []);

  const finishEpisodeDrag = useCallback(() => {
    pendingScrollUnlockFrameRef.current = requestAnimationFrame(() => {
      pendingScrollUnlockFrameRef.current = requestAnimationFrame(() => {
        scrollViewRef.current?.setNativeProps({ scrollEnabled: true });
        pendingScrollUnlockFrameRef.current = null;
      });
    });
  }, []);

  const handleAccessibleReorder = useCallback(
    (index: number, offset: -1 | 1) => {
      const toIndex = index + offset;
      if (toIndex < 0 || toIndex >= items.length) return;
      const nextItems = [...items];
      const [movedItem] = nextItems.splice(index, 1);
      if (!movedItem) return;
      nextItems.splice(toIndex, 0, movedItem);
      void commitEpisodeReorder(nextItems, index, toIndex);
    },
    [commitEpisodeReorder, items],
  );

  const handlePlayFromItem = useCallback(
    async (item: EpisodeBatchItem, startPosition?: number) => {
      if (!playlist) return;
      const isCurrent = authService.captureRuntimeGuard();
      try {
        const episode = await resolvePodcastReadAction(item.episode.id, {
          allowDownloadedAudio: true,
          signal: new AbortController().signal,
          expectedScope: getMobileClientCache().getScope(),
        });
        if (!isCurrent()) return;
        await audioService.playEpisode(episode, startPosition, "normal", {
          mode: "playlist",
          playlistId: playlist.id,
          playlistName: playlist.name,
          sourceName: playlist.name,
          queue: items.map((entry) => entry.episode),
        });
        if (!isCurrent()) return;
        router.push({
          pathname: "/podcast/player",
          params: { episodeId: item.episode.id.toString() },
        });
      } catch (error) {
        if (!isCurrent()) return;
        void showNativeAlert(
          getMobileActionFailureFeedback(
            error,
            {
              titleDescriptor: describeMessage(
                "podcast:playlists.playFailedTitle",
              ),
              messageDescriptor: describeMessage(
                "podcast:playlists.playFailedMessage",
              ),
            },
            { operation: "podcast.playlist.play" },
          ),
        );
      }
    },
    [items, playlist, router],
  );

  const renderItem = useCallback<SortableGridRenderItem<EpisodeBatchItem>>(
    ({ item, index }) => (
      <PlaylistEpisodeRow
        index={index}
        isCurrent={currentEpisode?.id === item.episode.id}
        isCurrentAndPlaying={
          currentEpisode?.id === item.episode.id && isPlaying
        }
        isReordering={isReordering}
        item={item}
        itemCount={items.length}
        onAccessibleReorder={handleAccessibleReorder}
        onPlay={handlePlayFromItem}
        onRemove={handleRemove}
      />
    ),
    [
      currentEpisode?.id,
      handleAccessibleReorder,
      handlePlayFromItem,
      handleRemove,
      isPlaying,
      isReordering,
      items.length,
    ],
  );

  if (!playlistLoaded) {
    return (
      <SafeAreaView
        className="flex-1 bg-surface-canvas items-center justify-center px-6"
        style={surfaces.page}
      >
        <View
          accessible
          accessibilityRole="progressbar"
          accessibilityLabel={t("podcast:playlists.detail.loading")}
          className="items-center"
        >
          <ActivityIndicator size="large" color={colors.text.primary} />
          <Text className="text-text-secondary mt-4">
            {t("podcast:playlists.detail.loading")}
          </Text>
        </View>
      </SafeAreaView>
    );
  }

  if (!playlist) {
    return (
      <SafeAreaView
        className="flex-1 bg-surface-canvas items-center justify-center px-6"
        style={surfaces.page}
      >
        <Text
          accessibilityRole="header"
          className="text-text-primary text-lg font-semibold"
        >
          {t(
            playlistLoadFailed
              ? "podcast:playlists.detail.unavailableTitle"
              : "podcast:playlists.detail.notFoundTitle",
          )}
        </Text>
        <Text className="text-text-secondary mt-2 mb-4 text-center">
          {t(
            playlistLoadFailed
              ? "podcast:playlists.detail.loadFailedMessage"
              : "podcast:playlists.detail.deletedMessage",
          )}
        </Text>
        <View className="flex-row gap-3">
          {playlistLoadFailed ? (
            <TouchableOpacity
              accessibilityRole="button"
              onPress={() => void loadPlaylist()}
              className="px-4 py-2 rounded-lg bg-action-primary-bg"
            >
              <Text className="text-action-primary-fg font-semibold">
                {t("podcast:actions.tryAgain")}
              </Text>
            </TouchableOpacity>
          ) : null}
          <TouchableOpacity
            accessibilityRole="button"
            onPress={() => router.replace("/podcast/playlists")}
            className="px-4 py-2 rounded-lg bg-surface-card border border-border-default"
            style={STYLE_BORDER_DEFAULT}
          >
            <Text className="text-text-primary">
              {t("podcast:playlists.detail.back")}
            </Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView className="flex-1 bg-surface-canvas" style={surfaces.page}>
      <View
        className="h-14 flex-row items-center px-4 border-b border-border-default bg-surface-card"
        style={STYLE_BORDER_BOTTOM_DEFAULT}
      >
        <TouchableOpacity
          accessibilityLabel={t("podcast:playlists.detail.back")}
          accessibilityRole="button"
          onPress={() => router.back()}
          className="p-2 -ms-2 me-2"
        >
          <BackChevronIcon size={24} color={colors.text.primary} />
        </TouchableOpacity>
        {isEditingName ? (
          <View style={themedStyles.titleEditor}>
            <TextInput
              accessibilityLabel={t("podcast:playlists.detail.nameFor", {
                name: playlist.name,
              })}
              autoFocus
              editable={!isRenaming}
              onChangeText={setRenameValue}
              onSubmitEditing={() => void handleRename()}
              returnKeyType="done"
              selectTextOnFocus
              style={themedStyles.titleInput}
              value={renameValue}
            />
            <Pressable
              accessibilityLabel={t(
                isRenaming
                  ? "podcast:playlists.detail.renaming"
                  : "podcast:playlists.detail.confirmRename",
                { name: playlist.name },
              )}
              accessibilityRole="button"
              accessibilityState={{
                disabled: !renameValue.trim() || isRenaming,
              }}
              disabled={!renameValue.trim() || isRenaming}
              hitSlop={4}
              onPress={() => void handleRename()}
              style={themedStyles.headerAction}
            >
              {isRenaming ? (
                <ActivityIndicator
                  color={colors.action.primaryBg}
                  size="small"
                />
              ) : (
                <Check size={18} color={colors.action.primaryBg} />
              )}
            </Pressable>
            <Pressable
              accessibilityLabel={t("podcast:playlists.detail.cancelRename", {
                name: playlist.name,
              })}
              accessibilityRole="button"
              disabled={isRenaming}
              hitSlop={4}
              onPress={() => {
                setRenameValue(playlist.name);
                setIsEditingName(false);
              }}
              style={themedStyles.headerAction}
            >
              <X size={18} color={colors.text.muted} />
            </Pressable>
          </View>
        ) : (
          <>
            <Text
              accessibilityRole="header"
              className="text-text-primary font-bold flex-1"
              numberOfLines={1}
            >
              {playlist.name}
            </Text>
            <Pressable
              accessibilityLabel={t("podcast:playlists.detail.rename", {
                name: playlist.name,
              })}
              accessibilityRole="button"
              accessibilityState={{ disabled: isReordering }}
              disabled={isReordering}
              hitSlop={4}
              onPress={() => {
                setRenameValue(playlist.name);
                setIsEditingName(true);
              }}
              style={themedStyles.headerAction}
            >
              <Pencil size={17} color={colors.text.muted} />
            </Pressable>
          </>
        )}
      </View>

      {itemsLoading ? (
        <View
          accessible
          accessibilityRole="progressbar"
          accessibilityLabel={t("podcast:playlists.detail.loadingEpisodes")}
          className="flex-1 items-center justify-center"
        >
          <ActivityIndicator size="large" color={colors.text.primary} />
        </View>
      ) : itemsLoadFailed ? (
        <View className="flex-1 items-center justify-center px-6">
          <Text
            accessibilityRole="header"
            className="text-text-primary font-semibold"
          >
            {t("podcast:playlists.detail.episodesUnavailableTitle")}
          </Text>
          <Text className="text-text-secondary mt-2 mb-4 text-center">
            {t("podcast:playlists.detail.episodesUnavailableMessage")}
          </Text>
          <TouchableOpacity
            accessibilityRole="button"
            onPress={() => setItemsLoadAttempt((attempt) => attempt + 1)}
            className="px-4 py-2 rounded-lg bg-action-primary-bg"
          >
            <Text className="text-action-primary-fg font-semibold">
              {t("podcast:actions.tryAgain")}
            </Text>
          </TouchableOpacity>
        </View>
      ) : (
        <ScrollView
          ref={scrollViewRef}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={themedStyles.listContent}
          keyboardShouldPersistTaps="handled"
          style={themedStyles.scroll}
        >
          {items.length === 0 ? (
            <View className="items-center py-20">
              <Text className="text-text-muted">
                {t("podcast:playlists.detail.empty")}
              </Text>
            </View>
          ) : (
            <>
              <View style={themedStyles.boundary} />
              <Sortable.Grid
                activeItemOpacity={1}
                activeItemScale={1}
                activeItemShadowOpacity={0}
                autoScrollEnabled={false}
                columns={1}
                customHandle
                data={items}
                dimensionsAnimationType="none"
                dragActivationDelay={120}
                inactiveItemOpacity={1}
                inactiveItemScale={1}
                keyExtractor={getEpisodeKey}
                onActiveItemDropped={finishEpisodeDrag}
                onDragEnd={handleEpisodeDragEnd}
                onDragStart={handleEpisodeDragStart}
                overDrag="vertical"
                renderItem={renderItem}
                rowGap={0}
                sortEnabled={!isEditingName && !isReordering}
                strategy="insert"
              />
              <View style={themedStyles.boundary} />
            </>
          )}
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

interface PlaylistEpisodeRowProps {
  index: number;
  isCurrent: boolean;
  isCurrentAndPlaying: boolean;
  isReordering: boolean;
  item: EpisodeBatchItem;
  itemCount: number;
  onAccessibleReorder: (index: number, offset: -1 | 1) => void;
  onPlay: (item: EpisodeBatchItem, startPosition?: number) => Promise<void>;
  onRemove: (episodeId: number) => Promise<void>;
}

const PlaylistEpisodeRow = memo(function PlaylistEpisodeRow({
  index,
  isCurrent,
  isCurrentAndPlaying,
  isReordering,
  item,
  itemCount,
  onAccessibleReorder,
  onPlay,
  onRemove,
}: PlaylistEpisodeRowProps) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const themedStyles = useThemedStyles(styles);
  const artworkUris = resolvePodcastEpisodeArtworkImageUrls(
    item.episode,
    item.feed,
    resolveAssetUrl,
  );
  const isFirst = index === 0;
  const isLast = index === itemCount - 1;
  const hasReorderTarget = itemCount > 1;
  const reorderInteractionDisabled = !hasReorderTarget || isReordering;
  const handleAccessibilityAction = useCallback(
    (event: { nativeEvent: { actionName: string } }) => {
      if (event.nativeEvent.actionName === "decrement" && !isFirst) {
        onAccessibleReorder(index, -1);
      }
      if (event.nativeEvent.actionName === "increment" && !isLast) {
        onAccessibleReorder(index, 1);
      }
    },
    [index, isFirst, isLast, onAccessibleReorder],
  );

  return (
    <View
      accessibilityState={{ selected: isCurrent }}
      style={[
        themedStyles.episodeRow,
        isCurrent ? themedStyles.episodeRowCurrent : null,
      ]}
      testID={`playlist-episode-row-${item.episode.id}`}
    >
      <Sortable.Handle mode={hasReorderTarget ? "draggable" : "non-draggable"}>
        <Pressable
          accessibilityActions={[
            {
              label: t("podcast:playlists.detail.moveUp"),
              name: "decrement",
            },
            {
              label: t("podcast:playlists.detail.moveDown"),
              name: "increment",
            },
          ]}
          accessibilityHint={t("podcast:playlists.detail.dragHint")}
          accessibilityLabel={t("podcast:playlists.detail.reorder", {
            title: item.episode.title,
          })}
          accessibilityRole="adjustable"
          accessibilityState={{ disabled: reorderInteractionDisabled }}
          delayLongPress={120}
          disabled={reorderInteractionDisabled}
          onAccessibilityAction={handleAccessibilityAction}
          style={[
            themedStyles.dragHandle,
            !hasReorderTarget ? themedStyles.controlDisabled : null,
          ]}
        >
          <GripVertical size={18} color={colors.text.muted} />
        </Pressable>
      </Sortable.Handle>

      <Pressable
        android_ripple={{ color: rgbaToken(colors.surface.cardRgb, 0.6) }}
        accessibilityLabel={t("podcast:actions.playEpisode", {
          title: item.episode.title,
        })}
        accessibilityRole="button"
        onPress={() => void onPlay(item, 0)}
        style={themedStyles.episodeMain}
      >
        <View style={themedStyles.artworkShell}>
          <PodcastArtworkImage
            fallbackIconSize={17}
            style={themedStyles.artwork}
            uris={artworkUris}
          />
          <View style={themedStyles.playBadge}>
            {isCurrentAndPlaying ? (
              <ActivityIndicator color={colors.text.inverse} size={10} />
            ) : (
              <Play size={10} color={colors.text.inverse} />
            )}
          </View>
        </View>
        <View style={themedStyles.episodeCopy}>
          <Text
            className={
              isCurrent
                ? "text-action-primary-bg text-sm"
                : "text-text-primary text-sm"
            }
            numberOfLines={2}
          >
            {item.episode.title}
          </Text>
          <Text className="mt-1 text-text-muted text-xs" numberOfLines={1}>
            {item.feed.title}
          </Text>
        </View>
      </Pressable>

      <Pressable
        accessibilityLabel={t("podcast:playlists.detail.removeEpisode", {
          title: item.episode.title,
        })}
        accessibilityRole="button"
        accessibilityState={{ disabled: isReordering }}
        disabled={isReordering}
        hitSlop={3}
        onPress={() => void onRemove(item.episode.id)}
        style={themedStyles.removeButton}
      >
        <X size={17} color={colors.text.muted} />
      </Pressable>
    </View>
  );
});

const styles = createThemedStyles(({ colors }) => ({
  scroll: {
    flex: 1,
  },
  listContent: {
    paddingBottom: 120,
    paddingHorizontal: 16,
    paddingTop: 16,
  },
  titleEditor: {
    alignItems: "center",
    flex: 1,
    flexDirection: "row",
    gap: 2,
    minWidth: 0,
  },
  titleInput: {
    backgroundColor: colors.surface.canvas,
    borderColor: colors.border.default,
    borderRadius: 7,
    borderWidth: 1,
    color: colors.text.primary,
    flex: 1,
    fontSize: 15,
    fontWeight: "700",
    height: 38,
    minWidth: 0,
    paddingHorizontal: 10,
    paddingVertical: 0,
  },
  headerAction: {
    alignItems: "center",
    height: 40,
    justifyContent: "center",
    width: 36,
  },
  boundary: {
    backgroundColor: colors.border.default,
    height: StyleSheet.hairlineWidth,
  },
  episodeRow: {
    alignItems: "center",
    backgroundColor: rgbaToken(colors.surface.canvasRgb, 0.4),
    borderBottomColor: colors.border.subtle,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    minHeight: 70,
    paddingHorizontal: 6,
    paddingVertical: 9,
  },
  episodeRowCurrent: {
    backgroundColor: rgbaToken(colors.action.primaryBgRgb, 0.1),
  },
  episodeMain: {
    alignItems: "center",
    flex: 1,
    flexDirection: "row",
    gap: 9,
    minWidth: 0,
    paddingEnd: 5,
  },
  artworkShell: {
    backgroundColor: colors.surface.raised,
    borderRadius: 8,
    height: 48,
    overflow: "hidden",
    position: "relative",
    width: 48,
  },
  artwork: {
    height: 48,
    width: 48,
  },
  playBadge: {
    alignItems: "center",
    backgroundColor: rgbaToken(colors.overlay.scrimRgb, 0.58),
    borderRadius: 999,
    bottom: 4,
    height: 20,
    justifyContent: "center",
    position: "absolute",
    end: 4,
    width: 20,
  },
  episodeCopy: {
    flex: 1,
    minWidth: 0,
  },
  dragHandle: {
    alignItems: "center",
    height: 44,
    justifyContent: "center",
    marginEnd: 4,
    width: 38,
  },
  controlDisabled: {
    opacity: 0.2,
  },
  removeButton: {
    alignItems: "center",
    height: 38,
    justifyContent: "center",
    width: 34,
  },
}));
