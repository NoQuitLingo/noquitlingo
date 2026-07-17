import {
  getPodcastDownloadActionPresentation,
  getPodcastSeekMillisFromTrackLocation,
  getPodcastPlayerStatusLabel,
  getPodcastPlayerPrimaryActions,
  getPodcastLiveCaptionButtonText,
  shouldPausePodcastPlayerOnToggle,
  shouldCollapsePodcastAdjustmentOnPlayToggle,
  PODCAST_PLAYBACK_SPEED_OPTIONS,
} from "./playerControls";

describe("podcast player controls under Jest", () => {
  it("presents completed downloads distinctly from downloads that can be started", () => {
    expect(
      getPodcastDownloadActionPresentation({
        isDownloaded: false,
        isDownloading: false,
      }),
    ).toEqual({
      accessibilityLabel: "Download podcast episode",
      label: "Download",
      selected: false,
    });
    expect(
      getPodcastDownloadActionPresentation({
        isDownloaded: false,
        isDownloading: true,
      }),
    ).toEqual({
      accessibilityLabel: "Podcast episode download in progress",
      label: "Saving",
      selected: false,
    });
    expect(
      getPodcastDownloadActionPresentation({
        isDownloaded: true,
        isDownloading: false,
      }),
    ).toEqual({
      accessibilityLabel: "Remove downloaded podcast episode",
      label: "Downloaded",
      selected: true,
    });
  });

  it("keeps speed as one compact primary action", () => {
    const actions = getPodcastPlayerPrimaryActions({ playbackRate: 1.25 });

    expect(actions).toEqual([
      {
        key: "speed",
        label: "Speed",
        value: "1.25x",
        enabled: true,
      },
    ]);
  });

  it("keeps detailed speed choices in the speed sheet", () => {
    expect(PODCAST_PLAYBACK_SPEED_OPTIONS).toEqual([
      0.5, 0.75, 1, 1.25, 1.5, 1.75, 2,
    ]);
  });

  it("uses explicit mobile Live CC text in the scrollable action row", () => {
    expect(getPodcastLiveCaptionButtonText()).toBe("Live CC");
  });

  it("keeps the Live CC offset control open across play/pause toggles", () => {
    expect(
      shouldCollapsePodcastAdjustmentOnPlayToggle({
        activeAdjustment: "caption-offset",
        liveCaptionsOpen: true,
      }),
    ).toBe(false);
  });

  it("collapses non-CC adjustments when play/pause toggles", () => {
    expect(
      shouldCollapsePodcastAdjustmentOnPlayToggle({
        activeAdjustment: "speed",
        liveCaptionsOpen: true,
      }),
    ).toBe(true);

    expect(
      shouldCollapsePodcastAdjustmentOnPlayToggle({
        activeAdjustment: "caption-offset",
        liveCaptionsOpen: false,
      }),
    ).toBe(true);
  });

  it("treats a current buffering podcast as pauseable", () => {
    expect(
      shouldPausePodcastPlayerOnToggle({
        isCurrentEpisode: true,
        isBuffering: true,
        isPlaying: false,
      }),
    ).toBe(true);
  });

  it("does not pause a non-current buffering podcast", () => {
    expect(
      shouldPausePodcastPlayerOnToggle({
        isCurrentEpisode: false,
        isBuffering: true,
        isPlaying: false,
      }),
    ).toBe(false);
  });

  it("shows loading before episode data and playback timing are ready", () => {
    expect(
      getPodcastPlayerStatusLabel({
        isEpisodeLoading: true,
        isBuffering: false,
        hasPlaybackTiming: false,
        isPlaying: false,
      }),
    ).toBe("LOADING");

    expect(
      getPodcastPlayerStatusLabel({
        isEpisodeLoading: false,
        isBuffering: true,
        hasPlaybackTiming: true,
        isPlaying: false,
      }),
    ).toBe("LOADING");
  });

  it("shows a terminal playback error ahead of loading or paused state", () => {
    expect(
      getPodcastPlayerStatusLabel({
        hasPlaybackError: true,
        isEpisodeLoading: false,
        isBuffering: true,
        hasPlaybackTiming: true,
        isPlaying: false,
      }),
    ).toBe("PLAYBACK ERROR");
  });

  it("shows playing only after timing is ready and playback is active", () => {
    expect(
      getPodcastPlayerStatusLabel({
        isEpisodeLoading: false,
        isBuffering: false,
        hasPlaybackTiming: true,
        isPlaying: true,
      }),
    ).toBe("NOW PLAYING");

    expect(
      getPodcastPlayerStatusLabel({
        isEpisodeLoading: false,
        isBuffering: false,
        hasPlaybackTiming: true,
        isPlaying: false,
      }),
    ).toBe("PAUSED");
  });

  it("shows playing for confirmed playback even when duration is unavailable", () => {
    expect(
      getPodcastPlayerStatusLabel({
        isEpisodeLoading: false,
        isBuffering: false,
        hasPlaybackTiming: false,
        isPlaying: true,
      }),
    ).toBe("NOW PLAYING");
  });

  it("maps a dragged track location to a clamped seek position", () => {
    expect(
      getPodcastSeekMillisFromTrackLocation({
        locationX: 50,
        trackWidth: 200,
        durationMillis: 120_000,
      }),
    ).toBe(30_000);

    expect(
      getPodcastSeekMillisFromTrackLocation({
        locationX: 260,
        trackWidth: 200,
        durationMillis: 120_000,
      }),
    ).toBe(120_000);

    expect(
      getPodcastSeekMillisFromTrackLocation({
        locationX: -20,
        trackWidth: 200,
        durationMillis: 120_000,
      }),
    ).toBe(0);
  });
});
