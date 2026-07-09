import type { UnifiedSourceType } from "./unifiedPlayerTypes";

type TranscriptTextSegment = {
  text?: string | null;
};

const transcriptListPerformanceProps = {
  initialNumToRender: 8,
  maxToRenderPerBatch: 6,
  updateCellsBatchingPeriod: 80,
  windowSize: 7,
  removeClippedSubviews: true,
};

const collocationLoaderOptions = {
  prefetchAhead: 5,
  publishCacheVersion: false,
  windowLoadDebounceMs: 180,
};

export type MobileUnifiedPlayerPrimarySection = "playback";

export type MobileUnifiedPlayerToolSection =
  | "loopControls"
  | "focusUnclear"
  | "collocations";

export function getMobileUnifiedPlayerLayout({
  sourceType,
  showSessionTools,
  focusListeningActive = false,
}: {
  sourceType: UnifiedSourceType;
  showSessionTools: boolean;
  focusListeningActive?: boolean;
}): {
  primaryHeaderSections: MobileUnifiedPlayerPrimarySection[];
  headerControlRows: string[];
  footerControlRows: MobileUnifiedPlayerToolSection[];
  inlineToolSections: MobileUnifiedPlayerToolSection[];
  modalToolSections: MobileUnifiedPlayerToolSection[];
  footerStatusKind: "statusAndPlayback" | "playbackOnly";
  showsHeaderModeBadge: boolean;
} {
  const showFocusLayout = sourceType === "podcast" && focusListeningActive;
  const toolSections: MobileUnifiedPlayerToolSection[] = showSessionTools
    ? ["collocations"]
    : [];

  return {
    primaryHeaderSections: ["playback"],
    headerControlRows: showFocusLayout
      ? ["modeSwitch", "sessionControls"]
      : sourceType === "podcast"
        ? ["modeSwitch", "sessionControls"]
        : ["sessionControls"],
    footerControlRows:
      sourceType === "podcast" && !showFocusLayout ? ["loopControls"] : [],
    inlineToolSections: [],
    modalToolSections: showFocusLayout ? [] : toolSections,
    footerStatusKind: showFocusLayout ? "playbackOnly" : "statusAndPlayback",
    showsHeaderModeBadge: false,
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
    (!hasSelectedSegment || revealSelectionActive)
  );
}

export function shouldShowMobileUnifiedFocusPanel({
  sourceType,
  focusListeningActive,
}: {
  sourceType: UnifiedSourceType;
  focusListeningActive: boolean;
}) {
  return sourceType === "podcast" && focusListeningActive;
}

export function getMobileUnifiedFocusPanelPresentation() {
  return {
    actionSurface: "quiet" as const,
    artworkSize: 184,
    modeSwitchSelectedSurface: "primarySoft" as const,
    statSurface: "subtle" as const,
    usesOuterFrame: false,
  };
}

export function getMobileUnifiedModeSwitchPresentation() {
  return {
    containerSurface: "canvas" as const,
    focusSelectedSurface: "primarySoft" as const,
    intensiveSelectedSurface: "primarySoft" as const,
  };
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

export function getMobileUnifiedAudioFallbackMessage({
  audioLoadFailed,
  contentLoading,
  hasPlaybackUrl,
}: {
  audioLoadFailed: boolean;
  contentLoading: boolean;
  hasPlaybackUrl: boolean;
}) {
  if (contentLoading) return "Loading audio...";
  if (hasPlaybackUrl && audioLoadFailed) {
    return "Audio is still loading. If playback does not start, reopen the content and try again.";
  }
  if (!hasPlaybackUrl) {
    return "Audio source unavailable in this player. Reopen the content and try again.";
  }
  return null;
}

export function getMobileUnifiedReplayTransitionCompletion({
  remainingLoops,
}: {
  remainingLoops: number;
}) {
  if (remainingLoops > 1) {
    return {
      nextReplayInfo: { remainingLoops: remainingLoops - 1 },
      shouldPauseAfterFinalLoop: false,
      shouldPublishTransitionReset: true,
      shouldSeekToStart: true,
    };
  }

  return {
    nextReplayInfo: null,
    shouldPauseAfterFinalLoop: false,
    shouldPublishTransitionReset: true,
    shouldSeekToStart: false,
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

const isValidTranscriptIndex = (
  index: number | null | undefined,
  segmentCount: number,
) =>
  typeof index === "number" &&
  Number.isInteger(index) &&
  index >= 0 &&
  index < segmentCount;

export function getMobileUnifiedTranscriptVisualActiveIndex({
  activeIndex,
  stickyIndex,
  segmentCount,
}: {
  activeIndex: number | null;
  stickyIndex?: number | null;
  segmentCount: number;
}) {
  const safeSegmentCount = Math.max(0, Math.floor(segmentCount));
  if (isValidTranscriptIndex(activeIndex, safeSegmentCount)) return activeIndex;
  if (isValidTranscriptIndex(stickyIndex, safeSegmentCount)) return stickyIndex;
  return null;
}

export function shouldAutoScrollMobileUnifiedTranscript({
  targetIndex,
  activeSegmentId,
  lastAutoScrolledSegmentId,
  userScrollSuppressed,
}: {
  targetIndex: number | null;
  activeSegmentId?: string | null;
  lastAutoScrolledSegmentId?: string | null;
  userScrollSuppressed: boolean;
}) {
  if (targetIndex === null || !activeSegmentId) return false;
  if (userScrollSuppressed) return false;
  return lastAutoScrolledSegmentId !== activeSegmentId;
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

export function getMobileUnifiedTranscriptListPerformanceProps() {
  return transcriptListPerformanceProps;
}

export function getMobileUnifiedCollocationLoaderOptions() {
  return collocationLoaderOptions;
}

export function getMobileUnifiedCollocationWindowTexts({
  segments,
  visibleStartIndex,
  visibleEndIndex,
  prefetchAhead,
}: {
  segments: TranscriptTextSegment[];
  visibleStartIndex: number;
  visibleEndIndex: number;
  prefetchAhead: number;
}) {
  if (!segments.length) {
    return { visibleTexts: [], aheadTexts: [] };
  }

  const startIndex = Math.max(0, Math.floor(visibleStartIndex));
  const endIndex = Math.max(startIndex, Math.floor(visibleEndIndex));
  const visibleTexts = segments
    .slice(startIndex, endIndex + 1)
    .map((segment) => segment.text || "")
    .filter((text) => text.trim().length > 0);
  const aheadTexts = segments
    .slice(endIndex + 1, endIndex + 1 + Math.max(0, prefetchAhead))
    .map((segment) => segment.text || "")
    .filter((text) => text.trim().length > 0);

  return { visibleTexts, aheadTexts };
}

export function shouldEnableMobileUnifiedTranscriptLookup({
  transcriptTextHidden,
  playbackActive = true,
}: {
  transcriptTextHidden: boolean;
  playbackActive?: boolean;
  spanVariant?: string;
}) {
  if (transcriptTextHidden) return false;
  return playbackActive;
}

export function shouldSelectMobileUnifiedSegmentForLookup({
  segmentSelected,
}: {
  segmentSelected: boolean;
}) {
  return !segmentSelected;
}

export function isMobileUnifiedTranscriptCollocationPreviewRow({
  rowIndex,
  activeIndex,
  previewRadius,
}: {
  rowIndex: number;
  activeIndex: number | null;
  previewRadius: number;
}) {
  if (activeIndex === null) return false;
  return Math.abs(rowIndex - activeIndex) <= Math.max(0, previewRadius);
}
