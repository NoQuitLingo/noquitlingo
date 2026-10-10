import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  getMobileUnifiedCollocationLoaderOptions,
  getMobileUnifiedCollocationWindowTexts,
  getMobileUnifiedAudioControlsState,
  getMobileUnifiedAudioFallbackMessage,
  getMobileReplayTotalPlays,
  getMobileReplayWindowSegmentIds,
  getMobileUnifiedInitialTranscriptVisibility,
  getMobileUnifiedPlayerLayout,
  getMobileUnifiedReplayTransitionCompletion,
  getMobileUnifiedTranscriptListPerformanceProps,
  getMobileUnifiedTranscriptVisualActiveIndex,
  getMobileUnifiedTranscriptFallbackIndex,
  getMobileUnifiedTranscriptAutoScrollIndex,
  isMobileUnifiedTranscriptCollocationPreviewRow,
  shouldSelectMobileUnifiedSegmentForLookup,
  shouldAutoScrollMobileUnifiedTranscript,
  shouldEnableMobileUnifiedTranscriptLookup,
} from "./mobileUnifiedPlayerLayout";

describe("mobile unified player layout", () => {
  it("keeps transcript-first layout by default instead of stacking study tools first", () => {
    const layout = getMobileUnifiedPlayerLayout({
      sourceType: "podcast",
    });

    expect(layout.primaryHeaderSections).toEqual(["playback"]);
    expect(layout.inlineToolSections).toEqual([]);
  });

  it("keeps global collocation preferences out of podcast session tools", () => {
    const layout = getMobileUnifiedPlayerLayout({
      sourceType: "podcast",
    });

    expect(layout.primaryHeaderSections).toEqual(["playback"]);
    expect(layout.inlineToolSections).toEqual([]);
    expect(layout.footerControlRows).toEqual(["loopControls"]);
    expect(layout.modalToolSections).toEqual([]);
  });

  it("keeps global collocation preferences out of audiobook session tools", () => {
    const layout = getMobileUnifiedPlayerLayout({
      sourceType: "audiobook",
    });

    expect(layout.primaryHeaderSections).toEqual(["playback"]);
    expect(layout.inlineToolSections).toEqual([]);
    expect(layout.modalToolSections).toEqual([]);
  });

  it("defaults Podcast to Mask and keeps Audiobook visible", () => {
    expect(getMobileUnifiedInitialTranscriptVisibility("podcast")).toBe("mask");
    expect(getMobileUnifiedInitialTranscriptVisibility("audiobook")).toBe(
      "show",
    );
  });

  it("merges Podcast visibility and Session Tools into the compact header", () => {
    const layout = getMobileUnifiedPlayerLayout({ sourceType: "podcast" });

    expect(layout.headerControlRows).toEqual([
      "transcriptVisibility",
      "sessionControls",
    ]);
    expect(layout.headerControlRows).not.toContain("modeSwitch");
    expect(layout.footerStatusKind).toBe("playbackOnly");
    expect(layout.footerControlRows).toEqual(["loopControls"]);
  });

  it("uses only Session Tools for audiobook compact headers", () => {
    const layout = getMobileUnifiedPlayerLayout({ sourceType: "audiobook" });

    expect(layout.headerControlRows).toEqual(["sessionControls"]);
    expect(layout.footerStatusKind).toBe("statusAndPlayback");
  });

  it("keeps the Study Basket sheet header and body on the Web card surface", () => {
    const source = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "../../../app/player/[sourceType]/[contentId].tsx",
      ),
      "utf8",
    );
    const sheetSource = source.match(
      /<NativeBottomSheet\s+visible=\{showStudyBasketDrawer\}[\s\S]*?<\/NativeBottomSheet>/,
    )?.[0];

    expect(sheetSource).toBeDefined();
    expect(sheetSource).toContain("backgroundColor={colors.surface.card}");
    expect(sheetSource).toContain(
      'accessibilityLabel={t("player:basket.collapse")}',
    );
    expect(sheetSource).toContain("<ArrowRight");
    expect(sheetSource).not.toContain("<ArrowLeft");
    expect(sheetSource?.match(/(?:relative )?h-7 w-7/g)).toHaveLength(2);
    expect(sheetSource).not.toContain("bg-surface-canvas");
    expect(sheetSource).not.toContain("colors.surface.canvas");
  });

  it("matches the Web Clip Plan toggle and places the plan before basket items", () => {
    const source = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "../../../app/player/[sourceType]/[contentId].tsx",
      ),
      "utf8",
    );
    const sheetSource = source.match(
      /<NativeBottomSheet\s+visible=\{showStudyBasketDrawer\}[\s\S]*?<\/NativeBottomSheet>/,
    )?.[0];

    expect(source).toContain(
      "setClipPlanOpenContentKey(nextOpen ? key : null)",
    );
    expect(source).toContain("if (nextOpen) void loadPodcastClipPlan()");
    expect(sheetSource).toContain("onPress={togglePodcastClipPlan}");
    expect(sheetSource?.indexOf("<PodcastClipPlanCardView")).toBeLessThan(
      sheetSource?.indexOf("<StudyBasketDrawerContent") ?? -1,
    );
  });

  it("keeps Study Basket closed on entry and clears transient panels on blur", () => {
    const source = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "../../../app/player/[sourceType]/[contentId].tsx",
      ),
      "utf8",
    );

    expect(source).toContain("useFocusEffect(");
    expect(source.match(/setShowStudyBasketDrawer\(true\)/g)).toHaveLength(1);
    expect(source).not.toContain("podcastClipPlanReady");
    expect(source).not.toContain("openPodcastClipPlan");
    expect(source).not.toContain("clipPlanPresentedContentKeyRef");
  });

  it("treats replay count as total plays instead of extra repeats", () => {
    expect(getMobileReplayTotalPlays(2)).toBe(2);
    expect(getMobileReplayTotalPlays(5)).toBe(5);
    expect(getMobileReplayTotalPlays(0)).toBe(1);
  });

  it("reveals only transcript rows that overlap the latest replay window", () => {
    const segments = [
      { id: "before", startTime: 0, endTime: 3 },
      { id: "first", startTime: 3, endTime: 7 },
      { id: "second", startTime: 6.5, endTime: 10 },
      { id: "after", startTime: 10, endTime: 13 },
    ];

    expect(
      getMobileReplayWindowSegmentIds(segments, {
        startSeconds: 3,
        endSeconds: 10,
      }),
    ).toEqual(["first", "second"]);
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
    ).toBe("loading");

    expect(
      getMobileUnifiedAudioFallbackMessage({
        audioLoadFailed: true,
        contentLoading: false,
        hasPlaybackUrl: true,
      }),
    ).toBe("load_failed");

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
    ).toBe("missing");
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

  it("allows lookup in the playing row and visible revealed Mask rows", () => {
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
    for (const spanVariant of ["word", "collocation"]) {
      expect(
        shouldEnableMobileUnifiedTranscriptLookup({
          transcriptTextHidden: false,
          transcriptRevealed: true,
          playbackActive: false,
          spanVariant,
        }),
      ).toBe(true);
    }
    expect(
      shouldEnableMobileUnifiedTranscriptLookup({
        transcriptTextHidden: true,
        transcriptRevealed: true,
        playbackActive: false,
      }),
    ).toBe(false);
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
