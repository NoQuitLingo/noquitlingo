// @vitest-environment jsdom

import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useAudioPlayer } from "@lumoralingo/shared";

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
    expect(events).toEqual(["handoff", "play"]);
  });
});
