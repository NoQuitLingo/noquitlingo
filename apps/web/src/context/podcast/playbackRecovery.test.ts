import { describe, expect, it } from "vitest";
import {
  shouldAttemptAutoResume,
  shouldMarkResumePendingOnPause,
} from "./playbackRecovery";

describe("playbackRecovery", () => {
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
