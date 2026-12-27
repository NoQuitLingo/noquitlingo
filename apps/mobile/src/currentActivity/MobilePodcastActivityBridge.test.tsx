import React from "react";
import { act, cleanup, render } from "@testing-library/react-native/pure";
import { usePodcastStore } from "@noquitlingo/store";
import {
  createCurrentActivityTestProbe,
  podcastTaskActivity,
} from "@noquitlingo/shared/current-activity";
import { podcastApi } from "@noquitlingo/api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MobilePodcastActivityBridge } from "./MobilePodcastActivityBridge";
import {
  publishPodcastPlaybackContextSnapshot,
  resetPodcastPlaybackContextSnapshot,
} from "../features/podcast/podcastPlaybackContextSnapshot";
import {
  clearMobilePodcastActivityMetadataForTest,
  setMobilePodcastActivityMetadata,
} from "./mobilePodcastActivityMetadata";

const activityProbe = createCurrentActivityTestProbe();
const episode = {
  id: 41,
  guid: "episode-41",
  title: "Authoritative episode",
  feed_title: "Activity feed",
  audio_url: "https://example.test/41.mp3",
  transcript_status: "completed",
  position_seconds: 30,
  duration_seconds: 120,
  is_finished: false,
};

function recentItem(type: string) {
  return activityProbe.getContext().recent.find((entry) => entry.type === type);
}

describe("MobilePodcastActivityBridge", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    activityProbe.clear();
    clearMobilePodcastActivityMetadataForTest();
    resetPodcastPlaybackContextSnapshot();
    usePodcastStore.setState({
      currentEpisode: episode,
      isPlaying: false,
      position: 30_000,
      duration: 120_000,
      playbackRate: 1,
      isBuffering: false,
      playbackError: null,
    });
  });

  afterEach(() => {
    cleanup();
    activityProbe.clear();
    clearMobilePodcastActivityMetadataForTest();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("does not overlap slow transcription reconciliation, including a task-set restart", async () => {
    let resolve!: (value: null) => void;
    const jobRequest = vi
      .spyOn(podcastApi, "getCurrentTranscriptionJob")
      .mockImplementation(
        () =>
          new Promise((done) => {
            resolve = done;
          }),
      );
    const episodeRequest = vi
      .spyOn(podcastApi, "getEpisodesBatch")
      .mockResolvedValue([]);
    const task = {
      taskId: "poll-first",
      platform: "mobile" as const,
      sourceId: "test:poll",
      resource: { type: "podcast_episode" as const, id: "41" },
      executor: "server" as const,
      stage: "queued" as const,
    };
    podcastTaskActivity.transcriptionStarted(task);
    render(<MobilePodcastActivityBridge />);
    expect(jobRequest).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(jobRequest).toHaveBeenCalledTimes(1);
    act(() =>
      podcastTaskActivity.transcriptionStarted({
        ...task,
        taskId: "poll-second",
        resource: { ...task.resource, id: "42" },
      }),
    );
    expect(jobRequest).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolve(null);
    });
    expect(episodeRequest).not.toHaveBeenCalled(); // Disposed generation cannot publish.
    jobRequest.mockResolvedValue(null);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(jobRequest).toHaveBeenCalledTimes(3); // Both current tasks, once each.
    expect(episodeRequest).toHaveBeenCalledTimes(2);
  });

  it("projects authoritative playback state and confirmed transitions", () => {
    render(<MobilePodcastActivityBridge />);

    expect(activityProbe.getContext().ongoing.companions).toContainEqual(
      expect.objectContaining({
        activity: "listening",
        resource: expect.objectContaining({ id: "41" }),
        state: expect.objectContaining({
          type: "podcast_playback",
          playback: expect.objectContaining({
            isPlaying: false,
            positionSec: 30,
            playbackRate: 1,
          }),
        }),
      }),
    );

    act(() => usePodcastStore.getState().setIsPlaying(true));
    expect(recentItem("podcast.playback_started.v1")).toBeDefined();

    act(() => usePodcastStore.getState().setRate(1.5));
    expect(recentItem("podcast.playback_rate_changed.v1")).toMatchObject({
      payload: { rate: 1.5 },
    });

    act(() => usePodcastStore.getState().setProgress(10_000, 120_000));
    expect(recentItem("media.playback_rewound.v1")).toMatchObject({
      payload: expect.objectContaining({
        fromSec: 30,
        toSec: 10,
        trigger: "native",
      }),
    });

    act(() => usePodcastStore.getState().setIsPlaying(false));
    expect(recentItem("podcast.playback_paused.v1")).toBeUndefined();
    act(() => vi.advanceTimersByTime(100));
    expect(recentItem("podcast.playback_paused.v1")).toBeDefined();
  });

  it("reuses queue preparation across ticks and observes paused context changes", () => {
    const readFeed = vi.fn(() => "Queued feed");
    const queuedEpisode = {
      ...episode,
      id: 42,
      get feed_title() {
        return readFeed();
      },
    };
    publishPodcastPlaybackContextSnapshot({
      mode: "playlist",
      playlistId: "first",
      queue: [episode, queuedEpisode],
    });
    render(<MobilePodcastActivityBridge />);
    expect(readFeed).toHaveBeenCalledTimes(1);
    readFeed.mockClear();
    for (let tick = 1; tick <= 7; tick++) {
      act(() =>
        usePodcastStore.getState().setProgress(30_000 + tick * 250, 120_000),
      );
    }
    expect(readFeed).not.toHaveBeenCalled();
    expect(activityProbe.getContext().ongoing.companions).toContainEqual(
      expect.objectContaining({
        state: expect.objectContaining({
          playback: expect.objectContaining({ positionSec: 31 }),
          queue: expect.objectContaining({ itemCount: 2, currentIndex: 0 }),
        }),
      }),
    );

    act(() =>
      publishPodcastPlaybackContextSnapshot({
        mode: "playlist",
        playlistId: "replacement",
        queue: [queuedEpisode, episode],
      }),
    );
    expect(readFeed).toHaveBeenCalledTimes(1);
    expect(activityProbe.getContext().ongoing.companions).toContainEqual(
      expect.objectContaining({
        state: expect.objectContaining({
          playbackSource: expect.objectContaining({ id: "replacement" }),
          queue: expect.objectContaining({ itemCount: 2, currentIndex: 1 }),
        }),
      }),
    );
    readFeed.mockClear();
    act(() => usePodcastStore.getState().setEpisode(queuedEpisode));
    expect(activityProbe.getContext().ongoing.companions).toContainEqual(
      expect.objectContaining({
        state: expect.objectContaining({
          queue: expect.objectContaining({ currentIndex: 0 }),
        }),
      }),
    );

    act(() => resetPodcastPlaybackContextSnapshot());
    expect(activityProbe.getContext().ongoing.companions).toContainEqual(
      expect.objectContaining({
        state: expect.objectContaining({
          playbackSource: expect.objectContaining({ mode: "single" }),
          queue: expect.objectContaining({ itemCount: 1 }),
        }),
      }),
    );
  });

  it("does not cancel pause confirmation on unrelated renders", () => {
    usePodcastStore.setState({ isPlaying: true });
    render(<MobilePodcastActivityBridge />);
    act(() => usePodcastStore.getState().setIsPlaying(false));
    act(() => vi.advanceTimersByTime(50));
    act(() => usePodcastStore.getState().setProgress(30_100, 120_000));
    act(() =>
      setMobilePodcastActivityMetadata({
        currentFeed: { title: "Updated feed" },
      }),
    );
    act(() => vi.advanceTimersByTime(50));
    expect(recentItem("podcast.playback_paused.v1")).toMatchObject({
      payload: expect.objectContaining({ positionSec: 30.1 }),
    });
  });

  it("cancels pause confirmation on unmount", () => {
    usePodcastStore.setState({ isPlaying: true });
    const view = render(<MobilePodcastActivityBridge />);
    act(() => usePodcastStore.getState().setIsPlaying(false));
    view.unmount();
    act(() => vi.advanceTimersByTime(100));
    expect(recentItem("podcast.playback_paused.v1")).toBeUndefined();
  });

  it("records completion without manufacturing a pause", () => {
    usePodcastStore.setState({ isPlaying: true });
    render(<MobilePodcastActivityBridge />);

    act(() => {
      usePodcastStore.setState({ isPlaying: false });
      usePodcastStore.getState().setEpisode({
        ...episode,
        is_finished: true,
        position_seconds: 120,
      });
      usePodcastStore.getState().setProgress(120_000, 120_000);
    });
    act(() => vi.advanceTimersByTime(100));

    expect(recentItem("podcast.playback_completed.v1")).toBeDefined();
    expect(recentItem("podcast.playback_paused.v1")).toBeUndefined();
  });

  it("publishes Live CC state and facts without provider error text", () => {
    render(<MobilePodcastActivityBridge />);

    act(() =>
      setMobilePodcastActivityMetadata({
        liveCaptions: {
          enabled: false,
          status: "connecting",
          source: "realtime",
        },
      }),
    );
    expect(recentItem("podcast.live_captions_activated.v1")).toBeUndefined();

    act(() =>
      setMobilePodcastActivityMetadata({
        liveCaptions: {
          enabled: true,
          status: "listening",
          source: "realtime",
          partialText: "A bounded current caption",
        },
      }),
    );
    expect(recentItem("podcast.live_captions_activated.v1")).toMatchObject({
      payload: { status: "listening", source: "realtime" },
    });

    act(() =>
      setMobilePodcastActivityMetadata({
        liveCaptions: {
          enabled: true,
          status: "paused",
          source: "realtime",
        },
      }),
    );
    expect(recentItem("podcast.live_captions_paused.v1")).toBeUndefined();

    act(() =>
      setMobilePodcastActivityMetadata({
        liveCaptions: {
          enabled: true,
          status: "listening",
          source: "realtime",
        },
      }),
    );
    expect(
      activityProbe
        .getContext()
        .recent.filter(
          (item) => item.type === "podcast.live_captions_activated.v1",
        ),
    ).toHaveLength(1);

    act(() =>
      setMobilePodcastActivityMetadata({
        liveCaptions: {
          enabled: false,
          status: "error",
          source: "realtime",
        },
      }),
    );
    expect(recentItem("podcast.live_captions_failed.v1")).toBeUndefined();
    expect(JSON.stringify(activityProbe.getContext())).not.toContain(
      "provider error",
    );
  });
});
