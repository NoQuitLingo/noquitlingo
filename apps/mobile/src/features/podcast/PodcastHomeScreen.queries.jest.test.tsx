import React from "react";
import {
  QueryClient,
  QueryClientProvider,
  onlineManager,
} from "@tanstack/react-query";
import {
  act,
  cleanupAsync,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { podcastApi, apiGet, apiPost } from "@lumoralingo/api";
import { renderWithProviders as render } from "../../test/renderWithProviders";
import {
  createMobileLocalFixture,
  type MobileLocalFixture,
} from "../../test/localDataFixture";
import {
  podcastPlaylistsLocalResource,
  podcastFavoritesLocalResource,
  ingestPodcastRecords,
  podcastLibraryEpisodesLocalResource,
  readPodcastLibraryEpisodes,
} from "@lumoralingo/shared/local-data";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  createCacheScope,
} from "@lumoralingo/shared/client-cache";
import { PodcastHomeScreen } from "./screens/PodcastHomeScreen";
import { refreshMobileQueryConnectivity } from "../../lib/queryLifecycle";
import { resolvePodcastReadAction } from "./resolvePodcastReadAction";
import { downloadService } from "../../services/DownloadService";
let fixture: MobileLocalFixture;
const accountA = createCacheScope("https://api.test", "account-a");
jest.mock("./resolvePodcastReadAction", () => ({
  resolvePodcastReadAction: jest.fn(),
}));

let mockCache: ClientReadCache;
let mockStorage: ReturnType<typeof createMemoryCacheStorage>;
jest.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => mockCache,
}));
const mockParams = { tab: "search" };
let mockScope: string | null = "account-a";
let mockSubscriptionsLoaded = false;
let mockRecentlyPlayedLoading = false;
let mockRecentlyPlayed: Array<{
  episode: {
    id: number;
    title: string;
    duration_seconds: number;
    position_seconds: number;
  };
  feed: { id: number; title: string };
}> = [];
let mockSubscriptionFeeds: Array<{ id: number; title: string }> = [];
const mockRouter = { setParams: jest.fn(), push: jest.fn() };
const mockRefetchSubscriptions = jest.fn();
const mockRefetchRecent = jest.fn();
const mockRevalidateRecent = jest.fn();
const mockOpenIntensive = jest.fn();
const mockLibraryRender = jest.fn();
const mockDownloads = { downloads: {}, activeDownloads: {} };
const mockPlayback = {
  currentEpisode: null,
  isPlaying: false,
  isBuffering: false,
};

jest.mock(
  "lucide-react-native",
  () =>
    new Proxy(
      {},
      {
        get: (_target, name) => (name === "__esModule" ? true : () => null),
      },
    ),
);
jest.mock("expo-router", () => ({
  useLocalSearchParams: () => mockParams,
  useRouter: () => mockRouter,
  useFocusEffect: () => undefined,
}));
jest.mock("@lumoralingo/api", () => ({
  ...jest.requireActual("@lumoralingo/api"),
  apiGet: jest.fn(),
  apiPost: jest.fn(),
  authService: { captureRuntimeGuard: () => () => true },
  ApiError: class ApiError extends Error {},
  podcastApi: {
    getTrending: jest.fn(),
    getCategories: jest.fn(),
    getFavorites: jest.fn(),
    search: jest.fn(),
    getRecentlyPlayed: jest.fn(async () => []),
    getPlaylists: jest.fn(),
    getEpisodesBatch: jest.fn(async () => []),
  },
}));
jest.mock("@lumoralingo/store", () => ({
  useDownloadStore: Object.assign(
    (selector: (state: typeof mockDownloads) => unknown) =>
      selector(mockDownloads),
    { getState: () => mockDownloads },
  ),
  usePodcastStore: (selector: (state: typeof mockPlayback) => unknown) =>
    selector(mockPlayback),
  selectCurrentEpisode: (state: typeof mockPlayback) => state.currentEpisode,
  selectIsPlaying: (state: typeof mockPlayback) => state.isPlaying,
}));
jest.mock("../../lib/queryLifecycle", () => ({
  refreshMobileQueryConnectivity: jest.fn(),
}));
jest.mock("../../lib/useActiveMobilePersistenceScopeKey", () => ({
  useActiveMobilePersistenceScopeKey: () => mockScope,
}));
jest.mock("./recentlyPlayedQueries", () => ({
  useMobilePodcastRecentlyPlayed: () => ({
    data: mockRecentlyPlayed,
    isLoading: mockRecentlyPlayedLoading,
    revalidate: mockRevalidateRecent,
    refetch: mockRefetchRecent,
  }),
}));
jest.mock("./subscriptionQueries", () => ({
  useMobilePodcastSubscriptions: () => ({
    feeds: mockSubscriptionFeeds,
    hasLoaded: Boolean(mockScope) && mockSubscriptionsLoaded,
    refetch: mockRefetchSubscriptions,
  }),
}));
jest.mock("../../services/DownloadService", () => ({
  downloadService: { downloadEpisode: jest.fn() },
}));
jest.mock("../../lib/mmkvStorage", () => ({
  mobileStorageAsync: { getItem: async () => "true" },
}));
jest.mock("../../lib/persistenceScope", () => ({
  resolveScopedPersistenceKey: async () => "scoped",
}));
jest.mock("../../utils/podcastFeedAccess", () => ({
  getPodcastFeedAccessCounts: async () => ({}),
  sortPodcastFeedsByAccessCount: <T,>(feeds: T[]) => feeds,
}));
jest.mock("../../utils/navHelpers", () => ({
  resolveAssetUrl: (value: string) => value,
}));
jest.mock("./usePodcastIntensiveListeningAction", () => ({
  usePodcastIntensiveListeningAction: () => ({
    openIntensiveListening: mockOpenIntensive,
  }),
}));
jest.mock("./PodcastCards", () => {
  const { Text } = require("react-native");
  return {
    PodcastDiscoveryCard: ({ item }: { item: { title: string } }) => (
      <Text>{item.title}</Text>
    ),
    LibraryFeedCard: ({ item }: { item: { title: string } }) => {
      mockLibraryRender(item.title);
      return <Text>{item.title}</Text>;
    },
  };
});
jest.mock("./PodcastHomeSurfaces", () => {
  const { Text, Button } = require("react-native");
  return {
    PodcastHomeFavoriteEpisodeRow: ({
      title,
      onToggleDownload,
    }: {
      title: string;
      onToggleDownload: () => void;
    }) => (
      <>
        <Text>{title}</Text>
        <Button title={`Download ${title}`} onPress={onToggleDownload} />
      </>
    ),
  };
});
jest.mock("./PodcastArtworkImage", () => ({ PodcastArtworkImage: () => null }));
jest.mock("./PodcastDownloadTaskRow", () => ({
  PodcastDownloadTaskRow: () => null,
}));
jest.mock("./PodcastPlaylistList", () => {
  const { Text, View } = require("react-native");
  return {
    PodcastPlaylistList: ({
      playlists,
      coverImageUrls,
      coverCacheOnly,
    }: {
      playlists: { id: string; name: string }[];
      coverImageUrls: Record<string, string[]>;
      coverCacheOnly: boolean;
    }) => (
      <View>
        {!playlists.length ? <Text>No playlists yet</Text> : null}
        {playlists.map((playlist) => (
          <View key={playlist.id}>
            <Text>{playlist.name}</Text>
            <Text
              testID={`cover-${playlist.id}`}
              accessibilityHint={coverCacheOnly ? "cache-only" : "online"}
            >
              {coverImageUrls[playlist.id]?.join(",")}
            </Text>
          </View>
        ))}
      </View>
    ),
  };
});
jest.mock("./PodcastPlaylistModal", () => ({
  PodcastPlaylistModal: () => null,
}));
jest.mock("./PodcastPlaylistEditorSheet", () => ({
  PodcastPlaylistEditorSheet: () => null,
}));
jest.mock("./PodcastImportReportSurface", () => ({
  PodcastImportReportSurface: () => null,
}));
jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/",
  EncodingType: {},
}));
jest.mock("expo-document-picker", () => ({}));
jest.mock("expo-sharing", () => ({}));

let client: QueryClient;
function renderHome() {
  return render(
    <QueryClientProvider client={client}>
      <PodcastHomeScreen />
    </QueryClientProvider>,
  );
}
function selectTab(tab: string) {
  fireEvent.press(screen.getByTestId(`podcast-tab-${tab}`));
}

beforeEach(async () => {
  jest.clearAllMocks();
  jest.mocked(refreshMobileQueryConnectivity).mockReset();
  mockParams.tab = "search";
  mockScope = "account-a";
  mockSubscriptionsLoaded = false;
  mockRecentlyPlayedLoading = false;
  mockRecentlyPlayed = [];
  mockSubscriptionFeeds = [];
  onlineManager.setOnline(true);
  mockStorage = createMemoryCacheStorage();
  mockCache = new ClientReadCache(mockStorage);
  mockCache.setScope(accountA);
  fixture = await createMobileLocalFixture(mockCache);
  fixture.runtime.setAvailable(true);
  jest
    .mocked(apiGet)
    .mockReset()
    .mockImplementation(async (path) => {
      if (path === "/api/podcast/playlists")
        return podcastApi.getPlaylists() as never;
      if (path === "/api/podcast/favorites/ids") return [42] as never;
      if (String(path).startsWith("/api/podcast/favorites?"))
        return podcastApi.getFavorites(50, 0) as never;
      throw new Error(`Unexpected read: ${path}`);
    });
  jest
    .mocked(apiPost)
    .mockReset()
    .mockImplementation(async (path) => {
      if (path === "/api/podcast/episodes/batch")
        return podcastApi.getEpisodesBatch([42]) as never;
      throw new Error(`Unexpected command: ${path}`);
    });
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  jest
    .mocked(podcastApi.getTrending)
    .mockResolvedValue([
      { title: "Trending show", rss_url: "https://example.test/feed" },
    ] as never);
  jest.mocked(podcastApi.getCategories).mockResolvedValue([]);
  jest.mocked(podcastApi.getEpisodesBatch).mockResolvedValue([
    {
      episode: { id: 42, title: "Saved episode" },
      feed: {
        id: 7,
        title: "Saved feed",
        artwork: {
          thumbnail_url: "/api/podcast/feed/7/artwork?variant=thumb",
        },
      },
    },
  ] as never);
  jest.mocked(podcastApi.getPlaylists).mockResolvedValue([
    {
      id: "learning",
      name: "Learning mix",
      is_default: false,
      created_at: "2026-09-01",
      updated_at: "2026-09-01",
      items: [{ episode_id: 42, added_at: "2026-09-01" }],
    },
  ]);
  jest
    .mocked(podcastApi.search)
    .mockResolvedValue([
      { title: "Matching show", rss_url: "https://example.test/match" },
    ] as never);
  jest.mocked(podcastApi.getFavorites).mockResolvedValue([
    {
      episode: { id: 42, title: "Saved favorite" },
      feed: { id: 7, title: "Saved show" },
      favorited_at: "2026-09-01T00:00:00Z",
    },
  ] as never);
});
afterEach(async () => {
  await cleanupAsync();
  client.clear();
  fixture.dispose();
  mockCache.dispose();
  onlineManager.setOnline(true);
});

it.each([
  ["search", "Trending show"],
  ["favorites", "Saved favorite"],
])(
  "restores previously viewed %s after an offline app restart",
  async (tab, title) => {
    mockParams.tab = tab;
    renderHome();
    await waitFor(() => expect(screen.getByText(title)).toBeTruthy());
    if (tab === "search")
      await waitFor(async () =>
        expect((await mockStorage.usage()).entries).toBe(2),
      );
    else
      expect(
        (
          await podcastFavoritesLocalResource().read(
            await fixture.runtime.context(),
          )
        ).data?.[0].episode.title,
      ).toBe(title);
    await cleanupAsync();
    client.clear();
    mockCache.dispose();
    mockCache = new ClientReadCache(mockStorage);
    mockCache.setScope(accountA);
    await fixture.reopen(mockCache);
    client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    onlineManager.setOnline(false);
    jest
      .mocked(podcastApi.getTrending)
      .mockRejectedValue(new TypeError("offline"));

    renderHome();
    await waitFor(() => expect(screen.getByText(title)).toBeTruthy());
  },
);

it.each([false, true])(
  "opens restored playlists on the first tab-switch frame after restart (offline=%s)",
  async (offline) => {
    mockParams.tab = "playlists";
    renderHome();
    await screen.findByText("Learning mix");
    await waitFor(async () =>
      expect(
        await (await fixture.runtime.context()).checkpoint("podcast:playlists"),
      ).toBeTruthy(),
    );
    await act(async () => {
      await ingestPodcastRecords(
        await fixture.runtime.context(),
        await podcastApi.getEpisodesBatch([42]),
      );
    });
    // Prove the feature projection, not just online UI, reached durable SQL.
    const saved = await podcastLibraryEpisodesLocalResource([42]).read(
      await fixture.runtime.context(),
    );
    expect(saved.complete).toBe(true);
    expect(saved.data?.[0].feed).toMatchObject({
      artwork: { thumbnail_url: "/api/podcast/feed/7/artwork?variant=thumb" },
    });
    await cleanupAsync();
    client.clear();
    mockCache.dispose();
    // Stale membership and episode metadata may display but must not cause
    // hidden network validation, even if connectivity is available.
    mockCache = new ClientReadCache(mockStorage, {
      now: () => Date.now() + 6 * 60_000,
    });
    mockCache.setScope(accountA);
    await fixture.reopen(mockCache);
    client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    mockParams.tab = "library";
    mockSubscriptionsLoaded = true;
    onlineManager.setOnline(!offline);
    jest.mocked(podcastApi.getPlaylists).mockClear();
    jest.mocked(podcastApi.getEpisodesBatch).mockClear();
    renderHome();
    // Library does not mount the distant Playlist page. Wait for the actual
    // shared query's SQL publication, then drain the retained cover acquisition.
    await waitFor(() => {
      const restored = client.getQueriesData<{
        data?: Array<{ name: string }>;
      }>({ queryKey: ["local-data", accountA] });
      expect(
        restored.some(([, value]) =>
          value?.data?.some?.((item) => item.name === "Learning mix"),
        ),
      ).toBe(true);
    });
    await act(async () => {
      expect(
        (await readPodcastLibraryEpisodes([42], { cacheOnly: true })).complete,
      ).toBe(true);
    });
    expect(podcastApi.getPlaylists).not.toHaveBeenCalled();
    expect(podcastApi.getEpisodesBatch).not.toHaveBeenCalled();

    selectTab("playlists");
    // No findBy/waitFor here: the selection itself must expose the saved list,
    // not a spinner that disappears after a second asynchronous disk read.
    expect(screen.getByText("Learning mix")).toBeTruthy();
    expect(screen.getByTestId("cover-learning")).toHaveTextContent(
      "/api/podcast/feed/7/artwork?variant=thumb",
    );
    expect(screen.queryAllByRole("progressbar")).toHaveLength(0);
    await act(async () => {});
    if (offline) {
      expect(podcastApi.getPlaylists).not.toHaveBeenCalled();
      expect(podcastApi.getEpisodesBatch).not.toHaveBeenCalled();
    }
  },
);

it("keeps unknown neighboring playlists pending and lets the coordinator publish before selection", async () => {
  mockParams.tab = "favorites";
  mockSubscriptionsLoaded = true;
  await fixture.runtime.synchronize(podcastFavoritesLocalResource(), true);
  fixture.runtime.setAvailable(false);
  renderHome();
  await screen.findByText("Saved favorite");
  await act(async () => {});
  expect(
    screen.queryByText("No playlists yet", { includeHiddenElements: true }),
  ).toBeNull();
  expect(podcastApi.getPlaylists).not.toHaveBeenCalled();
  await act(async () => {
    fixture.runtime.setAvailable(true);
    await fixture.runtime.synchronize(podcastPlaylistsLocalResource(), true);
    fixture.runtime.setAvailable(false);
  });
  expect(
    screen.getByText("Learning mix", { includeHiddenElements: true }),
  ).toBeTruthy();
  expect(
    screen.getByTestId("cover-learning", { includeHiddenElements: true }).props
      .accessibilityHint,
  ).toBe("cache-only");
  expect(screen.getByRole("tab", { name: "Favorites" })).toBeSelected();
  selectTab("playlists");
  expect(screen.getByText("Learning mix")).toBeTruthy();
  expect(screen.queryAllByRole("progressbar")).toHaveLength(0);
  expect(screen.getByTestId("cover-learning").props.accessibilityHint).toBe(
    "online",
  );
  await act(async () => {});
});

it("does not paint empty Favorites while committed metadata waits for local publication", async () => {
  mockParams.tab = "favorites";
  let reply!: (
    value: Awaited<ReturnType<typeof podcastApi.getFavorites>>,
  ) => void;
  let release!: () => void;
  const publication = new Promise<void>((resolve) => {
    release = resolve;
  });
  let holdRead = false;
  const query = fixture.storage.query.bind(fixture.storage);
  jest
    .spyOn(fixture.storage, "query")
    .mockImplementation(async (scope, options) => {
      if (
        holdRead &&
        options.collection === "podcast-memberships" &&
        options.parent === "favorites"
      )
        await publication;
      return query(scope, options);
    });
  jest.mocked(podcastApi.getFavorites).mockImplementation(
    () =>
      new Promise((resolve) => {
        reply = resolve;
      }),
  );
  try {
    renderHome();
    await waitFor(() =>
      expect(podcastApi.getFavorites).toHaveBeenCalledTimes(1),
    );
    expect(
      screen.getByRole("progressbar", { name: /loading.*favorites/i }),
    ).toBeVisible();
    expect(screen.queryByText("No favorite episodes yet")).toBeNull();
    holdRead = true;
    act(() =>
      reply([
        {
          episode: { id: 42, title: "Saved favorite" },
          feed: { id: 7, title: "Saved show" },
          favorited_at: "2026-09-01T00:00:00Z",
        },
      ] as never),
    );
    await waitFor(() => {
      expect(fixture.runtime.refreshState("podcast:favorite-episodes")).toBe(
        "idle",
      );
      expect(client.isFetching()).toBeGreaterThan(0);
    });
    expect(
      screen.getByRole("progressbar", { name: /loading.*favorites/i }),
    ).toBeVisible();
    expect(screen.queryByText("No favorite episodes yet")).toBeNull();
    expect(screen.queryByText("Favorites unavailable")).toBeNull();
    act(() => release());
    expect(await screen.findByText("Saved favorite")).toBeVisible();
    expect(screen.queryByText("No favorite episodes yet")).toBeNull();
    expect(
      screen.queryByRole("progressbar", { name: /loading.*favorites/i }),
    ).toBeNull();
  } finally {
    release();
  }
});

it("waits for Favorites to open before requesting its list", async () => {
  renderHome();
  await screen.findByText("Trending show");
  expect(podcastApi.getFavorites).not.toHaveBeenCalled();
  selectTab("favorites");
  await screen.findByText("Saved favorite");
  expect(podcastApi.getFavorites).toHaveBeenCalledTimes(1);
});

it("resolves live download metadata instead of downloading a cached Favorites preview", async () => {
  mockParams.tab = "favorites";
  const episode = {
    id: 42,
    title: "Saved favorite",
    audio_url: "https://media.test/audio?token=fresh",
  };
  jest.mocked(resolvePodcastReadAction).mockResolvedValueOnce(episode as never);
  renderHome();
  await screen.findByText("Saved favorite");
  fireEvent.press(
    screen.getByRole("button", { name: "Download Saved favorite" }),
  );
  await waitFor(() =>
    expect(downloadService.downloadEpisode).toHaveBeenCalledWith(episode),
  );
  expect(resolvePodcastReadAction).toHaveBeenCalledWith(
    42,
    expect.objectContaining({
      allowDownloadedAudio: false,
      expectedScope: accountA,
    }),
  );
});

it("never paints an empty library before account admission or subscription restoration", async () => {
  mockParams.tab = "library";
  mockScope = null;
  const view = renderHome();
  const rerender = () =>
    view.rerender(
      <QueryClientProvider client={client}>
        <PodcastHomeScreen />
      </QueryClientProvider>,
    );
  expect(screen.queryByText("No podcasts yet")).toBeNull();
  mockScope = "account-a";
  rerender();
  expect(screen.queryByText("No podcasts yet")).toBeNull();
  mockSubscriptionFeeds = [{ id: 7, title: "Restored podcast" }];
  mockSubscriptionsLoaded = true;
  rerender();
  expect(screen.getByText("Restored podcast")).toBeTruthy();
  expect(screen.queryByText("No podcasts yet")).toBeNull();
  mockSubscriptionFeeds = [];
  rerender();
  expect(screen.getByText("No podcasts yet")).toBeTruthy();
});

it.each(["subscriptions", "recent"])(
  "shows one cold-entry spinner when %s finishes first",
  (first) => {
    mockParams.tab = "library";
    mockRecentlyPlayedLoading = true;
    const view = renderHome();
    const rerender = () =>
      view.rerender(
        <QueryClientProvider client={client}>
          <PodcastHomeScreen />
        </QueryClientProvider>,
      );
    expect(screen.getAllByRole("progressbar")).toHaveLength(1);
    if (first === "subscriptions") {
      mockSubscriptionsLoaded = true;
      mockSubscriptionFeeds = [{ id: 7, title: "Loaded podcast" }];
    } else {
      mockRecentlyPlayedLoading = false;
      mockRecentlyPlayed = [
        {
          episode: {
            id: 42,
            title: "Resume episode",
            position_seconds: 60,
            duration_seconds: 600,
          },
          feed: { id: 7, title: "Resume feed" },
        },
      ];
    }
    rerender();
    expect(screen.getAllByRole("progressbar")).toHaveLength(1);
    expect(
      screen.getByText(
        first === "subscriptions" ? "Loaded podcast" : "Resume episode",
      ),
    ).toBeTruthy();
    mockSubscriptionsLoaded = true;
    mockRecentlyPlayedLoading = false;
    rerender();
    expect(screen.queryAllByRole("progressbar")).toHaveLength(0);
  },
);

it("does not rebuild the retained library for tab selections, but still admits updated data", async () => {
  mockParams.tab = "library";
  mockSubscriptionsLoaded = true;
  mockSubscriptionFeeds = [{ id: 7, title: "Saved library" }];
  const view = renderHome();
  await act(async () => {});
  const initialRenders = mockLibraryRender.mock.calls.length;
  selectTab("search");
  await screen.findByText("Trending show");
  selectTab("downloads");
  selectTab("favorites");
  await screen.findByText("Saved favorite");
  selectTab("playlists");
  selectTab("library");
  expect(screen.getByText("Saved library")).toBeTruthy();
  expect(mockLibraryRender).toHaveBeenCalledTimes(initialRenders);
  selectTab("search");
  expect(screen.getByText("Trending show")).toBeTruthy();
  expect(
    screen.getByRole("button", {
      name: "Search podcasts or enter a podcast feed link",
    }),
  ).toBeEnabled();
  await act(async () => {});
  expect(podcastApi.getTrending).toHaveBeenCalledTimes(1);
  selectTab("library");
  mockSubscriptionFeeds = [{ id: 7, title: "Updated library" }];
  view.rerender(
    <QueryClientProvider client={client}>
      <PodcastHomeScreen />
    </QueryClientProvider>,
  );
  expect(screen.getByText("Updated library")).toBeTruthy();
  expect(mockLibraryRender).toHaveBeenCalledTimes(initialRenders + 1);
});

it("does not claim that unavailable discovery or local favorites returned empty lists", async () => {
  onlineManager.setOnline(false);
  fixture.runtime.setAvailable(false);
  jest
    .spyOn(fixture.storage, "query")
    .mockRejectedValue(new Error("storage unavailable"));
  renderHome();
  expect(await screen.findByText("Podcasts unavailable")).toBeTruthy();
  expect(screen.queryByText("No podcasts found")).toBeNull();
  expect(podcastApi.getTrending).not.toHaveBeenCalled();

  selectTab("favorites");
  expect(await screen.findByText("Favorites unavailable")).toBeTruthy();
  expect(screen.queryByText("No favorite episodes yet")).toBeNull();
  expect(podcastApi.getFavorites).not.toHaveBeenCalled();

  // Retry repairs a stale native offline snapshot through the app-level owner.
  jest.mocked(refreshMobileQueryConnectivity).mockImplementation(() => {
    onlineManager.setOnline(true);
    jest.mocked(fixture.storage.query).mockRestore();
    fixture.runtime.setAvailable(true);
  });
  fireEvent.press(screen.getByRole("button", { name: /try again/i }));
  expect(await screen.findByText("Saved favorite")).toBeTruthy();
  expect(refreshMobileQueryConnectivity).toHaveBeenCalledTimes(1);
  selectTab("search");
  expect(await screen.findByText("Trending show")).toBeTruthy();
});

it("distinguishes a paused submitted search from a successful empty response", async () => {
  renderHome();
  await screen.findByText("Trending show");
  act(() => onlineManager.setOnline(false));
  fireEvent.changeText(
    screen.getByPlaceholderText("Search podcasts or paste a feed link…"),
    "science",
  );
  fireEvent.press(
    screen.getByRole("button", {
      name: "Search podcasts or enter a podcast feed link",
    }),
  );
  expect(await screen.findByText("Podcasts unavailable")).toBeTruthy();
  expect(screen.queryByText(/No podcasts found/)).toBeNull();
  expect(podcastApi.search).not.toHaveBeenCalled();

  jest
    .mocked(refreshMobileQueryConnectivity)
    .mockImplementation(() => onlineManager.setOnline(true));
  fireEvent.press(screen.getByRole("button", { name: /try again/i }));
  expect(await screen.findByText("Matching show")).toBeTruthy();
});

it("keeps in-hub tab changes local instead of round-tripping through route params", async () => {
  mockParams.tab = "library";
  const view = renderHome();
  selectTab("favorites");
  selectTab("playlists");
  expect(mockRouter.setParams).not.toHaveBeenCalled();
  view.rerender(
    <QueryClientProvider client={client}>
      <PodcastHomeScreen />
    </QueryClientProvider>,
  );
  expect(screen.getByRole("tab", { name: "Playlists" })).toBeSelected();
  // A genuinely new external entry can still select its requested tab.
  mockParams.tab = "downloads";
  view.rerender(
    <QueryClientProvider client={client}>
      <PodcastHomeScreen />
    </QueryClientProvider>,
  );
  expect(screen.getByRole("tab", { name: "Downloads" })).toBeSelected();
});

it("keeps already loaded favorites visible when a refresh pauses", async () => {
  mockParams.tab = "favorites";
  renderHome();
  await screen.findByText("Saved favorite");
  await act(async () => {
    onlineManager.setOnline(false);
    void client.invalidateQueries();
  });
  expect(screen.getByText("Saved favorite")).toBeTruthy();
  expect(screen.queryByText("Favorites unavailable")).toBeNull();
  expect(screen.queryByText("No favorite episodes yet")).toBeNull();
});

it("only shows empty states after successful empty responses", async () => {
  jest.mocked(podcastApi.getTrending).mockResolvedValue([]);
  jest.mocked(podcastApi.getFavorites).mockResolvedValue([]);
  jest.mocked(apiGet).mockImplementation(async (path) => {
    if (path === "/api/podcast/favorites/ids") return [] as never;
    if (path === "/api/podcast/playlists")
      return podcastApi.getPlaylists() as never;
    return [] as never;
  });
  renderHome();
  expect(
    screen.getByRole("button", {
      name: "Search podcasts or enter a podcast feed link",
    }),
  ).toBeEnabled();
  expect(await screen.findByText("No podcasts found")).toBeTruthy();
  selectTab("favorites");
  expect(await screen.findByText("No favorite episodes yet")).toBeTruthy();
  expect(screen.queryByText("Favorites unavailable")).toBeNull();
});

it("waits for account admission rather than claiming another empty library", async () => {
  mockScope = null;
  const view = renderHome();
  expect(screen.queryByText("No podcasts found")).toBeNull();
  expect(podcastApi.getTrending).not.toHaveBeenCalled();
  selectTab("favorites");
  expect(screen.queryByText("No favorite episodes yet")).toBeNull();
  mockScope = "account-a";
  view.rerender(
    <QueryClientProvider client={client}>
      <PodcastHomeScreen />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(podcastApi.getFavorites).toHaveBeenCalled());
  expect(await screen.findByText("Saved favorite")).toBeTruthy();
});
