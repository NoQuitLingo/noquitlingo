import { act, cleanup, renderHook } from "@testing-library/react-native";
import { AppState, type AppStateStatus } from "react-native";
import * as Speech from "expo-speech";
import { useLookupPronunciation } from "./useLookupPronunciation";

const mockServer = {
  play: jest.fn(),
  stop: jest.fn().mockResolvedValue(undefined),
};
jest.mock("../utils/ttsAudio", () => ({
  TtsPlaybackSession: class {
    play(...args: unknown[]) {
      return mockServer.play(...args);
    }
    stop() {
      return mockServer.stop();
    }
  },
}));
jest.mock("expo-speech", () => ({
  speak: jest.fn(),
  stop: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("../utils/mobileActionFailure", () => ({
  reportMobileActionFailure: jest.fn(),
}));

const listeners = new Set<(state: AppStateStatus) => void>();
const options = { text: " take care ", enabled: true, scopeKey: "scene-a" };
function utterance(index = 0) {
  return jest.mocked(Speech.speak).mock.calls[index][1]!;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockServer.play.mockResolvedValue({
    addListener: jest.fn(() => ({ remove: jest.fn() })),
  });
  Object.defineProperty(AppState, "currentState", {
    configurable: true,
    writable: true,
    value: "active",
  });
  jest
    .spyOn(AppState, "addEventListener")
    .mockImplementation((_event, listener) => {
      listeners.add(listener);
      return {
        remove: () => {
          listeners.delete(listener);
        },
      };
    });
});
afterEach(async () => {
  cleanup();
  await act(async () => undefined);
  listeners.clear();
  jest.restoreAllMocks();
});

describe("native lookup pronunciation", () => {
  it.each(["default", "edge", "deepgram", "worker"] as const)(
    "uses server provider %s rather than native speech",
    async (serverProvider) => {
      const onStarted = jest.fn();
      const { result } = renderHook(() =>
        useLookupPronunciation({
          ...options,
          source: "server",
          serverProvider,
          onStarted,
        }),
      );
      await act(async () => result.current.play());
      expect(mockServer.play).toHaveBeenCalledWith(
        "take care",
        serverProvider === "default" ? {} : { provider: serverProvider },
        expect.any(Function),
      );
      expect(Speech.speak).not.toHaveBeenCalled();
      expect(onStarted).toHaveBeenCalledWith("take care", "explicit");
      act(() => mockServer.play.mock.calls[0][2]());
      expect(result.current.isPlaying).toBe(false);
    },
  );

  it("cancels a pending server utterance when the synced source changes", async () => {
    let release!: (value: unknown) => void;
    mockServer.play.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const onStarted = jest.fn();
    const { result, rerender } = renderHook(
      (props: { source: "client" | "server" }) =>
        useLookupPronunciation({ ...options, ...props, onStarted }),
      { initialProps: { source: "server" as "client" | "server" } },
    );
    await act(async () => result.current.play());
    rerender({ source: "client" });
    expect(mockServer.stop).toHaveBeenCalled();
    await act(async () => release({ addListener: jest.fn() }));
    expect(onStarted).not.toHaveBeenCalled();
    await act(async () => result.current.play());
    expect(Speech.speak).toHaveBeenCalledTimes(1);
  });

  it("does not fall back to native speech after a failed server request", async () => {
    mockServer.play.mockRejectedValueOnce(new Error("unavailable"));
    const { result } = renderHook(() =>
      useLookupPronunciation({ ...options, source: "server" }),
    );
    await act(async () => result.current.play());
    expect(result.current.failed).toBe(true);
    expect(Speech.speak).not.toHaveBeenCalled();
  });

  it("keeps automatic quota denial quiet, explains explicit denial and allows a new attempt", async () => {
    const denied = Object.assign(new Error("AI unavailable"), {
      code: "usage.quota_exhausted",
      status: 429,
    });
    mockServer.play.mockRejectedValueOnce(denied).mockRejectedValueOnce(denied);
    const { result } = renderHook(() =>
      useLookupPronunciation({ ...options, source: "server" }),
    );
    await act(async () => result.current.play("auto"));
    expect(result.current.failed).toBe(false);
    expect(result.current.failureDescriptor).toBeNull();
    await act(async () => result.current.play("auto"));
    expect(mockServer.play).toHaveBeenCalledTimes(1);
    await act(async () => result.current.play());
    expect(result.current.failed).toBe(true);
    expect(result.current.failureDescriptor).toEqual({
      id: "errors:usage.quotaExhausted",
    });
    await act(async () => result.current.play());
    expect(result.current.isPlaying).toBe(true);
    expect(result.current.failureDescriptor).toBeNull();
  });

  it("speaks the complete selection and observes native start and completion", async () => {
    const onStarted = jest.fn();
    const { result } = renderHook(() =>
      useLookupPronunciation({ ...options, onStarted }),
    );
    await act(async () => result.current.play());
    expect(Speech.speak).toHaveBeenCalledWith(
      "take care",
      expect.objectContaining({
        language: "en-US",
        useApplicationAudioSession: false,
      }),
    );
    expect(onStarted).not.toHaveBeenCalled();
    act(() => utterance().onStart?.());
    expect(onStarted).toHaveBeenCalledWith("take care", "explicit");
    act(() => utterance().onDone?.());
    expect(result.current.isPlaying).toBe(false);
  });

  it("admits only the latest replay while native stop is still pending", async () => {
    let releaseStop!: () => void;
    jest.mocked(Speech.stop).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseStop = resolve;
        }),
    );
    const { result, rerender } = renderHook(
      (props: typeof options) => useLookupPronunciation(props),
      { initialProps: options },
    );
    await act(async () => result.current.play());
    await act(async () => result.current.play());
    expect(Speech.speak).not.toHaveBeenCalled();
    await act(async () => releaseStop());
    expect(Speech.speak).toHaveBeenCalledTimes(1);
    const staleError = utterance().onError!;
    rerender({ ...options, scopeKey: "scene-b" });
    act(() => staleError(new Error("obsolete failure")));
    expect(result.current.failed).toBe(false);
    expect(result.current.isPlaying).toBe(false);
  });

  it("retires background speech and ignores late callbacks without cancelling a new owner", async () => {
    const first = renderHook(() => useLookupPronunciation(options));
    await act(async () => first.result.current.play());
    const staleError = utterance().onError!;
    await act(async () =>
      listeners.forEach((listener) => listener("background")),
    );
    expect(first.result.current.isPlaying).toBe(false);
    act(() => staleError(new Error("cancelled")));
    expect(first.result.current.failed).toBe(false);

    const second = renderHook(() =>
      useLookupPronunciation({ ...options, text: "hello" }),
    );
    await act(async () => second.result.current.play());
    const stops = jest.mocked(Speech.stop).mock.calls.length;
    first.unmount();
    await act(async () => undefined);
    expect(Speech.stop).toHaveBeenCalledTimes(stops);
  });

  it("keeps native errors recoverable without requesting backend speech", async () => {
    const fetch = jest.spyOn(globalThis, "fetch");
    const { result } = renderHook(() => useLookupPronunciation(options));
    await act(async () => result.current.play());
    act(() => utterance().onError?.(new Error("native private detail")));
    expect(result.current.failed).toBe(true);
    expect(result.current.isPlaying).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("gates automatic pronunciation and keeps automatic failures non-blocking", async () => {
    const onStarted = jest.fn();
    const { result, rerender } = renderHook(
      (props: typeof options) =>
        useLookupPronunciation({ ...props, autoPronounce: true, onStarted }),
      { initialProps: { ...options, enabled: false } },
    );
    expect(Speech.speak).not.toHaveBeenCalled();
    rerender(options);
    await act(async () => undefined);
    act(() => utterance().onStart?.());
    expect(onStarted).toHaveBeenCalledWith("take care", "auto");
    act(() => utterance().onError?.(new Error("unavailable")));
    expect(result.current.failed).toBe(false);
  });
});
