import React from "react";
import { ActivityIndicator, Platform, StyleSheet } from "react-native";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react-native";
import { useDownloadStore, usePodcastStore } from "@noquitlingo/store";
import { ListMusic, X } from "lucide-react-native";

const mockRouter = {
  push: jest.fn(),
  prefetch: jest.fn(),
};
const mockSegments = ["podcast", "1"];
let mockPathname = "/podcast/1";
let pendingAnimationFrames: FrameRequestCallback[] = [];
let requestAnimationFrameSpy: jest.SpyInstance;

function flushNextAnimationFrame() {
  const callbacks = pendingAnimationFrames.splice(0);
  act(() => {
    callbacks.forEach((callback) => callback(0));
  });
}

jest.mock("react-native-safe-area-context", () => ({
  ...jest.requireActual("react-native-safe-area-context"),
  useSafeAreaInsets: () => ({ top: 24, right: 0, bottom: 24, left: 0 }),
}));

jest.mock("react-native-reanimated", () => {
  const { useRef } = require("react");
  const mock = require("react-native-reanimated/mock");
  return {
    ...mock,
    useSharedValue: (value: unknown) =>
      useRef(mock.useSharedValue(value)).current,
    useReducedMotion: () => false,
    useAnimatedReaction: jest.fn(),
    withSpring: jest.fn(mock.withSpring),
    withTiming: jest.fn(mock.withTiming),
  };
});

// Native paint is checked on-device; this suite owns playback and hit behavior.
jest.mock("@shopify/react-native-skia", () => ({
  ImageFormat: { PNG: 0 },
  makeImageFromView: jest.fn().mockResolvedValue(null),
}));
jest.mock("../navigation/FloatingBarMaterial", () => ({
  FloatingBarMaterial: jest.requireActual("react-native").View,
}));
jest.mock("./ui/MiniPlayerBloomBackdrop", () => ({
  MiniPlayerBloomBackdrop: () => null,
}));
jest.mock("./ui/MiniPlayerEdgeEffects", () => ({
  MiniPlayerEdgeConnection: () => null,
  MiniPlayerEdgeRipple: () => null,
}));

jest.mock("expo-router", () => ({
  usePathname: () => mockPathname,
  useGlobalSearchParams: () => ({}),
  useRouter: () => mockRouter,
  useSegments: () => mockSegments,
}));

jest.mock("lucide-react-native", () => ({
  Music: "Music",
  Pause: "Pause",
  Play: "Play",
  RotateCcw: "RotateCcw",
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
import { mobileStorage } from "../lib/mmkvStorage";
import { getActiveMobilePersistenceScope } from "../lib/persistenceScope";
import PlayerBar from "./PlayerBar";
import { PlayerBarView } from "./PlayerBarView";
import { MiniPlayerProgressRing } from "./ui/MiniPlayerProgressRing";
import {
  useMiniPlayerMotion,
  type PlayerBarHandoff,
} from "./ui/useMiniPlayerMotion";
import * as coverTransition from "../features/player/PlayerCoverTransition";
import type { MiniPlayerDockPose } from "./ui/miniPlayerDockGeometry";
import {
  useAnimatedReaction,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { audiobookPlaybackService } from "../services/AudiobookPlaybackService";
import { mobileAudioOwnership } from "../services/MobileAudioOwnership";
import { getMobileTheme } from "../theme/mobileTheme";
import { MobileThemeContext } from "../theme/mobileThemeContext";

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
    mobileStorage.removeItem("mini-player-swipe-hint-used");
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
    mockPathname = "/podcast/1";
    mockSegments.splice(0, mockSegments.length, "podcast", "1");
    mockRouter.push.mockClear();
    mockRouter.prefetch.mockClear();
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

  it.each(["android", "ios"] as const)(
    "defers %s preloading until the cover lands and retires delayed requests on unmount",
    (platform) => {
      const platformOverride = jest.replaceProperty(Platform, "OS", platform);
      const handoff = {
        active: { value: true },
        destination: { value: "mini" },
        progress: { value: 0 },
      } as PlayerBarHandoff;
      const transitionSpy = jest
        .spyOn(coverTransition, "usePlayerCoverTransition")
        .mockReturnValue({
          mediaKey: "podcast:42",
          scopeKey: null,
          handoff,
          registerTarget: () => () => {},
          registerFullTarget: () => () => {},
          updateSurface: jest.fn(),
          removeSurface: jest.fn(),
          refreshMiniTarget: jest.fn(),
          returnToMiniPlayer: jest.fn(),
          openFullPlayer: jest.fn(),
        });
      let idle: Parameters<typeof requestIdleCallback>[0] | undefined;
      const idleSpy = jest
        .spyOn(global, "requestIdleCallback")
        .mockImplementation((callback) => {
          idle = callback;
          return 1;
        });
      const reactions = jest.mocked(useAnimatedReaction);
      reactions.mockClear();
      try {
        const view = render(<PlayerBar />);
        expect(idle).toBeUndefined();
        const resume = reactions.mock.calls.find(
          ([prepare]) => prepare() === true,
        )![1];
        const land = () => {
          handoff.active.value = false;
          act(() => resume(false, true));
        };
        land();
        // A new flight may begin before the queued idle callback actually runs.
        handoff.active.value = true;
        act(() => idle!({ didTimeout: false, timeRemaining: () => 50 }));
        expect(mockRouter.prefetch).not.toHaveBeenCalled();
        land();
        act(() => idle!({ didTimeout: false, timeRemaining: () => 50 }));
        expect(mockRouter.prefetch).toHaveBeenCalledTimes(1);
        view.unmount();
        idleSpy.mockClear();
        act(() => resume(false, true));
        expect(idleSpy).not.toHaveBeenCalled();
      } finally {
        idleSpy.mockRestore();
        transitionSpy.mockRestore();
        platformOverride.restore();
      }
    },
  );

  it("registers the expanded cover\u0027s actual corner ratio for the shared flight", () => {
    const registerTarget = jest.fn(() => () => {});
    const transitionSpy = jest
      .spyOn(coverTransition, "usePlayerCoverTransition")
      .mockReturnValue({
        mediaKey: "podcast:42",
        scopeKey: null,
        handoff: {
          active: { value: false },
          destination: { value: "mini" },
          progress: { value: 1 },
        } as PlayerBarHandoff,
        registerTarget,
        registerFullTarget: () => () => {},
        updateSurface: jest.fn(),
        removeSurface: jest.fn(),
        refreshMiniTarget: jest.fn(),
        returnToMiniPlayer: jest.fn(),
        openFullPlayer: jest.fn(),
      });
    try {
      render(<PlayerBar />);
      expect(registerTarget).toHaveBeenLastCalledWith(
        expect.objectContaining({
          mediaKey: "podcast:42",
          circular: false,
          cornerRadiusRatio: 15 / 56,
        }),
      );
    } finally {
      transitionSpy.mockRestore();
    }
  });

  it("keeps the swipe hint until the first fold and remembers it across remounts", () => {
    let view = render(<PlayerBar />);
    const hint = () =>
      screen.queryByTestId("mini-player-swipe-hint", {
        includeHiddenElements: true,
      });
    expect(hint()).toBeTruthy();
    expect(screen.queryByText("Swipe right to collapse")).toBeNull();

    // Merely seeing the hint must not count as learning the gesture.
    view.unmount();
    view = render(<PlayerBar />);
    expect(hint()).toBeTruthy();

    // The motion owner reports a fold only when it has finished settling.
    fireEvent(view.UNSAFE_getByType(PlayerBarView), "collapsedChange", true);
    expect(hint()).toBeNull();
    fireEvent(view.UNSAFE_getByType(PlayerBarView), "collapsedChange", false);
    expect(hint()).toBeNull();

    view.unmount();
    render(<PlayerBar />);
    expect(hint()).toBeNull();
  });

  it.each([{ hidden: true }, { collapsed: true }])(
    "hides the swipe hint when the bar is unavailable: %j",
    (state) => {
      render(
        <PlayerBarView
          title="Episode under test"
          isPlaying={false}
          isLoading={false}
          shouldPauseOnToggle={false}
          showSwipeHint
          onPress={jest.fn()}
          onTogglePlay={jest.fn()}
          onClose={jest.fn()}
          {...state}
        />,
      );
      expect(
        screen.queryByTestId("mini-player-swipe-hint", {
          includeHiddenElements: true,
        }),
      ).toBeNull();
    },
  );

  it("defers the hidden mini-player during first startup but retains it through later rebuffering", () => {
    mockPathname = "/podcast/player";
    render(<PlayerBar />);
    const mini = () =>
      screen.queryByTestId("mini-player", { includeHiddenElements: true });
    expect(mini()).toBeNull();

    act(() => {
      usePodcastStore.getState().setIsPlaying(true);
      usePodcastStore.getState().setBuffering(false);
    });
    const mounted = mini();
    expect(mounted).not.toBeNull();
    act(() => {
      usePodcastStore.getState().setIsPlaying(false);
      usePodcastStore.getState().setBuffering(true);
    });
    expect(mini() === mounted).toBe(true);
  });

  it("shows loading controls if the player is collapsed before first audio", () => {
    mockPathname = "/podcast/player";
    const view = render(<PlayerBar />);
    expect(
      screen.queryByTestId("mini-player", { includeHiddenElements: true }),
    ).toBeNull();

    mockPathname = "/podcast/1";
    view.rerender(<PlayerBar />);
    const mounted = screen.getByTestId("mini-player");
    expect(
      screen.getByLabelText("Pause podcast").props.accessibilityState.busy,
    ).toBe(true);
    fireEvent.press(screen.getByLabelText("Pause podcast"));
    expect(mockAudioService.pause).toHaveBeenCalledTimes(1);

    mockPathname = "/podcast/player";
    view.rerender(<PlayerBar />);
    expect(
      screen.getByTestId("mini-player", { includeHiddenElements: true }) ===
        mounted,
    ).toBe(true);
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

  it("updates the dial from native timing, including rewinds and episode changes", () => {
    act(() => usePodcastStore.getState().setProgress(30_000, 120_000));
    render(<PlayerBar />);
    const arc = () =>
      screen.getByTestId("mini-player-progress-arc", {
        includeHiddenElements: true,
      });
    // Native duration is 120 seconds, not the episode metadata's 600 seconds.
    expect(arc().props.strokeDashoffset).toBeCloseTo(2 * Math.PI * 20 * 0.75);
    act(() => usePodcastStore.getState().setProgress(12_000, 120_000));
    expect(arc().props.strokeDashoffset).toBeCloseTo(2 * Math.PI * 20 * 0.9);
    act(() =>
      usePodcastStore.getState().setEpisodeProgress(
        {
          id: 43,
          title: "Next episode",
          audio_url: "https://example.com/next.mp3",
        } as any,
        0,
        300_000,
      ),
    );
    expect(arc().props.opacity).toBe(0);
  });

  function withAudiobookBar(errorCode: string | null, check: () => void) {
    const snapshot = {
      ...audiobookPlaybackService.getSnapshot(),
      activeBookId: "book-a",
      currentTrackId: "track-a",
      currentTrackTitle: "Chapter one",
      errorCode,
      audioPositionMillis: 75_000,
      audioDurationMillis: 100_000,
    };
    const snapshotSpy = jest
      .spyOn(audiobookPlaybackService, "getSnapshot")
      .mockReturnValue(snapshot);
    const ownerSpy = jest
      .spyOn(mobileAudioOwnership, "getSnapshot")
      .mockReturnValue({
        kind: "audiobook-normal",
        ownerId: "audiobook-normal",
        generation: 1,
      });
    const book = jest
      .spyOn(audiobookPlaybackService, "getActiveBook")
      .mockReturnValue({
        id: "book-a",
        title: "Book",
        chapters: [],
        source_kind: "rss",
      });
    try {
      render(<PlayerBar />);
      check();
    } finally {
      book.mockRestore();
      ownerSpy.mockRestore();
      snapshotSpy.mockRestore();
    }
  }

  it("uses audiobook track timing rather than podcast timing", () => {
    withAudiobookBar(null, () => {
      expect(screen.getByLabelText("Chapters")).toBeOnTheScreen();
      expect(
        screen.getByTestId("mini-player-background", {
          includeHiddenElements: true,
        }),
      ).toBeOnTheScreen();
      expect(
        screen.getByTestId("mini-player-progress-arc", {
          includeHiddenElements: true,
        }).props.strokeDashoffset,
      ).toBeCloseTo(2 * Math.PI * 20 * 0.25);
    });
  });

  it("shows the HTTPS requirement instead of retrying a blocked audiobook", () => {
    withAudiobookBar("insecure_audio_source", () => {
      expect(screen.getByText(/HTTPS audio required/)).toBeOnTheScreen();
      expect(screen.queryByLabelText("Try audio again")).toBeNull();
    });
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

  it.each(["light", "dark"] as const)(
    "uses the Android navigation icon foreground for both mini-player actions in %s mode",
    (themeId) => {
      const platform = jest.replaceProperty(Platform, "OS", "android");
      const theme = getMobileTheme(themeId);
      try {
        render(
          <MobileThemeContext.Provider value={theme}>
            <PlayerBar />
          </MobileThemeContext.Provider>,
        );
        const list = screen.getByRole("button", {
          name: "Open current podcast list",
        });
        const close = screen.getByRole("button", {
          name: "Close podcast mini player",
        });
        expect(within(list).UNSAFE_getByType(ListMusic)).toHaveProp(
          "color",
          theme.colors.text.primary,
        );
        expect(within(close).UNSAFE_getByType(X)).toHaveProp(
          "color",
          theme.colors.text.primary,
        );
      } finally {
        platform.restore();
      }
    },
  );

  it("clears the full tab bar including the system inset by 12 points", () => {
    mockSegments.splice(0, mockSegments.length, "(tabs)", "nav");
    render(<PlayerBar />);
    // 24-point safe area + 62-point tab bar + 12-point clearance.
    expect(screen.getByTestId("mini-player")).toHaveStyle({ bottom: 98 });
  });

  it("clears the system inset on routes without bottom tabs", () => {
    render(<PlayerBar />);
    expect(screen.getByTestId("mini-player")).toHaveStyle({ bottom: 48 });
  });

  it("keeps the scroll route while folded but releases it on the full player", () => {
    act(() => usePodcastStore.getState().setBuffering(false));
    const view = render(<PlayerBar />);
    const route = mockPathname;
    const materialRoute = () =>
      screen.getByTestId("mini-player-background", {
        includeHiddenElements: true,
      }).props.scrollEdgeRoute;
    const setFolded = (folded: boolean) =>
      fireEvent(
        view.UNSAFE_getByType(PlayerBarView),
        "collapsedChange",
        folded,
      );

    setFolded(true);
    expect(materialRoute()).toBe(route);
    setFolded(false);
    expect(materialRoute()).toBe(route);
    mockPathname = "/podcast/player";
    view.rerender(<PlayerBar />);
    expect(materialRoute()).toBeNull();
  });

  it("shows the decorative navigation material even before artwork is available", () => {
    render(<PlayerBar />);

    expect(
      screen.getByTestId("mini-player-background", {
        includeHiddenElements: true,
      }),
    ).toBeOnTheScreen();
    expect(screen.queryByTestId("mini-player-background")).toBeNull();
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

describe("mini-player edge impact", () => {
  it("starts one ripple at contact even after motion has finished, and rearms only after a real pull", () => {
    const reactions = jest.mocked(useAnimatedReaction);
    const timing = jest.mocked(withTiming);
    reactions.mockClear();
    timing.mockClear();
    // The hook is not moving. This models a reaction observing the final
    // contact pose after the spring's completion callback cleared that flag.
    renderHook(() => useMiniPlayerMotion({}));
    const entry = reactions.mock.calls.find(([prepare]) => {
      const value = prepare();
      return (
        value !== null && typeof value === "object" && "atScreenEdge" in value
      );
    });
    if (!entry) throw new Error("Missing edge-contact reaction");
    const react = entry[1] as (
      pose: MiniPlayerDockPose,
      previous: MiniPlayerDockPose | null,
    ) => void;
    const beforeContact: MiniPlayerDockPose = {
      ...(entry[0]() as MiniPlayerDockPose),
      atScreenEdge: true,
      width: 360,
      height: 58,
      x: 331,
      size: 56,
    };
    // Independent geometry: 332 + half of a 56pt cover touches a 360pt wall.
    const contact = { ...beforeContact, x: 332 };
    react(contact, beforeContact);
    expect(timing).toHaveBeenCalledTimes(1);
    expect(timing).toHaveBeenLastCalledWith(
      820,
      expect.objectContaining({ duration: 820 }),
    );

    react(contact, beforeContact);
    const shortTug = { ...contact, x: 329 };
    react(shortTug, contact);
    react(contact, shortTug);
    expect(timing).toHaveBeenCalledTimes(1);

    const pulledAway = { ...contact, x: 290 };
    react(pulledAway, contact);
    react(contact, pulledAway);
    expect(timing).toHaveBeenCalledTimes(2);
  });
});

describe("folded progress dial", () => {
  it.each([
    { platform: "android" as const, padding: 32, inset: -33 },
    { platform: "ios" as const, padding: 0, inset: -1 },
  ])(
    "keeps the bar in place while sizing the edge touch area on $platform",
    ({ platform, padding, inset }) => {
      const platformOverride = jest.replaceProperty(Platform, "OS", platform);
      try {
        render(
          <PlayerBarView
            title="Episode under test"
            collapsed
            isPlaying={false}
            isLoading={false}
            shouldPauseOnToggle={false}
            onPress={jest.fn()}
            onTogglePlay={jest.fn()}
            onClose={jest.fn()}
          />,
        );
        const bar = StyleSheet.flatten(
          screen.getByTestId("mini-player").props.style,
        );
        const target = StyleSheet.flatten(
          screen.getByTestId("mini-player-docked-control").props.style,
        );
        expect(bar.paddingVertical ?? 0).toBe(padding);
        expect(bar.marginBottom ?? 0).toBe(padding ? -padding : 0);
        expect(target).toMatchObject({ top: inset, bottom: inset });
        // Only the transformed surface owns input. Exclude the retained,
        // counter-translated clip so blank space beside the dock hits the page.
        expect(screen.getByTestId("mini-player-surface")).toHaveProp(
          "pointerEvents",
          "auto",
        );
        expect(screen.getByTestId("mini-player-expanded-content")).toHaveProp(
          "pointerEvents",
          "none",
        );
      } finally {
        platformOverride.restore();
      }
    },
  );

  it("keeps the moving surface hittable while its press controls are disabled", () => {
    // Hold the release spring before settlement: the bar can already be on
    // the left while React still acknowledges its previous folded mode.
    jest.mocked(withSpring).mockImplementationOnce((target) => target);
    render(
      <PlayerBarView
        title="Episode under test"
        collapsed
        isPlaying={false}
        isLoading={false}
        shouldPauseOnToggle={false}
        onPress={jest.fn()}
        onTogglePlay={jest.fn()}
        onClose={jest.fn()}
      />,
    );
    fireEvent.press(screen.getByRole("button", { expanded: false }));
    expect(screen.getByTestId("mini-player-docked-control")).toHaveProp(
      "pointerEvents",
      "none",
    );
    expect(screen.getByTestId("mini-player-expanded-content")).toHaveProp(
      "pointerEvents",
      "none",
    );
    expect(screen.getByTestId("mini-player-surface")).toHaveProp(
      "pointerEvents",
      "auto",
    );
  });

  it("expands on tap without changing playback and restores the expanded controls", () => {
    const onCollapsedChange = jest.fn();
    const onPress = jest.fn();
    const onTogglePlay = jest.fn();
    const props = {
      title: "Episode under test",
      isPlaying: false,
      isLoading: false,
      shouldPauseOnToggle: false,
      onCollapsedChange,
      onPress,
      onTogglePlay,
      onClose: jest.fn(),
    };
    const view = render(<PlayerBarView {...props} collapsed />);
    fireEvent.press(screen.getByRole("button", { expanded: false }));
    expect(onCollapsedChange).toHaveBeenCalledWith(false);
    expect(onPress).not.toHaveBeenCalled();
    expect(onTogglePlay).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("Resume podcast")).toBeNull();

    view.rerender(<PlayerBarView {...props} collapsed={false} />);
    expect(screen.getByTestId("mini-player-expanded-content")).toHaveProp(
      "pointerEvents",
      "box-none",
    );
    fireEvent.press(screen.getByRole("button", { expanded: true }));
    fireEvent.press(screen.getByLabelText("Resume podcast"));
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(onTogglePlay).toHaveBeenCalledTimes(1);
  });

  it.each([
    { position: 0, duration: 1000, expected: 0 },
    { position: -100, duration: 1000, expected: 0 },
    { position: 1100, duration: 1000, expected: 1 },
    { position: 100, duration: 0, expected: 0 },
    { position: 100, duration: 1, expected: 0 },
    { position: Number.NaN, duration: 1000, expected: 0 },
  ])(
    "bounds the arc for $position / $duration",
    ({ position, duration, expected }) => {
      render(
        <MiniPlayerProgressRing
          positionMillis={position}
          durationMillis={duration}
        />,
      );
      const arc = screen.getByTestId("mini-player-progress-arc", {
        includeHiddenElements: true,
      });
      // react-native-svg encodes a zero dash offset as native null.
      expect(arc.props.strokeDashoffset ?? 0).toBeCloseTo(
        2 * Math.PI * 20 * (1 - expected),
      );
      expect(arc.props.opacity).toBe(expected > 0 ? 1 : 0);
    },
  );
});
