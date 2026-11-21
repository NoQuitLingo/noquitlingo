import React from "react";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native";
import { FlatList } from "react-native";
import { podcastApi } from "@lumoralingo/api";

import {
  buildPodcastPlaybackContextFromCurrentList,
  playPodcastCurrentListItem,
  PodcastCurrentListModal,
} from "./PodcastCurrentListModal";

jest.mock("lucide-react-native", () => ({
  Headphones: "Headphones",
  ListMusic: "ListMusic",
  RefreshCw: "RefreshCw",
  X: "X",
}));

jest.mock("../../components/CachedCoverImage", () => ({
  CachedCoverImage: require("expo-image").Image,
}));

jest.mock("../../lib/platform-init", () => ({
  getApiBaseUrl: () => "https://api.test",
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
  ...jest.requireActual("@lumoralingo/api"),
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

  it("keeps large source lists available without mounting every episode", async () => {
    const items = Array.from({ length: 200 }, (_, index) =>
      makeItem(index + 1, `Episode ${index + 1}`),
    );
    mockGetCurrentList.mockResolvedValue({ ...currentList, items } as any);
    const view = render(
      <PodcastCurrentListModal
        visible
        currentEpisodeId={2}
        onClose={jest.fn()}
        onSelectItem={jest.fn()}
      />,
    );
    await screen.findByText("Episode 1");
    expect(screen.queryByText("Episode 200")).toBeNull();
    const list = view.UNSAFE_getByType(FlatList);
    expect(list.props.data).toHaveLength(200);
    expect(list.props.initialNumToRender).toBeLessThanOrEqual(10);
    expect(list.props.maxToRenderPerBatch).toBeLessThanOrEqual(4);
  });

  it("updates the current selection without rereading unchanged rows", async () => {
    const readTitle = jest.fn(() => "Unchanged episode");
    const item = makeItem(3, "Unchanged episode");
    Object.defineProperty(item.episode, "title", { get: readTitle });
    mockGetCurrentList.mockResolvedValue({
      ...currentList,
      items: [...currentList.items.slice(0, 2), item],
    } as any);
    const props = {
      visible: true,
      onClose: jest.fn(),
      onSelectItem: jest.fn(),
    };
    const view = render(
      <PodcastCurrentListModal {...props} currentEpisodeId={2} />,
    );
    await screen.findByText("Unchanged episode");
    readTitle.mockClear();
    view.rerender(<PodcastCurrentListModal {...props} currentEpisodeId={1} />);
    expect(readTitle).not.toHaveBeenCalled();
    expect(
      within(screen.getByRole("button", { selected: true })).getByText(
        "Previous episode",
      ),
    ).toBeTruthy();

    const onSelectItem = jest.fn();
    view.rerender(
      <PodcastCurrentListModal
        {...props}
        currentEpisodeId={1}
        onSelectItem={onSelectItem}
      />,
    );
    fireEvent.press(screen.getByText("Unchanged episode"));
    await waitFor(() =>
      expect(onSelectItem).toHaveBeenCalledWith(
        item,
        expect.objectContaining({ items: expect.any(Array) }),
      ),
    );
    expect(props.onSelectItem).not.toHaveBeenCalled();
  });

  it("retains loading and safe retry feedback", async () => {
    mockGetCurrentList.mockRejectedValueOnce(
      new Error("private provider detail"),
    );
    render(
      <PodcastCurrentListModal
        visible
        onClose={jest.fn()}
        onSelectItem={jest.fn()}
      />,
    );
    expect(screen.getByRole("progressbar")).toBeTruthy();
    await screen.findByText("Couldn't load the current podcast list.");
    expect(screen.queryByText("private provider detail")).toBeNull();
    expect(screen.queryByText(/^try again$/i)).toBeNull();
    fireEvent.press(
      screen.getByRole("button", { name: "Reload current podcast list" }),
    );
    await screen.findByText("Current episode");
    expect(mockGetCurrentList).toHaveBeenCalledTimes(2);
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

  it("closes immediately without waiting for audio startup", async () => {
    const onClose = jest.fn();
    const onSelectItem = jest.fn(() => new Promise<void>(() => undefined));
    render(
      <PodcastCurrentListModal
        visible
        currentEpisodeId={2}
        onClose={onClose}
        onSelectItem={onSelectItem}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("Next episode")).toBeTruthy();
    });
    fireEvent.press(screen.getByText("Next episode"));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSelectItem).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(onSelectItem).toHaveBeenCalledWith(
        currentList.items[2],
        currentList,
      );
    });
    expect(onClose.mock.invocationCallOrder[0]).toBeLessThan(
      onSelectItem.mock.invocationCallOrder[0],
    );
  });

  it("lets selected list items restore their saved progress", async () => {
    const playEpisode = jest.fn().mockResolvedValue(undefined);
    const selectedItem = {
      ...currentList.items[2],
      episode: {
        ...currentList.items[2].episode,
        position_seconds: 37.5,
      },
    };

    await playPodcastCurrentListItem(
      { playEpisode },
      selectedItem as any,
      currentList as any,
    );

    expect(playEpisode).toHaveBeenCalledWith(
      selectedItem.episode,
      undefined,
      "normal",
      expect.objectContaining({
        mode: "playlist",
        playlistId: "pl_1",
      }),
    );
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
