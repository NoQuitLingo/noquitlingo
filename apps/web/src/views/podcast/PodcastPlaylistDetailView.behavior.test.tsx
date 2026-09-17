import type { ReactNode } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  addToast: vi.fn(),
  getEpisodesBatch: vi.fn(),
  getPlaylistById: vi.fn(),
  playEpisode: vi.fn(),
  pruneMissingEpisodesFromPlaylist: vi.fn(),
  reorderEpisodeInPlaylist: vi.fn(),
  removeEpisodeFromPlaylist: vi.fn(),
}));

vi.mock("../../components/podcast/PodcastLayout", () => ({
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

vi.mock("../../components/podcast/PodcastCoverPlayButton", () => ({
  default: ({ sizeClassName }: { sizeClassName?: string }) => (
    <button className={sizeClassName} data-testid="playlist-cover">
      Play cover
    </button>
  ),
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
  pruneMissingEpisodesFromPlaylist: mocks.pruneMissingEpisodesFromPlaylist,
  reorderEpisodeInPlaylist: mocks.reorderEpisodeInPlaylist,
  removeEpisodeFromPlaylist: mocks.removeEpisodeFromPlaylist,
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

function mockPlaylistRowRects() {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function getBoundingClientRect(this: HTMLElement) {
      const episodeId =
        this.closest<HTMLElement>("[data-episode-id]")?.dataset.episodeId;
      const top = episodeId === "43" ? 100 : 0;
      return new DOMRect(0, top, 400, 80);
    },
  );
}

describe("PodcastPlaylistDetailView", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getPlaylistById.mockResolvedValue({
      id: "pl_learning",
      name: "Learning Mix",
      isDefault: false,
      items: [{ episodeId: 42 }, { episodeId: 43 }],
    });
    mocks.getEpisodesBatch.mockResolvedValue([
      { episode: currentEpisode, feed: { id: 7, title: "Feed" } },
      { episode: resumeEpisode, feed: { id: 7, title: "Feed" } },
    ]);
    mocks.pruneMissingEpisodesFromPlaylist.mockResolvedValue({
      playlist: {
        id: "pl_learning",
        name: "Learning Mix",
        isDefault: false,
        items: [{ episodeId: 42 }, { episodeId: 43 }],
      },
      removedCount: 0,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("does not auto-start from a playlist continue link", async () => {
    render(
      <MemoryRouter
        initialEntries={["/podcast/playlist/pl_learning?resume_episode=43"]}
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
      expect(mocks.getEpisodesBatch).toHaveBeenCalledWith([42, 43]);
    });
    expect(mocks.playEpisode).not.toHaveBeenCalled();
  });

  it("reorders items without replacing the list with a loading state", async () => {
    mockPlaylistRowRects();
    const reorderedPlaylist = {
      id: "pl_learning",
      name: "Learning Mix",
      isDefault: false,
      items: [{ episodeId: 43 }, { episodeId: 42 }],
    };
    mocks.reorderEpisodeInPlaylist.mockResolvedValue(reorderedPlaylist);
    mocks.getEpisodesBatch
      .mockResolvedValueOnce([
        { episode: currentEpisode, feed: { id: 7, title: "Feed" } },
        { episode: resumeEpisode, feed: { id: 7, title: "Feed" } },
      ])
      .mockReturnValueOnce(new Promise(() => {}));

    render(
      <MemoryRouter initialEntries={["/podcast/playlist/pl_learning"]}>
        <Routes>
          <Route
            path="/podcast/playlist/:playlistId"
            element={<PodcastPlaylistDetailView />}
          />
        </Routes>
      </MemoryRouter>,
    );

    await screen.findByText("Current episode");
    const user = userEvent.setup();
    const reorderHandle = screen.getByRole("button", {
      name: "Reorder Current episode",
    });
    reorderHandle.focus();
    await user.keyboard("[Space][ArrowDown][Space]");

    await waitFor(() => {
      expect(mocks.reorderEpisodeInPlaylist).toHaveBeenCalledWith(
        expect.objectContaining({ id: "pl_learning" }),
        42,
        0,
        1,
      );
      expect(screen.queryByText("Loading...")).not.toBeInTheDocument();
      expect(
        screen
          .getAllByText(/^(Current|Resume) episode$/)
          .map((element) => element.textContent),
      ).toEqual(["Resume episode", "Current episode"]);
    });
    expect(mocks.getPlaylistById).toHaveBeenCalledTimes(1);
    expect(mocks.getEpisodesBatch).toHaveBeenCalledTimes(1);
    expect(screen.queryByTitle("Move up")).not.toBeInTheDocument();
    expect(screen.queryByTitle("Move down")).not.toBeInTheDocument();
  });

  it("keeps reorder handles visually stable while persistence is pending", async () => {
    mockPlaylistRowRects();
    const reorderedPlaylist = {
      id: "pl_learning",
      name: "Learning Mix",
      isDefault: false,
      items: [{ episodeId: 43 }, { episodeId: 42 }],
    };
    let resolveReorder: (value: typeof reorderedPlaylist) => void = () =>
      undefined;
    mocks.reorderEpisodeInPlaylist.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveReorder = resolve;
      }),
    );

    render(
      <MemoryRouter initialEntries={["/podcast/playlist/pl_learning"]}>
        <Routes>
          <Route
            path="/podcast/playlist/:playlistId"
            element={<PodcastPlaylistDetailView />}
          />
        </Routes>
      </MemoryRouter>,
    );

    await screen.findByText("Current episode");
    const reorderHandle = screen.getByRole("button", {
      name: "Reorder Current episode",
    });
    reorderHandle.focus();
    await userEvent.keyboard("[Space][ArrowDown][Space]");

    await waitFor(() => {
      expect(mocks.reorderEpisodeInPlaylist).toHaveBeenCalledTimes(1);
      expect(screen.getAllByRole("button", { name: /^Reorder / })).toHaveLength(
        2,
      );
    });
    for (const handle of screen.getAllByRole("button", { name: /^Reorder / })) {
      expect(handle).toBeDisabled();
      expect(handle).toHaveClass("cursor-grab", "opacity-100");
      expect(handle.className).not.toContain("disabled:cursor-wait");
      expect(handle.className).not.toContain("disabled:opacity-20");
      expect(handle).not.toHaveClass("opacity-20");
    }

    resolveReorder(reorderedPlaylist);
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Reorder Current episode" }),
      ).not.toBeDisabled();
    });
  });

  it("uses separated muted rows and standardized episode controls", async () => {
    render(
      <MemoryRouter initialEntries={["/podcast/playlist/pl_learning"]}>
        <Routes>
          <Route
            path="/podcast/playlist/:playlistId"
            element={<PodcastPlaylistDetailView />}
          />
        </Routes>
      </MemoryRouter>,
    );

    await screen.findByText("Current episode");
    expect(
      screen.queryByRole("button", { name: "Rename" }),
    ).not.toBeInTheDocument();
    const firstRow = document.querySelector('[data-episode-id="42"]');
    expect(firstRow).toHaveClass(
      "rounded-lg",
      "border-border-subtle",
      "bg-surface-canvas/40",
      "hover:bg-surface-raisedHover/60",
    );
    expect(firstRow).not.toHaveClass("bg-surface-card");
    expect(firstRow?.parentElement).toHaveClass("space-y-2");
    expect(screen.getAllByTestId("playlist-cover")[0]).toHaveClass(
      "h-12",
      "w-12",
      "sm:h-14",
      "sm:w-14",
    );

    const removeButton = screen.getAllByTitle("Remove")[0];
    expect(removeButton).toHaveClass(
      "h-10",
      "w-10",
      "rounded-lg",
      "text-text-muted",
    );
    expect(removeButton.querySelector("svg")).toHaveClass(
      "lucide-x",
      "h-5",
      "w-5",
    );
    expect(
      screen.getByRole("button", { name: "Reorder Current episode" }),
    ).toHaveAttribute("aria-roledescription", "sortable");
    expect(
      screen.getByRole("button", { name: "Reorder Current episode" }),
    ).not.toHaveClass("hover:bg-surface-raisedHover", "hover:border-border");
  });
});
