import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  getMobileUnifiedCollocationLoaderOptions,
  getMobileUnifiedCollocationWindowTexts,
  getMobileUnifiedAudioControlsState,
  getMobileUnifiedAudioFallbackMessage,
  getMobileUnifiedModeSwitchPresentation,
  getMobileUnifiedPlayerLayout,
  getMobileUnifiedFocusPanelPresentation,
  getMobileUnifiedReplayTransitionCompletion,
  getMobileUnifiedTranscriptListPerformanceProps,
  getMobileUnifiedTranscriptVisualActiveIndex,
  getMobileUnifiedTranscriptFallbackIndex,
  getMobileUnifiedTranscriptAutoScrollIndex,
  isMobileUnifiedTranscriptCollocationPreviewRow,
  shouldShowMobileUnifiedFocusPanel,
  shouldSelectMobileUnifiedSegmentForLookup,
  shouldAutoScrollMobileUnifiedTranscript,
  shouldEnableMobileUnifiedTranscriptLookup,
  shouldHideMobileUnifiedPlayerTranscript,
} from "./mobileUnifiedPlayerLayout";

describe("mobile unified player layout", () => {
  it("keeps transcript-first layout by default instead of stacking study tools first", () => {
    const layout = getMobileUnifiedPlayerLayout({
      sourceType: "podcast",
      showSessionTools: false,
    });

    expect(layout.primaryHeaderSections).toEqual(["playback"]);
    expect(layout.inlineToolSections).toEqual([]);
  });

  it("exposes podcast intensive tools in the session modal", () => {
    const layout = getMobileUnifiedPlayerLayout({
      sourceType: "podcast",
      showSessionTools: true,
    });

    expect(layout.primaryHeaderSections).toEqual(["playback"]);
    expect(layout.inlineToolSections).toEqual([]);
    expect(layout.footerControlRows).toEqual(["loopControls"]);
    expect(layout.modalToolSections).toEqual(["collocations"]);
  });

  it("keeps bottom-sheet study basket sections out of the transcript stream", () => {
    const layout = getMobileUnifiedPlayerLayout({
      sourceType: "audiobook",
      showSessionTools: true,
    });

    expect(layout.primaryHeaderSections).toEqual(["playback"]);
    expect(layout.inlineToolSections).toEqual([]);
    expect(layout.modalToolSections).toEqual(["collocations"]);
  });

  it("does not hide intensive listening transcripts just because reveal-on-demand is enabled", () => {
    expect(
      shouldHideMobileUnifiedPlayerTranscript({
        focusListeningActive: false,
        focusListeningTranscriptRevealOnDemand: true,
      }),
    ).toBe(false);
  });

  it("hides transcripts only while focus listening is active and reveal-on-demand is enabled", () => {
    expect(
      shouldHideMobileUnifiedPlayerTranscript({
        focusListeningActive: true,
        focusListeningTranscriptRevealOnDemand: true,
        hasSelectedSegment: false,
      }),
    ).toBe(true);
  });

  it("does not hide transcript text for regular playback selection", () => {
    expect(
      shouldHideMobileUnifiedPlayerTranscript({
        focusListeningActive: true,
        focusListeningTranscriptRevealOnDemand: true,
        hasSelectedSegment: true,
        revealSelectionActive: false,
      }),
    ).toBe(false);
  });

  it("hides non-selected transcript text only during an explicit focus reveal selection", () => {
    expect(
      shouldHideMobileUnifiedPlayerTranscript({
        focusListeningActive: true,
        focusListeningTranscriptRevealOnDemand: true,
        hasSelectedSegment: true,
        revealSelectionActive: true,
      }),
    ).toBe(true);
  });

  it("matches web toolbar controls in podcast intensive mode", () => {
    const layout = getMobileUnifiedPlayerLayout({
      sourceType: "podcast",
      showSessionTools: false,
      focusListeningActive: false,
    });

    expect(layout.headerControlRows).toEqual(["modeSwitch", "sessionControls"]);
  });

  it("uses only session controls for audiobook compact headers", () => {
    const layout = getMobileUnifiedPlayerLayout({
      sourceType: "audiobook",
      showSessionTools: false,
      focusListeningActive: false,
    });

    expect(layout.headerControlRows).toEqual(["sessionControls"]);
  });

  it("uses a compact focus header and playback-only footer in podcast focus mode", () => {
    const layout = getMobileUnifiedPlayerLayout({
      sourceType: "podcast",
      showSessionTools: false,
      focusListeningActive: true,
    });

    expect(layout.headerControlRows).toEqual(["modeSwitch", "sessionControls"]);
    expect(layout.footerStatusKind).toBe("playbackOnly");
    expect(layout.modalToolSections).toEqual([]);
    expect(layout.showsHeaderModeBadge).toBe(false);
  });

  it("uses an unframed focus presentation with a large podcast cover", () => {
    expect(getMobileUnifiedFocusPanelPresentation()).toEqual({
      actionSurface: "quiet",
      artworkSize: 184,
      modeSwitchSelectedSurface: "primarySoft",
      statSurface: "subtle",
      usesOuterFrame: false,
    });
  });

  it("uses the same selected surface for focus and intensive modes", () => {
    expect(getMobileUnifiedModeSwitchPresentation()).toEqual({
      containerSurface: "canvas",
      focusSelectedSurface: "primarySoft",
      intensiveSelectedSurface: "primarySoft",
    });
  });

  it("keeps session tools in podcast intensive mode", () => {
    const layout = getMobileUnifiedPlayerLayout({
      sourceType: "podcast",
      showSessionTools: true,
      focusListeningActive: false,
    });

    expect(layout.headerControlRows).toEqual(["modeSwitch", "sessionControls"]);
    expect(layout.footerStatusKind).toBe("statusAndPlayback");
    expect(layout.footerControlRows).toEqual(["loopControls"]);
    expect(layout.modalToolSections).toEqual(["collocations"]);
  });

  it("shows the listen-first focus panel only for podcast focus mode", () => {
    expect(
      shouldShowMobileUnifiedFocusPanel({
        sourceType: "podcast",
        focusListeningActive: true,
      }),
    ).toBe(true);
    expect(
      shouldShowMobileUnifiedFocusPanel({
        sourceType: "podcast",
        focusListeningActive: false,
      }),
    ).toBe(false);
    expect(
      shouldShowMobileUnifiedFocusPanel({
        sourceType: "audiobook",
        focusListeningActive: true,
      }),
    ).toBe(false);
  });

  it("allows starting audio while the inline player is created but not loaded yet", () => {
    expect(
      getMobileUnifiedAudioControlsState({
        hasAudioPlayer: true,
        isAudioBuffering: true,
        isAudioReady: false,
        replayTransitionActive: false,
      }),
    ).toEqual({
      playDisabled: false,
      seekDisabled: true,
      showPlayBusyIndicator: false,
    });
  });

  it("keeps remote audio controls visible while reporting transient load state separately", () => {
    expect(
      getMobileUnifiedAudioFallbackMessage({
        audioLoadFailed: false,
        contentLoading: true,
        hasPlaybackUrl: false,
      }),
    ).toBe("Loading audio...");

    expect(
      getMobileUnifiedAudioFallbackMessage({
        audioLoadFailed: true,
        contentLoading: false,
        hasPlaybackUrl: true,
      }),
    ).toBe(
      "Audio is still loading. If playback does not start, reopen the content and try again.",
    );

    expect(
      getMobileUnifiedAudioFallbackMessage({
        audioLoadFailed: false,
        contentLoading: false,
        hasPlaybackUrl: true,
      }),
    ).toBeNull();

    expect(
      getMobileUnifiedAudioFallbackMessage({
        audioLoadFailed: false,
        contentLoading: false,
        hasPlaybackUrl: false,
      }),
    ).toBe(
      "Audio source unavailable in this player. Reopen the content and try again.",
    );
  });

  it("publishes a replay transition reset after the final replay loop", () => {
    expect(
      getMobileUnifiedReplayTransitionCompletion({ remainingLoops: 1 }),
    ).toEqual({
      nextReplayInfo: null,
      shouldPauseAfterFinalLoop: false,
      shouldPublishTransitionReset: true,
      shouldSeekToStart: false,
    });

    expect(
      getMobileUnifiedReplayTransitionCompletion({ remainingLoops: 3 }),
    ).toEqual({
      nextReplayInfo: { remainingLoops: 2 },
      shouldPauseAfterFinalLoop: false,
      shouldPublishTransitionReset: true,
      shouldSeekToStart: true,
    });
  });

  it("returns the active transcript row index for playback auto-scroll", () => {
    expect(
      getMobileUnifiedTranscriptAutoScrollIndex({
        activeSegmentId: "segment-2",
        segmentIds: ["segment-0", "segment-1", "segment-2"],
      }),
    ).toBe(2);
  });

  it("does not auto-scroll when no active transcript row exists", () => {
    expect(
      getMobileUnifiedTranscriptAutoScrollIndex({
        activeSegmentId: null,
        segmentIds: ["segment-0", "segment-1"],
      }),
    ).toBeNull();
    expect(
      getMobileUnifiedTranscriptAutoScrollIndex({
        activeSegmentId: "segment-9",
        segmentIds: ["segment-0", "segment-1"],
      }),
    ).toBeNull();
  });

  it("suppresses playback auto-scroll while the user is browsing transcript rows", () => {
    expect(
      shouldAutoScrollMobileUnifiedTranscript({
        targetIndex: 8,
        activeSegmentId: "segment-8",
        lastAutoScrolledSegmentId: "segment-7",
        userScrollSuppressed: false,
      }),
    ).toBe(true);
    expect(
      shouldAutoScrollMobileUnifiedTranscript({
        targetIndex: 8,
        activeSegmentId: "segment-8",
        lastAutoScrolledSegmentId: "segment-7",
        userScrollSuppressed: true,
      }),
    ).toBe(false);
    expect(
      shouldAutoScrollMobileUnifiedTranscript({
        targetIndex: null,
        activeSegmentId: "segment-8",
        lastAutoScrolledSegmentId: "segment-7",
        userScrollSuppressed: false,
      }),
    ).toBe(false);
    expect(
      shouldAutoScrollMobileUnifiedTranscript({
        targetIndex: 8,
        activeSegmentId: "segment-8",
        lastAutoScrolledSegmentId: "segment-8",
        userScrollSuppressed: false,
      }),
    ).toBe(false);
  });

  it("falls back to the highest measured transcript row when the target is not measured", () => {
    expect(
      getMobileUnifiedTranscriptFallbackIndex({
        highestMeasuredFrameIndex: 4,
        targetIndex: 12,
      }),
    ).toBe(4);
    expect(
      getMobileUnifiedTranscriptFallbackIndex({
        highestMeasuredFrameIndex: -1,
        targetIndex: 12,
      }),
    ).toBeNull();
  });

  it("loads collocations around the currently visible transcript window", () => {
    const segments = Array.from({ length: 80 }, (_, index) => ({
      id: `segment-${index}`,
      text: `Sentence ${index}`,
    }));

    expect(
      getMobileUnifiedCollocationWindowTexts({
        segments,
        visibleStartIndex: 60,
        visibleEndIndex: 64,
        prefetchAhead: 3,
      }),
    ).toEqual({
      visibleTexts: [
        "Sentence 60",
        "Sentence 61",
        "Sentence 62",
        "Sentence 63",
        "Sentence 64",
      ],
      aheadTexts: ["Sentence 65", "Sentence 66", "Sentence 67"],
    });
  });

  it("uses localized collocation cache updates for transcript rows", () => {
    expect(getMobileUnifiedCollocationLoaderOptions()).toEqual({
      prefetchAhead: 5,
      publishCacheVersion: false,
      windowLoadDebounceMs: 180,
    });
  });

  it("keeps the player route transcript prefetch window single-sourced", () => {
    const source = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "../../../app/player/[sourceType]/[contentId].tsx",
      ),
      "utf8",
    );

    expect(source).toContain(
      "prefetchAhead: collocationLoaderOptions.prefetchAhead",
    );
    expect(source).not.toContain("prefetchAhead: 10");
  });

  it("allows lookup presses only for the current playback transcript row", () => {
    expect(
      shouldEnableMobileUnifiedTranscriptLookup({
        transcriptTextHidden: false,
        playbackActive: true,
      }),
    ).toBe(true);
    expect(
      shouldEnableMobileUnifiedTranscriptLookup({
        transcriptTextHidden: true,
        playbackActive: true,
      }),
    ).toBe(false);
    expect(
      shouldEnableMobileUnifiedTranscriptLookup({
        transcriptTextHidden: false,
        playbackActive: false,
        spanVariant: "word",
      }),
    ).toBe(false);
    expect(
      shouldEnableMobileUnifiedTranscriptLookup({
        transcriptTextHidden: false,
        playbackActive: false,
        spanVariant: "collocation",
      }),
    ).toBe(false);
    expect(
      shouldEnableMobileUnifiedTranscriptLookup({
        transcriptTextHidden: false,
        playbackActive: true,
        spanVariant: "word",
      }),
    ).toBe(true);
  });

  it("shows collocation previews for the active transcript row plus two nearby rows", () => {
    expect(
      isMobileUnifiedTranscriptCollocationPreviewRow({
        rowIndex: 7,
        activeIndex: 10,
        previewRadius: 2,
      }),
    ).toBe(false);
    expect(
      isMobileUnifiedTranscriptCollocationPreviewRow({
        rowIndex: 8,
        activeIndex: 10,
        previewRadius: 2,
      }),
    ).toBe(true);
    expect(
      isMobileUnifiedTranscriptCollocationPreviewRow({
        rowIndex: 10,
        activeIndex: 10,
        previewRadius: 2,
      }),
    ).toBe(true);
    expect(
      isMobileUnifiedTranscriptCollocationPreviewRow({
        rowIndex: 12,
        activeIndex: 10,
        previewRadius: 2,
      }),
    ).toBe(true);
    expect(
      isMobileUnifiedTranscriptCollocationPreviewRow({
        rowIndex: 13,
        activeIndex: 10,
        previewRadius: 2,
      }),
    ).toBe(false);
    expect(
      isMobileUnifiedTranscriptCollocationPreviewRow({
        rowIndex: 10,
        activeIndex: null,
        previewRadius: 2,
      }),
    ).toBe(false);
  });

  it("keeps transcript highlight window on the last active row during timing gaps", () => {
    expect(
      getMobileUnifiedTranscriptVisualActiveIndex({
        activeIndex: 12,
        stickyIndex: 10,
        segmentCount: 30,
      }),
    ).toBe(12);

    expect(
      getMobileUnifiedTranscriptVisualActiveIndex({
        activeIndex: null,
        stickyIndex: 12,
        segmentCount: 30,
      }),
    ).toBe(12);

    expect(
      getMobileUnifiedTranscriptVisualActiveIndex({
        activeIndex: null,
        stickyIndex: 99,
        segmentCount: 30,
      }),
    ).toBeNull();
  });

  it("does not reselect the current playback row before opening lookup", () => {
    expect(
      shouldSelectMobileUnifiedSegmentForLookup({
        segmentSelected: true,
      }),
    ).toBe(false);
    expect(
      shouldSelectMobileUnifiedSegmentForLookup({
        segmentSelected: false,
      }),
    ).toBe(true);
  });

  it("uses bounded transcript list rendering batches on mobile", () => {
    expect(getMobileUnifiedTranscriptListPerformanceProps()).toEqual({
      initialNumToRender: 8,
      maxToRenderPerBatch: 6,
      updateCellsBatchingPeriod: 80,
      windowSize: 7,
      removeClippedSubviews: true,
    });
  });
});
