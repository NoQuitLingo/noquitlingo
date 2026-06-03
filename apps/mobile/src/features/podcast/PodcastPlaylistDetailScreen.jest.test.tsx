import React from "react";
import { render, waitFor } from "@testing-library/react-native";

import PodcastPlaylistDetailScreen from "../../../app/podcast/playlist/[playlistId]";
import { podcastApi } from "@lumoralingo/api";
import { audioService } from "../../services/AudioService";
import { getPlaylistById } from "../../utils/podcastPlaylists";

const mockPush = jest.fn();
const mockBack = jest.fn();
const mockReplace = jest.fn();
const mockUseLocalSearchParams = jest.fn();

jest.mock("expo-router", () => ({
  useLocalSearchParams: () => mockUseLocalSearchParams(),
  useRouter: () => ({
    back: mockBack,
    push: mockPush,
    replace: mockReplace,
  }),
}));

jest.mock("lucide-react-native", () => {
  const Icon = () => null;
  return {
    ArrowDown: Icon,
    ArrowUp: Icon,
    Check: Icon,
    ChevronLeft: Icon,
    Pencil: Icon,
    Play: Icon,
    Trash2: Icon,
  };
});

jest.mock("@lumoralingo/api", () => ({
  podcastApi: {
    getEpisodesBatch: jest.fn(),
  },
}));

jest.mock("../../utils/podcastPlaylists", () => ({
  getPlaylistById: jest.fn(async () => ({
    id: "pl_queue",
    name: "Play Queue",
    isDefault: true,
    items: [{ episodeId: 42 }, { episodeId: 43 }],
  })),
  moveEpisodeInPlaylist: jest.fn(),
  removeEpisodeFromPlaylist: jest.fn(),
  renamePlaylist: jest.fn(),
}));

jest.mock("../../services/AudioService", () => ({
  audioService: {
    playEpisode: jest.fn(),
  },
}));

const currentEpisode = {
  id: 42,
  title: "Current episode",
  audio_url: "https://example.com/current.mp3",
  duration_seconds: 60,
};

const resumeEpisode = {
  id: 43,
  title: "Resume episode",
  audio_url: "https://example.com/resume.mp3",
  duration_seconds: 60,
};

describe("PodcastPlaylistDetailScreen", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUseLocalSearchParams.mockReturnValue({
      playlistId: "pl_queue",
      resume_episode: "43",
    });
    jest.mocked(podcastApi.getEpisodesBatch).mockResolvedValue([
      { episode: currentEpisode, feed: { id: 7, title: "Feed" } },
      { episode: resumeEpisode, feed: { id: 7, title: "Feed" } },
    ] as never);
  });

  it("auto-starts the resume episode from a playlist continue link", async () => {
    render(<PodcastPlaylistDetailScreen />);

    await waitFor(() => {
      expect(audioService.playEpisode).toHaveBeenCalledWith(
        resumeEpisode,
        undefined,
        "normal",
        {
          mode: "playlist",
          playlistId: "pl_queue",
          playlistName: "Play Queue",
          queue: [currentEpisode, resumeEpisode],
        },
      );
    });
    expect(mockPush).toHaveBeenCalledWith({
      pathname: "/podcast/player",
      params: { episodeId: "43" },
    });
  });

  it("shows a loading state before the playlist request resolves", () => {
    jest.mocked(getPlaylistById).mockReturnValueOnce(new Promise(() => {}) as never);

    const view = render(<PodcastPlaylistDetailScreen />);

    expect(view.queryByText("Playlist not found")).toBeNull();
    expect(view.queryByText("This playlist is empty.")).toBeNull();
    expect(view.getByText("Loading playlist...")).toBeTruthy();
  });
});
