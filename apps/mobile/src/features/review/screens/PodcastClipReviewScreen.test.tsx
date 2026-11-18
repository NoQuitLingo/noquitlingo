import React from "react";
import {
  act,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react-native/pure";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "../../../test/renderWithProviders";

const reviewMocks = vi.hoisted(() => ({
  epoch: 0,
  error: null as unknown,
  answer: vi.fn(),
  haptic: vi.fn(),
  load: vi.fn(),
  audio: vi.fn(),
  releaseAudio: vi.fn(),
  getAccessToken: vi.fn(),
  clip: {
    id: 3,
    asset_id: 3,
    asset_sha256: "a".repeat(64),
    title: "A useful episode",
    source_title: "Useful show",
    asset_url: "/api/podcast-review/assets/3",
    transcript: "A phrase worth hearing again.",
    previous_context: "Before the phrase.",
    next_context: "After the phrase.",
  },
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

vi.mock("@lumoralingo/api", async (original) => {
  const access = { audio: reviewMocks.audio };
  return {
    ...(await original<typeof import("@lumoralingo/api")>()),
    getLocalPodcastClipAccess: () => access,
    authService: {
      getAccessToken: reviewMocks.getAccessToken,
      getBaseUrl: vi.fn(() => "https://api.example.com"),
      captureRuntimeGuard: () => {
        const epoch = reviewMocks.epoch;
        return () => epoch === reviewMocks.epoch;
      },
      captureLocalAdmissionGuard: () => {
        const epoch = reviewMocks.epoch;
        return () => epoch === reviewMocks.epoch;
      },
    },
  };
});

vi.mock("@lumoralingo/shared", async (original) => ({
  ...(await original<typeof import("@lumoralingo/shared")>()),
  usePodcastReview: () => ({
    data: {
      currentItem: {
        id: 7,
        clip: { ...reviewMocks.clip },
      },
      session: {
        id: "local:session",
        current_position: 0,
        total_count: 1,
        status: "active",
      },
      loading: false,
      error: reviewMocks.error,
      completed: false,
      submitting: false,
    },
    actions: { answer: reviewMocks.answer, load: reviewMocks.load },
  }),
}));

vi.mock("../../../lib/mobileHaptics", () => ({
  playMobileHaptic: reviewMocks.haptic,
}));

vi.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ queue: "new" }),
  useRoute: () => ({ params: {} }),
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
    reviewMocks.epoch = 0;
    reviewMocks.error = null;
    reviewMocks.clip.asset_id = 3;
    reviewMocks.answer.mockReset().mockResolvedValue(null);
    reviewMocks.haptic.mockReset();
    reviewMocks.load.mockReset();
    reviewMocks.getAccessToken.mockReset();
    reviewMocks.releaseAudio.mockReset();
    reviewMocks.audio.mockReset().mockResolvedValue({
      uri: "file:///retained-clip.m4a",
      release: reviewMocks.releaseAudio,
    });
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

  it("plays the retained file without requesting a token and releases it on unmount", async () => {
    const view = renderWithProviders(<PodcastClipReviewScreen />);
    await waitFor(() =>
      expect(reviewMocks.createAudioPlayer).toHaveBeenCalledWith(
        { uri: "file:///retained-clip.m4a" },
        expect.any(Object),
      ),
    );
    expect(reviewMocks.getAccessToken).not.toHaveBeenCalled();
    view.unmount();
    expect(reviewMocks.player.remove).toHaveBeenCalled();
    expect(reviewMocks.releaseAudio).toHaveBeenCalledOnce();
  });

  it("retries a rejected retained asset without falling back to a raw URL", async () => {
    reviewMocks.audio.mockRejectedValueOnce(new Error("invalid-data"));
    renderWithProviders(<PodcastClipReviewScreen />);
    await waitFor(() => expect(screen.getByText(/^try again$/i)).toBeTruthy());
    expect(reviewMocks.createAudioPlayer).not.toHaveBeenCalled();
    expect(reviewMocks.getAccessToken).not.toHaveBeenCalled();
    fireEvent.press(screen.getByText(/^try again$/i));
    await waitFor(() =>
      expect(reviewMocks.createAudioPlayer).toHaveBeenCalledWith(
        { uri: "file:///retained-clip.m4a" },
        expect.any(Object),
      ),
    );
  });

  it("keeps playback across equivalent projection objects and removes even if pause fails", async () => {
    const view = renderWithProviders(<PodcastClipReviewScreen />);
    await waitFor(() =>
      expect(reviewMocks.createAudioPlayer).toHaveBeenCalledOnce(),
    );
    view.rerender(<PodcastClipReviewScreen />);
    await act(async () => undefined);
    expect(reviewMocks.audio).toHaveBeenCalledOnce();
    expect(reviewMocks.releaseAudio).not.toHaveBeenCalled();
    reviewMocks.player.pause.mockImplementation(() => {
      throw new Error("native player stopped");
    });
    view.unmount();
    expect(reviewMocks.player.remove).toHaveBeenCalledOnce();
    expect(reviewMocks.releaseAudio).toHaveBeenCalledOnce();
    expect(reviewMocks.player.remove.mock.invocationCallOrder[0]).toBeLessThan(
      reviewMocks.releaseAudio.mock.invocationCallOrder[0],
    );
  });

  it("releases a late lease without removing the next item's player", async () => {
    let resolve!: (value: { uri: string; release(): void }) => void;
    const lateRelease = vi.fn();
    reviewMocks.audio.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const view = renderWithProviders(<PodcastClipReviewScreen />);
    await waitFor(() => expect(reviewMocks.audio).toHaveBeenCalledOnce());
    reviewMocks.clip.asset_id = 5;
    view.rerender(<PodcastClipReviewScreen />);
    await waitFor(() =>
      expect(reviewMocks.createAudioPlayer).toHaveBeenCalledOnce(),
    );
    await act(async () => {
      resolve({ uri: "file:///old-clip.m4a", release: lateRelease });
    });
    expect(lateRelease).toHaveBeenCalledOnce();
    expect(reviewMocks.player.remove).not.toHaveBeenCalled();
    expect(reviewMocks.releaseAudio).not.toHaveBeenCalled();
  });

  it("releases retained audio if native player construction fails", async () => {
    reviewMocks.createAudioPlayer.mockImplementationOnce(() => {
      throw new Error("native unavailable");
    });
    renderWithProviders(<PodcastClipReviewScreen />);
    await waitFor(() =>
      expect(reviewMocks.releaseAudio).toHaveBeenCalledOnce(),
    );
    expect(screen.getByText(/^try again$/i)).toBeTruthy();
    expect(reviewMocks.getAccessToken).not.toHaveBeenCalled();
  });

  it("withdraws errored sessions and explicitly revalidates on Retry", async () => {
    const view = renderWithProviders(<PodcastClipReviewScreen />);
    await waitFor(() =>
      expect(reviewMocks.createAudioPlayer).toHaveBeenCalledOnce(),
    );
    reviewMocks.error = new Error("restricted");
    view.rerender(<PodcastClipReviewScreen />);
    await waitFor(() =>
      expect(reviewMocks.releaseAudio).toHaveBeenCalledOnce(),
    );
    fireEvent.press(screen.getByText(/^try again$/i));
    expect(reviewMocks.load).toHaveBeenCalledWith(true);
  });

  it.each(["understood", "still_unclear"] as const)(
    "acknowledges accepted %s answers neutrally",
    async (outcome) => {
      reviewMocks.answer.mockResolvedValue({ session: { status: "active" } });
      renderWithProviders(<PodcastClipReviewScreen />);
      await waitFor(() =>
        expect(reviewMocks.createAudioPlayer).toHaveBeenCalled(),
      );
      expect(reviewMocks.haptic).not.toHaveBeenCalled();
      fireEvent.press(
        screen.getByText(
          outcome === "understood" ? "Understood" : "Still unclear",
        ),
      );
      await waitFor(() =>
        expect(reviewMocks.haptic).toHaveBeenCalledWith(
          "confirm",
          expect.any(Function),
        ),
      );
    },
  );

  it("does not announce a failed answer and uses one success cue for completion", async () => {
    renderWithProviders(<PodcastClipReviewScreen />);
    await waitFor(() =>
      expect(reviewMocks.createAudioPlayer).toHaveBeenCalled(),
    );
    await act(async () => fireEvent.press(screen.getByText("Understood")));
    expect(reviewMocks.haptic).not.toHaveBeenCalled();
    reviewMocks.answer.mockResolvedValue({ session: { status: "completed" } });
    fireEvent.press(screen.getByText("Understood"));
    await waitFor(() =>
      expect(reviewMocks.haptic).toHaveBeenCalledExactlyOnceWith(
        "complete",
        expect.any(Function),
      ),
    );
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
