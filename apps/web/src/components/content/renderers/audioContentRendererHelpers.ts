import type { VirtuosoHandle } from "react-virtuoso";

const ACTIVE_SEGMENT_CENTER_TOLERANCE_PX = 36;
// Virtuoso normally materializes and measures a jumped-to row within a few
// frames. Keeping the old 72-frame retry loop alive could force layout for
// roughly 1.2s after a Study Basket jump, competing with immediate drawer
// scrolling. Eight retries preserve the variable-height correction without
// leaving a long-running layout poll behind.
const ACTIVE_SEGMENT_CENTER_MAX_RETRY_FRAMES = 8;
const ACTIVE_SEGMENT_STABILIZE_JUMP_THRESHOLD = 1;
const INITIAL_VISIBLE_SEGMENT_COUNT = 120;
const TRANSCRIPT_EXPAND_CHUNK = 120;
const TRANSCRIPT_WINDOW_EDGE_BUFFER = 20;
const TRANSCRIPT_FAR_JUMP_LEAD = 40;

export function formatTime(seconds: number): string {
  if (!seconds || !isFinite(seconds)) return "0:00";
  const totalSeconds = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  if (hrs > 0) {
    return `${hrs}:${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
  }
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export function getSegmentBookmarkButtonClass(isBookmarked: boolean): string {
  return [
    "rounded-md border border-transparent px-2 py-1 text-[10px] transition-colors",
    isBookmarked
      ? "text-text-primary hover:text-text-primary"
      : "text-text-muted hover:text-text-primary",
  ].join(" ");
}

export function getSegmentBookmarkIconClass(isBookmarked: boolean): string {
  return `h-3 w-3 stroke-text-primary ${isBookmarked ? "fill-text-primary" : "fill-surface-card"}`;
}

export function scrollActiveSegmentIntoView(
  virtuoso: Pick<VirtuosoHandle, "scrollToIndex"> | null,
  activeSegmentIndex: number,
): void {
  if (!virtuoso || activeSegmentIndex < 0) {
    return;
  }

  virtuoso.scrollToIndex({
    index: activeSegmentIndex,
    align: "center",
    behavior: "auto",
  });
}

export function shouldStabilizeActiveSegmentCenter(
  previousActiveSegmentIndex: number,
  nextActiveSegmentIndex: number,
  jumpThreshold = ACTIVE_SEGMENT_STABILIZE_JUMP_THRESHOLD,
): boolean {
  if (nextActiveSegmentIndex < 0) {
    return false;
  }
  if (previousActiveSegmentIndex < 0) {
    return true;
  }
  return (
    Math.abs(nextActiveSegmentIndex - previousActiveSegmentIndex) >
    Math.max(0, Math.floor(jumpThreshold))
  );
}

interface StabilizeActiveSegmentCenterParams {
  isCentered: () => boolean;
  scroll: () => void;
  requestFrame: (callback: FrameRequestCallback) => number;
  cancelFrame: (handle: number) => void;
  maxAttempts?: number;
}

export function stabilizeActiveSegmentCenter({
  isCentered,
  scroll,
  requestFrame,
  cancelFrame,
  maxAttempts = ACTIVE_SEGMENT_CENTER_MAX_RETRY_FRAMES,
}: StabilizeActiveSegmentCenterParams): () => void {
  let frameHandle: number | null = null;
  let cancelled = false;
  let attempts = 0;

  const tick = () => {
    if (cancelled) {
      return;
    }
    if (isCentered()) {
      frameHandle = null;
      return;
    }
    if (attempts >= maxAttempts) {
      frameHandle = null;
      return;
    }

    attempts += 1;
    scroll();
    frameHandle = requestFrame(tick);
  };

  frameHandle = requestFrame(tick);

  return () => {
    cancelled = true;
    if (frameHandle != null) {
      cancelFrame(frameHandle);
      frameHandle = null;
    }
  };
}

export function isActiveSegmentCenteredInScroller(
  scroller: HTMLElement | null,
  activeSegmentIndex: number,
  tolerancePx = ACTIVE_SEGMENT_CENTER_TOLERANCE_PX,
): boolean {
  if (!scroller || activeSegmentIndex < 0) {
    return true;
  }

  const target = scroller.querySelector<HTMLElement>(
    `[data-audio-segment-index="${activeSegmentIndex}"]`,
  );
  if (!target) {
    return false;
  }

  const scrollerRect = scroller.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  const viewportCenter = scrollerRect.top + scrollerRect.height / 2;
  const targetCenter = targetRect.top + targetRect.height / 2;

  return Math.abs(targetCenter - viewportCenter) <= tolerancePx;
}

interface TranscriptWindowState {
  start: number;
  count: number;
}

interface NextTranscriptWindowParams {
  activeSegmentIndex: number;
  visibleStart: number;
  visibleCount: number;
  segmentsLength: number;
}

export function getNextTranscriptWindow({
  activeSegmentIndex,
  visibleStart,
  visibleCount,
  segmentsLength,
}: NextTranscriptWindowParams): TranscriptWindowState | null {
  if (segmentsLength <= 0 || activeSegmentIndex < 0) {
    return null;
  }

  const clampedStart = Math.max(
    0,
    Math.min(visibleStart, Math.max(0, segmentsLength - 1)),
  );
  const clampedCount = Math.max(
    1,
    Math.min(segmentsLength - clampedStart, visibleCount),
  );
  const visibleEnd = clampedStart + clampedCount;

  if (activeSegmentIndex < clampedStart || activeSegmentIndex >= visibleEnd) {
    const maxStart = Math.max(
      0,
      segmentsLength - INITIAL_VISIBLE_SEGMENT_COUNT,
    );
    const nextStart = Math.max(
      0,
      Math.min(activeSegmentIndex - TRANSCRIPT_FAR_JUMP_LEAD, maxStart),
    );
    return {
      start: nextStart,
      count: Math.min(
        segmentsLength - nextStart,
        INITIAL_VISIBLE_SEGMENT_COUNT,
      ),
    };
  }

  if (
    activeSegmentIndex < clampedStart + TRANSCRIPT_WINDOW_EDGE_BUFFER &&
    clampedStart > 0
  ) {
    const nextStart = Math.max(0, clampedStart - TRANSCRIPT_EXPAND_CHUNK);
    return {
      start: nextStart,
      count: Math.min(
        segmentsLength - nextStart,
        clampedCount + (clampedStart - nextStart),
      ),
    };
  }

  if (
    activeSegmentIndex >= visibleEnd - TRANSCRIPT_WINDOW_EDGE_BUFFER &&
    visibleEnd < segmentsLength
  ) {
    return {
      start: clampedStart,
      count: Math.min(
        segmentsLength - clampedStart,
        clampedCount + TRANSCRIPT_EXPAND_CHUNK,
      ),
    };
  }

  return null;
}
