import React from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native/pure";
import { StyleSheet } from "react-native";
import { beforeEach, describe, expect, it, vi } from "vitest";

const routerMocks = vi.hoisted(() => ({
  params: { tab: "downloads" } as Record<string, string | undefined>,
  push: vi.fn(),
  replace: vi.fn(),
  setParams: vi.fn(),
}));

const podcastDiscoveryMocks = vi.hoisted(() => ({
  categories: [] as Array<{ id: string; slug: string; name: string }>,
  searchLimit: null as number | null,
  trending: [] as Array<Record<string, unknown>>,
  trendingLimit: null as number | null,
}));

const podcastHomeMocks = vi.hoisted(() => ({
  focusEffects: new Set<() => void | (() => void)>(),
  getRecentlyPlayed: vi.fn(),
  previewPodcast: vi.fn(),
  refetchSubscriptions: vi.fn(),
}));

vi.hoisted(() => {
  (globalThis as typeof globalThis & { __DEV__?: boolean }).__DEV__ = false;
});

vi.mock("react-native", async () => {
  const ReactModule = (await import("react")).default;
  const { createHostComponent, createReactNativeMock } =
    await import("../../test/reactNativeTestingMocks");
  const base = createReactNativeMock(ReactModule);
  const unset = Symbol("unset");
  class PagerAnimatedValue extends base.Animated.Value {
    interpolate(config: unknown) {
      return {
        ...super.interpolate(config),
        interpolate: (next: unknown) => super.interpolate(next),
      };
    }
  }

  const renderOptionalComponent = (
    component:
      React.ComponentType<unknown> | React.ReactElement | null | undefined,
  ) => {
    if (!component) return null;
    return typeof component === "function"
      ? ReactModule.createElement(component)
      : component;
  };

  const FlatList = ReactModule.forwardRef<unknown, Record<string, any>>(
    (props, ref) => {
      const previousNumColumns = ReactModule.useRef<unknown>(unset);

      if (
        previousNumColumns.current !== unset &&
        previousNumColumns.current !== props.numColumns
      ) {
        throw new Error(
          "Changing numColumns on the fly is not supported. Change the key prop on FlatList when changing the number of columns to force a fresh render of the component.",
        );
      }
      previousNumColumns.current = props.numColumns;

      const items = Array.from(props.data ?? []);
      return ReactModule.createElement(
        "FlatList",
        { ...props, ref },
        renderOptionalComponent(props.ListHeaderComponent),
        items.length === 0
          ? renderOptionalComponent(props.ListEmptyComponent)
          : items.map((item, index) =>
              ReactModule.createElement(
                ReactModule.Fragment,
                { key: props.keyExtractor?.(item, index) ?? index },
                props.renderItem?.({ item, index }),
              ),
            ),
        renderOptionalComponent(props.ListFooterComponent),
      );
    },
  );
  FlatList.displayName = "FlatList";

  return {
    ...base,
    // Native pager mechanics are covered by PodcastTabPager's Jest suite;
    // this adapter still mounts the real panes/list trees for column contracts.
    Animated: {
      ...base.Animated,
      Value: PagerAnimatedValue,
      Text: base.Text,
      ScrollView: base.ScrollView,
      event: () => () => undefined,
    },
    AccessibilityInfo: {
      isReduceMotionEnabled: async () => false,
      addEventListener: () => ({ remove: () => undefined }),
    },
    FlatList,
    SectionList: createHostComponent(ReactModule, "SectionList"),
    TouchableWithoutFeedback: createHostComponent(
      ReactModule,
      "TouchableWithoutFeedback",
    ),
  };
});

vi.mock("react-native-reanimated", async () => {
  const ReactModule = (await import("react")).default;
  return {
    ...(await import("../../test/reactNativeReanimatedMock")),
    useAnimatedRef: () => ReactModule.useRef(null),
    useScrollOffset: (_ref: unknown, offset: unknown) => offset,
    scrollTo: () => undefined,
  };
});

vi.mock("expo-router", async () => {
  const ReactModule = (await import("react")).default;
  return {
    useFocusEffect: (callback: () => void | (() => void)) => {
      const callbackRef = ReactModule.useRef(callback);
      callbackRef.current = callback;
      ReactModule.useEffect(() => {
        const invoke = () => callbackRef.current();
        podcastHomeMocks.focusEffects.add(invoke);
        const cleanup = invoke();
        return () => {
          podcastHomeMocks.focusEffects.delete(invoke);
          if (typeof cleanup === "function") cleanup();
        };
      }, []);
    },
    useLocalSearchParams: () => routerMocks.params,
    useRouter: () => ({
      push: routerMocks.push,
      replace: routerMocks.replace,
      setParams: routerMocks.setParams,
    }),
  };
});

vi.mock("./usePodcastLibraryPrewarm", () => ({
  usePodcastLibraryPrewarm: () => undefined,
}));

vi.mock("expo-audio", () => ({
  createAudioPlayer: vi.fn(),
  setAudioModeAsync: vi.fn(),
}));

vi.mock("@lumoralingo/shared", () => ({
  classifyPodcastSearchInput: (value: string) => {
    const input = value.trim();
    if (!input) return { kind: "empty" };
    if (!/^[a-z][a-z\d+.-]*:\/\//i.test(input)) {
      return { kind: "query", query: input };
    }
    try {
      const url = new URL(input);
      if (
        (url.protocol === "http:" || url.protocol === "https:") &&
        url.hostname &&
        !url.username &&
        !url.password
      ) {
        return { kind: "feed-url", rssUrl: input };
      }
    } catch {
      // Fall through to the invalid URL-shaped result.
    }
    return { kind: "invalid-feed-url" };
  },
  PODCAST_FEED_URL_INVALID_MESSAGE: "Enter a valid HTTP or HTTPS RSS feed URL.",
  formatDuration: (value: number) => String(value),
  usePodcastCategories: () => ({
    categories: podcastDiscoveryMocks.categories,
    isLoading: false,
    error: null,
  }),
  usePodcastFavorites: () => ({ items: [], isLoading: false }),
  usePodcastMutations: () => ({
    addFavorite: vi.fn(),
    isSubscribing: false,
    removeFavorite: vi.fn(),
    subscribe: vi.fn(),
    unsubscribe: vi.fn(),
  }),
  usePodcastSearch: (_query: string, options: { limit?: number } = {}) => {
    podcastDiscoveryMocks.searchLimit = options.limit ?? null;
    return { results: [], isLoading: false, error: null };
  },
  useTrendingPodcasts: (limit: number) => {
    podcastDiscoveryMocks.trendingLimit = limit;
    return {
      trending: podcastDiscoveryMocks.trending,
      isLoading: false,
    };
  },
}));

vi.mock("./libraryQueries", async () => {
  const shared = await import("@lumoralingo/shared");
  return {
    useMobilePodcastCategories: shared.usePodcastCategories,
    useMobileTrendingPodcasts: shared.useTrendingPodcasts,
    useMobilePodcastFavorites: shared.usePodcastFavorites,
  };
});

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: {}, refetch: vi.fn() }),
}));

vi.mock("./recentlyPlayedQueries", async () => {
  const { useState, useCallback } = await import("react");
  return {
    useMobilePodcastRecentlyPlayed: () => {
      const [data, setData] = useState<unknown[]>([]);
      const refetch = useCallback(async () => {
        try {
          setData(await podcastHomeMocks.getRecentlyPlayed());
        } catch {
          /* retain display */
        }
      }, []);
      return { data, isLoading: false, refetch, revalidate: refetch };
    },
  };
});

vi.mock("./useMobilePodcastPlaylists", () => {
  const state = { playlists: [], setPlaylists: vi.fn(), load: vi.fn() };
  return { useMobilePodcastPlaylists: () => state };
});
vi.mock("./subscriptionQueries", () => ({
  useMobilePodcastSubscriptions: () => ({
    feeds: [],
    hasLoaded: true,
    isLoading: false,
    error: null,
    refetch: podcastHomeMocks.refetchSubscriptions,
  }),
}));

vi.mock("@lumoralingo/api", () => ({
  authService: { captureRuntimeGuard: () => () => true },
  podcastApi: {
    getEpisodesBatch: vi.fn(async () => []),
    getRecentlyPlayed: podcastHomeMocks.getRecentlyPlayed,
    preview: podcastHomeMocks.previewPodcast,
  },
}));

vi.mock("@lumoralingo/store", () => {
  const downloadState = {
    activeDownloads: {},
    downloads: {},
    updateDownloadEpisode: vi.fn(),
  };
  const podcastState = {
    currentEpisode: null,
    isBuffering: false,
    isPlaying: false,
  };
  const useDownloadStore = (
    selector?: (state: typeof downloadState) => unknown,
  ) => (selector ? selector(downloadState) : downloadState);
  useDownloadStore.getState = () => downloadState;
  const usePodcastStore = (
    selector?: (state: typeof podcastState) => unknown,
  ) => (selector ? selector(podcastState) : podcastState);

  return {
    selectCurrentEpisode: (state: typeof podcastState) => state.currentEpisode,
    selectIsPlaying: (state: typeof podcastState) => state.isPlaying,
    useDownloadStore,
    usePodcastStore,
  };
});

vi.mock("expo-modules-core", () => ({
  CodedError: class CodedError extends Error {},
  EventEmitter: class EventEmitter {},
  NativeModule: class NativeModule {},
  UnavailabilityError: class UnavailabilityError extends Error {},
  requireNativeModule: () => ({}),
  requireOptionalNativeModule: () => null,
}));

vi.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/",
  EncodingType: { UTF8: "utf8" },
  writeAsStringAsync: vi.fn(async () => undefined),
}));

vi.mock("expo-document-picker", () => ({
  getDocumentAsync: vi.fn(async () => ({ canceled: true, assets: [] })),
}));

vi.mock("expo-sharing", () => ({
  shareAsync: vi.fn(async () => undefined),
}));

vi.mock("../../services/DownloadService", () => ({
  downloadService: {
    cancelDownload: vi.fn(async () => undefined),
    deleteDownload: vi.fn(async () => undefined),
    downloadEpisode: vi.fn(async () => undefined),
    retryDownload: vi.fn(async () => undefined),
  },
}));

vi.mock("../../utils/podcastPlaylists", () => ({
  addEpisodeToPlaylist: vi.fn(async () => undefined),
  createPlaylist: vi.fn(async () => ({
    id: "playlist-1",
    name: "Playlist",
    items: [],
  })),
  deletePlaylist: vi.fn(async () => undefined),
  getPlaylists: vi.fn(() => new Promise<never>(() => undefined)),
}));

vi.mock("../../utils/navHelpers", () => ({
  resolveAssetUrl: (value?: string | null) => value?.trim() || undefined,
}));

vi.mock("../../utils/podcastFeedAccess", () => ({
  getPodcastFeedAccessCounts: vi.fn(() => new Promise<never>(() => undefined)),
  sortPodcastFeedsByAccessCount: <T,>(feeds: T[]) => feeds,
}));

vi.mock("../../navigation/routes", () => ({
  mobileRoutes: {
    audiobookLibrary: () => "/audiobook",
    podcastFeed: (feedId: number, query?: { title?: string }) =>
      `/podcast/${feedId}?title=${encodeURIComponent(query?.title || "")}`,
    podcastRoot: () => "/podcast",
    tabLibrary: () => "/(tabs)/library",
    visualReadingLibrary: () => "/comic",
  },
}));

vi.mock("../../lib/useActiveMobilePersistenceScopeKey", () => ({
  useActiveMobilePersistenceScopeKey: () => "test-scope",
}));

vi.mock("./usePodcastPlaylistCovers", () => {
  const covers = {};
  return { usePodcastPlaylistCovers: () => covers };
});

vi.mock("./usePodcastIntensiveListeningAction", () => ({
  usePodcastIntensiveListeningAction: () => ({
    openIntensiveListening: vi.fn(),
  }),
}));

vi.mock("lucide-react-native", async () => {
  const ReactModule = (await import("react")).default;
  const { View } = await import("react-native");
  const Icon = (props: Record<string, unknown>) =>
    ReactModule.createElement(View, props);
  return {
    AlertCircle: Icon,
    BookOpen: Icon,
    CheckCircle: Icon,
    ChevronLeft: Icon,
    Clock: Icon,
    CloudOff: Icon,
    CheckCheck: Icon,
    Download: Icon,
    Heart: Icon,
    Headphones: Icon,
    Images: Icon,
    Library: Icon,
    ListMusic: Icon,
    ListPlus: Icon,
    Pause: Icon,
    Play: Icon,
    PlayCircle: Icon,
    Plus: Icon,
    Radio: Icon,
    RefreshCw: Icon,
    Rss: Icon,
    Search: Icon,
    Trash2: Icon,
    Upload: Icon,
    X: Icon,
    XCircle: Icon,
  };
});

import { PodcastHomeScreen } from "./screens/PodcastHomeScreen";
import { PodcastDownloadTaskRow } from "./PodcastDownloadTaskRow";
import { useDownloadStore } from "@lumoralingo/store";
import { downloadService } from "../../services/DownloadService";

describe("PodcastHomeScreen FlatList layout", () => {
  beforeEach(() => {
    routerMocks.params = { tab: "downloads" };
    useDownloadStore.getState().activeDownloads = {};
    useDownloadStore.getState().downloads = {};
    vi.mocked(downloadService.retryDownload).mockClear();
    vi.mocked(downloadService.cancelDownload).mockClear();
    vi.mocked(downloadService.deleteDownload).mockClear();
    routerMocks.push.mockClear();
    routerMocks.replace.mockClear();
    routerMocks.setParams.mockClear();
    podcastDiscoveryMocks.categories = [];
    podcastDiscoveryMocks.searchLimit = null;
    podcastDiscoveryMocks.trending = [];
    podcastDiscoveryMocks.trendingLimit = null;
    podcastHomeMocks.focusEffects.clear();
    podcastHomeMocks.getRecentlyPlayed.mockReset();
    podcastHomeMocks.getRecentlyPlayed.mockImplementation(
      () => new Promise<never>(() => undefined),
    );
    podcastHomeMocks.previewPodcast.mockReset();
    podcastHomeMocks.refetchSubscriptions.mockReset();
    podcastHomeMocks.refetchSubscriptions.mockResolvedValue(undefined);
  });

  it("renders the selected task row inside the downloads scroller, keeps scope and artwork, and routes actions by episode ID", async () => {
    const episode = {
      id: 42,
      title: "Failed practice episode",
      image_url: "https://media.test/cover.webp",
      artwork: { thumbnail_url: "https://media.test/thumb.webp" },
    };
    const state = useDownloadStore.getState();
    state.activeDownloads = {
      "test-scope:42": {
        episodeId: 42,
        episode: episode as never,
        progress: 0.28,
        status: "error",
        scopeId: "test-scope",
        error: "Provider failure: file:///private/token-secret",
      },
      "another-scope:43": {
        episodeId: 43,
        episode: { id: 43, title: "Private other account episode" } as never,
        progress: 0.1,
        status: "error",
        scopeId: "another-scope",
      },
    };
    const view = render(<PodcastHomeScreen />);
    const list = screen.getByTestId("podcast-downloads-list");
    expect(list.findAllByType(PodcastDownloadTaskRow)).toHaveLength(1);
    expect(list.findByType(PodcastDownloadTaskRow).props.artworkUris).toEqual([
      "https://media.test/thumb.webp",
      "https://media.test/cover.webp",
    ]);
    expect(
      screen.getByText("Failed episodes aren't saved on this device."),
    ).toBeTruthy();
    expect(screen.queryByText("Private other account episode")).toBeNull();
    expect(screen.queryByText(/Provider failure|token-secret/)).toBeNull();
    expect(screen.queryByText(/28%/)).toBeNull();
    await act(async () => {
      fireEvent.press(
        screen.getByLabelText("Retry download for Failed practice episode"),
      );
      fireEvent.press(
        screen.getByLabelText("Cancel download for Failed practice episode"),
      );
    });
    expect(downloadService.retryDownload).toHaveBeenCalledWith(42);
    expect(downloadService.cancelDownload).toHaveBeenCalledWith(42);
    expect(downloadService.deleteDownload).not.toHaveBeenCalled();
    state.activeDownloads = {
      "test-scope:42": {
        ...state.activeDownloads["test-scope:42"],
        status: "downloading",
        progress: 0.12,
      },
    };
    view.rerender(<PodcastHomeScreen />);
    expect(screen.getByRole("progressbar").props.accessibilityValue.now).toBe(
      12,
    );
    expect(screen.queryByText("Download failed")).toBeNull();
    expect(
      screen.queryByText("Failed episodes aren't saved on this device."),
    ).toBeNull();
  });

  it("keeps a long active queue and completed episodes in the same scrollable list", () => {
    const state = useDownloadStore.getState();
    state.activeDownloads = Object.fromEntries(
      Array.from({ length: 12 }, (_, index) => [
        String(index),
        {
          episodeId: index,
          episode: { id: index, title: `Active episode ${index}` } as never,
          progress: 0,
          status: "pending",
          scopeId: "test-scope",
        },
      ]),
    );
    state.downloads = {
      "test-scope:99": {
        episode: {
          id: 99,
          title: "Retained downloaded episode",
          duration_seconds: 600,
        } as never,
        localPath: "file:///retained.mp3",
        downloadedAt: 1,
        size: 1024,
        scopeId: "test-scope",
      },
    };
    render(<PodcastHomeScreen />);
    const list = screen.getByTestId("podcast-downloads-list");
    expect(list.findAllByType(PodcastDownloadTaskRow)).toHaveLength(12);
    expect(StyleSheet.flatten(list.props.contentContainerStyle)).toMatchObject({
      paddingBottom: 142,
    });
    expect(list.props.ListHeaderComponent).toBeTruthy();
    expect(list.props.data).toHaveLength(1);
    expect(screen.getByText("Retained downloaded episode")).toBeTruthy();
    expect(screen.getAllByText("Saving")).toHaveLength(12);
    expect(screen.queryByText("Download failed")).toBeNull();
  });

  it("keeps Continue Listening drags in the rail without swallowing episode presses", async () => {
    routerMocks.params = {};
    podcastHomeMocks.getRecentlyPlayed.mockResolvedValue([
      {
        episode: {
          id: 42,
          title: "Continue episode",
          duration_seconds: 600,
          position_seconds: 30,
          is_finished: false,
        },
        feed: { id: 7, title: "Test Feed" },
      },
    ]);
    render(<PodcastHomeScreen />);
    const episode = await screen.findByText("Continue episode");
    const rail = screen.getByTestId("podcast-continue-listening-rail");

    // Android interception is native: lock the same handler contract used by
    // Library collection rails, including the single-item/edge case.
    expect(rail.props).toMatchObject({
      horizontal: true,
      nestedScrollEnabled: true,
      disallowInterruption: true,
      shouldActivateOnStart: false,
    });
    fireEvent.press(episode);
    expect(routerMocks.push).toHaveBeenCalledWith({
      pathname: "/podcast/player",
      params: { episodeId: "42", sourceType: "library", sourceName: "Library" },
    });
    expect(routerMocks.setParams).not.toHaveBeenCalled();
  });

  it("refreshes Continue Listening when the library regains focus", async () => {
    routerMocks.params = {};
    podcastHomeMocks.getRecentlyPlayed
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          episode: {
            id: 42,
            title: "Newly advanced episode",
            duration_seconds: 600,
            position_seconds: 30,
            is_finished: false,
          },
          feed: { id: 7, title: "Test Feed" },
        },
      ]);

    render(<PodcastHomeScreen />);

    await act(async () => {
      await Promise.resolve();
    });
    expect(podcastHomeMocks.getRecentlyPlayed).toHaveBeenCalledTimes(1);

    await act(async () => {
      for (const focusEffect of podcastHomeMocks.focusEffects) {
        focusEffect();
      }
      await Promise.resolve();
    });

    expect(podcastHomeMocks.getRecentlyPlayed).toHaveBeenCalledTimes(2);
    expect(await screen.findByText("Newly advanced episode")).toBeTruthy();
  });

  it("keeps Continue Listening visible until a library refresh replaces it", async () => {
    routerMocks.params = {};
    let resolveRefresh: ((value: unknown[]) => void) | undefined;
    podcastHomeMocks.getRecentlyPlayed
      .mockResolvedValueOnce([
        {
          episode: {
            id: 42,
            title: "Previously loaded episode",
            duration_seconds: 600,
            position_seconds: 30,
            is_finished: false,
          },
          feed: { id: 7, title: "Existing Feed" },
        },
      ])
      .mockImplementationOnce(
        () =>
          new Promise<unknown[]>((resolve) => {
            resolveRefresh = resolve;
          }),
      );

    render(<PodcastHomeScreen />);
    expect(await screen.findByText("Previously loaded episode")).toBeTruthy();

    await act(async () => {
      fireEvent.press(screen.getByLabelText("Refresh podcast library"));
      await Promise.resolve();
    });

    expect(podcastHomeMocks.refetchSubscriptions).toHaveBeenCalledTimes(1);
    expect(podcastHomeMocks.getRecentlyPlayed).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Previously loaded episode")).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();

    await act(async () => {
      resolveRefresh?.([
        {
          episode: {
            id: 43,
            title: "Manually refreshed episode",
            duration_seconds: 600,
            position_seconds: 45,
            is_finished: false,
          },
          feed: { id: 8, title: "Refresh Feed" },
        },
      ]);
      await Promise.resolve();
    });

    expect(screen.queryByText("Previously loaded episode")).toBeNull();
    expect(await screen.findByText("Manually refreshed episode")).toBeTruthy();
  });

  it("keeps library toolbar buttons round with at least 44-point touch targets", async () => {
    routerMocks.params = {};
    render(<PodcastHomeScreen />);
    await act(async () => {
      await Promise.resolve();
    });

    for (const label of [
      "Refresh podcast library",
      "Import podcast subscriptions",
      "Export podcast subscriptions",
    ]) {
      const button = screen.getByLabelText(label);
      expect(StyleSheet.flatten(button.props.style)).toMatchObject({
        height: 36,
        width: 36,
        borderRadius: 999,
      });
      expect(button.props.hitSlop).toBe(4);
    }
  });

  it("remounts the list when switching from downloads to the library grid", async () => {
    render(<PodcastHomeScreen />);

    await act(async () => {
      expect(() => fireEvent.press(screen.getByText("Library"))).not.toThrow(
        /Changing numColumns on the fly/,
      );
    });
  });

  it("renders Podcast subtabs without Library category or legacy back chrome", () => {
    render(<PodcastHomeScreen />);

    expect(screen.queryByTestId("mobile-library-category-nav")).toBeNull();
    expect(screen.getByTestId("podcast-tab-library")).toBeTruthy();
    expect(screen.queryByLabelText("Back to Home")).toBeNull();
    expect(screen.queryByText("Back to Podcast Source")).toBeNull();
  });

  it("switches favorite views without a black selected border", () => {
    routerMocks.params = { tab: "favorites" };

    render(<PodcastHomeScreen />);

    const byFavoriteTime = screen.getByLabelText("By favorite time");
    const groupByChannel = screen.getByLabelText("Group by channel");
    expect(byFavoriteTime.props.accessibilityState.selected).toBe(true);
    expect(StyleSheet.flatten(byFavoriteTime.props.style).borderColor).toBe(
      "transparent",
    );
    expect(groupByChannel.props.accessibilityState.selected).toBe(false);

    fireEvent.press(groupByChannel);

    const selectedGroupByChannel = screen.getByLabelText("Group by channel");
    expect(selectedGroupByChannel.props.accessibilityState.selected).toBe(true);
    expect(
      StyleSheet.flatten(selectedGroupByChannel.props.style).borderColor,
    ).toBe("transparent");
  });

  it("parses a pasted RSS URL and opens the feed detail list", async () => {
    routerMocks.params = { tab: "search" };
    podcastHomeMocks.previewPodcast.mockResolvedValue({
      feed: { id: 42, title: "Direct RSS Feed" },
      episodes: [],
      is_subscribed: false,
      total_episodes: 0,
    });

    render(<PodcastHomeScreen />);

    fireEvent.changeText(
      screen.getByTestId("podcast-search-field"),
      "  https://feeds.example.test/show.xml  ",
    );
    fireEvent.press(
      screen.getByLabelText("Search podcasts or enter a podcast feed link"),
    );

    await waitFor(() =>
      expect(podcastHomeMocks.previewPodcast).toHaveBeenCalledWith(
        "https://feeds.example.test/show.xml",
      ),
    );
    expect(routerMocks.push).toHaveBeenCalledWith(
      "/podcast/42?title=Direct%20RSS%20Feed",
    );
  });

  it("matches web discovery structure without duplicate footer actions", () => {
    routerMocks.params = { tab: "search" };
    podcastDiscoveryMocks.categories = [
      { id: "education", slug: "education", name: "Education" },
      { id: "technology", slug: "technology", name: "Technology" },
    ];
    podcastDiscoveryMocks.trending = [
      {
        itunes_id: 1001,
        title: "Slow English Lab",
        author: "Lumora Radio",
        episode_count: 88,
        is_subscribed: false,
        rss_url: "https://example.com/slow-english.xml",
        categories: [],
      },
    ];

    render(<PodcastHomeScreen />);

    expect(screen.getByText("Trending Podcasts")).toBeTruthy();
    expect(screen.getByText("All")).toBeTruthy();
    expect(screen.getByText("Education")).toBeTruthy();
    expect(screen.getByLabelText("Subscribe to Slow English Lab")).toBeTruthy();
    expect(screen.queryByText("Import OPML")).toBeNull();
    expect(screen.getAllByText("Downloads")).toHaveLength(1);
    expect(podcastDiscoveryMocks.trendingLimit).toBe(100);
    expect(podcastDiscoveryMocks.searchLimit).toBe(100);
    expect(
      screen.getByTestId("podcast-discovery-list").props.columnWrapperStyle,
    ).toMatchObject({ justifyContent: "space-between" });

    expect(screen.getByTestId("podcast-search-field").props.style).toEqual(
      expect.arrayContaining([expect.objectContaining({ height: 56 })]),
    );
    expect(
      StyleSheet.flatten(
        screen.getByLabelText("Search podcasts or enter a podcast feed link")
          .props.style,
      ),
    ).toMatchObject({ height: 56, width: 56, borderRadius: 16 });

    fireEvent.press(screen.getByText("Education"));
    expect(screen.getByText("Trending in Education")).toBeTruthy();
  });
});
// Keep this screen/layout fixture independent of native cache persistence.
vi.mock("../../components/CachedCoverImage", async () => ({
  CachedCoverImage: (await import("expo-image")).Image,
}));
