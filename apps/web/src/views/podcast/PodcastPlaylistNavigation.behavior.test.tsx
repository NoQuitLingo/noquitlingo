import type { ReactNode } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
} from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  addToast: vi.fn(),
  createPlaylist: vi.fn(),
  deletePlaylist: vi.fn(),
  getEpisodesBatch: vi.fn(),
  getPlaylistById: vi.fn(),
  getPlaylists: vi.fn(),
  playEpisode: vi.fn(),
  pruneMissingEpisodesFromPlaylist: vi.fn(),
  removeEpisodeFromPlaylist: vi.fn(),
  renamePlaylist: vi.fn(),
  reorderEpisodeInPlaylist: vi.fn(),
}));

vi.mock("../../components/podcast/PodcastLayout", () => ({
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

vi.mock("../../components/podcast/PodcastPlaylistRailRow", () => ({
  default: ({
    onOpenPlaylist,
    playlist,
  }: {
    onOpenPlaylist: (playlist: typeof learningPlaylist) => void;
    playlist: typeof learningPlaylist;
  }) => (
    <button type="button" onClick={() => onOpenPlaylist(playlist)}>
      Open {playlist.name}
    </button>
  ),
}));

vi.mock("../../components/podcast/PodcastCoverPlayButton", () => ({
  default: () => <button type="button">Play episode</button>,
}));

vi.mock("../../components/ui", () => ({
  useToast: () => ({ addToast: mocks.addToast }),
  Dialog: ({ children, isOpen }: { children: ReactNode; isOpen?: boolean }) =>
    isOpen ? <div>{children}</div> : null,
  DialogButton: ({ children }: { children: ReactNode }) => (
    <button>{children}</button>
  ),
  Input: (props: Record<string, unknown>) => <input {...props} />,
}));

vi.mock("../../context/DesktopRuntimeContext", () => ({
  useOptionalDesktopRuntime: () => null,
}));

vi.mock("../../context/PodcastContext", () => ({
  usePodcast: () => ({
    currentEpisode: null,
    isPlaying: false,
    playEpisode: mocks.playEpisode,
  }),
}));

vi.mock("../../api/podcast", () => ({
  getEpisodesBatch: mocks.getEpisodesBatch,
}));

vi.mock("../../utils/desktopBridge", () => ({
  isDesktopRuntime: () => false,
}));

vi.mock("../../utils/podcastLocalAdapter", () => ({
  getLocalPodcastEpisodesBatch: vi.fn(),
}));

vi.mock("../../utils/podcastPlaylists", () => ({
  createPlaylist: mocks.createPlaylist,
  deletePlaylist: mocks.deletePlaylist,
  getPlaylistById: mocks.getPlaylistById,
  getPlaylists: mocks.getPlaylists,
  pruneMissingEpisodesFromPlaylist: mocks.pruneMissingEpisodesFromPlaylist,
  removeEpisodeFromPlaylist: mocks.removeEpisodeFromPlaylist,
  renamePlaylist: mocks.renamePlaylist,
  reorderEpisodeInPlaylist: mocks.reorderEpisodeInPlaylist,
}));

vi.mock("../../utils/podcastPlaylistCovers", () => ({
  buildPodcastPlaylistCoverMap: () => ({}),
  getPodcastPlaylistCoverEpisodeIds: () => [],
}));

vi.mock("../../utils/coverResource", () => ({
  resolveListCoverImageUrl: () => undefined,
}));

import PodcastPlaylistDetailView from "./PodcastPlaylistDetailView";
import PodcastPlaylistsView from "./PodcastPlaylistsView";

const learningPlaylist = {
  id: "pl_learning",
  name: "Learning Mix",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  isDefault: false,
  items: [
    { episodeId: 42, addedAt: "2026-01-01T00:00:00Z" },
  ],
};

const episodeBatch = [
  {
    episode: {
      id: 42,
      title: "Current episode",
      audio_url: "https://example.com/current.mp3",
    },
    feed: { id: 7, title: "Feed" },
  },
];

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function LocationProbe() {
  const location = useLocation();
  return <output aria-label="current location">{location.pathname}</output>;
}

describe("podcast playlist navigation", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.pruneMissingEpisodesFromPlaylist.mockResolvedValue({
      playlist: learningPlaylist,
      removedCount: 0,
    });
  });

  it("does not flash a loading label while entering a playlist or returning", async () => {
    const playlistLoad = deferred<typeof learningPlaylist | null>();
    const episodeLoad = deferred<typeof episodeBatch>();
    const returnListLoad = deferred<(typeof learningPlaylist)[]>();

    mocks.getPlaylists
      .mockResolvedValueOnce([learningPlaylist])
      .mockReturnValueOnce(returnListLoad.promise);
    mocks.getPlaylistById.mockReturnValueOnce(playlistLoad.promise);
    mocks.getEpisodesBatch.mockReturnValueOnce(episodeLoad.promise);

    render(
      <MemoryRouter initialEntries={["/podcast/playlists"]}>
        <LocationProbe />
        <Routes>
          <Route path="/podcast/playlists" element={<PodcastPlaylistsView />} />
          <Route
            path="/podcast/playlist/:playlistId"
            element={<PodcastPlaylistDetailView />}
          />
        </Routes>
      </MemoryRouter>,
    );

    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "Open Learning Mix" }),
    );

    expect(screen.getByLabelText("current location")).toHaveTextContent(
      "/podcast/playlist/pl_learning",
    );
    expect(screen.queryByText("Loading...")).not.toBeInTheDocument();

    await act(async () => {
      playlistLoad.resolve(learningPlaylist);
    });
    expect(screen.queryByText("Loading...")).not.toBeInTheDocument();

    await act(async () => {
      episodeLoad.resolve(episodeBatch);
    });
    await screen.findByText("Current episode");

    await user.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => {
      expect(screen.getByLabelText("current location")).toHaveTextContent(
        "/podcast/playlists",
      );
    });
    expect(screen.queryByText("Loading...")).not.toBeInTheDocument();

    await act(async () => {
      returnListLoad.resolve([learningPlaylist]);
    });
    await screen.findByRole("button", { name: "Open Learning Mix" });
  });
});
