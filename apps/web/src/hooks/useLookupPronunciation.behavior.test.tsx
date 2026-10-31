import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLookupPronunciation } from "./useLookupPronunciation";

const server = vi.hoisted(() => ({ play: vi.fn(), stop: vi.fn() }));
vi.mock("../utils/ttsAudio", () => ({
  TtsPlaybackSession: class {
    play = server.play;
    stop = server.stop;
  },
}));
vi.mock("../utils/actionFailureReporting", () => ({
  reportWebActionFailure: vi.fn(),
}));

class Utterance {
  constructor(public text: string) {}
  lang = "";
  voice: SpeechSynthesisVoice | null = null;
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
}
const deviceVoice = {
  lang: "en-US",
  localService: true,
} as SpeechSynthesisVoice;
const synthesis = {
  speak: vi.fn(),
  cancel: vi.fn(),
  getVoices: vi.fn(() => [
    { lang: "en-US", localService: false } as SpeechSynthesisVoice,
    deviceVoice,
  ]),
};
const options = { text: " take care ", enabled: true, scopeKey: "scene-a" };

beforeEach(() => {
  vi.clearAllMocks();
  server.play.mockResolvedValue({ audio: { onended: null, onerror: null } });
  vi.stubGlobal("speechSynthesis", synthesis);
  vi.stubGlobal("SpeechSynthesisUtterance", Utterance);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("lookup platform pronunciation", () => {
  it.each(["default", "edge", "deepgram", "worker"] as const)(
    "requests the selected server provider %s without platform speech",
    async (serverProvider) => {
      const onStarted = vi.fn();
      const { result } = renderHook(() =>
        useLookupPronunciation({
          ...options,
          source: "server",
          serverProvider,
          onStarted,
        }),
      );
      await act(async () => result.current.play());
      expect(server.play).toHaveBeenCalledWith(
        "take care",
        undefined,
        serverProvider === "default" ? {} : { provider: serverProvider },
      );
      expect(synthesis.speak).not.toHaveBeenCalled();
      expect(onStarted).toHaveBeenCalledWith("take care", "explicit");
      const handle = await server.play.mock.results[0].value;
      act(() => handle.audio.onended(new Event("ended")));
      expect(result.current.isPlaying).toBe(false);
    },
  );

  it("retires a pending server request when the synced source changes and ignores its late result", async () => {
    let release!: (value: unknown) => void;
    server.play.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const onStarted = vi.fn();
    const { result, rerender } = renderHook(
      (props) => useLookupPronunciation({ ...options, ...props, onStarted }),
      { initialProps: { source: "server" as "client" | "server" } },
    );
    await act(async () => result.current.play());
    rerender({ source: "client" });
    expect(server.stop).toHaveBeenCalled();
    await act(async () => release({ audio: { onended: null, onerror: null } }));
    expect(onStarted).not.toHaveBeenCalled();
    expect(result.current.isPlaying).toBe(false);
    act(() => result.current.play());
    expect(synthesis.speak).toHaveBeenCalledTimes(1);
  });

  it("keeps a failed server choice explicit rather than falling back to client speech", async () => {
    server.play.mockRejectedValueOnce(new Error("unavailable"));
    const { result } = renderHook(() =>
      useLookupPronunciation({ ...options, source: "server" }),
    );
    await act(async () => result.current.play());
    expect(result.current.failed).toBe(true);
    expect(synthesis.speak).not.toHaveBeenCalled();
  });

  it("keeps automatic quota denial quiet, explains explicit denial and allows a new attempt", async () => {
    const denied = Object.assign(new Error("AI unavailable"), {
      code: "usage.quota_exhausted",
      status: 429,
    });
    server.play.mockRejectedValueOnce(denied).mockRejectedValueOnce(denied);
    const { result } = renderHook(() =>
      useLookupPronunciation({ ...options, source: "server" }),
    );
    await act(async () => result.current.play("auto"));
    expect(result.current.failed).toBe(false);
    expect(result.current.failureDescriptor).toBeNull();
    await act(async () => result.current.play("auto"));
    expect(server.play).toHaveBeenCalledTimes(1);
    await act(async () => result.current.play());
    expect(result.current.failed).toBe(true);
    expect(result.current.failureDescriptor).toEqual({
      id: "errors:usage.quotaExhausted",
    });
    await act(async () => result.current.play());
    expect(result.current.isPlaying).toBe(true);
    expect(result.current.failureDescriptor).toBeNull();
  });

  it("speaks the whole phrase with an English device voice and observes actual start", () => {
    const onStarted = vi.fn();
    const { result } = renderHook(() =>
      useLookupPronunciation({ ...options, onStarted }),
    );
    act(() => result.current.play());
    const utterance = synthesis.speak.mock.calls[0][0] as Utterance;
    expect(utterance).toMatchObject({
      text: "take care",
      lang: "en-US",
      voice: deviceVoice,
    });
    expect(result.current.isPlaying).toBe(true);
    expect(onStarted).not.toHaveBeenCalled();
    act(() => utterance.onstart?.());
    expect(onStarted).toHaveBeenCalledWith("take care", "explicit");
    act(() => utterance.onend?.());
    expect(result.current.isPlaying).toBe(false);
  });

  it("cancels replay and scene replacement without accepting obsolete callbacks", () => {
    const { result, rerender, unmount } = renderHook(
      (props) => useLookupPronunciation(props),
      { initialProps: options },
    );
    act(() => result.current.play());
    const staleError = (synthesis.speak.mock.calls[0][0] as Utterance).onerror!;
    act(() => result.current.play());
    act(() => staleError({ error: "network" }));
    expect(result.current.failed).toBe(false);
    expect(result.current.isPlaying).toBe(true);
    expect(synthesis.cancel).toHaveBeenCalledTimes(1);
    rerender({ ...options, scopeKey: "scene-b" });
    expect(result.current.isPlaying).toBe(false);
    expect(synthesis.cancel).toHaveBeenCalledTimes(2);
    act(() => result.current.play());
    unmount();
    expect(synthesis.cancel).toHaveBeenCalledTimes(3);
  });

  it("does not let an obsolete inspector cancel a newer inspector", () => {
    const first = renderHook(() => useLookupPronunciation(options));
    act(() => first.result.current.play());
    const second = renderHook(() =>
      useLookupPronunciation({ ...options, text: "hello" }),
    );
    act(() => second.result.current.play());
    expect(synthesis.cancel).toHaveBeenCalledTimes(1);
    first.unmount();
    expect(synthesis.cancel).toHaveBeenCalledTimes(1);
    second.unmount();
    expect(synthesis.cancel).toHaveBeenCalledTimes(2);
  });

  it("reports unsupported speech without attempting a backend fallback", () => {
    vi.stubGlobal("speechSynthesis", undefined);
    const fetch = vi.spyOn(globalThis, "fetch");
    const { result } = renderHook(() => useLookupPronunciation(options));
    act(() => result.current.play());
    expect(result.current.failed).toBe(true);
    expect(result.current.isPlaying).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
  });

  it("respects automatic pronunciation admission and distinguishes its trigger", () => {
    const onStarted = vi.fn();
    const { result, rerender } = renderHook(
      (props) =>
        useLookupPronunciation({ ...props, autoPronounce: true, onStarted }),
      { initialProps: { ...options, enabled: false } },
    );
    expect(synthesis.speak).not.toHaveBeenCalled();
    rerender(options);
    act(() => (synthesis.speak.mock.calls[0][0] as Utterance).onstart?.());
    expect(onStarted).toHaveBeenCalledWith("take care", "auto");
    act(() =>
      (synthesis.speak.mock.calls[0][0] as Utterance).onerror?.({
        error: "network",
      }),
    );
    expect(result.current.failed).toBe(false);
  });
});
