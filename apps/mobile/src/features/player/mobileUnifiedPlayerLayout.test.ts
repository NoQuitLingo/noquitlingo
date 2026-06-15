import { describe, expect, it } from "vitest";

import {
  getMobileUnifiedAudioControlsState,
  getMobileUnifiedPlayerLayout,
  getMobileUnifiedTranscriptFallbackIndex,
  getMobileUnifiedTranscriptAutoScrollIndex,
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

  it("exposes podcast focus tools in the session modal", () => {
    const layout = getMobileUnifiedPlayerLayout({
      sourceType: "podcast",
      showSessionTools: true,
    });

    expect(layout.primaryHeaderSections).toEqual(["playback"]);
    expect(layout.inlineToolSections).toEqual([]);
    expect(layout.modalToolSections).toEqual(["focusUnclear", "collocations"]);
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
    ).toBe(false);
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

  it("moves podcast mode controls out of the subtitle row on compact screens", () => {
    const layout = getMobileUnifiedPlayerLayout({
      sourceType: "podcast",
      showSessionTools: false,
    });

    expect(layout.headerControlRows).toEqual(["subtitleTools", "modeSwitch"]);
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
});
