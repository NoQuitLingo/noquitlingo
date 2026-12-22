import React, { memo, useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Platform,
  StyleSheet,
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
} from "@noquitlingo/api";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";

import { usePodcastStyles } from "../../components/podcast/podcastStyles";
import { LayoutText as Text } from "../../components/ui/ChromeText";
import { useModalFrame } from "../../components/ui/modalLayout";
import { NativeBottomSheet } from "../../components/ui/NativeBottomSheet";
import { ReadFailureRow } from "../../components/ui/ReadFailureRow";
import { getMobileActionFailureFeedback } from "../../utils/mobileActionFailure";
import { loadPodcastCurrentListWithRetry } from "./podcastCurrentListLoader";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";
import { AudioCurrentListRow } from "./AudioCurrentListRow";
import { PodcastArtworkImage } from "./PodcastArtworkImage";
import { resolvePodcastEpisodeArtworkImageUrls } from "./podcastHomeHelpers";
import { resolveAssetUrl } from "../../utils/navHelpers";

const playingIndicatorStyles = createThemedStyles(({ colors }) => ({
  indicator: {
    position: "absolute",
    bottom: 2,
    end: 2,
    alignItems: "center",
    backgroundColor: colors.action.primaryBg,
    borderRadius: 9,
    flexDirection: "row",
    gap: 2,
    height: 18,
    justifyContent: "center",
    width: 18,
  },
  bar: {
    backgroundColor: colors.action.primaryFg,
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

const currentListStyles = StyleSheet.create({
  content: { paddingBottom: 4 },
  separator: { borderBottomWidth: StyleSheet.hairlineWidth },
  artwork: {
    width: 44,
    height: 44,
    borderRadius: 10,
    borderCurve: "continuous",
  },
});

function CurrentListSeparator() {
  const { STYLE_BORDER_BOTTOM_DEFAULT } = usePodcastStyles();
  return (
    <View style={[currentListStyles.separator, STYLE_BORDER_BOTTOM_DEFAULT]} />
  );
}

const CurrentListRow = memo(function CurrentListRow({
  item,
  isCurrent,
  onSelect,
}: {
  item: PodcastCurrentListItem;
  isCurrent: boolean;
  onSelect: (item: PodcastCurrentListItem) => void;
}) {
  const artworkUris = useMemo(
    () =>
      resolvePodcastEpisodeArtworkImageUrls(
        item.episode,
        item.feed,
        resolveAssetUrl,
      ),
    [item.episode, item.feed],
  );
  return (
    <AudioCurrentListRow
      title={item.episode.title}
      subtitle={item.feed.title}
      selected={isCurrent}
      variant="plain"
      onSelect={() => onSelect(item)}
      leading={
        <View style={currentListStyles.artwork}>
          <PodcastArtworkImage
            uris={artworkUris}
            style={currentListStyles.artwork}
            fallbackIconSize={20}
          />
          {isCurrent ? <CurrentPlayingBarsIcon /> : null}
        </View>
      }
    />
  );
});

const currentListKey = (item: PodcastCurrentListItem) =>
  String(item.episode.id);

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
  const { formatMessage, t } = useI18n();
  const { fontScale } = useModalFrame();
  const [currentList, setCurrentList] =
    useState<PodcastCurrentListResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<MessageDescriptor | null>(null);
  const [reloadVersion, setReloadVersion] = useState(0);

  useEffect(() => {
    if (!visible) return;

    let cancelled = false;
    setIsLoading(true);
    void loadPodcastCurrentListWithRetry(loadCurrentList, 25)
      .then((list) => {
        if (!cancelled) {
          setCurrentList(list);
          setError(null);
        }
      })
      .catch((loadError: unknown) => {
        if (!cancelled) {
          const fallback = describeMessage(
            "podcast:currentList.mobile.loadFailed",
          );
          const feedback = getMobileActionFailureFeedback(
            loadError,
            { messageDescriptor: fallback },
            { operation: "podcast.current_list.load" },
          );
          setError(
            feedback.category === "service"
              ? fallback
              : feedback.messageDescriptor,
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
  const sourceLabel =
    !error && !isLoading
      ? currentList?.source_name ||
        (currentList?.source_type === "single"
          ? t("podcast:currentList.singleEpisode")
          : null)
      : null;

  const handleSelect = useCallback(
    (item: PodcastCurrentListItem) => {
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
    },
    [currentList, onClose, onSelectItem],
  );

  const renderItem = useCallback(
    ({ item }: { item: PodcastCurrentListItem }) => (
      <CurrentListRow
        item={item}
        isCurrent={item.episode.id === currentEpisodeId}
        onSelect={handleSelect}
      />
    ),
    [currentEpisodeId, handleSelect],
  );

  return (
    <NativeBottomSheet
      visible={visible}
      onDismiss={onClose}
      snapPoints={["55%", "100%"]}
      initialIndex={Platform.OS === "ios" && fontScale > 1.6 ? 1 : 0}
      backdropTestID="current-list-backdrop"
      testID="current-list-sheet"
    >
      <View className="flex-1 bg-surface-card p-4">
        <View className="mb-4 flex-row items-start justify-between gap-3">
          <View className="flex-1">
            <Text
              accessibilityRole="header"
              className="text-text-primary font-bold"
              style={{ fontSize: 16, lineHeight: 24 }}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.75}
              maxFontSizeMultiplier={1.8}
            >
              {t("podcast:currentList.title")}
            </Text>
            {sourceLabel ? (
              <Text
                className="mt-1 text-text-muted"
                style={{ fontSize: 12.25, lineHeight: 17.5 }}
                maxFontSizeMultiplier={1.8}
                numberOfLines={1}
              >
                {sourceLabel}
              </Text>
            ) : null}
          </View>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={t("podcast:currentList.close")}
            onPress={onClose}
            className="items-center justify-center rounded-full bg-surface-canvas"
            style={{ width: 44, height: 44 }}
          >
            <X size={18} color={colors.text.muted} />
          </TouchableOpacity>
        </View>

        {error ? (
          <ReadFailureRow
            message={formatMessage(error)}
            onRetry={() => {
              if (isLoading) return;
              setIsLoading(true);
              setReloadVersion((version) => version + 1);
            }}
            retryAccessibilityLabel={t("podcast:currentList.mobile.reload")}
            retrying={isLoading}
            variant="footer"
          />
        ) : isLoading || !currentList ? (
          <View
            accessible
            accessibilityRole="progressbar"
            accessibilityLabel={t("podcast:currentList.loading")}
            className="items-center rounded-2xl border bg-surface-canvas px-4 py-8"
            style={STYLE_BORDER_DEFAULT}
          >
            <ActivityIndicator size="small" color={colors.text.primary} />
            <Text className="mt-3 text-text-muted text-sm">
              {t("podcast:currentList.loading")}
            </Text>
          </View>
        ) : items.length > 0 ? (
          <FlatList
            testID="current-list-items"
            className={Platform.OS === "ios" ? "flex-1" : "max-h-96"}
            data={items}
            renderItem={renderItem}
            keyExtractor={currentListKey}
            extraData={currentEpisodeId}
            contentContainerStyle={currentListStyles.content}
            ItemSeparatorComponent={CurrentListSeparator}
            initialNumToRender={8}
            maxToRenderPerBatch={4}
            windowSize={3}
            removeClippedSubviews={false}
            showsVerticalScrollIndicator={false}
          />
        ) : (
          <View
            className="items-center rounded-2xl border bg-surface-canvas px-4 py-8"
            style={STYLE_BORDER_DEFAULT}
          >
            <ListMusic size={34} color={colors.text.muted} />
            <Text className="mt-3 text-text-primary text-sm font-bold">
              {t("podcast:currentList.emptyTitle")}
            </Text>
            <Text className="mt-1 text-center text-text-muted text-xs leading-5">
              {t("podcast:currentList.emptyMessage")}
            </Text>
          </View>
        )}
      </View>
    </NativeBottomSheet>
  );
}
