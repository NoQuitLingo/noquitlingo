// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import PodcastFeedDetailView from "./PodcastFeedDetailView";
import { authService } from "@lumoralingo/api";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  podcastFeedPageResource,
  podcastFeedStatePageResource,
} from "@lumoralingo/shared/client-cache";
import { createClientReadQueryClient } from "@lumoralingo/shared";
import { resolvePodcastReadAction } from "./resolvePodcastReadAction";

const cacheFixture = vi.hoisted(() => ({
  cache: null as unknown as ClientReadCache,
  queries: null as unknown as ReturnType<typeof createClientReadQueryClient>,
  request: vi.fn(),
  nowOffset: 0,
}));
vi.mock("../../lib/webClientCache", () => ({
  getWebClientCache: () => cacheFixture.cache,
  getWebClientReadQueryClient: () => cacheFixture.queries.client,
}));
vi.mock("../../api/auth", () => ({ authFetch: cacheFixture.request }));
vi.mock(
  "../../components/CachedImage",
  () => import("../../test/uncachedImageViewMock"),
);
vi.mock("./resolvePodcastReadAction", () => ({
  resolvePodcastReadAction: vi.fn(),
}));

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const feedDetailResponse = {
  feed: {
    id: 2,
    title: "6 Minute English",
    rss_url: "https://podcasts.example.com/feed.rss",
    image_url: "https://cdn.example.com/feed.jpg",
    artwork: {
      thumbnail_url: "/api/podcast/feed/2/artwork?variant=thumb",
      image_url: "https://cdn.example.com/feed.jpg",
    },
  },
  episodes: [
    {
      id: 101,
      guid: "episode-101",
      title: "Episode 101",
      audio_url: "https://cdn.example.com/101.mp3",
      image_url: "https://cdn.example.com/feed.jpg",
      artwork: {
        thumbnail_url: "/api/podcast/episode/101/artwork?variant=thumb",
        image_url: "https://cdn.example.com/feed.jpg",
      },
      published_at: "2026-06-06T00:00:00Z",
      duration_seconds: 360,
      file_size: 1000,
      position_seconds: 0,
      progress_percent: 0,
      is_finished: false,
      transcript_status: "missing",
    },
  ],
  is_subscribed: true,
  total_episodes: 1,
};

const finishedFeedDetailResponse = {
  ...feedDetailResponse,
  episodes: feedDetailResponse.episodes.map((episode) => ({
    ...episode,
    position_seconds: episode.duration_seconds,
    progress_percent: 100,
    is_finished: true,
  })),
};

const mocks = vi.hoisted(() => ({
  getFeedDetail: vi.fn(),
  getFavoriteEpisodeIds: vi.fn(),
  usePodcast: vi.fn(),
  usePodcastPlaybackProgress: vi.fn(),
  addToast: vi.fn(),
}));

vi.mock("../../api/podcast", () => ({
  getFeedDetail: mocks.getFeedDetail,
  getFavoriteEpisodeIds: mocks.getFavoriteEpisodeIds,
  checkEpisodeSizes: vi.fn(async () => ({ updated: {} })),
  refreshFeed: vi.fn(async () => ({ new_episodes: 0 })),
  subscribeToPodcast: vi.fn(async () => ({})),
  addFavoriteEpisode: vi.fn(async () => ({})),
  removeFavoriteEpisode: vi.fn(async () => ({})),
  startTranscription: vi.fn(async () => ({})),
  getPodcastTranscriptionJobsBatch: vi.fn(async () => ({ jobs: {} })),
}));

vi.mock("../../context/PodcastContext", () => ({
  usePodcast: mocks.usePodcast,
  usePodcastPlaybackProgress: mocks.usePodcastPlaybackProgress,
}));

vi.mock("../../context/GlobalContext", () => ({
  useGlobalState: () => ({
    state: {
      settings: {
        transcriptionRemoteMode: "local",
      },
    },
  }),
}));

vi.mock("../../components/ui", () => ({
  useToast: () => ({ addToast: mocks.addToast }),
  Dialog: ({ children, isOpen }: { children: ReactNode; isOpen?: boolean }) =>
    isOpen ? <div>{children}</div> : null,
  DialogButton: ({ children, ...props }: { children: ReactNode }) => (
    <button {...props}>{children}</button>
  ),
}));

vi.mock("../../components/podcast/PlaylistPickerDialog", () => ({
  default: () => null,
}));

vi.mock("../../utils/desktopBridge", () => ({
  getDesktopLocalPodcastEpisodesBatch: vi.fn(async () => []),
  getDesktopLocalPodcastFeedDetail: vi.fn(async () => null),
  isDesktopRuntime: () => false,
  upsertDesktopLocalPodcastEpisode: vi.fn(async () => null),
}));

vi.mock("./runPodcastLocalTranscriptionFlow", () => ({
  runPodcastLocalTranscriptionFlow: vi.fn(async () => undefined),
}));

vi.mock("./PodcastEpisodeListItem", () => ({
  default: ({
    episode,
    onPlay,
    position,
    downloadButton,
  }: {
    episode: { title: string };
    onPlay: () => void;
    position: number;
    downloadButton: ReactNode;
  }) => (
    <div data-testid="episode-row">
      {episode.title}
      <span data-testid="episode-position">{position}</span>
      <button onClick={onPlay}>Play episode</button>
      {downloadButton}
    </div>
  ),
}));

describe("PodcastFeedDetailView", () => {
  afterEach(() => {
    cleanup();
    cacheFixture.queries.dispose();
    cacheFixture.cache.dispose();
    authService.setSessionScope(null);
  });

  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    window.scrollTo = vi.fn();
    authService.setSessionScope("web-feed-fixture");
    cacheFixture.nowOffset = 0;
    cacheFixture.cache = new ClientReadCache(createMemoryCacheStorage(), {
      now: () => Date.now() + cacheFixture.nowOffset,
    });
    cacheFixture.cache.setScope("web-feed-fixture");
    cacheFixture.queries = createClientReadQueryClient(cacheFixture.cache);
    cacheFixture.request.mockImplementation(async (path: string) => {
      if (path.includes("transcription-jobs/batch"))
        return Response.json({ jobs: {} });
      const params = new URL(path, "https://fixture.test").searchParams;
      return Response.json(
        await mocks.getFeedDetail(
          2,
          Number(params.get("limit")),
          Number(params.get("offset")),
          params.get("q") ?? "",
          params.get("progress_filter") ?? "all",
        ),
      );
    });
    mocks.getFavoriteEpisodeIds.mockResolvedValue({ episode_ids: [] });
    mocks.getFeedDetail.mockResolvedValue(feedDetailResponse);
    mocks.usePodcastPlaybackProgress.mockReturnValue({
      currentTime: 0,
      duration: 0,
    });
    mocks.usePodcast.mockReturnValue({
      currentEpisode: null,
      playbackErrorEpisodeId: null,
      isPlaying: false,
      isLoading: false,
      playEpisode: vi.fn(),
      togglePlayPause: vi.fn(),
      downloadState: {},
      offlineEpisodes: new Set(),
      storageInfo: null,
      startDownload: vi.fn(),
      cancelDownload: vi.fn(),
      removeDownload: vi.fn(),
      finishedEpisodes: new Set(),
    });
  });

  it("loads independent content and user-state reads without waiting for live jobs", async () => {
    render(
      <MemoryRouter initialEntries={["/podcast/feed/2"]}>
        <Routes>
          <Route
            path="/podcast/feed/:feedId"
            element={<PodcastFeedDetailView />}
          />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Episode 101")).toBeTruthy();
    expect(
      screen.getByTestId("podcast-background-ambience").style.backgroundImage,
    ).toContain("radial-gradient");
    const infoCard = screen.getByTestId("podcast-feed-info-card");
    expect(infoCard.className).toContain("bg-surface-canvas/40");
    expect(infoCard.className).not.toContain("bg-surface-card");
    expect(infoCard.className).not.toContain("backdrop-blur");

    const searchInput = screen.getByRole("searchbox");
    expect(searchInput.className).toContain("bg-surface-canvas/40");
    expect(searchInput.className).not.toContain("bg-surface-card");

    for (const name of ["Unfinished", "Finished"]) {
      const filter = screen.getAllByRole("button", { name })[0]!;
      expect(filter.className).toContain("bg-surface-canvas/40");
      expect(filter.className).not.toContain("bg-surface-card");
    }
    await waitFor(() =>
      expect(mocks.getFavoriteEpisodeIds).toHaveBeenCalledTimes(1),
    );

    expect(mocks.getFeedDetail).toHaveBeenCalledTimes(2);
    expect(mocks.getFeedDetail).toHaveBeenCalledWith(2, 50, 0, "", "all");
  });

  it("renders publisher RSS descriptions as plain text instead of literal HTML", async () => {
    mocks.getFeedDetail.mockResolvedValue({
      ...feedDetailResponse,
      feed: {
        ...feedDetailResponse.feed,
        description:
          '<p>Learn &amp; practise English.</p><p>Listen <a href="javascript:throw 1">again</a>.</p><script>publisherScript()</script>',
      },
    });
    render(
      <MemoryRouter initialEntries={["/podcast/feed/2"]}>
        <Routes>
          <Route
            path="/podcast/feed/:feedId"
            element={<PodcastFeedDetailView />}
          />
        </Routes>
      </MemoryRouter>,
    );
    expect(
      await screen.findByText("Learn & practise English. Listen again."),
    ).toBeTruthy();
    expect(screen.queryByText(/publisherScript/)).toBeNull();
    expect(screen.queryByRole("link", { name: "again" })).toBeNull();
  });

  it("shows the cached filtered detail while its remote refresh is in flight", async () => {
    const pendingFilteredLoad =
      createDeferred<typeof finishedFeedDetailResponse>();
    mocks.getFeedDetail.mockResolvedValue(finishedFeedDetailResponse);
    const options = {
      feedId: 2,
      pageSize: 50,
      offset: 0,
      index: 0,
      locale: "en-US",
      progressFilter: "finished" as const,
    };
    await cacheFixture.cache.read(
      podcastFeedPageResource(cacheFixture.request, options),
    );
    await cacheFixture.cache.read(
      podcastFeedStatePageResource(cacheFixture.request, options),
    );

    render(
      <MemoryRouter initialEntries={["/podcast/feed/2"]}>
        <Routes>
          <Route
            path="/podcast/feed/:feedId"
            element={<PodcastFeedDetailView />}
          />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Episode 101")).toBeTruthy();

    mocks.getFeedDetail.mockImplementation(
      (_id, _limit, _offset, _query, filter) =>
        filter === "finished"
          ? pendingFilteredLoad.promise
          : Promise.resolve(finishedFeedDetailResponse),
    );
    fireEvent.click(screen.getAllByRole("button", { name: "Finished" })[0]!);

    await waitFor(() => expect(screen.getByText("Episode 101")).toBeTruthy());
    await waitFor(() =>
      expect(mocks.getFeedDetail).toHaveBeenCalledWith(
        2,
        50,
        0,
        "",
        "finished",
      ),
    );

    expect(screen.getByText("Episode 101")).toBeTruthy();
    expect(screen.queryByText(/Loading podcast/i)).toBeNull();

    await act(async () =>
      pendingFilteredLoad.resolve(finishedFeedDetailResponse),
    );
  });

  function renderDetail() {
    return render(
      <MemoryRouter initialEntries={["/podcast/feed/2"]}>
        <Routes>
          <Route
            path="/podcast/feed/:feedId"
            element={<PodcastFeedDetailView />}
          />
        </Routes>
      </MemoryRouter>,
    );
  }

  it("restores content with unknown expired progress while all remote reads remain pending", async () => {
    mocks.getFeedDetail.mockResolvedValue(finishedFeedDetailResponse);
    const view = renderDetail();
    expect(await screen.findByText("Episode 101")).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByTestId("episode-position").textContent).toBe("360"),
    );
    view.unmount();
    cacheFixture.queries.dispose();
    cacheFixture.nowOffset = 16 * 60_000;
    cacheFixture.queries = createClientReadQueryClient(cacheFixture.cache);
    const pending = createDeferred<Response>();
    cacheFixture.request.mockImplementation(() => pending.promise);
    renderDetail();
    expect(await screen.findByText("Episode 101")).toBeTruthy();
    expect(screen.getByTestId("episode-position").textContent).toBe("0");
    expect(screen.queryByRole("button", { name: "Subscribe" })).toBeNull();
    expect(screen.queryByText(/Loading podcast/i)).toBeNull();
    // The row's zero only suppresses unknown preview decoration. Actions must
    // resolve their business-owned episode and do not receive this cursor.
  });

  it("passes authoritative playback metadata without a queue built from cached previews", async () => {
    const live = {
      ...feedDetailResponse.episodes[0]!,
      title: "Live metadata",
      audio_url: "https://cdn.test/audio?signature=fresh",
      position_seconds: 12,
      is_finished: false,
    };
    vi.mocked(resolvePodcastReadAction).mockResolvedValue({
      episode: live,
      startPosition: null,
    });
    renderDetail();
    await screen.findByText("Episode 101");
    fireEvent.click(screen.getByRole("button", { name: "Play episode" }));
    await waitFor(() =>
      expect(mocks.usePodcast().playEpisode).toHaveBeenCalledWith(
        live,
        expect.objectContaining({ id: 2 }),
        null,
        null,
        expect.objectContaining({ mode: "channel", feedId: 2 }),
      ),
    );
  });

  it("does not play after access denial arrives during action preflight", async () => {
    const pending =
      createDeferred<Awaited<ReturnType<typeof resolvePodcastReadAction>>>();
    vi.mocked(resolvePodcastReadAction).mockReturnValue(pending.promise);
    renderDetail();
    await screen.findByText("Episode 101");
    fireEvent.click(screen.getByRole("button", { name: "Play episode" }));
    await waitFor(() =>
      expect(resolvePodcastReadAction).toHaveBeenCalledOnce(),
    );
    cacheFixture.request.mockResolvedValue(new Response(null, { status: 403 }));
    await act(async () => {
      await cacheFixture.cache.invalidateScope("web-feed-fixture", [
        "podcast-catalog",
      ]);
    });
    await waitFor(() => expect(screen.queryByText("Episode 101")).toBeNull());
    await act(async () =>
      pending.resolve({
        episode: feedDetailResponse.episodes[0]!,
        startPosition: null,
      }),
    );
    expect(mocks.usePodcast().playEpisode).not.toHaveBeenCalled();
  });
});
