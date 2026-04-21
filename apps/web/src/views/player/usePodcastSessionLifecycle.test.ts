import { describe, expect, it } from "vitest";

import {
  resolvePodcastInitialSeekPosition,
  shouldHeartbeatPodcastSession,
} from "./usePodcastSessionLifecycle";

describe("resolvePodcastInitialSeekPosition", () => {
  it("resumes intensive playback from a mid-track position even after the episode was previously finished", () => {
    expect(
      resolvePodcastInitialSeekPosition({
        currentPosition: 312,
        duration: 900,
        isFinished: true,
      }),
    ).toBe(312);
  });

  it("does not seek when the saved position is already at the end", () => {
    expect(
      resolvePodcastInitialSeekPosition({
        currentPosition: 899.5,
        duration: 900,
        isFinished: true,
      }),
    ).toBeNull();
  });
});

describe("shouldHeartbeatPodcastSession", () => {
  it("keeps the intensive session active while the user is still interacting", () => {
    expect(
      shouldHeartbeatPodcastSession({
        isPlaying: false,
        idleUntilMs: 65_000,
        nowMs: 60_000,
        isDocumentHidden: false,
      }),
    ).toBe(true);
  });

  it("stops heartbeats once the interaction window expires or the page is hidden", () => {
    expect(
      shouldHeartbeatPodcastSession({
        isPlaying: false,
        idleUntilMs: 65_000,
        nowMs: 65_001,
        isDocumentHidden: false,
      }),
    ).toBe(false);

    expect(
      shouldHeartbeatPodcastSession({
        isPlaying: false,
        idleUntilMs: 65_000,
        nowMs: 60_000,
        isDocumentHidden: true,
      }),
    ).toBe(false);
  });
});
