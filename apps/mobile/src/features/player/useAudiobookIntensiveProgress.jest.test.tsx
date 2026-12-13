import { act, renderHook, waitFor } from "@testing-library/react-native";
import type { AudioStatus } from "expo-audio";
import type { LocalAudiobookProgressRecord } from "@lumoralingo/shared";
import { useInlineExpoAudioPlayer } from "./useInlineExpoAudioPlayer";
import {
  audiobookResumePosition,
  useAudiobookIntensiveProgress,
} from "./useAudiobookIntensiveProgress";
import { mobileAudioOwnership } from "../../services/MobileAudioOwnership";

let mockRuntime = 1;
const mockStage = jest.fn();
const mockSync = jest.fn();
const mockResolveConflict = jest.fn();
const mockGetProgress = jest.fn();
const mockCreate = jest.fn();
const mockReset = jest.fn();
const mockChangeTrack = jest.fn();
jest.mock("expo-audio", () => ({
  createAudioPlayer: (...args: unknown[]) => mockCreate(...args),
}));
jest.mock("@lumoralingo/api", () => ({
  authService: {
    captureRuntimeGuard: () => {
      const runtime = mockRuntime;
      return () => runtime === mockRuntime;
    },
    captureLocalAdmissionGuard: () => {
      const runtime = mockRuntime;
      return () => runtime === mockRuntime;
    },
  },
}));
jest.mock("@lumoralingo/shared", () => ({
  ...jest.requireActual("@lumoralingo/shared"),
  notifyContentProgressChanged: jest.fn(),
}));
jest.mock("../../services/AudiobookProgressService", () => ({
  audiobookProgressService: {
    stage: (...args: unknown[]) => mockStage(...args),
    sync: (...args: unknown[]) => mockSync(...args),
    resolveConflict: (...args: unknown[]) => mockResolveConflict(...args),
  },
}));
jest.mock("../../services/AudiobookDownloadService", () => ({
  audiobookDownloadService: {
    getProgress: (...args: unknown[]) => mockGetProgress(...args),
  },
}));
jest.mock("../../components/ui/nativeNotice", () => ({
  showNativeNotice: jest.fn(),
}));
jest.mock("../../utils/analyticsTracker", () => ({ trackEvent: jest.fn() }));
jest.mock("../../utils/mobileActionFailure", () => ({
  reportMobileActionFailure: jest.fn(),
}));

function record(
  overrides: Partial<LocalAudiobookProgressRecord> = {},
): LocalAudiobookProgressRecord {
  return {
    schema: 1,
    ownerScope: "account-a",
    bookId: "book",
    origin: "remote",
    trackIndex: 1,
    trackId: "track-2",
    mediaRevision: "recording-1",
    positionSeconds: 25,
    durationSeconds: 120,
    isFinished: false,
    lastMode: "intensive",
    updatedAt: null,
    localSequence: 1,
    localUpdatedAt: 1,
    pending: null,
    conflict: null,
    ...overrides,
  };
}
function nativePlayer() {
  let listener: ((status: AudioStatus) => void) | undefined;
  const player = {
    isLoaded: true,
    duration: 120,
    play: jest.fn(),
    pause: jest.fn(),
    remove: jest.fn(),
    seekTo: jest.fn(async (_seconds: number) => undefined),
    setPlaybackRate: jest.fn(),
    subscription: { remove: jest.fn() },
    addListener: jest.fn(
      (_event: string, callback: (status: AudioStatus) => void) => {
        listener = callback;
        return player.subscription;
      },
    ),
    emit: (
      position: number,
      playing = true,
      duration = 120,
      status: Partial<AudioStatus> = {},
    ) =>
      listener?.({
        isLoaded: true,
        currentTime: position,
        duration,
        playing,
        isBuffering: false,
        ...status,
      } as AudioStatus),
  };
  return player;
}
const defaults = {
  sessionKey: "account-a/epoch-1/book/track-2/recording-1",
  scopeId: "account-a",
  bookId: "book",
  trackIndex: 1,
  trackId: "track-2",
  mediaRevision: "recording-1",
  playbackUrl: "https://owned.test/recording" as string | null,
  initialProgress: record() as LocalAudiobookProgressRecord | null | undefined,
  transcriptDuration: 100,
};
type Props = typeof defaults;
function useJourney(props: Props) {
  const audio = useInlineExpoAudioPlayer({
    sourceType: "audiobook",
    contentId: props.bookId,
    playbackUrl: props.playbackUrl,
    sessionKey: props.sessionKey,
    initialPositionSeconds: audiobookResumePosition(
      props,
      props.initialProgress,
    ),
    fallbackDurationSeconds: props.transcriptDuration,
    onResetReplay: mockReset,
  });
  const progress = useAudiobookIntensiveProgress({
    ...props,
    initialProgress: props.initialProgress,
    observationRef: audio.audioObservationRef,
    isPlaying: audio.isAudioPlaying,
    seek: audio.seekAudio,
    onTrackChange: mockChangeTrack,
  });
  return { audio, progress };
}

beforeEach(async () => {
  await mobileAudioOwnership.stopActive();
  jest.useFakeTimers();
  jest.clearAllMocks();
  mockRuntime = 1;
  mockCreate.mockImplementation(nativePlayer);
  mockGetProgress.mockResolvedValue(null);
  mockStage.mockImplementation(async ({ snapshot, scopeId }) =>
    record({ ...snapshot, ownerScope: scopeId }),
  );
  mockSync.mockImplementation(async (value) => value);
  mockResolveConflict.mockImplementation(async ({ record: value }) => ({
    ...value,
    conflict: null,
  }));
});
afterEach(async () => {
  await act(async () => {
    await mobileAudioOwnership.stopActive();
  });
  jest.useRealTimers();
});

it("keeps the native player through repeated checkpoints and transcript refresh", async () => {
  const view = renderHook(useJourney, { initialProps: defaults });
  await waitFor(() =>
    expect(view.result.current.audio.isAudioReady).toBe(true),
  );
  const player = mockCreate.mock.results[0].value as ReturnType<
    typeof nativePlayer
  >;
  expect(player.seekTo).toHaveBeenCalledWith(25);
  expect(mockStage).not.toHaveBeenCalled();
  for (const position of [31, 37, 43]) {
    await act(async () => {
      player.emit(position);
    });
    await act(async () => {
      jest.advanceTimersByTime(5000);
    });
    expect(mockStage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        snapshot: expect.objectContaining({
          positionSeconds: position,
          trackId: "track-2",
        }),
      }),
    );
    view.rerender({
      ...defaults,
      initialProgress: record({ positionSeconds: position }),
      transcriptDuration: 110,
    });
    expect(view.result.current.audio.isAudioPlaying).toBe(true);
    expect(view.result.current.audio.currentAudioSeconds).toBe(position);
  }
  await act(async () => {
    player.emit(43, true, 140);
  });
  expect(mockStage).toHaveBeenCalledTimes(3);
  expect(mockCreate).toHaveBeenCalledTimes(1);
  expect(player.seekTo).toHaveBeenCalledTimes(1);
  expect(player.pause).not.toHaveBeenCalled();
  expect(player.remove).not.toHaveBeenCalled();
  await act(async () => {
    await view.result.current.audio.pauseAudio();
  });
  expect(view.result.current.progress.record?.positionSeconds).toBe(43);
  view.rerender({
    ...defaults,
    initialProgress: record({ positionSeconds: 90 }),
    transcriptDuration: 99,
  });
  expect(view.result.current.audio.isAudioPlaying).toBe(false);
  expect(view.result.current.audio.currentAudioSeconds).toBe(43);
  expect(mockCreate).toHaveBeenCalledTimes(1);
  view.unmount();
  expect(mockStage).toHaveBeenLastCalledWith(
    expect.objectContaining({
      snapshot: expect.objectContaining({
        positionSeconds: 43,
        durationSeconds: 140,
      }),
    }),
  );
});

it("keeps renewed grants out of playing lifetime but uses the latest grant for retry", async () => {
  const view = renderHook(useJourney, { initialProps: defaults });
  await waitFor(() =>
    expect(view.result.current.audio.isAudioReady).toBe(true),
  );
  const player = mockCreate.mock.results[0].value as ReturnType<
    typeof nativePlayer
  >;
  await act(async () => {
    player.emit(43);
  });
  const renewed = {
    ...defaults,
    playbackUrl: "https://owned.test/recording?renewed=1",
  };
  view.rerender(renewed);
  expect(view.result.current.audio.isAudioPlaying).toBe(true);
  expect(player.pause).not.toHaveBeenCalled();
  expect(mockCreate).toHaveBeenCalledTimes(1);
  await act(async () => {
    view.result.current.audio.retryAudioLoad();
  });
  expect(mockCreate).toHaveBeenLastCalledWith(
    { uri: renewed.playbackUrl },
    expect.anything(),
  );
  const retry = mockCreate.mock.results[1].value as ReturnType<
    typeof nativePlayer
  >;
  expect(retry.seekTo).toHaveBeenCalledWith(43);
  view.rerender({ ...renewed, playbackUrl: null });
  await waitFor(() =>
    expect(view.result.current.audio.hasAudioPlayer()).toBe(false),
  );
  expect(retry.remove).toHaveBeenCalledTimes(1);
});

it("stops showing Play as active when native audio fails in the idle state", async () => {
  const view = renderHook(useJourney, { initialProps: defaults });
  await waitFor(() =>
    expect(view.result.current.audio.isAudioReady).toBe(true),
  );
  const player = mockCreate.mock.results[0].value as ReturnType<
    typeof nativePlayer
  >;
  await act(async () => {
    await view.result.current.audio.resumeAudio();
  });
  expect(view.result.current.audio.isAudioPlaying).toBe(true);

  await act(async () => {
    player.addListener.mock.calls[0]![1]({
      isLoaded: false,
      playbackState: "idle",
      error: "UnrecognizedInputFormatException",
    } as AudioStatus);
  });

  expect(view.result.current.audio).toMatchObject({
    audioLoadFailed: true,
    isAudioReady: false,
    isAudioPlaying: false,
    isAudioBuffering: false,
  });
});

it.each([
  { durationAtInstall: 24, savedPosition: 9, expectedPosition: 9 },
  { durationAtInstall: 0, savedPosition: 9, expectedPosition: 9 },
  { durationAtInstall: 0, savedPosition: 24, expectedPosition: 0 },
])(
  "opens Podcast Intensive paused at $expectedPosition from $savedPosition with initial native duration $durationAtInstall",
  async ({ durationAtInstall, savedPosition, expectedPosition }) => {
    const player = nativePlayer();
    player.duration = durationAtInstall;
    mockCreate.mockReturnValueOnce(player);

    const view = renderHook(() =>
      useInlineExpoAudioPlayer({
        sourceType: "podcast",
        contentId: "7",
        playbackUrl: "file:///downloads/episode.mp3",
        sessionKey: "podcast/7",
        initialPositionSeconds: savedPosition,
        savedPodcastDurationSeconds: 60,
        onResetReplay: mockReset,
      }),
    );

    if (!durationAtInstall) {
      // Do not seek (or enable Play) while the file length is unconfirmed.
      await waitFor(() => expect(player.addListener).toHaveBeenCalled());
      expect(view.result.current.isAudioReady).toBe(false);
      expect(player.seekTo).not.toHaveBeenCalled();
      await act(async () => player.emit(0, false, 24));
    }
    await waitFor(() => expect(view.result.current.isAudioReady).toBe(true));
    expect(view.result.current).toMatchObject({
      currentAudioSeconds: expectedPosition,
      totalAudioSeconds: 24,
      isAudioPlaying: false,
    });
    expect(player.seekTo.mock.calls).toEqual(
      expectedPosition ? [[expectedPosition]] : [],
    );
    expect(player.play).not.toHaveBeenCalled();
  },
);

it("leaves the audiobook playing when Podcast Intensive is opened, seeked, and closed without Play", async () => {
  const stop = jest.fn();
  const book = await mobileAudioOwnership.claim({
    kind: "audiobook-normal",
    ownerId: "retained-book",
    stop,
  });
  const view = renderHook(() =>
    useInlineExpoAudioPlayer({
      sourceType: "podcast",
      contentId: "7",
      playbackUrl: "https://publisher.test/episode",
      sessionKey: "podcast/7",
      onResetReplay: mockReset,
    }),
  );
  await waitFor(() => expect(view.result.current.isAudioReady).toBe(true));
  const player = mockCreate.mock.results[0].value as ReturnType<
    typeof nativePlayer
  >;
  await act(async () => {
    player.emit(0, false, 120);
    expect(await view.result.current.seekAudio(33)).toBe(true);
    expect(await view.result.current.resumeAudio()).toBe(false);
  });
  view.unmount();
  expect(book.isCurrent()).toBe(true);
  expect(stop).not.toHaveBeenCalled();
  expect(player.play).not.toHaveBeenCalled();
  expect(player.seekTo).toHaveBeenLastCalledWith(33);
  await waitFor(() => expect(player.remove).toHaveBeenCalledTimes(1));
});

it("plays Podcast Intensive only after the displaced audiobook stops", async () => {
  let stopped!: () => void;
  const stop = jest.fn(
    () =>
      new Promise<void>((resolve) => {
        stopped = resolve;
      }),
  );
  const book = await mobileAudioOwnership.claim({
    kind: "audiobook-normal",
    ownerId: "retained-book",
    stop,
  });
  const view = renderHook(() =>
    useInlineExpoAudioPlayer({
      sourceType: "podcast",
      contentId: "7",
      playbackUrl: "https://publisher.test/episode",
      sessionKey: "podcast/7",
      onResetReplay: mockReset,
    }),
  );
  await waitFor(() => expect(view.result.current.isAudioReady).toBe(true));
  const player = mockCreate.mock.results[0].value as ReturnType<
    typeof nativePlayer
  >;
  await act(async () => {
    const play = view.result.current.toggleAudioPlay();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(book.isCurrent()).toBe(false);
    expect(player.play).not.toHaveBeenCalled();
    stopped();
    await play;
  });
  expect(player.play).toHaveBeenCalledTimes(1);
  expect(view.result.current.isAudioPlaying).toBe(true);
  expect(mobileAudioOwnership.getSnapshot()?.kind).toBe("unified-intensive");
});

it("reports Podcast Intensive progress only for owned native playback and one actual end", async () => {
  const onPlayback = jest.fn();
  const player = nativePlayer();
  mockCreate.mockReturnValueOnce(player);
  const view = renderHook(() =>
    useInlineExpoAudioPlayer({
      sourceType: "podcast",
      contentId: "7",
      playbackUrl: "file:///downloads/episode.mp3",
      sessionKey: "podcast/7",
      onResetReplay: mockReset,
      onPodcastPlayback: onPlayback,
    }),
  );
  await waitFor(() => expect(view.result.current.isAudioReady).toBe(true));
  await act(async () => {
    await view.result.current.seekAudio(120);
    player.emit(120, false, 120, { didJustFinish: true });
    await view.result.current.seekAudio(10);
    await view.result.current.resumeAudio("play");
    player.emit(119, true);
    player.emit(10, true, 120, { isBuffering: true });
  });
  expect(onPlayback).not.toHaveBeenCalled();
  await act(async () => {
    player.emit(14);
    player.emit(120, false, 120, { didJustFinish: true });
    player.emit(0, false, 120, { didJustFinish: true });
  });
  expect(onPlayback).toHaveBeenCalledTimes(2);
  expect(onPlayback).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({ positionSeconds: 14 }),
    false,
  );
  expect(onPlayback).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({ positionSeconds: 120 }),
    true,
  );
  expect(view.result.current.isAudioPlaying).toBe(false);

  await act(async () => view.result.current.toggleAudioPlay());
  expect(player.seekTo).toHaveBeenLastCalledWith(0);
  expect(player.play).toHaveBeenCalledTimes(2);
  act(() => {
    player.emit(0.2);
    player.emit(120, false, 120, { didJustFinish: true });
  });
  await act(async () => {
    await view.result.current.seekAudio(42);
    await view.result.current.toggleAudioPlay();
  });
  expect(player.seekTo).toHaveBeenLastCalledWith(42);
  expect(player.play).toHaveBeenCalledTimes(3);
});

it("retains URL-bound replacement for external Podcast recordings", async () => {
  const view = renderHook(
    ({ playbackUrl }: { playbackUrl: string }) =>
      useInlineExpoAudioPlayer({
        sourceType: "podcast",
        contentId: "7",
        playbackUrl,
        sessionKey: "podcast/7",
        onResetReplay: mockReset,
      }),
    { initialProps: { playbackUrl: "https://publisher.test/first" } },
  );
  await waitFor(() => expect(view.result.current.isAudioReady).toBe(true));
  const player = mockCreate.mock.results[0].value as ReturnType<
    typeof nativePlayer
  >;
  view.rerender({ playbackUrl: "https://publisher.test/replaced" });
  await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(2));
  expect(player.remove).toHaveBeenCalledTimes(1);
});

it("seeds once after delayed progress hydration rather than latching zero", async () => {
  const view = renderHook(useJourney, {
    initialProps: {
      ...defaults,
      playbackUrl: null,
      initialProgress: undefined,
    } as Props,
  });
  expect(mockCreate).not.toHaveBeenCalled();
  expect(mockStage).not.toHaveBeenCalled();
  view.rerender(defaults);
  await waitFor(() =>
    expect(view.result.current.audio.isAudioReady).toBe(true),
  );
  const player = mockCreate.mock.results[0].value as ReturnType<
    typeof nativePlayer
  >;
  expect(player.seekTo).toHaveBeenCalledWith(25);
  view.rerender({
    ...defaults,
    initialProgress: record({ positionSeconds: 80 }),
  });
  expect(mockCreate).toHaveBeenCalledTimes(1);
  expect(player.seekTo).toHaveBeenCalledTimes(1);
});

it.each(["account", "track", "recording"])(
  "retires a changed %s even when the media URL is unchanged",
  async (kind) => {
    const view = renderHook(useJourney, { initialProps: defaults });
    await waitFor(() =>
      expect(view.result.current.audio.isAudioReady).toBe(true),
    );
    const old = mockCreate.mock.results[0].value as ReturnType<
      typeof nativePlayer
    >;
    await act(async () => {
      old.emit(36);
    });
    view.rerender({
      ...defaults,
      sessionKey: defaults.sessionKey + "/" + kind,
    });
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(2));
    expect(old.remove).toHaveBeenCalledTimes(1);
    const current = mockCreate.mock.results[1].value as ReturnType<
      typeof nativePlayer
    >;
    await act(async () => {
      current.emit(40);
      old.emit(0, false);
    });
    expect(view.result.current.audio.currentAudioSeconds).toBe(40);
    expect(view.result.current.audio.isAudioPlaying).toBe(true);
  },
);

it.each(["retire", "unmount", "reject"])(
  "drains an initial seek after %s without installing the stale handle",
  async (outcome) => {
    let finish!: () => void;
    const old = nativePlayer();
    old.seekTo.mockImplementation(
      () =>
        new Promise<void>((resolve, reject) => {
          finish = () =>
            outcome === "reject"
              ? reject(new Error("synthetic_seek_failure"))
              : resolve();
        }),
    );
    mockCreate.mockReturnValueOnce(old);
    const view = renderHook(useJourney, { initialProps: defaults });
    await waitFor(() => expect(old.seekTo).toHaveBeenCalled());
    expect(view.result.current.audio.hasAudioPlayer()).toBe(false);
    if (outcome === "retire") {
      view.rerender({ ...defaults, sessionKey: "successor" });
      await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(2));
    }
    if (outcome === "unmount") view.unmount();
    await act(async () => {
      finish();
    });
    expect(old.subscription.remove).toHaveBeenCalledTimes(1);
    expect(old.remove).toHaveBeenCalledTimes(1);
    if (outcome === "retire")
      expect(view.result.current.audio.hasAudioPlayer()).toBe(true);
    if (outcome === "reject") {
      expect(view.result.current.audio.hasAudioPlayer()).toBe(false);
      expect(view.result.current.audio.audioLoadFailed).toBe(true);
    }
  },
);

it("ignores an old account checkpoint completion after runtime retirement", async () => {
  let finish!: (value: LocalAudiobookProgressRecord) => void;
  mockStage.mockImplementationOnce(
    () =>
      new Promise<LocalAudiobookProgressRecord>((resolve) => {
        finish = resolve;
      }),
  );
  const view = renderHook(useJourney, { initialProps: defaults });
  await waitFor(() =>
    expect(view.result.current.audio.isAudioReady).toBe(true),
  );
  const old = mockCreate.mock.results[0].value as ReturnType<
    typeof nativePlayer
  >;
  await act(async () => {
    old.emit(36);
  });
  await act(async () => {
    jest.advanceTimersByTime(5000);
  });
  mockRuntime++;
  const next = {
    ...defaults,
    scopeId: "account-b",
    sessionKey: "account-b/epoch-2",
    initialProgress: record({ ownerScope: "account-b", positionSeconds: 70 }),
  };
  view.rerender(next);
  await act(async () => {
    finish(record({ positionSeconds: 36 }));
  });
  expect(view.result.current.progress.record?.ownerScope).toBe("account-b");
  expect(view.result.current.progress.record?.positionSeconds).toBe(70);
  expect(
    mockSync.mock.calls.every(([value]) => value.ownerScope === "account-b"),
  ).toBe(true);
});

it("keeps explicit conflict resolution as a seek instead of a new audio session", async () => {
  const initial = record({
    conflict: { server: { ...record(), positionSeconds: 65 }, detectedAt: 1 },
  });
  const view = renderHook(useJourney, {
    initialProps: { ...defaults, initialProgress: initial },
  });
  await waitFor(() =>
    expect(view.result.current.audio.isAudioReady).toBe(true),
  );
  const player = mockCreate.mock.results[0].value as ReturnType<
    typeof nativePlayer
  >;
  expect(player.seekTo).not.toHaveBeenCalled();
  await act(async () => {
    await view.result.current.progress.chooseConflict("server");
  });
  expect(player.seekTo).toHaveBeenCalledWith(65);
  expect(mockCreate).toHaveBeenCalledTimes(1);
  expect(mockChangeTrack).not.toHaveBeenCalled();
});

it.each([
  { ownerScope: "account-b" },
  { bookId: "another" },
  { trackId: "track-1" },
  { trackIndex: 0 },
  { mediaRevision: "recording-2" },
  { origin: "local" as const },
])("never seeds a cursor from a different identity: %j", (change) => {
  expect(audiobookResumePosition(defaults, record(change))).toBe(0);
});
