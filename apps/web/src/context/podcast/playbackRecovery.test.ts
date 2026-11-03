import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createPodcastPlaybackRecoveryController,
  shouldAttemptAutoResume,
  shouldMarkResumePendingOnPause,
} from "./playbackRecovery";

describe("playbackRecovery", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("PodcastPlaybackRecoveryController", () => {
    it("keeps a policy failure terminal through native events and permits a new episode", () => {
      vi.useFakeTimers();
      const onRecoveryRequested = vi.fn();
      const controller = createPodcastPlaybackRecoveryController({
        onRecoveryRequested,
      });
      controller.dispatch({ type: "episode-started", positionSeconds: 0 });
      controller.dispatch({
        type: "media-error",
        positionSeconds: 0,
        reason: "insecure_audio_source",
      });
      for (const type of [
        "paused",
        "network-error",
        "manual-retry",
        "buffering",
      ] as const)
        controller.dispatch({ type, positionSeconds: 0 });
      vi.advanceTimersByTime(60_000);
      expect(controller.getSnapshot()).toMatchObject({
        phase: "failed",
        failureReason: "insecure_audio_source",
      });
      expect(onRecoveryRequested).not.toHaveBeenCalled();
      controller.dispatch({ type: "episode-started", positionSeconds: 0 });
      expect(controller.getSnapshot()).toMatchObject({
        phase: "loading",
        failureReason: null,
      });
      controller.dispose();
    });

    it("requests at most one automatic recovery for a network interruption", () => {
      const onRecoveryRequested = vi.fn();
      const controller = createPodcastPlaybackRecoveryController({
        onRecoveryRequested,
      });

      controller.dispatch({ type: "episode-started", positionSeconds: 12 });
      controller.dispatch({ type: "network-error", positionSeconds: 37 });

      expect(onRecoveryRequested).toHaveBeenCalledOnce();
      expect(onRecoveryRequested).toHaveBeenCalledWith({
        automatic: true,
        positionSeconds: 37,
        reason: "network-error",
      });
      expect(controller.getSnapshot()).toMatchObject({
        phase: "recovering",
        automaticAttemptsUsed: 1,
      });

      controller.dispatch({
        type: "recovery-source-assigned",
        positionSeconds: 37,
      });
      controller.dispatch({ type: "network-error", positionSeconds: 38 });

      expect(onRecoveryRequested).toHaveBeenCalledOnce();
      expect(controller.getSnapshot()).toMatchObject({
        phase: "failed",
        automaticAttemptsUsed: 1,
        failureReason: "network-error",
      });

      controller.dispose();
    });

    it("ignores duplicate errors from the failed source before replacement", () => {
      const onRecoveryRequested = vi.fn();
      const controller = createPodcastPlaybackRecoveryController({
        onRecoveryRequested,
      });

      controller.dispatch({ type: "episode-started", positionSeconds: 12 });
      controller.dispatch({ type: "network-error", positionSeconds: 37 });
      controller.dispatch({ type: "buffering", positionSeconds: 37 });
      controller.dispatch({ type: "network-error", positionSeconds: 37 });

      expect(onRecoveryRequested).toHaveBeenCalledOnce();
      expect(controller.getSnapshot()).toMatchObject({
        phase: "buffering",
        automaticAttemptsUsed: 1,
        failureReason: null,
      });

      controller.dispose();
    });

    it("resets the automatic recovery budget after a manual retry", () => {
      const onRecoveryRequested = vi.fn();
      const controller = createPodcastPlaybackRecoveryController({
        onRecoveryRequested,
      });

      controller.dispatch({ type: "episode-started", positionSeconds: 0 });
      controller.dispatch({ type: "network-error", positionSeconds: 10 });
      controller.dispatch({
        type: "recovery-source-assigned",
        positionSeconds: 10,
      });
      controller.dispatch({ type: "network-error", positionSeconds: 11 });
      expect(controller.getSnapshot().phase).toBe("failed");

      controller.dispatch({ type: "manual-retry", positionSeconds: 11 });
      controller.dispatch({ type: "network-error", positionSeconds: 12 });

      expect(onRecoveryRequested).toHaveBeenCalledTimes(2);
      expect(controller.getSnapshot()).toMatchObject({
        phase: "recovering",
        automaticAttemptsUsed: 1,
      });
      controller.dispose();
    });

    it("fails non-network media errors without automatic recovery", () => {
      const onRecoveryRequested = vi.fn();
      const controller = createPodcastPlaybackRecoveryController({
        onRecoveryRequested,
      });

      controller.dispatch({ type: "episode-started", positionSeconds: 0 });
      controller.dispatch({ type: "media-error", positionSeconds: 10 });

      expect(onRecoveryRequested).not.toHaveBeenCalled();
      expect(controller.getSnapshot()).toMatchObject({
        phase: "failed",
        automaticAttemptsUsed: 0,
        failureReason: "media-error",
      });
      controller.dispose();
    });

    it("recovers when reported playback stops making progress", () => {
      vi.useFakeTimers();
      const onRecoveryRequested = vi.fn();
      const controller = createPodcastPlaybackRecoveryController({
        onRecoveryRequested,
        silentStallTimeoutMs: 100,
      });

      controller.dispatch({ type: "episode-started", positionSeconds: 10 });
      controller.dispatch({ type: "playing", positionSeconds: 10 });
      vi.advanceTimersByTime(75);
      controller.dispatch({ type: "progress", positionSeconds: 10.5 });
      vi.advanceTimersByTime(99);

      expect(onRecoveryRequested).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1);

      expect(onRecoveryRequested).toHaveBeenCalledWith({
        automatic: true,
        positionSeconds: 10.5,
        reason: "silent-stall",
      });
      controller.dispose();
    });

    it("allows ordinary buffering but recovers after the buffer timeout", () => {
      vi.useFakeTimers();
      const onRecoveryRequested = vi.fn();
      const controller = createPodcastPlaybackRecoveryController({
        onRecoveryRequested,
        bufferingTimeoutMs: 200,
      });

      controller.dispatch({ type: "episode-started", positionSeconds: 20 });
      controller.dispatch({ type: "buffering", positionSeconds: 20 });
      vi.advanceTimersByTime(199);

      expect(onRecoveryRequested).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1);

      expect(onRecoveryRequested).toHaveBeenCalledWith({
        automatic: true,
        positionSeconds: 20,
        reason: "buffer-timeout",
      });
      controller.dispose();
    });

    it("does not extend continuous buffering when stalled repeats", () => {
      vi.useFakeTimers();
      const onRecoveryRequested = vi.fn();
      const controller = createPodcastPlaybackRecoveryController({
        onRecoveryRequested,
        bufferingTimeoutMs: 200,
      });

      controller.dispatch({ type: "episode-started", positionSeconds: 20 });
      controller.dispatch({ type: "buffering", positionSeconds: 20 });
      vi.advanceTimersByTime(150);
      controller.dispatch({ type: "buffering", positionSeconds: 20 });
      vi.advanceTimersByTime(50);

      expect(onRecoveryRequested).toHaveBeenCalledWith({
        automatic: true,
        positionSeconds: 20,
        reason: "buffer-timeout",
      });
      controller.dispose();
    });

    it("suspends liveness probes while paused or hidden", () => {
      vi.useFakeTimers();
      const onRecoveryRequested = vi.fn();
      const controller = createPodcastPlaybackRecoveryController({
        onRecoveryRequested,
        silentStallTimeoutMs: 100,
      });

      controller.dispatch({ type: "episode-started", positionSeconds: 30 });
      controller.dispatch({ type: "playing", positionSeconds: 30 });
      controller.dispatch({ type: "visibility-changed", hidden: true });
      vi.advanceTimersByTime(200);
      controller.dispatch({ type: "visibility-changed", hidden: false });
      controller.dispatch({ type: "paused", positionSeconds: 30 });
      vi.advanceTimersByTime(200);

      expect(onRecoveryRequested).not.toHaveBeenCalled();
      controller.dispose();
    });
  });

  describe("shouldMarkResumePendingOnPause", () => {
    it("returns true for unexpected pause during active playback", () => {
      expect(
        shouldMarkResumePendingOnPause({
          intendedToPlay: true,
          userInitiatedPause: false,
          audioEnded: false,
          currentTime: 42,
          duration: 180,
        }),
      ).toBe(true);
    });

    it("returns false for manual user pause", () => {
      expect(
        shouldMarkResumePendingOnPause({
          intendedToPlay: true,
          userInitiatedPause: true,
          audioEnded: false,
          currentTime: 42,
          duration: 180,
        }),
      ).toBe(false);
    });

    it("returns false when playback was not intended", () => {
      expect(
        shouldMarkResumePendingOnPause({
          intendedToPlay: false,
          userInitiatedPause: false,
          audioEnded: false,
          currentTime: 42,
          duration: 180,
        }),
      ).toBe(false);
    });

    it("returns false near the natural end of track", () => {
      expect(
        shouldMarkResumePendingOnPause({
          intendedToPlay: true,
          userInitiatedPause: false,
          audioEnded: false,
          currentTime: 179.4,
          duration: 180,
        }),
      ).toBe(false);
    });
  });

  describe("shouldAttemptAutoResume", () => {
    it("returns true when interrupted playback is waiting for foreground resume", () => {
      expect(
        shouldAttemptAutoResume({
          resumePending: true,
          intendedToPlay: true,
          audioPaused: true,
          documentHidden: false,
        }),
      ).toBe(true);
    });

    it("returns false when document is still hidden", () => {
      expect(
        shouldAttemptAutoResume({
          resumePending: true,
          intendedToPlay: true,
          audioPaused: true,
          documentHidden: true,
        }),
      ).toBe(false);
    });

    it("returns false when audio is already playing", () => {
      expect(
        shouldAttemptAutoResume({
          resumePending: true,
          intendedToPlay: true,
          audioPaused: false,
          documentHidden: false,
        }),
      ).toBe(false);
    });
  });
});
