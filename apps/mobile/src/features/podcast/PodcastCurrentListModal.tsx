import React, { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  Text,
  TouchableOpacity,
  View,
  type ViewStyle,
} from "react-native";
import { ListMusic, X } from "lucide-react-native";
import {
  podcastApi,
  type PodcastCurrentListItem,
  type PodcastCurrentListResponse,
  type PodcastPlaybackContext,
} from "@lumoralingo/api";

import {
  STYLE_BORDER_DEFAULT,
  STYLE_PLAYER_FLOATING_SURFACE,
} from "../../components/podcast/podcastStyles";
import { colorTokens, rgbaToken } from "../../styles/tokens";

const STYLE_MODAL_BACKDROP: ViewStyle = {
  backgroundColor: rgbaToken(colorTokens.overlay.scrimRgb, 0.55),
};

export function buildPodcastPlaybackContextFromCurrentList(
  list: PodcastCurrentListResponse,
): PodcastPlaybackContext {
  if (list.source_type === "playlist" && list.source_id) {
    return {
      mode: "playlist",
      playlistId: list.source_id,
      playlistName: list.source_name ?? undefined,
      sourceName: list.source_name ?? undefined,
    };
  }

  if (list.source_type === "channel" && list.source_id) {
    return {
      mode: "channel",
      feedId: Number(list.source_id) || 0,
      feedTitle: list.source_name ?? undefined,
      sourceName: list.source_name ?? undefined,
    };
  }

  return {
    mode: "single",
    sourceName: list.source_name ?? undefined,
  };
}

export function getPodcastCurrentListModalItems(
  list: PodcastCurrentListResponse,
): PodcastCurrentListItem[] {
  return list.items?.length
    ? list.items
    : [list.current_episode, ...list.upcoming];
}

interface PodcastCurrentListModalProps {
  visible: boolean;
  currentEpisodeId?: number | null;
  onClose: () => void;
  onSelectItem: (
    item: PodcastCurrentListItem,
    list: PodcastCurrentListResponse,
  ) => void | Promise<void>;
}

export function PodcastCurrentListModal({
  visible,
  currentEpisodeId,
  onClose,
  onSelectItem,
}: PodcastCurrentListModalProps) {
  const [currentList, setCurrentList] =
    useState<PodcastCurrentListResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) return;

    let cancelled = false;
    setIsLoading(true);
    setError(null);
    void podcastApi.session
      .getCurrentList(25)
      .then((list) => {
        if (!cancelled) {
          setCurrentList(list);
        }
      })
      .catch((loadError: unknown) => {
        if (!cancelled) {
          setError(
            loadError instanceof Error
              ? loadError.message
              : "Failed to load current list",
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          setIsLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [visible]);

  const items = useMemo(
    () => (currentList ? getPodcastCurrentListModalItems(currentList) : []),
    [currentList],
  );
  const sourceLabel = currentList?.source_name
    ? currentList.source_name
    : currentList?.source_type === "single"
      ? "Single episode"
      : "Current podcast list";

  const handleSelect = async (item: PodcastCurrentListItem) => {
    if (!currentList) return;
    await onSelectItem(item, currentList);
    onClose();
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View className="flex-1 justify-end px-4 pb-6" style={STYLE_MODAL_BACKDROP}>
        <Pressable
          testID="current-list-backdrop"
          accessibilityRole="button"
          accessibilityLabel="Close current podcast list"
          onPress={onClose}
          className="absolute inset-0"
        />
        <View
          className="max-h-[70%] rounded-3xl border bg-surface-card p-4"
          style={STYLE_PLAYER_FLOATING_SURFACE}
        >
          <View className="mb-4 flex-row items-start justify-between gap-3">
            <View className="flex-1">
              <Text className="text-text-primary text-lg font-bold">
                Current podcast list
              </Text>
              <Text className="mt-1 text-text-muted text-sm" numberOfLines={1}>
                {sourceLabel}
              </Text>
            </View>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Close current podcast list"
              onPress={onClose}
              className="h-9 w-9 items-center justify-center rounded-full bg-surface-canvas"
            >
              <X size={18} color={colorTokens.text.muted} />
            </TouchableOpacity>
          </View>

          {isLoading ? (
            <View className="items-center rounded-2xl border bg-surface-canvas px-4 py-8" style={STYLE_BORDER_DEFAULT}>
              <ActivityIndicator size="small" color={colorTokens.text.primary} />
              <Text className="mt-3 text-text-muted text-sm">
                Loading current list...
              </Text>
            </View>
          ) : error ? (
            <View className="rounded-2xl border bg-surface-canvas px-4 py-5" style={STYLE_BORDER_DEFAULT}>
              <Text className="text-status-error-fg text-sm font-semibold">
                {error}
              </Text>
            </View>
          ) : items.length > 0 ? (
            <ScrollView className="max-h-96" showsVerticalScrollIndicator={false}>
              <View className="gap-2 pb-1">
                {items.map((item) => {
                  const isCurrent = item.episode.id === currentEpisodeId;
                  return (
                    <TouchableOpacity
                      key={item.episode.id}
                      accessibilityRole="button"
                      accessibilityState={{ selected: isCurrent }}
                      onPress={() => {
                        void handleSelect(item);
                      }}
                      className="flex-row items-center rounded-2xl border bg-surface-canvas px-3 py-3"
                      style={STYLE_BORDER_DEFAULT}
                    >
                      <ListMusic
                        size={17}
                        color={
                          isCurrent
                            ? colorTokens.action.primaryBg
                            : colorTokens.text.muted
                        }
                      />
                      <View className="ml-3 flex-1">
                        <Text
                          className="text-text-primary text-sm font-semibold"
                          numberOfLines={1}
                        >
                          {item.episode.title}
                        </Text>
                        <Text className="text-text-muted mt-0.5 text-xs" numberOfLines={1}>
                          {item.feed.title}
                        </Text>
                      </View>
                      {isCurrent ? (
                        <Text className="text-action-primary-bg text-xs font-bold uppercase tracking-widest">
                          Playing
                        </Text>
                      ) : null}
                    </TouchableOpacity>
                  );
                })}
              </View>
            </ScrollView>
          ) : (
            <View className="items-center rounded-2xl border bg-surface-canvas px-4 py-8" style={STYLE_BORDER_DEFAULT}>
              <ListMusic size={34} color={colorTokens.text.muted} />
              <Text className="mt-3 text-text-primary text-sm font-bold">
                No upcoming episodes
              </Text>
              <Text className="mt-1 text-center text-text-muted text-xs leading-5">
                This source only has the current episode ready to play.
              </Text>
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
}
