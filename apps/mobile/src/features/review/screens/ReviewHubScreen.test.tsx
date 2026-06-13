import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { fireEvent, screen, waitFor } from "@testing-library/react-native/pure";

import { renderWithProviders } from "../../../test/renderWithProviders";
import ReviewHubScreen from "./ReviewHubScreen";

const reviewHubMocks = vi.hoisted(() => {
  const settingsState: { lastReviewMode: string | null } = {
    lastReviewMode: null,
  };
  return {
    getSentenceQueue: vi.fn(),
    getContentQueue: vi.fn(),
    push: vi.fn(),
    searchParams: {} as Record<string, string>,
    settingsState,
    setLastReviewMode: vi.fn((mode: string | null) => {
      settingsState.lastReviewMode = mode;
    }),
  };
});

vi.mock("@lumoralingo/api", () => ({
  reviewApi: {
    getQueue: reviewHubMocks.getSentenceQueue,
  },
  contentReviewApi: {
    getQueue: reviewHubMocks.getContentQueue,
  },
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
  useLocalSearchParams: () => reviewHubMocks.searchParams,
  useRouter: () => ({
    push: reviewHubMocks.push,
  }),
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
    TrendingUp: Icon,
  };
});

vi.mock("../../../utils/analyticsTracker", () => ({
  trackScreenView: vi.fn(),
}));

describe("ReviewHubScreen", () => {
  beforeEach(() => {
    reviewHubMocks.getSentenceQueue.mockReset();
    reviewHubMocks.getContentQueue.mockReset();
    reviewHubMocks.push.mockReset();
    reviewHubMocks.setLastReviewMode.mockClear();
    reviewHubMocks.searchParams = {};
    reviewHubMocks.settingsState.lastReviewMode = null;

    reviewHubMocks.getSentenceQueue.mockResolvedValue({
      count: 2,
      items: [
        {
          id: 1,
          sentence_text: "Sentence preview should not be rendered on the hub.",
        },
      ],
    });
    reviewHubMocks.getContentQueue.mockImplementation((type: string) => {
      if (type === "reading") {
        return Promise.resolve({
          due_count: 1,
          total_count: 2,
          items: [
            {
              id: 12,
              title: "Chapter 1",
              subtitle: "Book",
              content_scope_id: "epub:book:0",
            },
          ],
        });
      }

      return Promise.resolve({
        due_count: 1,
        total_count: 1,
        items: [
          {
            id: 44,
            title: "Episode 1",
            subtitle: "Podcast",
            content_scope_id: "podcast:episode:1",
          },
        ],
      });
    });
  });

  it("renders a native active-mode review hub aligned with web", async () => {
    renderWithProviders(<ReviewHubScreen />);

    await waitFor(() => {
      expect(screen.getByText("Sentence Review")).toBeTruthy();
    });

    expect(screen.getByText("Sentence")).toBeTruthy();
    expect(screen.getByText("Article")).toBeTruthy();
    expect(screen.getByText("Podcast")).toBeTruthy();
    expect(screen.getByText("2 due")).toBeTruthy();
    expect(screen.getAllByText("1 due")).toHaveLength(2);
    expect(screen.getByText("Review focus")).toBeTruthy();
    expect(screen.getByText("Continue sentence review")).toBeTruthy();
    expect(screen.queryByText("Choose a review mode")).toBeNull();
    expect(screen.queryByText("Review settings")).toBeNull();
    expect(screen.queryByText("Sentence SM-2")).toBeNull();
    expect(screen.queryByText("Open Sentence Review")).toBeNull();
    expect(
      screen.queryByText("Sentence preview should not be rendered on the hub."),
    ).toBeNull();
  });

  it("routes the visible hub actions", async () => {
    renderWithProviders(<ReviewHubScreen />);

    await waitFor(() => {
      expect(screen.getByText("Continue sentence review")).toBeTruthy();
    });

    fireEvent.press(screen.getByText("Continue sentence review"));
    expect(reviewHubMocks.push).toHaveBeenCalledWith("/review-queue");

    fireEvent.press(screen.getByText("Article"));
    fireEvent.press(screen.getByText("Continue article review"));
    expect(reviewHubMocks.push).toHaveBeenCalledWith(
      "/reading/epub%3Abook%3A0?review_item_id=12&review_mode=content_review",
    );

    fireEvent.press(screen.getByText("Podcast"));
    fireEvent.press(screen.getByText("Continue podcast review"));
    expect(reviewHubMocks.push).toHaveBeenCalledWith("/review/podcast/44");
  });

  it("shows one all-clear state instead of a random empty mode", async () => {
    reviewHubMocks.getSentenceQueue.mockResolvedValue({ count: 0, items: [] });
    reviewHubMocks.getContentQueue.mockResolvedValue({
      due_count: 0,
      total_count: 0,
      items: [],
    });

    renderWithProviders(<ReviewHubScreen />);

    await waitFor(() => {
      expect(screen.getByText("No review items right now")).toBeTruthy();
    });

    expect(screen.getByText("All caught up")).toBeTruthy();
    expect(screen.queryByText("Sentence queue is clear")).toBeNull();
    expect(screen.queryByText("Article queue is clear")).toBeNull();
    expect(screen.queryByText("Podcast queue is clear")).toBeNull();
  });

  it("keeps mode tabs available for clear Article and Podcast summaries", async () => {
    reviewHubMocks.getSentenceQueue.mockResolvedValue({ count: 1, items: [] });
    reviewHubMocks.getContentQueue.mockResolvedValue({
      due_count: 0,
      total_count: 3,
      items: [],
    });

    renderWithProviders(<ReviewHubScreen />);

    await waitFor(() => {
      expect(screen.getByText("Continue sentence review")).toBeTruthy();
    });

    fireEvent.press(screen.getByText("Article"));

    expect(screen.getByText("Article queue is clear")).toBeTruthy();
    expect(screen.getByText("Open library")).toBeTruthy();
    expect(screen.getByText("Nothing due for this mode")).toBeTruthy();

    fireEvent.press(screen.getByText("Open library"));
    expect(reviewHubMocks.push).toHaveBeenCalledWith("/reading");
  });

  it("honors the URL tab for the initial active mode", async () => {
    reviewHubMocks.searchParams = { tab: "podcast" };

    renderWithProviders(<ReviewHubScreen />);

    await waitFor(() => {
      expect(screen.getByText("Continue podcast review")).toBeTruthy();
    });

    expect(screen.queryByText("Continue sentence review")).toBeNull();
    expect(reviewHubMocks.setLastReviewMode).toHaveBeenCalledWith("podcast");
  });

  it("restores the recently used mode when no tab is present", async () => {
    reviewHubMocks.settingsState.lastReviewMode = "podcast";

    renderWithProviders(<ReviewHubScreen />);

    await waitFor(() => {
      expect(screen.getByText("Continue podcast review")).toBeTruthy();
    });

    expect(screen.queryByText("Continue sentence review")).toBeNull();
  });

  it("shows the keep learning shortcuts aligned with web", async () => {
    renderWithProviders(<ReviewHubScreen />);

    await waitFor(() => {
      expect(screen.getByText("Keep learning")).toBeTruthy();
    });

    expect(screen.getByText("Continue reading")).toBeTruthy();
    expect(screen.getByText("Browse podcasts")).toBeTruthy();
    expect(screen.getByText("View progress")).toBeTruthy();

    fireEvent.press(screen.getByText("Continue reading"));
    expect(reviewHubMocks.push).toHaveBeenCalledWith("/reading");

    fireEvent.press(screen.getByText("Browse podcasts"));
    expect(reviewHubMocks.push).toHaveBeenCalledWith("/podcast");

    fireEvent.press(screen.getByText("View progress"));
    expect(reviewHubMocks.push).toHaveBeenCalledWith("/(tabs)/stats");
  });
});
