import { createRef } from "react";
import {
  act,
  cleanup,
  render,
  renderHook,
} from "@testing-library/react-native";
import { AppState, type AppStateStatus } from "react-native";
import { ReadingMarkerPronunciation } from "../features/reading/ReadingMarkerPronunciation";
import { useLookupPronunciation } from "./useLookupPronunciation";

const mockServer = {
  play: jest.fn(),
  stop: jest.fn().mockResolvedValue(undefined),
};
const mockClient = { play: jest.fn(), stop: jest.fn() };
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
jest.mock("../services/NanoSpeechService", () => ({
  nativeNanoPreparation: {
    getStatus: () => "ready",
    subscribe: () => () => undefined,
    retry: jest.fn().mockResolvedValue(true),
  },
  NanoPlaybackSession: class {
    play(...args: unknown[]) {
      return mockClient.play(...args);
    }
    stop() {
      return mockClient.stop();
    }
  },
}));
jest.mock("@noquitlingo/store", () => {
  const settings = {
    lookupPronunciationClientVoice: "eleanor",
    lookupPronunciationSource: "server",
    lookupPronunciationServerProvider: "edge",
  };
  return {
    useSettingsStore: (select: (state: typeof settings) => unknown) =>
      select(settings),
  };
});
jest.mock("../utils/mobileActionFailure", () => ({
  reportMobileActionFailure: jest.fn(),
}));
const listeners = new Set<(state: AppStateStatus) => void>();
const options = { text: " take care ", enabled: true, scopeKey: "scene-a" };
beforeEach(() => {
  jest.clearAllMocks();
  mockClient.play.mockResolvedValue(undefined);
  mockServer.play.mockResolvedValue(undefined);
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
  it.each(["client", "server"] as const)(
    "blocks %s automatic and explicit playback for unsupported material",
    async (source) => {
      const { result } = renderHook(() =>
        useLookupPronunciation({
          ...options,
          source,
          learningLanguage: null,
          autoPronounce: true,
        }),
      );
      await act(async () => result.current.play());
      expect(result.current.hasVoice).toBe(false);
      expect(mockClient.play).not.toHaveBeenCalled();
      expect(mockServer.play).not.toHaveBeenCalled();
    },
  );
  it.each(["default", "edge", "deepgram", "worker"] as const)(
    "uses server provider %s rather than Nano",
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
        serverProvider === "default"
          ? { language: "en" }
          : { provider: serverProvider, language: "en" },
        expect.any(Function),
      );
      expect(mockClient.play).not.toHaveBeenCalled();
      expect(onStarted).toHaveBeenCalledWith("take care", "explicit");
      act(() => mockServer.play.mock.calls[0][2]());
      expect(result.current.isPlaying).toBe(false);
    },
  );
  it("cancels a pending server utterance when the synced source changes", async () => {
    let release!: () => void;
    mockServer.play.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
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
    await act(async () => release());
    expect(onStarted).not.toHaveBeenCalled();
    await act(async () => result.current.play());
    expect(mockClient.play).toHaveBeenCalledTimes(1);
  });
  it("does not fall back to Nano after a failed server request", async () => {
    mockServer.play.mockRejectedValueOnce(new Error("unavailable"));
    const { result } = renderHook(() =>
      useLookupPronunciation({ ...options, source: "server" }),
    );
    await act(async () => result.current.play());
    expect(result.current.failed).toBe(true);
    expect(mockClient.play).not.toHaveBeenCalled();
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
  it("speaks the complete selection with Nano and observes start and completion", async () => {
    const onStarted = jest.fn();
    const { result } = renderHook(() =>
      useLookupPronunciation({ ...options, onStarted }),
    );
    await act(async () => result.current.play());
    expect(mockClient.play).toHaveBeenCalledWith(
      "take care",
      "eleanor",
      expect.any(Function),
    );
    expect(onStarted).toHaveBeenCalledWith("take care", "explicit");
    act(() => mockClient.play.mock.calls[0][2]());
    expect(result.current.isPlaying).toBe(false);
  });
  it("ignores a cancelled generation when a newer replay has started", async () => {
    let release!: () => void;
    mockClient.play.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const onStarted = jest.fn();
    const { result, rerender } = renderHook(
      (props: typeof options) =>
        useLookupPronunciation({ ...props, onStarted }),
      { initialProps: options },
    );
    await act(async () => result.current.play());
    await act(async () => result.current.play());
    await act(async () => release());
    expect(onStarted).toHaveBeenCalledTimes(1);
    expect(result.current.isPlaying).toBe(true);
    const staleEnd = mockClient.play.mock.calls[0][2];
    rerender({ ...options, scopeKey: "scene-b" });
    act(() => staleEnd());
    expect(result.current.failed).toBe(false);
    expect(result.current.isPlaying).toBe(false);
  });
  it("retires background speech and ignores late callbacks without cancelling a new owner", async () => {
    const first = renderHook(() => useLookupPronunciation(options));
    await act(async () => first.result.current.play());
    const staleEnd = mockClient.play.mock.calls[0][2];
    await act(async () =>
      listeners.forEach((listener) => listener("background")),
    );
    expect(first.result.current.isPlaying).toBe(false);
    act(() => staleEnd());
    expect(first.result.current.failed).toBe(false);
    const second = renderHook(() =>
      useLookupPronunciation({ ...options, text: "hello" }),
    );
    await act(async () => second.result.current.play());
    const stops = mockClient.stop.mock.calls.length;
    first.unmount();
    await act(async () => undefined);
    expect(mockClient.stop).toHaveBeenCalledTimes(stops);
  });
  it("keeps Nano errors recoverable without requesting server speech", async () => {
    mockClient.play.mockRejectedValueOnce(new Error("unavailable"));
    const { result } = renderHook(() => useLookupPronunciation(options));
    await act(async () => result.current.play());
    expect(result.current.failed).toBe(true);
    expect(result.current.isPlaying).toBe(false);
    expect(mockServer.play).not.toHaveBeenCalled();
  });
  it("plays the marker tap with the selected provider and does not replay on re-entry", async () => {
    const playMarkerTerm = createRef<(text: string) => void>();
    const readerAudio = (enabled: boolean) => (
      <ReadingMarkerPronunciation
        ref={playMarkerTerm}
        enabled={enabled}
        sourceId="epub:book:1"
      />
    );
    const { rerender } = render(readerAudio(true));

    await act(async () => playMarkerTerm.current?.("Glass house"));
    expect(mockServer.play).toHaveBeenCalledWith(
      "Glass house",
      { provider: "edge", language: "en" },
      expect.any(Function),
    );
    expect(mockClient.play).not.toHaveBeenCalled();

    rerender(readerAudio(false));
    expect(mockServer.stop).toHaveBeenCalledTimes(1);
    await act(async () => playMarkerTerm.current?.("Another term"));
    rerender(readerAudio(true));
    await act(async () => undefined);
    expect(mockServer.play).toHaveBeenCalledTimes(1);
  });

  it("gates automatic pronunciation and keeps automatic failures non-blocking", async () => {
    const onStarted = jest.fn();
    const { result, rerender } = renderHook(
      (props: typeof options) =>
        useLookupPronunciation({ ...props, autoPronounce: true, onStarted }),
      { initialProps: { ...options, enabled: false } },
    );
    expect(mockClient.play).not.toHaveBeenCalled();
    rerender(options);
    await act(async () => undefined);
    expect(onStarted).toHaveBeenCalledWith("take care", "auto");
    mockClient.play.mockRejectedValueOnce(new Error("unavailable"));
    await act(async () => result.current.play("auto"));
    expect(result.current.failed).toBe(false);
  });
});
