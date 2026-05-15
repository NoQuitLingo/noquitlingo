import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { fireEvent, screen, waitFor } from "@testing-library/react-native/pure";

import { renderWithProviders } from "../../../test/renderWithProviders";
import ReviewHubScreen from "./ReviewHubScreen";

const reviewHubMocks = vi.hoisted(() => ({
  getSentenceQueue: vi.fn(),
  getContentQueue: vi.fn(),
  push: vi.fn(),
}));

vi.mock("@lumoralingo/api", () => ({
  reviewApi: {
    getQueue: reviewHubMocks.getSentenceQueue,
  },
  contentReviewApi: {
    getQueue: reviewHubMocks.getContentQueue,
  },
}));

vi.mock("expo-router", () => ({
  useLocalSearchParams: () => ({}),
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
    Clock3: Icon,
    Headphones: Icon,
    PlayCircle: Icon,
    RefreshCw: Icon,
    Settings: Icon,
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

  it("renders a route-focused review hub aligned with web", async () => {
    renderWithProviders(<ReviewHubScreen />);

    await waitFor(() => {
      expect(screen.getByText("Choose a review mode")).toBeTruthy();
    });

    expect(screen.getByText("Queue overview")).toBeTruthy();
    expect(screen.getByText("Sentence Review")).toBeTruthy();
    expect(screen.getByText("Article Review")).toBeTruthy();
    expect(screen.getByText("Podcast Review")).toBeTruthy();
    expect(screen.getByText("Start sentence review")).toBeTruthy();
    expect(screen.getByText("Start article review")).toBeTruthy();
    expect(screen.getByText("Start podcast review")).toBeTruthy();
    expect(screen.queryByText("Sentence SM-2")).toBeNull();
    expect(screen.queryByText("Open Sentence Review")).toBeNull();
    expect(
      screen.queryByText("Sentence preview should not be rendered on the hub."),
    ).toBeNull();
  });

  it("routes the visible hub actions", async () => {
    renderWithProviders(<ReviewHubScreen />);

    await waitFor(() => {
      expect(screen.getByText("Start sentence review")).toBeTruthy();
    });

    fireEvent.press(screen.getByText("Review settings"));
    expect(reviewHubMocks.push).toHaveBeenCalledWith("/(tabs)/settings");

    fireEvent.press(screen.getByText("Start sentence review"));
    expect(reviewHubMocks.push).toHaveBeenCalledWith("/review-queue");

    fireEvent.press(screen.getByText("Start article review"));
    expect(reviewHubMocks.push).toHaveBeenCalledWith(
      "/reading/epub%3Abook%3A0?review_item_id=12&review_mode=content_review",
    );

    fireEvent.press(screen.getByText("Start podcast review"));
    expect(reviewHubMocks.push).toHaveBeenCalledWith("/review/podcast/44");
  });
});
