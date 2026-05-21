import { Image, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { type ItunesSearchResult, type PodcastFeed } from "@lumoralingo/api";

import { Chip } from "../../components/ui";
import { colorTokens } from "../../styles/tokens";
import { surfaceStyles } from "../../styles/surfaces";
import { statusToViewStyle } from "../../styles/status";
import { resolveAssetUrl } from "../../utils/navHelpers";
import { resolvePodcastArtworkImageUrl } from "./podcastHomeHelpers";

export type PodcastCardItem = PodcastFeed | ItunesSearchResult;

export const CARD_IMAGE_PLACEHOLDER = "https://via.placeholder.com/300";

const styles = StyleSheet.create({
  shadowSoft: {
    shadowColor: colorTokens.text.primary,
    shadowOpacity: 0.06,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 2,
  },
  elevatedBorder: {
    backgroundColor: colorTokens.bg.elevated,
    borderColor: colorTokens.border.default,
  },
});

const getItemImageUrl = (item: PodcastCardItem) => {
  return (
    resolvePodcastArtworkImageUrl(item, resolveAssetUrl) || CARD_IMAGE_PLACEHOLDER
  );
};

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
  const imageUrl = getItemImageUrl(item);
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
      className="mb-3 rounded-xl border border-border-default bg-bg-surface p-3"
      style={[surfaceStyles.card, { width }]}
    >
      <View className="items-center">
        <Image
          source={{ uri: imageUrl || CARD_IMAGE_PLACEHOLDER }}
          className="h-20 w-20 rounded-md border border-border-default bg-bg-elevated"
          style={styles.elevatedBorder}
          resizeMode="cover"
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
          className={`text-center text-[10px] font-bold uppercase ${isSubscribed ? "text-semantic-success" : "text-text-secondary"}`}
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
  width,
}: {
  item: PodcastFeed;
  onPress: () => void;
  width: number;
}) {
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
