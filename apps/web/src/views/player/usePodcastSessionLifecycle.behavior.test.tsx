import { act, renderHook, waitFor } from "@testing-library/react";
import { authService } from "@noquitlingo/api";
import { useAudioPlayer } from "@noquitlingo/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContentBundle } from "../../components/content/types";

const mocks = vi.hoisted(() => ({
  savePositionLocal: vi.fn(),
  syncPosition: vi.fn(),
  syncCompletionPosition: vi.fn(),
  start: vi.fn(),
  end: vi.fn(),
  ingest: vi.fn(),
  dispose: vi.fn(),
}));

vi.mock("../../utils/localProgress", () => ({
  savePositionLocal: mocks.savePositionLocal,
  getDeviceId: () => "desktop",
  getDeviceType: () => "desktop",
}));
vi.mock("@noquitlingo/api", async (original) => {
  const api = await original<typeof import("@noquitlingo/api")>();
  return {
    ...api,
    podcastApi: {
      ...api.podcastApi,
      syncCompletionPosition: mocks.syncCompletionPosition,
    },
  };
});
vi.mock("../../api/podcast", () => ({ syncPosition: mocks.syncPosition }));
vi.mock("../../context/podcast/PodcastSessionTracker", () => ({
  PodcastSessionTracker: class {
    start = mocks.start;
    end = mocks.end;
    ingest = mocks.ingest;
    dispose = mocks.dispose;
    recordInteraction = vi.fn(async () => undefined);
    sendBeacon = vi.fn();
  },
}));

import { usePodcastSessionLifecycle } from "./usePodcastSessionLifecycle";

class TestAudio extends EventTarget {
  private source = "";
  get src() {
    return this.source;
  }
  set src(value: string) {
    this.source = value;
    if (!value) this.currentTime = 0;
  }
  preload = "";
  currentTime = 0;
  duration = 4436.976089;
  playbackRate = 1;
  paused = true;
  ended = false;
  readyState = 1;
  play = vi.fn(async () => {
    this.paused = false;
    this.ended = false;
    this.dispatchEvent(new Event("play"));
  });
  pause = vi.fn(() => {
    this.paused = true;
    this.dispatchEvent(new Event("pause"));
  });
}

const bundle: ContentBundle = {
  id: "podcast:42",
  source_type: "podcast",
  title: "Downloaded episode",
  blocks: [],
  metadata: { episode_id: 42, position_seconds: 0, duration_seconds: 4437 },
};

function renderPlayer(
  options: Pick<
    Parameters<typeof usePodcastSessionLifecycle>[0],
    "podcastAudioSource" | "desktopLocal"
  > = {},
  content = bundle,
) {
  return renderHook(() => {
    const player = useAudioPlayer({
      audioUrl:
        options.podcastAudioSource === "desktop-file"
          ? "blob:desktop-download"
          : "https://example.com/audio.mp3",
    });
    usePodcastSessionLifecycle({
      sourceType: "podcast",
      bundle: content,
      audioState: player.state,
      audioActions: player.actions,
      audioRef: player.audioRef,
      ...options,
    });
    return player;
  });
}

describe("intensive podcast progress", () => {
  let audio: TestAudio;
  beforeEach(() => {
    vi.clearAllMocks();
    authService.setSessionScope("podcast-completion-test");
    audio = new TestAudio();
    vi.stubGlobal("Audio", function () {
      return audio;
    });
    mocks.start.mockResolvedValue({ session_id: 1, session_token: "session" });
    mocks.end.mockResolvedValue(undefined);
    mocks.ingest.mockResolvedValue(undefined);
    mocks.syncPosition.mockResolvedValue({ success: true });
    mocks.syncCompletionPosition.mockResolvedValue({ success: true });
    mocks.savePositionLocal.mockImplementation(
      async (episodeId, position, playbackRate, isFinished) => ({
        episodeId,
        position,
        playbackRate,
        isFinished,
        timestamp: 1000,
        deviceId: "desktop",
        deviceType: "desktop",
      }),
    );
  });
  afterEach(() => {
    authService.setSessionScope(null);
    vi.unstubAllGlobals();
  });

  it.each([
    { mode: "connected", desktopLocal: false },
    { mode: "Local-Only", desktopLocal: true },
  ])(
    "checkpoints the live download on $mode exit before the audio is cleared",
    async ({ desktopLocal }) => {
      mocks.start.mockReturnValueOnce(new Promise(() => {}));
      const { result, unmount } = renderPlayer({
        podcastAudioSource: "desktop-file",
        desktopLocal,
      });
      await act(async () => {
        audio.dispatchEvent(new Event("loadedmetadata"));
        await result.current.actions.play();
      });
      // Back can happen between timeupdate events and before session start settles.
      audio.currentTime = 41.25;
      audio.playbackRate = 1.25;
      unmount();

      expect(audio.currentTime).toBe(0);
      expect(mocks.savePositionLocal).toHaveBeenCalledExactlyOnceWith(
        42,
        41.25,
        1.25,
        false,
        { desktopLocal, durationSeconds: 4437 },
      );
      if (desktopLocal) {
        await act(async () => {});
        expect(mocks.syncPosition).not.toHaveBeenCalled();
      } else {
        await waitFor(() =>
          expect(mocks.syncPosition).toHaveBeenCalledWith(
            42,
            expect.objectContaining({ position: 41.25 }),
          ),
        );
      }
    },
  );

  it.each([false, true])(
    "marks only the active cursor timer as periodic (Local-Only: %s)",
    async (desktopLocal) => {
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      const { result, unmount } = renderPlayer({ desktopLocal });
      try {
        await act(async () => {
          audio.dispatchEvent(new Event("loadedmetadata"));
          await result.current.actions.play();
        });
        act(() => {
          audio.currentTime = 37;
          audio.dispatchEvent(new Event("timeupdate"));
        });
        await act(() => vi.advanceTimersByTimeAsync(5000));
        expect(mocks.savePositionLocal).toHaveBeenCalledWith(42, 37, 1, false, {
          desktopLocal,
          durationSeconds: 4437,
          periodic: true,
        });
        if (desktopLocal) expect(mocks.syncPosition).not.toHaveBeenCalled();
        else
          expect(mocks.syncPosition).toHaveBeenCalledWith(
            42,
            expect.objectContaining({ position: 37 }),
            { periodic: true },
          );

        await act(async () => result.current.actions.pause());
        expect(mocks.savePositionLocal).toHaveBeenLastCalledWith(
          42,
          37,
          1,
          false,
          {
            desktopLocal,
            durationSeconds: 4437,
          },
        );
      } finally {
        unmount();
        vi.useRealTimers();
      }
    },
  );

  it.each([
    { savedPosition: 9, expectedStart: 9 },
    { savedPosition: 24, expectedStart: 0 },
  ])(
    "opens a completed Desktop download paused at $expectedStart",
    async ({ savedPosition, expectedStart }) => {
      audio.duration = 24;
      renderPlayer(
        { podcastAudioSource: "desktop-file" },
        {
          ...bundle,
          metadata: {
            episode_id: 42,
            position_seconds: savedPosition,
            duration_seconds: 60,
            is_finished: true,
          },
        },
      );
      await act(async () => audio.dispatchEvent(new Event("loadedmetadata")));

      expect(audio.currentTime).toBe(expectedStart);
      expect(audio.play).not.toHaveBeenCalled();
    },
  );

  it.each([
    { clock: 0, expected: 82 },
    { clock: 0.25, expected: 0.25 },
  ])(
    "resumes at autoplay only before the clock advances (time: $clock)",
    async ({ clock, expected }) => {
      renderPlayer(
        {},
        {
          ...bundle,
          metadata: { ...bundle.metadata, position_seconds: 82 },
        },
      );
      await act(async () => {
        audio.dispatchEvent(new Event("loadedmetadata"));
        await audio.play();
        // The first timeupdate may not have reached React yet.
        audio.currentTime = clock;
      });
      expect(audio.currentTime).toBe(expected);
    },
  );

  it("does not checkpoint a download that was only opened", () => {
    const { unmount } = renderPlayer({ podcastAudioSource: "desktop-file" });
    audio.currentTime = 120;
    unmount();
    expect(mocks.savePositionLocal).not.toHaveBeenCalled();
  });

  it("does not checkpoint into a retired download owner after switching away and back", async () => {
    const { result, unmount } = renderPlayer({
      podcastAudioSource: "desktop-file",
    });
    await act(async () => {
      await result.current.actions.play();
    });
    audio.currentTime = 30;
    authService.setSessionScope("other-account");
    authService.setSessionScope("podcast-completion-test");
    unmount();
    expect(mocks.savePositionLocal).not.toHaveBeenCalled();
  });

  it("records completion on the replacement audio when a Desktop download resolves after the transcript", async () => {
    const pending = audio;
    const { result, rerender } = renderHook(
      (ready: boolean) => {
        const player = useAudioPlayer({
          audioUrl: ready ? "blob:desktop-download" : "",
          sourcePending: !ready,
          crossOrigin: ready ? "anonymous" : undefined,
        });
        usePodcastSessionLifecycle({
          sourceType: "podcast",
          bundle,
          audioState: player.state,
          audioActions: player.actions,
          audioRef: player.audioRef,
          podcastAudioSource: ready ? "desktop-file" : null,
        });
        return player;
      },
      { initialProps: false },
    );
    audio = new TestAudio();
    rerender(true);
    await act(async () => {
      pending.dispatchEvent(new Event("ended"));
      audio.dispatchEvent(new Event("loadedmetadata"));
      await result.current.actions.play();
    });
    expect(mocks.syncCompletionPosition).not.toHaveBeenCalled();
    act(() => result.current.actions.setPlaybackRate(1.5));
    await act(async () => {
      audio.currentTime = audio.duration;
      audio.paused = true;
      audio.ended = true;
      audio.dispatchEvent(new Event("ended"));
    });
    expect(mocks.syncCompletionPosition).toHaveBeenCalledExactlyOnceWith(
      42,
      expect.objectContaining({
        position_seconds: audio.duration,
        playback_rate: 1.5,
      }),
    );
  });

  it("persists native completion independently of a missing listening session", async () => {
    mocks.start.mockRejectedValue(new Error("session unavailable"));
    const { result } = renderPlayer();
    await act(async () => {
      audio.dispatchEvent(new Event("loadedmetadata"));
      await result.current.actions.play();
    });
    await waitFor(() => expect(mocks.start).toHaveBeenCalled());
    // A final timeupdate is not guaranteed before the native ended event.
    await act(async () => {
      audio.currentTime = audio.duration;
      audio.paused = true;
      audio.ended = true;
      audio.dispatchEvent(new Event("ended"));
    });
    await waitFor(() =>
      expect(mocks.syncCompletionPosition).toHaveBeenCalledWith(
        42,
        expect.objectContaining({
          position_seconds: audio.duration,
          duration_seconds: 4437,
        }),
      ),
    );
    expect(mocks.savePositionLocal).toHaveBeenCalledWith(
      42,
      audio.duration,
      1,
      true,
      {
        desktopLocal: false,
        durationSeconds: 4437,
      },
    );
  });

  it("saves completion even if local progress storage is unavailable", async () => {
    mocks.savePositionLocal.mockResolvedValue(undefined);
    renderPlayer();
    await act(async () => {
      audio.currentTime = audio.duration;
      audio.paused = true;
      audio.ended = true;
      audio.dispatchEvent(new Event("ended"));
    });
    await waitFor(() =>
      expect(mocks.syncCompletionPosition).toHaveBeenCalledWith(
        42,
        expect.objectContaining({
          position_seconds: audio.duration,
          device_id: "desktop",
        }),
      ),
    );
    expect(mocks.end).not.toHaveBeenCalled();
  });

  it("records one completion when active playback enters the final five seconds and then ends", async () => {
    const { result } = renderPlayer();
    await act(async () => {
      audio.dispatchEvent(new Event("loadedmetadata"));
      await result.current.actions.play();
    });
    await act(async () => {
      audio.currentTime = audio.duration - 4;
      audio.dispatchEvent(new Event("timeupdate"));
    });
    await waitFor(() =>
      expect(mocks.syncCompletionPosition).toHaveBeenCalledOnce(),
    );
    expect(mocks.end).toHaveBeenCalledWith(true);
    await act(async () => {
      audio.currentTime = audio.duration;
      audio.paused = true;
      audio.ended = true;
      audio.dispatchEvent(new Event("ended"));
    });
    expect(mocks.syncCompletionPosition).toHaveBeenCalledOnce();
  });

  it("can track a replay after a previous completion", async () => {
    const { result } = renderPlayer();
    await act(async () => {
      audio.dispatchEvent(new Event("loadedmetadata"));
      await result.current.actions.play();
    });
    await act(async () => {
      audio.currentTime = audio.duration;
      audio.paused = true;
      audio.ended = true;
      audio.dispatchEvent(new Event("ended"));
    });
    await waitFor(() =>
      expect(mocks.syncCompletionPosition).toHaveBeenCalledOnce(),
    );
    await act(async () => {
      result.current.actions.seekTo(20);
    });
    await act(async () => {
      await result.current.actions.play();
    });
    await waitFor(() => expect(mocks.start).toHaveBeenCalledTimes(2));
  });

  it("does not sync a completion into a newly activated account after a local save wait", async () => {
    let finish!: (value: unknown) => void;
    mocks.savePositionLocal.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    renderPlayer();
    await act(async () => {
      audio.dispatchEvent(new Event("ended"));
    });
    authService.setSessionScope("other-account");
    await act(async () =>
      finish({
        position: audio.duration,
        timestamp: 1000,
        deviceId: "desktop",
        deviceType: "desktop",
        playbackRate: 1,
      }),
    );
    expect(mocks.syncCompletionPosition).not.toHaveBeenCalled();
  });

  it("does not treat a paused seek near the end as completion", async () => {
    const { result } = renderPlayer();
    await act(async () => {
      audio.dispatchEvent(new Event("loadedmetadata"));
      await result.current.actions.play();
    });
    await act(async () => {
      result.current.actions.pause();
      result.current.actions.seekTo(audio.duration - 0.1);
    });
    expect(mocks.end).not.toHaveBeenCalledWith(true);
    expect(
      mocks.savePositionLocal.mock.calls.some((call) => call[3] === true),
    ).toBe(false);
  });
});
