import React from "react";
import { FlatList, Modal, Platform, StyleSheet } from "react-native";
import { ScrollView as GestureScrollView } from "react-native-gesture-handler";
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
  within,
} from "@testing-library/react-native";
import {
  authFetch,
  podcastApi,
  apiGet,
  apiPost,
  type PodcastEpisode,
  type PodcastFeed,
} from "@noquitlingo/api";
import { usePodcastStore } from "@noquitlingo/store";
import { getDocumentAsync } from "expo-document-picker";
import {
  dismissActiveNativeDialog,
  getActiveNativeDialog,
  resetNativeDialogsForTests,
} from "../../components/ui/nativeDialog";
import {
  getActiveNativeNotice,
  resetNativeNoticesForTests,
} from "../../components/ui/nativeNotice";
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
  snapshotLocalResource,
} from "@noquitlingo/shared/local-data";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  createCacheScope,
  podcastRecentResource,
} from "@noquitlingo/shared/client-cache";
import { useMobilePodcastRecentlyPlayed } from "./recentlyPlayedQueries";
import { HomeSetupPodcasts } from "../nav/components/HomeSetupPodcasts";
import { PodcastArtworkImage } from "./PodcastArtworkImage";
import { PodcastHomeScreen } from "./screens/PodcastHomeScreen";
import { PodcastHomeDownloadedPlaybackRow } from "./PodcastHomePlaybackRows";
import { preparePodcastArtworkPreview } from "./podcastArtworkPreview";
jest.mock("./podcastArtworkPreview", () => ({
  preparePodcastArtworkPreview: jest.fn(),
}));
import { nativeMultipartFetch } from "../../lib/nativeMultipartFetch";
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
let mockFavoriteIds = [42];
const mockRouter = { setParams: jest.fn(), push: jest.fn() };
const mockRefetchSubscriptions = jest.fn();
const mockRefetchRecent = jest.fn();
const mockRevalidateRecent = jest.fn();
const mockOpenIntensive = jest.fn();
const mockLibraryRender = jest.fn();
const mockDownloads = {
  downloads: {} as Record<string, any>,
  activeDownloads: {} as Record<string, any>,
  updateDownloadEpisode: jest.fn(),
};
const mockArtworkRender = jest.fn();
const mockFocusEffects = new Set<() => unknown>();
let releaseRecentRefresh: (() => void) | undefined;
const mockPlayback = {
  currentEpisode: null as PodcastEpisode | null,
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
  useIsFocused: () => true,
  useFocusEffect: (effect: () => unknown) => {
    mockFocusEffects.add(effect);
  },
}));
jest.mock("@noquitlingo/api", () => ({
  ...jest.requireActual("@noquitlingo/api"),
  authFetch: jest.fn(),
  apiGet: jest.fn(),
  apiPost: jest.fn(),
  authService: {
    captureRuntimeGuard: () => () => true,
    subscribeRuntimeRetirement: () => () => undefined,
  },
  ApiError: class ApiError extends Error {},
  podcastApi: {
    preview: jest.fn(),
    getTrending: jest.fn(),
    getCategories: jest.fn(),
    getFavorites: jest.fn(),
    search: jest.fn(),
    subscribe: jest.fn(),
    importOPMLFromFile: jest.fn(),
    getRecentlyPlayed: jest.fn(async () => []),
    getPlaylists: jest.fn(),
    getEpisodesBatch: jest.fn(async () => []),
  },
}));
jest.mock("@noquitlingo/store", () => ({
  useDownloadStore: Object.assign(
    (selector: (state: typeof mockDownloads) => unknown) =>
      selector(mockDownloads),
    { getState: () => mockDownloads },
  ),
  usePodcastStore: jest.requireActual("zustand").create(() => ({
    currentEpisode: null,
    isPlaying: false,
    isBuffering: false,
  })),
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
  useMobilePodcastRecentlyPlayed: jest.fn(),
}));
jest.mock("./subscriptionQueries", () => ({
  useMobilePodcastSubscriptions: () => ({
    feeds: mockSubscriptionFeeds,
    hasLoaded: Boolean(mockScope) && mockSubscriptionsLoaded,
    refetch: mockRefetchSubscriptions,
  }),
}));
jest.mock("../../services/DownloadService", () => ({
  downloadService: {
    downloadEpisode: jest.fn(),
    retryDownload: jest.fn(async () => undefined),
    cancelDownload: jest.fn(async () => undefined),
    deleteDownload: jest.fn(async () => undefined),
  },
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
  isPodcastTranscriptTracked: () => false,
  usePodcastIntensiveListeningAction: () => ({
    canTranscribe: true,
    openIntensiveListening: mockOpenIntensive,
  }),
}));
jest.mock("./PodcastCards", () => {
  const { Text } = require("react-native");
  return {
    ...jest.requireActual("./PodcastCards"),
    LibraryFeedCard: ({ item }: { item: { title: string } }) => {
      mockLibraryRender(item.title);
      return <Text>{item.title}</Text>;
    },
  };
});
jest.mock("./PodcastArtworkImage", () => ({
  PodcastArtworkImage: (props: unknown) => {
    mockArtworkRender(props);
    return null;
  },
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
jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/",
  deleteAsync: jest.fn(async () => undefined),
  EncodingType: {},
}));
jest.mock("expo-document-picker", () => ({
  getDocumentAsync: jest.fn(),
}));
jest.mock("expo-sharing", () => ({}));

let client: QueryClient;
function layoutLibraryGrid() {
  // The native viewport reports layout on mount; Jest has no Yoga pass.
  fireEvent(screen.getByTestId("podcast-library-grid"), "layout", {
    nativeEvent: { layout: { height: 800, width: 390, x: 0, y: 0 } },
  });
}
function renderHome() {
  const view = render(
    <QueryClientProvider client={client}>
      <PodcastHomeScreen />
    </QueryClientProvider>,
  );
  if (mockParams.tab === "library") layoutLibraryGrid();
  return view;
}
function rerenderHome(view: ReturnType<typeof renderHome>) {
  view.rerender(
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
  resetNativeDialogsForTests();
  resetNativeNoticesForTests();
  mockFocusEffects.clear();
  mockDownloads.downloads = {};
  mockDownloads.activeDownloads = {};
  mockDownloads.updateDownloadEpisode.mockReset();
  usePodcastStore.setState(mockPlayback);
  releaseRecentRefresh = undefined;
  mockRefetchRecent.mockReset().mockResolvedValue(undefined);
  mockRefetchSubscriptions.mockReset().mockResolvedValue(undefined);
  jest.mocked(authFetch).mockReset();
  jest.mocked(useMobilePodcastRecentlyPlayed).mockImplementation(() => ({
    data: mockRecentlyPlayed as ReturnType<
      typeof useMobilePodcastRecentlyPlayed
    >["data"],
    error: null,
    isError: false,
    isFetching: false,
    isPaused: false,
    isLoading: mockRecentlyPlayedLoading,
    revalidate: mockRevalidateRecent,
    refetch: mockRefetchRecent,
  }));
  jest.mocked(refreshMobileQueryConnectivity).mockReset();
  mockParams.tab = "search";
  mockScope = "account-a";
  mockSubscriptionsLoaded = false;
  mockRecentlyPlayedLoading = false;
  mockRecentlyPlayed = [];
  mockSubscriptionFeeds = [];
  mockFavoriteIds = [42];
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
      if (path === "/api/podcast/favorites/ids")
        return mockFavoriteIds as never;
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
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { retry: false, gcTime: Infinity },
    },
  });
  jest
    .mocked(podcastApi.getTrending)
    .mockReset()
    .mockResolvedValue([
      { title: "Trending show", rss_url: "https://example.test/feed" },
    ] as never);
  jest.mocked(podcastApi.getCategories).mockResolvedValue([]);
  jest.mocked(podcastApi.subscribe).mockReset();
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

it("passes an opaque preview hint for the Downloads cover that actually painted", async () => {
  mockParams.tab = "downloads";
  const cover = "https://api.test/api/podcast/feed/7/artwork?variant=thumb";
  mockDownloads.downloads = {
    "account-a:42": {
      episode: { id: 42, title: "Preview episode", image_url: cover },
      localPath: "file:///42.mp3",
      scopeId: "account-a",
      downloadedAt: 1,
      size: 1024,
    },
  };
  jest.mocked(preparePodcastArtworkPreview).mockReturnValueOnce("entry-42");
  renderHome();
  await screen.findByTestId("downloaded-episode-row-42");
  const artwork = mockArtworkRender.mock.calls
    .filter(([props]) => props.testID === "downloaded-episode-row-42-artwork")
    .at(-1)![0];
  act(() => artwork.onSourceDisplay(cover));
  fireEvent.press(screen.getByText("Preview episode"));
  expect(preparePodcastArtworkPreview).toHaveBeenCalledWith(42, cover);
  expect(mockRouter.push).toHaveBeenCalledWith(
    expect.objectContaining({
      pathname: "/podcast/player",
      params: expect.objectContaining({
        episodeId: "42",
        artworkPreview: "entry-42",
      }),
    }),
  );
  expect(JSON.stringify(mockRouter.push.mock.calls)).not.toContain(cover);
});

it("keeps the retained Home read-model owner out of unrelated playback selection updates", async () => {
  renderHome();
  await act(async () => {});
  const reads = jest.mocked(useMobilePodcastRecentlyPlayed).mock.calls.length;
  act(() =>
    usePodcastStore.setState({
      currentEpisode: {
        id: 43,
        guid: "another-43",
        title: "Another episode",
        audio_url: "https://media.test/43.mp3",
        transcript_status: "none",
      },
      isBuffering: true,
    }),
  );
  expect(jest.mocked(useMobilePodcastRecentlyPlayed).mock.calls.length).toBe(
    reads,
  );
  act(() =>
    usePodcastStore.setState({ currentEpisode: null, isBuffering: false }),
  );
  expect(jest.mocked(useMobilePodcastRecentlyPlayed).mock.calls.length).toBe(
    reads,
  );
});

it("keeps downloaded artwork independent of mini-player selection and dismissal", () => {
  const current = {
    id: 42,
    guid: "episode-42",
    title: "Saved episode",
    image_url: "https://media.test/episode-cover.jpg",
  } as PodcastEpisode;
  const savedArtwork = [
    "https://media.test/feed-cover.jpg",
    current.image_url!,
  ];
  const row = (artworkUris: string[]) => (
    <PodcastHomeDownloadedPlaybackRow
      episode={current}
      title={current.title}
      metadata="10 MB"
      artworkUris={artworkUris}
      testID="saved-episode"
    />
  );
  const view = render(row(savedArtwork));
  act(() =>
    usePodcastStore.setState({ currentEpisode: current, isPlaying: true }),
  );
  expect(
    screen.getByTestId("saved-episode").props.accessibilityState.selected,
  ).toBe(true);
  expect(mockArtworkRender).toHaveBeenLastCalledWith(
    expect.objectContaining({ uris: savedArtwork }),
  );

  act(() =>
    usePodcastStore.setState({ currentEpisode: null, isPlaying: false }),
  );
  expect(
    screen.getByTestId("saved-episode").props.accessibilityState.selected,
  ).toBe(false);
  expect(mockArtworkRender).toHaveBeenLastCalledWith(
    expect.objectContaining({ uris: savedArtwork }),
  );
  view.rerender(row(["https://media.test/repaired-cover.jpg"]));
  expect(mockArtworkRender).toHaveBeenLastCalledWith(
    expect.objectContaining({
      uris: ["https://media.test/repaired-cover.jpg"],
    }),
  );
});

it("keeps the saved cover when active playback repairs metadata as Home mounts", () => {
  mockParams.tab = "downloads";
  const current = {
    id: 42,
    guid: "episode-42",
    title: "Saved episode",
    audio_url: "https://media.test/42.mp3",
    transcript_status: "none",
    image_url: "https://media.test/saved-cover.jpg",
  } as PodcastEpisode;
  const repaired = {
    ...current,
    image_url: "https://media.test/player-cover.jpg",
  };
  mockDownloads.downloads = {
    "account-a:42": {
      episode: current,
      localPath: "file:///42.mp3",
      scopeId: "account-a",
      downloadedAt: 1,
      size: 1024,
    },
  };
  jest.mocked(podcastApi.getEpisodesBatch).mockResolvedValue([]);
  usePodcastStore.setState({ currentEpisode: repaired, isPlaying: true });
  const view = renderHome();
  expect(mockDownloads.updateDownloadEpisode).toHaveBeenCalledWith(
    42,
    { image_url: repaired.image_url },
    "account-a",
  );
  mockDownloads.downloads = {
    "account-a:42": {
      ...mockDownloads.downloads["account-a:42"],
      episode: repaired,
    },
  };
  rerenderHome(view);
  const cover = mockArtworkRender.mock.calls
    .filter(([props]) => props.testID === "downloaded-episode-row-42-artwork")
    .at(-1)?.[0].uris[0];
  expect(cover).toBe(current.image_url);
});

it("preserves the hydrated Downloads cover while playback repairs saved metadata", async () => {
  mockParams.tab = "downloads";
  const feedCover = "https://api.test/feed/7/thumb.jpg";
  const episodeCover = "https://api.test/episode/42/thumb.jpg";
  const current = {
    id: 42,
    guid: "episode-42",
    title: "Saved episode",
    audio_url: "https://media.test/42.mp3",
    transcript_status: "none",
    image_url: "https://publisher.test/cover.jpg",
    artwork: {
      thumbnail_url: episodeCover,
      image_url: "https://publisher.test/cover.jpg",
    },
  } as PodcastEpisode;
  mockDownloads.downloads = {
    "account-a:42": {
      episode: current,
      localPath: "file:///42.mp3",
      scopeId: "account-a",
      downloadedAt: 1,
      size: 1024,
    },
  };
  jest.mocked(podcastApi.getEpisodesBatch).mockResolvedValue([
    {
      episode: current,
      feed: {
        id: 7,
        title: "Saved feed",
        image_url: current.image_url,
        artwork: { thumbnail_url: feedCover, image_url: current.image_url },
      },
    },
  ] as never);
  const view = renderHome();
  const cover = () =>
    mockArtworkRender.mock.calls
      .filter(([props]) => props.testID === "downloaded-episode-row-42-artwork")
      .at(-1)?.[0].uris[0];
  await waitFor(() => expect(cover()).toBe(feedCover));
  act(() =>
    usePodcastStore.setState({
      currentEpisode: { ...current, image_url: episodeCover },
      isPlaying: true,
    }),
  );
  expect(cover()).toBe(feedCover);
  expect(mockDownloads.updateDownloadEpisode).toHaveBeenCalledWith(
    42,
    { image_url: episodeCover },
    "account-a",
  );
  mockDownloads.downloads = {
    ...mockDownloads.downloads,
    "account-a:42": {
      ...mockDownloads.downloads["account-a:42"],
      episode: { ...current, image_url: episodeCover },
    },
  };
  rerenderHome(view);
  act(() =>
    usePodcastStore.setState({ currentEpisode: null, isPlaying: false }),
  );
  expect(cover()).toBe(feedCover);

  fireEvent.press(screen.getByLabelText("Delete download for Saved episode"));
  expect(getActiveNativeDialog()).toMatchObject({
    coverUri: feedCover,
    coverFallbackUris: [episodeCover],
  });
  await act(async () => dismissActiveNativeDialog(false));
  expect(downloadService.deleteDownload).not.toHaveBeenCalled();
});

it("limits playback updates to matching rows across retained Downloads and Favorites", async () => {
  mockParams.tab = "favorites";
  const episode = (id: number) =>
    ({
      id,
      title: `Episode ${id}`,
      guid: `episode-${id}`,
      audio_url: `https://media.test/${id}.mp3`,
      image_url: `https://media.test/${id}.jpg`,
      duration_seconds: 600,
      transcript_status: "none",
    }) as PodcastEpisode;
  const current = episode(42);
  mockFavoriteIds = [42, 43];
  const unrelatedFavorite = episode(43);
  const unrelatedDownload = episode(44);
  jest.mocked(podcastApi.getFavorites).mockResolvedValue(
    [current, unrelatedFavorite].map((item) => ({
      episode: item,
      feed: { id: 7, title: "Saved show" },
      favorited_at: "2026-09-01T00:00:00Z",
    })) as never,
  );
  jest.mocked(podcastApi.getEpisodesBatch).mockResolvedValue([]);
  mockDownloads.downloads = Object.fromEntries(
    [current, unrelatedDownload].map((item) => [
      `account-a:${item.id}`,
      {
        episode: item,
        localPath: `file:///${item.id}.mp3`,
        scopeId: "account-a",
        downloadedAt: item.id,
        size: 1024,
      },
    ]),
  );

  const view = renderHome();
  await screen.findByTestId("favorite-episode-row-43");
  selectTab("downloads");
  await screen.findByTestId("downloaded-episode-row-44");
  await waitFor(() => expect(client.isFetching()).toBe(0));
  mockArtworkRender.mockClear();

  act(() => {
    usePodcastStore.setState({ currentEpisode: current, isBuffering: true });
  });
  const currentAction = () =>
    screen.getByRole("button", { name: "Play downloaded episode Episode 42" });
  expect(currentAction().props.accessibilityState.busy).toBe(true);
  act(() => {
    usePodcastStore.setState({ isPlaying: true, isBuffering: false });
  });
  expect(currentAction().props.accessibilityState.busy).toBe(false);
  expect(
    screen.getByTestId("downloaded-episode-row-42").props.accessibilityState
      .selected,
  ).toBe(true);
  const renderedArtworkIds = mockArtworkRender.mock.calls.map(
    ([props]) => props.testID,
  );
  expect(renderedArtworkIds).toContain("downloaded-episode-row-42-artwork");
  expect(renderedArtworkIds).toContain("favorite-episode-row-42-artwork");
  expect(renderedArtworkIds).not.toContain("downloaded-episode-row-44-artwork");
  expect(renderedArtworkIds).not.toContain("favorite-episode-row-43-artwork");

  // Playback also refreshes retained download metadata. Its membership did
  // not change, so the hidden Favorites list must not be rebuilt for it.
  mockArtworkRender.mockClear();
  mockDownloads.downloads = {
    ...mockDownloads.downloads,
    "account-a:42": {
      ...mockDownloads.downloads["account-a:42"],
      episode: { ...current, title: "Updated downloaded title" },
    },
  };
  rerenderHome(view);
  expect(
    screen.getByRole("button", {
      name: "Play downloaded episode Updated downloaded title",
    }),
  ).toBeTruthy();
  expect(
    mockArtworkRender.mock.calls.some(([props]) =>
      props.testID?.startsWith("favorite-episode-row-"),
    ),
  ).toBe(false);
  expect(
    mockArtworkRender.mock.calls.map(([props]) => props.testID),
  ).not.toContain("downloaded-episode-row-44-artwork");
  // Nonvisual progress refreshes also replace the action's episode argument.
  // Keep the row paint stable, but invoke the latest committed action data.
  mockArtworkRender.mockClear();
  mockDownloads.downloads = {
    ...mockDownloads.downloads,
    "account-a:42": {
      ...mockDownloads.downloads["account-a:42"],
      episode: {
        ...mockDownloads.downloads["account-a:42"].episode,
        position_seconds: 90,
      },
    },
  };
  rerenderHome(view);
  expect(mockArtworkRender).not.toHaveBeenCalled();
  fireEvent.press(
    screen.getByRole("button", {
      name: "Open Updated downloaded title in Intensive Listening",
    }),
  );
  expect(mockOpenIntensive).toHaveBeenLastCalledWith(
    expect.objectContaining({
      id: 42,
      title: "Updated downloaded title",
      position_seconds: 90,
    }),
  );

  // A retained pane must still react to an actual selection change and keep
  // its actions usable; skipping work must not freeze stale row state.
  act(() => {
    usePodcastStore.setState({ currentEpisode: unrelatedFavorite });
  });
  expect(
    screen.getByTestId("downloaded-episode-row-42").props.accessibilityState
      .selected,
  ).toBe(false);
  selectTab("favorites");
  expect(
    screen.getByTestId("favorite-episode-row-43").props.accessibilityState
      .selected,
  ).toBe(true);
  fireEvent.press(
    screen.getByRole("button", { name: "Play episode Episode 43" }),
  );
  expect(mockRouter.push).toHaveBeenCalledWith(
    expect.objectContaining({
      params: expect.objectContaining({
        episodeId: "43",
        sourceType: "favorites",
      }),
    }),
  );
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

it.each([false, true])(
  "keeps cold neighboring Search pending until its chart is known (empty=%s)",
  async (empty) => {
    mockParams.tab = "library";
    mockSubscriptionsLoaded = true;
    mockSubscriptionFeeds = [{ id: 7, title: "Saved library" }];
    let complete!: (
      value: Awaited<ReturnType<typeof podcastApi.getTrending>>,
    ) => void;
    jest.mocked(podcastApi.getTrending).mockReturnValueOnce(
      new Promise((resolve) => {
        complete = resolve;
      }),
    );
    renderHome();
    await screen.findByText("Saved library");
    expect(podcastApi.getTrending).not.toHaveBeenCalled();
    expect(podcastApi.getCategories).not.toHaveBeenCalled();
    expect(
      screen.getByLabelText("Searching podcasts", {
        includeHiddenElements: true,
      }),
    ).toBeTruthy();
    expect(
      screen.queryByText("No podcasts found", { includeHiddenElements: true }),
    ).toBeNull();

    selectTab("search");
    await waitFor(() =>
      expect(podcastApi.getTrending).toHaveBeenCalledTimes(1),
    );
    expect(
      screen.getByRole("progressbar", { name: "Searching podcasts" }),
    ).toBeVisible();
    expect(screen.queryByText("No podcasts found")).toBeNull();
    await act(async () =>
      complete(
        empty
          ? []
          : ([
              {
                title: "Trending show",
                rss_url: "https://example.test/feed",
              },
            ] as never),
      ),
    );
    const settledText = empty ? "No podcasts found" : "Trending show";
    expect(await screen.findByText(settledText)).toBeVisible();
    selectTab("downloads");
    expect(
      screen.getByText(settledText, { includeHiddenElements: true }),
    ).toBeTruthy();
    selectTab("search");
    expect(screen.getByText(settledText)).toBeVisible();
    expect(podcastApi.getTrending).toHaveBeenCalledTimes(1);
    await act(async () => {});
  },
);

it("retains Favorites while Playlists is active and exposes them on the first return frame", async () => {
  mockParams.tab = "favorites";
  // Both lists refer to the same canonical episode; playlist enrichment must not
  // rename that fixture while this test checks the Favorites display lifetime.
  jest.mocked(podcastApi.getEpisodesBatch).mockResolvedValue([
    {
      episode: { id: 42, title: "Saved favorite" },
      feed: { id: 7, title: "Saved show" },
    },
  ] as never);
  renderHome();
  await screen.findByText("Saved favorite");
  selectTab("playlists");
  await screen.findByText("Learning mix");
  await act(async () => {});
  // A swipe reveals the neighboring page before React selects it. Its content
  // must remain present during the entire inactive dwell, not reload on focus.
  expect(
    screen.getByText("Saved favorite", { includeHiddenElements: true }),
  ).toBeTruthy();
  expect(
    screen.queryByText("No favorite episodes yet", {
      includeHiddenElements: true,
    }),
  ).toBeNull();
  selectTab("favorites");
  expect(screen.getByText("Saved favorite")).toBeVisible();
  expect(screen.queryByText("No favorite episodes yet")).toBeNull();
  await act(async () => {});
  expect(podcastApi.getFavorites).toHaveBeenCalledTimes(1);
});

it("keeps unprepared neighboring Favorites pending without requesting its list until selected", async () => {
  mockParams.tab = "playlists";
  renderHome();
  await screen.findByText("Learning mix");
  expect(podcastApi.getFavorites).not.toHaveBeenCalled();
  expect(
    screen.getByLabelText(/loading.*favorites/i, {
      includeHiddenElements: true,
    }),
  ).toBeTruthy();
  expect(
    screen.queryByText("No favorite episodes yet", {
      includeHiddenElements: true,
    }),
  ).toBeNull();
  expect(
    screen.queryByText("Favorites unavailable", {
      includeHiddenElements: true,
    }),
  ).toBeNull();
  selectTab("favorites");
  await screen.findByText("Saved favorite");
  expect(podcastApi.getFavorites).toHaveBeenCalledTimes(1);
});

it("shows Favorites download preparation, scoped progress across tabs, retry and completion using live metadata", async () => {
  mockParams.tab = "favorites";
  const episode = {
    id: 42,
    title: "Saved favorite",
    audio_url: "https://media.test/audio",
  };
  const task = {
    episodeId: 42,
    episode,
    progress: 0.45,
    status: "downloading",
    scopeId: "account-a",
  };
  // A matching ID in another account must not change this row's action.
  mockDownloads.activeDownloads = { "other:42": { ...task, scopeId: "other" } };
  let resolveMetadata!: (value: any) => void;
  jest.mocked(resolvePodcastReadAction).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveMetadata = resolve;
      }),
  );
  jest
    .mocked(downloadService.downloadEpisode)
    .mockImplementationOnce(async () => {
      mockDownloads.activeDownloads = {
        ...mockDownloads.activeDownloads,
        "account-a:42": task,
      };
    });
  const view = renderHome();
  await screen.findByText("Saved favorite");
  fireEvent.press(
    screen.getByRole("button", { name: "Download Saved favorite" }),
  );
  expect(screen.getByText("Waiting to download")).toBeVisible();
  const busyButton = screen.getByRole("button", {
    name: "Download progress for Saved favorite",
  });
  expect(busyButton).toBeDisabled();
  fireEvent.press(busyButton);
  expect(resolvePodcastReadAction).toHaveBeenCalledTimes(1);
  await act(async () => resolveMetadata(episode));
  expect(downloadService.downloadEpisode).toHaveBeenCalledWith(episode, true);
  expect(resolvePodcastReadAction).toHaveBeenCalledWith(
    42,
    expect.objectContaining({
      allowDownloadedAudio: false,
      expectedScope: accountA,
    }),
  );
  expect(screen.getByText("Downloading 45%")).toBeVisible();
  selectTab("downloads");
  expect(screen.getByText("Downloading 45%")).toBeVisible();
  selectTab("favorites");
  expect(screen.getByText("Downloading 45%")).toBeVisible();
  expect(
    screen.getByRole("progressbar", {
      name: "Download progress for Saved favorite",
    }),
  ).toHaveAccessibilityValue({ now: 45 });

  mockDownloads.activeDownloads = {
    "account-a:42": { ...task, status: "error", error: "private-file-path" },
  };
  rerenderHome(view);
  expect(screen.getByText("Download failed")).toBeVisible();
  expect(screen.queryByText(/private-file-path|45%/)).toBeNull();
  fireEvent.press(
    screen.getByRole("button", { name: "Retry download for Saved favorite" }),
  );
  expect(downloadService.retryDownload).toHaveBeenCalledWith(42, true);

  mockDownloads.activeDownloads = {};
  mockDownloads.downloads = {
    "account-a:42": {
      episode,
      scopeId: "account-a",
      downloadedAt: 1,
      size: 1024,
      localPath: "file:///saved.mp3",
    },
  };
  rerenderHome(view);
  expect(
    screen.getByRole("button", { name: "Delete download for Saved favorite" }),
  ).toBeEnabled();
  expect(screen.queryByText("Download failed")).toBeNull();
});

it("confirms the Favorites title and artwork, then restores the action on deletion failure", async () => {
  mockParams.tab = "favorites";
  const episode = {
    id: 42,
    title: "My favorite",
    image_url: "https://media.test/episode.jpg",
  };
  const feed = {
    id: 7,
    title: "Show",
    image_url: "https://media.test/feed.jpg",
  };
  jest
    .mocked(podcastApi.getFavorites)
    .mockResolvedValue([
      { episode, feed, favorited_at: "2026-09-01T00:00:00Z" },
    ] as never);
  mockDownloads.downloads = {
    "account-a:42": {
      episode: { ...episode, title: "Older saved title" },
      localPath: "file:///saved.mp3",
      downloadedAt: 1,
      size: 1024,
      scopeId: "account-a",
    },
  };
  let fail!: (error: Error) => void;
  jest.mocked(downloadService.deleteDownload).mockImplementationOnce(
    () =>
      new Promise<void>((_, reject) => {
        fail = reject;
      }),
  );
  renderHome();
  const label = "Delete download for My favorite";
  fireEvent.press(await screen.findByLabelText(label));
  expect(getActiveNativeDialog()).toMatchObject({
    role: "destructive",
    message: { values: { title: episode.title } },
    coverUri: episode.image_url,
    coverFallbackUris: [feed.image_url],
  });
  expect(downloadService.deleteDownload).not.toHaveBeenCalled();
  await act(async () => dismissActiveNativeDialog(true));
  expect(downloadService.deleteDownload).toHaveBeenCalledWith(42);
  expect(screen.getByLabelText(label)).toBeDisabled();
  await act(async () => fail(new Error("file:///private/saved.mp3")));
  expect(getActiveNativeNotice()).toMatchObject({
    message: { id: "podcast:player.download.notRemovedMessage" },
    tone: "warning",
  });
  expect(screen.getByLabelText(label)).toBeEnabled();
  expect(screen.getByText(episode.title)).toBeVisible();
});

it("restores the idle Favorites action after download metadata fails", async () => {
  mockParams.tab = "favorites";
  jest
    .mocked(resolvePodcastReadAction)
    .mockRejectedValueOnce(new Error("Unavailable metadata"));
  renderHome();
  await screen.findByText("Saved favorite");
  fireEvent.press(
    screen.getByRole("button", { name: "Download Saved favorite" }),
  );
  expect(screen.getByText("Waiting to download")).toBeVisible();
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Download Saved favorite" }),
    ).toBeEnabled(),
  );
  expect(downloadService.downloadEpisode).not.toHaveBeenCalled();
});

it("merges server progress, protecting a local replay and an offline finish", async () => {
  mockParams.tab = "downloads";
  const downloads = [
    { id: 42, position: 16, finished: false, confirmed: true },
    { id: 43, position: 6, finished: false, confirmed: false },
    { id: 44, position: 30, finished: true, confirmed: false },
    { id: 45, position: 30, finished: true, confirmed: true },
    { id: 46, position: 9, finished: false, confirmed: undefined },
    { id: 47, position: 5, finished: true, confirmed: false },
    { id: 48, position: 16, finished: true, confirmed: true },
  ];
  for (const { id, position, finished, confirmed } of downloads) {
    mockDownloads.downloads[`account-a:${id}`] = {
      scopeId: "account-a",
      episode: {
        id,
        title: `Episode ${id}`,
        position_seconds: position,
        is_finished: finished,
        duration_seconds: 30,
      },
      positionConfirmed: confirmed,
      downloadedAt: 1,
      localPath: `file:///${id}.mp3`,
      size: 1024,
    };
  }
  const context = await fixture.runtime.context();
  await context.commit({
    origin: "remote",
    upserts: [
      {
        collection: "resource-snapshots",
        id: "podcast:position:47",
        parent: "",
        order: "",
        search: "",
        revision: null,
        value: { position_seconds: 5 },
      },
    ],
  });
  jest.mocked(podcastApi.getEpisodesBatch).mockImplementation(async () => {
    const current = mockDownloads.downloads["account-a:48"];
    mockDownloads.downloads = {
      ...mockDownloads.downloads,
      "account-a:48": {
        ...current,
        episode: { ...current.episode, position_seconds: 3 },
      },
    };
    return downloads.map(({ id }) => ({
      episode: {
        id,
        title: `Episode ${id}`,
        position_seconds: id === 45 ? 6 : 30,
        progress_percent: id === 45 ? 20 : 100,
        is_finished: id !== 44,
      },
      feed: { id: 7, title: "Feed" },
    })) as never;
  });
  renderHome();
  await waitFor(() =>
    expect(mockDownloads.updateDownloadEpisode).toHaveBeenCalledWith(
      42,
      { is_finished: true, position_seconds: 30, progress_percent: 100 },
      "account-a",
      "server",
    ),
  );
  expect(mockDownloads.updateDownloadEpisode).toHaveBeenCalledWith(
    43,
    { is_finished: true },
    "account-a",
    "server",
  );
  expect(mockDownloads.updateDownloadEpisode).not.toHaveBeenCalledWith(
    44,
    expect.anything(),
    "account-a",
    "server",
  );
  expect(mockDownloads.updateDownloadEpisode).toHaveBeenCalledWith(
    45,
    { position_seconds: 6, progress_percent: 20 },
    "account-a",
    "server",
  );
  expect(mockDownloads.updateDownloadEpisode).toHaveBeenCalledWith(
    46,
    { is_finished: true },
    "account-a",
    "server",
  );
  expect(mockDownloads.updateDownloadEpisode).toHaveBeenCalledWith(
    47,
    { position_seconds: 30, progress_percent: 100 },
    "account-a",
    "server",
  );
  expect(mockDownloads.updateDownloadEpisode).not.toHaveBeenCalledWith(
    48,
    expect.anything(),
    "account-a",
    "server",
  );
});

it("refreshes downloaded transcript readiness even when artwork has not changed", async () => {
  mockParams.tab = "downloads";
  const episode = {
    id: 42,
    title: "Retained audio",
    transcript_status: "none",
  };
  mockDownloads.downloads = {
    "account-a:42": {
      episode,
      scopeId: "account-a",
      downloadedAt: 1,
      localPath: "file:///saved.mp3",
      size: 1024,
    },
  };
  jest.mocked(podcastApi.getEpisodesBatch).mockResolvedValueOnce([
    {
      episode: { ...episode, transcript_status: "completed" },
      feed: { id: 7, title: "Feed" },
    },
  ] as never);
  mockDownloads.updateDownloadEpisode.mockImplementationOnce(
    (id, update, scopeId) => {
      const key = `${scopeId}:${id}`;
      mockDownloads.downloads = {
        ...mockDownloads.downloads,
        [key]: {
          ...mockDownloads.downloads[key],
          episode: { ...episode, ...update },
        },
      };
    },
  );
  const view = renderHome();
  const intensive = () =>
    screen.getByRole("button", {
      name: "Open Retained audio in Intensive Listening",
    });
  expect(intensive().props.accessibilityHint).toBe(
    "Generate for Intensive Listening",
  );
  await waitFor(() =>
    expect(mockDownloads.updateDownloadEpisode).toHaveBeenCalledWith(
      42,
      expect.objectContaining({ transcript_status: "completed" }),
      "account-a",
      "server",
    ),
  );
  rerenderHome(view);
  expect(intensive().props.accessibilityHint).toBe("Open Intensive Listening");
});

it("keeps a downloaded transcript busy through stale metadata and makes it actionable when ready", async () => {
  mockParams.tab = "downloads";
  const key = "account-a:42";
  const episode = {
    id: 42,
    title: "Retained audio",
    transcript_status: "pending",
  };
  mockDownloads.downloads = {
    [key]: {
      episode,
      scopeId: "account-a",
      downloadedAt: 1,
      localPath: "file:///saved.mp3",
      size: 1024,
    },
  };
  jest.mocked(podcastApi.getEpisodesBatch).mockResolvedValue([
    {
      episode: { ...episode, transcript_status: "none" },
      feed: { id: 7, title: "Feed" },
    },
  ] as never);
  const view = renderHome();
  const intensive = () =>
    screen.getByRole("button", {
      name: "Open Retained audio in Intensive Listening",
    });
  await waitFor(() =>
    expect(podcastApi.getEpisodesBatch).toHaveBeenCalledWith([42]),
  );
  expect(mockDownloads.updateDownloadEpisode).not.toHaveBeenCalled();
  expect(screen.getByText("Transcription queued")).toBeVisible();
  expect(
    screen.getByTestId("downloaded-episode-row-42-transcript-spinner"),
  ).toBeVisible();
  expect(intensive()).toBeDisabled();

  function publish(transcript_status: string) {
    mockDownloads.downloads = {
      [key]: {
        ...mockDownloads.downloads[key],
        episode: { ...episode, transcript_status },
      },
    };
    rerenderHome(view);
  }

  publish("processing");
  expect(screen.queryByText("Transcription queued")).toBeNull();
  expect(screen.getByText("Transcribing")).toBeVisible();
  fireEvent.press(intensive());
  expect(mockOpenIntensive).not.toHaveBeenCalled();

  publish("completed");
  expect(screen.queryByText("Transcribing")).toBeNull();
  expect(
    screen.queryByTestId("downloaded-episode-row-42-transcript-spinner"),
  ).toBeNull();
  expect(intensive()).toBeEnabled();
  fireEvent.press(intensive());
  expect(mockOpenIntensive).toHaveBeenCalledTimes(1);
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
  expect(screen.queryByText("No subscriptions yet")).toBeNull();
  mockScope = "account-a";
  rerender();
  layoutLibraryGrid(); // Account admission mounts a new pager and viewport.
  expect(screen.queryByText("No subscriptions yet")).toBeNull();
  mockSubscriptionFeeds = [{ id: 7, title: "Restored podcast" }];
  mockSubscriptionsLoaded = true;
  rerender();
  expect(screen.getByText("Restored podcast")).toBeTruthy();
  expect(screen.queryByText("No subscriptions yet")).toBeNull();
  mockSubscriptionFeeds = [];
  rerender();
  expect(screen.getByText("No subscriptions yet")).toBeTruthy();
});

it("opens Search from the empty podcast library", async () => {
  mockParams.tab = "library";
  mockSubscriptionsLoaded = true;
  renderHome();

  fireEvent.press(screen.getByRole("button", { name: "Find podcasts" }));

  expect(await screen.findByTestId("podcast-search-field")).toBeVisible();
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

it("bounds the Listen grid and keeps a settled card in place when an offscreen feed loses its measurement", async () => {
  mockParams.tab = "library";
  mockSubscriptionsLoaded = true;
  mockSubscriptionFeeds = Array.from({ length: 200 }, (_, id) => ({
    id,
    title: `Bounded feed ${id}`,
  }));
  const view = renderHome();
  const grid = screen.getByTestId("podcast-library-grid");
  const layout = (height: number, width: number) => ({
    nativeEvent: { layout: { height, width, x: 0, y: 0 } },
  });
  const headerHeight = 310;
  const rowHeight = 200;
  fireEvent(
    screen.getByText("200 subscriptions"),
    "layout",
    layout(headerHeight, 390),
  );
  expect(screen.queryAllByText(/^Bounded feed /)).toHaveLength(4);
  const measureMountedCards = () => {
    for (const card of screen.getAllByText(/^Bounded feed /)) {
      fireEvent(card, "layout", layout(rowHeight, 175));
    }
  };
  measureMountedCards();
  await screen.findByText("Bounded feed 4");
  measureMountedCards();
  expect(screen.queryByText("Bounded feed 100")).toBeNull();
  const offset = headerHeight + 50 * rowHeight;
  fireEvent.scroll(grid, {
    nativeEvent: {
      contentOffset: { x: 0, y: offset },
      contentSize: { width: 390, height: headerHeight + 100 * rowHeight },
      layoutMeasurement: { width: 390, height: 800 },
    },
  });
  const anchor = "Bounded feed 100";
  await screen.findByText(anchor);
  expect(screen.queryAllByText(/^Bounded feed /).length).toBeLessThan(80);
  expect(screen.queryByText("Bounded feed 4")).toBeNull();
  // Inspect the actual positioned host below the separately measured header.
  // No second scroll event is sent.
  const positionedCell = (title: string) => {
    let cell = screen.getByText(title).parent;
    while (
      cell &&
      !(
        typeof cell.type === "string" &&
        StyleSheet.flatten(cell.props.style)?.position === "absolute"
      )
    )
      cell = cell.parent;
    return cell;
  };
  const expectAnchorAtViewportTop = () =>
    expect(positionedCell(anchor)).toHaveStyle({ top: offset - headerHeight });
  measureMountedCards();
  expectAnchorAtViewportTop();
  // Replace both keys in the previously measured offscreen row. The visible
  // card must not move on the data commit or on subsequent layout callbacks.
  mockSubscriptionFeeds = mockSubscriptionFeeds.map((feed) =>
    feed.id === 4 || feed.id === 5 ? { ...feed, id: 1000 + feed.id } : feed,
  );
  rerenderHome(view);
  expectAnchorAtViewportTop();
  measureMountedCards();
  expectAnchorAtViewportTop();

  // Taller metadata in one column must advance both cards in the next row.
  fireEvent(screen.getByText(anchor), "layout", layout(rowHeight + 44, 175));
  for (const id of [102, 103]) {
    expect(positionedCell(`Bounded feed ${id}`)).toHaveStyle({
      top: offset - headerHeight + rowHeight + 44,
    });
  }
});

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
  expect(
    await screen.findByRole("button", { name: "Reload trending podcasts" }),
  ).toBeEnabled();
  expect(screen.queryByText("No podcasts found")).toBeNull();
  expect(podcastApi.getTrending).not.toHaveBeenCalled();

  selectTab("favorites");
  const retryFavorites = await screen.findByRole("button", {
    name: "Reload favorite episodes",
  });
  expect(screen.queryByText("No favorite episodes yet")).toBeNull();
  expect(podcastApi.getFavorites).not.toHaveBeenCalled();

  // Retry repairs a stale native offline snapshot through the app-level owner.
  jest.mocked(refreshMobileQueryConnectivity).mockImplementation(() => {
    onlineManager.setOnline(true);
    jest.mocked(fixture.storage.query).mockRestore();
    fixture.runtime.setAvailable(true);
  });
  fireEvent.press(retryFavorites);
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
  const retrySearch = await screen.findByRole("button", {
    name: "Reload podcast search results",
  });
  expect(screen.queryByText(/No podcasts found/)).toBeNull();
  expect(podcastApi.search).not.toHaveBeenCalled();

  jest
    .mocked(refreshMobileQueryConnectivity)
    .mockImplementation(() => onlineManager.setOnline(true));
  fireEvent.press(retrySearch);
  expect(await screen.findByText("Matching show")).toBeTruthy();
  expect(
    jest.mocked(podcastApi.search).mock.calls.map(([query]) => query),
  ).toEqual(["science"]);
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
  expect(
    screen.queryByRole("button", { name: "Reload favorite episodes" }),
  ).toBeNull();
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
  expect(
    screen.queryByRole("button", { name: "Reload favorite episodes" }),
  ).toBeNull();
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

it.each([false, true])(
  "keeps Downloads pending until its account scope is admitted (saved=%s)",
  async (saved) => {
    mockParams.tab = "downloads";
    mockScope = null;
    mockDownloads.downloads = {
      "other:100": {
        scopeId: "other",
        episode: { id: 100, title: "Private other account download" },
        localPath: "file:///private-other.mp3",
        downloadedAt: 1,
        size: 1024,
      },
      ...(saved
        ? {
            "account-a:99": {
              scopeId: "account-a",
              episode: {
                id: 99,
                title: "Saved download",
                duration_seconds: 600,
              },
              localPath: "file:///saved-download.mp3",
              downloadedAt: 1,
              size: 1024,
            },
          }
        : {}),
    };
    const view = renderHome();
    expect(
      screen.getByRole("progressbar", { name: "Loading downloads…" }),
    ).toBeVisible();
    expect(screen.queryByText("No downloaded episodes")).toBeNull();
    expect(screen.queryByText("Saved download")).toBeNull();
    expect(screen.queryByText("Private other account download")).toBeNull();

    mockScope = "account-a";
    rerenderHome(view);
    expect(
      screen.getByText(saved ? "Saved download" : "No downloaded episodes"),
    ).toBeVisible();
    expect(
      screen.queryByRole("progressbar", { name: "Loading downloads…" }),
    ).toBeNull();
    expect(screen.queryByText("Private other account download")).toBeNull();
    await act(async () => {});
  },
);

it("keeps scoped task actions and completed episodes in the same native downloads list", async () => {
  mockParams.tab = "downloads";
  const episode = {
    id: 42,
    title: "Failed practice episode",
    image_url: "https://media.test/cover.webp",
    artwork: { thumbnail_url: "https://media.test/thumb.webp" },
  };
  mockDownloads.activeDownloads = {
    "account-a:42": {
      episodeId: 42,
      episode,
      progress: 0.28,
      status: "error",
      scopeId: "account-a",
      error: "file:///private/token-secret",
    },
    "other:43": {
      episodeId: 43,
      episode: { id: 43, title: "Private other account episode" },
      progress: 0.1,
      status: "error",
      scopeId: "other",
    },
  };
  const view = renderHome();
  const list = screen.getByTestId("podcast-downloads-list");
  expect(within(list).getByText("Failed practice episode")).toBeTruthy();
  expect(mockArtworkRender).toHaveBeenCalledWith(
    expect.objectContaining({
      uris: ["https://media.test/thumb.webp", "https://media.test/cover.webp"],
    }),
  );
  expect(screen.queryByText("Private other account episode")).toBeNull();
  expect(screen.queryByText(/token-secret|28%/)).toBeNull();
  expect(
    screen.getByText("Failed episodes aren't saved on this device."),
  ).toBeTruthy();
  fireEvent.press(
    screen.getByLabelText("Retry download for Failed practice episode"),
  );
  fireEvent.press(
    screen.getByLabelText("Cancel download for Failed practice episode"),
  );
  expect(downloadService.retryDownload).toHaveBeenCalledWith(42, true);
  expect(downloadService.cancelDownload).toHaveBeenCalledWith(42);
  expect(downloadService.deleteDownload).not.toHaveBeenCalled();
  mockDownloads.activeDownloads = {
    "account-a:42": {
      ...mockDownloads.activeDownloads["account-a:42"],
      status: "downloading",
      progress: 0.12,
    },
  };
  rerenderHome(view);
  expect(screen.getByRole("progressbar").props.accessibilityValue.now).toBe(12);
  expect(
    screen.queryByText("Failed episodes aren't saved on this device."),
  ).toBeNull();
});

it("keeps active tasks and finished downloads together without a completion text badge, then remounts for the library grid", () => {
  mockParams.tab = "downloads";
  mockDownloads.activeDownloads = Object.fromEntries(
    Array.from({ length: 12 }, (_, id) => [
      `account-a:${id}`,
      {
        episodeId: id,
        episode: { id, title: `Active episode ${id}` },
        progress: 0,
        status: "pending",
        scopeId: "account-a",
      },
    ]),
  );
  mockDownloads.downloads = {
    "account-a:99": {
      episode: {
        id: 99,
        title: "Retained downloaded episode",
        duration_seconds: 600,
        is_finished: true,
      },
      localPath: "file:///retained.mp3",
      downloadedAt: 1,
      size: 1024,
      scopeId: "account-a",
    },
  };
  mockSubscriptionsLoaded = true;
  mockSubscriptionFeeds = [{ id: 7, title: "Library after downloads" }];
  renderHome();
  const list = screen.getByTestId("podcast-downloads-list");
  expect(within(list).getByText("Active episode 11")).toBeTruthy();
  expect(within(list).getByText("Retained downloaded episode")).toBeTruthy();
  expect(
    within(list).getByRole("button", {
      name: "Play downloaded episode Retained downloaded episode",
    }),
  ).toHaveAccessibilityValue({ text: "Completed" });
  expect(
    within(screen.getByTestId("downloaded-episode-row-99")).queryByText(
      "Completed",
    ),
  ).toBeNull();
  expect(screen.getAllByText("Waiting to download")).toHaveLength(12);
  selectTab("library");
  layoutLibraryGrid();
  expect(screen.getByText("Library after downloads")).toBeTruthy();
});

it("bounds the initial Continue rail while retaining access to its final episode", async () => {
  mockParams.tab = "library";
  mockSubscriptionsLoaded = true;
  mockSubscriptionFeeds = [{ id: 7, title: "Test Feed" }];
  mockRecentlyPlayed = Array.from({ length: 10 }, (_, id) => ({
    episode: {
      id,
      title: `Bounded continue ${id}`,
      position_seconds: 30,
      duration_seconds: 600,
    },
    feed: { id: 7, title: "Test Feed" },
  }));
  renderHome();
  expect(screen.getByText("Bounded continue 0")).toBeTruthy();
  expect(screen.queryAllByText(/^Bounded continue /).length).toBeLessThan(10);
  expect(screen.queryByText("Bounded continue 9")).toBeNull();
  const rail = screen
    .UNSAFE_getAllByType(GestureScrollView)
    .find((node) => node.props.testID === "podcast-continue-listening-rail");
  expect(rail).toBeDefined();
  fireEvent(rail!, "layout", {
    nativeEvent: { layout: { height: 300, width: 390, x: 0, y: 0 } },
  });
  // Real cell measurements own offsets; the rail cannot assume a web rem.
  screen.queryAllByText(/^Bounded continue /).forEach((node, index) => {
    fireEvent(node, "layout", {
      nativeEvent: {
        layout: { height: 300, width: 136.5, x: index * 136.5, y: 0 },
      },
    });
  });
  fireEvent(rail!, "contentSizeChange", 1365, 300);
  fireEvent.scroll(rail!, {
    nativeEvent: {
      contentOffset: { x: 1000, y: 0 },
      contentSize: { width: 1365, height: 300 },
      layoutMeasurement: { width: 390, height: 300 },
    },
  });
  await waitFor(() =>
    expect(screen.getByText("Bounded continue 9")).toBeTruthy(),
  );
  fireEvent.press(screen.getByText("Bounded continue 9"));
  expect(mockRouter.push).toHaveBeenCalledWith({
    pathname: "/podcast/player",
    params: { episodeId: "9", sourceType: "library", sourceName: "Listen" },
  });
});

it("keeps Continue Listening gesture ownership and episode routing", () => {
  mockParams.tab = "library";
  mockSubscriptionsLoaded = true;
  mockSubscriptionFeeds = [{ id: 7, title: "Test Feed" }];
  mockRecentlyPlayed = [
    {
      episode: {
        id: 42,
        title: "Continue episode",
        duration_seconds: 600,
        position_seconds: 30,
      },
      feed: { id: 7, title: "Test Feed" },
    },
  ];
  renderHome();
  expect(screen.getByRole("tab", { name: "Listen" })).toBeSelected();
  const rail = screen
    .UNSAFE_getAllByType(GestureScrollView)
    .find((node) => node.props.testID === "podcast-continue-listening-rail");
  expect(rail?.props).toMatchObject({
    horizontal: true,
    nestedScrollEnabled: true,
    disallowInterruption: true,
    shouldActivateOnStart: false,
  });
  fireEvent.press(screen.getByText("Continue episode"));
  expect(mockRouter.push).toHaveBeenCalledWith({
    pathname: "/podcast/player",
    params: { episodeId: "42", sourceType: "library", sourceName: "Listen" },
  });
  expect(mockRouter.setParams).not.toHaveBeenCalled();
});

it("reuses matching feed artwork in Continue without replacing distinct episode artwork", async () => {
  mockParams.tab = "library";
  mockSubscriptionsLoaded = true;
  const feed = {
    id: 7,
    title: "Test Feed",
    image_url: "https://media.test/shared.jpg",
    artwork: {
      thumbnail_url: "/api/podcast/feed/7/artwork?variant=thumb",
      image_url: "https://media.test/shared.jpg",
    },
  };
  const recent = [
    {
      episode: {
        id: 42,
        title: "Shared artwork episode",
        duration_seconds: 600,
        position_seconds: 30,
        image_url: "https://media.test/shared.jpg",
        artwork: {
          thumbnail_url: "/api/podcast/episode/42/artwork?variant=thumb",
          image_url: "https://media.test/shared.jpg",
        },
      },
      feed,
    },
    {
      episode: {
        id: 43,
        title: "Distinct artwork episode",
        duration_seconds: 600,
        position_seconds: 30,
        image_url: "https://media.test/distinct.jpg",
        artwork: {
          thumbnail_url: "/api/podcast/episode/43/artwork?variant=thumb",
          image_url: "https://media.test/distinct.jpg",
        },
      },
      feed,
    },
  ];
  mockRecentlyPlayed = recent;
  mockSubscriptionFeeds = [feed];
  renderHome();
  await screen.findByText("Distinct artwork episode");
  expect(mockArtworkRender).toHaveBeenCalledWith(
    expect.objectContaining({
      uris: [
        "/api/podcast/feed/7/artwork?variant=thumb",
        "https://media.test/shared.jpg",
        "/api/podcast/episode/42/artwork?variant=thumb",
      ],
    }),
  );
  expect(mockArtworkRender).toHaveBeenCalledWith(
    expect.objectContaining({
      uris: [
        "/api/podcast/episode/43/artwork?variant=thumb",
        "https://media.test/distinct.jpg",
        "/api/podcast/feed/7/artwork?variant=thumb",
        "https://media.test/shared.jpg",
      ],
    }),
  );
});

it("keeps the saved Continue Listening rail mounted while paging through Search", async () => {
  mockParams.tab = "library";
  mockSubscriptionsLoaded = true;
  mockSubscriptionFeeds = [{ id: 7, title: "Test Feed" }];
  const saved = [
    {
      episode: {
        id: 42,
        title: "Continue episode",
        image_url: "https://media.test/continue-cover.jpg",
        duration_seconds: 600,
        position_seconds: 30,
      },
      feed: { id: 7, title: "Test Feed" },
    },
  ];
  jest.mocked(authFetch).mockImplementation(async () => Response.json(saved));
  await fixture.runtime.synchronize(
    snapshotLocalResource("podcast", podcastRecentResource(authFetch, "en-US")),
    true,
  );
  jest
    .mocked(useMobilePodcastRecentlyPlayed)
    .mockImplementation(
      jest.requireActual<typeof import("./recentlyPlayedQueries")>(
        "./recentlyPlayedQueries",
      ).useMobilePodcastRecentlyPlayed,
    );
  renderHome();
  await screen.findByText("Continue episode");
  expect(mockArtworkRender).toHaveBeenCalledWith(
    expect.objectContaining({
      uris: expect.arrayContaining(["https://media.test/continue-cover.jpg"]),
      revealOnDisplay: true,
    }),
  );
  const rail = screen.getByTestId("podcast-continue-listening-rail");

  for (let index = 0; index < 2; index += 1) {
    selectTab("search");
    expect(
      screen.getByText("Continue episode", { includeHiddenElements: true }),
    ).toBeTruthy();
    expect(
      screen.getByTestId("podcast-continue-listening-rail", {
        includeHiddenElements: true,
      }),
    ).toBe(rail);
    selectTab("library");
    expect(screen.getByTestId("podcast-continue-listening-rail")).toBe(rail);
    expect(screen.queryByRole("progressbar")).toBeNull();
  }
});

it("revalidates on focus and retains Continue Listening until a held manual refresh publishes", async () => {
  mockParams.tab = "library";
  mockSubscriptionsLoaded = true;
  mockSubscriptionFeeds = [
    { id: 7, title: "Existing Feed" },
    { id: 8, title: "Refresh Feed" },
  ];
  mockRecentlyPlayed = [
    {
      episode: {
        id: 42,
        title: "Previously loaded episode",
        duration_seconds: 600,
        position_seconds: 30,
      },
      feed: { id: 7, title: "Existing Feed" },
    },
  ];
  const held = new Promise<void>((resolve) => {
    releaseRecentRefresh = resolve;
  });
  mockRefetchRecent.mockReturnValueOnce(held);
  const view = renderHome();
  await act(async () => {
    for (const effect of mockFocusEffects) effect();
  });
  expect(mockRevalidateRecent).toHaveBeenCalledTimes(1);
  fireEvent.press(screen.getByLabelText("Refresh podcast library"));
  expect(mockRefetchSubscriptions).toHaveBeenCalledTimes(1);
  expect(mockRefetchRecent).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Previously loaded episode")).toBeTruthy();
  expect(screen.queryByRole("progressbar")).toBeNull();
  await act(async () => {
    mockRecentlyPlayed = [
      {
        episode: {
          id: 43,
          title: "Manually refreshed episode",
          duration_seconds: 600,
          position_seconds: 45,
        },
        feed: { id: 8, title: "Refresh Feed" },
      },
    ];
    releaseRecentRefresh?.();
    rerenderHome(view);
  });
  expect(screen.queryByText("Previously loaded episode")).toBeNull();
  expect(screen.getByText("Manually refreshed episode")).toBeTruthy();
});

it("withdraws Continue Listening entries as subscription membership changes", () => {
  mockParams.tab = "library";
  mockSubscriptionsLoaded = true;
  mockSubscriptionFeeds = [
    { id: 7, title: "First show" },
    { id: 8, title: "Second show" },
  ];
  mockRecentlyPlayed = mockSubscriptionFeeds.map((feed) => ({
    episode: {
      id: feed.id + 10,
      title: `${feed.title} episode`,
      duration_seconds: 600,
      position_seconds: 30,
    },
    feed,
  }));
  const view = renderHome();
  expect(screen.getByText("First show episode")).toBeTruthy();
  expect(screen.getByText("Second show episode")).toBeTruthy();
  mockSubscriptionFeeds = mockSubscriptionFeeds.slice(1);
  rerenderHome(view);
  expect(screen.queryByText("First show episode")).toBeNull();
  expect(screen.getByText("Second show episode")).toBeTruthy();
});

it("keeps library toolbar touch targets at least 44 points", () => {
  mockParams.tab = "library";
  mockSubscriptionsLoaded = true;
  renderHome();
  for (const label of [
    "Refresh podcast library",
    "Import podcast subscriptions",
    "Export podcast subscriptions",
  ]) {
    const button = screen.getByLabelText(label);
    const style = StyleSheet.flatten(button.props.style);
    const hitSlop = button.props.hitSlop;
    const horizontal =
      typeof hitSlop === "number"
        ? hitSlop * 2
        : (hitSlop?.left ?? 0) + (hitSlop?.right ?? 0);
    const vertical =
      typeof hitSlop === "number"
        ? hitSlop * 2
        : (hitSlop?.top ?? 0) + (hitSlop?.bottom ?? 0);
    expect(style.width + horizontal).toBeGreaterThanOrEqual(44);
    expect(style.height + vertical).toBeGreaterThanOrEqual(44);
  }
});

it("switches accessible favorite grouping without changing route params", async () => {
  mockParams.tab = "favorites";
  renderHome();
  await screen.findByText("Saved favorite");
  expect(
    screen.getByLabelText("By favorite time").props.accessibilityState.selected,
  ).toBe(true);
  fireEvent.press(screen.getByLabelText("Group by channel"));
  expect(
    screen.getByLabelText("Group by channel").props.accessibilityState.selected,
  ).toBe(true);
  expect(mockRouter.setParams).not.toHaveBeenCalled();
});

it("classifies and trims a pasted RSS URL using the real classifier before opening feed details", async () => {
  jest.mocked(podcastApi.preview).mockResolvedValue({
    feed: { id: 42, title: "Direct RSS Feed" },
    episodes: [],
    is_subscribed: false,
    total_episodes: 0,
  } as never);
  renderHome();
  fireEvent.changeText(
    screen.getByTestId("podcast-search-field"),
    "  https://feeds.example.test/show.xml  ",
  );
  fireEvent.press(
    screen.getByLabelText("Search podcasts or enter a podcast feed link"),
  );
  await waitFor(() =>
    expect(podcastApi.preview).toHaveBeenCalledWith(
      "https://feeds.example.test/show.xml",
    ),
  );
  expect(podcastApi.search).not.toHaveBeenCalled();
  const route = new URL(mockRouter.push.mock.calls[0][0], "https://app.test");
  expect(route.pathname).toBe("/podcast/42");
  expect(route.searchParams.get("title")).toBe("Direct RSS Feed");
});

it("shows real metadata without a NEW fallback on Podcast Search cards", async () => {
  const explicitShow = {
    title: "Explicit show",
    rss_url: "https://example.test/explicit.xml",
    categories: [],
    is_subscribed: false,
    episode_count: 0,
    explicit: true,
  };
  jest.mocked(podcastApi.search).mockResolvedValueOnce([
    explicitShow,
    {
      title: "Counted show",
      rss_url: "https://example.test/counted.xml",
      categories: [],
      is_subscribed: false,
      episode_count: 23,
    },
  ]);

  renderHome();
  expect(await screen.findByText("Trending show")).toBeVisible();
  expect(screen.queryByText("NEW")).toBeNull();

  fireEvent.changeText(screen.getByTestId("podcast-search-field"), "show");
  fireEvent.press(
    screen.getByLabelText("Search podcasts or enter a podcast feed link"),
  );

  expect(await screen.findByText("Explicit show")).toBeVisible();
  expect(screen.getByText("23 EPS")).toBeVisible();
  expect(screen.getByText("EXPLICIT")).toBeVisible();
  expect(screen.queryByText("NEW")).toBeNull();
});

it("loads discovery categories and updates the selected category", async () => {
  jest
    .mocked(podcastApi.getCategories)
    .mockResolvedValue([
      { id: "education", slug: "education", name: "Education" },
    ] as never);
  renderHome();
  await screen.findByText("Education");
  expect(screen.getByLabelText("Subscribe to Trending show")).toBeTruthy();
  fireEvent.press(screen.getByText("Education"));
  expect(await screen.findByText("Trending in Education")).toBeTruthy();
});

it("shows bundled onboarding charts offline and retains first-view artwork on scroll-back", async () => {
  mockScope = null;
  onlineManager.setOnline(false);
  render(
    <QueryClientProvider client={client}>
      <HomeSetupPodcasts
        active
        canFinish={false}
        keyboardVisible={false}
        uploadFeedback={null}
        onFinish={() => undefined}
      />
    </QueryClientProvider>,
  );

  expect(screen.getByText("All Ears English Podcast")).toBeVisible();
  expect(
    screen.getByLabelText("Subscribe to All Ears English Podcast"),
  ).toBeDisabled();
  const admittedArtwork = () =>
    screen
      .UNSAFE_getAllByType(PodcastArtworkImage)
      .map(({ props }) => props)
      .filter(({ uris }) => uris);
  expect(admittedArtwork()).toEqual([]);

  const { props: list } = screen.UNSAFE_getByType(FlatList);
  const makeViewable = (index: number) =>
    act(async () => {
      list.onViewableItemsChanged({
        viewableItems: [{ item: list.data[index] }],
      });
    });
  const cachedArtwork = (uri: string) =>
    expect.objectContaining({ uris: [uri], cacheOnly: true });
  const [first, second] = list.data;
  expect(first.artwork_url).toMatch(/^https:\/\/is1-ssl\.mzstatic\.com\//);

  await makeViewable(0);
  expect(admittedArtwork()).toEqual([cachedArtwork(first.artwork_url)]);

  const both = [
    cachedArtwork(first.artwork_url),
    cachedArtwork(second.artwork_url),
  ];
  await makeViewable(1);
  expect(admittedArtwork()).toEqual(both);
  await makeViewable(0);
  expect(admittedArtwork()).toEqual(both);

  fireEvent.press(screen.getByRole("button", { name: "Science" }));
  expect(screen.getByText("Hidden Brain")).toBeVisible();
  expect(screen.queryByText("All Ears English Podcast")).toBeNull();
});

it("browses onboarding charts locally and submits live search with the selected category", async () => {
  const filteredShow = {
    title: "Physics podcast",
    rss_url: "https://example.test/physics.xml",
    categories: [{ slug: "science", name: "Science" }],
    is_subscribed: false,
  };
  jest.mocked(podcastApi.search).mockResolvedValueOnce([filteredShow]);
  jest.mocked(podcastApi.subscribe).mockResolvedValueOnce({
    id: 15,
    title: filteredShow.title,
    rss_url: filteredShow.rss_url,
  });
  render(
    <QueryClientProvider client={client}>
      <HomeSetupPodcasts
        active
        canFinish={false}
        keyboardVisible={false}
        uploadFeedback={null}
        onFinish={() => undefined}
      />
    </QueryClientProvider>,
  );

  expect(screen.getByText("All Ears English Podcast")).toBeVisible();
  const searchField = () => screen.getByLabelText("Search podcasts");
  fireEvent.changeText(searchField(), "physics");
  fireEvent.press(screen.getByRole("button", { name: "Science" }));
  expect(
    screen.getByRole("button", { name: "Science", selected: true }),
  ).toBeVisible();
  expect(screen.getByText("Hidden Brain")).toBeVisible();
  expect(podcastApi.search).not.toHaveBeenCalled();

  fireEvent(searchField(), "submitEditing");
  await waitFor(() =>
    expect(podcastApi.search).toHaveBeenCalledWith(
      "physics",
      expect.any(Number),
      "science",
    ),
  );
  fireEvent.press(
    await screen.findByLabelText("Subscribe to Physics podcast"),
    {
      stopPropagation: jest.fn(),
    },
  );
  expect(
    await screen.findByLabelText("Subscribed to Physics podcast"),
  ).toBeVisible();
  expect(podcastApi.subscribe).toHaveBeenCalledWith(
    filteredShow.rss_url,
    filteredShow.title,
  );

  fireEvent.press(screen.getByRole("button", { name: "All" }));
  expect(screen.getByText("All Ears English Podcast")).toBeVisible();
  expect(podcastApi.search).toHaveBeenCalledTimes(1);
  expect(podcastApi.getCategories).not.toHaveBeenCalled();
  expect(podcastApi.getTrending).not.toHaveBeenCalled();
});

it("keeps other shows and setup completion available while subscription saves are pending", async () => {
  const featured = {
    title: "All Ears English Podcast",
    rss_url: "https://feeds.megaphone.fm/allearsenglish",
  };
  let accept!: (feed: PodcastFeed) => void;
  let reject!: (error: Error) => void;
  jest
    .mocked(podcastApi.subscribe)
    .mockReturnValueOnce(
      new Promise((resolve) => {
        accept = resolve;
      }),
    )
    .mockReturnValueOnce(
      new Promise((_, fail) => {
        reject = fail;
      }),
    );
  const onFinish = jest.fn();
  render(
    <QueryClientProvider client={client}>
      <HomeSetupPodcasts
        active
        canFinish={false}
        keyboardVisible={false}
        uploadFeedback={null}
        onFinish={onFinish}
      />
    </QueryClientProvider>,
  );

  const pressEvent = { stopPropagation: jest.fn() };
  fireEvent.press(
    screen.getByLabelText("Subscribe to All Ears English Podcast"),
    pressEvent,
  );
  expect(
    screen.queryByLabelText("Subscribed to All Ears English Podcast"),
  ).toBeNull();
  const second = screen.getByLabelText("Subscribe to Short Wave");
  expect(second).toBeEnabled();
  fireEvent.press(second, pressEvent);
  fireEvent.press(screen.getByRole("button", { name: "Not now" }));
  expect(onFinish).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(podcastApi.subscribe).toHaveBeenCalledTimes(2));

  await act(async () =>
    accept({
      ...featured,
      id: 17,
      episode_import_status: "pending",
    }),
  );
  expect(
    await screen.findByLabelText("Subscribed to All Ears English Podcast"),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "Done" })).toBeEnabled();
  await act(async () => reject(new Error("subscription save failed")));
  expect(screen.queryByLabelText("Subscribed to Short Wave")).toBeNull();
  expect(await screen.findByLabelText("Subscribe to Short Wave")).toBeEnabled();
});

const subscriptionFile = {
  uri: "file:///cache/DocumentPicker/subscriptions.opml",
  name: "subscriptions.opml",
  mimeType: "application/octet-stream",
  lastModified: 0,
};

it("shows a single-line notice when a podcast library import fails", async () => {
  mockParams.tab = "library";
  mockSubscriptionsLoaded = true;
  jest.mocked(getDocumentAsync).mockResolvedValueOnce({
    canceled: false,
    assets: [subscriptionFile],
  });
  jest
    .mocked(podcastApi.importOPMLFromFile)
    .mockRejectedValueOnce({ status: 400 });
  renderHome();

  const importButton = await screen.findByRole("button", {
    name: "Import podcast subscriptions",
  });
  await act(async () => fireEvent.press(importButton));

  const notice = getActiveNativeNotice();
  expect(notice).toMatchObject({
    message: { id: "podcast:import.failedTitle" },
    singleLine: true,
    tone: "warning",
  });
  expect(notice?.title).toBeUndefined();
  expect(getActiveNativeDialog()).toBeNull();
});

it("shows a compact system alert for partial imports from Listen", async () => {
  mockParams.tab = "library";
  mockSubscriptionsLoaded = true;
  jest.mocked(getDocumentAsync).mockResolvedValueOnce({
    canceled: false,
    assets: [subscriptionFile],
  });
  jest.mocked(podcastApi.importOPMLFromFile).mockResolvedValueOnce({
    total: 3,
    imported: 1,
    skipped: 1,
    failed: 1,
    errors: [
      {
        title: "Unavailable show",
        rss_url: "https://example.test/feed.xml",
        error: "HTTP 404 for https://example.test/feed.xml",
      },
    ],
  });
  renderHome();

  const importButton = await screen.findByRole("button", {
    name: "Import podcast subscriptions",
  });
  await act(async () => fireEvent.press(importButton));

  expect(getActiveNativeDialog()).toMatchObject({
    kind: "alert",
    title: { id: "podcast:transfer.importTitle" },
    message: "1 imported, 1 failed.\n\nUnavailable show · Feed not found",
  });
  expect(screen.queryByTestId("opml-import-report-sheet")).toBeNull();
  expect(mockRefetchSubscriptions).toHaveBeenCalledTimes(1);
});

it("lets the user finish onboarding after a successful OPML import without closing a report", async () => {
  jest
    .mocked(getDocumentAsync)
    .mockResolvedValueOnce({ canceled: true, assets: null })
    .mockResolvedValueOnce({ canceled: false, assets: [subscriptionFile] });
  jest.mocked(podcastApi.importOPMLFromFile).mockResolvedValueOnce({
    total: 2,
    imported: 1,
    skipped: 1,
    errors: [],
  });
  const onFinish = jest.fn();
  render(
    <QueryClientProvider client={client}>
      <HomeSetupPodcasts
        active
        canFinish={false}
        keyboardVisible={false}
        uploadFeedback={null}
        onFinish={onFinish}
      />
    </QueryClientProvider>,
  );

  const importButton = () =>
    screen.getByRole("button", { name: "Import podcast subscriptions" });
  expect(screen.getByRole("button", { name: "Not now" })).toBeEnabled();
  await act(async () => fireEvent.press(importButton()));
  expect(podcastApi.importOPMLFromFile).not.toHaveBeenCalled();
  expect(getActiveNativeNotice()).toBeNull();
  expect(getActiveNativeDialog()).toBeNull();
  expect(importButton()).toBeEnabled();

  await act(async () => fireEvent.press(importButton()));
  expect(screen.queryByText("Subscription import results")).toBeNull();
  expect(getActiveNativeDialog()).toBeNull();
  expect(getActiveNativeNotice()).toMatchObject({
    message: {
      id: "podcast:import.importedCount",
      values: { count: 1, formattedCount: "1" },
    },
    tone: "success",
  });
  expect(podcastApi.importOPMLFromFile).toHaveBeenCalledWith(
    subscriptionFile.uri,
    subscriptionFile.name,
    nativeMultipartFetch,
  );
  expect(mockRefetchSubscriptions).toHaveBeenCalledTimes(1);
  fireEvent.press(screen.getByRole("button", { name: "Done" }));
  expect(onFinish).toHaveBeenCalledTimes(1);
});

it("queues a separate scrollable list of failure details after partial import progress closes", async () => {
  jest.mocked(getDocumentAsync).mockResolvedValueOnce({
    canceled: false,
    assets: [subscriptionFile],
  });
  let finishImport!: () => void;
  jest.mocked(podcastApi.importOPMLFromFile).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishImport = () =>
          resolve({
            total: 5,
            imported: 1,
            skipped: 0,
            failed: 4,
            errors: [
              {
                title: "Unavailable show",
                rss_url: "https://example.test/unavailable.xml",
                error: "HTTP 404 for https://example.test/unavailable.xml",
              },
              {
                title: "Slow show",
                rss_url: "https://example.test/slow.xml",
                error: "Connection timed out",
              },
              {
                title: "https://example.test/private.xml?token=secret",
                rss_url: "https://example.test/private.xml",
                error: "Invalid feed at /private/feed.xml",
              },
            ],
          });
      }),
  );
  render(
    <QueryClientProvider client={client}>
      <HomeSetupPodcasts
        active
        canFinish={false}
        keyboardVisible={false}
        uploadFeedback={null}
        onFinish={() => undefined}
      />
    </QueryClientProvider>,
  );

  const importButton = await screen.findByRole("button", {
    name: "Import podcast subscriptions",
  });
  await act(async () => {
    fireEvent.press(importButton);
  });
  const progressModal = screen
    .UNSAFE_getAllByType(Modal)
    .find((modal) => modal.props.visible);
  expect(progressModal).toBeDefined();
  const dismissProgress = progressModal?.props.onDismiss;
  await act(async () => finishImport());
  if (Platform.OS === "ios") {
    expect(getActiveNativeDialog()).toBeNull();
    await act(async () => dismissProgress());
  }
  expect(getActiveNativeDialog()).toMatchObject({
    kind: "alert",
    title: { id: "podcast:transfer.importTitle" },
    message: {
      id: "podcast:import.partialAlertMessage",
      values: { imported: "1", failed: "4" },
    },
    scrollableDetails: {
      actionLabel: { id: "podcast:import.viewFailedDetails" },
      title: { id: "podcast:import.resultsTitle" },
      content: [
        "Unavailable show · Feed not found",
        "Slow show · Feed unreachable",
        "Podcast subscription · Invalid feed",
        "Details unavailable for 1 more",
      ].join("\n"),
    },
  });
  expect(screen.queryByText("Subscription import results")).toBeNull();
  expect(getActiveNativeNotice()).toBeNull();
  expect(screen.getByRole("button", { name: "Done" })).toBeDisabled();
  await act(async () => dismissActiveNativeDialog(true));
  expect(screen.getByRole("button", { name: "Done" })).toBeEnabled();
});

it.each([
  {
    label: "no details",
    errors: [],
    expectedMessage: {
      id: "podcast:import.partialAlertMessage",
      values: { imported: "1", failed: "2" },
    },
  },
  {
    label: "two details",
    errors: [
      {
        title: "Unavailable show",
        rss_url: "https://example.test/unavailable.xml",
        error: "HTTP 404",
      },
      {
        title: "Slow show",
        rss_url: "https://example.test/slow.xml",
        error: "Connection timed out",
      },
    ],
    expectedMessage:
      "1 imported, 2 failed.\n\nUnavailable show · Feed not found\nSlow show · Feed unreachable",
  },
])(
  "keeps the compact system alert for a partial import with $label",
  async ({ errors, expectedMessage }) => {
    jest.mocked(getDocumentAsync).mockResolvedValueOnce({
      canceled: false,
      assets: [subscriptionFile],
    });
    jest.mocked(podcastApi.importOPMLFromFile).mockResolvedValueOnce({
      total: 3,
      imported: 1,
      skipped: 0,
      failed: 2,
      errors,
    });
    render(
      <QueryClientProvider client={client}>
        <HomeSetupPodcasts
          active
          canFinish={false}
          keyboardVisible={false}
          uploadFeedback={null}
          onFinish={() => undefined}
        />
      </QueryClientProvider>,
    );

    const importButton = await screen.findByRole("button", {
      name: "Import podcast subscriptions",
    });
    await act(async () => fireEvent.press(importButton));
    const dialog = getActiveNativeDialog();
    expect(dialog).toMatchObject({ kind: "alert", message: expectedMessage });
    expect(dialog?.scrollableDetails).toBeUndefined();
  },
);

it("shows the native failure alert for an unreadable OPML file and allows another import", async () => {
  jest.mocked(getDocumentAsync).mockResolvedValueOnce({
    canceled: false,
    assets: [subscriptionFile],
  });
  jest
    .mocked(podcastApi.importOPMLFromFile)
    .mockRejectedValueOnce({ status: 400 });
  render(
    <QueryClientProvider client={client}>
      <HomeSetupPodcasts
        active
        canFinish={false}
        keyboardVisible={false}
        uploadFeedback={null}
        onFinish={() => undefined}
      />
    </QueryClientProvider>,
  );

  const importButton = () =>
    screen.getByRole("button", { name: "Import podcast subscriptions" });
  await act(async () => fireEvent.press(importButton()));
  expect(getActiveNativeDialog()).toMatchObject({
    kind: "alert",
    title: { id: "podcast:import.failedTitle" },
    message: { id: "podcast:import.failedMessage" },
  });
  expect(getActiveNativeNotice()).toBeNull();
  expect(mockRefetchSubscriptions).not.toHaveBeenCalled();
  await act(async () => dismissActiveNativeDialog(true));
  expect(importButton()).toBeEnabled();
  expect(screen.getByRole("button", { name: "Not now" })).toBeEnabled();
});
