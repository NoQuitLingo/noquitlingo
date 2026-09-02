import { memo, useCallback, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { type PodcastDiscoveryEntry, type PodcastFeed } from "@lumoralingo/api";
import { Check, MoreHorizontal, Plus, Trash2 } from "lucide-react-native";

import { Chip } from "../../components/ui";
import { resolveAssetUrl } from "../../utils/navHelpers";
import {
  coverOverlayActionIconSize,
  coverOverlayActionStylesByTheme,
} from "../sources/coverOverlayActionStyles";
import { PodcastArtworkImage } from "./PodcastArtworkImage";
import { resolvePodcastArtworkImageUrls } from "./podcastHomeHelpers";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";

export type PodcastCardItem = PodcastFeed | PodcastDiscoveryEntry;

export const CARD_IMAGE_PLACEHOLDER = "";

const styles = createThemedStyles(({ shadows, themeId }) => ({
  shadowSoft: {
    ...shadows.soft,
  },
  libraryCoverActionButton: {
    ...coverOverlayActionStylesByTheme[themeId].actionButton,
  },
  libraryCoverActionMenu: {
    ...coverOverlayActionStylesByTheme[themeId].actionMenu,
    alignItems: "center",
    borderRadius: 999,
    borderWidth: 0,
    gap: 4,
    paddingVertical: 0,
    width: 34,
  },
  discoveryCoverActionButton: {
    ...coverOverlayActionStylesByTheme[themeId].actionButton,
  },
  discoveryCoverActionCompleted: {
    ...coverOverlayActionStylesByTheme[themeId].actionButtonCompleted,
  },
  disabledAction: {
    opacity: 0.6,
  },
}));

const getItemImageUrls = (item: PodcastCardItem) =>
  resolvePodcastArtworkImageUrls(item, resolveAssetUrl);

const getEpisodeLabel = (item: PodcastCardItem) => {
  const count = item.episode_count;
  if (!count || count <= 0) return "NEW";
  return `${count} EPS`;
};

interface PodcastDiscoveryCardProps {
  item: PodcastCardItem;
  onPress: (item: PodcastCardItem) => void;
  onSubscribePress?: (item: PodcastCardItem) => void;
  isSubscribed?: boolean;
  isSubscriptionPending?: boolean;
  isSubscriptionDisabled?: boolean;
  width: number;
}

export const PodcastDiscoveryCard = memo(function PodcastDiscoveryCard({
  item,
  onPress,
  onSubscribePress,
  isSubscribed: isSubscribedOverride,
  isSubscriptionPending = false,
  isSubscriptionDisabled = false,
  width,
}: PodcastDiscoveryCardProps) {
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const imageUrls = getItemImageUrls(item);
  const itemIsSubscribed =
    "is_subscribed" in item && typeof item.is_subscribed === "boolean"
      ? item.is_subscribed
      : false;
  const isSubscribed = isSubscribedOverride ?? itemIsSubscribed;
  const canSubscribe = Boolean(item.rss_url?.trim() && onSubscribePress);
  const handlePress = useCallback(() => {
    onPress(item);
  }, [item, onPress]);
  const handleSubscribePress = useCallback(
    (event: { stopPropagation: () => void }) => {
      event.stopPropagation();
      onSubscribePress?.(item);
    },
    [item, onSubscribePress],
  );

  return (
    <TouchableOpacity
      onPress={handlePress}
      className="mb-3 overflow-hidden rounded-2xl bg-surface-card"
      style={[{ width }, themedStyles.shadowSoft]}
    >
      <View className="relative" style={{ aspectRatio: 1 }}>
        <PodcastArtworkImage uris={imageUrls} className="h-full w-full" />
        {canSubscribe || isSubscribed ? (
          <Pressable
            onPress={handleSubscribePress}
            disabled={
              isSubscribed || isSubscriptionDisabled || isSubscriptionPending
            }
            accessibilityRole="button"
            accessibilityLabel={`${
              isSubscribed ? "Subscribed to" : "Subscribe to"
            } ${item.title}`}
            accessibilityState={{
              busy: isSubscriptionPending,
              disabled:
                isSubscribed || isSubscriptionDisabled || isSubscriptionPending,
            }}
            className="absolute right-2 top-2"
            style={[
              themedStyles.discoveryCoverActionButton,
              isSubscribed && themedStyles.discoveryCoverActionCompleted,
              (isSubscriptionDisabled || isSubscriptionPending) &&
                themedStyles.disabledAction,
            ]}
          >
            {isSubscriptionPending ? (
              <ActivityIndicator size="small" color={colors.text.inverse} />
            ) : isSubscribed ? (
              <Check
                size={coverOverlayActionIconSize}
                color={colors.status.success}
              />
            ) : (
              <Plus
                size={coverOverlayActionIconSize}
                color={colors.text.inverse}
              />
            )}
          </Pressable>
        ) : null}
      </View>
      <View className="p-3">
        <Text className="text-text-primary text-sm font-bold" numberOfLines={1}>
          {item.title}
        </Text>
        <Text className="mt-1 text-text-muted text-xs" numberOfLines={1}>
          {item.author || "Unknown Author"}
        </Text>
        <View className="mt-2 flex-row flex-wrap gap-2">
          <Chip label={getEpisodeLabel(item)} />
          {"explicit" in item && item.explicit === true ? (
            <Chip label="EXPLICIT" />
          ) : null}
        </View>
      </View>
    </TouchableOpacity>
  );
});

export function LibraryFeedCard({
  item,
  onPress,
  onUnsubscribePress,
  width,
}: {
  item: PodcastFeed;
  onPress: () => void;
  onUnsubscribePress?: () => void;
  width: number;
}) {
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const [isOptionsOpen, setIsOptionsOpen] = useState(false);
  const imageUrls = getItemImageUrls(item);
  return (
    <View
      className="mb-3 overflow-hidden rounded-2xl bg-surface-card"
      style={[{ width }, themedStyles.shadowSoft]}
    >
      <View className="relative" style={{ aspectRatio: 1 }}>
        <TouchableOpacity
          accessibilityLabel={`Open podcast ${item.title}`}
          accessibilityRole="button"
          onPress={onPress}
          style={StyleSheet.absoluteFill}
        >
          <PodcastArtworkImage uris={imageUrls} className="h-full w-full" />
        </TouchableOpacity>
        {onUnsubscribePress && isOptionsOpen ? (
          <View
            className="absolute right-2 top-2"
            style={themedStyles.libraryCoverActionMenu}
            testID={`podcast-library-cover-action-menu-${item.id}`}
          >
            <TouchableOpacity
              accessibilityLabel={`Close podcast options for ${item.title}`}
              activeOpacity={0.85}
              onPress={() => setIsOptionsOpen(false)}
              style={themedStyles.libraryCoverActionButton}
              testID={`podcast-library-cover-action-close-${item.id}`}
            >
              <MoreHorizontal
                size={coverOverlayActionIconSize}
                color={colors.text.inverse}
              />
            </TouchableOpacity>
            <TouchableOpacity
              accessibilityLabel={`Unsubscribe from ${item.title}`}
              activeOpacity={0.85}
              onPress={() => {
                setIsOptionsOpen(false);
                onUnsubscribePress();
              }}
              style={themedStyles.libraryCoverActionButton}
              testID={`podcast-library-cover-action-unsubscribe-${item.id}`}
            >
              <Trash2
                size={coverOverlayActionIconSize}
                color={colors.text.inverse}
              />
            </TouchableOpacity>
          </View>
        ) : onUnsubscribePress ? (
          <TouchableOpacity
            accessibilityLabel={`Podcast options for ${item.title}`}
            activeOpacity={0.85}
            className="absolute right-2 top-2"
            onPress={() => setIsOptionsOpen(true)}
            style={themedStyles.libraryCoverActionButton}
            testID={`podcast-library-cover-action-trigger-${item.id}`}
          >
            <MoreHorizontal
              size={coverOverlayActionIconSize}
              color={colors.text.inverse}
            />
          </TouchableOpacity>
        ) : null}
      </View>

      <TouchableOpacity
        accessibilityLabel={`Open podcast details for ${item.title}`}
        accessibilityRole="button"
        className="p-3"
        onPress={onPress}
      >
        <Text className="text-text-primary text-sm font-bold" numberOfLines={1}>
          {item.title}
        </Text>
        <Text className="mt-1 text-text-muted text-xs" numberOfLines={1}>
          {item.author || "Unknown Author"}
        </Text>
        <Chip label={getEpisodeLabel(item)} className="mt-2 self-start" />
      </TouchableOpacity>
    </View>
  );
}
