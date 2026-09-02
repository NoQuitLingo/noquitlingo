import React, { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  ScrollView,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import Reanimated, {
  Easing as ReanimatedEasing,
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import { ListMusic, X } from "lucide-react-native";
import {
  podcastApi,
  type PodcastCurrentListItem,
  type PodcastCurrentListResponse,
  type PodcastPlaybackContext,
} from "@lumoralingo/api";

import { usePodcastStyles } from "../../components/podcast/podcastStyles";
import { rgbaToken } from "../../styles/tokens";
import { NativeBottomSheet } from "../../components/ui/NativeBottomSheet";
import { getMobileActionFailureFeedback } from "../../utils/mobileActionFailure";
import { loadPodcastCurrentListWithRetry } from "./podcastCurrentListLoader";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";

const playingIndicatorStyles = createThemedStyles(({ colors }) => ({
  indicator: {
    alignItems: "center",
    backgroundColor: rgbaToken(colors.action.primaryBgRgb, 0.12),
    borderRadius: 9,
    flexDirection: "row",
    gap: 2,
    height: 18,
    justifyContent: "center",
    width: 18,
  },
  bar: {
    backgroundColor: colors.action.primaryBg,
    borderRadius: 2,
    height: 10,
    transformOrigin: "bottom",
    width: 2,
  },
}));

const PLAYING_BAR_ANIMATION_CONFIGS = [
  {
    duration: 720,
    maxScale: 1,
    minScale: 0.45,
    phase: -Math.PI / 2,
  },
  {
    duration: 860,
    maxScale: 1,
    minScale: 0.5,
    phase: Math.PI * 0.35,
  },
  {
    duration: 780,
    maxScale: 0.95,
    minScale: 0.42,
    phase: Math.PI * 1.2,
  },
];

type PlayingBarAnimationConfig = (typeof PLAYING_BAR_ANIMATION_CONFIGS)[number];

function CurrentPlayingBar({ config }: { config: PlayingBarAnimationConfig }) {
  const themedStyles = useThemedStyles(playingIndicatorStyles);
  const { duration, maxScale, minScale, phase } = config;
  const progress = useSharedValue(0);

  useEffect(() => {
    progress.set(0);
    progress.set(
      withRepeat(
        withTiming(1, {
          duration,
          easing: ReanimatedEasing.linear,
        }),
        -1,
        false,
      ),
    );

    return () => {
      cancelAnimation(progress);
    };
  }, [duration, progress]);

  const animatedStyle = useAnimatedStyle(() => {
    const wave = 0.5 + 0.5 * Math.sin(progress.get() * Math.PI * 2 + phase);
    const scale = minScale + (maxScale - minScale) * wave;

    return {
      transform: [{ scaleY: scale }],
    };
  }, [maxScale, minScale, phase]);

  return <Reanimated.View style={[themedStyles.bar, animatedStyle]} />;
}

function CurrentPlayingBarsIcon() {
  const themedStyles = useThemedStyles(playingIndicatorStyles);
  return (
    <View style={themedStyles.indicator}>
      {PLAYING_BAR_ANIMATION_CONFIGS.map((config, index) => (
        <CurrentPlayingBar key={index} config={config} />
      ))}
    </View>
  );
}

export function buildPodcastPlaybackContextFromCurrentList(
  list: PodcastCurrentListResponse,
): PodcastPlaybackContext {
  const queue = getPodcastCurrentListModalItems(list).map(
    (item) => item.episode,
  );

  if (list.source_type === "playlist" && list.source_id) {
    return {
      mode: "playlist",
      playlistId: list.source_id,
      playlistName: list.source_name ?? undefined,
      queue,
      sourceOrder: list.source_order ?? undefined,
      sourceName: list.source_name ?? undefined,
    };
  }

  if (list.source_type === "channel" && list.source_id) {
    return {
      mode: "channel",
      feedId: Number(list.source_id) || 0,
      feedTitle: list.source_name ?? undefined,
      queue,
      sourceOrder: list.source_order ?? undefined,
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

type PodcastCurrentListPlaybackService = {
  playEpisode: (
    episode: PodcastCurrentListItem["episode"],
    startPosition: number | undefined,
    listeningMode: "normal",
    playbackContext: PodcastPlaybackContext,
  ) => void | Promise<void>;
};

export function playPodcastCurrentListItem(
  service: PodcastCurrentListPlaybackService,
  item: PodcastCurrentListItem,
  list: PodcastCurrentListResponse,
) {
  // Leaving the explicit start undefined lets AudioService restore
  // position_seconds (or its compatible current_position fallback). Passing 0
  // here discards the selected episode's saved progress before Media3 starts.
  return service.playEpisode(
    item.episode,
    undefined,
    "normal",
    buildPodcastPlaybackContextFromCurrentList(list),
  );
}

interface PodcastCurrentListModalProps {
  visible: boolean;
  currentEpisodeId?: number | null;
  loadCurrentList?: (limit: number) => Promise<PodcastCurrentListResponse>;
  onClose: () => void;
  onSelectItem: (
    item: PodcastCurrentListItem,
    list: PodcastCurrentListResponse,
  ) => void | Promise<void>;
}

export function PodcastCurrentListModal({
  visible,
  currentEpisodeId,
  loadCurrentList = podcastApi.session.getCurrentList,
  onClose,
  onSelectItem,
}: PodcastCurrentListModalProps) {
  const { STYLE_BORDER_DEFAULT } = usePodcastStyles();
  const { colors } = useMobileTheme();
  const [currentList, setCurrentList] =
    useState<PodcastCurrentListResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadVersion, setReloadVersion] = useState(0);

  useEffect(() => {
    if (!visible) return;

    let cancelled = false;
    setIsLoading(true);
    setError(null);
    void loadPodcastCurrentListWithRetry(loadCurrentList, 25)
      .then((list) => {
        if (!cancelled) {
          setCurrentList(list);
        }
      })
      .catch((loadError: unknown) => {
        if (!cancelled) {
          setError(
            getMobileActionFailureFeedback(
              loadError,
              {
                title: "Current list unavailable",
                message:
                  "We couldn't load the current podcast list. Try again.",
              },
              { operation: "podcast.current_list.load" },
            ).message,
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
  }, [loadCurrentList, reloadVersion, visible]);

  const items = useMemo(
    () => (currentList ? getPodcastCurrentListModalItems(currentList) : []),
    [currentList],
  );
  const sourceLabel = currentList?.source_name
    ? currentList.source_name
    : currentList?.source_type === "single"
      ? "Single episode"
      : "Current podcast list";

  const handleSelect = (item: PodcastCurrentListItem) => {
    if (!currentList) return;

    // Commit the sheet dismissal before audio startup. Starting a different
    // Media3 item publishes several store updates and removes the old native
    // session; doing that in the press event can delay the Modal commit even
    // when onClose() is called first.
    onClose();
    const selectItem = () => {
      void onSelectItem(item, currentList);
    };
    const deferSelection = () => {
      setTimeout(selectItem, 0);
    };
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        requestAnimationFrame(deferSelection);
      });
    } else {
      setTimeout(selectItem, 32);
    }
  };

  return (
    <NativeBottomSheet
      visible={visible}
      onDismiss={onClose}
      snapPoints={["55%", "100%"]}
      backdropTestID="current-list-backdrop"
      testID="current-list-sheet"
    >
      <View className="flex-1 bg-surface-card p-4">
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
            <X size={18} color={colors.text.muted} />
          </TouchableOpacity>
        </View>

        {isLoading ? (
          <View
            accessible
            accessibilityRole="progressbar"
            accessibilityLabel="Loading current podcast list"
            className="items-center rounded-2xl border bg-surface-canvas px-4 py-8"
            style={STYLE_BORDER_DEFAULT}
          >
            <ActivityIndicator size="small" color={colors.text.primary} />
            <Text className="mt-3 text-text-muted text-sm">
              Loading current list…
            </Text>
          </View>
        ) : error ? (
          <View
            accessibilityRole="alert"
            className="items-start rounded-2xl border bg-surface-canvas px-4 py-5"
            style={STYLE_BORDER_DEFAULT}
          >
            <Text
              accessibilityRole="header"
              className="text-text-primary text-base font-semibold"
            >
              Current list unavailable
            </Text>
            <Text className="mt-2 text-status-error-fg text-sm">{error}</Text>
            <TouchableOpacity
              accessibilityRole="button"
              onPress={() => setReloadVersion((version) => version + 1)}
              className="mt-4 rounded-xl bg-action-primary-bg px-4 py-2.5"
            >
              <Text className="text-text-inverse text-sm font-semibold">
                Try Again
              </Text>
            </TouchableOpacity>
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
                    {isCurrent ? (
                      <CurrentPlayingBarsIcon />
                    ) : (
                      <ListMusic size={17} color={colors.text.muted} />
                    )}
                    <View className="ml-3 flex-1">
                      <Text
                        className="text-text-primary text-sm font-semibold"
                        numberOfLines={1}
                      >
                        {item.episode.title}
                      </Text>
                      <Text
                        className="text-text-muted mt-0.5 text-xs"
                        numberOfLines={1}
                      >
                        {item.feed.title}
                      </Text>
                    </View>
                  </TouchableOpacity>
                );
              })}
            </View>
          </ScrollView>
        ) : (
          <View
            className="items-center rounded-2xl border bg-surface-canvas px-4 py-8"
            style={STYLE_BORDER_DEFAULT}
          >
            <ListMusic size={34} color={colors.text.muted} />
            <Text className="mt-3 text-text-primary text-sm font-bold">
              No upcoming episodes
            </Text>
            <Text className="mt-1 text-center text-text-muted text-xs leading-5">
              This source only has the current episode ready to play.
            </Text>
          </View>
        )}
      </View>
    </NativeBottomSheet>
  );
}
