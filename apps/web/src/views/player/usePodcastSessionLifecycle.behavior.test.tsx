import { act, renderHook, waitFor } from "@testing-library/react";
import { authService } from "@lumoralingo/api";
import { useAudioPlayer } from "@lumoralingo/shared";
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
vi.mock("@lumoralingo/api", async (original) => {
  const api = await original<typeof import("@lumoralingo/api")>();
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
  src = "";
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

function renderPlayer() {
  return renderHook(() => {
    const player = useAudioPlayer({
      audioUrl: "https://example.com/audio.mp3",
    });
    usePodcastSessionLifecycle({
      sourceType: "podcast",
      bundle,
      audioState: player.state,
      audioActions: player.actions,
      audioRef: player.audioRef,
    });
    return player;
  });
}

describe("intensive podcast completion", () => {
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
