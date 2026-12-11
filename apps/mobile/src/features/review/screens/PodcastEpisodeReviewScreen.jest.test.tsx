import "react-native-gesture-handler/jestSetup";
import React from "react";
import {
  GestureHandlerRootView,
  State,
  type PanGesture,
  type TapGesture,
} from "react-native-gesture-handler";
import {
  fireGestureHandler,
  getByGestureTestId,
} from "react-native-gesture-handler/jest-utils";
import { AccessibilityInfo, AppState, StyleSheet } from "react-native";
import { createAudioPlayer } from "expo-audio";
import {
  act,
  fireEvent,
  fireEventAsync,
  renderAsync,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native";
import { PodcastEpisodeReviewScreen } from "./PodcastEpisodeReviewScreen";
import {
  getActiveNativeDialog,
  resetNativeDialogsForTests,
} from "../../../components/ui/nativeDialog";
import {
  getActiveNativeNotice,
  resetNativeNoticesForTests,
} from "../../../components/ui/nativeNotice";

const mockAudio = jest.fn();
const mockPeaks = jest.fn();
const mockAnswer = jest.fn();
const mockRetry = jest.fn();
const mockContinue = jest.fn();
const mockReplace = jest.fn();
const mockRefresh = jest.fn();
const mockHelp = jest.fn();
const fixture = () => {
  const clip = {
    id: 12,
    episode_id: 2,
    title: "An episode",
    source_title: "A show",
    start_seconds: 14,
    duration_seconds: 8,
    asset_id: 31,
    asset_sha256: "a".repeat(64),
    transcript: "",
    previous_context: "",
    next_context: "",
  };
  const entry = {
    id: "clip:12",
    task: { item_id: 12, eligible: true, queue_kind: "new" },
    clip,
  };
  return {
    current: entry,
    clip,
    items: [entry],
    totalCount: 1,
    canAnswer: true,
    reviewActivityItem: null,
    submitting: false,
    preparing: false,
    completed: false,
    answeredHere: false,
    needsAnswerCheck: false,
    answeredIds: new Set<number>(),
    error: null as Error | null,
    errorSource: null as string | null,
  };
};
let mockData: ReturnType<typeof fixture>;
jest.mock("@lumoralingo/shared", () => ({
  ...jest.requireActual("@lumoralingo/shared"),
  usePodcastEpisodeReview: () => ({
    data: mockData,
    actions: {
      answer: mockAnswer,
      retry: mockRetry,
      continueScope: mockContinue,
      refresh: mockRefresh,
      markAssistance: mockHelp,
    },
  }),
  getPodcastReviewClipId: (task: { item_id: number } | null) =>
    task?.item_id ?? null,
  useReviewBrowseReadModel: () => ({ data: { items: [] } }),
}));
jest.mock("@lumoralingo/api", () => ({
  ...jest.requireActual("@lumoralingo/api"),
  authService: { captureLocalAdmissionGuard: () => () => true },
  getLocalPodcastClipAccess: () => ({ audio: mockAudio }),
}));
jest.mock("../../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => ({}),
}));
jest.mock("../../../lib/mobileHaptics", () => ({
  playMobileHaptic: jest.fn(),
}));
jest.mock("expo-router", () => ({
  useRouter: () => ({ replace: mockReplace }),
  useFocusEffect: jest.fn(),
  useIsFocused: () => true,
}));
jest.mock("lucide-react-native", () => {
  const Icon = () => null;
  return Object.fromEntries(
    [
      "AlertTriangle",
      "ArrowLeft",
      "ArrowRight",
      "BookOpen",
      "BookOpenCheck",
      "Check",
      "ChevronDown",
      "ChevronLeft",
      "ChevronRight",
      "ChevronUp",
      "Gauge",
      "Headphones",
      "Repeat2",
      "X",
      "Minus",
      "Pause",
      "Play",
      "Plus",
      "RefreshCw",
      "RotateCcw",
      "SlidersHorizontal",
    ].map((name) => [name, Icon]),
  );
});

const view = (selection = false) => (
  <GestureHandlerRootView>
    <PodcastEpisodeReviewScreen
      episodeId={2}
      returnTo="/review"
      scope={selection ? { category: "podcast" } : undefined}
    />
  </GestureHandlerRootView>
);
beforeEach(() => {
  AppState.currentState = "active";
  mockData = fixture();
  jest.clearAllMocks();
  jest.mocked(AccessibilityInfo.isReduceMotionEnabled).mockResolvedValue(false);
  mockAudio.mockReset().mockReturnValue(new Promise(() => {}));
  mockRefresh.mockResolvedValue({ isError: true });
  mockPeaks.mockReset().mockResolvedValue(null);
  resetNativeNoticesForTests();
});
const titleLayout = (width: number) => ({
  nativeEvent: { layout: { x: 0, y: 0, width, height: 22 } },
});
const titleTrack = (testID: string) =>
  screen.getByTestId(`${testID}-track`, { includeHiddenElements: true });
const titleAnimation = (testID: string) =>
  StyleSheet.flatten(titleTrack(testID).props.style).animationName;

it("scrolls the episode and show names independently when they overflow", async () => {
  Object.assign(mockData.clip, {
    title: "Coding is solved—now what happens next?",
    source_title: "A podcast about technology and careers",
  });
  await renderAsync(view());

  const episodeLine = "clip-episode-title";
  const showLine = "clip-show-title";
  const episodeViewport = screen.getByTestId(episodeLine);
  const showViewport = screen.getByTestId(showLine);
  await fireEvent(episodeViewport, "layout", titleLayout(180));
  await fireEvent(showViewport, "layout", titleLayout(180));
  await fireEvent(titleTrack(episodeLine), "layout", titleLayout(320));
  await fireEvent(titleTrack(showLine), "layout", titleLayout(165));

  expect(titleAnimation(episodeLine)).toBeDefined();
  expect(titleAnimation(showLine)).toBeUndefined();

  await fireEvent(episodeViewport, "layout", titleLayout(150));
  await fireEvent(showViewport, "layout", titleLayout(150));
  expect(titleAnimation(showLine)).toBeDefined();
});

it("keeps overflowing titles still with Reduce Motion and opens the full names on tap", async () => {
  jest.mocked(AccessibilityInfo.isReduceMotionEnabled).mockResolvedValue(true);
  const episode = "A very long episode title about language learning";
  const show = "An even longer podcast name about language learning";
  Object.assign(mockData.clip, { title: episode, source_title: show });
  try {
    await renderAsync(view());
    const episodeLine = "clip-episode-title";
    await fireEvent(
      screen.getByTestId(episodeLine),
      "layout",
      titleLayout(160),
    );
    await fireEvent(titleTrack(episodeLine), "layout", titleLayout(320));
    expect(titleAnimation(episodeLine)).toBeUndefined();

    await fireEvent.press(
      screen.getByRole("button", { name: new RegExp(show) }),
    );
    expect(getActiveNativeDialog()).toMatchObject({
      title: episode,
      message: expect.stringContaining(`${show} · 0:14`),
    });
  } finally {
    resetNativeDialogsForTests();
  }
});

it("keeps missing text and failed audio independently retryable, and credits help only once there is text to read", async () => {
  let reject!: (error: Error) => void;
  mockAudio.mockImplementationOnce(
    () =>
      new Promise((_, fail) => {
        reject = fail;
      }),
  );
  const page = await renderAsync(view());
  expect(screen.getByLabelText("Loading audio…")).toBeDisabled();
  await fireEvent.press(
    within(screen.getByTestId("clip-utilities")).getByLabelText(
      "Retry transcript",
    ),
  );
  expect(screen.queryByTestId("passage-reader")).toBeNull();
  expect(mockRefresh).toHaveBeenCalledTimes(1);
  expect(mockHelp).not.toHaveBeenCalled();
  await act(async () => reject(Error("asset unavailable")));
  await fireEvent.press(screen.getByLabelText("Reload Clip audio"));
  expect(mockAudio).toHaveBeenCalledTimes(2);
  mockData.clip.transcript = "Recovered passage.";
  await page.rerenderAsync(view());
  expect(screen.getByText("Recovered passage.")).toBeTruthy();
  expect(screen.queryByTestId("active-clip-transcript-span")).toBeNull();
  expect(mockHelp).toHaveBeenCalledWith("transcript");
  expect(mockAnswer).not.toHaveBeenCalled();
});
it("keeps answers disabled during automatic preparation and offers a retry on failure", async () => {
  Object.assign(mockData, { canAnswer: false, autoPreparing: true });
  const page = await renderAsync(view());
  expect(screen.getByLabelText("Understood")).toBeDisabled();
  expect(screen.queryByText("Start review")).toBeNull();
  expect(screen.queryByText("Continue review")).toBeNull();
  Object.assign(mockData, {
    autoPreparing: false,
    error: Error("queue unavailable"),
    errorSource: "queue",
  });
  await page.rerenderAsync(view());
  expect(getActiveNativeNotice()).toMatchObject({
    message: "Couldn't update this Clip review.",
  });
  await fireEvent.press(
    screen.getByRole("button", { name: "Reload Clip review" }),
  );
  expect(mockRetry).toHaveBeenCalledTimes(1);
  expect(mockAnswer).not.toHaveBeenCalled();
});
it("locks both answers, reconciles a failed save on the same clip, then saves the retry without a notice", async () => {
  let fail!: () => void;
  mockAnswer.mockImplementationOnce(
    () =>
      new Promise((done) => {
        fail = () => done(null);
      }),
  );
  const page = await renderAsync(view());
  expect(screen.getByText("An episode")).toBeTruthy();
  expect(screen.queryByText("Did you understand the speech?")).toBeNull();
  expect(screen.queryByText("Saved clip 1 of 1")).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Understood" }));
  expect(
    screen.getByRole("button", { name: "Understood", busy: true }),
  ).toBeDisabled();
  await fireEvent.press(screen.getByLabelText("Still unclear"));
  expect(mockAnswer).toHaveBeenCalledTimes(1);
  mockData.submitting = true;
  await page.rerenderAsync(view());
  expect(screen.queryByText("Saving answer…")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Still unclear", busy: false }),
  ).toBeDisabled();
  expect(
    screen.getByRole("button", { name: "Understood", busy: true }),
  ).toBeDisabled();
  await act(async () => fail());
  Object.assign(mockData, {
    submitting: false,
    needsAnswerCheck: true,
    answeredIds: new Set([12]),
    error: Error("save failed"),
    errorSource: "queue",
    canAnswer: false,
  });
  await page.rerenderAsync(view());
  expect(screen.getByText(/Couldn’t confirm your answer/)).toBeTruthy();
  expect(
    within(screen.getByTestId("clip-source")).getByText("An episode"),
  ).toBeTruthy();
  expect(screen.queryByText(/Reviewed/)).toBeNull();
  expect(getActiveNativeNotice()).toBeNull();
  await fireEvent.press(screen.getByLabelText("Reload Clip review"));
  expect(mockRetry).toHaveBeenCalledTimes(1);
  Object.assign(mockData, {
    error: null,
    errorSource: null,
    canAnswer: true,
    needsAnswerCheck: false,
  });
  await page.rerenderAsync(view());
  mockAnswer.mockResolvedValueOnce({ session: { items: [] } });
  await fireEventAsync.press(screen.getByText("Understood"));
  expect(mockAnswer.mock.calls).toEqual([["understood"], ["understood"]]);
  expect(getActiveNativeNotice()).toBeNull();
  Object.assign(mockData, {
    completed: true,
    answeredHere: true,
    canAnswer: false,
  });
  await page.rerenderAsync(view());
  expect(screen.getByText("Episode reviewed.")).toBeTruthy();
  expect(mockContinue).not.toHaveBeenCalled();
  expect(screen.queryByText(/Saved clip 1 of 1|No more clips/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Continue review" })).toBeNull();
  expect(screen.queryByText("Understood")).toBeNull();
  await fireEvent.press(
    screen.getByRole("button", { name: "Return to Review" }),
  );
  expect(mockReplace).toHaveBeenCalledWith("/review");
});

it("reveals the transcript without a hide action or interrupting playback, and permits replay after completion", async () => {
  Object.assign(mockData.clip, {
    transcript: "The saved passage.",
    timed_spans: [
      { text_start: 0, text_end: 3, start_ms: 0, end_ms: 300 },
      { text_start: 10, text_end: 17, start_ms: 2800, end_ms: 3400 },
    ],
  });
  mockData.clip.previous_context = "The preceding sentence.";
  const release = jest.fn();
  let ready!: () => void;
  mockAudio.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        ready = () =>
          resolve({
            uri: "file:///verified.m4a",
            release,
            waveform: mockPeaks,
          });
      }),
  );
  const player = {
    currentStatus: { isLoaded: true, currentTime: 3, playing: true },
    currentTime: 3,
    addListener: () => ({ remove: jest.fn() }),
    setPlaybackRate: jest.fn(),
    seekTo: jest.fn().mockResolvedValue(undefined),
    play: jest.fn(),
    pause: jest.fn(),
    remove: jest.fn(),
  };
  jest
    .mocked(createAudioPlayer)
    .mockReturnValueOnce(
      player as unknown as ReturnType<typeof createAudioPlayer>,
    );
  const page = await renderAsync(view(true));
  await act(async () => ready());
  await fireEvent.press(screen.getByLabelText("Playback speed 1×"));
  await fireEvent.press(screen.getByLabelText("Decrease playback speed"));
  expect(screen.queryByText("The saved passage.")).toBeNull();
  await fireEvent.press(screen.getByLabelText("Show transcript"));
  expect(screen.getByText("The saved passage.")).toBeTruthy();
  expect(screen.getByText("The preceding sentence.")).toBeTruthy();
  expect(screen.getByTestId("active-clip-transcript-span")).toHaveTextContent(
    "passage",
  );
  expect(screen.queryByRole("button", { name: "Hide transcript" })).toBeNull();
  expect(screen.getByLabelText("Pause Clip")).toBeTruthy();
  expect(screen.getByTestId("local-time")).toHaveTextContent("0:03");
  expect(player.pause).not.toHaveBeenCalled();
  expect(player.seekTo).not.toHaveBeenCalled();

  mockAnswer.mockResolvedValueOnce({ session: { items: [] } });
  await fireEventAsync.press(screen.getByText("Understood"));
  Object.assign(mockData, {
    answeredHere: true,
    completed: true,
    canAnswer: false,
    answeredIds: new Set([12]),
    canContinueScope: true,
  });
  await page.rerenderAsync(view(true));
  expect(screen.getByText("Episode reviewed.")).toBeTruthy();
  expect(mockContinue).toHaveBeenCalledTimes(1);
  expect(mockReplace).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Return to Review" })).toBeNull();
  expect(screen.getByText("An episode")).toBeTruthy();
  expect(screen.getByText("The saved passage.")).toBeTruthy();
  expect(screen.getByLabelText("Playback speed 0.9×")).toBeEnabled();
  expect(screen.getByTestId("local-time")).toHaveTextContent("0:03");
  expect(screen.queryByText("Still unclear")).toBeNull();
  expect(release).not.toHaveBeenCalled();
  expect(mockAudio).toHaveBeenCalledTimes(1);
  expect(mockPeaks).toHaveBeenCalledTimes(1);
  mockHelp.mockClear();
  await fireEvent.press(screen.getByRole("button", { name: "Replay" }));
  await waitFor(() => expect(player.play).toHaveBeenCalledTimes(1));
  expect(player.seekTo).toHaveBeenCalledWith(0);
  expect(screen.getByTestId("active-clip-transcript-span")).toHaveTextContent(
    "The",
  );
  expect(mockHelp).not.toHaveBeenCalled();

  mockContinue.mockResolvedValueOnce(null);
  await fireEvent.press(
    screen.getByRole("button", { name: "Continue review" }),
  );
  expect(mockContinue).toHaveBeenCalledTimes(2);
  Object.assign(mockData, { scopeFinished: true, canContinueScope: false });
  await page.rerenderAsync(view(true));
  expect(screen.getByText("Episode reviewed.")).toBeTruthy();
  expect(screen.queryByText(/No more clips/)).toBeNull();
  expect(screen.queryByText("Continue review")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Return to Review" }),
  ).toBeEnabled();
  await fireEvent.press(screen.getByRole("button", { name: "Back" }));
  expect(mockReplace).toHaveBeenCalledWith("/review");
  expect(mockAnswer).toHaveBeenCalledTimes(1);
});

it("updates the repeat letters and clock format when setting and closing a loop", async () => {
  let ready!: () => void;
  mockAudio.mockReturnValueOnce(
    new Promise((resolve) => {
      ready = () =>
        resolve({ uri: "file:///retained.m4a", release: jest.fn() });
    }),
  );
  jest.mocked(createAudioPlayer).mockReturnValueOnce({
    currentStatus: { isLoaded: true, currentTime: 0, playing: false },
    currentTime: 0,
    addListener: () => ({ remove() {} }),
    setPlaybackRate: jest.fn(),
    seekTo: jest.fn().mockResolvedValue(undefined),
    play: jest.fn(),
    pause: jest.fn(),
    remove: jest.fn(),
  } as unknown as ReturnType<typeof createAudioPlayer>);
  await renderAsync(view());
  await act(async () => ready());
  const repeat = () => screen.getByTestId("clip-loop");
  const expectListeningClock = () => {
    expect(screen.getByTestId("local-time")).toHaveTextContent(/^0:00$/);
    expect(screen.getByText("0:08")).toBeVisible();
    expect(screen.queryByText("/ 0:08.00")).toBeNull();
  };
  await waitFor(() => expect(repeat()).toBeEnabled());
  expect(repeat()).toHaveTextContent(/^A$/);
  expectListeningClock();

  await fireEvent.press(repeat());
  expect(repeat()).toHaveTextContent(/^B$/);
  expect(screen.getByTestId("local-time")).toHaveTextContent("0:00.00");
  expect(screen.getByText("/ 0:08.00")).toBeVisible();
  expect(screen.queryByText("0:08")).toBeNull();
  await act(async () => {
    await fireEvent.press(screen.getByTestId("clip-nudge-forward"));
  });
  await act(async () => {
    await fireEvent.press(repeat());
  });
  const close = screen.getByRole("button", { name: "Close A–B loop" });
  expect(close).toHaveTextContent(/^AB$/);
  await fireEvent.press(close);

  expect(repeat()).toHaveTextContent(/^A$/);
  expectListeningClock();
});

it("taps to hear a local moment, but commits a drag only on release with its original play intent", async () => {
  mockAudio.mockResolvedValue({
    uri: "file:///retained.m4a",
    release: jest.fn(),
    waveform: mockPeaks,
  });
  let finishPeaks!: (peaks: Uint8Array) => void;
  mockPeaks.mockReturnValueOnce(
    new Promise((resolve) => {
      finishPeaks = resolve;
    }),
  );
  const status = { isLoaded: true, currentTime: 0, playing: false };
  let notify: (value: typeof status) => void = () => {};
  const player = {
    currentStatus: status,
    get currentTime() {
      return status.currentTime;
    },
    get playing() {
      return status.playing;
    },
    addListener: (_name: string, cb: typeof notify) => {
      notify = cb;
      return { remove() {} };
    },
    setPlaybackRate: jest.fn(),
    seekTo: jest.fn(async (to: number) => {
      status.currentTime = to;
      notify(status);
    }),
    play: jest.fn(() => {
      status.playing = true;
      notify(status);
    }),
    pause: jest.fn(() => {
      status.playing = false;
      notify(status);
    }),
    remove: jest.fn(),
  };
  jest
    .mocked(createAudioPlayer)
    .mockReturnValueOnce(
      player as unknown as ReturnType<typeof createAudioPlayer>,
    );
  await renderAsync(view());
  await waitFor(() => expect(screen.getByLabelText("Play Clip")).toBeEnabled());
  await fireEvent(screen.getByTestId("clip-waveform"), "layout", {
    nativeEvent: { layout: { width: 200, height: 112 } },
  });
  await fireEvent.press(screen.getByLabelText("Playback speed 1×"));
  await fireEvent.press(screen.getByLabelText("Decrease playback speed"));
  const drag = async (
    x: number,
    end: typeof State.END | typeof State.CANCELLED = State.END,
  ) => {
    await act(async () =>
      fireGestureHandler<PanGesture>(getByGestureTestId("clip-wave-drag"), [
        { state: State.BEGAN, x: 25 },
        { state: State.ACTIVE, x: 40 },
        { state: State.ACTIVE, x: 120 },
        { state: end, x },
      ]),
    );
  };
  await drag(120, State.CANCELLED);
  expect(player.seekTo).not.toHaveBeenCalled();
  await drag(150);
  expect(player.seekTo.mock.calls).toEqual([[6]]);
  expect(player.play).not.toHaveBeenCalled();
  // This is an eight-second retained file; the episode's own start is 0:14.
  await act(async () =>
    fireGestureHandler<TapGesture>(getByGestureTestId("clip-wave-tap"), [
      { state: State.END, x: 50 },
    ]),
  );
  expect(player.seekTo).toHaveBeenLastCalledWith(2);
  expect(screen.getByLabelText("Pause Clip")).toBeEnabled();
  expect(player.setPlaybackRate).toHaveBeenLastCalledWith(0.9);
  await drag(100);
  expect(player.seekTo.mock.calls).toEqual([[6], [2], [4]]);
  expect(screen.getByLabelText("Pause Clip")).toBeEnabled();
  await act(async () => finishPeaks(Uint8Array.from([0, 36, 200, 15])));
  expect(screen.getByTestId("local-time")).toHaveTextContent("0:04");
  expect(mockHelp.mock.calls).toEqual([["slow_playback"]]);
  expect(mockAnswer).not.toHaveBeenCalled();
});
