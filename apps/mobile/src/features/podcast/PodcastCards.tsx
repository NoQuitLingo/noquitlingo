import { useState } from "react";
import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { type ItunesSearchResult, type PodcastFeed } from "@lumoralingo/api";
import { MoreHorizontal, Trash2 } from "lucide-react-native";

import { Chip } from "../../components/ui";
import { colorTokens } from "../../styles/tokens";
import { surfaceStyles } from "../../styles/surfaces";
import { statusToViewStyle } from "../../styles/status";
import { resolveAssetUrl } from "../../utils/navHelpers";
import {
  coverOverlayActionIconColor,
  coverOverlayActionIconSize,
  coverOverlayActionStyles,
} from "../sources/coverOverlayActionStyles";
import { PodcastArtworkImage } from "./PodcastArtworkImage";
import { resolvePodcastArtworkImageUrls } from "./podcastHomeHelpers";

export type PodcastCardItem = PodcastFeed | ItunesSearchResult;

export const CARD_IMAGE_PLACEHOLDER = "";

const styles = StyleSheet.create({
  shadowSoft: {
    shadowColor: colorTokens.text.primary,
    shadowOpacity: 0.06,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 2,
  },
  elevatedBorder: {
    backgroundColor: colorTokens.surface.raised,
    borderColor: colorTokens.border.default,
  },
  libraryCoverActionButton: {
    ...coverOverlayActionStyles.actionButton,
  },
  libraryCoverActionMenu: {
    ...coverOverlayActionStyles.actionMenu,
    alignItems: "center",
    borderRadius: 999,
    borderWidth: 0,
    gap: 4,
    paddingVertical: 0,
    width: 34,
  },
});

const getItemImageUrls = (item: PodcastCardItem) =>
  resolvePodcastArtworkImageUrls(item, resolveAssetUrl);

const getEpisodeLabel = (item: PodcastCardItem) => {
  const count = item.episode_count;
  if (!count || count <= 0) return "NEW";
  return `${count} EPS`;
};

export function PodcastDiscoveryCard({
  item,
  onPress,
  width,
}: {
  item: PodcastCardItem;
  onPress: () => void;
  width: number;
}) {
  const imageUrls = getItemImageUrls(item);
  const isSubscribed =
    "is_subscribed" in item && typeof item.is_subscribed === "boolean"
      ? item.is_subscribed
      : false;
  const metaLabel =
    item.episode_count && item.episode_count > 0
      ? `${item.episode_count} episodes`
      : "genre" in item && item.genre
        ? item.genre
        : "podcast";

  return (
    <TouchableOpacity
      onPress={onPress}
      className="mb-3 rounded-xl border border-border-default bg-surface-card p-3"
      style={[surfaceStyles.card, { width }]}
    >
      <View className="items-center">
        <PodcastArtworkImage
          uris={imageUrls}
          className="h-20 w-20 rounded-md border border-border-default bg-surface-raised"
          style={styles.elevatedBorder}
        />
      </View>
      <View className="mt-2.5 min-h-[58px]">
        <Text
          className="text-center text-text-primary text-sm font-semibold leading-snug"
          numberOfLines={2}
        >
          {item.title}
        </Text>
        <Text
          className="mt-1 text-center text-text-muted text-xs"
          numberOfLines={1}
        >
          {item.author || "Unknown author"}
        </Text>
        <Text
          className="mt-1 text-center text-text-muted text-[10px] font-mono uppercase"
          numberOfLines={1}
        >
          {metaLabel}
        </Text>
      </View>

      <View
        className="mt-2 rounded-lg border px-2 py-1.5"
        style={isSubscribed ? statusToViewStyle("success") : surfaceStyles.input}
      >
        <Text
          className={`text-center text-[10px] font-bold uppercase ${isSubscribed ? "text-status-success-fg" : "text-text-secondary"}`}
        >
          {isSubscribed ? "Added" : "Preview"}
        </Text>
      </View>
    </TouchableOpacity>
  );
}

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
  const [isOptionsOpen, setIsOptionsOpen] = useState(false);
  const imageUrls = getItemImageUrls(item);
  return (
    <TouchableOpacity
      onPress={onPress}
      className="mb-3 overflow-hidden rounded-2xl bg-surface-card"
      style={[{ width }, styles.shadowSoft]}
    >
      <View className="relative" style={{ aspectRatio: 1 }}>
        <PodcastArtworkImage
          uris={imageUrls}
          className="h-full w-full"
        />
        {onUnsubscribePress && isOptionsOpen ? (
          <View
            className="absolute right-2 top-2"
            style={styles.libraryCoverActionMenu}
            testID={`podcast-library-cover-action-menu-${item.id}`}
          >
            <TouchableOpacity
              activeOpacity={0.85}
              onPress={(event) => {
                event.stopPropagation();
                setIsOptionsOpen(false);
              }}
              accessibilityLabel={`Close podcast options for ${item.title}`}
              style={styles.libraryCoverActionButton}
            >
              <MoreHorizontal
                size={coverOverlayActionIconSize}
                color={coverOverlayActionIconColor}
              />
            </TouchableOpacity>
            <TouchableOpacity
              activeOpacity={0.85}
              onPress={(event) => {
                event.stopPropagation();
                setIsOptionsOpen(false);
                onUnsubscribePress();
              }}
              accessibilityLabel={`Unsubscribe from ${item.title}`}
              style={styles.libraryCoverActionButton}
            >
              <Trash2
                size={coverOverlayActionIconSize}
                color={coverOverlayActionIconColor}
              />
            </TouchableOpacity>
          </View>
        ) : onUnsubscribePress ? (
          <TouchableOpacity
            className="absolute right-2 top-2"
            style={styles.libraryCoverActionButton}
            activeOpacity={0.85}
            onPress={(event) => {
              event.stopPropagation();
              setIsOptionsOpen(true);
            }}
            accessibilityLabel={`Podcast options for ${item.title}`}
          >
            <MoreHorizontal
              size={coverOverlayActionIconSize}
              color={coverOverlayActionIconColor}
            />
          </TouchableOpacity>
        ) : null}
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
}
