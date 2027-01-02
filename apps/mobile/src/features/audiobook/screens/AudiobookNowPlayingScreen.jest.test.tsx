import React from "react";
import { StyleSheet } from "react-native";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native";
import type { AudiobookBook } from "@noquitlingo/api";
import type { NativeBottomSheetProps } from "../../../components/ui/NativeBottomSheet.types";
import { showNativeNotice } from "../../../components/ui/nativeNotice";

jest.mock("../../../components/ui/nativeNotice", () => ({
  ...jest.requireActual("../../../components/ui/nativeNotice"),
  showNativeNotice: jest.fn(),
}));

const mockRouter = {
  back: jest.fn(),
  canGoBack: jest.fn(() => true),
  replace: jest.fn(),
  push: jest.fn(),
};
const mockBook: AudiobookBook = {
  id: "book-1",
  title: "Listening Practice",
  source_kind: "rss",
  chapters: ["Chapter One", "Chapter Two", "Chapter Three"].map(
    (title, index) => ({
      track_id: `chapter-${index + 1}`,
      track_index: index,
      display_order: index,
      title,
      availability: "available",
      transcript_status: "missing",
      duration_seconds: 600,
      file_size_bytes: null,
      mime_type: "audio/mpeg",
      media_revision: null,
    }),
  ),
};
const mockGetActiveBook = jest.fn((): AudiobookBook | null => mockBook);
const mockChapterDownload = jest.fn();
const mockChapterCancel = jest.fn();
const mockDownloads = {
  supported: true,
  downloaded: new Set<string>(),
  active: new Map<string, { stage: string; progress?: number }>(),
  pending: new Set<string>(),
  failed: new Set<string>(),
  ready: true,
  readFailed: false,
};
const mockCheckpoint = jest.fn();
const mockPlayBook = jest.fn();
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
    BookOpen: Icon,
    BookOpenCheck: Icon,
    Check: Icon,
    Download: Icon,
    RefreshCw: Icon,
    ChevronDown: Icon,
    Gauge: () =>
      ReactRuntime.createElement("View", { testID: "playback-speed-gauge" }),
    Headphones: Icon,
    ListMusic: Icon,
    Minus: Icon,
    Pause: Icon,
    Play: Icon,
    Plus: Icon,
    SkipBack: Icon,
    SkipForward: Icon,
    Trash2: Icon,
    X: Icon,
  };
});

jest.mock(
  "react-native-safe-area-context",
  () => require("react-native-safe-area-context/jest/mock").default,
);

jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useFocusEffect: jest.fn(),
  useIsFocused: () => true,
  useLocalSearchParams: () => ({ bookId: "book-1" }),
  useRouter: () => mockRouter,
}));

jest.mock("../useAudiobookChapterDownloads", () => ({
  useAudiobookChapterDownloads: () => ({
    data: mockDownloads,
    actions: {
      download: mockChapterDownload,
      removeAll: jest.fn(),
      cancel: mockChapterCancel,
      retryRead: jest.fn(),
    },
  }),
}));

jest.mock("../useAudiobookPlayback", () => ({
  useAudiobookPlayback: () => mockPlayback,
  useAudiobookPlaybackValue: (
    select: (state: typeof mockPlayback) => unknown,
  ) => select(mockPlayback),
}));

jest.mock("../../../services/AudiobookPlaybackService", () => ({
  audiobookPlaybackService: {
    getActiveBook: () => mockGetActiveBook(),
    getSnapshot: () => mockPlayback,
    checkpoint: () => mockCheckpoint(),
    playBook: (...args: unknown[]) => mockPlayBook(...args),
    pause: (...args: unknown[]) => mockPause(...args),
    resume: (...args: unknown[]) => mockResume(...args),
    seek: (...args: unknown[]) => mockSeek(...args),
    setPlaybackRate: (...args: unknown[]) => mockSetPlaybackRate(...args),
  },
}));

jest.mock("../../../components/ui/NativeBottomSheet", () => {
  const ReactRuntime = jest.requireActual<typeof import("react")>("react");
  const ReactNative =
    jest.requireActual<typeof import("react-native")>("react-native");
  return {
    NativeBottomSheet: ({
      children,
      visible,
      ...props
    }: NativeBottomSheetProps) =>
      visible
        ? ReactRuntime.createElement(ReactNative.View, props, children)
        : null,
  };
});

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
    mockGetActiveBook.mockReturnValue(mockBook);
    mockDownloads.downloaded = new Set();
    mockDownloads.active = new Map();
    mockDownloads.pending = new Set();
    mockDownloads.failed = new Set();
    mockCheckpoint.mockResolvedValue(undefined);
    mockPause.mockResolvedValue(undefined);
    mockPlayBook.mockResolvedValue(undefined);
    mockBook.chapters.forEach((chapter) => {
      chapter.transcript_status = "missing";
      chapter.availability = "available";
    });
    mockPlayback.currentTrackId = "chapter-3";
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
    expect(screen.queryByText("Playing")).toBeNull();
    expect(
      screen.getByTestId("now-playing-cached-cover").props.accessibilityHint,
    ).toContain("/api/content/audiobook/books/book-1/cover");
    const rail = screen.getByTestId("normal-player-action-rail");
    expect(rail).toHaveProp("horizontal", true);
    for (const name of ["Playback speed 1×", "Chapters", "Transcript"]) {
      expect(within(rail).getByRole("button", { name })).toHaveStyle({
        minWidth: 92,
        height: 44,
      });
    }
  });

  it("explains the HTTPS requirement and resolves an explicit chapter selection afresh", async () => {
    mockPlayback.errorCode = "insecure_audio_source";
    mockPlayback.isAudioPlaying = false;
    mockPlayback.isAudioReady = false;
    render(<AudiobookNowPlayingScreen />);

    expect(showNativeNotice).toHaveBeenCalledWith(
      expect.objectContaining({
        message:
          "This audio uses insecure HTTP. Choose a chapter or audiobook that uses HTTPS.",
        tone: "warning",
      }),
    );
    expect(screen.getByText("HTTPS audio required")).toBeOnTheScreen();
    expect(screen.queryByLabelText("Try audio again")).toBeNull();
    expect(
      screen.getByRole("button", { name: "HTTPS audio required" }),
    ).toBeDisabled();
    fireEvent.press(screen.getByRole("button", { name: "Chapters" }));
    fireEvent.press(screen.getByRole("button", { name: /3 · Chapter Three/ }));
    await waitFor(() =>
      expect(mockPlayBook).toHaveBeenCalledWith(
        expect.objectContaining({ currentTrackId: "chapter-3" }),
      ),
    );
    expect(mockResume).not.toHaveBeenCalled();
  });

  it("keeps the Podcast gauge visible when audiobook speed controls expand", () => {
    render(<AudiobookNowPlayingScreen />);

    const rail = within(screen.getByTestId("normal-player-action-rail"));
    fireEvent.press(rail.getByRole("button", { name: /^Playback speed/ }));

    const expanded = within(
      rail.getByRole("button", { name: "Collapse playback speed controls" }),
    );
    expect(expanded.getByTestId("playback-speed-gauge")).toBeOnTheScreen();
    expect(expanded.getByText("1×")).toBeOnTheScreen();

    fireEvent.press(
      screen.getByRole("button", { name: "Increase playback speed" }),
    );
    expect(mockSetPlaybackRate).toHaveBeenCalledWith(1.1);
  });

  it("opens and dismisses the chapter list without leaving the player", () => {
    render(<AudiobookNowPlayingScreen />);

    fireEvent.press(screen.getByRole("button", { name: "Chapters" }));
    expect(screen.getByTestId("audiobook-player-chapters-sheet")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /3 · Chapter Three/ }),
    ).toBeSelected();
    expect(mockRouter.replace).not.toHaveBeenCalled();
    fireEvent.press(screen.getByRole("button", { name: "Close chapter list" }));
    expect(screen.queryByTestId("audiobook-player-chapters-sheet")).toBeNull();
    expect(mockPause).not.toHaveBeenCalled();
  });

  it("checkpoints and plays the selected chapter without navigating", async () => {
    render(<AudiobookNowPlayingScreen />);
    fireEvent.press(screen.getByRole("button", { name: "Chapters" }));
    fireEvent.press(screen.getByRole("button", { name: /1 · Chapter One/ }));
    await waitFor(() =>
      expect(mockPlayBook).toHaveBeenCalledWith({
        book: mockBook,
        currentTrackId: "chapter-1",
        playbackRate: 1,
        startPositionSeconds: 0,
      }),
    );
    expect(mockCheckpoint).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(
        screen.queryByTestId("audiobook-player-chapters-sheet"),
      ).toBeNull(),
    );
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it("does not restart the current chapter when selected", async () => {
    render(<AudiobookNowPlayingScreen />);
    fireEvent.press(screen.getByRole("button", { name: "Chapters" }));
    fireEvent.press(screen.getByRole("button", { name: /3 · Chapter Three/ }));
    await waitFor(() =>
      expect(
        screen.queryByTestId("audiobook-player-chapters-sheet"),
      ).toBeNull(),
    );
    expect(mockPlayBook).not.toHaveBeenCalled();
    expect(mockSeek).not.toHaveBeenCalled();
  });

  it("does not revive a retired book after checkpointing", async () => {
    mockCheckpoint.mockImplementation(async () => {
      mockGetActiveBook.mockReturnValue(null);
    });
    render(<AudiobookNowPlayingScreen />);
    fireEvent.press(screen.getByRole("button", { name: "Chapters" }));
    fireEvent.press(screen.getByRole("button", { name: /1 · Chapter One/ }));
    await waitFor(() => expect(mockCheckpoint).toHaveBeenCalledTimes(1));
    expect(mockPlayBook).not.toHaveBeenCalled();
  });

  it("downloads a chapter without selecting it or leaving the player", () => {
    render(<AudiobookNowPlayingScreen />);
    fireEvent.press(screen.getByRole("button", { name: "Chapters" }));
    fireEvent.press(
      screen.getByRole("button", { name: "Download Chapter One" }),
    );
    expect(mockChapterDownload).toHaveBeenCalledWith(mockBook.chapters[0]);
    expect(mockPlayBook).not.toHaveBeenCalled();
    expect(screen.getByTestId("audiobook-player-chapters-sheet")).toBeTruthy();
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it("shows completed downloads, cancellation and retry per chapter", () => {
    mockDownloads.downloaded.add("chapter-1");
    mockDownloads.active.set("chapter-2", {
      stage: "downloading",
      progress: 0.5,
    });
    mockDownloads.failed.add("chapter-3");
    render(<AudiobookNowPlayingScreen />);
    fireEvent.press(screen.getByRole("button", { name: "Chapters" }));
    expect(screen.queryByRole("button", { name: "Download book" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Remove downloads" }),
    ).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "Downloaded", disabled: true }),
    ).toBeDisabled();
    expect(screen.queryByText("Downloaded")).toBeNull();
    expect(screen.getByText("Downloading… 50%")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    expect(mockChapterCancel).toHaveBeenCalledWith(mockBook.chapters[1]);
    fireEvent.press(
      screen.getByRole("button", { name: "Retry download for Chapter Three" }),
    );
    expect(mockChapterDownload).toHaveBeenCalledWith(mockBook.chapters[2]);
  });

  it("replaces the retiring normal screen with Intensive after saving its cursor", async () => {
    mockBook.chapters[2].transcript_status = "ready";
    let finishPause!: () => void;
    mockPause.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishPause = resolve;
        }),
    );
    render(<AudiobookNowPlayingScreen />);
    const open = screen.getByRole("button", { name: "Transcript" });
    expect(open).toHaveTextContent("Transcript");
    fireEvent.press(open);
    fireEvent.press(open);
    expect(mockPause).toHaveBeenCalledTimes(1);
    expect(mockCheckpoint).not.toHaveBeenCalled();
    expect(mockRouter.replace).not.toHaveBeenCalled();
    await act(async () => finishPause());
    await waitFor(() =>
      expect(mockRouter.replace).toHaveBeenCalledWith({
        pathname: "/player/audiobook/book-1",
        params: { track: "2" },
      }),
    );
    expect(mockCheckpoint).toHaveBeenCalledTimes(1);
    expect(mockRouter.replace).toHaveBeenCalledTimes(1);
    expect(mockRouter.push).not.toHaveBeenCalled();
    expect(mockPlayBook).not.toHaveBeenCalled();
    expect(mockSeek).not.toHaveBeenCalled();
  });

  it.each(["missing", "generating", "failed"] as const)(
    "opens the existing transcript generation/retry surface for a %s transcript",
    async (status) => {
      mockBook.chapters[2].transcript_status = status;
      render(<AudiobookNowPlayingScreen />);
      fireEvent.press(screen.getByRole("button", { name: "Transcript" }));
      await waitFor(() =>
        expect(mockRouter.replace).toHaveBeenCalledWith({
          pathname: "/player/audiobook/book-1",
          params: { track: "2" },
        }),
      );
    },
  );

  it("does not open an unavailable chapter", () => {
    mockBook.chapters[2].availability = "removed";
    render(<AudiobookNowPlayingScreen />);
    expect(screen.queryByRole("button", { name: "Transcript" })).toBeNull();
  });

  it.each(["account", "chapter", "unmount"] as const)(
    "does not open a retired %s after checkpoint completion",
    async (retirement) => {
      mockBook.chapters[2].transcript_status = "ready";
      let finishCheckpoint!: () => void;
      mockCheckpoint.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            finishCheckpoint = resolve;
          }),
      );
      const view = render(<AudiobookNowPlayingScreen />);
      fireEvent.press(screen.getByRole("button", { name: "Transcript" }));
      await waitFor(() => expect(mockCheckpoint).toHaveBeenCalledTimes(1));
      if (retirement === "account") mockGetActiveBook.mockReturnValue(null);
      if (retirement === "chapter") mockPlayback.currentTrackId = "chapter-1";
      if (retirement === "unmount") view.unmount();
      await act(async () => finishCheckpoint());
      expect(mockPause).toHaveBeenCalledTimes(1);
      expect(mockRouter.replace).not.toHaveBeenCalled();
      expect(mockRouter.push).not.toHaveBeenCalled();
    },
  );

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
