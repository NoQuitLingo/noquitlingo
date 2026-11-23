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
import type { I18nRuntime, LocaleFormatter } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { Check, MoreHorizontal, Plus, Trash2 } from "lucide-react-native";

import { Chip } from "../../components/ui";
import { useEventCallback } from "../../hooks/useEventCallback";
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

const getEpisodeCountLabel = (
  item: PodcastCardItem,
  t: I18nRuntime["t"],
  formatter: LocaleFormatter,
) => {
  const count = item.episode_count;
  if (!count || count <= 0) return null;
  return t("podcast:counts.episodeShort", {
    formattedCount: formatter.formatNumber(count),
  });
};

export function PodcastDiscoverySubscribeAction({
  title,
  subscribed,
  pending,
  disabled,
  onPress,
  className,
}: {
  title: string;
  subscribed: boolean;
  pending: boolean;
  disabled: boolean;
  onPress: () => void;
  className?: string;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const unavailable = subscribed || disabled || pending;

  return (
    <Pressable
      onPress={(event) => {
        event.stopPropagation();
        onPress();
      }}
      disabled={unavailable}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityLabel={t(
        subscribed
          ? "podcast:actions.subscribedTo"
          : "podcast:actions.subscribeTo",
        { title },
      )}
      accessibilityState={{ busy: pending, disabled: unavailable }}
      className={className}
      style={[
        themedStyles.discoveryCoverActionButton,
        subscribed && themedStyles.discoveryCoverActionCompleted,
        (disabled || pending) && themedStyles.disabledAction,
      ]}
    >
      {pending ? (
        <ActivityIndicator size="small" color={colors.text.inverse} />
      ) : subscribed ? (
        <Check
          size={coverOverlayActionIconSize}
          color={colors.status.success}
        />
      ) : (
        <Plus size={coverOverlayActionIconSize} color={colors.text.inverse} />
      )}
    </Pressable>
  );
}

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
  const themedStyles = useThemedStyles(styles);
  const { formatter, t } = useI18n();
  const imageUrls = getItemImageUrls(item);
  const episodeCountLabel = getEpisodeCountLabel(item, t, formatter);
  const isExplicit = "explicit" in item && item.explicit === true;
  const itemIsSubscribed =
    "is_subscribed" in item && typeof item.is_subscribed === "boolean"
      ? item.is_subscribed
      : false;
  const isSubscribed = isSubscribedOverride ?? itemIsSubscribed;
  const canSubscribe = Boolean(item.rss_url?.trim() && onSubscribePress);
  const handlePress = useCallback(() => {
    onPress(item);
  }, [item, onPress]);
  const handleSubscribePress = useCallback(() => {
    onSubscribePress?.(item);
  }, [item, onSubscribePress]);

  return (
    <TouchableOpacity
      onPress={handlePress}
      className="mb-3 overflow-hidden rounded-2xl bg-surface-card"
      style={[{ width }, themedStyles.shadowSoft]}
    >
      <View className="relative" style={{ aspectRatio: 1 }}>
        <PodcastArtworkImage
          uris={imageUrls}
          className="h-full w-full"
          revealOnDisplay
        />
        {canSubscribe || isSubscribed ? (
          <PodcastDiscoverySubscribeAction
            title={item.title}
            subscribed={isSubscribed}
            pending={isSubscriptionPending}
            disabled={isSubscriptionDisabled}
            onPress={handleSubscribePress}
            className="absolute right-2 top-2"
          />
        ) : null}
      </View>
      <View className="p-3">
        <Text className="text-text-primary text-sm font-bold" numberOfLines={1}>
          {item.title}
        </Text>
        <Text className="mt-1 text-text-muted text-xs" numberOfLines={1}>
          {item.author || t("podcast:labels.unknownAuthor")}
        </Text>
        {episodeCountLabel || isExplicit ? (
          <View className="mt-2 flex-row flex-wrap gap-2">
            {episodeCountLabel ? <Chip label={episodeCountLabel} /> : null}
            {isExplicit ? <Chip label={t("podcast:labels.explicit")} /> : null}
          </View>
        ) : null}
      </View>
    </TouchableOpacity>
  );
});

type LibraryFeedCardProps = {
  item: PodcastFeed;
  onPress: () => void;
  onUnsubscribePress?: () => void;
  width: number;
};

export function LibraryFeedCard(props: LibraryFeedCardProps) {
  const onPress = useEventCallback(props.onPress);
  const onUnsubscribe = useEventCallback(() => props.onUnsubscribePress?.());
  // Rail restoration and subscription refresh can replace the list's callbacks
  // without changing this card. Keep its artwork/body out of those updates while
  // dispatching actions through the latest committed handlers.
  return (
    <LibraryFeedCardBody
      {...props}
      onPress={onPress}
      onUnsubscribePress={props.onUnsubscribePress && onUnsubscribe}
    />
  );
}

const LibraryFeedCardBody = memo(function LibraryFeedCardBody({
  item,
  onPress,
  onUnsubscribePress,
  width,
}: LibraryFeedCardProps) {
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const { formatter, t } = useI18n();
  const [isOptionsOpen, setIsOptionsOpen] = useState(false);
  const imageUrls = getItemImageUrls(item);
  return (
    <View
      className="mb-3 overflow-hidden rounded-2xl bg-surface-card"
      style={[{ width }, themedStyles.shadowSoft]}
    >
      <View className="relative" style={{ aspectRatio: 1 }}>
        <TouchableOpacity
          accessibilityLabel={t("podcast:actions.openPodcast", {
            title: item.title,
          })}
          accessibilityRole="button"
          onPress={onPress}
          style={StyleSheet.absoluteFill}
        >
          <PodcastArtworkImage
            uris={imageUrls}
            className="h-full w-full"
            revealOnDisplay
          />
        </TouchableOpacity>
        {onUnsubscribePress && isOptionsOpen ? (
          <View
            className="absolute right-2 top-2"
            style={themedStyles.libraryCoverActionMenu}
            testID={`podcast-library-cover-action-menu-${item.id}`}
          >
            <TouchableOpacity
              accessibilityLabel={t("podcast:actions.closePodcastOptions", {
                title: item.title,
              })}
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
              accessibilityLabel={t("podcast:actions.unsubscribeFrom", {
                title: item.title,
              })}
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
            accessibilityLabel={t("podcast:actions.openPodcastOptions", {
              title: item.title,
            })}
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
        accessibilityLabel={t("podcast:actions.openPodcastDetails", {
          title: item.title,
        })}
        accessibilityRole="button"
        className="p-3"
        onPress={onPress}
      >
        <Text className="text-text-primary text-sm font-bold" numberOfLines={1}>
          {item.title}
        </Text>
        <Text className="mt-1 text-text-muted text-xs" numberOfLines={1}>
          {item.author || t("podcast:labels.unknownAuthor")}
        </Text>
        <Chip
          label={
            getEpisodeCountLabel(item, t, formatter) ?? t("podcast:labels.new")
          }
          className="mt-2 self-start"
        />
      </TouchableOpacity>
    </View>
  );
});
