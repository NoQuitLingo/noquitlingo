import { useMemo, useState } from "react";
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { useRouter } from "expo-router";
import { apiGet, podcastApi, type ItunesSearchResult } from "@lumoralingo/api";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Check, Loader2, Plus, Search } from "lucide-react-native";

import { PodcastArtworkImage } from "../podcast/PodcastArtworkImage";
import { colorTokens, rgbaToken } from "../../styles/tokens";
import {
  coverOverlayActionIconColor,
  coverOverlayActionIconSize,
  coverOverlayActionStyles,
} from "./coverOverlayActionStyles";

type PodcastCategory = {
  id: string;
  name: string;
};

type PodcastSearchItem = ItunesSearchResult & {
  genre?: string;
  episode_count?: number;
};

type PodcastSourceLibraryPanelProps = {
  sourceTitle: string;
  sourceSummary?: string | null;
  activeRssUrl?: string | null;
  activeAuthor?: string | null;
  activeCategory?: string | null;
  onNotify: (message: string) => void;
  onUnsubscribe?: () => void;
  unsubscribing?: boolean;
};

const styles = StyleSheet.create({
  shell: {
    borderRadius: 24,
    borderWidth: 1,
    borderColor: colorTokens.border.subtle,
    backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.97),
  },
  searchInputShell: {
    backgroundColor: rgbaToken(colorTokens.surface.canvasRgb, 0.96),
    borderRadius: 16,
    borderColor: colorTokens.border.default,
    borderWidth: 1,
  },
  subtleBadge: {
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colorTokens.border.default,
    backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.9),
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  categoryChipActive: {
    borderColor: colorTokens.action.primaryBg,
    backgroundColor: colorTokens.action.primaryBg,
  },
  categoryChipInactive: {
    borderColor: colorTokens.border.default,
    backgroundColor: colorTokens.surface.card,
  },
  actionPrimary: {
    borderRadius: 999,
    backgroundColor: colorTokens.text.primary,
    borderColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.35),
    borderWidth: 1,
  },
  actionSecondary: {
    borderRadius: 999,
    borderColor: colorTokens.border.default,
    backgroundColor: colorTokens.surface.raised,
    borderWidth: 1,
  },
  resultCard: {
    width: "48.2%",
    borderRadius: 20,
    borderWidth: 1,
    borderColor: colorTokens.border.subtle,
    backgroundColor: rgbaToken(colorTokens.surface.raisedRgb, 0.98),
    padding: 12,
    marginBottom: 12,
  },
  resultImage: {
    width: 84,
    height: 84,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colorTokens.border.default,
  },
  resultImageShell: {
    height: 84,
    position: "relative",
    width: 84,
  },
  resultCoverActionButton: {
    ...coverOverlayActionStyles.actionButton,
    position: "absolute",
    right: 8,
    top: 8,
    zIndex: 5,
  },
  emptyCard: {
    borderRadius: 24,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: colorTokens.border.default,
    backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.84),
  },
});

const getErrorMessage = (error: unknown) =>
  error instanceof Error ? error.message : "Unknown error";

async function getCategories() {
  return apiGet("/api/podcast/categories") as Promise<PodcastCategory[]>;
}

async function searchPodcasts(query: string, category?: string | null) {
  const params = new URLSearchParams({ q: query, limit: "20" });
  if (category) {
    params.set("category", category);
  }
  return apiGet(`/api/podcast/search?${params.toString()}`) as Promise<
    PodcastSearchItem[]
  >;
}

async function getTrending(category?: string | null) {
  const params = new URLSearchParams({ limit: "12" });
  if (category) {
    params.set("category", category);
  }
  return apiGet(`/api/podcast/trending?${params.toString()}`) as Promise<
    PodcastSearchItem[]
  >;
}

export default function PodcastSourceLibraryPanel({
  sourceTitle,
  sourceSummary,
  activeRssUrl,
  activeAuthor,
  activeCategory,
  onNotify,
  onUnsubscribe,
  unsubscribing = false,
}: PodcastSourceLibraryPanelProps) {
  const router = useRouter();
  const [queryInput, setQueryInput] = useState("");
  const [query, setQuery] = useState("");
  const [selectedCategory, setSelectedCategory] =
    useState<PodcastCategory | null>(null);
  const [subscribedIds, setSubscribedIds] = useState<Record<number, boolean>>(
    {},
  );

  const categoriesQuery = useQuery({
    queryKey: ["mobile-sources", "podcast-categories"],
    queryFn: getCategories,
  });

  const discoveryQuery = useQuery({
    queryKey: [
      "mobile-sources",
      "podcast-discovery",
      query.trim(),
      selectedCategory?.id ?? "all",
    ],
    queryFn: () => {
      const trimmed = query.trim();
      return trimmed
        ? searchPodcasts(trimmed, selectedCategory?.id)
        : getTrending(selectedCategory?.id);
    },
  });

  const subscribeMutation = useMutation({
    mutationFn: (rssUrl: string) => podcastApi.subscribe(rssUrl),
    onSuccess: (_result, rssUrl) => {
      const matched = discoveryQuery.data?.find(
        (item) => item.rss_url === rssUrl,
      );
      const id = matched?.itunes_id;
      if (typeof id === "number") {
        setSubscribedIds((prev) => ({ ...prev, [id]: true }));
      }
      onNotify(`Subscribed to ${matched?.title || "podcast"}.`);
    },
    onError: (error) => {
      onNotify(`Subscribe failed: ${getErrorMessage(error)}`);
    },
  });

  const displayList = discoveryQuery.data ?? [];
  const isTrendingMode = query.trim().length === 0;
  const activeMeta = useMemo(
    () => [activeAuthor, activeCategory].filter(Boolean) as string[],
    [activeAuthor, activeCategory],
  );

  return (
    <View style={styles.shell} className="mb-4 p-4">
      <Text className="text-[11px] font-semibold uppercase tracking-[1px] text-text-muted">
        Podcast Source
      </Text>
      <Text className="mt-2 text-2xl font-serif font-bold text-text-primary">
        {sourceTitle}
      </Text>
      {sourceSummary ? (
        <Text className="mt-2 text-sm leading-6 text-text-muted">
          {sourceSummary}
        </Text>
      ) : null}

      {activeMeta.length > 0 ? (
        <View className="mt-3 flex-row flex-wrap gap-2">
          {activeMeta.map((value) => (
            <View key={value} style={styles.subtleBadge}>
              <Text className="text-[10px] font-semibold uppercase text-text-secondary">
                {value}
              </Text>
            </View>
          ))}
        </View>
      ) : null}

      <View className="mt-4 flex-row flex-wrap gap-2">
        {activeRssUrl ? (
          <TouchableOpacity
            className="rounded-full px-3 py-2"
            style={styles.actionPrimary}
            onPress={() =>
              router.push(
                `/podcast/preview?rss_url=${encodeURIComponent(activeRssUrl)}` as never,
              )
            }
          >
            <Text className="text-text-inverse text-xs font-semibold uppercase">
              Open Channel Preview
            </Text>
          </TouchableOpacity>
        ) : null}
        <TouchableOpacity
          className="rounded-full px-3 py-2"
          style={styles.actionSecondary}
          onPress={() => router.push("/podcast?tab=library" as never)}
        >
          <Text className="text-text-secondary text-xs font-semibold uppercase">
            Open Podcast Library
          </Text>
        </TouchableOpacity>
        {onUnsubscribe ? (
          <TouchableOpacity
            className="rounded-full px-3 py-2"
            style={styles.actionSecondary}
            onPress={onUnsubscribe}
            disabled={unsubscribing}
          >
            <Text className="text-text-secondary text-xs font-semibold uppercase">
              {unsubscribing ? "Unsubscribing..." : "Unsubscribe Source"}
            </Text>
          </TouchableOpacity>
        ) : null}
      </View>

      <View className="mt-5 flex-row gap-2">
        <View
          className="flex-1 flex-row items-center px-3 h-11"
          style={styles.searchInputShell}
        >
          <Search size={16} color={colorTokens.text.muted} />
          <TextInput
            className="flex-1 ml-2 text-text-primary h-10"
            placeholder="Search podcasts..."
            placeholderTextColor={colorTokens.text.muted}
            value={queryInput}
            onChangeText={setQueryInput}
            onSubmitEditing={() => setQuery(queryInput.trim())}
            returnKeyType="search"
          />
        </View>
        <TouchableOpacity
          className="rounded-xl px-4 items-center justify-center"
          style={styles.actionPrimary}
          onPress={() => setQuery(queryInput.trim())}
        >
          <Text className="text-text-inverse text-xs font-semibold">
            Search
          </Text>
        </TouchableOpacity>
      </View>

      {categoriesQuery.data && categoriesQuery.data.length > 0 ? (
        <View className="mt-3 flex-row flex-wrap gap-2">
          <TouchableOpacity
            className="px-3 py-1.5 rounded-full border"
            style={
              selectedCategory
                ? styles.categoryChipInactive
                : styles.categoryChipActive
            }
            onPress={() => setSelectedCategory(null)}
          >
            <Text
              className={`text-[11px] font-semibold ${selectedCategory ? "text-text-secondary" : "text-text-inverse"}`}
            >
              All
            </Text>
          </TouchableOpacity>
          {categoriesQuery.data.map((category) => {
            const active = selectedCategory?.id === category.id;
            return (
              <TouchableOpacity
                key={category.id}
                className="px-3 py-1.5 rounded-full border"
                style={
                  active
                    ? styles.categoryChipActive
                    : styles.categoryChipInactive
                }
                onPress={() => setSelectedCategory(category)}
              >
                <Text
                  className={`text-[11px] font-semibold ${active ? "text-text-inverse" : "text-text-secondary"}`}
                >
                  {category.name}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      ) : null}

      <View className="mt-5">
        <Text className="text-lg font-semibold text-text-primary">
          {isTrendingMode
            ? selectedCategory
              ? `Trending in ${selectedCategory.name}`
              : "Trending Podcasts"
            : "Search Results"}
        </Text>

        {discoveryQuery.isLoading ? (
          <View className="items-center justify-center py-10">
            <ActivityIndicator size="small" color={colorTokens.text.primary} />
            <Text className="mt-3 text-sm text-text-muted">
              Searching podcast channels...
            </Text>
          </View>
        ) : displayList.length > 0 ? (
          <View className="mt-4 flex-row flex-wrap justify-between">
            {displayList.map((podcast) => {
              const subscribed =
                podcast.is_subscribed ||
                (typeof podcast.itunes_id === "number" &&
                  subscribedIds[podcast.itunes_id]);
              const isSubscribing =
                subscribeMutation.isPending &&
                subscribeMutation.variables === podcast.rss_url;

              return (
                <TouchableOpacity
                  key={
                    podcast.itunes_id ?? `${podcast.title}-${podcast.rss_url}`
                  }
                  style={styles.resultCard}
                  activeOpacity={0.92}
                  onPress={() => {
                    if (!podcast.rss_url) {
                      onNotify("Cannot preview this podcast (missing RSS).");
                      return;
                    }
                    router.push(
                      `/podcast/preview?rss_url=${encodeURIComponent(podcast.rss_url)}` as never,
                    );
                  }}
                >
                  <View className="items-center">
                    <View style={styles.resultImageShell}>
                    <PodcastArtworkImage
                      uri={podcast.artwork_url}
                      style={styles.resultImage}
                    />
                    <TouchableOpacity
                      accessibilityLabel={`${subscribed ? "Added" : "Add"} ${podcast.title}`}
                      accessibilityRole="button"
                      activeOpacity={0.85}
                      style={[
                        styles.resultCoverActionButton,
                        subscribed
                          ? coverOverlayActionStyles.actionButtonCompleted
                          : isSubscribing
                            ? coverOverlayActionStyles.actionButtonBusy
                            : undefined,
                      ]}
                      disabled={!podcast.rss_url || subscribed || isSubscribing}
                      onPress={() => {
                        if (!podcast.rss_url || subscribed || isSubscribing) {
                          return;
                        }
                        subscribeMutation.mutate(podcast.rss_url);
                      }}
                    >
                      {isSubscribing ? (
                        <Loader2
                          size={coverOverlayActionIconSize}
                          color={colorTokens.action.infoBg}
                        />
                      ) : subscribed ? (
                        <Check
                          size={coverOverlayActionIconSize}
                          color={colorTokens.status.success}
                        />
                      ) : (
                        <Plus
                          size={coverOverlayActionIconSize}
                          color={coverOverlayActionIconColor}
                        />
                      )}
                    </TouchableOpacity>
                    </View>
                  </View>
                  <View className="mt-3 flex-1">
                    <Text
                      className="text-sm font-semibold text-center text-text-primary"
                      numberOfLines={2}
                    >
                      {podcast.title}
                    </Text>
                    <Text
                      className="mt-1 text-xs text-center text-text-muted"
                      numberOfLines={1}
                    >
                      {podcast.author || "Unknown author"}
                    </Text>
                    <Text className="mt-1 text-[10px] text-center uppercase tracking-wide text-text-muted">
                      {podcast.episode_count && podcast.episode_count > 0
                        ? `${podcast.episode_count} episodes`
                        : podcast.genre || "podcast"}
                    </Text>
                  </View>
                </TouchableOpacity>
              );
            })}
          </View>
        ) : (
          <View style={styles.emptyCard} className="mt-4 px-4 py-5">
            <Text className="text-sm text-text-muted">
              {query.trim()
                ? `No results found for \"${query.trim()}\".`
                : "No channels found."}
            </Text>
          </View>
        )}
      </View>
    </View>
  );
}
