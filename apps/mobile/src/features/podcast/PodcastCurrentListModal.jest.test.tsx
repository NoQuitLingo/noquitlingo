import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { podcastApi } from "@lumoralingo/api";

import {
  buildPodcastPlaybackContextFromCurrentList,
  PodcastCurrentListModal,
} from "./PodcastCurrentListModal";

jest.mock("lucide-react-native", () => ({
  ListMusic: "ListMusic",
  X: "X",
}));

jest.mock("../../components/ui/NativeBottomSheet", () => {
  const { View } = jest.requireActual("react-native");
  return {
    NativeBottomSheet: ({ children }: { children: React.ReactNode }) => (
      <View>{children}</View>
    ),
  };
});

jest.mock("@lumoralingo/api", () => ({
  podcastApi: {
    session: {
      getCurrentList: jest.fn(),
    },
  },
}));

const makeItem = (id: number, title: string) => ({
  episode: {
    id,
    guid: `guid-${id}`,
    title,
    audio_url: `https://example.com/${id}.mp3`,
    transcript_status: "none",
    position_seconds: 0,
    is_finished: false,
  },
  feed: {
    id: 10,
    title: "Source feed",
    rss_url: "https://example.com/feed.xml",
  },
});

const currentList = {
  source_type: "playlist",
  source_id: "pl_1",
  source_name: "Road Trip",
  order_mode: "ordered",
  current_episode_id: 2,
  current_episode: makeItem(2, "Current episode"),
  upcoming: [makeItem(3, "Next episode")],
  items: [
    makeItem(1, "Previous episode"),
    makeItem(2, "Current episode"),
    makeItem(3, "Next episode"),
  ],
  is_complete: true,
};

const mockGetCurrentList = jest.mocked(podcastApi.session.getCurrentList);

describe("PodcastCurrentListModal under Jest", () => {
  beforeEach(() => {
    mockGetCurrentList.mockReset();
    mockGetCurrentList.mockResolvedValue(currentList as any);
  });

  it("renders source items before the currently playing episode", async () => {
    render(
      <PodcastCurrentListModal
        visible
        currentEpisodeId={2}
        onClose={jest.fn()}
        onSelectItem={jest.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("Previous episode")).toBeTruthy();
    });
    expect(screen.getByText("Current episode")).toBeTruthy();
    expect(screen.getByText("Next episode")).toBeTruthy();
  });

  it("closes from the native sheet close action", async () => {
    const onClose = jest.fn();
    render(
      <PodcastCurrentListModal
        visible
        currentEpisodeId={2}
        onClose={onClose}
        onSelectItem={jest.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("Current episode")).toBeTruthy();
    });
    fireEvent.press(
      screen.getByRole("button", { name: "Close current podcast list" }),
    );

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("preserves source order when building playback context", () => {
    expect(
      buildPodcastPlaybackContextFromCurrentList({
        ...currentList,
        source_type: "channel",
        source_id: "7",
        source_order: {
          progress_filter: "unfinished",
          query: "focus",
        },
      } as any),
    ).toEqual(
      expect.objectContaining({
        mode: "channel",
        feedId: 7,
        sourceOrder: {
          progress_filter: "unfinished",
          query: "focus",
        },
      }),
    );
  });
});
