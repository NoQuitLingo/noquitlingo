import type { ReactNode } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  authService,
  type PodcastPlaylist,
  type PodcastListCommand,
} from "@lumoralingo/api";
import { podcastPlaylistsLocalResource } from "@lumoralingo/shared/local-data";
import { projectedRecord } from "../../../../../packages/shared/src/localData/records";
import type { ClientReadCache } from "@lumoralingo/shared/client-cache";
import { getPlaylistById } from "../../utils/podcastPlaylists";
import {
  createPodcastBusinessFixture,
  localOperationCommand,
  podcastTestCache,
  type PodcastBusinessFixture,
} from "./testing/localPodcastFixture";

const mocks = vi.hoisted(() => ({
  addToast: vi.fn(),
  getEpisodesBatch: vi.fn(),
  playEpisode: vi.fn(),
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  listCommand: vi.fn(),
}));
vi.mock("@lumoralingo/api", async (original) => ({
  ...(await original<typeof import("@lumoralingo/api")>()),
  apiGet: mocks.apiGet,
  apiPost: mocks.apiPost,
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
const episodeBatch = [
  { episode: currentEpisode, feed: { id: 7, title: "Feed" } },
  { episode: resumeEpisode, feed: { id: 7, title: "Feed" } },
];
const playlistDto = (): PodcastPlaylist => ({
  id: "pl_learning",
  name: "Learning Mix",
  is_default: false,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  items: [42, 43].map((episode_id) => ({
    episode_id,
    added_at: "2026-01-01T00:00:00Z",
  })),
});
let cache: ClientReadCache;
let business: PodcastBusinessFixture;
let serverPlaylist: PodcastPlaylist;
const renderDetail = (suffix = "") =>
  render(
    <MemoryRouter initialEntries={[`/podcast/playlist/pl_learning${suffix}`]}>
      <Routes>
        <Route
          path="/podcast/playlist/:playlistId"
          element={<PodcastPlaylistDetailView />}
        />
      </Routes>
    </MemoryRouter>,
    { wrapper: business.wrapper },
  );
const visibleOrder = () =>
  screen
    .getAllByText(/^(Current|Resume) episode$/)
    .map((element) => element.textContent);
const commands = () =>
  mocks.listCommand.mock.calls.map(
    ([command]) => command as PodcastListCommand & { operation_id: string },
  );

function mockPlaylistRowRects() {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      const episodeId =
        this.closest<HTMLElement>("[data-episode-id]")?.dataset.episodeId;
      return new DOMRect(0, episodeId === "43" ? 100 : 0, 400, 80);
    },
  );
}

async function reorderCurrent() {
  const handle = screen.getByRole("button", {
    name: "Reorder Current episode",
  });
  handle.focus();
  await userEvent.keyboard("[Space][ArrowDown][Space]");
}

describe("PodcastPlaylistDetailView", () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    cache = podcastTestCache();
    business = await createPodcastBusinessFixture(cache);
    serverPlaylist = playlistDto();
    mocks.apiGet.mockImplementation(async (path: string) => {
      if (path === "/api/podcast/playlists") return [serverPlaylist];
      throw new Error("unexpected playlist acquisition");
    });
    mocks.getEpisodesBatch.mockResolvedValue(episodeBatch);
    mocks.listCommand.mockImplementation(
      async (command: PodcastListCommand & { operation_id: string }) => {
        if (command.kind !== "playlist" || command.action !== "move")
          throw new Error("unexpected playlist command");
        const items = [...serverPlaylist.items];
        const from = items.findIndex(
          (item) => item.episode_id === command.episode_id,
        );
        const to = from + (command.direction === "up" ? -1 : 1);
        [items[from], items[to]] = [items[to], items[from]];
        serverPlaylist = { ...serverPlaylist, items };
        return {
          operation_id: command.operation_id,
          playlist: serverPlaylist,
          favorite: null,
          episode_id: null,
          deleted: false,
        };
      },
    );
    mocks.apiPost.mockImplementation(
      (path: string, body: { episode_ids?: number[] }) => {
        if (path === "/api/podcast/episodes/batch")
          return mocks.getEpisodesBatch(body.episode_ids);
        if (path === "/api/podcast/local-list-command")
          return mocks.listCommand(body);
        throw new Error("unexpected playlist transport");
      },
    );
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

  it("shows the playlist name when the playlist is empty", async () => {
    serverPlaylist = { ...serverPlaylist, items: [] };
    await business.runtime.synchronize(podcastPlaylistsLocalResource(), true);
    renderDetail();
    expect(await screen.findByText("This playlist is empty.")).toBeVisible();
    expect(
      screen.getByRole("heading", { level: 1, name: "Learning Mix" }),
    ).toBeVisible();
  });

  it("does not auto-start from a playlist continue link", async () => {
    renderDetail("?resume_episode=43");
    await screen.findByText("Current episode");
    expect(mocks.getEpisodesBatch).toHaveBeenCalledWith([42, 43]);
    expect(mocks.playEpisode).not.toHaveBeenCalled();
  });

  it("keeps mounted rows through unrelated synchronization status updates", async () => {
    renderDetail();
    await screen.findByText("Resume episode");
    const handle = screen.getByRole("button", {
      name: "Reorder Current episode",
    });
    const status = await screen.findByRole("status");
    business.runtime.setAvailable(false);
    await act(async () => {
      await business.runtime.synchronize({
        feature: "statistics",
        id: "statistics:status-control",
        collections: ["resource-snapshots"],
        read: async () => ({ complete: false }),
        synchronize: async () => undefined,
      });
    });
    expect(
      screen.getByRole("button", { name: "Reorder Current episode" }),
    ).toBe(handle);
    expect(screen.getByRole("status")).toBe(status);
    expect(mocks.getEpisodesBatch).toHaveBeenCalledTimes(1);
    expect(mocks.addToast).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "retains sortable rows while a committed-list reread is held or fails (failure=%s)",
    async (failure) => {
      renderDetail();
      await screen.findByText("Resume episode");
      const handle = screen.getByRole("button", {
        name: "Reorder Current episode",
      });
      const status = await screen.findByRole("status");
      let release!: () => void, entered!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const query = business.storage.query.bind(business.storage);
      let hold = true;
      vi.spyOn(business.storage, "query").mockImplementation(
        async (scope, request) => {
          if (
            hold &&
            request.collection === "podcast-memberships" &&
            request.ids?.includes("playlist:pl_learning")
          ) {
            hold = false;
            entered();
            await held;
            if (failure) throw new Error("local reread unavailable");
          }
          return query(scope, request);
        },
      );
      try {
        const context = await business.runtime.context();
        await act(async () => {
          await context.commit({
            origin: "remote",
            upserts: [
              projectedRecord(
                "podcast-memberships",
                "playlist:pl_learning",
                {
                  playlist: {
                    ...serverPlaylist,
                    items: [...serverPlaylist.items].reverse(),
                  },
                  deleted: false,
                },
                { parent: "playlists" },
              ),
            ],
          });
          await started;
        });
        expect(
          screen.getByRole("button", { name: "Reorder Current episode" }),
        ).toBe(handle);
        expect(screen.getByRole("status")).toBe(status);
        await act(async () => release());
        await waitFor(() =>
          expect(visibleOrder()).toEqual(
            failure
              ? ["Current episode", "Resume episode"]
              : ["Resume episode", "Current episode"],
          ),
        );
        expect(screen.getByRole("status")).toBe(status);
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
        expect(mocks.addToast).not.toHaveBeenCalled();
        expect(mocks.getEpisodesBatch).toHaveBeenCalledTimes(1);
      } finally {
        release();
      }
    },
  );

  it("reorders items without replacing the list with a loading state", async () => {
    mockPlaylistRowRects();
    mocks.getEpisodesBatch
      .mockResolvedValueOnce(episodeBatch)
      .mockReturnValueOnce(new Promise(() => {}));
    renderDetail();
    await screen.findByText("Current episode");
    await reorderCurrent();
    await waitFor(() => {
      expect(commands()).toEqual([
        expect.objectContaining({
          kind: "playlist",
          action: "move",
          playlist_id: "pl_learning",
          episode_id: 42,
          direction: "down",
        }),
      ]);
      expect(screen.queryByText("Loading...")).not.toBeInTheDocument();
      expect(visibleOrder()).toEqual(["Resume episode", "Current episode"]);
    });
    expect(
      (await getPlaylistById("pl_learning"))?.items.map(
        (item) => item.episodeId,
      ),
    ).toEqual([43, 42]);
    // Notifications reread SQL; they must not reacquire membership or metadata.
    expect(mocks.apiGet).toHaveBeenCalledTimes(1);
    expect(mocks.getEpisodesBatch).toHaveBeenCalledTimes(1);
    await business.runtime.flush();
    expect(
      await business.storage.operations(cache.getScope()!, 100),
    ).toHaveLength(0);
    expect(screen.queryByTitle("Move up")).not.toBeInTheDocument();
    expect(screen.queryByTitle("Move down")).not.toBeInTheDocument();
  });

  it("keeps reorder handles visually stable while the real SQL commit is pending", async () => {
    mockPlaylistRowRects();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const entered = vi.fn();
    const apply = business.storage.apply.bind(business.storage);
    vi.spyOn(business.storage, "apply").mockImplementation(
      async (scope, generation, batch) => {
        if (localOperationCommand(batch.operation?.payload).action === "move") {
          entered();
          await held;
        }
        return apply(scope, generation, batch);
      },
    );
    renderDetail();
    await screen.findByText("Current episode");
    await reorderCurrent();
    await waitFor(() => {
      expect(entered).toHaveBeenCalledTimes(1);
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
    expect(commands()).toHaveLength(0);
    await act(async () => release());
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Reorder Current episode" }),
      ).not.toBeDisabled(),
    );
    expect(
      (await getPlaylistById("pl_learning"))?.items.map(
        (item) => item.episodeId,
      ),
    ).toEqual([43, 42]);
  });

  it("uses flat rows with dividers and standardized episode controls", async () => {
    renderDetail();
    await screen.findByText("Current episode");
    expect(
      screen.getByRole("heading", { level: 1, name: "Learning Mix" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Rename" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/^[12]$/)).not.toBeInTheDocument();
    const firstRow = document.querySelector('[data-episode-id="42"]');
    expect(firstRow).toHaveClass(
      "border-b",
      "border-border-subtle",
      "bg-surface-canvas/40",
      "hover:bg-surface-raisedHover/60",
    );
    expect(firstRow).not.toHaveClass("bg-surface-card");
    expect(firstRow?.parentElement).not.toHaveClass("space-y-2");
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

  it("restores accepted order and episode records after SQLite closes and a NEW cache opens offline", async () => {
    mockPlaylistRowRects();
    const first = renderDetail();
    await screen.findByText("Current episode");
    await reorderCurrent();
    await waitFor(() =>
      expect(visibleOrder()).toEqual(["Resume episode", "Current episode"]),
    );
    await business.runtime.flush();
    first.unmount();
    cache.dispose();
    cache = podcastTestCache();
    await business.reopen(cache, false);
    mocks.apiGet.mockRejectedValue(new Error("offline"));
    mocks.apiPost.mockRejectedValue(new Error("offline"));
    const reads = mocks.getEpisodesBatch.mock.calls.length;
    renderDetail();
    await screen.findByText("Resume episode");
    expect(visibleOrder()).toEqual(["Resume episode", "Current episode"]);
    expect(mocks.getEpisodesBatch).toHaveBeenCalledTimes(reads);
    expect(commands()).toHaveLength(1);
    expect(mocks.playEpisode).not.toHaveBeenCalled();
  });

  it("keeps saved membership when episode acquisition only returns a subset", async () => {
    mocks.getEpisodesBatch.mockResolvedValue([episodeBatch[0]]);
    renderDetail();
    await screen.findByText("Current episode");
    expect(screen.queryByText("Resume episode")).toBeNull();
    expect(
      (await getPlaylistById("pl_learning"))?.items.map(
        (item) => item.episodeId,
      ),
    ).toEqual([42, 43]);
    expect(commands()).toHaveLength(0);
  });
});
