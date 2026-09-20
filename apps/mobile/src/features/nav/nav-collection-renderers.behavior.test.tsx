import React from "react";
import { FlatList, StyleSheet } from "react-native";
import { pickStablePreviewSources } from "@lumoralingo/shared";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { onlineManager } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  act,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react-native/pure";

import { renderWithProviders } from "../../test/renderWithProviders";
import { colorTokensByTheme, rgbaToken } from "../../styles/tokens";
import NavScreen from "./screens/NavScreen";
import type { ComicOcrJobEvent } from "../visual-reading/comicApi";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const navScreenMocks = vi.hoisted(() => ({
  currentUser: { id: "user-1" },
  accountScopeKey: "mobile-scope" as string | null,
  push: vi.fn(),
  replace: vi.fn(),
  refetchQueries: vi.fn(),
  searchParams: {} as { collection?: string },
  refetch: vi.fn(),
  getComicOcrItemJob: vi.fn(),
  startComicOcrItemJob: vi.fn(),
  ocrListeners: new Set<(event: ComicOcrJobEvent) => void>(),
  readingCollectionDataEnabled: false,
  readingHasNextPage: false,
  readingIsFetchingNextPage: false,
  readingRefreshError: null as Error | null,
  readingIsNextPageError: false,
  fetchNextReadingPage: vi.fn(),
  visualReadingDataEnabled: false,
  audiobookDataEnabled: false,
  sourceSummaryOverride: undefined as undefined | typeof sourceSummary,
  sourceSummaryUnavailable: false,
  sourceSummaryLoading: false,
  continueUnavailable: false,
  continueLoading: false,
  continueFetching: false,
  continueData: [] as Array<{
    id: string;
    source_type: "podcast";
    content_id: string;
    mode: "podcast_normal";
    title: string;
    path: string;
  }>,
  trackEvent: vi.fn(),
  trackScreenView: vi.fn(),
}));

vi.hoisted(() => {
  vi.stubGlobal("__DEV__", true);
});

const sourceSummary = {
  schema_version: "1.0",
  collections: {
    reading: {
      count: 2,
      previews: [
        {
          id: "epub:901:book-one",
          source_type: "epub",
          item_id: "book-one",
          title: "Book One",
          subtitle: "Local EPUB Library",
        },
        {
          id: "epub:902:book-two",
          source_type: "epub",
          item_id: "book-two",
          title: "Book Two",
          subtitle: "Local EPUB Library",
        },
      ],
    },
    podcast: {
      count: 1,
      previews: [
        {
          id: "podcast:feed:daily-english",
          source_type: "podcast",
          item_id: "daily-english",
          title: "Daily English",
          subtitle: "Podcast Library",
        },
      ],
    },
    audiobook: { count: 1, previews: [] },
    "visual-reading": {
      count: 1,
      previews: [
        {
          id: "comic:book-one",
          source_type: "comic",
          item_id: "book-one",
          title: "Book One",
          subtitle: "CBZ",
          summary: "Image-based story with saved page progress.",
          stat: "10 pages",
        },
      ],
    },
  },
};

vi.mock("react-native", async () => {
  const React = await import("react");
  const { createReactNativeMock } =
    await import("../../test/reactNativeTestingMocks");
  const base = createReactNativeMock(React);
  class AnimatedValue extends base.Animated.Value {
    stopAnimation() {}
  }

  return {
    ...base,
    Animated: {
      ...base.Animated,
      Value: AnimatedValue,
      loop: () => ({ start: vi.fn(), stop: vi.fn() }),
      sequence: () => ({}),
    },
    Image: base.View,
    InteractionManager: {
      runAfterInteractions: (callback: () => void) => {
        callback();
        return { cancel: vi.fn() };
      },
    },
    useWindowDimensions: () => ({ width: 390, height: 844 }),
  };
});

vi.mock("react-native-safe-area-context", async () => {
  const React = await import("react");
  const { createSafeAreaContextMock } =
    await import("../../test/reactNativeTestingMocks");
  return createSafeAreaContextMock(React);
});

vi.mock("@legendapp/list/react-native", async () => {
  const React = await import("react");
  const LegendList = React.forwardRef<unknown, Record<string, any>>(
    (props, ref) => {
      const { data, keyExtractor, renderItem, ...rest } = props;
      return React.createElement(
        "LegendList",
        { ...rest, ref },
        Array.from(data ?? []).map((item, index) =>
          React.createElement(
            React.Fragment,
            { key: keyExtractor?.(item, index) ?? index },
            renderItem?.({ item, index }),
          ),
        ),
      );
    },
  );
  LegendList.displayName = "LegendList";
  return { LegendList };
});

vi.mock("expo-router", () => ({
  useFocusEffect: vi.fn(),
  useRouter: () => ({
    push: navScreenMocks.push,
    replace: navScreenMocks.replace,
  }),
  useLocalSearchParams: () => navScreenMocks.searchParams,
  useSegments: () => ["(tabs)"],
}));

vi.mock("../../lib/platform-init", () => ({
  getApiBaseUrl: () => "http://127.0.0.1:8000",
}));

vi.mock("@lumoralingo/api", () => ({
  apiGet: vi.fn(),
  authService: {
    getAccessToken: vi.fn().mockResolvedValue(null),
    isTokenExpired: vi.fn().mockResolvedValue(false),
    refreshAccessToken: vi.fn().mockResolvedValue(undefined),
    subscribeAccessToken: vi.fn(() => () => undefined),
    captureRuntimeGuard: () => () => true,
  },
  podcastApi: {
    subscribe: vi.fn(),
  },
}));

vi.mock("../visual-reading/comicApi", () => ({
  getComicOcrItemJob: navScreenMocks.getComicOcrItemJob,
  startComicOcrItemJob: navScreenMocks.startComicOcrItemJob,
  subscribeComicOcrItemJobs: (listener: (event: ComicOcrJobEvent) => void) => {
    navScreenMocks.ocrListeners.add(listener);
    return () => {
      navScreenMocks.ocrListeners.delete(listener);
    };
  },
}));

vi.mock("@lumoralingo/store", () => ({
  useCurrentUser: () => navScreenMocks.currentUser,
}));

vi.mock("@tanstack/react-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-query")>()),
  useQueryClient: () => ({
    refetchQueries: navScreenMocks.refetchQueries,
  }),
}));

vi.mock("@lumoralingo/shared", async () => ({
  ...(await import("../../../../../packages/shared/src/hooks/useStagedPreview")),
  ...(await import("../../../../../packages/shared/src/utils/actionFailureFeedback")),
  applyEpubNextChapterHandoff: <T,>(_record: unknown, item: T) => item,
  canOpenSentenceStudySourceMode: () => false,
  hasSentenceStudyCapableUnits: () => false,
  groupEpubContinueItems: <T extends object>(_records: unknown[], items: T[]) =>
    items,
  getContinueDisplayText: (
    record: { title?: unknown; subtitle?: unknown },
    fallbacks: { continueLearning: string; untitled: string },
  ) => ({
    title:
      typeof record.title === "string" && record.title.trim()
        ? record.title.trim()
        : fallbacks.untitled,
    subtitle:
      typeof record.subtitle === "string" && record.subtitle.trim()
        ? record.subtitle.trim()
        : fallbacks.continueLearning,
  }),
  pickStablePreviewSources: vi.fn(
    <T,>(items: T[], count: number, _seed: number) => items.slice(0, count),
  ),
  selectSentenceStudyResumeSourceId: () => null,
  subscribeContentProgressChanged: () => () => undefined,
}));

vi.mock("../../lib/mobileClientCache", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../lib/mobileClientCache")>();
  let admission = { scope: navScreenMocks.accountScopeKey, epoch: 0 };
  const cache = {
    getAdmission: () => {
      if (admission.scope !== navScreenMocks.accountScopeKey)
        admission = {
          scope: navScreenMocks.accountScopeKey,
          epoch: admission.epoch + 1,
        };
      return admission;
    },
    subscribe: () => () => undefined,
  };
  return { ...actual, getMobileClientCache: () => cache };
});

vi.mock("../../lib/useActiveMobilePersistenceScopeKey", () => ({
  useActiveMobilePersistenceScopeKey: () => navScreenMocks.accountScopeKey,
}));

vi.mock("../../utils/analyticsTracker", () => ({
  trackEvent: navScreenMocks.trackEvent,
  trackScreenView: navScreenMocks.trackScreenView,
}));

vi.mock("./queries", () => ({
  mobileNavQueryKeys: {
    base: (scopeKey: string) => ["mobile-nav", scopeKey],
  },
  useMobileNavContinueQuery: (scopeKey: string | null) => ({
    data:
      !scopeKey ||
      navScreenMocks.continueUnavailable ||
      navScreenMocks.continueLoading
        ? undefined
        : navScreenMocks.continueData,
    error: navScreenMocks.continueUnavailable ? new Error("Unavailable") : null,
    isLoading: navScreenMocks.continueLoading,
    isFetching: navScreenMocks.continueFetching,
    refetch: navScreenMocks.refetch,
  }),
  useMobileNavSourceSummaryQuery: () => ({
    data:
      navScreenMocks.sourceSummaryUnavailable ||
      navScreenMocks.sourceSummaryLoading
        ? undefined
        : (navScreenMocks.sourceSummaryOverride ?? sourceSummary),
    error: navScreenMocks.sourceSummaryUnavailable
      ? new Error("Unavailable")
      : null,
    isLoading: navScreenMocks.sourceSummaryLoading,
    refetch: navScreenMocks.refetch,
  }),
  useMobileNavReadingSourcesQuery: (
    _scopeKey: string | null,
    enabled: boolean,
  ) => ({
    data:
      enabled && navScreenMocks.readingCollectionDataEnabled
        ? {
            pages: [
              {
                offset: 0,
                source: {
                  source_db_id: 901,
                  source_id: "builtin:reading:local",
                  source_type: "reading",
                  title: "Local Reading Library",
                  items: sourceSummary.collections.reading.previews.map(
                    (item, index) => ({
                      item_db_id: index + 1,
                      item_id: item.item_id,
                      title: item.title,
                      item_type: "book",
                      mode_capabilities: { reading: "native" },
                      source_format: "epub",
                    }),
                  ),
                  item_count: sourceSummary.collections.reading.count,
                  items_limit: 36,
                  items_offset: 0,
                  has_more_items: false,
                },
              },
            ],
          }
        : undefined,
    error: navScreenMocks.readingRefreshError,
    isFetchNextPageError: navScreenMocks.readingIsNextPageError,
    isLoading: Boolean(enabled && !navScreenMocks.readingCollectionDataEnabled),
    hasNextPage: navScreenMocks.readingHasNextPage,
    isFetchingNextPage: navScreenMocks.readingIsFetchingNextPage,
    fetchNextPage: navScreenMocks.fetchNextReadingPage,
    refetch: navScreenMocks.refetch,
  }),
  useMobileNavCollectionSourcesQuery: (
    _scopeKey: string | null,
    collectionId: string | null,
  ) => ({
    data:
      (collectionId === "visual-reading" &&
        navScreenMocks.visualReadingDataEnabled) ||
      (collectionId === "audiobook" && navScreenMocks.audiobookDataEnabled)
        ? {
            podcastFeeds: [],
            sourceSummary:
              navScreenMocks.sourceSummaryOverride ?? sourceSummary,
          }
        : undefined,
    error: null,
    isLoading:
      Boolean(collectionId && collectionId !== "reading") &&
      !(
        (collectionId === "visual-reading" &&
          navScreenMocks.visualReadingDataEnabled) ||
        (collectionId === "audiobook" && navScreenMocks.audiobookDataEnabled)
      ),
    refetch: navScreenMocks.refetch,
  }),
}));

vi.mock("lucide-react-native", () => {
  const Icon = (props: Record<string, unknown>) =>
    React.createElement("Icon", props);
  return {
    ArrowRight: Icon,
    BookOpen: Icon,
    ChevronLeft: Icon,
    Compass: Icon,
    Download: Icon,
    Headphones: Icon,
    Images: Icon,
    ListMusic: Icon,
    MoreHorizontal: Icon,
    Radio: Icon,
    ScanText: Icon,
    Search: Icon,
    Subtitles: Icon,
    Target: Icon,
  };
});

describe("mobile nav collection renderers", () => {
  beforeEach(() => {
    navScreenMocks.currentUser = { id: "user-1" };
    navScreenMocks.accountScopeKey = "mobile-scope";
    navScreenMocks.push.mockReset();
    navScreenMocks.replace.mockReset();
    navScreenMocks.refetchQueries.mockReset();
    navScreenMocks.searchParams = {};
    navScreenMocks.refetch.mockReset();
    navScreenMocks.readingCollectionDataEnabled = false;
    navScreenMocks.readingHasNextPage = false;
    navScreenMocks.readingRefreshError = null;
    navScreenMocks.readingIsNextPageError = false;
    navScreenMocks.readingIsFetchingNextPage = false;
    navScreenMocks.fetchNextReadingPage.mockReset();
    navScreenMocks.fetchNextReadingPage.mockResolvedValue(undefined);
    navScreenMocks.visualReadingDataEnabled = false;
    navScreenMocks.audiobookDataEnabled = false;
    vi.mocked(pickStablePreviewSources).mockClear();
    navScreenMocks.sourceSummaryOverride = undefined;
    navScreenMocks.sourceSummaryUnavailable = false;
    navScreenMocks.sourceSummaryLoading = false;
    onlineManager.setOnline(true);
    navScreenMocks.continueUnavailable = false;
    navScreenMocks.continueLoading = false;
    navScreenMocks.continueFetching = false;
    navScreenMocks.continueData = [];
    navScreenMocks.ocrListeners.clear();
    navScreenMocks.getComicOcrItemJob.mockReset();
    navScreenMocks.getComicOcrItemJob.mockResolvedValue({ job: null });
    navScreenMocks.startComicOcrItemJob.mockReset();
    navScreenMocks.startComicOcrItemJob.mockResolvedValue({
      job_id: 7,
      source_id: "comic:book-one:0",
      source_type: "comic",
      scope: "item",
      trigger: "manual_item_batch",
      status: "completed",
      total_targets: 10,
      processed_targets: 10,
      ready_targets: 10,
      no_text_targets: 0,
      failed_targets: 0,
      progress_percent: 100,
    });
    navScreenMocks.trackEvent.mockReset();
    navScreenMocks.trackScreenView.mockReset();
  });

  const flushNavScreenMount = async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  };

  const renderNavScreen = async () => {
    const view = renderWithProviders(<NavScreen />);
    await act(async () => {
      await flushNavScreenMount();
    });
    return view;
  };

  it.each(["reading", "audiobook", "visual-reading"] as const)(
    "retains Home's scroll and card instances through %s collection/detail/return",
    async (collection) => {
      navScreenMocks.readingCollectionDataEnabled = true;
      navScreenMocks.visualReadingDataEnabled = true;
      navScreenMocks.audiobookDataEnabled = true;
      navScreenMocks.sourceSummaryOverride = {
        ...sourceSummary,
        collections: {
          ...sourceSummary.collections,
          audiobook: {
            count: 1,
            previews: [
              {
                id: "audiobook:audio-one",
                source_type: "audiobook",
                item_id: "audio-one",
                title: "Audio One",
                subtitle: "Audio Library",
              },
            ],
          },
        },
      } as typeof sourceSummary;
      const view = await renderNavScreen();
      const scroll = screen.getByTestId("mobile-home-scroll");
      const rail = screen.getByTestId(
        `mobile-home-collection-rail-${collection}`,
      );
      const card = screen.getAllByLabelText(
        collection === "audiobook" ? "Open Audio One" : "Open Book One",
      )[0];
      const seed = vi.mocked(pickStablePreviewSources).mock.lastCall?.[2];
      fireEvent.scroll(scroll, {
        nativeEvent: { contentOffset: { x: 0, y: 640 } },
      });
      fireEvent.press(
        screen.getByTestId(`mobile-home-collection-header-${collection}`),
      );
      await waitFor(() =>
        expect(screen.getByTestId("nav-source-grid")).toBeTruthy(),
      );
      const retained = screen.getByTestId("mobile-home-viewport", {
        includeHiddenElements: true,
      });
      expect(retained.props.collapsable).toBe(false);
      expect(retained.props.pointerEvents).toBe("none");
      expect(retained.props.accessibilityElementsHidden).toBe(true);
      expect(retained.props.importantForAccessibility).toBe(
        "no-hide-descendants",
      );
      expect(StyleSheet.flatten(retained.props.style)).toMatchObject({
        position: "absolute",
        opacity: 0,
      });
      expect(StyleSheet.flatten(retained.props.style).display).not.toBe("none");
      expect(
        screen.getByTestId("mobile-home-scroll", {
          includeHiddenElements: true,
        }),
      ).toBe(scroll);
      expect(screen.queryByLabelText("Open Audio One")).toBeNull();
      // Retention preserves presentation, not a frozen copy of query results.
      navScreenMocks.continueData = [
        {
          id: "podcast:42",
          source_type: "podcast",
          content_id: "42",
          mode: "podcast_normal",
          title: "Updated while browsing",
          path: "/podcast/player?id=42",
        },
      ];
      await view.rerenderAsync(
        <SafeAreaProvider>
          <NavScreen />
        </SafeAreaProvider>,
      );
      expect(screen.queryByText("Updated while browsing")).toBeNull();
      fireEvent.press(
        screen.getAllByText(
          collection === "audiobook" ? "Audio One" : "Book One",
        )[0],
      );
      await waitFor(() =>
        expect(screen.getByLabelText("Back to Sources")).toBeTruthy(),
      );
      fireEvent.press(screen.getByLabelText("Back to Sources"));
      fireEvent.press(screen.getByTestId("nav-collection-back-button"));
      expect(screen.getByTestId("mobile-home-scroll")).toBe(scroll);
      expect(
        screen.getByTestId(`mobile-home-collection-rail-${collection}`),
      ).toBe(rail);
      expect(
        screen.getAllByLabelText(
          collection === "audiobook" ? "Open Audio One" : "Open Book One",
        )[0],
      ).toBe(card);
      expect(vi.mocked(pickStablePreviewSources).mock.lastCall?.[2]).toBe(seed);
      expect(screen.queryByTestId("nav-source-grid")).toBeNull();
      expect(
        screen.getAllByText("Updated while browsing").length,
      ).toBeGreaterThan(0);
    },
  );

  it("keeps loaded Home content mounted when foreground auth republishes the same account", async () => {
    navScreenMocks.continueData = [
      {
        id: "podcast:42",
        source_type: "podcast",
        content_id: "42",
        mode: "podcast_normal",
        title: "Current episode",
        path: "/podcast/player?id=42",
      },
    ];
    const view = await renderNavScreen();
    expect(screen.getAllByText("Current episode").length).toBeGreaterThan(0);
    expect(screen.queryByTestId("nav-home-loading-skeleton")).toBeNull();

    navScreenMocks.currentUser = { id: "user-1" };
    await view.rerenderAsync(
      <SafeAreaProvider>
        <NavScreen />
      </SafeAreaProvider>,
    );

    expect(screen.getAllByText("Current episode").length).toBeGreaterThan(0);
    expect(screen.queryByTestId("nav-home-loading-skeleton")).toBeNull();
  });

  it("does not flash a Continue failure while foreground refresh replaces expired data", async () => {
    // The cache's display deadline withdrew the old preview. The refresh has
    // started, but the previous unavailable error remains until it resolves.
    navScreenMocks.continueUnavailable = true;
    navScreenMocks.continueFetching = true;
    const view = await renderNavScreen();

    expect(screen.getByText("Pick up where you left off.")).toBeTruthy();
    expect(screen.queryByTestId("mobile-home-continue-error")).toBeNull();
    expect(screen.getByLabelText("Loading…")).toBeTruthy();
    const loadingFrame = screen.getByTestId("mobile-home-continue-loading");
    expect(loadingFrame.props.style).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ minHeight: expect.any(Number) }),
      ]),
    );
    expect(loadingFrame.props.style.at(-1).minHeight).toBeGreaterThan(250);
    expect(screen.getByText("Reading Sources")).toBeTruthy();

    // A real settled failure still needs visible recovery, not an endless spinner.
    navScreenMocks.continueFetching = false;
    await view.rerenderAsync(
      <SafeAreaProvider>
        <NavScreen />
      </SafeAreaProvider>,
    );
    expect(screen.getByTestId("mobile-home-continue-error")).toBeTruthy();
    fireEvent.press(screen.getByText("Try again"));
    expect(navScreenMocks.refetch).toHaveBeenCalled();

    navScreenMocks.continueUnavailable = false;
    await view.rerenderAsync(
      <SafeAreaProvider>
        <NavScreen />
      </SafeAreaProvider>,
    );
    expect(screen.queryByTestId("mobile-home-continue-error")).toBeNull();
    expect(screen.queryByLabelText("Loading…")).toBeNull();
  });

  const getHomeCollectionPanGesture = (collectionId: string) => {
    const rail = screen.getByTestId(
      `mobile-home-collection-rail-${collectionId}`,
    );
    return rail.props.gesture.__gestures.find(
      (candidate: { __type?: string }) => candidate.__type === "Pan",
    );
  };

  const getAnimatedAffordanceStyle = (collectionId: string) => {
    const affordance = screen.getByTestId(
      `mobile-home-collection-pull-affordance-${collectionId}`,
    );
    const animatedStyle = affordance.props.style.find(
      (item: { __animatedStyleFactory?: () => Record<string, unknown> }) =>
        typeof item?.__animatedStyleFactory === "function",
    );
    return animatedStyle.__animatedStyleFactory();
  };

  const getAnimatedProgressProps = (collectionId: string) => {
    const progressRing = screen.getByTestId(
      `mobile-home-collection-pull-progress-ring-${collectionId}`,
    );
    return progressRing.props.animatedProps.__animatedPropsFactory();
  };

  const findAncestorWidth = (
    node: ReturnType<typeof screen.getByLabelText>,
  ): number | undefined => {
    let current: typeof node | null = node;
    while (current) {
      const styles = Array.isArray(current.props.style)
        ? current.props.style
        : [current.props.style];
      const width = styles.find(
        (item) => item && typeof item.width === "number",
      )?.width;
      if (typeof width === "number") return width;
      current = current.parent;
    }
    return undefined;
  };

  it.each([
    [
      "Reading Sources",
      "Loading reading sources",
      [
        "EPUB and PDF books",
        "Choose an EPUB or PDF, then open its reading workflow.",
      ],
    ],
    [
      "Audiobook Sources",
      "Loading audiobook sources",
      [
        "Narrated books",
        "Use one source for casual listening and timeline study.",
      ],
    ],
    [
      "Visual Reading",
      "Loading visual reading sources",
      [
        "Comics and image stories",
        "Image-based stories with saved page progress.",
      ],
    ],
  ])(
    "shows %s collection-specific loading with a title-only header",
    async (title, loadingLabel, hiddenHeaderCopy) => {
      await renderNavScreen();

      const collectionCard = await screen.findByText(title);
      await act(async () => {
        fireEvent.press(collectionCard);
      });

      expect(screen.getByLabelText(loadingLabel)).toBeTruthy();
      expect(screen.getByLabelText("Go home")).toBeTruthy();
      expect(
        screen.getByTestId("nav-collection-header").props.className,
      ).toContain("items-center");
      expect(screen.queryByText("Back to Collections")).toBeNull();
      for (const copy of hiddenHeaderCopy) {
        expect(screen.queryByText(copy)).toBeNull();
      }
      expect(screen.queryByLabelText("Loading source collections")).toBeNull();
      expect(
        screen.getAllByTestId("nav-source-grid-skeleton-card").length,
      ).toBeGreaterThan(0);
      expect(
        screen.queryByTestId("nav-home-collection-skeleton-card"),
      ).toBeNull();
    },
  );

  it("opens the Reading Sources collection from the route parameter", async () => {
    navScreenMocks.searchParams = { collection: "reading" };

    await renderNavScreen();

    expect(screen.getByLabelText("Loading reading sources")).toBeTruthy();
    expect(screen.queryByLabelText("Loading source collections")).toBeNull();
  });

  it("restores the Reading Sources scroll position after returning from a book", async () => {
    navScreenMocks.readingCollectionDataEnabled = true;
    navScreenMocks.searchParams = { collection: "reading" };

    await renderNavScreen();

    const sourceList = screen.UNSAFE_getByType(FlatList);
    fireEvent.scroll(sourceList, {
      nativeEvent: { contentOffset: { x: 0, y: 560 } },
    });

    await act(async () => {
      fireEvent.press(screen.getAllByText("Book One")[0]);
      await flushNavScreenMount();
    });
    expect(screen.getByLabelText("Back to Sources")).toBeTruthy();
    expect(screen.queryByText("Back to Sources")).toBeNull();

    await act(async () => {
      fireEvent.press(screen.getByLabelText("Back to Sources"));
      await flushNavScreenMount();
    });

    expect(screen.UNSAFE_getByType(FlatList).props.contentOffset).toEqual({
      x: 0,
      y: 560,
    });
  });

  it("loads the next Reading Sources page when the grid reaches the end", async () => {
    navScreenMocks.readingCollectionDataEnabled = true;
    navScreenMocks.readingHasNextPage = true;
    navScreenMocks.searchParams = { collection: "reading" };

    await renderNavScreen();

    const sourceList = screen.UNSAFE_getByType(FlatList);
    await act(async () => {
      sourceList.props.onEndReached();
      await flushNavScreenMount();
    });

    expect(navScreenMocks.fetchNextReadingPage).toHaveBeenCalledTimes(1);
  });

  it("keeps cached books and offers a direct next-page retry without automatic failure loops", async () => {
    navScreenMocks.readingCollectionDataEnabled = true;
    navScreenMocks.readingHasNextPage = true;
    navScreenMocks.readingIsNextPageError = true;
    navScreenMocks.readingRefreshError = new Error(
      "private backend path and provider failure",
    );
    navScreenMocks.searchParams = { collection: "reading" };
    await renderNavScreen();
    expect(screen.getAllByText("Book One").length).toBeGreaterThan(0);
    expect(
      screen.queryByText("private backend path and provider failure"),
    ).toBeNull();
    await act(async () => {
      screen.UNSAFE_getByType(FlatList).props.onEndReached();
    });
    expect(navScreenMocks.fetchNextReadingPage).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.press(screen.getByTestId("nav-reading-cache-retry"));
    });
    expect(navScreenMocks.fetchNextReadingPage).toHaveBeenCalledTimes(1);
    expect(screen.getAllByText("Book One").length).toBeGreaterThan(0);
  });

  it("guards rapid duplicate Reading page fetches", async () => {
    navScreenMocks.readingCollectionDataEnabled = true;
    navScreenMocks.readingHasNextPage = true;
    navScreenMocks.fetchNextReadingPage.mockReturnValue(
      new Promise(() => undefined),
    );
    navScreenMocks.searchParams = { collection: "reading" };

    await renderNavScreen();

    const sourceList = screen.UNSAFE_getByType(FlatList);
    await act(async () => {
      sourceList.props.onEndReached();
      sourceList.props.onEndReached();
      await flushNavScreenMount();
    });

    expect(navScreenMocks.fetchNextReadingPage).toHaveBeenCalledTimes(1);
  });

  it("shows Reading pagination progress while loading the next page", async () => {
    navScreenMocks.readingCollectionDataEnabled = true;
    navScreenMocks.readingHasNextPage = true;
    navScreenMocks.readingIsFetchingNextPage = true;
    navScreenMocks.searchParams = { collection: "reading" };

    await renderNavScreen();

    expect(screen.getByLabelText("Loading more sources...")).toBeTruthy();
    const sourceList = screen.UNSAFE_getByType(FlatList);
    await act(async () => {
      sourceList.props.onEndReached();
      await flushNavScreenMount();
    });

    expect(navScreenMocks.fetchNextReadingPage).not.toHaveBeenCalled();
  });

  it("routes Podcast Sources to the podcast hub without source skeletons", async () => {
    await renderNavScreen();

    const podcastCard = await screen.findByText("Podcast Sources");
    await act(async () => {
      fireEvent.press(podcastCard);
      await flushNavScreenMount();
    });

    await waitFor(() => {
      expect(navScreenMocks.push).toHaveBeenCalledWith(
        "/podcast?from=nav&collection=podcast",
      );
    });
    expect(screen.queryByLabelText("Loading reading sources")).toBeNull();
    expect(screen.queryByLabelText("Loading audiobook sources")).toBeNull();
    expect(
      screen.queryByLabelText("Loading visual reading sources"),
    ).toBeNull();
    expect(screen.queryByLabelText("Loading source collections")).toBeNull();
  });

  it("keeps usable source cards when the continue snapshot expires and offers retry", async () => {
    navScreenMocks.continueUnavailable = true;
    await renderNavScreen();
    expect(screen.getByTestId("mobile-home-collections")).toBeTruthy();
    expect(screen.getByTestId("mobile-home-continue-error")).toBeTruthy();
    fireEvent.press(screen.getByText("Try again"));
    expect(navScreenMocks.refetch).toHaveBeenCalled();
  });

  it.each([
    "offline-loading",
    "unavailable",
    "sources-unavailable",
    "sources-failed-continue-pending",
  ])(
    "opens downloads from contextual recovery for %s after cache clearing",
    async (state) => {
      onlineManager.setOnline(state !== "offline-loading");
      navScreenMocks.sourceSummaryLoading = state === "offline-loading";
      navScreenMocks.continueLoading =
        state === "offline-loading" ||
        state === "sources-failed-continue-pending";
      navScreenMocks.sourceSummaryUnavailable = state !== "offline-loading";
      navScreenMocks.continueUnavailable = state === "unavailable";
      await renderNavScreen();

      fireEvent.press(screen.getByTestId("mobile-home-downloads-recovery"));

      expect(navScreenMocks.push).toHaveBeenCalledWith(
        "/podcast?tab=downloads",
      );
      expect(navScreenMocks.refetch).not.toHaveBeenCalled();
    },
  );

  it("does not insert a Downloads action during ordinary Home loading", async () => {
    navScreenMocks.sourceSummaryLoading = true;
    navScreenMocks.continueLoading = true;
    await renderNavScreen();
    expect(screen.queryByTestId("mobile-home-downloads-recovery")).toBeNull();
    expect(screen.queryByTestId("mobile-home-offline-recovery")).toBeNull();
    await act(async () => onlineManager.setOnline(false));
    expect(screen.getByTestId("mobile-home-offline-recovery")).toBeTruthy();
    expect(screen.getByTestId("mobile-home-downloads-recovery")).toBeTruthy();
    await act(async () => onlineManager.setOnline(true));
    expect(screen.queryByTestId("mobile-home-downloads-recovery")).toBeNull();
  });

  it("uses the ordinary Podcast entry when Home collections are available", async () => {
    await renderNavScreen();
    expect(screen.queryByTestId("mobile-home-downloads-recovery")).toBeNull();
    expect(
      screen.getByTestId("mobile-home-collection-strip-podcast"),
    ).toBeTruthy();
  });

  it("shows sources before continue finishes without treating missing progress as an empty history", async () => {
    navScreenMocks.continueLoading = true;
    await renderNavScreen();
    expect(screen.getByTestId("mobile-home-collections")).toBeTruthy();
    expect(screen.queryByTestId("mobile-home-continue-error")).toBeNull();
    expect(screen.queryByTestId("nav-home-loading-skeleton")).toBeNull();
  });

  it("renders home collection strips with preview source cards", async () => {
    await renderNavScreen();

    expect(screen.queryByText("Explore Collections")).toBeNull();
    expect(screen.getByText("Reading Sources")).toBeTruthy();
    expect(screen.getByText("2 sources")).toBeTruthy();
    expect(
      screen.getByTestId("mobile-home-collections").props.className,
    ).toContain("mt-4");
    expect(screen.getAllByText("Book One").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Book Two").length).toBeGreaterThan(0);
    const readingStrip = screen.getByTestId(
      "mobile-home-collection-strip-reading",
    );
    expect(readingStrip).toBeTruthy();
    expect(readingStrip.props.className).not.toContain("rounded-2xl");
    expect(readingStrip.props.className).toContain("border-t");
    expect(
      screen.getByTestId("mobile-home-collection-header-reading").props
        .className ?? "",
    ).not.toContain("px-4");
    const readingRail = screen.getByTestId(
      "mobile-home-collection-rail-reading",
    );
    expect(readingRail.props.contentContainerStyle).toEqual(
      expect.objectContaining({ paddingStart: 0 }),
    );
    expect(readingRail.props.maintainVisibleContentPosition).toBe(false);
    expect(readingRail.props.initialContainerPoolRatio).toBeUndefined();
    expect(
      findAncestorWidth(screen.getAllByLabelText("Open Book One")[0]),
    ).toBe(112);
    expect(
      screen.getByTestId("mobile-home-collection-strip-podcast").props
        .className,
    ).toContain("border-t");
    expect(
      screen.getByTestId("mobile-home-collection-hub-hints-podcast"),
    ).toBeTruthy();
    expect(
      screen.queryByTestId("mobile-home-collection-hub-hints-reading"),
    ).toBeNull();
  });

  it("shows setup-oriented hero actions when no history or sources exist", async () => {
    navScreenMocks.sourceSummaryOverride = {
      schema_version: "1.0",
      collections: {
        reading: { count: 0, previews: [] },
        podcast: { count: 0, previews: [] },
        audiobook: { count: 0, previews: [] },
        "visual-reading": { count: 0, previews: [] },
      },
    };

    await renderNavScreen();

    expect(screen.getByText("Add a source to start learning")).toBeTruthy();
    expect(screen.getByText(/Choose a reading source/)).toBeTruthy();
    expect(screen.getAllByText("Find Podcasts").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Open Sources").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Open Visual Reading").length).toBeGreaterThan(
      0,
    );

    await act(async () => {
      fireEvent.press(screen.getAllByText("Find Podcasts")[0]);
      await flushNavScreenMount();
    });

    expect(navScreenMocks.push).toHaveBeenCalledWith("/podcast?tab=search");
  });

  it("shows setup cards for empty home collections", async () => {
    navScreenMocks.sourceSummaryOverride = {
      schema_version: "1.0",
      collections: {
        reading: { count: 0, previews: [] },
        podcast: { count: 0, previews: [] },
        audiobook: { count: 0, previews: [] },
        "visual-reading": { count: 0, previews: [] },
      },
    };

    await renderNavScreen();

    expect(
      screen.getByText(/Add an EPUB for reading and sentence study/i),
    ).toBeTruthy();
    expect(screen.getByText(/Find a podcast channel/i)).toBeTruthy();
    expect(screen.getByText(/Add an audiobook/i)).toBeTruthy();
    expect(screen.getByText(/Add comics or image-page EPUBs/i)).toBeTruthy();
  });

  it("shows browse cards when counts exist but previews are unavailable", async () => {
    navScreenMocks.sourceSummaryOverride = {
      schema_version: "1.0",
      collections: {
        reading: { count: 1, previews: [] },
        podcast: { count: 0, previews: [] },
        audiobook: { count: 0, previews: [] },
        "visual-reading": { count: 0, previews: [] },
      },
    };

    await renderNavScreen();

    expect(screen.getByText("Choose Reading Source")).toBeTruthy();
    expect(screen.getByText("Browse all Reading Sources")).toBeTruthy();
    expect(screen.getByText("1 source available.")).toBeTruthy();
    expect(
      screen.queryByText("Open this collection to browse sources."),
    ).toBeNull();
  });

  it("enters a collection when a home strip is pulled past the right edge and released", async () => {
    await renderNavScreen();

    const rail = screen.getByTestId("mobile-home-collection-rail-reading");
    const panGesture = getHomeCollectionPanGesture("reading");
    panGesture.__handlers.onBegin();
    fireEvent.scroll(rail, {
      nativeEvent: {
        contentOffset: { x: 120, y: 0 },
        contentSize: { width: 520, height: 180 },
        layoutMeasurement: { width: 300, height: 180 },
      },
    });
    await act(async () => {
      panGesture.__handlers.onUpdate({ translationX: -120, translationY: 4 });
    });
    expect(getAnimatedAffordanceStyle("reading")).toEqual(
      expect.objectContaining({ opacity: 0 }),
    );

    fireEvent.scroll(rail, {
      nativeEvent: {
        contentOffset: { x: 220, y: 0 },
        contentSize: { width: 520, height: 180 },
        layoutMeasurement: { width: 300, height: 180 },
      },
    });
    await act(async () => {
      panGesture.__handlers.onUpdate({ translationX: -120, translationY: 4 });
    });
    expect(getAnimatedAffordanceStyle("reading")).toEqual(
      expect.objectContaining({ opacity: 0 }),
    );
    await act(async () => {
      panGesture.__handlers.onUpdate({ translationX: -240, translationY: 4 });
    });
    expect(getAnimatedAffordanceStyle("reading")).toEqual(
      expect.objectContaining({ opacity: 1 }),
    );

    await act(async () => {
      panGesture.__handlers.onEnd({}, true);
      await flushNavScreenMount();
    });

    expect(screen.getByLabelText("Loading reading sources")).toBeTruthy();
    expect(screen.queryByText("Explore Collections")).toBeNull();
  });

  it("drives home strip pull feedback from the native gesture handler pan", async () => {
    await renderNavScreen();

    const rail = screen.getByTestId("mobile-home-collection-rail-reading");
    fireEvent.scroll(rail, {
      nativeEvent: {
        contentOffset: { x: 220, y: 0 },
        contentSize: { width: 520, height: 180 },
        layoutMeasurement: { width: 300, height: 180 },
      },
    });

    const panGesture = getHomeCollectionPanGesture("reading");
    expect(panGesture).toBeTruthy();
    panGesture.__handlers.onBegin();

    await act(async () => {
      panGesture.__handlers.onUpdate({ translationX: -56, translationY: 4 });
    });

    expect(getAnimatedAffordanceStyle("reading")).toEqual(
      expect.objectContaining({
        opacity: expect.closeTo(0.71, 2),
        transform: expect.arrayContaining([
          expect.objectContaining({ translateX: expect.closeTo(-5.54, 2) }),
          expect.objectContaining({ scale: expect.closeTo(0.99, 2) }),
        ]),
      }),
    );
    expect(getAnimatedProgressProps("reading")).toEqual(
      expect.objectContaining({
        strokeDashoffset: expect.closeTo(53.7, 1),
      }),
    );
    const progressRing = screen.getByTestId(
      "mobile-home-collection-pull-progress-ring-reading",
    );
    expect(progressRing.props.stroke).toBe(
      colorTokensByTheme.light.action.primaryBg,
    );
    const affordance = screen.getByTestId(
      "mobile-home-collection-pull-affordance-reading",
    );
    expect(affordance.props.style).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ height: 46, width: 46 }),
      ]),
    );

    await act(async () => {
      panGesture.__handlers.onUpdate({ translationX: -120, translationY: 4 });
    });

    expect(getAnimatedAffordanceStyle("reading")).toEqual(
      expect.objectContaining({
        opacity: 1,
        transform: expect.arrayContaining([
          expect.objectContaining({ scale: expect.closeTo(1.04, 2) }),
        ]),
      }),
    );
    expect(getAnimatedProgressProps("reading")).toEqual(
      expect.objectContaining({
        strokeDashoffset: 0,
      }),
    );

    await act(async () => {
      panGesture.__handlers.onEnd({}, true);
      await flushNavScreenMount();
    });

    expect(screen.getByLabelText("Loading reading sources")).toBeTruthy();
  });

  it("enters a short home strip without requiring a prior end scroll event", async () => {
    await renderNavScreen();

    const rail = screen.getByTestId("mobile-home-collection-rail-reading");
    const panGesture = getHomeCollectionPanGesture("reading");
    rail.props.onLayout({ nativeEvent: { layout: { width: 300 } } });
    rail.props.onContentSizeChange(240, 180);
    panGesture.__handlers.onBegin();

    await act(async () => {
      panGesture.__handlers.onUpdate({ translationX: -120, translationY: 4 });
    });
    expect(getAnimatedAffordanceStyle("reading")).toEqual(
      expect.objectContaining({ opacity: 1 }),
    );

    await act(async () => {
      panGesture.__handlers.onEnd({}, true);
      await flushNavScreenMount();
    });

    expect(screen.getByLabelText("Loading reading sources")).toBeTruthy();
  });

  it("cancels a ready home strip pull when the responder terminates", async () => {
    await renderNavScreen();

    const rail = screen.getByTestId("mobile-home-collection-rail-reading");
    const panGesture = getHomeCollectionPanGesture("reading");
    fireEvent.scroll(rail, {
      nativeEvent: {
        contentOffset: { x: 220, y: 0 },
        contentSize: { width: 520, height: 180 },
        layoutMeasurement: { width: 300, height: 180 },
      },
    });
    panGesture.__handlers.onBegin();
    await act(async () => {
      panGesture.__handlers.onUpdate({ translationX: -120, translationY: 4 });
    });

    await act(async () => {
      panGesture.__handlers.onEnd({}, false);
      panGesture.__handlers.onFinalize();
      await flushNavScreenMount();
    });

    expect(screen.queryByLabelText("Loading reading sources")).toBeNull();
    expect(
      screen.getByTestId("mobile-home-collection-strip-reading"),
    ).toBeTruthy();
  });

  it("opens a preview source from a home collection strip", async () => {
    await renderNavScreen();

    await act(async () => {
      fireEvent.press(screen.getAllByLabelText("Open Book One")[0]);
      await flushNavScreenMount();
    });

    expect(screen.getAllByText("Book One").length).toBeGreaterThan(0);
    expect(screen.queryByText("Explore Collections")).toBeNull();
  });

  it("starts a comic OCR batch scan from the Visual Reading collection card action", async () => {
    navScreenMocks.visualReadingDataEnabled = true;
    await renderNavScreen();

    const visualReadingCard = await screen.findByText("Visual Reading");
    await act(async () => {
      fireEvent.press(visualReadingCard);
      await flushNavScreenMount();
    });

    await waitFor(() => {
      expect(screen.getAllByText("Book One").length).toBeGreaterThan(0);
    });
    const ocrButton = screen.getByLabelText("Start OCR for Book One");
    expect(ocrButton.props.style).toMatchObject({
      backgroundColor: rgbaToken(
        colorTokensByTheme.light.action.primaryBgRgb,
        0.66,
      ),
      borderColor: rgbaToken(colorTokensByTheme.light.surface.cardRgb, 0.32),
      borderRadius: 999,
      borderWidth: 1,
      height: 34,
      width: 34,
    });
    expect(
      ocrButton.findByProps({
        color: colorTokensByTheme.light.text.inverse,
        size: 16,
      }),
    ).toBeTruthy();
    fireEvent.press(ocrButton);

    await waitFor(() => {
      expect(navScreenMocks.startComicOcrItemJob).toHaveBeenCalledWith(
        "comic:book-one:0",
        undefined,
      );
    });
  });

  it("shows live comic OCR progress on Visual Reading collection covers", async () => {
    navScreenMocks.visualReadingDataEnabled = true;
    navScreenMocks.getComicOcrItemJob.mockResolvedValue({
      job: {
        job_id: 7,
        source_id: "comic:book-one:0",
        source_type: "comic",
        scope: "item",
        trigger: "manual_item_batch",
        status: "processing",
        total_targets: 10,
        processed_targets: 4,
        ready_targets: 3,
        no_text_targets: 1,
        failed_targets: 0,
        progress_percent: 40,
      },
    });
    await renderNavScreen();

    const visualReadingCard = await screen.findByText("Visual Reading");
    await act(async () => {
      fireEvent.press(visualReadingCard);
      await flushNavScreenMount();
    });

    expect(await screen.findByText("OCR 40%")).toBeTruthy();
    const response =
      await navScreenMocks.getComicOcrItemJob.mock.results[0].value;
    act(() => {
      for (const listener of navScreenMocks.ocrListeners)
        listener({
          kind: "job",
          sourceId: "comic:book-one:0",
          job: { ...response.job, progress_percent: 80 },
        });
    });
    expect(await screen.findByText("OCR 80%")).toBeTruthy();
  });

  it("shows comic OCR failure when a completed job has no successful page results", async () => {
    navScreenMocks.visualReadingDataEnabled = true;
    navScreenMocks.getComicOcrItemJob.mockResolvedValue({
      job: {
        job_id: 7,
        source_id: "comic:book-one:0",
        source_type: "comic",
        scope: "item",
        trigger: "manual_item_batch",
        status: "completed",
        total_targets: 10,
        processed_targets: 10,
        ready_targets: 0,
        no_text_targets: 0,
        failed_targets: 10,
        progress_percent: 100,
      },
    });
    await renderNavScreen();

    const visualReadingCard = await screen.findByText("Visual Reading");
    await act(async () => {
      fireEvent.press(visualReadingCard);
      await flushNavScreenMount();
    });

    expect(await screen.findByText("OCR failed")).toBeTruthy();
    expect(screen.queryByText("OCR ready")).toBeNull();
  });
});
