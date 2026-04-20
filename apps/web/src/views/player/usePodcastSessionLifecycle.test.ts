import { describe, expect, it } from "vitest";

import { resolvePodcastInitialSeekPosition } from "./usePodcastSessionLifecycle";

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
