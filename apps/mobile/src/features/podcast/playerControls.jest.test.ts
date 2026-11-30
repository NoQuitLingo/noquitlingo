import {
  getPodcastDownloadActionPresentation,
  getPodcastSeekMillisFromTrackLocation,
  getPodcastPlayerStatusLabel,
  getPodcastPlayerPrimaryActions,
  getPodcastPlayerVisibleProgress,
  shouldPausePodcastPlayerOnToggle,
  shouldCollapsePodcastAdjustmentOnPlayToggle,
  PODCAST_PLAYBACK_SPEED_OPTIONS,
} from "./playerControls";

describe("podcast player controls under Jest", () => {
  it("names the download and remove actions when no transfer is shown", () => {
    expect(
      getPodcastDownloadActionPresentation({ isDownloaded: false }),
    ).toMatchObject({
      labelKey: "podcast:player.download.add",
      accessibilityLabelKey: "podcast:player.download.addA11y",
      selected: false,
    });
    expect(
      getPodcastDownloadActionPresentation({ isDownloaded: true }),
    ).toMatchObject({
      labelKey: "podcast:player.download.downloaded",
      accessibilityLabelKey: "podcast:player.download.removeA11y",
      selected: true,
    });
  });

  it.each([
    ["pending", "podcast:player.download.queued", true],
    ["downloading", "podcast:player.download.downloading", true],
    ["paused", "podcast:feed.episodeState.downloadPaused", false],
    ["error", "podcast:feed.episodeState.downloadFailed", false],
  ] as const)(
    "shows and announces the %s download state",
    (status, labelKey, busy) => {
      expect(
        getPodcastDownloadActionPresentation({ isDownloaded: false, status }),
      ).toMatchObject({ labelKey, accessibilityLabelKey: labelKey, busy });
    },
  );

  it("keeps speed as one compact primary action", () => {
    const actions = getPodcastPlayerPrimaryActions({ playbackRate: 1.25 });

    expect(actions).toEqual([
      {
        key: "speed",
        value: 1.25,
        enabled: true,
      },
    ]);
  });

  it("keeps detailed speed choices in the speed sheet", () => {
    expect(PODCAST_PLAYBACK_SPEED_OPTIONS).toEqual([
      0.5, 0.75, 1, 1.25, 1.5, 1.75, 2,
    ]);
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
    ).toBe("loading");

    expect(
      getPodcastPlayerStatusLabel({
        isEpisodeLoading: false,
        isBuffering: true,
        hasPlaybackTiming: true,
        isPlaying: false,
      }),
    ).toBe("loading");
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
    ).toBe("error");
  });

  it("shows playing only after timing is ready and playback is active", () => {
    expect(
      getPodcastPlayerStatusLabel({
        isEpisodeLoading: false,
        isBuffering: false,
        hasPlaybackTiming: true,
        isPlaying: true,
      }),
    ).toBe("playing");

    expect(
      getPodcastPlayerStatusLabel({
        isEpisodeLoading: false,
        isBuffering: false,
        hasPlaybackTiming: true,
        isPlaying: false,
      }),
    ).toBe("paused");
  });

  it("shows playing for confirmed playback even when duration is unavailable", () => {
    expect(
      getPodcastPlayerStatusLabel({
        isEpisodeLoading: false,
        isBuffering: false,
        hasPlaybackTiming: false,
        isPlaying: true,
      }),
    ).toBe("playing");
  });

  it("hides stale global timing until the route episode becomes current", () => {
    expect(
      getPodcastPlayerVisibleProgress({
        isCurrentEpisode: false,
        positionMillis: 118_000,
        durationMillis: 120_000,
      }),
    ).toEqual({ positionMillis: 0, durationMillis: 0 });

    expect(
      getPodcastPlayerVisibleProgress({
        isCurrentEpisode: true,
        positionMillis: 30_000,
        durationMillis: 120_000,
        episodePositionMillis: 90_000,
        episodeDurationMillis: 100_000,
      }),
    ).toEqual({ positionMillis: 30_000, durationMillis: 120_000 });
  });

  it("shows the route episode resume timing before it becomes current", () => {
    expect(
      getPodcastPlayerVisibleProgress({
        isCurrentEpisode: false,
        positionMillis: 118_000,
        durationMillis: 120_000,
        episodePositionMillis: 90_000,
        episodeDurationMillis: 100_000,
      }),
    ).toEqual({ positionMillis: 90_000, durationMillis: 100_000 });
  });

  it("shows a finished route episode at its replay start", () => {
    expect(
      getPodcastPlayerVisibleProgress({
        isCurrentEpisode: false,
        positionMillis: 0,
        durationMillis: 1,
        episodePositionMillis: 99_000,
        episodeDurationMillis: 100_000,
        episodeIsFinished: true,
      }),
    ).toEqual({ positionMillis: 0, durationMillis: 100_000 });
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
