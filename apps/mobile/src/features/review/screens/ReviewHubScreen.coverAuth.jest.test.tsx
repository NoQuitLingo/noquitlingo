import React from "react";
import { render, screen, waitFor } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import ReviewHubScreen from "./ReviewHubScreen";

const mockReviewHub = {
  getPodcastInventory: jest.fn(),
  getReadingQueue: jest.fn(),
  getSentenceQueue: jest.fn(),
  imageAuthToken: null as string | null,
  setLastReviewMode: jest.fn(),
  syncImageAuthToken: jest.fn(),
};

jest.mock("@lumoralingo/api", () => ({
  podcastReviewApi: {
    getInventory: (...args: unknown[]) =>
      mockReviewHub.getPodcastInventory(...args),
  },
  readingReviewApi: {
    getQueue: (...args: unknown[]) => mockReviewHub.getReadingQueue(...args),
  },
  reviewApi: {
    getQueue: (...args: unknown[]) => mockReviewHub.getSentenceQueue(...args),
  },
}));

jest.mock("../../../lib/useActiveMobilePersistenceScopeKey", () => ({
  useActiveMobilePersistenceScopeKey: () => null,
}));

jest.mock("@lumoralingo/store", () => ({
  useSettingsStore: (selector: (state: unknown) => unknown) =>
    selector({
      lastReviewMode: null,
      setLastReviewMode: mockReviewHub.setLastReviewMode,
    }),
}));

jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual<typeof import("react")>("react");
  return {
    useFocusEffect: (callback: () => void | (() => void)) => {
      useEffect(callback, [callback]);
    },
    useLocalSearchParams: () => ({ tab: "reading" }),
    useRouter: () => ({ push: jest.fn() }),
  };
});

jest.mock("../../../hooks/useProtectedImageAuthToken", () => ({
  useProtectedImageAuthToken: () => ({
    accessToken: mockReviewHub.imageAuthToken,
    refreshAccessToken: jest.fn(),
    syncAccessToken: mockReviewHub.syncImageAuthToken,
  }),
}));

jest.mock("../../../lib/platform-init", () => ({
  getApiBaseUrl: () => "https://account-b.example",
}));

jest.mock("../../../utils/analyticsTracker", () => ({
  trackScreenView: jest.fn(),
}));

jest.mock("expo-image", () => ({ Image: "ReviewCoverImage" }));

jest.mock("lucide-react-native", () => {
  const Icon = () => null;
  return {
    AlertTriangle: Icon,
    ArrowRight: Icon,
    BookOpen: Icon,
    Brain: Icon,
    CheckCircle2: Icon,
    Headphones: Icon,
    RotateCcw: Icon,
  };
});

jest.mock("react-native-gesture-handler", () => {
  const createPanGesture = () => {
    const gesture = {
      activeOffsetX: () => gesture,
      failOffsetY: () => gesture,
      onEnd: () => gesture,
      onUpdate: () => gesture,
    };
    return gesture;
  };
  return {
    Gesture: { Pan: createPanGesture },
    GestureDetector: ({ children }: { children: React.ReactNode }) => children,
  };
});

const initialMetrics = {
  frame: { height: 844, width: 390, x: 0, y: 0 },
  insets: { bottom: 24, left: 0, right: 0, top: 24 },
};

describe("ReviewHubScreen protected covers", () => {
  beforeEach(() => {
    mockReviewHub.imageAuthToken = null;
    mockReviewHub.getSentenceQueue.mockReset();
    mockReviewHub.getSentenceQueue.mockResolvedValue({ count: 0, items: [] });
    mockReviewHub.getReadingQueue.mockReset();
    mockReviewHub.getReadingQueue.mockResolvedValue({
      due_count: 1,
      items: [
        {
          unit_source_id: "epub:book:0",
          id: 12,
          metadata: {
            image_url:
              "/api/content/asset?source_id=epub%3Abook%3A0&path=cover-large",
            source_title: "Current Account Book",
            thumbnail_url:
              "/api/content/asset?source_id=epub%3Abook%3A0&path=cover-thumb",
          },
          title: "Chapter 1",
        },
      ],
      total_count: 1,
    });
    mockReviewHub.getPodcastInventory.mockReset();
    mockReviewHub.getPodcastInventory.mockResolvedValue({
      due_count: 0,
      first_due_clip: null,
      first_new_clip: null,
      new_count: 0,
      pending_sync_count: 0,
      upload_failed_count: 0,
    });
    mockReviewHub.setLastReviewMode.mockReset();
    mockReviewHub.syncImageAuthToken.mockReset();
    mockReviewHub.syncImageAuthToken.mockResolvedValue(null);
  });

  it("shows a cover fallback until current-account auth is ready", async () => {
    const getCoverImages = () =>
      screen.UNSAFE_queryAllByType("ReviewCoverImage" as never);
    const renderScreen = () => (
      <SafeAreaProvider initialMetrics={initialMetrics}>
        <ReviewHubScreen />
      </SafeAreaProvider>
    );
    const rendered = render(renderScreen());

    expect(await screen.findByText("Continue article review")).toBeTruthy();
    expect(mockReviewHub.syncImageAuthToken).toHaveBeenCalled();
    expect(getCoverImages()).toHaveLength(0);
    expect(screen.getAllByText("Chapter 1")).toHaveLength(2);

    mockReviewHub.imageAuthToken = "current-account-token";
    rendered.rerender(renderScreen());

    await waitFor(() => {
      expect(getCoverImages()).toHaveLength(1);
    });

    const source = getCoverImages()[0].props.source;
    const uri = new URL(source.uri);
    expect(uri.origin).toBe("https://account-b.example");
    expect(uri.searchParams.get("path")).toBe("cover-large");
    expect(uri.searchParams.get("token")).toBe("current-account-token");
    expect(source.headers.Authorization).toBe("Bearer current-account-token");
  });
});
