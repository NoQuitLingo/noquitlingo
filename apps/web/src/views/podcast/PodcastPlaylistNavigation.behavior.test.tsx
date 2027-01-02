import type { ReactNode } from "react";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authService } from "@noquitlingo/api";
import { podcastPlaylistsLocalResource } from "@noquitlingo/shared/local-data";
import type { ClientReadCache } from "@noquitlingo/shared/client-cache";
import {
  createPodcastBusinessFixture,
  localOperationCommand,
  podcastTestCache,
  type PodcastBusinessFixture,
} from "./testing/localPodcastFixture";

const mocks = vi.hoisted(() => ({
  addToast: vi.fn(),
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  playEpisode: vi.fn(),
  resolveEpisode: vi.fn(),
}));
vi.mock("@noquitlingo/api", async (original) => ({
  ...(await original<typeof import("@noquitlingo/api")>()),
  apiGet: mocks.apiGet,
  apiPost: mocks.apiPost,
}));
vi.mock("../../components/podcast/PodcastLayout", () => ({
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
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
vi.mock("./resolvePodcastReadAction", () => ({
  resolvePodcastReadAction: mocks.resolveEpisode,
}));
vi.mock("../../context/GlobalContext", () => ({
  useGlobalState: () => ({
    state: { settings: { podcastProxyPlaybackEnabled: false } },
  }),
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

  it("plays the first owned episode from zero without waiting for a library batch", async () => {
    mocks.resolveEpisode.mockResolvedValue({
      episode: {
        ...episodeBatch[0].episode,
        audio_url: "",
        position_seconds: 17,
      },
      startPosition: null,
    });
    render(
      <MemoryRouter>
        <PodcastPlaylistsView />
      </MemoryRouter>,
      { wrapper: business.wrapper },
    );
    const [playFromTop] = await screen.findAllByRole("button", {
      name: "Play playlist Learning Mix from top",
    });
    await userEvent.click(playFromTop);
    await waitFor(() =>
      expect(mocks.playEpisode).toHaveBeenCalledWith(
        expect.objectContaining({ id: 42, audio_url: "" }),
        null,
        0,
        null,
        expect.objectContaining({ mode: "playlist", playlistId: playlist.id }),
      ),
    );
    expect(mocks.apiPost).not.toHaveBeenCalled();
  });

  it("does not queue a playlist deletion until the owner dialog is confirmed", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <PodcastPlaylistsView />
      </MemoryRouter>,
      { wrapper: business.wrapper },
    );
    const options = await screen.findByRole("button", {
      name: "More options for Learning Mix",
    });
    await user.click(options);
    await user.click(
      within(options.parentElement!).getByRole("button", {
        name: "Delete playlist Learning Mix",
      }),
    );
    const dialog = screen.getByRole("dialog", { name: "Delete Learning Mix?" });
    expect(dialog).toHaveAttribute("data-dialog-presentation", "compact");
    await user.keyboard("{Escape}");
    expect(dialog).not.toBeInTheDocument();
    expect(options).toHaveFocus();
    expect(
      await business.storage.operations(cache.getScope()!, 100),
    ).toHaveLength(0);

    await user.click(
      screen.getByRole("button", { name: "Delete playlist Learning Mix" }),
    );
    await user.click(
      within(
        screen.getByRole("dialog", { name: "Delete Learning Mix?" }),
      ).getByRole("button", { name: "Delete" }),
    );
    expect(await screen.findByText("No playlists yet")).toBeVisible();
    const operations = await business.storage.operations(
      cache.getScope()!,
      100,
    );
    expect(
      operations.map(({ payload }) => localOperationCommand(payload).action),
    ).toEqual(["delete"]);
  });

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
      await screen.findByRole("button", { name: "Open playlist Learning Mix" }),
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
    await screen.findByRole("button", { name: "Open playlist Learning Mix" });
    expect(mocks.apiGet).toHaveBeenCalledTimes(1);
    expect(mocks.playEpisode).not.toHaveBeenCalled();
    expect(
      await business.storage.operations(cache.getScope()!, 100),
    ).toHaveLength(0);
  });
});
