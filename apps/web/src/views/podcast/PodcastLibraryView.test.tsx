// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import PodcastLibraryView from "./PodcastLibraryView";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  createCacheScope,
} from "@noquitlingo/shared/client-cache";
import { authFetch } from "../../api/auth";
import { createClientReadQueryClient } from "@noquitlingo/shared";
import { authService } from "@noquitlingo/api";
import {
  podcastSubscriptionsLocalResource,
  registerPodcastPreparation,
  unsubscribePodcastFeed,
} from "@noquitlingo/shared/local-data";
import {
  createWebLocalFixture,
  businessJson,
  type WebLocalFixture,
} from "../../test/localDataFixture";
const scope = createCacheScope("https://podcast.test", "account-test");
let business: WebLocalFixture;
let unregisterPodcast: () => void;

const mocks = vi.hoisted(() => ({
  getSubscriptions: vi.fn(),
  getRecentlyPlayed: vi.fn(),
  playEpisode: vi.fn(),
  resolveEpisode: vi.fn(),
  addToast: vi.fn(),
  cache: null as unknown as ClientReadCache,
  queries: null as unknown as ReturnType<typeof createClientReadQueryClient>,
}));

vi.mock(
  "../../components/CachedImage",
  () => import("../../test/uncachedImageViewMock"),
);

vi.mock("../../lib/webClientCache", () => ({
  getWebClientCache: () => mocks.cache,
  getWebClientReadQueryClient: () => mocks.queries.client,
}));
vi.mock("../../api/auth", async (importActual) => ({
  ...(await importActual<typeof import("../../api/auth")>()),
  authFetch: vi.fn(async (path: string) => {
    if (path === "/api/podcast/feeds") {
      const result = await mocks.getSubscriptions();
      return result instanceof Response ? result : businessJson(result);
    }
    if (path === "/api/podcast/recently-played")
      return businessJson(await mocks.getRecentlyPlayed());
    throw new Error(`Unexpected Library request: ${path}`);
  }),
}));

vi.mock("../../api/podcast", () => ({
  exportOPML: vi.fn(),
  getSubscriptions: mocks.getSubscriptions,
  importOPMLStreaming: vi.fn(),
  unsubscribeFromPodcast: vi.fn(),
}));

vi.mock("../../components/podcast/PodcastLayout", () => ({
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

vi.mock("../../context/GlobalContext", () => ({
  useGlobalState: () => ({
    state: { settings: { podcastProxyPlaybackEnabled: true } },
  }),
}));
vi.mock("../../context/PodcastContext", () => ({
  usePodcast: () => ({
    playEpisode: mocks.playEpisode,
    currentEpisode: null,
    resumeLoadedEpisode: () => false,
  }),
  usePodcastPlaybackProgress: () => ({ currentTime: 0, duration: 0 }),
}));
vi.mock("./resolvePodcastReadAction", () => ({
  resolvePodcastReadAction: mocks.resolveEpisode,
}));

vi.mock("../../components/ui", () => ({
  Dialog: ({ children, isOpen }: { children: ReactNode; isOpen?: boolean }) =>
    isOpen ? <div>{children}</div> : null,
  DialogButton: ({ children, ...props }: { children: ReactNode }) => (
    <button {...props}>{children}</button>
  ),
  useToast: () => ({ addToast: mocks.addToast }),
}));

vi.mock("../../utils/desktopBridge", () => ({
  isDesktopRuntime: () => false,
  pickFileFromDesktopDialog: vi.fn(),
  saveBlobWithDesktopDialog: vi.fn(),
  showDesktopNotification: vi.fn(),
}));

describe("PodcastLibraryView cover actions", () => {
  afterEach(() => {
    cleanup();
    unregisterPodcast();
    business.dispose();
    mocks.queries.dispose();
    mocks.cache.dispose();
    authService.setSessionScope(null);
    vi.restoreAllMocks();
  });

  beforeEach(async () => {
    mocks.cache = new ClientReadCache(createMemoryCacheStorage(), {
      now: () => Date.now(),
    });
    mocks.cache.setScope(scope);
    authService.setSessionScope(scope);
    mocks.queries = createClientReadQueryClient(mocks.cache);
    business = await createWebLocalFixture(mocks.cache);
    unregisterPodcast = registerPodcastPreparation(business.runtime, authFetch);
    mocks.getSubscriptions.mockReset().mockResolvedValue([
      {
        author: "Host",
        episode_count: 3,
        id: 7,
        image_url: "https://example.com/podcast.jpg",
        title: "Library Podcast",
      },
    ]);
    mocks.getRecentlyPlayed.mockReset().mockResolvedValue([]);
    mocks.playEpisode.mockReset();
    mocks.addToast.mockReset();
    mocks.resolveEpisode.mockReset();
    window.localStorage.clear();
  });

  it("gives an empty subscription library discovery and OPML import without empty-count controls", async () => {
    mocks.getSubscriptions.mockResolvedValue([]);
    render(
      <MemoryRouter>
        <PodcastLibraryView />
      </MemoryRouter>,
    );

    const empty = await screen.findByRole("region", {
      name: "No subscriptions yet",
    });
    expect(
      within(empty).getByRole("button", { name: "Find podcasts" }),
    ).toBeTruthy();
    expect(
      within(empty)
        .getByLabelText("Choose a podcast subscription file")
        .getAttribute("accept"),
    ).toBe(".opml,.xml");
    expect(
      screen.queryByRole("button", { name: "Export podcast subscriptions" }),
    ).toBeNull();
  });

  const recentItem = {
    episode: {
      id: 701,
      title: "Continue Episode",
      audio_url: "https://example.com/old.mp3",
      duration_seconds: 600,
      position_seconds: 120,
      is_finished: false,
    },
    feed: { id: 7, title: "Library Podcast" },
  };

  it.each([{ recentRows: [] }, { recentRows: [recentItem] }])(
    "settles Continue Listening before revealing the subscription grid: $recentRows",
    async ({ recentRows }) => {
      let finishFeeds!: () => void;
      let finishRecent!: () => void;
      mocks.getSubscriptions.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishFeeds = () =>
              resolve([{ id: 7, title: "Library Podcast", episode_count: 3 }]);
          }),
      );
      // Background preparation may reread history after the held first read.
      // It must see the same library, not the default empty history.
      mocks.getRecentlyPlayed.mockResolvedValue(recentRows);
      mocks.getRecentlyPlayed.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishRecent = () => resolve(recentRows);
          }),
      );
      render(
        <MemoryRouter>
          <PodcastLibraryView />
        </MemoryRouter>,
      );
      await waitFor(() => {
        expect(finishFeeds).toBeTypeOf("function");
        expect(finishRecent).toBeTypeOf("function");
      });
      await act(async () => finishFeeds());
      expect(
        screen.queryByRole("link", { name: /Library Podcast/ }),
      ).toBeNull();
      await act(async () => finishRecent());
      expect(
        await screen.findByRole("link", { name: /Library Podcast/ }),
      ).not.toBeNull();
      expect(screen.queryByText("Continue Episode") !== null).toBe(
        recentRows.length > 0,
      );
    },
  );

  it.each([false, true])(
    "keeps a restored Continue result visible through a pending refresh (populated=%s)",
    async (populated) => {
      mocks.getRecentlyPlayed.mockResolvedValue(populated ? [recentItem] : []);
      const view = render(
        <MemoryRouter>
          <PodcastLibraryView />
        </MemoryRouter>,
      );
      await screen.findByRole("link", { name: /Library Podcast/ });
      view.unmount();
      unregisterPodcast();
      mocks.queries.dispose();
      mocks.cache.dispose();
      mocks.cache = new ClientReadCache(createMemoryCacheStorage());
      mocks.cache.setScope(scope);
      await business.reopen(mocks.cache, true);
      mocks.queries = createClientReadQueryClient(mocks.cache);
      unregisterPodcast = registerPodcastPreparation(
        business.runtime,
        authFetch,
      );
      let finishRecent!: (value: unknown[]) => void;
      mocks.getRecentlyPlayed.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishRecent = resolve;
          }),
      );
      render(
        <MemoryRouter>
          <PodcastLibraryView />
        </MemoryRouter>,
      );
      await waitFor(() => expect(finishRecent).toBeTypeOf("function"));
      const card = screen.getByRole("link", { name: /Library Podcast/ });
      const resume = screen.queryByRole("button", { name: /Continue Episode/ });
      expect(resume !== null).toBe(populated);
      expect(screen.queryByRole("status", { name: /Loading/ })).toBeNull();
      await act(async () => finishRecent(populated ? [recentItem] : []));
      expect(screen.getByRole("link", { name: /Library Podcast/ })).toBe(card);
      expect(screen.queryByRole("button", { name: /Continue Episode/ })).toBe(
        resume,
      );
    },
  );

  it("keeps the library available when Continue fails and supports retry", async () => {
    mocks.getRecentlyPlayed.mockRejectedValueOnce(
      new Error("private-server-detail"),
    );
    render(
      <MemoryRouter>
        <PodcastLibraryView />
      </MemoryRouter>,
    );
    await screen.findByRole("link", { name: /Library Podcast/ });
    expect(
      screen.getByText("We couldn't load Continue Listening. Try again."),
    ).not.toBeNull();
    expect(screen.queryByText(/private-server-detail/)).toBeNull();
    mocks.getRecentlyPlayed.mockResolvedValueOnce([recentItem]);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByRole("button", { name: /Continue Episode/ });
  });

  it("withdraws retained cards after a background denial until a valid subscription refresh", async () => {
    const renderLibrary = () =>
      render(
        <MemoryRouter>
          <PodcastLibraryView />
        </MemoryRouter>,
      );
    const view = renderLibrary();
    await screen.findByRole("link", { name: /Library Podcast/ });
    const subscriptions = podcastSubscriptionsLocalResource(
      authFetch,
      business.runtime,
    );
    mocks.getSubscriptions.mockResolvedValueOnce(
      new Response(null, { status: 403 }),
    );
    await act(async () => {
      await expect(
        business.runtime.synchronize(subscriptions, true),
      ).rejects.toMatchObject({ code: "forbidden" });
    });
    expect(screen.queryByRole("link", { name: /Library Podcast/ })).toBeNull();
    expect(
      (await subscriptions.read(await business.runtime.context())).data,
    ).toEqual([expect.objectContaining({ title: "Library Podcast" })]);

    view.unmount();
    renderLibrary();
    expect(
      await screen.findByRole("heading", {
        name: "Podcast library unavailable",
      }),
    ).not.toBeNull();
    const refresh = screen.getByRole("button", {
      name: "Refresh podcast library",
    });
    mocks.getSubscriptions.mockResolvedValueOnce({ invalid: true });
    fireEvent.click(refresh);
    await waitFor(() => expect(mocks.addToast).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("link", { name: /Library Podcast/ })).toBeNull();

    mocks.getSubscriptions.mockResolvedValueOnce([
      { id: 7, title: "Reauthorized Podcast" },
    ]);
    fireEvent.click(refresh);
    expect(
      await screen.findByRole("link", { name: /Reauthorized Podcast/ }),
    ).not.toBeNull();
    expect(
      screen.queryByRole("heading", { name: "Podcast library unavailable" }),
    ).toBeNull();
  });

  it("keeps the subscription layout and gives an info notice for an explicit refresh failure", async () => {
    render(
      <MemoryRouter>
        <PodcastLibraryView />
      </MemoryRouter>,
    );
    const card = await screen.findByRole("link", { name: /Library Podcast/ });
    mocks.getSubscriptions.mockRejectedValueOnce(
      new Error("private refresh detail"),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh podcast library" }),
    );
    await waitFor(() =>
      expect(mocks.addToast).toHaveBeenCalledWith(
        expect.any(String),
        "info",
        4500,
      ),
    );
    expect(mocks.addToast).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("link", { name: /Library Podcast/ })).toBe(card);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(mocks.addToast.mock.calls.flat()).not.toContain(
      "private refresh detail",
    );
  });

  it("settles a retired explicit library refresh without notifying the next account", async () => {
    render(
      <MemoryRouter>
        <PodcastLibraryView />
      </MemoryRouter>,
    );
    await screen.findByRole("link", { name: /Library Podcast/ });
    let finish!: (rows: unknown[]) => void;
    mocks.getSubscriptions.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh podcast library" }),
    );
    await waitFor(() => expect(finish).toBeTypeOf("function"));
    mocks.getSubscriptions.mockResolvedValue([
      { id: 8, title: "Next account podcast", episode_count: 1 },
    ]);
    await act(async () => {
      const nextScope = createCacheScope(
        "https://podcast.test",
        "account-next",
      );
      authService.setSessionScope(nextScope);
      mocks.cache.setScope(nextScope);
      finish([{ id: 7, title: "Old account podcast", episode_count: 3 }]);
    });
    await screen.findByRole("link", { name: /Next account podcast/ });
    expect(
      screen.queryByRole("link", { name: /Old account podcast/ }),
    ).toBeNull();
    expect(mocks.addToast).not.toHaveBeenCalled();
  });

  it("retires the previous account's Continue preview before a new account read finishes", async () => {
    mocks.getRecentlyPlayed.mockResolvedValueOnce([recentItem]);
    render(
      <MemoryRouter>
        <PodcastLibraryView />
      </MemoryRouter>,
    );
    await screen.findByRole("button", { name: /Continue Episode/ });
    let finishRecent!: (value: unknown[]) => void;
    mocks.getRecentlyPlayed.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRecent = resolve;
        }),
    );
    await act(async () => {
      const nextScope = createCacheScope(
        "https://podcast.test",
        "account-other",
      );
      authService.setSessionScope(nextScope);
      mocks.cache.setScope(nextScope);
    });
    expect(
      screen.queryByRole("button", { name: /Continue Episode/ }),
    ).toBeNull();
    await waitFor(() => expect(finishRecent).toBeTypeOf("function"));
    await act(async () => finishRecent([]));
    await screen.findByRole("link", { name: /Library Podcast/ });
    expect(
      screen.queryByRole("button", { name: /Continue Episode/ }),
    ).toBeNull();
  });

  it("resolves current playback rather than starting from a cached Continue URL or cursor", async () => {
    mocks.getRecentlyPlayed.mockResolvedValue([recentItem]);
    const currentEpisode = {
      ...recentItem.episode,
      audio_url: "https://example.com/current.mp3",
      position_seconds: 300,
    };
    mocks.resolveEpisode.mockResolvedValue({
      episode: currentEpisode,
      startPosition: null,
    });
    render(
      <MemoryRouter>
        <PodcastLibraryView />
      </MemoryRouter>,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /Continue Episode/ }),
    );
    await waitFor(() =>
      expect(mocks.playEpisode).toHaveBeenCalledWith(
        currentEpisode,
        recentItem.feed,
        null,
        null,
        expect.objectContaining({ entryPoint: "continue_listening" }),
      ),
    );
    expect(mocks.resolveEpisode).toHaveBeenCalledWith(
      expect.objectContaining({ id: 701, audio_url: "" }),
      expect.objectContaining({
        expectedScope: scope,
        allowDownloadedAudio: true,
        proxyPlaybackEnabled: true,
      }),
    );
  });

  it("does not start a pending Continue action after leaving Library", async () => {
    mocks.getRecentlyPlayed.mockResolvedValue([recentItem]);
    let resolvePlayback!: (value: {
      episode: typeof recentItem.episode;
      startPosition: null;
    }) => void;
    mocks.resolveEpisode.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePlayback = resolve;
        }),
    );
    const view = render(
      <MemoryRouter>
        <PodcastLibraryView />
      </MemoryRouter>,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /Continue Episode/ }),
    );
    view.unmount();
    await act(async () =>
      resolvePlayback({ episode: recentItem.episode, startPosition: null }),
    );
    expect(mocks.playEpisode).not.toHaveBeenCalled();
    expect(mocks.resolveEpisode.mock.calls[0][1].signal.aborted).toBe(true);
  });

  it("keeps the cover menu separate from the feed link and confirms unsubscribe in a compact dialog", async () => {
    render(
      <MemoryRouter>
        <PodcastLibraryView />
      </MemoryRouter>,
    );

    const optionsButton = await screen.findByLabelText(
      "Podcast options for Library Podcast",
    );
    expect(
      screen.getByRole("heading", { level: 1, name: "Podcasts" }),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();

    const action = { name: "Unsubscribe from Library Podcast" };
    expect(screen.queryByRole("button", action)).toBeNull();
    fireEvent.click(optionsButton);

    expect(optionsButton.getAttribute("aria-expanded")).toBe("true");
    const unsubscribeButton = screen.getByRole("button", action);
    const feedLink = screen.getByRole("link", { name: /Library Podcast/ });
    expect(feedLink.contains(unsubscribeButton)).toBe(false);

    fireEvent.keyDown(unsubscribeButton, { key: "Escape" });
    expect(optionsButton.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", action)).toBeNull();

    fireEvent.click(optionsButton);
    fireEvent.click(screen.getByRole("button", action));
    const dialog = screen.getByRole("dialog", {
      name: "Unsubscribe from podcast?",
    });
    expect(dialog.getAttribute("data-dialog-presentation")).toBe("compact");
    expect(dialog.textContent).toContain("Library Podcast");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("link", { name: /Library Podcast/ })).toBe(
      feedLink,
    );
  });

  it("hides a removed channel's saved Continue episode before history refresh", async () => {
    const remainingFeed = { id: 8, title: "Another Podcast" };
    mocks.getSubscriptions.mockResolvedValue([recentItem.feed, remainingFeed]);
    mocks.getRecentlyPlayed.mockResolvedValue([
      recentItem,
      {
        feed: remainingFeed,
        episode: { ...recentItem.episode, id: 801, title: "Remaining episode" },
      },
    ]);
    render(
      <MemoryRouter>
        <PodcastLibraryView />
      </MemoryRouter>,
    );

    await screen.findByText("Continue Episode");
    mocks.getSubscriptions.mockResolvedValue([remainingFeed]);
    await act(async () => {
      await unsubscribePodcastFeed(7, async () => undefined, authFetch);
    });
    await waitFor(() =>
      expect(screen.queryByText("Continue Episode")).toBeNull(),
    );
    expect(screen.getByText("Remaining episode")).not.toBeNull();
    expect(mocks.getRecentlyPlayed).toHaveBeenCalledTimes(1);
  });

  it("reuses the feed thumbnail only for matching original Continue artwork", async () => {
    const sharedOriginal = "https://example.com/show.jpg";
    const coverFeed = {
      ...recentItem.feed,
      artwork: {
        image_url: sharedOriginal,
        thumbnail_url: "https://example.com/feed-thumb.jpg",
      },
    };
    const duplicateThumb = "https://example.com/shared-episode-thumb.jpg";
    const uniqueThumb = "https://example.com/different-episode-thumb.jpg";
    mocks.getRecentlyPlayed.mockResolvedValue([
      {
        feed: coverFeed,
        episode: {
          ...recentItem.episode,
          artwork: { image_url: sharedOriginal, thumbnail_url: duplicateThumb },
        },
      },
      {
        feed: coverFeed,
        episode: {
          ...recentItem.episode,
          id: 702,
          title: "Distinct artwork episode",
          artwork: {
            image_url: "https://example.com/different.jpg",
            thumbnail_url: uniqueThumb,
          },
        },
      },
    ]);
    mocks.getSubscriptions.mockResolvedValue([
      { ...recentItem.feed, episode_count: 2 },
    ]);
    render(
      <MemoryRouter>
        <PodcastLibraryView />
      </MemoryRouter>,
    );

    const shared = await screen.findByRole("button", {
      name: /Continue Episode/,
    });
    const distinct = await screen.findByRole("button", {
      name: /Distinct artwork episode/,
    });
    await waitFor(() => {
      expect(shared.querySelector("img")?.getAttribute("src")).toBe(
        "https://example.com/feed-thumb.jpg",
      );
      expect(distinct.querySelector("img")?.getAttribute("src")).toBe(
        uniqueThumb,
      );
    });
    fireEvent.error(shared.querySelector("img")!);
    await waitFor(() =>
      expect(shared.querySelector("img")?.getAttribute("src")).toBe(
        duplicateThumb,
      ),
    );
  });

  it("limits concurrent artwork requests so podcast navigation stays responsive", async () => {
    mocks.getSubscriptions.mockResolvedValue(
      Array.from({ length: 8 }, (_, index) => ({
        author: `Host ${index}`,
        episode_count: index + 1,
        id: index + 1,
        image_url: `https://example.com/podcast-${index}.jpg`,
        title: `Library Podcast ${index}`,
      })),
    );

    const { container } = render(
      <MemoryRouter>
        <PodcastLibraryView />
      </MemoryRouter>,
    );

    await screen.findByText("8 subscriptions");

    await waitFor(() => {
      expect(container.querySelectorAll("img[src]")).toHaveLength(3);
    });

    const initiallyLoadedUrls = Array.from(
      container.querySelectorAll<HTMLImageElement>("img[src]"),
      (image) => image.src,
    );
    fireEvent.load(container.querySelector("img[src]") as HTMLImageElement);

    await waitFor(() => {
      const currentUrls = Array.from(
        container.querySelectorAll<HTMLImageElement>("img[src]"),
        (image) => image.src,
      );
      expect(currentUrls).toHaveLength(4);
      expect(currentUrls).not.toEqual(initiallyLoadedUrls);
    });
  });

  it("shows the saved subscription before a pending refresh and then replaces it with fresh data", async () => {
    await business.runtime.synchronize(
      podcastSubscriptionsLocalResource(authFetch),
      true,
    );
    business.runtime.requestRefresh();
    let resolve!: (data: unknown[]) => void;
    mocks.getSubscriptions.mockImplementationOnce(
      () =>
        new Promise<unknown[]>((done) => {
          resolve = done;
        }),
    );
    render(
      <MemoryRouter>
        <PodcastLibraryView />
      </MemoryRouter>,
    );
    await screen.findByText("Library Podcast");
    await waitFor(() => expect(resolve).toEqual(expect.any(Function)));
    await act(async () =>
      resolve([
        { id: 7, title: "Updated Podcast", rss_url: "https://feed.test/rss" },
      ]),
    );
    await screen.findByText("Updated Podcast");
    expect(screen.queryByText("Library Podcast")).toBeNull();
  });
});
