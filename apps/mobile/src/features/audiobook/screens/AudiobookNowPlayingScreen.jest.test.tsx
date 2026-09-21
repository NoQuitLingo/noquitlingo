import React from "react";
import { StyleSheet } from "react-native";
import { fireEvent, render, screen } from "@testing-library/react-native";

const mockRouter = {
  back: jest.fn(),
  canGoBack: jest.fn(() => true),
  replace: jest.fn(),
};
const mockPause = jest.fn();
const mockResume = jest.fn();
const mockSeek = jest.fn();
const mockSetPlaybackRate = jest.fn();
const mockPlayback = {
  activeBookId: "book-1",
  artworkUrl:
    "https://api.example.test/api/content/audiobook/books/book-1/cover",
  audioDurationMillis: 600_000,
  audioPositionMillis: 90_000,
  bookTitle: "Listening Practice",
  currentTrackId: "chapter-3",
  currentTrackIndex: 2,
  currentTrackTitle: "Chapter Three",
  errorCode: null as string | null,
  isAudioBuffering: false,
  isAudioPlaying: true,
  isAudioReady: true,
  isNativeQueue: false,
  playbackRate: 1,
};

jest.mock("lucide-react-native", () => {
  const ReactRuntime = jest.requireActual<typeof import("react")>("react");
  const Icon = (props: Record<string, unknown>) =>
    ReactRuntime.createElement("Icon", props);
  return {
    ChevronDown: Icon,
    Gauge: Icon,
    Headphones: Icon,
    ListMusic: Icon,
    Minus: Icon,
    Pause: Icon,
    Play: Icon,
    Plus: Icon,
    SkipBack: Icon,
    SkipForward: Icon,
  };
});

jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useLocalSearchParams: () => ({ bookId: "book-1" }),
  useRouter: () => mockRouter,
}));

jest.mock("../useAudiobookPlayback", () => ({
  useAudiobookPlayback: () => mockPlayback,
}));

jest.mock("../../../services/AudiobookPlaybackService", () => ({
  audiobookPlaybackService: {
    pause: (...args: unknown[]) => mockPause(...args),
    resume: (...args: unknown[]) => mockResume(...args),
    seek: (...args: unknown[]) => mockSeek(...args),
    setPlaybackRate: (...args: unknown[]) => mockSetPlaybackRate(...args),
  },
}));

jest.mock("../../../components/CachedCoverImage", () => {
  const ReactRuntime = jest.requireActual<typeof import("react")>("react");
  const ReactNative =
    jest.requireActual<typeof import("react-native")>("react-native");
  return {
    CachedCoverImage: ({ source }: { source: { uri?: string } }) =>
      ReactRuntime.createElement(ReactNative.View, {
        testID: "now-playing-cached-cover",
        accessibilityHint: source.uri,
      }),
  };
});

import AudiobookNowPlayingScreen from "./AudiobookNowPlayingScreen";

describe("AudiobookNowPlayingScreen", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRouter.canGoBack.mockReturnValue(true);
    mockPlayback.activeBookId = "book-1";
    mockPlayback.errorCode = null;
    mockPlayback.isAudioBuffering = false;
    mockPlayback.isAudioPlaying = true;
    mockPlayback.isAudioReady = true;
    mockPlayback.playbackRate = 1;
  });

  it("uses the Podcast-derived normal listening surface with a cached cover", () => {
    render(<AudiobookNowPlayingScreen />);

    expect(screen.getByTestId("normal-player-body")).toBeTruthy();
    const artworkStyle = StyleSheet.flatten(
      screen.getByTestId("normal-player-artwork").props.style,
    );
    expect(artworkStyle.width / artworkStyle.height).toBeCloseTo(2 / 3);
    expect(screen.getByText("Chapter Three")).toBeTruthy();
    expect(screen.getByText("Listening Practice")).toBeTruthy();
    expect(
      screen.getByTestId("now-playing-cached-cover").props.accessibilityHint,
    ).toContain("/api/content/audiobook/books/book-1/cover");
    expect(
      screen.getByRole("button", { name: /^Playback speed/ }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Chapters" })).toBeTruthy();
  });

  it("opens Chapters on Book Details without leaving a player loop", () => {
    render(<AudiobookNowPlayingScreen />);

    fireEvent.press(screen.getByRole("button", { name: "Chapters" }));
    expect(mockRouter.replace).toHaveBeenCalledWith(
      "/audiobook/book-1?track=2&chapters=1",
    );
  });

  it("controls the app-lived audiobook owner", () => {
    render(<AudiobookNowPlayingScreen />);

    fireEvent.press(screen.getByRole("button", { name: "Pause audiobook" }));
    expect(mockPause).toHaveBeenCalledTimes(1);
    expect(mockResume).not.toHaveBeenCalled();

    fireEvent.press(
      screen.getByRole("button", { name: "Skip forward 15 seconds" }),
    );
    expect(mockSeek).toHaveBeenCalledWith(105);
  });

  it("collapses through route history", () => {
    render(<AudiobookNowPlayingScreen />);

    fireEvent.press(screen.getByRole("button", { name: "Back" }));
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });
});
