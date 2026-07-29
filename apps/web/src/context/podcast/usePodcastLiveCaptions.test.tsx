// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { usePodcastLiveCaptions } from "./usePodcastLiveCaptions";

const liveCaptionMocks = vi.hoisted(() => ({
  getContentPlayerBundle: vi.fn(),
  controllerConstructed: vi.fn(),
  controllerDispose: vi.fn(async () => undefined),
}));

vi.mock("../../api/contentPlayer", () => ({
  getContentPlayerBundle: liveCaptionMocks.getContentPlayerBundle,
}));

vi.mock("./PodcastRealtimeCaptionController", () => ({
  PodcastRealtimeCaptionController: class {
    constructor(options: unknown) {
      liveCaptionMocks.controllerConstructed(options);
    }

    start = vi.fn(async () => undefined);
    stop = vi.fn(async () => undefined);
    dispose = liveCaptionMocks.controllerDispose;
    pause = vi.fn();
    resume = vi.fn();
  },
}));

vi.mock("../../utils/backendEndpoint", () => ({
  resolveWsUrl: () => "ws://captions.test/api/realtime-captions/ws",
}));

describe("usePodcastLiveCaptions", () => {
  beforeEach(() => {
    liveCaptionMocks.getContentPlayerBundle.mockReset();
    liveCaptionMocks.controllerConstructed.mockReset();
    liveCaptionMocks.controllerDispose.mockReset();
    liveCaptionMocks.controllerDispose.mockResolvedValue(undefined);
  });

  it("discards a prepared-caption load after the active episode changes", async () => {
    let resolveBundle!: (value: unknown) => void;
    liveCaptionMocks.getContentPlayerBundle.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveBundle = resolve;
        }),
    );
    const audioRef = {
      current: {
        currentTime: 0,
        paused: false,
      } as HTMLAudioElement,
    };
    const addToast = vi.fn();
    const { result } = renderHook(() =>
      usePodcastLiveCaptions({
        audioRef,
        realtimeCaptionProvider: "",
        realtimeCaptionWsUrl: "",
        addToast,
      }),
    );

    await act(async () => {
      await result.current.actions.prepareForEpisode(1);
      result.current.actions.setAudioSource(
        "desktop-file",
        "lumoralingo-media://local-audio/episode-1.mp3",
      );
    });

    let firstStart!: Promise<void>;
    await act(async () => {
      firstStart = result.current.actions.start();
      await Promise.resolve();
    });
    const requestSignal =
      liveCaptionMocks.getContentPlayerBundle.mock.calls[0]?.at(3)
        ?.signal as AbortSignal;

    await act(async () => {
      await result.current.actions.prepareForEpisode(2);
    });
    expect(requestSignal.aborted).toBe(true);

    await act(async () => {
      resolveBundle({
        blocks: [
          {
            type: "audio_segment",
            text: "Stale caption",
            start_time: 0,
            end_time: 5,
          },
        ],
      });
      await firstStart;
    });

    expect(liveCaptionMocks.controllerConstructed).not.toHaveBeenCalled();
    expect(result.current.data.liveCaptions).toMatchObject({
      source: null,
      status: "idle",
      partialText: "",
    });
  });
});
