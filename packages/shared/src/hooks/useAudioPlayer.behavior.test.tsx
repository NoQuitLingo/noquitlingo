// @vitest-environment jsdom

import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useAudioPlayer } from "./useAudioPlayer";

describe("useAudioPlayer pending source", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps playback disabled until the preferred source is ready", async () => {
    const audio = document.createElement("audio");
    const pause = vi.fn();
    const play = vi.fn(async () => undefined);
    Object.defineProperties(audio, {
      pause: { configurable: true, value: pause },
      play: { configurable: true, value: play },
    });
    vi.stubGlobal(
      "Audio",
      vi.fn(function () {
        return audio;
      }),
    );

    const { result, rerender } = renderHook(
      ({ audioUrl, sourcePending }) =>
        useAudioPlayer({ audioUrl, sourcePending }),
      {
        initialProps: {
          audioUrl: "",
          sourcePending: true,
        },
      },
    );

    expect(result.current.state.isLoading).toBe(true);
    await act(async () => {
      await result.current.actions.play();
    });
    expect(play).not.toHaveBeenCalled();

    act(() => {
      audio.dispatchEvent(new Event("canplay"));
      audio.dispatchEvent(new Event("loadedmetadata"));
    });
    expect(result.current.state.isLoading).toBe(true);

    rerender({
      audioUrl: "https://example.test/episode.mp3",
      sourcePending: false,
    });

    await waitFor(() =>
      expect(audio.src).toBe("https://example.test/episode.mp3"),
    );
    expect(result.current.state.isLoading).toBe(true);
  });

  it("replaces a capturable element before returning to no-CORS playback", () => {
    const elements: HTMLAudioElement[] = [];
    vi.stubGlobal(
      "Audio",
      vi.fn(function () {
        const audio = document.createElement("audio");
        Object.defineProperty(audio, "pause", { value: vi.fn() });
        elements.push(audio);
        return audio;
      }),
    );
    const { result, rerender } = renderHook(
      ({ readable }) =>
        useAudioPlayer({
          audioUrl: readable
            ? "blob:download"
            : "https://publisher.test/audio.mp3",
          crossOrigin: readable ? "anonymous" : undefined,
        }),
      { initialProps: { readable: true } },
    );
    const capturedElement = result.current.audioRef.current;
    expect(capturedElement?.crossOrigin).toBe("anonymous");
    rerender({ readable: false });
    expect(result.current.audioRef.current).not.toBe(capturedElement);
    expect(result.current.audioRef.current?.crossOrigin).toBeNull();
    expect(result.current.audioRef.current?.src).toBe(
      "https://publisher.test/audio.mp3",
    );
    expect(capturedElement?.pause).toHaveBeenCalled();
    expect(elements).toHaveLength(2);
  });

  it("keeps the last timed word and catches the next row between coarse progress events", () => {
    vi.useFakeTimers();
    const audio = document.createElement("audio");
    Object.defineProperty(audio, "pause", { value: vi.fn() });
    vi.stubGlobal(
      "Audio",
      vi.fn(function () {
        return audio;
      }),
    );
    const segments = ["Yes", "Now"].map((text, index) => ({
      text,
      sentences: [text],
      index,
      startTime: index,
      endTime: index + 1,
      timedSpans: [
        {
          text_start: 0,
          text_end: 3,
          start_ms: index ? 1000 : 900,
          end_ms: index ? 1090 : 1000,
        },
      ],
    }));
    const { result, unmount } = renderHook(() =>
      useAudioPlayer({
        audioUrl: "blob:timed",
        segments,
        wordFocusEnabled: true,
        initialPlaybackRate: 2,
      }),
    );
    try {
      act(() => {
        audio.currentTime = 0.9;
        for (const event of ["canplay", "timeupdate", "play"])
          audio.dispatchEvent(new Event(event));
      });
      expect(result.current.state.activeSegmentIndex).toBe(0);
      audio.currentTime = 1.02;
      act(() => {
        vi.advanceTimersByTime(50);
      });
      expect(result.current.state.activeSegmentIndex).toBe(1);
      expect(result.current.state.currentTime).toBe(1.02);
    } finally {
      unmount();
      vi.useRealTimers();
    }
  });

  it("hands off playback before starting its audio element", async () => {
    const events: string[] = [];
    const audio = document.createElement("audio");
    Object.defineProperties(audio, {
      pause: { configurable: true, value: vi.fn() },
      play: {
        configurable: true,
        value: vi.fn(async () => {
          events.push("play");
        }),
      },
    });
    vi.stubGlobal(
      "Audio",
      vi.fn(function () {
        return audio;
      }),
    );

    const onBeforePlay = vi.fn(() => {
      events.push("handoff");
    });
    const { result } = renderHook(() =>
      useAudioPlayer({
        audioUrl: "https://example.test/intensive.mp3",
        onBeforePlay,
      }),
    );

    await act(async () => {
      await result.current.actions.play();
    });

    expect(onBeforePlay).toHaveBeenCalledOnce();
    expect(onBeforePlay).toHaveBeenCalledWith(audio);
    expect(events).toEqual(["handoff", "play"]);
  });
});
