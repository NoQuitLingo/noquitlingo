import type { ReactNode } from "react";
import { render, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  addToast: vi.fn(),
  getEpisodesBatch: vi.fn(),
  getPlaylistById: vi.fn(),
  moveEpisodeInPlaylist: vi.fn(),
  playEpisode: vi.fn(),
  pruneMissingEpisodesFromPlaylist: vi.fn(),
  removeEpisodeFromPlaylist: vi.fn(),
  renamePlaylist: vi.fn(),
}));

vi.mock("../../components/podcast/PodcastLayout", () => ({
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

vi.mock("../../components/podcast/PodcastCoverPlayButton", () => ({
  default: () => <button>Play cover</button>,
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

vi.mock("../../utils/podcastPlaylists", () => ({
  getPlaylistById: mocks.getPlaylistById,
  moveEpisodeInPlaylist: mocks.moveEpisodeInPlaylist,
  pruneMissingEpisodesFromPlaylist: mocks.pruneMissingEpisodesFromPlaylist,
  removeEpisodeFromPlaylist: mocks.removeEpisodeFromPlaylist,
  renamePlaylist: mocks.renamePlaylist,
}));

vi.mock("../../utils/coverResource", () => ({
  resolveListCoverImageUrl: (value?: string | null) => value || undefined,
}));

import PodcastPlaylistDetailView from "./PodcastPlaylistDetailView";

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

describe("PodcastPlaylistDetailView", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getPlaylistById.mockResolvedValue({
      id: "pl_queue",
      name: "Play Queue",
      isDefault: true,
      items: [{ episodeId: 42 }, { episodeId: 43 }],
    });
    mocks.getEpisodesBatch.mockResolvedValue([
      { episode: currentEpisode, feed: { id: 7, title: "Feed" } },
      { episode: resumeEpisode, feed: { id: 7, title: "Feed" } },
    ]);
    mocks.pruneMissingEpisodesFromPlaylist.mockResolvedValue({
      playlist: {
        id: "pl_queue",
        name: "Play Queue",
        isDefault: true,
        items: [{ episodeId: 42 }, { episodeId: 43 }],
      },
      removedCount: 0,
    });
  });

  it("auto-starts the resume episode from a playlist continue link", async () => {
    render(
      <MemoryRouter
        initialEntries={["/podcast/playlist/pl_queue?resume_episode=43"]}
      >
        <Routes>
          <Route
            path="/podcast/playlist/:playlistId"
            element={<PodcastPlaylistDetailView />}
          />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(mocks.playEpisode).toHaveBeenCalledWith(
        resumeEpisode,
        { id: 7, title: "Feed" },
        null,
        [
          { episode: currentEpisode, feed: { id: 7, title: "Feed" } },
          { episode: resumeEpisode, feed: { id: 7, title: "Feed" } },
        ],
        {
          mode: "playlist",
          playlistId: "pl_queue",
          playlistName: "Play Queue",
        },
      );
    });
  });
});
