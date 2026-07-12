import React from "react";
import { render, screen, waitFor } from "@testing-library/react-native";

import { podcastApi } from "@lumoralingo/api";
import type { PodcastPlaylist } from "../../utils/podcastPlaylists";
import { PodcastPlaylistList } from "./PodcastPlaylistList";

jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn() }),
}));

jest.mock("lucide-react-native", () => ({
  ListMusic: () => null,
}));

jest.mock("@lumoralingo/api", () => ({
  podcastApi: {
    getEpisodesBatch: jest.fn(),
  },
}));

jest.mock("../../services/AudioService", () => ({
  audioService: { playEpisode: jest.fn() },
}));

jest.mock("../../utils/navHelpers", () => ({
  resolveAssetUrl: (url: string) => url,
}));

jest.mock("./PodcastPlaylistRailRow", () => ({
  PodcastPlaylistRailRow: (props: {
    coverImageUrls?: string[];
    playlist: PodcastPlaylist;
  }) => {
    const ReactRuntime = require("react");
    const { Text } = require("react-native");
    return ReactRuntime.createElement(
      Text,
      { testID: `covers-${props.playlist.id}` },
      (props.coverImageUrls ?? []).join(","),
    );
  },
}));

const playlist: PodcastPlaylist = {
  id: "pl_focus",
  name: "Focus",
  createdAt: "2026-07-01T00:00:00Z",
  updatedAt: "2026-07-01T00:00:00Z",
  items: [{ episodeId: 42, addedAt: "2026-07-01T00:00:00Z" }],
};

describe("PodcastPlaylistList", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("keeps loaded covers while an equivalent playlist refresh settles", async () => {
    jest
      .mocked(podcastApi.getEpisodesBatch)
      .mockResolvedValueOnce([
        {
          episode: { id: 42, image_url: "https://media.test/cover.jpg" },
          feed: { id: 7, title: "Feed" },
        },
      ] as never)
      .mockReturnValueOnce(new Promise(() => {}) as never);

    const view = render(<PodcastPlaylistList playlists={[playlist]} />);
    await waitFor(() => {
      expect(screen.getByTestId("covers-pl_focus").props.children).toBe(
        "https://media.test/cover.jpg",
      );
    });

    view.rerender(
      <PodcastPlaylistList
        playlists={[{ ...playlist, items: [...playlist.items] }]}
      />,
    );

    expect(screen.getByTestId("covers-pl_focus").props.children).toBe(
      "https://media.test/cover.jpg",
    );
    expect(podcastApi.getEpisodesBatch).toHaveBeenCalledTimes(1);
    view.unmount();
  });
});
