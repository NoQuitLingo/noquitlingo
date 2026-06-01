// apps/web/src/components/content/renderers/AudioContentRenderer.tsx

import React, { useCallback, useMemo, useRef, useEffect } from "react";
import { Virtuoso, type ListRange, type VirtuosoHandle } from "react-virtuoso";
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Loader2,
  Gauge,
  Bookmark,
} from "lucide-react";
import {
  useAudioPlayer,
  PLAYBACK_RATES,
  type AudioSegment,
  type AudioPlayerState,
  type AudioPlayerActions,
} from "@lumoralingo/shared";
import type {
  ContentRenderer,
  ContentRendererProps,
  ContentBundle,
  Collocation,
} from "../types";
import { SentenceBlock } from "../shared";
import {
  getCollocationVisibilitySegmentRange,
  isSegmentWithinCollocationVisibilityRange,
  type SegmentRange,
} from "../shared/collocationWindow";
import { resolveBackendResourceUrl } from "../../../utils/mediaUrl";
import { getSegmentSentences } from "../../../views/player/segmentText";

const ACTIVE_SEGMENT_CENTER_TOLERANCE_PX = 36;
const ACTIVE_SEGMENT_CENTER_MAX_RETRY_FRAMES = 72;
const ACTIVE_SEGMENT_STABILIZE_JUMP_THRESHOLD = 1;

// ============================================================
// Helper Functions
// ============================================================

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

function isActiveSegmentCenteredInScroller(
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

const INITIAL_VISIBLE_SEGMENT_COUNT = 120;
const TRANSCRIPT_EXPAND_CHUNK = 120;
const TRANSCRIPT_WINDOW_EDGE_BUFFER = 20;
const TRANSCRIPT_FAR_JUMP_LEAD = 40;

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

  // Study-basket jumps in intensive mode can land far from the current window.
  // Reset around the target instead of growing a huge transcript prefix from 0.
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

// ============================================================
// Audio Segment Block Component
// ============================================================

interface AudioSegmentBlockProps {
  segment: AudioSegment;
  isActive: boolean;
  highlightSet?: Set<string>;
  studyWordSet?: Set<string>;
  studyPhraseSet?: Set<string>;
  knownWords?: Set<string>;
  showHighlights?: boolean;
  getCollocations?: (sentence: string) => Collocation[];
  onClick?: () => void;
  onWordClick?: (word: string, sentence: string, keyWord?: string) => void;
  isBookmarked?: boolean;
  onToggleBookmark?: (segment: AudioSegment) => void;
}

function AudioSegmentBlock({
  segment,
  isActive,
  highlightSet,
  studyWordSet,
  studyPhraseSet,
  knownWords,
  showHighlights,
  getCollocations,
  onClick,
  onWordClick,
  isBookmarked,
  onToggleBookmark,
}: AudioSegmentBlockProps) {
  // Handle word click with event delegation
  const handleClick = useCallback(
    (e: React.MouseEvent) => {
      const target = e.target as HTMLElement;
      const word = target.dataset?.word;
      const sentence = target.dataset?.sentence;
      const keyWord = target.dataset?.keyWord;

      // Only allow word/collocation lookup on the currently active subtitle.
      // For non-active lines, any click should jump playback to that line.
      if (isActive && word && onWordClick) {
        e.stopPropagation();
        onWordClick(word.toLowerCase(), sentence || "", keyWord || undefined);
      } else {
        // Click on segment itself to seek
        onClick?.();
      }
    },
    [isActive, onClick, onWordClick],
  );

  return (
    <div
      onClick={handleClick}
      data-audio-segment-index={segment.index}
      data-audio-segment-active={isActive ? "true" : undefined}
      className={`
        px-3 sm:px-6 py-2 rounded-lg cursor-pointer transition-all duration-300 group
        ${
          isActive
            ? "bg-surface-card border-l-4 border-action-primary-bg shadow-soft opacity-100 sm:scale-[1.01]"
            : "hover:bg-surface-raised border-l-4 border-transparent opacity-70 hover:opacity-100"
        }
      `}
    >
      {/* Time indicator */}
      <div className="flex items-center justify-between gap-2 mb-0.5">
        <div className="flex items-center gap-2">
          <span
            className={`text-xs font-mono tracking-wide ${isActive ? "text-action-primary-bg font-bold" : "text-text-muted group-hover:text-text-secondary"}`}
          >
            {formatTime(segment.startTime)}
          </span>
          {isActive && (
            <span className="flex h-1.5 w-1.5 relative">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-action-primary-bg opacity-75"></span>
              <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-action-primary-bg"></span>
            </span>
          )}
        </div>
        {onToggleBookmark && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              onToggleBookmark(segment);
            }}
            className={`rounded-md border px-2 py-1 text-[10px] transition-colors ${
              isBookmarked
                ? "border-action-primary-bg/60 bg-action-primary-bg/20 text-action-primary-bg"
                : "border-border bg-surface-card text-text-muted hover:text-text-primary hover:bg-surface-raised"
            }`}
            title={isBookmarked ? "Remove bookmark" : "Bookmark sentence"}
          >
            <Bookmark
              className={`h-3 w-3 ${isBookmarked ? "fill-current" : ""}`}
            />
          </button>
        )}
      </div>

      {/* Sentences */}
        <div
          className={`space-y-0.5 text-base sm:text-lg leading-snug font-sans ${isActive ? "text-text-primary" : "text-text-secondary"}`}
        >
          {getSegmentSentences(segment).map((sentence: string, idx: number) => {
            const collocations = getCollocations?.(sentence) || [];
            return (
              <SentenceBlock
              key={idx}
              text={sentence}
              highlightSet={highlightSet}
              studyWordSet={studyWordSet}
              studyPhraseSet={studyPhraseSet}
              knownWords={knownWords}
              showHighlights={showHighlights}
              collocations={collocations}
            />
          );
        })}
      </div>
    </div>
  );
}

// ============================================================
// Speed Menu Component
// ============================================================

interface SpeedMenuProps {
  currentRate: number;
  onRateChange: (rate: number) => void;
  isOpen: boolean;
  onToggle: () => void;
}

function SpeedMenu({
  currentRate,
  onRateChange,
  isOpen,
  onToggle,
}: SpeedMenuProps) {
  return (
    <div className="relative z-40">
      <button
        onClick={onToggle}
        className="flex items-center gap-1 px-2 py-1 text-xs bg-surface-card rounded-lg text-text-secondary hover:text-text-primary hover:bg-surface-raised border border-border"
      >
        <Gauge className="w-3 h-3" />
        <span>{currentRate}x</span>
      </button>

      {isOpen && (
        <div className="absolute bottom-full mb-2 right-0 bg-surface-card border border-border rounded-lg shadow-soft z-50 backdrop-blur-xl overflow-hidden">
          {PLAYBACK_RATES.map((rate: number) => (
            <button
              key={rate}
              onClick={() => {
                onRateChange(rate);
                onToggle();
              }}
              className={`
                block w-full px-4 py-2 text-sm text-left hover:bg-surface-raised transition-colors
                ${rate === currentRate ? "text-action-primary-bg bg-action-primary-bg/10" : "text-text-primary"}
              `}
            >
              {rate}x
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ============================================================
// Player Controls Component
// ============================================================

interface PlayerControlsProps {
  isPlaying: boolean;
  isLoading: boolean;
  currentTime: number;
  duration: number;
  progress: number;
  playbackRate: number;
  loopMode: "off" | "segment" | "ab";
  loopStart: number | null;
  loopEnd: number | null;
  onTogglePlay: () => void;
  onSeek: (time: number) => void;
  onSkip: (seconds: number) => void;
  onPrevSegment: () => void;
  onNextSegment: () => void;
  onRateChange: (rate: number) => void;
  onToggleSegmentLoop: () => void;
  onSetABStart: () => void;
  onSetABEnd: () => void;
  onClearABLoop: () => void;
  onToggleABLoop: () => void;
}

function PlayerControls({
  isPlaying,
  isLoading,
  currentTime,
  duration,
  progress,
  playbackRate,
  loopMode,
  loopStart,
  loopEnd,
  onTogglePlay,
  onSeek,
  onSkip,
  onPrevSegment,
  onNextSegment,
  onRateChange,
  onToggleSegmentLoop,
  onSetABStart,
  onSetABEnd,
  onClearABLoop,
  onToggleABLoop,
}: PlayerControlsProps) {
  const [speedMenuOpen, setSpeedMenuOpen] = React.useState(false);
  const progressBarRef = useRef<HTMLDivElement>(null);
  const [isHovering, setIsHovering] = React.useState(false);

  // Handle progress bar click
  const handleProgressClick = useCallback(
    (e: React.MouseEvent) => {
      if (!progressBarRef.current || !duration) return;
      const rect = progressBarRef.current.getBoundingClientRect();
      const clickX = e.clientX - rect.left;
      const percentage = clickX / rect.width;
      onSeek(percentage * duration);
    },
    [duration, onSeek],
  );

  return (
    <div className="shrink-0 border-t border-border bg-surface-card/95 backdrop-blur-2xl z-30 pb-[max(0.5rem,env(safe-area-inset-bottom,0px))] lg:pb-3">
      {/* Progress Bar Container */}
      <div
        className="group relative h-4 -mt-2 cursor-pointer flex items-center"
        onMouseEnter={() => setIsHovering(true)}
        onMouseLeave={() => setIsHovering(false)}
        onClick={handleProgressClick}
        ref={progressBarRef}
      >
        {/* Track Background */}
        <div className="absolute left-0 right-0 h-1 bg-border/60 group-hover:h-1.5 transition-all duration-200" />

        {/* Buffered/Progress Track */}
        <div
          className="absolute left-0 h-1 bg-action-primary-bg group-hover:h-1.5 transition-all duration-200 shadow-[0_0_10px_rgba(var(--color-action-primary-bg-rgb),0.5)]"
          style={{ width: `${progress}%` }}
        />

        {/* Thumb (Only visible on hover) */}
        <div
          className={`absolute h-3 w-3 bg-action-primary-bg rounded-full shadow-soft transform -translate-x-1/2 transition-opacity duration-200 ${isHovering ? "opacity-100" : "opacity-0"}`}
          style={{ left: `${progress}%` }}
        />
      </div>

      {/* Mobile: time flanking progress bar (Spotify/Apple pattern) */}
      <div className="flex sm:hidden justify-between px-3 mt-0.5 mb-0.5">
        <span className="text-[10px] font-mono text-text-muted tabular-nums">
          {formatTime(currentTime)}
        </span>
        <span className="text-[10px] font-mono text-text-muted tabular-nums">
          {formatTime(duration)}
        </span>
      </div>

      {/* Controls */}
      <div className="px-3 sm:px-6 py-1.5 sm:py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5 sm:gap-0 max-w-4xl mx-auto w-full">
        {/* Time Display - desktop only (left column of the 3-column row) */}
        <div className="hidden sm:block w-36 whitespace-nowrap text-left text-xs font-mono font-medium text-text-muted tracking-wider tabular-nums">
          {formatTime(currentTime)} <span className="text-border">/</span>{" "}
          {formatTime(duration)}
        </div>

        {/* Main Controls - play/pause stays perfectly centered */}
        <div className="flex items-center justify-center gap-3 sm:gap-6">
          {/* Backward 30s */}
          <button
            onClick={() => onSkip(-30)}
            className="px-2 py-1 sm:px-2.5 sm:py-1.5 text-xs font-mono text-text-secondary hover:text-text-primary transition-all hover:bg-surface-raised rounded-full hover:scale-105 active:scale-95 border border-border"
            title="Jump backward 30s"
          >
            -30s
          </button>

          {/* Previous Sentence */}
          <button
            onClick={onPrevSegment}
            className="p-1.5 sm:p-2.5 text-text-muted hover:text-text-primary transition-all hover:bg-surface-raised rounded-full hover:scale-105 active:scale-95"
            title="Previous sentence"
          >
            <SkipBack className="w-4 h-4 sm:w-5 sm:h-5" />
          </button>

          {/* Play/Pause - Hero Button */}
          <button
            onClick={onTogglePlay}
            disabled={isLoading}
            className="p-3 sm:p-4 bg-action-primary-bg text-text-inverse rounded-full hover:bg-action-primary-bg/90 hover:scale-110 active:scale-95 transition-all duration-300 shadow-[0_0_18px_rgba(var(--color-action-primary-bg-rgb),0.25)] disabled:opacity-50 disabled:scale-100"
          >
            {isLoading ? (
              <Loader2 className="w-5 h-5 sm:w-6 sm:h-6 animate-spin" />
            ) : isPlaying ? (
              <Pause className="w-5 h-5 sm:w-6 sm:h-6 fill-current" />
            ) : (
              <Play className="w-5 h-5 sm:w-6 sm:h-6 ml-0.5 fill-current" />
            )}
          </button>

          {/* Next Sentence */}
          <button
            onClick={onNextSegment}
            className="p-1.5 sm:p-2.5 text-text-muted hover:text-text-primary transition-all hover:bg-surface-raised rounded-full hover:scale-105 active:scale-95"
            title="Next sentence"
          >
            <SkipForward className="w-4 h-4 sm:w-5 sm:h-5" />
          </button>

          {/* Forward 30s */}
          <button
            onClick={() => onSkip(30)}
            className="px-2 py-1 sm:px-2.5 sm:py-1.5 text-xs font-mono text-text-secondary hover:text-text-primary transition-all hover:bg-surface-raised rounded-full hover:scale-105 active:scale-95 border border-border"
            title="Jump forward 30s"
          >
            +30s
          </button>
        </div>

        {/* Loop Tools — mobile: pure centered buttons */}
        <div className="w-full sm:w-auto flex justify-center sm:justify-end items-center gap-1.5 sm:gap-2 flex-nowrap overflow-visible">
          <button
            onClick={onToggleSegmentLoop}
            className={`shrink-0 px-2 py-0.5 sm:py-1 rounded text-xs border transition-colors ${
              loopMode === "segment"
                ? "bg-action-primary-bg/15 text-action-primary-bg border-action-primary-bg/50"
                : "bg-surface-card text-text-secondary border-border hover:bg-surface-raised"
            }`}
            title="Loop current subtitle segment"
          >
            SEG
          </button>

          <button
            onClick={onSetABStart}
            className="shrink-0 px-2 py-0.5 sm:py-1 rounded text-xs border border-border bg-surface-card text-text-secondary hover:bg-surface-raised"
            title="Set A point"
          >
            A
          </button>

          <button
            onClick={onSetABEnd}
            className="shrink-0 px-2 py-0.5 sm:py-1 rounded text-xs border border-border bg-surface-card text-text-secondary hover:bg-surface-raised"
            title="Set B point"
          >
            B
          </button>

          <button
            onClick={onToggleABLoop}
            disabled={
              loopStart == null || loopEnd == null || loopEnd <= loopStart
            }
            className={`shrink-0 px-2 py-0.5 sm:py-1 rounded text-xs border transition-colors disabled:opacity-40 ${
              loopMode === "ab"
                ? "bg-action-primary-bg/15 text-action-primary-bg border-action-primary-bg/50"
                : "bg-surface-card text-text-secondary border-border hover:bg-surface-raised"
            }`}
            title="Toggle A-B loop"
          >
            A-B
          </button>

          <button
            onClick={onClearABLoop}
            className="shrink-0 px-2 py-0.5 sm:py-1 rounded text-xs border border-border bg-surface-card text-text-secondary hover:bg-surface-raised"
            title="Clear A-B points"
          >
            CLR
          </button>

          <SpeedMenu
            currentRate={playbackRate}
            onRateChange={onRateChange}
            isOpen={speedMenuOpen}
            onToggle={() => setSpeedMenuOpen(!speedMenuOpen)}
          />

          <div className="hidden md:flex items-center ml-1 pl-2 border-l border-border text-[11px] leading-5 font-mono text-text-muted whitespace-nowrap">
            <span>Loop: {loopMode.toUpperCase()}</span>
            {loopStart != null && (
              <span className="ml-2">A {formatTime(loopStart)}</span>
            )}
            {loopEnd != null && (
              <span className="ml-2">B {formatTime(loopEnd)}</span>
            )}
          </div>
        </div>
      </div>

      <div className="hidden sm:block md:hidden px-3 sm:px-6 mt-1 pb-2 sm:pb-3 text-[11px] leading-5 font-mono text-text-muted max-w-4xl mx-auto w-full text-center sm:text-right">
        Loop: {loopMode.toUpperCase()}
        {loopStart != null && ` | A ${formatTime(loopStart)}`}
        {loopEnd != null && ` | B ${formatTime(loopEnd)}`}
      </div>
    </div>
  );
}

// ============================================================
// Audio Player UI Component (Presentational)
// ============================================================

interface AudioPlayerUIProps extends ContentRendererProps {
  segments: AudioSegment[];
  state: AudioPlayerState;
  actions: AudioPlayerActions;
  hideTranscript?: boolean;
  focusReplayCount?: number;
  focusMarkLeadSeconds?: number;
  focusUnclearCount?: number;
  onFocusMark?: () => void;
  onTranscribe?: () => Promise<void>;
  isTranscribing?: boolean;
  bookmarkedSentenceKeys?: Set<string>;
  getSentenceKey?: (segment: AudioSegment) => string;
  onToggleSentenceBookmark?: (segment: AudioSegment) => void;
  onVisibleSegmentRangeChange?: (range: SegmentRange | null) => void;
}

export function AudioPlayerUI({
  bundle,
  segments,
  state,
  actions,
  hideTranscript = false,
  focusReplayCount = 2,
  focusMarkLeadSeconds = 4,
  focusUnclearCount = 0,
  onFocusMark,
  highlightSet,
  studyWordSet,
  studyPhraseSet,
  knownWords,
  showHighlights = true,
  getCollocations,
  onWordClick,
  onTranscribe,
  isTranscribing,
  bookmarkedSentenceKeys,
  getSentenceKey,
  onToggleSentenceBookmark,
  onVisibleSegmentRangeChange,
}: AudioPlayerUIProps) {
  const initialVisibleRange = useMemo(() => {
    if (segments.length <= 0) return null;
    return getCollocationVisibilitySegmentRange({
      activeSegmentIndex: state.activeSegmentIndex,
      segmentsLength: segments.length,
    });
  }, [segments.length, state.activeSegmentIndex]);

  const virtuosoRef = useRef<VirtuosoHandle | null>(null);
  const transcriptScrollerRef = useRef<HTMLElement | null>(null);
  const previousActiveSegmentIndexRef = useRef(state.activeSegmentIndex);
  const cancelActiveSegmentStabilizerRef = useRef<(() => void) | null>(null);
  const [visibleRange, setVisibleRange] = React.useState<SegmentRange | null>(
    initialVisibleRange,
  );

  useEffect(() => {
    if (hideTranscript || segments.length <= 0) {
      setVisibleRange(null);
      return;
    }

    setVisibleRange((prev) => {
      if (
        prev &&
        state.activeSegmentIndex >= prev.start &&
        state.activeSegmentIndex < prev.end
      ) {
        return prev;
      }
      return initialVisibleRange;
    });
  }, [
    bundle?.id,
    hideTranscript,
    initialVisibleRange,
    segments.length,
    state.activeSegmentIndex,
  ]);

  useEffect(() => {
    cancelActiveSegmentStabilizerRef.current?.();
    cancelActiveSegmentStabilizerRef.current = null;

    if (hideTranscript) return;
    if (
      state.activeSegmentIndex < 0 ||
      state.activeSegmentIndex >= segments.length
    ) {
      return;
    }

    const previousActiveSegmentIndex = previousActiveSegmentIndexRef.current;
    previousActiveSegmentIndexRef.current = state.activeSegmentIndex;

    scrollActiveSegmentIntoView(virtuosoRef.current, state.activeSegmentIndex);

    if (
      !shouldStabilizeActiveSegmentCenter(
        previousActiveSegmentIndex,
        state.activeSegmentIndex,
      )
    ) {
      return;
    }

    cancelActiveSegmentStabilizerRef.current = stabilizeActiveSegmentCenter({
      isCentered: () =>
        isActiveSegmentCenteredInScroller(
          transcriptScrollerRef.current,
          state.activeSegmentIndex,
        ),
      scroll: () =>
        scrollActiveSegmentIntoView(
          virtuosoRef.current,
          state.activeSegmentIndex,
        ),
      requestFrame: (callback) => window.requestAnimationFrame(callback),
      cancelFrame: (handle) => window.cancelAnimationFrame(handle),
    });

    return () => {
      cancelActiveSegmentStabilizerRef.current?.();
      cancelActiveSegmentStabilizerRef.current = null;
    };
  }, [hideTranscript, segments.length, state.activeSegmentIndex]);

  useEffect(() => {
    if (!hideTranscript) {
      return;
    }

    previousActiveSegmentIndexRef.current = state.activeSegmentIndex;
  }, [hideTranscript, state.activeSegmentIndex]);

  useEffect(() => {
    onVisibleSegmentRangeChange?.(hideTranscript ? null : visibleRange);
  }, [hideTranscript, onVisibleSegmentRangeChange, visibleRange]);

  const activeSegment = useMemo(() => {
    if (!segments.length) return null;
    const idx = state.activeSegmentIndex;
    if (idx >= 0 && idx < segments.length) {
      return segments[idx];
    }
    const currentTime = Number(state.currentTime || 0);
    return (
      segments.find(
        (segment) =>
          currentTime >= segment.startTime &&
          currentTime <= segment.endTime + 0.2,
      ) || null
    );
  }, [segments, state.activeSegmentIndex, state.currentTime]);

  const activeSegmentSentenceKey = useMemo(() => {
    if (!activeSegment || !getSentenceKey) return null;
    return getSentenceKey(activeSegment);
  }, [activeSegment, getSentenceKey]);

  const isActiveSegmentBookmarked =
    activeSegmentSentenceKey != null &&
    Boolean(bookmarkedSentenceKeys?.has(activeSegmentSentenceKey));

  // Handle segment click to seek
  const handleSegmentClick = useCallback(
    (index: number) => {
      if (index === state.activeSegmentIndex) {
        actions.seekToSegment(index);
        void actions.play();
        return;
      }

      actions.seekToSegment(index);
      if (!state.isPlaying) {
        actions.play();
      }
    },
    [actions, state.activeSegmentIndex, state.isPlaying],
  );

  const handlePrevSegment = useCallback(() => {
    const currentIndex = Math.max(0, state.activeSegmentIndex);
    const current = segments[currentIndex];
    const currentStart = current?.startTime ?? -Infinity;

    let target = currentIndex > 0 ? currentIndex - 1 : 0;
    let bestStart = -Infinity;
    // Find the latest segment whose start is strictly earlier than current.
    // This works even when transcript list order is imperfect.
    for (let i = 0; i < segments.length; i++) {
      const start = segments[i]?.startTime ?? -Infinity;
      if (start < currentStart - 0.001 && start > bestStart) {
        bestStart = start;
        target = i;
      }
    }

    actions.seekToSegment(target);
    if (!state.isPlaying) {
      actions.play();
    }
  }, [actions, segments, state.activeSegmentIndex, state.isPlaying]);

  const handleNextSegment = useCallback(() => {
    const currentIndex =
      state.activeSegmentIndex >= 0 ? state.activeSegmentIndex : 0;
    const current = segments[currentIndex];
    const currentStart = current?.startTime ?? -Infinity;

    let target =
      currentIndex >= 0 ? Math.min(segments.length - 1, currentIndex + 1) : 0;
    let bestStart = Infinity;
    // Find the earliest segment whose start is strictly later than current.
    // This works even when transcript list order is imperfect.
    for (let i = 0; i < segments.length; i++) {
      const start = segments[i]?.startTime ?? Infinity;
      if (start > currentStart + 0.001 && start < bestStart) {
        bestStart = start;
        target = i;
      }
    }

    actions.seekToSegment(target);
    if (!state.isPlaying) {
      actions.play();
    }
  }, [actions, segments, state.activeSegmentIndex, state.isPlaying]);

  const handleVirtuosoRangeChange = useCallback((range: ListRange) => {
    const nextRange = {
      start: range.startIndex,
      end: range.endIndex + 1,
    };

    setVisibleRange((prev) => {
      if (
        prev &&
        prev.start === nextRange.start &&
        prev.end === nextRange.end
      ) {
        return prev;
      }
      return nextRange;
    });
  }, []);

  return (
    <div className="flex flex-col h-full">
      {/* Subtitle Area */}
      <div className="flex-1 min-h-0">
        {hideTranscript ? (
          <div className="h-full overflow-y-auto overscroll-y-contain px-3 sm:px-6 pt-6 sm:pt-12 pb-40 scrollbar-thin scrollbar-thumb-border scrollbar-track-transparent hover:scrollbar-thumb-border-hover">
            <div className="py-6 sm:py-10">
              <div className="mx-auto max-w-2xl rounded-2xl border border-border bg-surface-card px-5 py-8 sm:px-8 sm:py-10 text-center shadow-soft">
                <p className="text-[11px] font-mono uppercase tracking-[0.25em] text-action-primary-bg">
                  Focus Listening Mode
                </p>
                <h2 className="mt-3 text-xl sm:text-2xl font-semibold text-text-primary">
                  Listen first, read later
                </h2>
                <p className="mt-2 text-sm text-text-muted">
                  Transcript is intentionally hidden to keep your ear in charge.
                </p>

                <div className="mt-5 grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-left">
                  <div className="rounded-lg border border-border bg-surface-canvas px-3 py-2">
                    <div className="text-[10px] uppercase tracking-wider text-text-muted">
                      Current Time
                    </div>
                    <div className="mt-1 text-sm font-mono text-text-primary">
                      {formatTime(state.currentTime)}
                    </div>
                  </div>
                  <div className="rounded-lg border border-border bg-surface-canvas px-3 py-2">
                    <div className="text-[10px] uppercase tracking-wider text-text-muted">
                      Active Sentence
                    </div>
                    <div className="mt-1 text-sm font-mono text-text-primary">
                      {activeSegment ? `#${activeSegment.index}` : "--"}
                    </div>
                  </div>
                  <div className="rounded-lg border border-border bg-surface-canvas px-3 py-2">
                    <div className="text-[10px] uppercase tracking-wider text-text-muted">
                      Unclear Marks
                    </div>
                    <div className="mt-1 text-sm font-mono text-text-primary">
                      {focusUnclearCount}
                    </div>
                  </div>
                </div>
              </div>

              <div className="mx-auto mt-3 max-w-2xl rounded-2xl border border-border bg-surface-card px-4 py-4 shadow-soft">
                <div className="text-[10px] font-mono uppercase tracking-[0.2em] text-text-muted">
                  Quick Action
                </div>
                <div className="mt-2 flex flex-col items-stretch justify-between gap-2.5 sm:flex-row sm:items-center">
                  <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                    <button
                      onClick={() => onFocusMark?.()}
                      disabled={!onFocusMark}
                      className="inline-flex h-9 w-full sm:w-auto items-center justify-center gap-2 rounded-full border border-action-primary-bg/35 bg-action-primary-bg/10 px-3 text-[11px] font-mono uppercase tracking-wider text-action-primary-bg transition-colors hover:bg-action-primary-bg/15 disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <span className="inline-flex h-5 min-w-[1.3rem] items-center justify-center rounded-full border border-action-primary-bg/30 bg-action-primary-bg/10 px-1 text-[10px] text-action-primary-bg">
                        M
                      </span>
                      Mark Unclear
                    </button>
                    <button
                      onClick={() =>
                        activeSegment &&
                        onToggleSentenceBookmark?.(activeSegment)
                      }
                      disabled={!activeSegment || !onToggleSentenceBookmark}
                      className="inline-flex h-9 w-full sm:w-auto items-center justify-center gap-2 rounded-full border border-action-primary-bg/35 bg-action-primary-bg/10 px-3 text-[11px] font-mono uppercase tracking-wider text-action-primary-bg transition-colors hover:bg-action-primary-bg/15 disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <span className="inline-flex h-5 min-w-[1.3rem] items-center justify-center rounded-full border border-action-primary-bg/30 bg-action-primary-bg/10 px-1 text-[10px] text-action-primary-bg">
                        S
                      </span>
                      {isActiveSegmentBookmarked ? "Saved" : "Save Sentence"}
                    </button>
                  </div>
                  <p className="text-[11px] text-text-muted sm:text-right">
                    M rewinds {focusMarkLeadSeconds}s and replays x
                    {focusReplayCount}. S bookmarks the current sentence.
                  </p>
                </div>
              </div>
            </div>
          </div>
        ) : segments.length > 0 ? (
          <Virtuoso
            ref={virtuosoRef}
            scrollerRef={(node) => {
              transcriptScrollerRef.current =
                node instanceof HTMLElement ? node : null;
            }}
            className="h-full overflow-y-auto overflow-x-hidden overscroll-y-contain px-3 sm:px-6 pt-6 sm:pt-12 pb-40 scrollbar-thin scrollbar-thumb-border scrollbar-track-transparent hover:scrollbar-thumb-border-hover"
            totalCount={segments.length}
            computeItemKey={(index) => segments[index]?.index ?? index}
            defaultItemHeight={84}
            overscan={{ main: 480, reverse: 240 }}
            increaseViewportBy={{ top: 360, bottom: 360 }}
            initialTopMostItemIndex={
              state.activeSegmentIndex >= 0 ? state.activeSegmentIndex : 0
            }
            rangeChanged={handleVirtuosoRangeChange}
            itemContent={(index) => {
              const segment = segments[index];
              const sentenceKey = getSentenceKey?.(segment);
              const isBookmarked =
                sentenceKey != null &&
                Boolean(bookmarkedSentenceKeys?.has(sentenceKey));
              const shouldShowSegmentCollocations =
                isSegmentWithinCollocationVisibilityRange({
                  segmentIndex: segment.index,
                  activeSegmentIndex: state.activeSegmentIndex,
                  segmentsLength: segments.length,
                  viewportRange: visibleRange,
                });

              return (
                <div className="mx-auto max-w-3xl py-0.5">
                  <AudioSegmentBlock
                    segment={segment}
                    isActive={segment.index === state.activeSegmentIndex}
                    highlightSet={highlightSet}
                    studyWordSet={studyWordSet}
                    studyPhraseSet={studyPhraseSet}
                    knownWords={knownWords}
                    showHighlights={showHighlights}
                    getCollocations={
                      shouldShowSegmentCollocations
                        ? getCollocations
                        : undefined
                    }
                    onClick={() => handleSegmentClick(segment.index)}
                    onWordClick={onWordClick}
                    isBookmarked={isBookmarked}
                    onToggleBookmark={onToggleSentenceBookmark}
                  />
                </div>
              );
            }}
          />
        ) : (
          <div className="text-center text-text-muted py-12 space-y-4">
            <div>
              <p>No subtitle segments available.</p>
              <p className="text-sm mt-2 opacity-60">
                Audio will play without synchronized text.
              </p>
            </div>

            {onTranscribe && (
              <button
                onClick={onTranscribe}
                disabled={isTranscribing}
                className="
                    inline-flex items-center gap-2 px-4 py-2
                    bg-surface-card hover:bg-surface-raised active:bg-border/40
                    border border-border rounded-full
                    text-sm font-medium text-text-secondary transition-all
                    disabled:opacity-50 disabled:cursor-not-allowed
                  "
              >
                {isTranscribing ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Starting Transcription...</span>
                  </>
                ) : (
                  <>
                    <span className="relative flex h-2 w-2">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-action-primary-bg opacity-75"></span>
                      <span className="relative inline-flex rounded-full h-2 w-2 bg-action-primary-bg"></span>
                    </span>
                    <span>Auto-Transcribe with AI</span>
                  </>
                )}
              </button>
            )}
          </div>
        )}
      </div>

      {/* Player Controls */}
      <PlayerControls
        isPlaying={state.isPlaying}
        isLoading={state.isLoading}
        currentTime={state.currentTime}
        duration={state.duration}
        progress={state.progress}
        playbackRate={state.playbackRate}
        loopMode={state.loopMode}
        loopStart={state.loopStart}
        loopEnd={state.loopEnd}
        onTogglePlay={actions.togglePlay}
        onSeek={actions.seekTo}
        onSkip={actions.skip}
        onPrevSegment={handlePrevSegment}
        onNextSegment={handleNextSegment}
        onRateChange={actions.setPlaybackRate}
        onToggleSegmentLoop={actions.toggleSegmentLoop}
        onSetABStart={actions.setABStart}
        onSetABEnd={actions.setABEnd}
        onClearABLoop={actions.clearABLoop}
        onToggleABLoop={actions.toggleABLoop}
      />
    </div>
  );
}

// ============================================================
// Main Component
// ============================================================

function AudioContentRendererComponent(props: ContentRendererProps) {
  const { bundle } = props;

  // Convert ContentBlocks to AudioSegments
  const segments: AudioSegment[] = useMemo(() => {
    return bundle.blocks
      .filter((block) => block.type === "audio_segment")
      .map((block, idx) => ({
        index: idx,
        text: block.text || "",
        sentences: getSegmentSentences(block),
        startTime: block.start_time || 0,
        endTime: block.end_time || 0,
      }));
  }, [bundle.blocks]);

  // Audio player hook
  const { state, actions } = useAudioPlayer({
    audioUrl: resolveBackendResourceUrl(bundle.audio_url || "", {
      accessTokenFallback: "never",
    }),
    segments,
  });

  return (
    <AudioPlayerUI
      {...props}
      segments={segments}
      state={state}
      actions={actions}
    />
  );
}

// ============================================================
// Renderer Class
// ============================================================

export class AudioContentRenderer implements ContentRenderer {
  readonly name = "AudioContentRenderer";

  canRender(bundle: ContentBundle): boolean {
    // Only render audiobook content (Podcast has its own dedicated UI)
    return (
      bundle.source_type === "audiobook" ||
      (bundle.audio_url !== undefined &&
        bundle.audio_url !== null &&
        bundle.blocks.some((b) => b.type === "audio_segment"))
    );
  }

  render(props: ContentRendererProps): React.ReactNode {
    return <AudioContentRendererComponent {...props} />;
  }
}

// Export the component for direct use
export { AudioContentRendererComponent };

export default AudioContentRenderer;
