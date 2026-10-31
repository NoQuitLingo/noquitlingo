// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { requestAudioMock, audioPlayMock } = vi.hoisted(() => ({
  requestAudioMock: vi.fn(),
  audioPlayMock: vi.fn(async () => undefined),
}));

vi.mock("../../utils/ttsAudio", () => ({
  requestAuthenticatedTtsAudio: requestAudioMock,
}));

import { useVoiceTtsPlayback } from "./useVoiceTtsPlayback";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((fulfill) => {
    resolve = fulfill;
  });
  return { promise, resolve };
}

describe("useVoiceTtsPlayback", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(globalThis.URL, "createObjectURL", {
      configurable: true,
      value: vi.fn((blob: Blob) => `blob:${blob.size}`),
    });
    Object.defineProperty(globalThis.URL, "revokeObjectURL", {
      configurable: true,
      value: vi.fn(),
    });
    Object.defineProperty(globalThis, "Audio", {
      configurable: true,
      value: class MockAudio {
        playbackRate = 1;
        paused = false;
        onended: (() => void) | null = null;
        onerror: ((event: Event) => void) | null = null;
        pause = vi.fn();
        play = audioPlayMock;
      },
    });
  });

  it("keeps cached playback and lets the backend reject new synthesis without blocking a later user action", async () => {
    requestAudioMock
      .mockResolvedValueOnce(new Blob(["audio"]))
      .mockRejectedValueOnce({ code: "usage.quota_exhausted" })
      .mockResolvedValueOnce(new Blob(["new audio"]));
    const { result } = renderHook(() => useVoiceTtsPlayback());
    await act(async () => result.current.speak("already generated"));
    await act(async () => result.current.speak("new paid request"));
    expect(result.current.playbackError?.id).toBe(
      "errors:usage.quotaExhausted",
    );
    await act(async () => result.current.speak("already generated"));
    expect(requestAudioMock).toHaveBeenCalledTimes(2);
    expect(audioPlayMock).toHaveBeenCalledTimes(2);
    await act(async () => result.current.speak("new paid request"));
    expect(requestAudioMock).toHaveBeenCalledTimes(3);
    expect(result.current.playbackError).toBeNull();
  });

  it("aborts and ignores a stale synthesis request", async () => {
    const first = deferred<Blob>();
    const second = deferred<Blob>();
    requestAudioMock
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const { result } = renderHook(() => useVoiceTtsPlayback());

    let firstSpeak!: Promise<void>;
    let secondSpeak!: Promise<void>;
    await act(async () => {
      firstSpeak = result.current.speak("first");
      secondSpeak = result.current.speak("second");
    });

    const firstSignal = requestAudioMock.mock.calls[0]?.[2] as AbortSignal;
    expect(firstSignal.aborted).toBe(true);

    await act(async () => {
      first.resolve(new Blob(["old"]));
      second.resolve(new Blob(["new"]));
      await Promise.all([firstSpeak, secondSpeak]);
    });

    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
  });

  it("aborts an in-flight synthesis request on unmount", async () => {
    const pending = deferred<Blob>();
    requestAudioMock.mockReturnValue(pending.promise);
    const { result, unmount } = renderHook(() => useVoiceTtsPlayback());

    await act(async () => {
      void result.current.speak("pending");
    });
    const signal = requestAudioMock.mock.calls[0]?.[2] as AbortSignal;

    unmount();

    expect(signal.aborted).toBe(true);
  });
});
