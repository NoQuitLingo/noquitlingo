import type { UnifiedSourceType } from "./unifiedPlayerTypes";

export type MobileUnifiedPlayerPrimarySection = "playback";

export type MobileUnifiedPlayerToolSection =
  | "focusUnclear"
  | "collocations";

export function getMobileUnifiedPlayerLayout({
  sourceType,
  showSessionTools,
}: {
  sourceType: UnifiedSourceType;
  showSessionTools: boolean;
}): {
  primaryHeaderSections: MobileUnifiedPlayerPrimarySection[];
  headerControlRows: string[];
  inlineToolSections: MobileUnifiedPlayerToolSection[];
  modalToolSections: MobileUnifiedPlayerToolSection[];
} {
  const toolSections: MobileUnifiedPlayerToolSection[] = showSessionTools
    ? [
        ...(sourceType === "podcast" ? (["focusUnclear"] as const) : []),
        "collocations",
      ]
    : [];

  return {
    primaryHeaderSections: ["playback"],
    headerControlRows:
      sourceType === "podcast" ? ["subtitleTools", "modeSwitch"] : ["subtitleTools"],
    inlineToolSections: [],
    modalToolSections: toolSections,
  };
}

export function shouldHideMobileUnifiedPlayerTranscript({
  focusListeningActive,
  focusListeningTranscriptRevealOnDemand,
  hasSelectedSegment = true,
  revealSelectionActive = true,
}: {
  focusListeningActive: boolean;
  focusListeningTranscriptRevealOnDemand: boolean;
  hasSelectedSegment?: boolean;
  revealSelectionActive?: boolean;
}) {
  return (
    focusListeningActive &&
    focusListeningTranscriptRevealOnDemand &&
    hasSelectedSegment &&
    revealSelectionActive
  );
}

export function getMobileUnifiedAudioControlsState({
  hasAudioPlayer,
  isAudioBuffering,
  isAudioReady,
  replayTransitionActive,
}: {
  hasAudioPlayer: boolean;
  isAudioBuffering: boolean;
  isAudioReady: boolean;
  replayTransitionActive: boolean;
}) {
  const playDisabled = !hasAudioPlayer || replayTransitionActive;
  return {
    playDisabled,
    seekDisabled: !isAudioReady,
    showPlayBusyIndicator:
      replayTransitionActive || (isAudioReady && isAudioBuffering),
  };
}

export function getMobileUnifiedTranscriptAutoScrollIndex({
  activeSegmentId,
  segmentIds,
}: {
  activeSegmentId?: string | null;
  segmentIds: string[];
}) {
  if (!activeSegmentId) return null;
  const index = segmentIds.indexOf(activeSegmentId);
  return index >= 0 ? index : null;
}

export function getMobileUnifiedTranscriptFallbackIndex({
  highestMeasuredFrameIndex,
  targetIndex,
}: {
  highestMeasuredFrameIndex: number;
  targetIndex: number;
}) {
  if (highestMeasuredFrameIndex < 0) return null;
  return Math.max(0, Math.min(targetIndex, highestMeasuredFrameIndex));
}
