import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  act,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react-native/pure";

import { renderWithProviders } from "../../test/renderWithProviders";
import NavScreen from "./screens/NavScreen";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const navScreenMocks = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  refetch: vi.fn(),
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
  sourcesApi: {
    createSubscription: vi.fn(),
  },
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
    data: undefined,
    error: null,
    isLoading: Boolean(collectionId),
    refetch: navScreenMocks.refetch,
  }),
  useMobileNavDiscoverRailQuery: () => ({
    data: undefined,
    error: null,
    isLoading: false,
    refetch: navScreenMocks.refetch,
  }),
}));

vi.mock("lucide-react-native", () => {
  const Icon = () => null;
  return {
    ArrowLeft: Icon,
    ArrowRight: Icon,
    BookOpen: Icon,
    Compass: Icon,
    Headphones: Icon,
    Radio: Icon,
    Subtitles: Icon,
    Target: Icon,
  };
});

describe("mobile nav collection renderers", () => {
  beforeEach(() => {
    navScreenMocks.push.mockReset();
    navScreenMocks.replace.mockReset();
    navScreenMocks.refetch.mockReset();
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
});
