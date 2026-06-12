export type PodcastFavoriteSortMode = "favorite-time" | "channel-grouped";

export type PodcastFavoriteChannelGroup<TItem, TFeed extends { id: number }> = {
  feed: TFeed;
  items: TItem[];
  latestFavoritedAt: number;
};

export type PodcastFavoriteListRow<TItem, TFeed extends { id: number }> =
  | { type: "episode"; item: TItem; showFeedTitle: boolean }
  | {
      type: "group";
      feed: TFeed;
      itemCount: number;
      isCollapsed: boolean;
    };

export function buildPodcastFavoriteRows<
  TItem,
  TFeed extends { id: number },
>({
  renderSortMode,
  favoritesByTime,
  favoritesGroupedByChannel,
  collapsedFeedIds,
}: {
  renderSortMode: PodcastFavoriteSortMode;
  favoritesByTime: TItem[];
  favoritesGroupedByChannel: PodcastFavoriteChannelGroup<TItem, TFeed>[];
  collapsedFeedIds: ReadonlySet<number>;
}): PodcastFavoriteListRow<TItem, TFeed>[] {
  if (renderSortMode === "favorite-time") {
    return favoritesByTime.map((item) => ({
      type: "episode",
      item,
      showFeedTitle: true,
    }));
  }

  return favoritesGroupedByChannel.flatMap((group) => {
    const isCollapsed = collapsedFeedIds.has(group.feed.id);
    const groupRow = {
      type: "group" as const,
      feed: group.feed,
      itemCount: group.items.length,
      isCollapsed,
    };

    if (isCollapsed) {
      return [groupRow];
    }

    return [
      groupRow,
      ...group.items.map((item) => ({
        type: "episode" as const,
        item,
        showFeedTitle: false,
      })),
    ];
  });
}
