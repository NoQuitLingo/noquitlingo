import { describe, expect, it } from "vitest";
import { getCurrentPodcastListItems } from "./playerBarCurrentList";

describe("getCurrentPodcastListItems", () => {
  it("keeps episodes before the current one visible", () => {
    const item = (id: number, title: string) => ({
      episode: { id, title, audio_url: `blob:${id}` },
      feed: { id: 10, title: "Feed" },
    });
    const items = getCurrentPodcastListItems({
      source_type: "playlist",
      source_id: "pl_1",
      source_name: "Road Trip",
      order_mode: "ordered",
      current_episode_id: 2,
      current_episode: item(2, "Current"),
      upcoming: [item(3, "Next")],
      items: [item(1, "Previous"), item(2, "Current"), item(3, "Next")],
      is_complete: true,
    });
    expect(items.map((entry) => entry.episode.id)).toEqual([1, 2, 3]);
  });
});
