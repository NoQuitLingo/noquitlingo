import { describe, expect, it } from "vitest";
import { buildPodcastFavoriteRows } from "./podcastFavoritesRows";

describe("buildPodcastFavoriteRows", () => {
  it("keeps channel headers visible while hiding collapsed channel episodes", () => {
    const groups = [
      {
        feed: { id: 1, title: "B" },
        items: [
          { episode: { id: 3 }, feed: { id: 1, title: "B" } },
          { episode: { id: 1 }, feed: { id: 1, title: "B" } },
        ],
        latestFavoritedAt: Date.parse("2024-03-01T00:00:00Z"),
      },
      {
        feed: { id: 2, title: "A" },
        items: [{ episode: { id: 2 }, feed: { id: 2, title: "A" } }],
        latestFavoritedAt: Date.parse("2024-02-01T00:00:00Z"),
      },
    ];

    const rows = buildPodcastFavoriteRows({
      renderSortMode: "channel-grouped",
      favoritesByTime: [],
      favoritesGroupedByChannel: groups,
      collapsedFeedIds: new Set([1]),
    });

    expect(rows).toEqual([
      { type: "group", feed: { id: 1, title: "B" }, itemCount: 2, isCollapsed: true },
      { type: "group", feed: { id: 2, title: "A" }, itemCount: 1, isCollapsed: false },
      {
        type: "episode",
        item: { episode: { id: 2 }, feed: { id: 2, title: "A" } },
        showFeedTitle: false,
      },
    ]);
  });
});
