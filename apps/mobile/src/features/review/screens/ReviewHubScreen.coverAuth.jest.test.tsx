import React from "react";
import { StyleSheet } from "react-native";
import {
  act,
  cleanupAsync,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  createCacheScope,
} from "@lumoralingo/shared/client-cache";
import { createClientReadQueryClient } from "@lumoralingo/shared";
import { authService } from "@lumoralingo/api";

import ReviewHubScreen from "./ReviewHubScreen";
import {
  getActiveNativeNotice,
  resetNativeNoticesForTests,
} from "../../../components/ui/nativeNotice";
import { createConsumerLocalDataFixture } from "../../../test/consumerLocalDataFixture";
let local: Awaited<ReturnType<typeof createConsumerLocalDataFixture>>;
const scope = createCacheScope("https://hub.test", "test-account");

const mockReviewHub = {
  getPodcastInventory: jest.fn(),
  getReadingQueue: jest.fn(),
  getSentenceQueue: jest.fn(),
  imageAuthToken: null as string | null,
  setLastReviewMode: jest.fn(),
  syncImageAuthToken: jest.fn(),
  flushClips: jest.fn(),
  focused: true,
  scopeKey: null as string | null,
  push: jest.fn(),
};

jest.mock("@lumoralingo/api", () => ({
  ...jest.requireActual("@lumoralingo/api"),
  authFetch: async (path: string) =>
    Response.json(
      await (path.startsWith("/api/review/queue")
        ? mockReviewHub.getSentenceQueue(4)
        : path.startsWith("/api/reading-review/queue")
          ? mockReviewHub.getReadingQueue(20)
          : path === "/api/podcast-review/inventory"
            ? mockReviewHub.getPodcastInventory()
            : Promise.reject(new Error("Unexpected review request"))),
    ),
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
let mockReviewCache: ClientReadCache;
let mockReviewStorage: ReturnType<typeof createMemoryCacheStorage>;
let mockReviewQueries: ReturnType<typeof createClientReadQueryClient>;
jest.mock("../../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => mockReviewCache,
}));

jest.mock("../../../lib/useActiveMobilePersistenceScopeKey", () => ({
  useActiveMobilePersistenceScopeKey: () => mockReviewHub.scopeKey,
}));
jest.mock("../../podcast/podcastClipUploadQueue", () => ({
  flushPendingPodcastClipUploads: (...args: unknown[]) =>
    mockReviewHub.flushClips(...args),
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
      useEffect(() => {
        if (mockReviewHub.focused) return callback();
      }, [callback, mockReviewHub.focused]);
    },
    useLocalSearchParams: () => ({ tab: "reading" }),
    useRouter: () => ({ push: mockReviewHub.push }),
  };
});

jest.mock("../../../hooks/useProtectedImageAuthToken", () => ({
  useProtectedImageAuthToken: () => ({
    accessToken: mockReviewHub.imageAuthToken,
    refreshAccessToken: jest.fn(),
    syncAccessToken: mockReviewHub.syncImageAuthToken,
  }),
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
      onStart: () => gesture,
      onEnd: () => gesture,
      onUpdate: () => gesture,
      onFinalize: () => gesture,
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
  beforeEach(async () => {
    jest
      .spyOn(authService, "getBaseUrl")
      .mockReturnValue("https://account-b.example");
    resetNativeNoticesForTests();
    mockReviewStorage = createMemoryCacheStorage();
    mockReviewCache = new ClientReadCache(mockReviewStorage, {
      now: () => Date.now(),
    });
    mockReviewCache.setScope(scope);
    mockReviewQueries = createClientReadQueryClient(mockReviewCache);
    local = await createConsumerLocalDataFixture(mockReviewCache);
    mockReviewHub.imageAuthToken = null;
    mockReviewHub.focused = true;
    mockReviewHub.scopeKey = null;
    mockReviewHub.push.mockReset();
    mockReviewHub.flushClips.mockReset();
    mockReviewHub.flushClips.mockResolvedValue({ uploaded: 0, pending: 0 });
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

  afterEach(async () => {
    resetNativeNoticesForTests();
    await cleanupAsync();
    local.dispose();
    mockReviewQueries.dispose();
    mockReviewCache.dispose();
    jest.restoreAllMocks();
  });

  const reviewScreen = () => (
    <SafeAreaProvider initialMetrics={initialMetrics}>
      <QueryClientProvider client={mockReviewQueries.client}>
        <ReviewHubScreen />
      </QueryClientProvider>
    </SafeAreaProvider>
  );
  const renderScreen = () => render(reviewScreen());

  it("retains the loaded cover across tab blur and a pending focus refresh", async () => {
    const view = renderScreen();
    await screen.findByText("Continue article review");
    const cover = screen.getByTestId("review-cover-stage-reading");
    const readingReply = await mockReviewHub.getReadingQueue();
    let finishRefresh!: (value: typeof readingReply) => void;
    mockReviewHub.getReadingQueue.mockReturnValue(
      new Promise((resolve) => {
        finishRefresh = resolve;
      }),
    );

    mockReviewHub.focused = false;
    view.rerender(reviewScreen());
    expect(screen.queryByTestId("review-cover-stage-reading")).toBe(cover);
    expect(screen.queryByTestId("review-loading-cover")).toBeNull();

    mockReviewHub.focused = true;
    view.rerender(reviewScreen());
    expect(screen.queryByTestId("review-cover-stage-reading")).toBe(cover);
    expect(screen.queryByTestId("review-loading-cover")).toBeNull();

    await act(async () => finishRefresh({ ...readingReply, due_count: 2 }));
    await screen.findByText("2 due");
    expect(screen.getByTestId("review-cover-stage-reading")).toBe(cover);
  });

  it("keeps a healthy Article layout quiet when another queue fails, with one notice on explicit refresh", async () => {
    mockReviewHub.getPodcastInventory.mockRejectedValue(
      new Error("private provider error"),
    );
    renderScreen();
    expect(await screen.findByText("Continue article review")).toBeTruthy();
    await waitFor(() =>
      expect(
        mockReviewHub.getPodcastInventory.mock.calls.length,
      ).toBeGreaterThanOrEqual(2),
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/Some review queues/)).toBeNull();
    expect(getActiveNativeNotice()).toBeNull();
    const cover = screen.getByTestId("review-cover-stage-reading");
    await act(async () => {
      const refresh =
        screen.getByTestId("review-hub-scroll").props.refreshControl.props
          .onRefresh;
      refresh();
      refresh();
    });
    await waitFor(() => expect(getActiveNativeNotice()?.tone).toBe("info"));
    expect(screen.getByTestId("review-cover-stage-reading")).toBe(cover);
    expect(screen.getByText("Continue article review")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("private provider error")).toBeNull();
  });

  it("keeps recovery in the selected queue when its required content is missing", async () => {
    mockReviewHub.getReadingQueue.mockRejectedValue(
      new Error("private server error"),
    );
    renderScreen();
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText("Try again")).toBeTruthy();
    expect(getActiveNativeNotice()).toBeNull();
    expect(screen.queryByText("private server error")).toBeNull();
  });

  it("resolves a count-only Article preview through the live queue instead of opening the chapter list", async () => {
    mockReviewHub.getReadingQueue.mockResolvedValue({
      due_count: 1,
      total_count: 1,
      items: [],
    });
    renderScreen();
    expect(await screen.findByText("Continue article review")).toBeTruthy();
    mockReviewHub.getReadingQueue.mockResolvedValue({
      due_count: 1,
      total_count: 1,
      items: [
        {
          id: 99,
          unit_source_id: "epub:current-book:0",
          title: "Current item",
          metadata: {},
        },
      ],
    });
    fireEvent.press(screen.getByText("Continue article review"));
    await waitFor(() =>
      expect(mockReviewHub.push).toHaveBeenCalledWith(
        "/reading/epub%3Acurrent-book%3A0?review_item_id=99&review_mode=content_review",
      ),
    );
    expect(mockReviewHub.push).toHaveBeenCalledTimes(1);
  });

  it("reports an explicit live launch failure without inserting a layout warning", async () => {
    renderScreen();
    expect(await screen.findByText("Continue article review")).toBeTruthy();
    mockReviewHub.getReadingQueue.mockRejectedValue(
      new Error("private launch failure"),
    );
    fireEvent.press(screen.getByText("Continue article review"));
    await waitFor(() =>
      expect(getActiveNativeNotice()?.dedupeKey).toBe(
        "review-hub-start-failed",
      ),
    );
    expect(screen.getByText("Continue article review")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("private launch failure")).toBeNull();
    expect(mockReviewHub.push).not.toHaveBeenCalled();
  });

  it("reserves the first cover's geometry while its queue loads", async () => {
    const readingReply = await mockReviewHub.getReadingQueue();
    let publishReading!: (value: typeof readingReply) => void;
    mockReviewHub.getReadingQueue.mockReturnValue(
      new Promise((resolve) => {
        publishReading = resolve;
      }),
    );
    mockReviewHub.getSentenceQueue.mockReturnValue(new Promise(() => {}));
    mockReviewHub.getPodcastInventory.mockReturnValue(new Promise(() => {}));
    renderScreen();
    const loadingCover = await screen.findByTestId("review-loading-cover");
    const reserved = StyleSheet.flatten(loadingCover.props.style);
    const scroll = screen.getByTestId("review-hub-scroll");

    await act(async () => publishReading(readingReply));
    await screen.findByText("Continue article review");
    expect(screen.getByTestId("review-hub-scroll")).toBe(scroll);
    expect(
      StyleSheet.flatten(
        screen.getByTestId("review-cover-stage-reading").props.style,
      ),
    ).toMatchObject({
      width: reserved.width,
      aspectRatio: reserved.aspectRatio,
    });
  });

  it("keeps the review card in place when the first cover finishes loading", async () => {
    renderScreen();
    await screen.findByText("Continue article review");
    const stage = screen.getByTestId("review-cover-stage-reading");
    const before = StyleSheet.flatten(stage.props.style);
    const image = screen.UNSAFE_getByType("ReviewCoverImage" as never);

    fireEvent(image, "load", { source: { width: 800, height: 800 } });
    expect(StyleSheet.flatten(stage.props.style)).toMatchObject({
      width: before.width,
      aspectRatio: before.aspectRatio,
    });
    expect(image.props.contentFit).toBe("contain");
    expect(screen.getByText("Continue article review")).toBeTruthy();
  });

  it("mounts the scoped cover owner without waiting for online token readiness", async () => {
    const getCoverImages = () =>
      screen.UNSAFE_queryAllByType("ReviewCoverImage" as never);
    const renderScreen = () => (
      <SafeAreaProvider initialMetrics={initialMetrics}>
        <QueryClientProvider client={mockReviewQueries.client}>
          <ReviewHubScreen />
        </QueryClientProvider>
      </SafeAreaProvider>
    );
    const rendered = render(renderScreen());

    expect(await screen.findByText("Continue article review")).toBeTruthy();
    expect(mockReviewHub.syncImageAuthToken).not.toHaveBeenCalled();
    expect(getCoverImages()).toHaveLength(1);
    const initialSource = getCoverImages()[0].props.source;

    mockReviewHub.imageAuthToken = "current-account-token";
    rendered.rerender(renderScreen());

    await waitFor(() => {
      expect(getCoverImages()).toHaveLength(1);
    });

    const source = getCoverImages()[0].props.source;
    const uri = new URL(source.uri);
    expect(uri.origin).toBe("https://account-b.example");
    expect(uri.searchParams.get("path")).toBe("cover-large");
    expect(uri.searchParams.has("token")).toBe(false);
    expect(source.headers).toBeUndefined();
    expect(source).toEqual(initialSource);
  });

  it.each([0, 6_000])(
    "silently restores a %i ms old preview, retains it on failure, and rechecks the launch queue",
    async (age) => {
      const startedAt = Date.now();
      const clock = jest.spyOn(Date, "now").mockReturnValue(startedAt);
      const renderScreen = () => (
        <SafeAreaProvider initialMetrics={initialMetrics}>
          <QueryClientProvider client={mockReviewQueries.client}>
            <ReviewHubScreen />
          </QueryClientProvider>
        </SafeAreaProvider>
      );
      let view: ReturnType<typeof render> | undefined;
      try {
        view = render(renderScreen());
        expect(await screen.findByText("Continue article review")).toBeTruthy();
        await waitFor(async () =>
          expect(
            (
              await local.storage.query(scope, {
                collection: "resource-snapshots",
                limit: 20,
              })
            ).records,
          ).toHaveLength(3),
        );
        await view.unmount();
        view = undefined;
        mockReviewQueries.dispose();
        mockReviewCache.dispose();
        mockReviewCache = new ClientReadCache(mockReviewStorage);
        mockReviewCache.setScope(scope);
        mockReviewQueries = createClientReadQueryClient(mockReviewCache);
        await local.rebind(mockReviewCache);
        clock.mockReturnValue(startedAt + age);
        mockReviewHub.scopeKey = scope;
        mockReviewHub.flushClips.mockImplementation(
          () => new Promise(() => {}),
        );
        const fail: Array<() => void> = [];
        for (const mock of [
          mockReviewHub.getSentenceQueue,
          mockReviewHub.getReadingQueue,
          mockReviewHub.getPodcastInventory,
        ])
          mock.mockImplementation(
            () =>
              new Promise((_, reject) =>
                fail.push(() => reject(new Error("private server error"))),
              ),
          );
        view = render(renderScreen());
        expect(await screen.findByText("Continue article review")).toBeTruthy();
        await waitFor(() => expect(fail).toHaveLength(4));
        expect(
          screen.queryByText(/saved preview|reviewHub.cachedPreview/i),
        ).toBeNull();
        expect(screen.queryByRole("alert")).toBeNull();
        expect(mockReviewHub.flushClips).toHaveBeenCalled();
        expect(screen.getAllByText("Chapter 1").length).toBeGreaterThan(0);
        await act(async () => fail.forEach((reject) => reject()));
        await waitFor(() =>
          expect(mockReviewHub.getPodcastInventory).toHaveBeenCalled(),
        );
        expect(screen.queryByRole("alert")).toBeNull();
        expect(getActiveNativeNotice()).toBeNull();
        expect(screen.queryByText("private server error")).toBeNull();
        expect(screen.getByText("Continue article review")).toBeTruthy();
        mockReviewHub.getReadingQueue.mockResolvedValue({
          due_count: 1,
          total_count: 1,
          items: [
            {
              id: 99,
              unit_source_id: "epub:new-book:0",
              title: "Current item",
              metadata: {},
            },
          ],
        });
        fireEvent.press(screen.getByText("Continue article review"));
        await waitFor(() =>
          expect(mockReviewHub.push).toHaveBeenCalledWith(
            "/reading/epub%3Anew-book%3A0?review_item_id=99&review_mode=content_review",
          ),
        );
        expect(mockReviewHub.push).not.toHaveBeenCalledWith(
          expect.stringContaining("review_item_id=12"),
        );
      } finally {
        await view?.unmount();
        clock.mockRestore();
      }
    },
  );
});
// The scoped image model owns authorization and has dedicated isolation tests.
jest.mock("../../../components/CachedCoverImage", () => ({
  CachedCoverImage: require("expo-image").Image,
}));
