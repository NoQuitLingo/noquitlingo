import React from "react";
import { StyleSheet } from "react-native";
import {
  act,
  fireEvent,
  fireEventAsync,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";

import PodcastPlaylistDetailScreen from "../../../app/podcast/playlist/[playlistId]";
import { podcastApi } from "@noquitlingo/api";
import { audioService } from "../../services/AudioService";
import {
  getPlaylistById,
  pruneMissingEpisodesFromPlaylist,
  removeEpisodeFromPlaylist,
  renamePlaylist,
  reorderEpisodeInPlaylist,
} from "../../utils/podcastPlaylists";

const mockEpisodeSource = { source: "network", refreshFailed: false };
jest.mock("./libraryQueries", () => ({
  readMobilePodcastLibraryEpisodes: async (ids: number[]) => ({
    data: await require("@noquitlingo/api").podcastApi.getEpisodesBatch(ids),
    ...mockEpisodeSource,
  }),
}));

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
    Check: Icon,
    ChevronLeft: Icon,
    GripVertical: Icon,
    ListMusic: Icon,
    ListX: Icon,
    Pencil: Icon,
    Play: Icon,
    RefreshCw: Icon,
    X: Icon,
  };
});

jest.mock("react-native-sortables");

jest.mock("@noquitlingo/api", () => ({
  authService: { captureRuntimeGuard: () => () => true },
  podcastApi: {
    getEpisodesBatch: jest.fn(),
  },
}));

jest.mock("../../lib/mobileClientCache", () => {
  const admission = { scope: "account-a", epoch: 1 };
  return {
    getMobileClientCache: () => ({
      getAdmission: () => admission,
      getScope: () => admission.scope,
      subscribe: () => () => undefined,
    }),
  };
});
jest.mock("./resolvePodcastReadAction", () => ({
  resolvePodcastReadAction: async (id: number) =>
    id === 42 ? currentEpisode : resumeEpisode,
}));

jest.mock("../../utils/podcastPlaylists", () => ({
  getPlaylistById: jest.fn(async () => ({
    id: "pl_learning",
    name: "Learning Mix",
    isDefault: false,
    items: [{ episodeId: 42 }, { episodeId: 43 }],
  })),
  pruneMissingEpisodesFromPlaylist: jest.fn(),
  removeEpisodeFromPlaylist: jest.fn(),
  renamePlaylist: jest.fn(),
  reorderEpisodeInPlaylist: jest.fn(),
}));

jest.mock("../../services/AudioService", () => ({
  audioService: {
    playEpisode: jest.fn(),
  },
}));

jest.mock("./PodcastArtworkImage", () => ({
  PodcastArtworkImage: () => null,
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

const playlist = {
  id: "pl_learning",
  name: "Learning Mix",
  isDefault: false,
  items: [{ episodeId: 42 }, { episodeId: 43 }],
};

describe("PodcastPlaylistDetailScreen", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockEpisodeSource.source = "network";
    mockEpisodeSource.refreshFailed = false;
    mockUseLocalSearchParams.mockReturnValue({
      playlistId: "pl_learning",
      resume_episode: "43",
    });
    jest.mocked(podcastApi.getEpisodesBatch).mockResolvedValue([
      { episode: currentEpisode, feed: { id: 7, title: "Feed" } },
      { episode: resumeEpisode, feed: { id: 7, title: "Feed" } },
    ] as never);
    jest.mocked(pruneMissingEpisodesFromPlaylist).mockResolvedValue({
      playlist,
      removedCount: 0,
    } as never);
  });

  it("does not auto-start from a playlist continue link", async () => {
    render(<PodcastPlaylistDetailScreen />);

    await screen.findByText("Current episode", {}, { timeout: 5_000 });
    expect(podcastApi.getEpisodesBatch).toHaveBeenCalledWith([42, 43]);
    expect(audioService.playEpisode).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("displays offline episode metadata without pruning playlist membership", async () => {
    mockEpisodeSource.source = "disk";
    mockEpisodeSource.refreshFailed = true;
    render(<PodcastPlaylistDetailScreen />);
    await screen.findByText("Current episode");
    expect(pruneMissingEpisodesFromPlaylist).not.toHaveBeenCalled();
  });

  it("shows a loading state before the playlist request resolves", () => {
    jest
      .mocked(getPlaylistById)
      .mockReturnValueOnce(new Promise(() => {}) as never);

    const view = render(<PodcastPlaylistDetailScreen />);

    expect(view.queryByText("Playlist not found")).toBeNull();
    expect(view.queryByText("This playlist is empty.")).toBeNull();
    expect(view.getByText("Loading playlist…")).toBeTruthy();
  });

  it("shows safe recovery when the playlist cannot be loaded", async () => {
    jest
      .mocked(getPlaylistById)
      .mockRejectedValueOnce(
        new Error("GET https://private.example/playlist?token=secret failed"),
      )
      .mockResolvedValueOnce(playlist as never);

    render(<PodcastPlaylistDetailScreen />);

    const retry = await screen.findByRole("button", {
      name: "Reload playlist",
    });
    expect(screen.getByText("Couldn't load this playlist.")).toBeTruthy();
    expect(screen.queryByText(/private\.example|secret/)).toBeNull();
    fireEvent.press(retry);

    await screen.findByText("Learning Mix");
    expect(getPlaylistById).toHaveBeenCalledTimes(2);
  });

  it("keeps episode retry busy under the playlist title until the same episodes load", async () => {
    let resolveEpisodes!: (
      episodes: Awaited<ReturnType<typeof podcastApi.getEpisodesBatch>>,
    ) => void;
    jest
      .mocked(podcastApi.getEpisodesBatch)
      .mockRejectedValueOnce(new Error("private episode request failed"))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveEpisodes = resolve;
          }),
      );

    render(<PodcastPlaylistDetailScreen />);

    const retry = await screen.findByRole("button", {
      name: "Reload playlist episodes",
    });
    fireEvent.press(retry);
    expect(screen.getByText("Learning Mix")).toBeTruthy();
    expect(
      screen.getByText("Couldn't load this playlist's episodes."),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Reload playlist episodes" }),
    ).toBeDisabled();
    fireEvent.press(retry);
    expect(
      jest.mocked(podcastApi.getEpisodesBatch).mock.calls.map(([ids]) => ids),
    ).toEqual([
      [42, 43],
      [42, 43],
    ]);

    await act(async () =>
      resolveEpisodes([
        { episode: currentEpisode, feed: { id: 7, title: "Feed" } },
        { episode: resumeEpisode, feed: { id: 7, title: "Feed" } },
      ] as never),
    );
    expect(await screen.findByText("Current episode")).toBeTruthy();
  });

  it("renames the playlist from the detail title", async () => {
    jest.mocked(renamePlaylist).mockResolvedValue({
      ...playlist,
      name: "Focused Learning",
    } as never);

    render(<PodcastPlaylistDetailScreen />);
    await screen.findByText("Learning Mix");

    fireEvent.press(screen.getByLabelText("Rename playlist Learning Mix"));
    fireEvent.changeText(
      screen.getByLabelText("Playlist name for Learning Mix"),
      "Focused Learning",
    );
    fireEvent.press(
      screen.getByLabelText("Confirm rename playlist Learning Mix"),
    );

    await screen.findByText("Focused Learning");
    expect(renamePlaylist).toHaveBeenCalledWith(
      "pl_learning",
      "Focused Learning",
    );
  });

  it("reorders dragged rows in place without reloading playlist data", async () => {
    jest.mocked(reorderEpisodeInPlaylist).mockResolvedValue({
      ...playlist,
      items: [{ episodeId: 43 }, { episodeId: 42 }],
    } as never);

    render(<PodcastPlaylistDetailScreen />);
    await screen.findByText("Current episode");

    fireEvent(screen.getByTestId("sortable-grid"), "dragEnd", {
      data: [
        { episode: resumeEpisode, feed: { id: 7, title: "Feed" } },
        { episode: currentEpisode, feed: { id: 7, title: "Feed" } },
      ],
      fromIndex: 0,
      toIndex: 1,
    });

    await waitFor(() => {
      expect(
        screen
          .getAllByText(/^(Current|Resume) episode$/)
          .map((element) => element.props.children),
      ).toEqual(["Resume episode", "Current episode"]);
    });
    expect(reorderEpisodeInPlaylist).toHaveBeenCalledWith(
      expect.objectContaining({ id: "pl_learning" }),
      42,
      0,
      1,
    );
    expect(getPlaylistById).toHaveBeenCalledTimes(1);
    expect(podcastApi.getEpisodesBatch).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText("Move up Current episode")).toBeNull();
    expect(screen.queryByLabelText("Move down Current episode")).toBeNull();
  });

  it("keeps the drag handle visually stable while reorder persistence is pending", async () => {
    let resolveReorder: (value: typeof playlist) => void = () => undefined;
    jest.mocked(reorderEpisodeInPlaylist).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveReorder = resolve;
      }) as never,
    );

    render(<PodcastPlaylistDetailScreen />);
    await screen.findByText("Current episode");
    const handleBeforeDrop = screen.getByLabelText("Reorder Current episode");
    const opacityBeforeDrop = StyleSheet.flatten(
      handleBeforeDrop.props.style,
    ).opacity;

    fireEvent(screen.getByTestId("sortable-grid"), "dragEnd", {
      data: [
        { episode: resumeEpisode, feed: { id: 7, title: "Feed" } },
        { episode: currentEpisode, feed: { id: 7, title: "Feed" } },
      ],
      fromIndex: 0,
      toIndex: 1,
    });

    await waitFor(() => {
      expect(reorderEpisodeInPlaylist).toHaveBeenCalledTimes(1);
      expect(
        screen.getByLabelText("Reorder Current episode").props
          .accessibilityState.disabled,
      ).toBe(true);
    });
    expect(
      StyleSheet.flatten(
        screen.getByLabelText("Reorder Current episode").props.style,
      ).opacity,
    ).toBe(opacityBeforeDrop);

    resolveReorder({
      ...playlist,
      items: [{ episodeId: 43 }, { episodeId: 42 }],
    });
    await waitFor(() => {
      expect(
        screen.getByLabelText("Reorder Current episode").props
          .accessibilityState.disabled,
      ).toBe(false);
    });
  });

  it("provides reorder handles and removes with an X action", async () => {
    jest.mocked(removeEpisodeFromPlaylist).mockResolvedValue({
      ...playlist,
      items: [{ episodeId: 43 }],
    } as never);

    render(<PodcastPlaylistDetailScreen />);
    await screen.findByText("Current episode");

    const playAction = screen.getByLabelText("Play episode Current episode");
    expect(typeof playAction.props.style).not.toBe("function");
    expect(StyleSheet.flatten(playAction.props.style)).toMatchObject({
      flex: 1,
      flexDirection: "row",
    });

    expect(screen.getByLabelText("Reorder Current episode")).toBeTruthy();
    expect(screen.getByLabelText("Reorder Resume episode")).toBeTruthy();
    expect(screen.queryByText("1")).toBeNull();
    expect(screen.queryByText("2")).toBeNull();

    await fireEventAsync.press(screen.getByLabelText("Remove Current episode"));
    await waitFor(() => {
      expect(screen.queryByText("Current episode")).toBeNull();
    });
    expect(removeEpisodeFromPlaylist).toHaveBeenCalledWith("pl_learning", 42);
    expect(podcastApi.getEpisodesBatch).toHaveBeenCalledTimes(1);
  });
});
