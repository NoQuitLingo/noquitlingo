import React from "react";
import { fireEvent, screen, waitFor } from "@testing-library/react-native/pure";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "../../../test/renderWithProviders";

const reviewMocks = vi.hoisted(() => ({
  answer: vi.fn(),
  createAudioPlayer: vi.fn(),
  dismissTo: vi.fn(),
  player: {
    addListener: vi.fn(),
    pause: vi.fn(),
    play: vi.fn(),
    remove: vi.fn(),
    seekTo: vi.fn(),
    setPlaybackRate: vi.fn(),
  },
}));

vi.mock("@lumoralingo/api", () => ({
  authService: {
    getAccessToken: vi.fn().mockResolvedValue("token"),
    getBaseUrl: vi.fn(() => "https://api.example.com"),
  },
}));

vi.mock("@lumoralingo/shared", () => ({
  usePodcastReview: () => ({
    data: {
      currentItem: {
        id: 7,
        clip: {
          id: 3,
          title: "A useful episode",
          source_title: "Useful show",
          asset_url: "/api/podcast-review/assets/3",
          transcript: "A phrase worth hearing again.",
          previous_context: "Before the phrase.",
          next_context: "After the phrase.",
        },
      },
      session: {
        current_position: 0,
        total_count: 1,
        status: "active",
      },
      loading: false,
      error: null,
      completed: false,
      submitting: false,
    },
    actions: { answer: reviewMocks.answer },
  }),
}));

vi.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ queue: "new" }),
  useRouter: () => ({ dismissTo: reviewMocks.dismissTo }),
}));

vi.mock("expo-audio", () => ({
  createAudioPlayer: reviewMocks.createAudioPlayer,
}));

vi.mock("lucide-react-native", async () => {
  const ReactModule = await import("react");
  const { View } = await import("react-native");
  const Icon = (props: Record<string, unknown>) =>
    ReactModule.createElement(View, props);
  return {
    Check: Icon,
    ChevronLeft: Icon,
    Eye: Icon,
    Gauge: Icon,
    Headphones: Icon,
    Pause: Icon,
    Play: Icon,
    Repeat2: Icon,
    Scissors: Icon,
    X: Icon,
  };
});

import PodcastClipReviewScreen from "./PodcastClipReviewScreen";

describe("PodcastClipReviewScreen", () => {
  beforeEach(() => {
    reviewMocks.answer.mockReset();
    reviewMocks.createAudioPlayer.mockReset();
    reviewMocks.dismissTo.mockReset();
    Object.values(reviewMocks.player).forEach((mock) => mock.mockReset());
    reviewMocks.player.seekTo.mockResolvedValue(undefined);
    reviewMocks.player.addListener.mockImplementation((_event, listener) => {
      listener({ isLoaded: true, playing: false, error: null });
      return { remove: vi.fn() };
    });
    reviewMocks.createAudioPlayer.mockReturnValue(reviewMocks.player);
  });

  it("submits the assistance actually used on the first answer", async () => {
    renderWithProviders(<PodcastClipReviewScreen />);

    await waitFor(() => {
      expect(reviewMocks.createAudioPlayer).toHaveBeenCalled();
    });
    fireEvent.press(screen.getByLabelText("Replay Clip"));
    fireEvent.press(screen.getByLabelText("Playback speed 1×"));
    fireEvent.press(screen.getByLabelText("Show transcript"));
    fireEvent.press(screen.getByLabelText("Show context"));
    fireEvent.press(screen.getByText("Understood"));

    expect(reviewMocks.answer).toHaveBeenCalledWith("understood", {
      transcript: true,
      context: true,
      slow_playback: true,
      replay: true,
    });
  });
});
