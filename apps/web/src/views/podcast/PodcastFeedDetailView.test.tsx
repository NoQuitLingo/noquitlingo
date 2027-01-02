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
import { authService, podcastApi as domainPodcastApi } from "@noquitlingo/api";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  createCacheScope,
} from "@noquitlingo/shared/client-cache";
import { createClientReadQueryClient } from "@noquitlingo/shared";
import { resolvePodcastReadAction } from "./resolvePodcastReadAction";
import {
  podcastFeedLocalResource,
  registerPodcastPreparation,
} from "@noquitlingo/shared/local-data";
import {
  createWebLocalFixture,
  businessJson,
  type WebLocalFixture,
} from "../../test/localDataFixture";
const scope = createCacheScope("https://feed.test", "reader");
let business: WebLocalFixture;
let unregisterPodcast: () => void;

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
vi.mock("../../api/auth", async (original) => ({
  ...(await original<typeof import("../../api/auth")>()),
  authFetch: cacheFixture.request,
}));
vi.mock(
  "../../components/CachedImage",
  () => import("../../test/uncachedImageViewMock"),
);
vi.mock("../../lib/podcastArtworkPreview", () => ({
  preparePodcastArtworkPreview: vi.fn(),
}));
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

vi.mock("@noquitlingo/shared/client-policy", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@noquitlingo/shared/client-policy")
  >()),
  useClientCapabilities: () => ({
    features: {
      podcast_transcription: { state: "available", desktop_executor: "server" },
    },
  }),
}));

const mocks = vi.hoisted(() => ({
  getFeedDetail: vi.fn(),
  getFavoriteEpisodeIds: vi.fn(),
  usePodcast: vi.fn(),
  usePodcastPlaybackProgress: vi.fn(),
  addToast: vi.fn(),
  subscribeToPodcast: vi.fn(),
}));

vi.mock("../../api/podcast", () => ({
  getFeedDetail: mocks.getFeedDetail,
  getFavoriteEpisodeIds: mocks.getFavoriteEpisodeIds,
  checkEpisodeSizes: vi.fn(async () => ({ updated: {} })),
  subscribeToPodcast: mocks.subscribeToPodcast,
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
  isDesktopRuntime: () => Boolean(window.noQuitLingoDesktop),
  getDesktopPodcastTranscription: () =>
    window.noQuitLingoDesktop?.podcastTranscription,
  upsertDesktopLocalPodcastEpisode: vi.fn(async () => null),
}));

vi.mock("./runPodcastLocalTranscriptionFlow", () => ({
  resumePendingPodcastLocalTranscriptionJobs: vi.fn(async () => undefined),
  runPodcastLocalTranscriptionFlow: vi.fn(async () => undefined),
}));

vi.mock("./PodcastEpisodeListItem", () => ({
  default: ({
    episode,
    onPlay,
    position,
    downloadButton,
    intensiveListeningButton,
  }: {
    episode: { title: string };
    onPlay: () => void;
    position: number;
    downloadButton: ReactNode;
    intensiveListeningButton: ReactNode;
  }) => (
    <div data-testid="episode-row">
      {episode.title}
      <span data-testid="episode-position">{position}</span>
      <button onClick={onPlay}>Play episode</button>
      {downloadButton}
      {intensiveListeningButton}
    </div>
  ),
}));

describe("PodcastFeedDetailView", () => {
  afterEach(() => {
    cleanup();
    unregisterPodcast();
    business.dispose();
    cacheFixture.queries.dispose();
    cacheFixture.cache.dispose();
    authService.setSessionScope(null);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    window.localStorage.clear();
    window.scrollTo = vi.fn();
    authService.setSessionScope(scope);
    cacheFixture.nowOffset = 0;
    cacheFixture.cache = new ClientReadCache(createMemoryCacheStorage(), {
      now: () => Date.now() + cacheFixture.nowOffset,
    });
    cacheFixture.cache.setScope(scope);
    cacheFixture.queries = createClientReadQueryClient(cacheFixture.cache);
    business = await createWebLocalFixture(cacheFixture.cache);
    unregisterPodcast = registerPodcastPreparation(
      business.runtime,
      cacheFixture.request,
    );
    cacheFixture.request.mockImplementation(async (path: string) => {
      if (path.includes("transcription-jobs/batch"))
        return Response.json({ jobs: {} });
      if (
        path === "/api/podcast/feeds" ||
        path === "/api/podcast/recently-played"
      )
        return businessJson([]);
      if (!path.startsWith("/api/podcast/feed/2?"))
        throw new Error(`Unexpected Feed request: ${path}`);
      const params = new URL(path, "https://fixture.test").searchParams;
      return businessJson(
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
    mocks.subscribeToPodcast.mockResolvedValue({});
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
      resumeLoadedEpisode: vi.fn(() => false),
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

  it("loads atomically committed content and user state without waiting for live jobs", async () => {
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

    expect(mocks.getFeedDetail).toHaveBeenCalledTimes(1);
    expect(mocks.getFeedDetail).toHaveBeenCalledWith(2, 50, 0, "", "all");
  });

  it("links unavailable feeds back to the Listen tab", async () => {
    cacheFixture.request.mockResolvedValue(new Response(null, { status: 404 }));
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
    const listen = await screen.findByRole("link", { name: "Listen" });
    expect(listen.getAttribute("href")).toBe("/podcast");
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

  it("retains the feed header without declaring an unacquired episode filter empty", async () => {
    renderDetail();
    expect(await screen.findByText("Episode 101")).toBeTruthy();
    const feedHeading = screen.getByRole("heading", {
      name: "6 Minute English",
    });
    const episodeSearch = screen.getByRole("searchbox");
    const finished = screen.getByRole("button", { name: "Finished" });
    const refresh = screen.getByRole("button", { name: "Refresh podcast" });
    const pending = createDeferred<typeof finishedFeedDetailResponse>();
    mocks.getFeedDetail.mockImplementation(
      (_id, _limit, _offset, _query, filter) =>
        filter === "finished"
          ? pending.promise
          : Promise.resolve(feedDetailResponse),
    );
    finished.focus();
    fireEvent.click(finished);
    expect(screen.getByRole("heading", { name: "6 Minute English" })).toBe(
      feedHeading,
    );
    expect(screen.getByRole("searchbox")).toBe(episodeSearch);
    expect(document.activeElement).toBe(finished);
    expect(finished.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Refresh podcast" })).toBe(
      refresh,
    );
    expect(screen.queryByText("Episode 101")).toBeNull();
    expect(screen.queryByRole("status", { name: /Loading/ })).toBeNull();
    await waitFor(() =>
      expect(mocks.getFeedDetail).toHaveBeenCalledWith(
        2,
        50,
        0,
        "",
        "finished",
      ),
    );
    expect(await screen.findByRole("status", { name: /Loading/ })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "6 Minute English" })).toBe(
      feedHeading,
    );
    expect(screen.queryByText(/No .*episodes/i)).toBeNull();
    await act(async () =>
      pending.resolve({
        ...finishedFeedDetailResponse,
        episodes: [],
        total_episodes: 0,
      }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("status", { name: /Loading/ })).toBeNull(),
    );
    expect(screen.getByText(/No .*episodes/i)).toBeTruthy();
  });

  it("shows the cached filtered detail while its remote refresh is in flight", async () => {
    const pendingFilteredLoad =
      createDeferred<typeof finishedFeedDetailResponse>();
    mocks.getFeedDetail.mockResolvedValue(finishedFeedDetailResponse);
    await business.runtime.synchronize(
      podcastFeedLocalResource(cacheFixture.request, {
        feedId: 2,
        query: "",
        filter: "finished",
        limit: 50,
      }),
      true,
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
          <Route
            path="/player/podcast/101"
            element={<div>Intensive player</div>}
          />
        </Routes>
      </MemoryRouter>,
    );
  }

  it("refreshes a subscribed feed from the publisher once and reloads the episode list", async () => {
    const pending = createDeferred<{ new_episodes: number }>();
    const refresh = vi
      .spyOn(domainPodcastApi, "refreshFeed")
      .mockReturnValue(pending.promise);
    renderDetail();
    const button = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Refresh podcast",
    });
    act(() => {
      button.click();
      button.click();
    });
    expect(refresh).toHaveBeenCalledExactlyOnceWith(2, {
      signal: expect.any(AbortSignal),
    });
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(screen.queryByRole("button", { name: /Subscribe to/ })).toBeNull();
    expect(screen.getByText("Episode 101")).toBeTruthy();

    const { episodes } = feedDetailResponse;
    mocks.getFeedDetail.mockResolvedValue({
      ...feedDetailResponse,
      episodes: [
        { ...episodes[0], id: 102, guid: "episode-102", title: "Episode 102" },
        ...episodes,
      ],
      total_episodes: 2,
    });
    await act(async () => pending.resolve({ new_episodes: 1 }));
    expect(await screen.findByText("Episode 102")).toBeTruthy();
    expect(button.disabled).toBe(false);
    expect(mocks.addToast).toHaveBeenCalledWith(
      "Found 1 new episode",
      "success",
    );
  });

  it("offers a neutral subscribe icon in the channel card rather than the page header", async () => {
    const unsubscribedFeed = { ...feedDetailResponse, is_subscribed: false };
    mocks.getFeedDetail.mockResolvedValue(unsubscribedFeed);
    const getFeed = vi.spyOn(domainPodcastApi, "getFeed");
    const pending = createDeferred<unknown>();
    mocks.subscribeToPodcast.mockReturnValue(pending.promise);
    renderDetail();

    const button = await screen.findByRole("button", {
      name: "Subscribe to 6 Minute English",
    });
    expect(button.closest("header")).toBeNull();
    expect(screen.getByTestId("podcast-feed-info-card").contains(button)).toBe(
      true,
    );
    for (const token of [
      "end-3",
      "top-3",
      "rounded-full",
      "border-border-default",
      "bg-surface-raised",
      "text-text-secondary",
      "hover:bg-surface-raisedHover",
    ]) {
      expect(button.className).toContain(token);
    }
    expect(button.className).not.toMatch(
      /bg-surface-inverse|text-text-inverse|shadow/,
    );
    expect(
      screen.queryByRole("button", { name: "Refresh podcast" }),
    ).toBeNull();
    expect(
      screen.getAllByRole("button", { name: /Subscribe to/ }),
    ).toHaveLength(1);
    expect(screen.queryByText("Subscribe")).toBeNull();

    fireEvent.click(button);
    await waitFor(() =>
      expect(mocks.subscribeToPodcast).toHaveBeenCalledOnce(),
    );
    expect(mocks.subscribeToPodcast).toHaveBeenCalledWith(
      feedDetailResponse.feed.rss_url,
      { id: 2, title: "6 Minute English" },
    );
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(button.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(button);
    expect(mocks.subscribeToPodcast).toHaveBeenCalledOnce();

    const reload = createDeferred<typeof feedDetailResponse>();
    mocks.getFeedDetail.mockReturnValue(reload.promise);
    await act(async () => pending.resolve(feedDetailResponse.feed));
    expect(
      (
        screen.getByRole("button", {
          name: "Subscribed to 6 Minute English",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(getFeed).not.toHaveBeenCalled();
    await act(async () => reload.resolve(feedDetailResponse));
    expect(mocks.addToast).toHaveBeenCalledWith(
      "Subscribed successfully",
      "success",
    );
  });

  it("keeps the channel-card subscribe action available after a failed subscription", async () => {
    const unsubscribedFeed = { ...feedDetailResponse, is_subscribed: false };
    mocks.getFeedDetail.mockResolvedValue(unsubscribedFeed);
    vi.spyOn(domainPodcastApi, "getFeed").mockResolvedValue(unsubscribedFeed);
    const error = new Error("private provider stack https://secret.test/token");
    mocks.subscribeToPodcast.mockRejectedValueOnce(error);
    renderDetail();

    fireEvent.click(
      await screen.findByRole("button", { name: /Subscribe to/ }),
    );
    await waitFor(() => expect(mocks.addToast).toHaveBeenCalled());
    expect(mocks.addToast.mock.calls[0]?.[0]).not.toContain(error.message);
    expect(mocks.addToast.mock.calls[0]?.[1]).toBe("error");
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: /Subscribe to/ })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
  });

  it("offers a retry for failed episode loading without asking the user to subscribe again", async () => {
    const failed = {
      ...feedDetailResponse,
      feed: {
        ...feedDetailResponse.feed,
        episode_import_status: "failed" as const,
      },
      episodes: [],
      total_episodes: 0,
    };
    const pendingFeed = {
      ...failed.feed,
      episode_import_status: "pending" as const,
    };
    mocks.getFeedDetail.mockResolvedValue(failed);
    const retry = vi
      .spyOn(domainPodcastApi, "retryEpisodeImport")
      .mockImplementation(async () => {
        mocks.getFeedDetail.mockResolvedValue({ ...failed, feed: pendingFeed });
        return pendingFeed;
      });
    renderDetail();

    expect(await screen.findByText("Couldn’t load episodes")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Refresh podcast" }),
    ).toBeNull();
    expect(
      screen.queryByText("No episodes available in this feed."),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Loading episodes…")).toBeTruthy();
    expect(retry).toHaveBeenCalledWith(2, { signal: expect.any(AbortSignal) });
    expect(mocks.subscribeToPodcast).not.toHaveBeenCalled();
  });

  it("restores committed content and progress after SQLite reopen while all remote reads remain pending", async () => {
    mocks.getFeedDetail.mockResolvedValue(finishedFeedDetailResponse);
    const view = renderDetail();
    expect(await screen.findByText("Episode 101")).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByTestId("episode-position").textContent).toBe("360"),
    );
    view.unmount();
    unregisterPodcast();
    cacheFixture.queries.dispose();
    cacheFixture.cache.dispose();
    cacheFixture.nowOffset = 16 * 60_000;
    cacheFixture.cache = new ClientReadCache(createMemoryCacheStorage(), {
      now: () => Date.now() + cacheFixture.nowOffset,
    });
    cacheFixture.cache.setScope(scope);
    await business.reopen(cacheFixture.cache, false);
    unregisterPodcast = registerPodcastPreparation(
      business.runtime,
      cacheFixture.request,
    );
    cacheFixture.queries = createClientReadQueryClient(cacheFixture.cache);
    const pending = createDeferred<Response>();
    cacheFixture.request.mockClear().mockImplementation(() => pending.promise);
    renderDetail();
    expect(await screen.findByText("Episode 101")).toBeTruthy();
    expect(screen.getByTestId("episode-position").textContent).toBe("360");
    expect(screen.queryByRole("button", { name: /Subscribe to/ })).toBeNull();
    expect(screen.queryByText(/Loading podcast/i)).toBeNull();
    // Committed progress has no HTTP preview TTL. Playback still resolves its
    // independent live/download authority, rather than borrowing this cursor.
    expect(cacheFixture.request).not.toHaveBeenCalledWith(
      expect.stringContaining("/feed/2?"),
      expect.anything(),
    );
  });

  it("opens a verified private transcript without a live episode or jobs preflight", async () => {
    const pending = createDeferred<number[]>();
    const ready = vi.fn(() => pending.promise);
    vi.stubGlobal("noQuitLingoDesktop", {
      connectedOnly: true,
      podcastTranscription: { ready },
    });
    vi.spyOn(authService, "getVerifiedLocalSubject").mockResolvedValue(
      "reader",
    );
    mocks.usePodcast.mockReturnValue({
      ...mocks.usePodcast(),
      offlineEpisodes: new Set([101]),
    });
    renderDetail();
    await waitFor(() => expect(ready).toHaveBeenCalledWith(scope, [101]));
    await act(async () => pending.resolve([101]));
    fireEvent.click(
      await screen.findByRole("button", { name: /enter intensive listening/i }),
    );
    expect(await screen.findByText("Intensive player")).toBeTruthy();
    expect(resolvePodcastReadAction).not.toHaveBeenCalled();
    expect(
      cacheFixture.request.mock.calls.some(([path]) =>
        path.includes("transcription-jobs"),
      ),
    ).toBe(false);
  });

  it("opens a ready Cloud transcript without a generation preflight", async () => {
    mocks.getFeedDetail.mockResolvedValue({
      ...feedDetailResponse,
      episodes: [
        { ...feedDetailResponse.episodes[0], transcript_status: "completed" },
      ],
    });
    vi.mocked(resolvePodcastReadAction).mockRejectedValue(
      new TypeError("offline"),
    );

    renderDetail();
    fireEvent.click(
      await screen.findByRole("button", { name: /enter intensive listening/i }),
    );

    expect(await screen.findByText("Intensive player")).toBeTruthy();
    expect(resolvePodcastReadAction).not.toHaveBeenCalled();
  });

  it.each(["completed", "failed"])(
    "removes stale ready status when a %s job has no publication",
    async (status) => {
      mocks.getFeedDetail.mockResolvedValue({
        ...feedDetailResponse,
        episodes: [
          { ...feedDetailResponse.episodes[0], transcript_status: "completed" },
        ],
      });
      const batch = createDeferred<Response>();
      const request = cacheFixture.request.getMockImplementation()!;
      cacheFixture.request.mockImplementation(
        (path: string, init: RequestInit) =>
          path.includes("transcription-jobs/batch")
            ? batch.promise
            : request(path, init),
      );
      renderDetail();
      await screen.findByRole("button", { name: /enter intensive listening/i });
      batch.resolve(
        Response.json({
          jobs: { 101: { id: "empty", episode_id: 101, status } },
          transcripts: { 101: { revision: "missing", available: false } },
        }),
      );
      expect(
        await screen.findByRole("button", {
          name:
            status === "failed"
              ? /retry/i
              : "Generate transcript for intensive listening",
        }),
      ).toBeTruthy();
    },
  );

  it("marks a transcript request busy immediately and clears it after a failed preflight", async () => {
    const pending =
      createDeferred<Awaited<ReturnType<typeof resolvePodcastReadAction>>>();
    vi.mocked(resolvePodcastReadAction).mockReturnValue(pending.promise);
    renderDetail();
    const prepare = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Generate transcript for intensive listening",
    });
    act(() => {
      prepare.click();
      prepare.click();
    });
    expect(prepare.disabled).toBe(true);
    expect(prepare.getAttribute("aria-busy")).toBe("true");
    expect(resolvePodcastReadAction).toHaveBeenCalledTimes(1);
    expect(mocks.addToast).not.toHaveBeenCalled();

    await act(async () => pending.reject(new Error("offline")));
    expect(prepare.disabled).toBe(false);
    expect(prepare.hasAttribute("aria-busy")).toBe(false);
    expect(mocks.addToast).toHaveBeenCalledWith(expect.any(String), "error");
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

  it.each([false, true])(
    "does not play after access denial during preflight, even after readmission=%s",
    async (readmit) => {
      const pending =
        createDeferred<Awaited<ReturnType<typeof resolvePodcastReadAction>>>();
      vi.mocked(resolvePodcastReadAction).mockReturnValue(pending.promise);
      renderDetail();
      await screen.findByText("Episode 101");
      fireEvent.click(screen.getByRole("button", { name: "Play episode" }));
      await waitFor(() =>
        expect(resolvePodcastReadAction).toHaveBeenCalledOnce(),
      );
      cacheFixture.request.mockResolvedValue(
        new Response(null, { status: 403 }),
      );
      fireEvent.click(
        screen.getAllByRole("button", { name: "Unfinished" })[0]!,
      );
      await screen.findByRole("heading", { name: "Podcast unavailable" });
      expect(screen.queryByText("Episode 101")).toBeNull();
      if (readmit) {
        cacheFixture.request.mockImplementation(async () =>
          businessJson(feedDetailResponse),
        );
        fireEvent.click(screen.getByRole("button", { name: "Try again" }));
        await screen.findByText("Episode 101");
      }
      await act(async () =>
        pending.resolve({
          episode: feedDetailResponse.episodes[0]!,
          startPosition: null,
        }),
      );
      expect(mocks.usePodcast().playEpisode).not.toHaveBeenCalled();
    },
  );
});
