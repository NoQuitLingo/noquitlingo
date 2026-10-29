import React from "react";
import { ActivityIndicator } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { useDownloadStore, usePodcastStore } from "@lumoralingo/store";

const mockRouter = {
  push: jest.fn(),
  prefetch: jest.fn(),
};
const mockSegments = ["podcast", "1"];
let pendingAnimationFrames: FrameRequestCallback[] = [];
let requestAnimationFrameSpy: jest.SpyInstance;

function flushNextAnimationFrame() {
  const callbacks = pendingAnimationFrames.splice(0);
  act(() => {
    callbacks.forEach((callback) => callback(0));
  });
}

jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 24, right: 0, bottom: 24, left: 0 }),
}));

jest.mock("react-native-reanimated", () => ({
  ...require("react-native-reanimated/mock"),
}));

jest.mock("expo-router", () => ({
  usePathname: () => "/podcast/1",
  useGlobalSearchParams: () => ({}),
  useRouter: () => mockRouter,
  useSegments: () => mockSegments,
}));

jest.mock("lucide-react-native", () => ({
  Music: "Music",
  Pause: "Pause",
  Play: "Play",
  ListMusic: "ListMusic",
  X: "X",
}));

jest.mock("../services/AudioService", () => ({
  audioService: {
    pause: jest.fn(),
    resume: jest.fn(),
    unload: jest.fn(),
  },
}));

jest.mock("../lib/persistenceScope", () => ({
  __esModule: true,
  getActiveMobilePersistenceScope: jest.fn(() =>
    Promise.resolve({
      accountId: "account-a",
      backendBaseUrl: "https://api-a.test",
      scopeId: "scope-a",
    }),
  ),
}));

import { audioService } from "../services/AudioService";
import { getActiveMobilePersistenceScope } from "../lib/persistenceScope";
import { colorTokensByTheme, rgbaToken } from "../styles/tokens";
import PlayerBar from "./PlayerBar";

const mockAudioService = jest.mocked(audioService);
const mockGetActiveMobilePersistenceScope = jest.mocked(
  getActiveMobilePersistenceScope,
);

describe("PlayerBar podcast loading state under Jest", () => {
  const originalRequestIdleCallback = global.requestIdleCallback;
  const originalCancelIdleCallback = global.cancelIdleCallback;
  beforeAll(() => {
    global.requestIdleCallback = jest.fn((callback) => {
      callback({ didTimeout: false, timeRemaining: () => 50 });
      return 1;
    });
    global.cancelIdleCallback = jest.fn();
  });
  afterAll(() => {
    global.requestIdleCallback = originalRequestIdleCallback;
    global.cancelIdleCallback = originalCancelIdleCallback;
  });

  beforeEach(() => {
    pendingAnimationFrames = [];
    requestAnimationFrameSpy = jest
      .spyOn(global, "requestAnimationFrame")
      .mockImplementation((callback) => {
        pendingAnimationFrames.push(callback);
        return pendingAnimationFrames.length;
      });

    act(() => {
      const store = usePodcastStore.getState();
      store.reset();
      store.setBuffering(false);
      store.setEpisode({
        id: 42,
        title: "Episode under test",
        audio_url: "https://example.com/audio.mp3",
        duration_seconds: 600,
      } as any);
      store.setIsPlaying(false);
      store.setBuffering(true);
      useDownloadStore.setState({ downloads: {}, activeDownloads: {} });
    });
    mockSegments.splice(0, mockSegments.length, "podcast", "1");
    mockRouter.push.mockClear();
    mockAudioService.pause.mockClear();
    mockAudioService.resume.mockClear();
    mockAudioService.unload.mockClear();
    mockGetActiveMobilePersistenceScope.mockClear();
  });

  afterEach(() => {
    while (pendingAnimationFrames.length > 0) {
      flushNextAnimationFrame();
    }
    requestAnimationFrameSpy.mockRestore();
  });

  it("shows loading instead of paused while the current episode is buffering", () => {
    const view = render(<PlayerBar />);

    expect(screen.getByText(/Loading/)).toBeTruthy();
    expect(
      screen.getByLabelText("Pause podcast").props.accessibilityState,
    ).toMatchObject({
      busy: true,
    });
    expect(view.UNSAFE_getByType(ActivityIndicator)).toBeTruthy();
  });

  it("mounts without an entrance animation, stays mounted on updates, and closes immediately", () => {
    render(<PlayerBar />);
    const bar = screen.getByTestId("mini-player");
    expect(bar.props.entering).toBeUndefined();
    expect(bar.props.exiting).toBeUndefined();
    act(() => {
      usePodcastStore.getState().setProgress(15_000, 600_000);
      usePodcastStore.getState().setIsPlaying(true);
    });
    expect(screen.getByTestId("mini-player")).toBe(bar);
    fireEvent.press(screen.getByLabelText("Close podcast mini player"));
    expect(screen.queryByTestId("mini-player")).toBeNull();
    expect(mockAudioService.unload).toHaveBeenCalledTimes(1);
  });

  it("pauses instead of resuming when tapped while buffering", () => {
    render(<PlayerBar />);

    fireEvent.press(screen.getByLabelText("Pause podcast"));

    expect(mockAudioService.pause).toHaveBeenCalledTimes(1);
    expect(mockAudioService.resume).not.toHaveBeenCalled();
  });

  it("shows a retry action after terminal playback failure", () => {
    act(() => {
      const store = usePodcastStore.getState();
      store.setBuffering(false);
      store.setPlaybackError({
        category: "network_timeout",
        recoverable: true,
        positionMillis: 37_500,
        mediaId: "42",
        errorCodeName: "ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT",
      });
    });

    render(<PlayerBar />);

    expect(screen.getByText(/Playback interrupted/)).toBeTruthy();
    fireEvent.press(screen.getByLabelText("Retry podcast"));
    expect(mockAudioService.resume).toHaveBeenCalledTimes(1);
    expect(mockAudioService.pause).not.toHaveBeenCalled();
  });

  it("does not offer retry for an unrecoverable decoder failure", () => {
    act(() => {
      const store = usePodcastStore.getState();
      store.setBuffering(false);
      store.setPlaybackError({
        category: "decoder",
        recoverable: false,
        positionMillis: 37_500,
        mediaId: "42",
      });
    });

    render(<PlayerBar />);

    expect(screen.getByText(/Playback unavailable/)).toBeTruthy();
    expect(screen.queryByLabelText("Retry podcast")).toBeNull();
    expect(mockAudioService.resume).not.toHaveBeenCalled();
  });

  it("shows a current-list button near playback controls", () => {
    render(<PlayerBar />);

    expect(screen.getByLabelText("Open current podcast list")).toBeTruthy();
  });

  it("clears the full tab bar including the system inset by 12 points", () => {
    mockSegments.splice(0, mockSegments.length, "(tabs)", "nav");
    render(<PlayerBar />);
    expect(screen.getByTestId("mini-player")).toHaveStyle({ bottom: 90 });
  });

  it("clears the system inset on routes without bottom tabs", () => {
    render(<PlayerBar />);
    expect(screen.getByTestId("mini-player")).toHaveStyle({ bottom: 48 });
  });

  it("uses a lighter translucent surface for the collapsed bar", () => {
    const view = render(<PlayerBar />);

    expect(JSON.stringify(view.toJSON())).toContain(
      rgbaToken(colorTokensByTheme.light.surface.cardRgb, 0.94),
    );
  });

  it("keeps the collapsed bar loading until playback timing is ready", () => {
    act(() => {
      const store = usePodcastStore.getState();
      store.setBuffering(false);
      store.setIsPlaying(false);
      store.setProgress(0, 1);
    });

    const view = render(<PlayerBar />);

    expect(screen.getByText(/Loading/)).toBeTruthy();
    expect(
      screen.getByLabelText("Resume podcast").props.accessibilityState,
    ).toMatchObject({
      busy: true,
    });
    expect(view.UNSAFE_getByType(ActivityIndicator)).toBeTruthy();
  });

  it("paints closed before resetting shared playback state", () => {
    render(<PlayerBar />);

    fireEvent.press(screen.getByLabelText("Close podcast mini player"));

    expect(screen.queryByLabelText("Close podcast mini player")).toBeNull();
    expect(mockAudioService.unload).toHaveBeenCalledTimes(1);
    expect(mockAudioService.pause).not.toHaveBeenCalled();
    expect(mockAudioService.resume).not.toHaveBeenCalled();
    expect(mockRouter.push).not.toHaveBeenCalled();
    expect(usePodcastStore.getState().currentEpisode?.id).toBe(42);

    flushNextAnimationFrame();
    expect(usePodcastStore.getState().currentEpisode?.id).toBe(42);

    flushNextAnimationFrame();
    expect(usePodcastStore.getState().currentEpisode).toBeNull();
  });

  it("preserves current cover art in downloaded episode metadata before closing", () => {
    act(() => {
      useDownloadStore.setState({
        activeDownloads: {},
        downloads: {
          "42": {
            episode: {
              id: 42,
              title: "Episode under test",
              audio_url: "https://example.com/audio.mp3",
              image_url: "",
            } as any,
            localPath: "file:///episode.mp3",
            size: 1024,
            downloadedAt: 1,
          },
        },
      });
      usePodcastStore.getState().setEpisode({
        id: 42,
        title: "Episode under test",
        audio_url: "https://example.com/audio.mp3",
        duration_seconds: 600,
        image_url: "https://example.com/cover.jpg",
      } as any);
    });

    render(<PlayerBar />);

    fireEvent.press(screen.getByLabelText("Close podcast mini player"));

    expect(useDownloadStore.getState().downloads["42"]?.episode.image_url).toBe(
      "https://example.com/cover.jpg",
    );
  });

  it("scopes cover preservation when duplicate episode ids exist", async () => {
    act(() => {
      useDownloadStore.setState({
        activeDownloads: {},
        downloads: {
          "scope-a:42": {
            episode: {
              id: 42,
              title: "Episode under test",
              audio_url: "https://example.com/audio.mp3",
              image_url: "",
            } as any,
            localPath: "file:///episode-a.mp3",
            size: 1024,
            downloadedAt: 1,
            scopeId: "scope-a",
          },
          "scope-b:42": {
            episode: {
              id: 42,
              title: "Episode under test",
              audio_url: "https://example.com/audio.mp3",
              image_url: "https://example.com/other-account.jpg",
            } as any,
            localPath: "file:///episode-b.mp3",
            size: 1024,
            downloadedAt: 1,
            scopeId: "scope-b",
          },
        },
      });
      usePodcastStore.getState().setEpisode({
        id: 42,
        title: "Episode under test",
        audio_url: "https://example.com/audio.mp3",
        duration_seconds: 600,
        image_url: "https://example.com/cover.jpg",
      } as any);
    });

    render(<PlayerBar />);

    await act(async () => {
      fireEvent.press(screen.getByLabelText("Close podcast mini player"));
      await Promise.resolve();
      await Promise.resolve();
    });

    const downloads = useDownloadStore.getState().downloads;
    expect(downloads["scope-a:42"]?.episode.image_url).toBe(
      "https://example.com/cover.jpg",
    );
    expect(downloads["scope-b:42"]?.episode.image_url).toBe(
      "https://example.com/other-account.jpg",
    );
  });
});
