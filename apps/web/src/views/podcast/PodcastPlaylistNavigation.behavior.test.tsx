import type { ReactNode } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authService } from "@lumoralingo/api";
import { podcastPlaylistsLocalResource } from "@lumoralingo/shared/local-data";
import type { ClientReadCache } from "@lumoralingo/shared/client-cache";
import {
  createPodcastBusinessFixture,
  podcastTestCache,
  type PodcastBusinessFixture,
} from "./testing/localPodcastFixture";

const mocks = vi.hoisted(() => ({
  addToast: vi.fn(),
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  playEpisode: vi.fn(),
}));
vi.mock("@lumoralingo/api", async (original) => ({
  ...(await original<typeof import("@lumoralingo/api")>()),
  apiGet: mocks.apiGet,
  apiPost: mocks.apiPost,
}));
vi.mock("../../components/podcast/PodcastLayout", () => ({
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/podcast/PodcastPlaylistRailRow", () => ({
  default: ({
    onOpenPlaylist,
    playlist,
  }: {
    onOpenPlaylist: (playlist: { id: string; name: string }) => void;
    playlist: { id: string; name: string };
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
vi.mock("../../utils/desktopBridge", () => ({ isDesktopRuntime: () => false }));
vi.mock("../../utils/podcastPlaylistCovers", () => ({
  buildPodcastPlaylistCoverMap: () => ({}),
  getPodcastPlaylistCoverEpisodeIds: () => [],
}));
vi.mock("../../utils/coverResource", () => ({
  resolveListCoverImageUrl: () => undefined,
}));
import PodcastPlaylistDetailView from "./PodcastPlaylistDetailView";
import PodcastPlaylistsView from "./PodcastPlaylistsView";

const playlist = {
  id: "pl_learning",
  name: "Learning Mix",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  is_default: false,
  items: [{ episode_id: 42, added_at: "2026-01-01T00:00:00Z" }],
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
  return (
    <output aria-label="current location">{useLocation().pathname}</output>
  );
}
let cache: ClientReadCache;
let business: PodcastBusinessFixture;

describe("podcast playlist navigation", () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    cache = podcastTestCache();
    business = await createPodcastBusinessFixture(cache);
    mocks.apiGet.mockImplementation(async (path: string) => {
      if (path === "/api/podcast/playlists") return [playlist];
      throw new Error("unexpected playlist transport");
    });
    await business.runtime.synchronize(podcastPlaylistsLocalResource(), true);
  });
  afterEach(async () => {
    cleanup();
    await business.runtime.flush();
    business.dispose();
    cache.dispose();
    authService.setSessionScope(null);
    vi.restoreAllMocks();
  });

  it.each([false, true])(
    "keeps an admitted empty playlist shelf during a held or failed reread (failure=%s)",
    async (failure) => {
      const context = await business.runtime.context();
      await context.commit({
        origin: "remote",
        removals: [
          { collection: "podcast-memberships", id: "playlist:pl_learning" },
        ],
        checkpoint: {
          id: "podcast:playlists",
          recipe: 1,
          cursor: null,
          coverage: "complete",
          snapshot: null,
          synchronizedAt: 1,
        },
      });
      render(
        <MemoryRouter>
          <PodcastPlaylistsView />
        </MemoryRouter>,
        { wrapper: business.wrapper },
      );
      const empty = await screen.findByText("No playlists yet");
      const held = deferred<void>(),
        started = deferred<void>();
      const query = business.storage.query.bind(business.storage);
      let hold = true;
      vi.spyOn(business.storage, "query").mockImplementation(
        async (scope, request) => {
          if (
            hold &&
            request.collection === "podcast-memberships" &&
            request.parent === "playlists"
          ) {
            hold = false;
            started.resolve();
            await held.promise;
            if (failure) throw new Error("local reread unavailable");
          }
          return query(scope, request);
        },
      );
      try {
        await act(async () => {
          await context.commit({
            origin: "remote",
            checkpoint: {
              id: "podcast:playlists",
              recipe: 1,
              cursor: null,
              coverage: "complete",
              snapshot: null,
              synchronizedAt: 2,
            },
          });
          await started.promise;
        });
        expect(screen.getByText("No playlists yet")).toBe(empty);
        await act(async () => held.resolve());
        expect(screen.getByText("No playlists yet")).toBe(empty);
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
        expect(mocks.apiGet).toHaveBeenCalledTimes(1);
        expect(mocks.apiPost).not.toHaveBeenCalled();
        expect(mocks.addToast).not.toHaveBeenCalled();
      } finally {
        held.resolve();
      }
    },
  );

  it("does not flash a loading label while entering a saved playlist or returning through held SQL reads", async () => {
    const detailRead = deferred<void>(),
      episodeLoad = deferred<typeof episodeBatch>(),
      returnRead = deferred<void>();
    let holdDetail = true,
      holdReturn = false;
    const query = business.storage.query.bind(business.storage);
    const detailEntered = vi.fn(),
      returnEntered = vi.fn();
    vi.spyOn(business.storage, "query").mockImplementation(
      async (scope, request) => {
        if (
          holdDetail &&
          request.collection === "podcast-memberships" &&
          request.ids?.includes("playlist:pl_learning")
        ) {
          holdDetail = false;
          detailEntered();
          await detailRead.promise;
        }
        if (
          holdReturn &&
          request.collection === "podcast-memberships" &&
          request.parent === "playlists"
        ) {
          holdReturn = false;
          returnEntered();
          await returnRead.promise;
        }
        return query(scope, request);
      },
    );
    mocks.apiPost.mockImplementation((path: string) => {
      if (path === "/api/podcast/episodes/batch") return episodeLoad.promise;
      throw new Error("unexpected playlist mutation");
    });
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
      { wrapper: business.wrapper },
    );
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "Open Learning Mix" }),
    );
    expect(screen.getByLabelText("current location")).toHaveTextContent(
      "/podcast/playlist/pl_learning",
    );
    await waitFor(() => expect(detailEntered).toHaveBeenCalledTimes(1));
    expect(screen.queryByText("Loading...")).not.toBeInTheDocument();
    await act(async () => detailRead.resolve());
    await waitFor(() => expect(mocks.apiPost).toHaveBeenCalledTimes(1));
    expect(screen.queryByText("Loading...")).not.toBeInTheDocument();
    await act(async () => episodeLoad.resolve(episodeBatch));
    await screen.findByText("Current episode");
    holdReturn = true;
    await user.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => {
      expect(screen.getByLabelText("current location")).toHaveTextContent(
        "/podcast/playlists",
      );
      expect(returnEntered).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByText("Loading...")).not.toBeInTheDocument();
    await act(async () => returnRead.resolve());
    await screen.findByRole("button", { name: "Open Learning Mix" });
    expect(mocks.apiGet).toHaveBeenCalledTimes(1);
    expect(mocks.playEpisode).not.toHaveBeenCalled();
    expect(
      await business.storage.operations(cache.getScope()!, 100),
    ).toHaveLength(0);
  });
});
