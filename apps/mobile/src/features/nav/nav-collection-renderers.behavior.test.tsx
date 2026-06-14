import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  act,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react-native/pure";

import { renderWithProviders } from "../../test/renderWithProviders";
import { colorTokens, rgbaToken } from "../../styles/tokens";
import NavScreen from "./screens/NavScreen";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const navScreenMocks = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  searchParams: {} as { collection?: string },
  refetch: vi.fn(),
  getComicOcrItemJob: vi.fn(),
  startComicOcrItemJob: vi.fn(),
  visualReadingDataEnabled: false,
  trackEvent: vi.fn(),
  trackScreenView: vi.fn(),
}));

vi.hoisted(() => {
  vi.stubGlobal("__DEV__", true);
});

const sourceSummary = {
  schema_version: "1.0",
  collections: {
    reading: { count: 1, previews: [] },
    podcast: { count: 1, previews: [] },
    audiobook: { count: 1, previews: [] },
    "visual-reading": { count: 1, previews: [] },
  },
};

vi.mock("react-native", async () => {
  const React = await import("react");
  const { createReactNativeMock } = await import(
    "../../test/reactNativeTestingMocks"
  );
  const base = createReactNativeMock(React);

  return {
    ...base,
    Animated: {
      ...base.Animated,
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
  const { createSafeAreaContextMock } = await import(
    "../../test/reactNativeTestingMocks"
  );
  return createSafeAreaContextMock(React);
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
  },
  podcastApi: {
    subscribe: vi.fn(),
  },
}));

vi.mock("../visual-reading/comicApi", () => ({
  getComicOcrItemJob: navScreenMocks.getComicOcrItemJob,
  startComicOcrItemJob: navScreenMocks.startComicOcrItemJob,
}));

vi.mock("@lumoralingo/store", () => ({
  useCurrentUser: () => ({ id: "user-1" }),
}));

vi.mock("@lumoralingo/shared", () => ({
  hasSentenceStudyCapableUnits: () => false,
  pickRandomPreviewSources: <T,>(items: T[], count: number) =>
    items.slice(0, count),
  releaseQueuedProtectedCovers: vi.fn(),
  selectSentenceStudyResumeSourceId: () => null,
  subscribeContentProgressChanged: () => () => undefined,
}));

vi.mock("../../lib/persistenceScope", () => ({
  getActiveMobilePersistenceScope: vi
    .fn()
    .mockResolvedValue({ scopeId: "mobile-scope" }),
}));

vi.mock("../../utils/analyticsTracker", () => ({
  trackEvent: navScreenMocks.trackEvent,
  trackScreenView: navScreenMocks.trackScreenView,
}));

vi.mock("./navCoverCache", () => ({
  cacheProtectedCover: vi.fn().mockResolvedValue(null),
}));

vi.mock("./queries", () => ({
  useMobileNavContinueQuery: () => ({
    data: [],
    error: null,
    isLoading: false,
    refetch: navScreenMocks.refetch,
  }),
  useMobileNavSourceSummaryQuery: () => ({
    data: sourceSummary,
    error: null,
    isLoading: false,
    refetch: navScreenMocks.refetch,
  }),
  useMobileNavCollectionSourcesQuery: (
    _scopeKey: string | null,
    collectionId: string | null,
  ) => ({
    data:
      collectionId === "visual-reading" && navScreenMocks.visualReadingDataEnabled
        ? {
            subscriptions: [],
            downloads: [],
            shelfBySubscription: {},
            podcastFeeds: [],
            epubCoverByItemId: {},
            epubCatalogMetaByItemId: {},
            comicCatalogItems: [
              {
                id: "book-one",
                title: "Book One",
                format: "cbz",
                page_count: 10,
                thumbnail_url: null,
                metadata: {},
              },
            ],
            sourceSummary: null,
          }
        : undefined,
    error: null,
    isLoading:
      Boolean(collectionId) &&
      !(collectionId === "visual-reading" && navScreenMocks.visualReadingDataEnabled),
    refetch: navScreenMocks.refetch,
  }),
}));

vi.mock("lucide-react-native", () => {
  const Icon = (props: Record<string, unknown>) =>
    React.createElement("Icon", props);
  return {
    ArrowLeft: Icon,
    ArrowRight: Icon,
    BookOpen: Icon,
    Compass: Icon,
    Headphones: Icon,
    MoreHorizontal: Icon,
    Radio: Icon,
    ScanText: Icon,
    Subtitles: Icon,
    Target: Icon,
  };
});

describe("mobile nav collection renderers", () => {
  beforeEach(() => {
    navScreenMocks.push.mockReset();
    navScreenMocks.replace.mockReset();
    navScreenMocks.searchParams = {};
    navScreenMocks.refetch.mockReset();
    navScreenMocks.visualReadingDataEnabled = false;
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
    renderWithProviders(<NavScreen />);
    await act(async () => {
      await flushNavScreenMount();
    });
  };

  it.each([
    ["Reading Sources", "Loading reading sources"],
    ["Audiobook Sources", "Loading audiobook sources"],
    ["Visual Reading", "Loading visual reading sources"],
  ])("shows %s collection-specific loading", async (title, loadingLabel) => {
    await renderNavScreen();

    const collectionCard = await screen.findByText(title);
    await act(async () => {
      fireEvent.press(collectionCard);
    });

    expect(screen.getByLabelText(loadingLabel)).toBeTruthy();
    expect(screen.queryByLabelText("Loading source collections")).toBeNull();
    expect(
      screen.getAllByTestId("nav-source-grid-skeleton-card").length,
    ).toBeGreaterThan(0);
    expect(screen.queryByTestId("nav-home-collection-skeleton-card")).toBeNull();
  });

  it("opens the Reading Sources collection from the route parameter", async () => {
    navScreenMocks.searchParams = { collection: "reading" };

    await renderNavScreen();

    expect(screen.getByLabelText("Loading reading sources")).toBeTruthy();
    expect(screen.queryByLabelText("Loading source collections")).toBeNull();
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
    expect(screen.queryByLabelText("Loading visual reading sources")).toBeNull();
    expect(screen.queryByLabelText("Loading source collections")).toBeNull();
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
    fireEvent.press(screen.getByLabelText("Actions for Book One"));
    const ocrButton = screen.getByLabelText("Start OCR for Book One");
    expect(ocrButton.props.style).toMatchObject({
      backgroundColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.66),
      borderColor: rgbaToken(colorTokens.surface.cardRgb, 0.32),
      borderRadius: 999,
      borderWidth: 1,
      height: 34,
      width: 34,
    });
    expect(
      ocrButton.findByProps({ color: colorTokens.text.inverse, size: 16 }),
    ).toBeTruthy();
    fireEvent.press(ocrButton);

    await waitFor(() => {
      expect(navScreenMocks.startComicOcrItemJob).toHaveBeenCalledWith(
        "comic:book-one:0",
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
