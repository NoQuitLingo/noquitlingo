import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  createCacheScope,
} from "@lumoralingo/shared/client-cache";
import { createClientReadQueryClient } from "@lumoralingo/shared";

import {
  act,
  cleanupAsync,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react-native/pure";
import { StyleSheet } from "react-native";

import { renderWithProviders } from "../../../test/renderWithProviders";
import ReviewHubScreen from "./ReviewHubScreen";
import { createConsumerLocalDataFixture } from "../../../test/consumerLocalDataFixture";
let local: Awaited<ReturnType<typeof createConsumerLocalDataFixture>>;

const reviewHubMocks = vi.hoisted(() => {
  const settingsState: { lastReviewMode: string | null } = {
    lastReviewMode: null,
  };
  return {
    getSentenceQueue: vi.fn(),
    renderCover: vi.fn(),
    getReadingQueue: vi.fn(),
    getPodcastInventory: vi.fn(),
    flushPodcastClips: vi.fn(),
    push: vi.fn(),
    searchParams: {} as Record<string, string>,
    focusCallbacks: new Set<() => void | (() => void)>(),
    settingsState,
    setLastReviewMode: vi.fn((mode: string | null) => {
      settingsState.lastReviewMode = mode;
    }),
  };
});

vi.mock("@lumoralingo/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lumoralingo/api")>()),
  authFetch: async (path: string) =>
    Response.json(
      await (path.startsWith("/api/review/queue")
        ? reviewHubMocks.getSentenceQueue(4)
        : path.startsWith("/api/reading-review/queue")
          ? reviewHubMocks.getReadingQueue(20)
          : path === "/api/podcast-review/inventory"
            ? reviewHubMocks.getPodcastInventory()
            : Promise.reject(new Error("Unexpected review request"))),
    ),
  reviewApi: {
    getQueue: reviewHubMocks.getSentenceQueue,
  },
  readingReviewApi: {
    getQueue: reviewHubMocks.getReadingQueue,
  },
  podcastReviewApi: {
    getInventory: reviewHubMocks.getPodcastInventory,
  },
}));
vi.mock("../../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => cache,
}));
let cache: ClientReadCache;
let queries: ReturnType<typeof createClientReadQueryClient>;

vi.mock("../../podcast/podcastClipUploadQueue", () => ({
  flushPendingPodcastClipUploads: reviewHubMocks.flushPodcastClips,
}));

vi.mock("../../../lib/useActiveMobilePersistenceScopeKey", () => ({
  useActiveMobilePersistenceScopeKey: () => "test-account",
}));

vi.mock("@lumoralingo/store", () => ({
  useSettingsStore: (selector?: (state: unknown) => unknown) => {
    const state = {
      lastReviewMode: reviewHubMocks.settingsState.lastReviewMode,
      setLastReviewMode: reviewHubMocks.setLastReviewMode,
    };
    return selector ? selector(state) : state;
  },
}));

vi.mock("expo-router", () => ({
  useFocusEffect: (callback: () => void | (() => void)) => {
    React.useEffect(() => {
      reviewHubMocks.focusCallbacks.add(callback);
      const cleanup = callback();
      return () => {
        reviewHubMocks.focusCallbacks.delete(callback);
        if (typeof cleanup === "function") cleanup();
      };
    }, [callback]);
  },
  useLocalSearchParams: () => reviewHubMocks.searchParams,
  useRouter: () => React.useMemo(() => ({ push: reviewHubMocks.push }), []),
}));

vi.mock("../../../hooks/useProtectedImageAuthToken", () => ({
  useProtectedImageAuthToken: () => ({
    accessToken: "review-cover-token",
    refreshAccessToken: vi.fn(),
    syncAccessToken: vi.fn(),
  }),
}));

vi.mock("expo-image", () => ({
  Image: ({
    contentFit,
    source,
  }: {
    contentFit?: string;
    source?: { uri?: string };
  }) => {
    reviewHubMocks.renderCover(source?.uri);
    return React.createElement(
      "Text",
      null,
      `${source?.uri || ""}:${contentFit || ""}`,
    );
  },
}));

vi.mock("lucide-react-native", () => {
  const Icon = () => null;
  return {
    AlertTriangle: Icon,
    ArrowRight: Icon,
    BookOpen: Icon,
    Brain: Icon,
    CheckCircle2: Icon,
    Headphones: Icon,
    RotateCcw: Icon,
    TrendingUp: Icon,
  };
});

vi.mock("../../../utils/analyticsTracker", () => ({
  trackScreenView: vi.fn(),
}));

describe("ReviewHubScreen", () => {
  const renderReviewHubAndFlushEffects = async () => {
    const rendered = renderWithProviders(
      <QueryClientProvider client={queries.client}>
        <ReviewHubScreen />
      </QueryClientProvider>,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    return rendered;
  };

  beforeEach(async () => {
    cache = new ClientReadCache(createMemoryCacheStorage());
    cache.setScope(createCacheScope("https://hub.test", "test-account"));
    queries = createClientReadQueryClient(cache);
    local = await createConsumerLocalDataFixture(cache);
    reviewHubMocks.getSentenceQueue.mockReset();
    reviewHubMocks.getReadingQueue.mockReset();
    reviewHubMocks.getPodcastInventory.mockReset();
    reviewHubMocks.flushPodcastClips.mockReset();
    reviewHubMocks.push.mockReset();
    reviewHubMocks.setLastReviewMode.mockClear();
    reviewHubMocks.focusCallbacks.clear();
    reviewHubMocks.searchParams = {};
    reviewHubMocks.settingsState.lastReviewMode = null;

    reviewHubMocks.getSentenceQueue.mockResolvedValue({
      count: 2,
      items: [
        {
          id: 1,
          sentence_text: "Sentence preview should not be rendered on the hub.",
          source_title: "It Doesn't Have to Be Crazy at Work",
          chapter_title: "It's Crazy at Work",
          cover_url:
            "/api/content/asset?source_id=local-book:book:0&path=cover",
        },
      ],
    });
    reviewHubMocks.getReadingQueue.mockResolvedValue({
      due_count: 1,
      total_count: 2,
      items: [
        {
          id: 12,
          title: "Chapter 1",
          subtitle: "50e4830c9f80152e",
          unit_source_id: "epub:book:0",
          metadata: {
            source_title: "It Doesn't Have to Be Crazy at Work",
            thumbnail_url:
              "/api/content/asset?source_id=local-book:book:0&path=cover-thumb",
            image_url:
              "/api/content/asset?source_id=local-book:book:0&path=cover",
          },
        },
      ],
    });
    reviewHubMocks.getPodcastInventory.mockResolvedValue({
      due_count: 1,
      new_count: 0,
      pending_sync_count: 0,
      upload_failed_count: 0,
      next_due_at: null,
      first_due_clip: {
        id: 44,
        episode_id: 1,
        title: "Episode 1",
        source_title: "Podcast",
      },
      first_new_clip: null,
    });
    reviewHubMocks.flushPodcastClips.mockResolvedValue({
      created: 0,
      pending: 0,
      uploaded: 0,
    });
  });

  afterEach(async () => {
    await cleanupAsync();
    local.dispose();
    queries.dispose();
    cache.dispose();
  });

  it("renders a native active-mode review hub aligned with web", async () => {
    await renderReviewHubAndFlushEffects();

    await waitFor(() => {
      expect(screen.getByText("Sentence Review")).toBeTruthy();
    });

    expect(
      screen.getByRole("tab", { name: "Sentence" }).props.accessibilityHint,
    ).toBe("2 due");
    expect(
      screen.getByRole("tab", { name: "Article" }).props.accessibilityHint,
    ).toBe("1 due");
    expect(
      screen.getByRole("tab", { name: "Podcast" }).props.accessibilityHint,
    ).toBe("1 due · 0 new");
    expect(screen.getByText("2 due")).toBeTruthy();
    expect(screen.getByText("Continue sentence review")).toBeTruthy();
    expect(screen.getByLabelText("Cover first review item")).toBeTruthy();
    expect(screen.queryByText("Review focus")).toBeNull();
    expect(screen.queryByText("Review schedule")).toBeNull();
    expect(screen.queryByText("Queue status")).toBeNull();
    expect(screen.queryByText("Status")).toBeNull();
    expect(screen.queryByText("Focus")).toBeNull();
    expect(screen.queryByText("Ready")).toBeNull();
    expect(screen.queryByText("Choose a review mode")).toBeNull();
    expect(screen.queryByText("Review settings")).toBeNull();
    expect(screen.queryByText("Sentence Algorithm")).toBeNull();
    expect(screen.queryByText("Open Sentence Review")).toBeNull();
    expect(
      screen.queryByText("Sentence preview should not be rendered on the hub."),
    ).toBeNull();
  });

  it("refreshes due counts whenever the review hub regains focus", async () => {
    reviewHubMocks.searchParams = { tab: "reading" };
    await renderReviewHubAndFlushEffects();

    await waitFor(() => {
      expect(screen.getByText("Continue article review")).toBeTruthy();
    });
    const initialReadingQueueCalls =
      reviewHubMocks.getReadingQueue.mock.calls.length;

    reviewHubMocks.getReadingQueue.mockResolvedValue({
      due_count: 0,
      total_count: 2,
      items: [],
    });

    await act(async () => {
      reviewHubMocks.focusCallbacks.forEach((callback) => callback());
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(reviewHubMocks.getReadingQueue).toHaveBeenCalledTimes(
        initialReadingQueueCalls + 1,
      );
      expect(
        screen.getAllByText("Article queue is clear").length,
      ).toBeGreaterThan(0);
    });
  });

  it("keeps Sentence and Article available when Podcast inventory fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    reviewHubMocks.getPodcastInventory.mockRejectedValueOnce(
      new Error("Podcast inventory unavailable"),
    );

    await renderReviewHubAndFlushEffects();

    await waitFor(() => {
      expect(screen.getByText("Continue sentence review")).toBeTruthy();
    });
    expect(screen.getByText("2 due")).toBeTruthy();
    expect(
      screen.getByRole("tab", { name: "Article" }).props.accessibilityHint,
    ).toBe("1 due");
    fireEvent.press(screen.getByRole("tab", { name: "Article" }));
    expect(await screen.findByText("1 due")).toBeTruthy();
    expect(screen.queryByText("Review queues could not be loaded.")).toBeNull();
    warn.mockRestore();
  });

  it("uses unified badge styling on the review cover", async () => {
    await renderReviewHubAndFlushEffects();

    await waitFor(() => {
      expect(screen.getByText("Active Recall")).toBeTruthy();
    });

    expect(
      screen.getByTestId("review-cover-eyebrow-text-sentence").props.className,
    ).toBe(
      screen.getByTestId("review-cover-status-text-sentence").props.className,
    );
    expect(
      screen.getByTestId("review-cover-eyebrow-text-sentence").props.className,
    ).toContain("text-text-primary");
    expect(
      screen.getByTestId("review-cover-caption-text-sentence").props
        .numberOfLines,
    ).toBe(1);
  });

  it("puts the source name in the article cover caption and expands it on press", async () => {
    await renderReviewHubAndFlushEffects();

    await waitFor(() => {
      expect(screen.getByText("Article")).toBeTruthy();
    });

    fireEvent.press(screen.getByText("Article"));

    await waitFor(() => {
      expect(
        screen.getByTestId("review-cover-caption-text-reading").props.children,
      ).toBe("It Doesn't Have to Be Crazy at Work");
    });
    const badge = screen.getByTestId("review-cover-caption-reading");
    expect(badge.props.style).toContainEqual({ maxWidth: 170 });
    fireEvent.press(badge);
    expect(
      screen.getByTestId("review-cover-caption-reading").props.style,
    ).toContainEqual({
      maxWidth: 188,
    });
    expect(
      screen.getAllByText("It Doesn't Have to Be Crazy at Work").length,
    ).toBeGreaterThan(0);
  });

  it("routes the visible hub actions", async () => {
    await renderReviewHubAndFlushEffects();

    await waitFor(() => {
      expect(screen.getByText("Continue sentence review")).toBeTruthy();
    });

    fireEvent.press(screen.getByText("Continue sentence review"));
    expect(reviewHubMocks.push).toHaveBeenCalledWith("/review-queue");

    fireEvent.press(screen.getByText("Article"));
    fireEvent.press(screen.getByText("Continue article review"));
    await waitFor(() =>
      expect(reviewHubMocks.push).toHaveBeenCalledWith(
        "/reading/epub%3Abook%3A0?review_item_id=12&review_mode=content_review",
      ),
    );

    fireEvent.press(screen.getByText("Podcast"));
    fireEvent.press(screen.getByText("Review due Clips"));
    await waitFor(() =>
      expect(reviewHubMocks.push).toHaveBeenCalledWith(
        "/review/podcast-clips?queue=due",
      ),
    );
  });

  it("shows one all-clear state instead of a random empty mode", async () => {
    reviewHubMocks.getSentenceQueue.mockResolvedValue({ count: 0, items: [] });
    reviewHubMocks.getReadingQueue.mockResolvedValue({
      due_count: 0,
      total_count: 0,
      items: [],
    });
    reviewHubMocks.getPodcastInventory.mockResolvedValue({
      due_count: 0,
      new_count: 0,
      pending_sync_count: 0,
      upload_failed_count: 0,
      first_due_clip: null,
      first_new_clip: null,
    });

    await renderReviewHubAndFlushEffects();

    await waitFor(() => {
      expect(
        screen.getAllByText("No review items right now").length,
      ).toBeGreaterThanOrEqual(1);
    });

    expect(screen.getAllByText("All caught up")).toHaveLength(2);
    expect(
      screen.getByText(
        "You've finished everything currently due. New review items will appear here when their schedule is ready.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Status: Clear")).toBeTruthy();
    expect(screen.queryByText(/keep\s+learning/i)).toBeNull();
    expect(screen.queryByText("Queue status")).toBeNull();
    expect(screen.queryByText("Sentence queue is clear")).toBeNull();
    expect(screen.queryByText("Article queue is clear")).toBeNull();
    expect(screen.queryByText("Podcast queue is clear")).toBeNull();
  });

  it("shows a retry instead of a blank hub when an empty inventory refresh fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    reviewHubMocks.getSentenceQueue.mockResolvedValue({ count: 0, items: [] });
    reviewHubMocks.getReadingQueue.mockResolvedValue({
      due_count: 0,
      total_count: 1,
      items: [],
    });
    const emptyInventory = {
      due_count: 0,
      new_count: 0,
      pending_sync_count: 0,
      upload_failed_count: 0,
      first_due_clip: null,
      first_new_clip: null,
    };
    reviewHubMocks.getPodcastInventory.mockResolvedValue(emptyInventory);
    try {
      await renderReviewHubAndFlushEffects();
      await screen.findByText("Status: Clear");
      reviewHubMocks.getPodcastInventory.mockRejectedValue(
        new Error("Podcast inventory unavailable"),
      );
      await act(async () => {
        reviewHubMocks.focusCallbacks.forEach((callback) => callback());
      });
      await waitFor(() => {
        expect(screen.queryByText("Status: Clear")).toBeNull();
        expect(
          screen.getByText(
            "Some review queues couldn't be refreshed. Existing items are still shown.",
          ),
        ).toBeTruthy();
        expect(screen.getByText("Try again")).toBeTruthy();
      });
      expect(
        screen.getByRole("tab", { name: "Sentence" }).props.accessibilityHint,
      ).toBe("0 due");
      expect(
        screen.getByRole("tab", { name: "Article" }).props.accessibilityHint,
      ).toBe("0 due");
      expect(screen.queryByTestId("review-hub-loading")).toBeNull();
      expect(reviewHubMocks.setLastReviewMode).not.toHaveBeenCalled();
      expect(reviewHubMocks.push).not.toHaveBeenCalled();

      reviewHubMocks.getPodcastInventory.mockResolvedValue(emptyInventory);
      fireEvent.press(screen.getByText("Try again"));
      await screen.findByText("Status: Clear");
      expect(screen.queryByText("Try again")).toBeNull();
      expect(reviewHubMocks.setLastReviewMode).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("keeps pending Clip sync visible without a review action", async () => {
    reviewHubMocks.getSentenceQueue.mockResolvedValue({ count: 0, items: [] });
    reviewHubMocks.getReadingQueue.mockResolvedValue({
      due_count: 0,
      total_count: 0,
      items: [],
    });
    reviewHubMocks.getPodcastInventory.mockResolvedValue({
      due_count: 0,
      new_count: 0,
      pending_sync_count: 3,
      upload_failed_count: 0,
      first_due_clip: null,
      first_new_clip: null,
    });

    await renderReviewHubAndFlushEffects();

    await waitFor(() => {
      expect(screen.getByText("3 Clips are waiting to sync.")).toBeTruthy();
    });
    expect(screen.getAllByText("Waiting to sync").length).toBeGreaterThan(0);
    expect(screen.queryByText("All caught up")).toBeNull();
    expect(screen.queryByText("Learn new Clips")).toBeNull();
    expect(screen.queryByText("Open podcasts")).toBeNull();
  });

  it("offers an icon-only retry when Clip upload failed", async () => {
    reviewHubMocks.getSentenceQueue.mockResolvedValue({ count: 0, items: [] });
    reviewHubMocks.getReadingQueue.mockResolvedValue({
      due_count: 0,
      total_count: 0,
      items: [],
    });
    reviewHubMocks.getPodcastInventory.mockResolvedValue({
      due_count: 0,
      new_count: 0,
      pending_sync_count: 0,
      upload_failed_count: 2,
      first_due_clip: null,
      first_new_clip: null,
    });

    await renderReviewHubAndFlushEffects();

    await waitFor(() => {
      expect(
        screen.getByText("2 Clips need another sync attempt."),
      ).toBeTruthy();
    });
    fireEvent.press(screen.getByLabelText("Retry Clip sync"));
    await waitFor(() => {
      expect(reviewHubMocks.flushPodcastClips).toHaveBeenCalled();
    });
  });

  it("keeps pending and failed sync visible beside ready Clips", async () => {
    reviewHubMocks.searchParams = { tab: "podcast" };
    reviewHubMocks.getPodcastInventory.mockResolvedValue({
      due_count: 1,
      new_count: 2,
      pending_sync_count: 3,
      upload_failed_count: 2,
      first_due_clip: {
        id: 44,
        episode_id: 1,
        title: "Episode 1",
        source_title: "Podcast",
      },
      first_new_clip: null,
    });

    await renderReviewHubAndFlushEffects();

    await waitFor(() => {
      expect(screen.getByText("3 pending sync")).toBeTruthy();
      expect(screen.getByText("2 need sync")).toBeTruthy();
    });
    fireEvent.press(screen.getByLabelText("Retry Clip sync"));
    await waitFor(() => {
      expect(reviewHubMocks.flushPodcastClips).toHaveBeenCalled();
    });
  });

  it("keeps mode tabs available for clear Article and Podcast summaries", async () => {
    reviewHubMocks.getSentenceQueue.mockResolvedValue({ count: 1, items: [] });
    reviewHubMocks.getReadingQueue.mockResolvedValue({
      due_count: 0,
      total_count: 3,
      items: [],
    });
    reviewHubMocks.getPodcastInventory.mockResolvedValue({
      due_count: 0,
      new_count: 0,
      pending_sync_count: 0,
      upload_failed_count: 0,
      first_due_clip: null,
      first_new_clip: null,
    });

    await renderReviewHubAndFlushEffects();

    await waitFor(() => {
      expect(screen.getByText("Continue sentence review")).toBeTruthy();
    });

    fireEvent.press(screen.getByText("Article"));

    expect(
      screen.getAllByText("Article queue is clear").length,
    ).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Open library")).toBeTruthy();
    expect(screen.getByText("Nothing due for this mode")).toBeTruthy();
    expect(screen.queryByText("Queue status")).toBeNull();
    expect(screen.queryByText("Review schedule")).toBeNull();
    expect(screen.queryByText("Status")).toBeNull();
    expect(screen.queryByText("Next step")).toBeNull();
    expect(screen.queryByText("Schedule")).toBeNull();

    fireEvent.press(screen.getByText("Open library"));
    expect(reviewHubMocks.push).toHaveBeenCalledWith("/reading");
  });

  it("honors the URL tab for the initial active mode", async () => {
    reviewHubMocks.searchParams = { tab: "podcast" };

    await renderReviewHubAndFlushEffects();

    await waitFor(() => {
      expect(screen.getByText("Review due Clips")).toBeTruthy();
    });

    expect(screen.queryByText("Continue sentence review")).toBeNull();
    expect(reviewHubMocks.setLastReviewMode).toHaveBeenCalledWith("podcast");
  });

  it("allows switching away from the URL-selected review mode", async () => {
    reviewHubMocks.searchParams = { tab: "podcast" };

    await renderReviewHubAndFlushEffects();

    await waitFor(() => {
      expect(screen.getByText("Review due Clips")).toBeTruthy();
    });

    fireEvent.press(screen.getByText("Article"));

    await waitFor(() => {
      expect(screen.getByText("Continue article review")).toBeTruthy();
    });
    expect(screen.queryByText("Review due Clips")).toBeNull();
  });

  it("uses the shared tall cover layout for podcast review and lowers the card", async () => {
    reviewHubMocks.searchParams = { tab: "podcast" };

    await renderReviewHubAndFlushEffects();

    await waitFor(() => {
      expect(screen.getByText("Review due Clips")).toBeTruthy();
    });

    const modePagerStyle = StyleSheet.flatten(
      screen.getByTestId("review-mode-pager").props.style,
    );
    expect(modePagerStyle?.marginTop).toBe(40);

    const coverStageStyle = StyleSheet.flatten(
      screen.getByTestId("review-cover-stage-podcast").props.style,
    );
    expect(coverStageStyle?.aspectRatio).toBe(2 / 3);

    const coverFrameStyle = StyleSheet.flatten(
      screen.getByTestId("review-cover-visual-frame-podcast").props.style,
    );
    expect(coverFrameStyle?.aspectRatio).toBeUndefined();
    expect(coverFrameStyle?.width).toBeUndefined();
    expect(
      screen.getByText("/api/podcast/episode/1/artwork?variant=large:cover"),
    ).toBeTruthy();
  });

  it("does not rebuild retained covers on mode selection", async () => {
    await renderReviewHubAndFlushEffects();
    await screen.findByText("Continue sentence review");
    await act(async () => {});
    reviewHubMocks.renderCover.mockClear();
    fireEvent.press(screen.getByText("Article"));
    await screen.findByText("Continue article review");
    expect(reviewHubMocks.renderCover).not.toHaveBeenCalled();
    fireEvent.press(screen.getByText("Sentence"));
    expect(screen.getByText("Continue sentence review")).toBeTruthy();
    expect(reviewHubMocks.renderCover).not.toHaveBeenCalled();
  });

  it("switches review modes on a short horizontal swipe release", async () => {
    await renderReviewHubAndFlushEffects();

    await waitFor(() => {
      expect(screen.getByText("Continue sentence review")).toBeTruthy();
    });

    fireEvent(screen.getByTestId("review-mode-pager"), "layout", {
      nativeEvent: { layout: { width: 328, height: 480, x: 0, y: 0 } },
    });
    const pagerGesture = screen.getByTestId("review-mode-pager").props
      .gesture as {
      __handlers: {
        onStart: () => void;
        onEnd: (event: { translationX: number; velocityX: number }) => void;
      };
    };

    act(() => {
      pagerGesture.__handlers.onStart();
      pagerGesture.__handlers.onEnd({ translationX: -40, velocityX: 0 });
    });

    await waitFor(() => {
      expect(screen.getByText("Continue article review")).toBeTruthy();
    });
    expect(screen.queryByText("Continue sentence review")).toBeNull();
  });

  it("keeps every native pane inside the measured animated strip", async () => {
    await renderReviewHubAndFlushEffects();
    const pager = await screen.findByTestId("review-mode-pager");
    fireEvent(pager, "layout", {
      nativeEvent: { layout: { width: 328, height: 480, x: 0, y: 0 } },
    });
    const strip = screen.getByTestId("review-mode-strip");
    expect(StyleSheet.flatten(strip.props.style)?.width).toBe(984);
    expect(strip.props.collapsable).toBe(false);
    for (const mode of ["sentence", "reading", "podcast"]) {
      const pane = screen.getByTestId(`review-mode-pane-${mode}`, {
        includeHiddenElements: true,
      });
      expect(StyleSheet.flatten(pane.props.style)?.width).toBe(328);
      expect(pane.props.collapsable).toBe(false);
    }
    fireEvent.press(screen.getByText("Article"));
    expect(
      screen.getByTestId("review-mode-pane-reading").props
        .importantForAccessibility,
    ).toBe("auto");
    expect(
      screen.getByTestId("review-mode-pane-sentence", {
        includeHiddenElements: true,
      }).props.importantForAccessibility,
    ).toBe("no-hide-descendants");
  });

  it("restores the recently used mode when no tab is present", async () => {
    reviewHubMocks.settingsState.lastReviewMode = "podcast";

    await renderReviewHubAndFlushEffects();

    await waitFor(() => {
      expect(screen.getByText("Review due Clips")).toBeTruthy();
    });

    expect(screen.queryByText("Continue sentence review")).toBeNull();
  });

  it("does not show the removed keep learning shortcuts", async () => {
    await renderReviewHubAndFlushEffects();

    await waitFor(() => {
      expect(screen.getByText("Continue sentence review")).toBeTruthy();
    });

    expect(screen.queryByText("Keep learning")).toBeNull();
    expect(screen.queryByText("Continue reading")).toBeNull();
    expect(screen.queryByText("Browse podcasts")).toBeNull();
    expect(screen.queryByText("View progress")).toBeNull();
  });

  it("renders Article review with the current item cover and source title", async () => {
    reviewHubMocks.searchParams = { tab: "reading" };

    await renderReviewHubAndFlushEffects();

    await waitFor(() => {
      expect(screen.getByText("Continue article review")).toBeTruthy();
    });

    expect(screen.getAllByText("Chapter 1").length).toBeGreaterThan(0);
    expect(
      screen.getByText("It Doesn't Have to Be Crazy at Work"),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "/api/content/asset?source_id=local-book:book:0&path=cover:contain",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("50e4830c9f80152e")).toBeNull();
    expect(screen.queryByText("Review focus")).toBeNull();
    expect(screen.queryByText("Queue status")).toBeNull();
  });
});
