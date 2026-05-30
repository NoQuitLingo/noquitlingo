import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native/pure";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { suppressReactTestRendererDeprecationWarning } from "../../test/render";

const routerMocks = vi.hoisted(() => ({
  params: { tab: "downloads" } as Record<string, string | undefined>,
  push: vi.fn(),
  setParams: vi.fn(),
}));

vi.hoisted(() => {
  (globalThis as typeof globalThis & { __DEV__?: boolean }).__DEV__ = false;
});

vi.mock("react-native", async () => {
  const ReactModule = (await import("react")).default;
  const { createHostComponent, createReactNativeMock } = await import(
    "../../test/reactNativeTestingMocks"
  );
  const base = createReactNativeMock(ReactModule);
  const unset = Symbol("unset");

  const renderOptionalComponent = (
    component: React.ComponentType<unknown> | React.ReactElement | null | undefined,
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
        { ref },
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
    FlatList,
    SectionList: createHostComponent(ReactModule, "SectionList"),
    TouchableWithoutFeedback: createHostComponent(
      ReactModule,
      "TouchableWithoutFeedback",
    ),
  };
});

vi.mock("expo-router", async () => {
  const ReactModule = (await import("react")).default;
  return {
    useFocusEffect: (callback: () => void | (() => void)) => {
      ReactModule.useEffect(callback, [callback]);
    },
    useLocalSearchParams: () => routerMocks.params,
    useRouter: () => ({
      push: routerMocks.push,
      setParams: routerMocks.setParams,
    }),
  };
});

vi.mock("@lumoralingo/shared", () => ({
  formatDuration: (value: number) => String(value),
  usePodcastFavorites: () => ({ items: [], isLoading: false }),
  usePodcastMutations: () => ({ addFavorite: vi.fn(), removeFavorite: vi.fn() }),
  usePodcastSearch: () => ({ results: [], isLoading: false, error: null }),
  useSubscriptions: () => ({ feeds: [], isLoading: false, refetch: vi.fn() }),
  useTrendingPodcasts: () => ({ trending: [], isLoading: false }),
}));

vi.mock("@lumoralingo/api", () => ({
  podcastApi: {
    getEpisodesBatch: vi.fn(async () => []),
    getRecentlyPlayed: vi.fn(() => new Promise<never>(() => undefined)),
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
  const useDownloadStore = (selector?: (state: typeof downloadState) => unknown) =>
    selector ? selector(downloadState) : downloadState;
  useDownloadStore.getState = () => downloadState;
  const usePodcastStore = (selector?: (state: typeof podcastState) => unknown) =>
    selector ? selector(podcastState) : podcastState;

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
  createPlaylist: vi.fn(async () => ({ id: "playlist-1", name: "Playlist", items: [] })),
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
    podcastFromNavSource: () => "/podcast?from=nav&collection=podcast",
    tabHome: () => "/",
  },
}));

vi.mock("../../lib/useActiveMobilePersistenceScopeKey", () => ({
  useActiveMobilePersistenceScopeKey: () => "test-scope",
}));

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
    BookOpen: Icon,
    CheckCircle: Icon,
    ChevronLeft: Icon,
    Clock: Icon,
    CloudOff: Icon,
    Download: Icon,
    Heart: Icon,
    Library: Icon,
    ListMusic: Icon,
    ListPlus: Icon,
    Pause: Icon,
    PlayCircle: Icon,
    Plus: Icon,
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

describe("PodcastHomeScreen FlatList layout", () => {
  let restoreConsoleError: (() => void) | null = null;

  beforeEach(() => {
    restoreConsoleError = suppressReactTestRendererDeprecationWarning();
    routerMocks.params = { tab: "downloads" };
    routerMocks.push.mockClear();
    routerMocks.setParams.mockClear();
  });

  afterEach(() => {
    restoreConsoleError?.();
    restoreConsoleError = null;
  });

  it("remounts the list when switching from downloads to the library grid", async () => {
    render(<PodcastHomeScreen />);

    await act(async () => {
      expect(() => fireEvent.press(screen.getByText("Library"))).not.toThrow(
        /Changing numColumns on the fly/,
      );
    });
  });
});
