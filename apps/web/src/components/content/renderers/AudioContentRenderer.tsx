// apps/web/src/components/content/renderers/AudioContentRenderer.tsx

import React, {
  memo,
  useCallback,
  useMemo,
  useRef,
  useEffect,
  useLayoutEffect,
} from "react";
import { useI18n } from "@noquitlingo/i18n/react";
import { Virtuoso, type ListRange, type VirtuosoHandle } from "react-virtuoso";
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Loader2,
  Gauge,
  Bookmark,
  Repeat,
  Scissors,
  Eye,
  X,
} from "lucide-react";
import {
  useAudioPlayer,
  PodcastWordFocusContext,
  usePodcastWordFocus,
  PLAYBACK_RATES,
  type AudioPlayerFailure,
  type AudioSegment,
  type AudioPlayerState,
  type AudioPlayerActions,
} from "@noquitlingo/shared";
import type {
  ContentRenderer,
  ContentRendererProps,
  ContentBundle,
  ContentInlineSpan,
  Collocation,
} from "../types";
import { SentenceBlock } from "../shared";
import {
  getCollocationVisibilitySegmentRange,
  isSegmentWithinCollocationVisibilityRange,
  type SegmentRange,
} from "../shared/collocationWindow";
import { resolveBackendResourceUrl } from "../../../utils/mediaUrl";
import {
  buildAudioSegments,
  getSegmentSentences,
} from "../../../views/player/segmentText";
import { PlaybackSeekTrack } from "../../audio/PlaybackSeekTrack";
import {
  PodcastTranscriptActionDock,
  type PodcastKeymapMode,
  type PodcastTranscriptVisibility,
} from "../../podcast/PodcastIntensiveControls";
import { PodcastABLoopControl } from "../../podcast/PodcastABLoopControl";
import { ABLoopIcon } from "../../ui/ABLoopIcon";
import { reportWebActionFailure } from "../../../utils/actionFailureReporting";
import {
  formatTime,
  getSegmentBookmarkButtonClass,
  getSegmentBookmarkIconClass,
  isActiveSegmentCenteredInScroller,
  scrollActiveSegmentIntoView,
  shouldStabilizeActiveSegmentCenter,
  stabilizeActiveSegmentCenter,
} from "./audioContentRendererHelpers";

export interface AudioRendererPlaybackContext {
  isPlaying: boolean;
  isLoading: boolean;
  positionSec: number;
  durationSec: number;
  playbackRate: number;
  activeSegmentIndex: number;
  loopMode: "off" | "segment" | "ab";
  loopStart: number | null;
  loopEnd: number | null;
}

export interface AudioRendererReplayContext {
  segmentIndex?: number;
  startSec?: number;
  endSec?: number;
  trigger: "button" | "seek" | "loop";
  triggerDetail: string;
}

interface AudioContextCallbacks {
  onAudioPlaybackContextChange?: (
    context: AudioRendererPlaybackContext,
  ) => void;
  onAudioSegmentReplay?: (context: AudioRendererReplayContext) => void;
}

// ============================================================
// Audio Segment Block Component
// ============================================================

export type AudioTranscriptRevealTrigger = "pointer" | "keyboard";

interface AudioSegmentBlockProps {
  segment: AudioSegment;
  wordFocus?: ReturnType<typeof usePodcastWordFocus>;
  wordFocusEnabled: boolean;
  isActive: boolean;
  transcriptVisibility: PodcastTranscriptVisibility;
  replayContextRevealed: boolean;
  manuallyRevealed: boolean;
  onMaskedPeek: (index: number, trigger: AudioTranscriptRevealTrigger) => void;
  highlightSet?: Set<string>;
  studyWordSet?: Set<string>;
  studyPhraseSet?: Set<string>;
  wordbookPhraseSet?: Set<string>;
  knownWords?: Set<string>;
  showHighlights?: boolean;
  getCollocations?: (sentence: string) => Collocation[];
  onSelectSegment?: (index: number) => void;
  onWordClick?: (
    word: string,
    sentence: string,
    keyWord?: string,
    segmentIndex?: number,
  ) => void;
  isBookmarked?: boolean;
  onToggleBookmark?: (segment: AudioSegment) => void;
  bookmarkShortcut?: string;
  isClipped?: boolean;
  onToggleClip?: (segment: AudioSegment) => void;
}

const AudioSegmentBlock = memo(function AudioSegmentBlock({
  segment,
  wordFocus,
  wordFocusEnabled,
  isActive,
  transcriptVisibility,
  replayContextRevealed,
  manuallyRevealed,
  onMaskedPeek,
  highlightSet,
  studyWordSet,
  studyPhraseSet,
  wordbookPhraseSet,
  knownWords,
  showHighlights,
  getCollocations,
  onSelectSegment,
  onWordClick,
  isBookmarked,
  onToggleBookmark,
  bookmarkShortcut,
  isClipped = false,
  onToggleClip,
}: AudioSegmentBlockProps) {
  const { t } = useI18n();
  const bookmarked = Boolean(isBookmarked);
  const transcriptMasked = transcriptVisibility === "mask";
  const transcriptVisible =
    !transcriptMasked || replayContextRevealed || manuallyRevealed;
  const timedRow = wordFocusEnabled && Boolean(segment.timedSpans?.length);
  const focusReading = timedRow && transcriptVisible;
  const timestampVisible = transcriptVisible;
  const maskedPeekAvailable = !transcriptVisible;
  const canLookupWords = transcriptVisible && (isActive || transcriptMasked);
  const segmentSentences = getSegmentSentences(segment);
  const wordSpans = useMemo<ContentInlineSpan[] | undefined>(
    () =>
      wordFocus?.parts.map(({ start, end, index }) => ({
        kind: "playback-word",
        start,
        end,
        attributes: { index: String(index) },
      })),
    [wordFocus],
  );
  const bookmarkActionLabel = t(
    bookmarked
      ? "content:audio.removeBookmark"
      : "content:audio.bookmarkSentence",
  );
  const bookmarkTooltipLabel = t(
    bookmarked ? "content:audio.remove" : "content:audio.save",
  );

  const handleClick = useCallback(
    (event: React.MouseEvent) => {
      if (maskedPeekAvailable) {
        event.preventDefault();
        onMaskedPeek(segment.index, "pointer");
        return;
      }

      const target =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>("[data-word]")
          : null;
      const word = target?.dataset.word;
      const sentence = target?.dataset.sentence;
      const keyWord = target?.dataset.keyWord;

      if (canLookupWords && word && onWordClick) {
        event.stopPropagation();
        onWordClick(
          word.toLowerCase(),
          sentence || "",
          keyWord || undefined,
          segment.index,
        );
      } else if (!transcriptMasked) {
        onSelectSegment?.(segment.index);
      }
    },
    [
      canLookupWords,
      onMaskedPeek,
      onSelectSegment,
      onWordClick,
      segment.index,
      transcriptMasked,
      maskedPeekAvailable,
    ],
  );

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (
        !maskedPeekAvailable ||
        event.target !== event.currentTarget ||
        (event.key !== "Enter" && event.key !== " ")
      ) {
        return;
      }
      event.preventDefault();
      onMaskedPeek(segment.index, "keyboard");
    },
    [maskedPeekAvailable, onMaskedPeek, segment.index],
  );

  return (
    <div
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      role={maskedPeekAvailable ? "button" : undefined}
      tabIndex={maskedPeekAvailable ? 0 : undefined}
      aria-label={
        maskedPeekAvailable ? t("player:transcript.revealSentence") : undefined
      }
      dir="ltr"
      data-audio-segment-index={segment.index}
      data-audio-segment-active={isActive ? "true" : undefined}
      data-audio-segment-visible={transcriptVisible ? "true" : "false"}
      data-audio-segment-masked={transcriptMasked ? "true" : undefined}
      data-audio-segment-replay-context={
        replayContextRevealed ? "true" : undefined
      }
      className={`
        px-3 sm:px-6 py-2 rounded-lg cursor-pointer transition-colors duration-100 group outline-none
        ${maskedPeekAvailable ? "focus-visible:ring-2 focus-visible:ring-action-primary-bg/60" : ""}
        ${
          isActive
            ? `bg-surface-card border-s-4 border-action-primary-bg shadow-soft opacity-100 ${timedRow ? "" : "sm:scale-[1.01]"}`
            : replayContextRevealed
              ? "bg-surface-card/75 border-s-4 border-transparent opacity-100"
              : `hover:bg-surface-raisedHover border-s-4 border-transparent ${focusReading ? "" : "opacity-70 hover:opacity-100"}`
        }
      `}
    >
      <div
        data-audio-segment-timeline-slot="true"
        className="relative mb-0.5 flex items-center justify-between gap-2"
      >
        <div
          data-audio-segment-timeline-content="true"
          className="flex w-full items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2">
            <span
              data-audio-segment-time="true"
              aria-hidden={!timestampVisible || undefined}
              className={`font-mono text-xs tracking-wide ${isActive ? "font-bold text-action-primary-bg" : "text-text-muted group-hover:text-text-secondary"} ${!timestampVisible ? "select-none blur-[3px]" : ""}`}
            >
              {formatTime(segment.startTime)}
            </span>
            {isActive ? (
              <span
                data-audio-segment-playback-indicator="true"
                aria-hidden="true"
                className={`relative flex h-1.5 w-1.5 ${transcriptMasked ? "invisible" : ""}`}
              >
                <span className="absolute inline-flex h-full w-full motion-safe:animate-ping rounded-full bg-action-primary-bg opacity-75" />
                <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-action-primary-bg" />
              </span>
            ) : null}
          </div>
          <div className="flex items-center gap-1">
            {transcriptMasked && replayContextRevealed && isActive ? (
              <span className="inline-flex items-center gap-1 text-[9px] font-medium uppercase tracking-[0.12em] text-text-muted">
                <Eye aria-hidden="true" className="h-3 w-3" />
                {t("content:audio.replayContext")}
              </span>
            ) : null}
            {onToggleBookmark ? (
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  onToggleBookmark(segment);
                }}
                className={getSegmentBookmarkButtonClass(bookmarked)}
                aria-label={
                  bookmarkShortcut
                    ? `${bookmarkActionLabel} (${bookmarkShortcut})`
                    : bookmarkActionLabel
                }
                aria-pressed={bookmarked}
                title={
                  bookmarkShortcut
                    ? `${bookmarkTooltipLabel} (${bookmarkShortcut})`
                    : bookmarkTooltipLabel
                }
              >
                <Bookmark
                  aria-hidden="true"
                  className={getSegmentBookmarkIconClass(bookmarked)}
                />
              </button>
            ) : transcriptVisible && bookmarked ? (
              <Bookmark
                role="img"
                aria-label={t("player:basket.saved")}
                className={getSegmentBookmarkIconClass(true)}
              />
            ) : null}
            {onToggleClip ? (
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  onToggleClip(segment);
                }}
                aria-label={t(
                  isClipped
                    ? "content:audio.removeClipShortcut"
                    : "content:audio.clipMomentShortcut",
                )}
                aria-pressed={isClipped}
                title={t(
                  isClipped
                    ? "content:audio.removeClipShortcut"
                    : "content:audio.clipMomentShortcut",
                )}
                className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border transition-colors ${
                  isClipped
                    ? "border-action-primary-bg/45 bg-action-primary-bg/10 text-action-primary-bg"
                    : "border-border bg-surface-card text-text-muted hover:bg-surface-raisedHover hover:text-text-primary"
                }`}
              >
                <Scissors aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>
        </div>
      </div>

      <div
        data-audio-segment-text="true"
        aria-hidden={!transcriptVisible || undefined}
        inert={!transcriptVisible || undefined}
        className={`space-y-0.5 font-sans text-base leading-snug sm:text-lg ${isActive ? "text-text-primary" : focusReading ? "text-text-primary/80" : "text-text-secondary"} ${!transcriptVisible ? "pointer-events-none select-none opacity-80 blur-[3px]" : ""}`}
      >
        {/* Mask changes paint only: plain-text replacements wrap differently
            from SentenceBlock and invalidate the virtual list's row heights. */}
        <PodcastWordFocusContext.Provider value={wordFocus ?? null}>
          {segmentSentences.map((sentence: string, index: number) => (
            <SentenceBlock
              key={index}
              text={sentence}
              inlineSpans={transcriptVisible ? wordSpans : undefined}
              highlightSet={highlightSet}
              studyWordSet={studyWordSet}
              studyPhraseSet={studyPhraseSet}
              wordbookPhraseSet={wordbookPhraseSet}
              knownWords={knownWords}
              showHighlights={showHighlights}
              collocations={getCollocations?.(sentence)}
              interactiveWords={canLookupWords}
            />
          ))}
        </PodcastWordFocusContext.Provider>
      </div>
    </div>
  );
});

interface TranscriptViewportProps {
  virtuosoRef: React.RefObject<VirtuosoHandle | null>;
  transcriptScrollerRef: React.RefObject<HTMLElement | null>;
  segments: AudioSegment[];
  activeSegmentIndex: number;
  wordFocus: ReturnType<typeof usePodcastWordFocus>;
  wordFocusEnabled: boolean;
  visibleRange: SegmentRange | null;
  onVisibleRangeChange: (range: ListRange) => void;
  onSelectSegment: (index: number) => void;
  transcriptVisibility: PodcastTranscriptVisibility;
  replayRevealedSegmentIndexes: ReadonlySet<number>;
  manuallyRevealedSegmentIndexes: ReadonlySet<number>;
  onMaskedPeek: (index: number, trigger: AudioTranscriptRevealTrigger) => void;
  highlightSet?: Set<string>;
  studyWordSet?: Set<string>;
  studyPhraseSet?: Set<string>;
  wordbookPhraseSet?: Set<string>;
  knownWords?: Set<string>;
  showHighlights?: boolean;
  getCollocations?: (sentence: string) => Collocation[];
  onWordClick?: (
    word: string,
    sentence: string,
    keyWord?: string,
    segmentIndex?: number,
  ) => void;
  bookmarkedSentenceKeys?: Set<string>;
  getSentenceKey?: (segment: AudioSegment) => string;
  onToggleSentenceBookmark?: (segment: AudioSegment) => void;
  bookmarkShortcut?: string;
  clippedSegmentIndexes?: Set<number>;
  onClipSegment?: (segment: AudioSegment) => void;
}

const TranscriptViewport = memo(function TranscriptViewport({
  virtuosoRef,
  transcriptScrollerRef,
  segments,
  activeSegmentIndex,
  wordFocus,
  wordFocusEnabled,
  visibleRange,
  onVisibleRangeChange,
  onSelectSegment,
  transcriptVisibility,
  replayRevealedSegmentIndexes,
  manuallyRevealedSegmentIndexes,
  onMaskedPeek,
  highlightSet,
  studyWordSet,
  studyPhraseSet,
  wordbookPhraseSet,
  knownWords,
  showHighlights,
  getCollocations,
  onWordClick,
  bookmarkedSentenceKeys,
  getSentenceKey,
  onToggleSentenceBookmark,
  bookmarkShortcut,
  clippedSegmentIndexes,
  onClipSegment,
}: TranscriptViewportProps) {
  return (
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
      initialTopMostItemIndex={activeSegmentIndex >= 0 ? activeSegmentIndex : 0}
      rangeChanged={onVisibleRangeChange}
      itemContent={(index) => {
        const segment = segments[index];
        const sentenceKey = getSentenceKey?.(segment);
        const isBookmarked =
          sentenceKey != null &&
          Boolean(bookmarkedSentenceKeys?.has(sentenceKey));
        const shouldShowSegmentCollocations =
          isSegmentWithinCollocationVisibilityRange({
            segmentIndex: segment.index,
            activeSegmentIndex,
            segmentsLength: segments.length,
            viewportRange: visibleRange,
          });

        return (
          <div className="mx-auto max-w-3xl py-0.5">
            <AudioSegmentBlock
              segment={segment}
              isActive={segment.index === activeSegmentIndex}
              wordFocusEnabled={wordFocusEnabled}
              wordFocus={
                segment.index === activeSegmentIndex ? wordFocus : undefined
              }
              transcriptVisibility={transcriptVisibility}
              replayContextRevealed={replayRevealedSegmentIndexes.has(
                segment.index,
              )}
              manuallyRevealed={manuallyRevealedSegmentIndexes.has(
                segment.index,
              )}
              onMaskedPeek={onMaskedPeek}
              highlightSet={highlightSet}
              studyWordSet={studyWordSet}
              studyPhraseSet={studyPhraseSet}
              wordbookPhraseSet={wordbookPhraseSet}
              knownWords={knownWords}
              showHighlights={showHighlights}
              getCollocations={
                shouldShowSegmentCollocations ? getCollocations : undefined
              }
              onSelectSegment={onSelectSegment}
              onWordClick={onWordClick}
              isBookmarked={isBookmarked}
              onToggleBookmark={onToggleSentenceBookmark}
              bookmarkShortcut={bookmarkShortcut}
              isClipped={Boolean(clippedSegmentIndexes?.has(segment.index))}
              onToggleClip={
                segment.index === activeSegmentIndex ? onClipSegment : undefined
              }
            />
          </div>
        );
      }}
    />
  );
});

// ============================================================
// Speed Menu Component
// ============================================================

interface SpeedMenuProps {
  currentRate: number;
  onRateChange: (rate: number) => void;
  isOpen: boolean;
  onToggle: () => void;
  title: string;
}

function SpeedMenu({
  currentRate,
  onRateChange,
  isOpen,
  onToggle,
  title,
}: SpeedMenuProps) {
  return (
    <div className="relative z-40">
      <button
        onClick={onToggle}
        title={title}
        className="flex items-center gap-1 px-2 py-1 text-xs bg-surface-card rounded-lg text-text-secondary hover:text-text-primary hover:bg-surface-raisedHover border border-border"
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
                block w-full px-4 py-2 text-sm text-left hover:bg-surface-raisedHover transition-colors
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
  onRetryAudio?: () => void;
  onSeek: (time: number) => void;
  onSkip: (seconds: number) => void;
  onPrevSegment: () => void;
  onNextSegment: () => void;
  hasSegments: boolean;
  onRateChange: (rate: number) => void;
  onToggleSegmentLoop: () => void;
  onSetABStart: () => void;
  onSetABEnd: () => void;
  onClearABLoop: () => void;
  onToggleABLoop: () => void;
  podcastABLoopControl?: React.ReactNode;
  showShortcutHints: boolean;
  keymapMode: PodcastKeymapMode;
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
  onRetryAudio,
  onSeek,
  onSkip,
  onPrevSegment,
  onNextSegment,
  hasSegments,
  onRateChange,
  onToggleSegmentLoop,
  onSetABStart,
  onSetABEnd,
  onClearABLoop,
  onToggleABLoop,
  podcastABLoopControl,
  showShortcutHints,
  keymapMode,
}: PlayerControlsProps) {
  const { t } = useI18n();
  const [speedMenuOpen, setSpeedMenuOpen] = React.useState(false);
  const [scrubTime, setScrubTime] = React.useState<number | null>(null);
  const isScrubbingRef = useRef(false);
  const seekDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const displayedTime = scrubTime ?? currentTime;
  const displayedProgress =
    scrubTime != null && seekDuration > 0
      ? (scrubTime / seekDuration) * 100
      : progress;
  const cancelScrub = () => {
    isScrubbingRef.current = false;
    setScrubTime(null);
  };
  const startTime = loopStart == null ? null : formatTime(loopStart);
  const endTime = loopEnd == null ? null : formatTime(loopEnd);
  const setALabel = t("player:loop.setA");
  const setBLabel = t("player:loop.setB");
  const hasABRange =
    loopStart != null && loopEnd != null && loopEnd > loopStart;
  const abActive = hasABRange && loopMode === "ab";
  const withShortcut = (label: string, shortcut: string) =>
    showShortcutHints
      ? t("player:hotkeys.shortcutHint", { action: label, shortcut })
      : label;
  const playPauseLabel = t(
    onRetryAudio
      ? "common:actions.retry"
      : isPlaying
        ? "player:actions.pauseAudio"
        : "player:actions.playAudio",
  );
  const previousSentenceShortcut = keymapMode === "vim" ? "k" : "ArrowUp";
  const nextSentenceShortcut = keymapMode === "vim" ? "j" : "ArrowDown";

  return (
    <div className="shrink-0 bg-surface-card/95 backdrop-blur-2xl z-30 pb-[max(0.5rem,env(safe-area-inset-bottom,0px))] lg:pb-3">
      <div
        dir="ltr"
        className="relative -mt-1.5 h-4 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-action-primary-bg"
      >
        <PlaybackSeekTrack
          progressPercent={displayedProgress}
          scrubbing={scrubTime != null}
        />
        <input
          type="range"
          aria-label={t("player:actions.seekAudio")}
          aria-valuetext={formatTime(displayedTime)}
          min={0}
          max={seekDuration}
          step={0.1}
          value={Math.max(0, Math.min(seekDuration, displayedTime))}
          disabled={seekDuration === 0}
          className="absolute inset-0 m-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-default"
          onPointerDown={(event) => {
            if (event.button > 0) return;
            isScrubbingRef.current = true;
            setScrubTime(Number(event.currentTarget.value));
            event.currentTarget.setPointerCapture?.(event.pointerId);
          }}
          onChange={(event) => {
            const time = Number(event.currentTarget.value);
            if (isScrubbingRef.current) {
              setScrubTime(time);
            } else {
              onSeek(time);
            }
          }}
          onPointerUp={(event) => {
            if (!isScrubbingRef.current) return;
            onSeek(Number(event.currentTarget.value));
            cancelScrub();
          }}
          onPointerCancel={cancelScrub}
          onLostPointerCapture={cancelScrub}
          onBlur={cancelScrub}
        />
      </div>

      <div
        data-audio-progress-time
        className="flex w-full justify-between px-12 sm:px-24 mt-0.5 mb-0.5"
      >
        <span className="text-[10px] font-mono text-text-muted tabular-nums">
          {formatTime(displayedTime)}
        </span>
        <span className="text-[10px] font-mono text-text-muted tabular-nums">
          {formatTime(duration)}
        </span>
      </div>

      {/* Controls */}
      <div
        data-audio-player-controls
        className="px-3 sm:px-6 py-2 sm:py-4 flex flex-col items-center gap-2.5 max-w-4xl mx-auto w-full"
      >
        {/* Main Controls - play/pause stays perfectly centered */}
        <div className="flex items-center justify-center gap-3 sm:gap-6">
          {/* Backward 30s */}
          <button
            onClick={() => onSkip(-30)}
            aria-label={t("content:audio.jumpBack30")}
            className="px-2 py-1 sm:px-2.5 sm:py-1.5 text-xs font-mono text-text-secondary hover:text-text-primary transition-all hover:bg-surface-raisedHover rounded-full hover:scale-105 active:scale-95 border border-border"
            title={t("content:audio.jumpBack30")}
          >
            -30s
          </button>

          {/* Previous Sentence */}
          <button
            onClick={onPrevSegment}
            disabled={!hasSegments}
            aria-label={t("content:audio.previousSentence")}
            className="p-1.5 sm:p-2.5 text-text-muted enabled:hover:text-text-primary transition-all enabled:hover:bg-surface-raisedHover rounded-full enabled:hover:scale-105 active:scale-95 disabled:opacity-50"
            title={withShortcut(
              t("content:audio.previousSentence"),
              previousSentenceShortcut,
            )}
          >
            <SkipBack className="w-4 h-4 sm:w-5 sm:h-5" />
          </button>

          {/* Play/Pause - Hero Button */}
          <button
            onClick={onRetryAudio ?? onTogglePlay}
            disabled={isLoading}
            aria-label={playPauseLabel}
            title={
              onRetryAudio
                ? playPauseLabel
                : withShortcut(playPauseLabel, t("player:hotkeys.space"))
            }
            className="p-3 sm:p-4 bg-action-primary-bg text-text-inverse rounded-full hover:bg-action-primary-bg/90 hover:scale-110 active:scale-95 transition-all duration-300 shadow-[0_0_18px_rgba(var(--color-action-primary-bg-rgb),0.25)] disabled:opacity-50 disabled:scale-100"
          >
            {isLoading ? (
              <Loader2 className="w-5 h-5 sm:w-6 sm:h-6 animate-spin" />
            ) : onRetryAudio ? (
              <span className="text-sm font-semibold">{playPauseLabel}</span>
            ) : isPlaying ? (
              <Pause className="w-5 h-5 sm:w-6 sm:h-6 fill-current" />
            ) : (
              <Play className="w-5 h-5 sm:w-6 sm:h-6 ml-0.5 fill-current" />
            )}
          </button>

          {/* Next Sentence */}
          <button
            onClick={onNextSegment}
            disabled={!hasSegments}
            aria-label={t("content:audio.nextSentence")}
            className="p-1.5 sm:p-2.5 text-text-muted enabled:hover:text-text-primary transition-all enabled:hover:bg-surface-raisedHover rounded-full enabled:hover:scale-105 active:scale-95 disabled:opacity-50"
            title={withShortcut(
              t("content:audio.nextSentence"),
              nextSentenceShortcut,
            )}
          >
            <SkipForward className="w-4 h-4 sm:w-5 sm:h-5" />
          </button>

          {/* Forward 30s */}
          <button
            onClick={() => onSkip(30)}
            aria-label={t("content:audio.jumpForward30")}
            className="px-2 py-1 sm:px-2.5 sm:py-1.5 text-xs font-mono text-text-secondary hover:text-text-primary transition-all hover:bg-surface-raisedHover rounded-full hover:scale-105 active:scale-95 border border-border"
            title={t("content:audio.jumpForward30")}
          >
            +30s
          </button>
        </div>

        {/* Loop Tools — mobile: pure centered buttons */}
        <div
          data-audio-loop-tools
          className="w-full min-w-0 flex flex-wrap justify-center items-center gap-1.5 sm:gap-2 overflow-visible"
        >
          <div
            data-audio-loop-actions
            className="inline-flex flex-wrap justify-center items-center gap-1.5 sm:gap-2"
          >
            <button
              onClick={onToggleSegmentLoop}
              disabled={!hasSegments}
              aria-label={t("player:loop.currentSegment")}
              aria-pressed={loopMode === "segment"}
              className={`inline-flex shrink-0 items-center gap-1 px-1.5 sm:px-2 py-0.5 sm:py-1 rounded text-xs border transition-colors disabled:opacity-50 ${
                loopMode === "segment"
                  ? "bg-action-primary-bg/15 text-action-primary-bg border-action-primary-bg/50"
                  : "bg-surface-card text-text-secondary border-border hover:bg-surface-raisedHover"
              }`}
              title={withShortcut(t("player:loop.currentSegment"), "L")}
            >
              <Repeat className="h-3 w-3" />
              <span data-audio-loop-mobile-label className="sm:hidden">
                {t("player:loop.line")}
              </span>
              <span data-audio-loop-desktop-label className="hidden sm:inline">
                {t("player:loop.action")}
              </span>
            </button>

            {podcastABLoopControl ?? (
              <>
                <button
                  onClick={onSetABStart}
                  aria-label={
                    startTime ? `${setALabel} (${startTime})` : setALabel
                  }
                  className={`inline-flex shrink-0 items-center gap-1 px-1.5 sm:px-2 py-0.5 sm:py-1 rounded text-xs border transition-colors ${
                    loopStart != null
                      ? "border-action-primary-bg/50 bg-action-primary-bg/15 text-action-primary-bg"
                      : "border-border bg-surface-card text-text-secondary hover:bg-surface-raisedHover"
                  }`}
                  title={setALabel}
                >
                  <ABLoopIcon mark="A" />
                  {startTime && <span dir="ltr">{startTime}</span>}
                </button>

                <button
                  onClick={onSetABEnd}
                  aria-label={endTime ? `${setBLabel} (${endTime})` : setBLabel}
                  className={`inline-flex shrink-0 items-center gap-1 px-1.5 sm:px-2 py-0.5 sm:py-1 rounded text-xs border transition-colors ${
                    loopEnd != null
                      ? "border-action-primary-bg/50 bg-action-primary-bg/15 text-action-primary-bg"
                      : "border-border bg-surface-card text-text-secondary hover:bg-surface-raisedHover"
                  }`}
                  title={setBLabel}
                >
                  <ABLoopIcon mark="B" />
                  {endTime && <span dir="ltr">{endTime}</span>}
                </button>

                <button
                  onClick={onToggleABLoop}
                  aria-label={t("player:loop.toggleAb")}
                  aria-pressed={abActive}
                  disabled={!hasABRange}
                  className={`inline-flex shrink-0 items-center rounded border bg-surface-card px-1.5 py-0.5 text-text-secondary transition-colors hover:bg-surface-raisedHover aria-pressed:text-text-primary disabled:opacity-40 sm:px-2 sm:py-1 ${
                    abActive ? "border-border-strong" : "border-border"
                  }`}
                  title={t("player:loop.toggleAb")}
                >
                  <ABLoopIcon mark="AB" />
                </button>

                {(loopStart != null || loopEnd != null) && (
                  <button
                    type="button"
                    onClick={onClearABLoop}
                    aria-label={t("player:loop.clearPoints")}
                    className="inline-flex min-h-6 min-w-6 shrink-0 items-center justify-center rounded border border-border bg-surface-card text-text-secondary transition-colors hover:bg-surface-raisedHover"
                    title={t("player:loop.clearPoints")}
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </>
            )}

            <SpeedMenu
              currentRate={playbackRate}
              onRateChange={onRateChange}
              isOpen={speedMenuOpen}
              onToggle={() => setSpeedMenuOpen(!speedMenuOpen)}
              title={withShortcut(t("player:hotkeys.playbackSpeed"), "- / +")}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

// ============================================================
// Audio Player UI Component (Presentational)
// ============================================================

const EMPTY_SEGMENT_INDEX_SET: ReadonlySet<number> = new Set<number>();

export interface AudioTranscriptControls {
  followSegment: (segmentIndex: number) => void;
  returnToPlaying: () => void;
}

interface AudioPlayerUIProps extends ContentRendererProps {
  segments: AudioSegment[];
  state: AudioPlayerState;
  actions: AudioPlayerActions;
  audioRef?: React.RefObject<HTMLAudioElement | null>;
  subtitleOffsetSeconds?: number;
  /** If supplied, the caller owns failure notices. Keep only Retry here. */
  audioRecovery?: { onRetry?: () => void };
  transcriptVisibility?: PodcastTranscriptVisibility;
  replayRevealedSegmentIndexes?: ReadonlySet<number>;
  manuallyRevealedSegmentIndexes?: ReadonlySet<number>;
  onMaskedPeek?: (index: number, trigger: AudioTranscriptRevealTrigger) => void;
  transcriptControlsRef?: React.Ref<AudioTranscriptControls>;
  showPodcastIntensiveControls?: boolean;
  wordFocusEnabled?: boolean;
  podcastKeymapMode?: PodcastKeymapMode;
  podcastUnclearCount?: number;
  onPodcastMark?: () => void;
  onTranscribe?: () => Promise<void>;
  isTranscribing?: boolean;
  bookmarkedSentenceKeys?: Set<string>;
  getSentenceKey?: (segment: AudioSegment) => string;
  onToggleSentenceBookmark?: (segment: AudioSegment) => void;
  onVisibleSegmentRangeChange?: (range: SegmentRange | null) => void;
  onAudioSegmentReplay?: AudioContextCallbacks["onAudioSegmentReplay"];
  isCurrentMomentClipped?: boolean;
  clippedSegmentIndexes?: Set<number>;
  onClipCurrentMoment?: () => void;
}

export function AudioPlayerUI({
  bundle,
  segments,
  state,
  actions,
  audioRef,
  subtitleOffsetSeconds = 0,
  audioRecovery,
  transcriptVisibility = "show",
  replayRevealedSegmentIndexes = EMPTY_SEGMENT_INDEX_SET,
  manuallyRevealedSegmentIndexes: controlledRevealedSegmentIndexes,
  onMaskedPeek,
  transcriptControlsRef,
  showPodcastIntensiveControls = false,
  wordFocusEnabled = false,
  podcastKeymapMode = "standard",
  podcastUnclearCount = 0,
  onPodcastMark,
  highlightSet,
  studyWordSet,
  studyPhraseSet,
  wordbookPhraseSet,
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
  onAudioSegmentReplay,
  isCurrentMomentClipped = false,
  clippedSegmentIndexes,
  onClipCurrentMoment,
}: AudioPlayerUIProps) {
  const { t } = useI18n();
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
  const followingTranscriptRef = useRef(true);
  const [localRevealedSegmentIndexes, setLocalRevealedSegmentIndexes] =
    React.useState<ReadonlySet<number>>(EMPTY_SEGMENT_INDEX_SET);
  const manuallyRevealedSegmentIndexes =
    controlledRevealedSegmentIndexes ?? localRevealedSegmentIndexes;
  const [visibleRange, setVisibleRange] = React.useState<SegmentRange | null>(
    initialVisibleRange,
  );

  const handleMaskedPeek = useCallback(
    (index: number, trigger: AudioTranscriptRevealTrigger) => {
      if (onMaskedPeek) {
        onMaskedPeek(index, trigger);
        return;
      }
      setLocalRevealedSegmentIndexes((previous) =>
        previous.has(index) ? previous : new Set([...previous, index]),
      );
    },
    [onMaskedPeek],
  );

  useEffect(() => {
    setLocalRevealedSegmentIndexes(EMPTY_SEGMENT_INDEX_SET);
  }, [bundle?.id, transcriptVisibility]);

  useEffect(() => {
    followingTranscriptRef.current = true;
  }, [bundle?.id]);

  const pauseTranscriptFollow = useCallback(() => {
    // Other audio surfaces do not have the Podcast return-to-playing dock.
    if (
      !showPodcastIntensiveControls ||
      !onPodcastMark ||
      !onToggleSentenceBookmark
    ) {
      return;
    }
    followingTranscriptRef.current = false;
    cancelActiveSegmentStabilizerRef.current?.();
    cancelActiveSegmentStabilizerRef.current = null;
  }, [showPodcastIntensiveControls, onPodcastMark, onToggleSentenceBookmark]);

  useEffect(() => {
    if (segments.length <= 0) {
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
    initialVisibleRange,
    segments.length,
    state.activeSegmentIndex,
  ]);

  const centerSegment = useCallback(
    (segmentIndex: number, stabilize: boolean) => {
      cancelActiveSegmentStabilizerRef.current?.();
      cancelActiveSegmentStabilizerRef.current = null;
      if (segmentIndex < 0 || segmentIndex >= segments.length) {
        return;
      }
      scrollActiveSegmentIntoView(virtuosoRef.current, segmentIndex);
      if (!stabilize) return;
      cancelActiveSegmentStabilizerRef.current = stabilizeActiveSegmentCenter({
        isCentered: () =>
          isActiveSegmentCenteredInScroller(
            transcriptScrollerRef.current,
            segmentIndex,
          ),
        scroll: () =>
          scrollActiveSegmentIntoView(virtuosoRef.current, segmentIndex),
        requestFrame: (callback) => window.requestAnimationFrame(callback),
        cancelFrame: (handle) => window.cancelAnimationFrame(handle),
      });
    },
    [segments.length],
  );

  const followSegment = useCallback(
    (segmentIndex: number) => {
      // Explicit sentence playback exits manual browsing, including a replay
      // where the active index does not change to trigger the follow effect.
      followingTranscriptRef.current = true;
      centerSegment(segmentIndex, true);
    },
    [centerSegment],
  );

  const returnToPlayingSegment = useCallback(() => {
    followSegment(state.activeSegmentIndex);
  }, [followSegment, state.activeSegmentIndex]);

  // The keyboard owner issues the same explicit viewport commands as the dock.
  // Keep DOM focus and private scroll/follow mechanics inside this renderer.
  React.useImperativeHandle(
    transcriptControlsRef,
    () => ({ followSegment, returnToPlaying: returnToPlayingSegment }),
    [followSegment, returnToPlayingSegment],
  );

  useEffect(() => {
    const previousActiveSegmentIndex = previousActiveSegmentIndexRef.current;
    previousActiveSegmentIndexRef.current = state.activeSegmentIndex;
    if (followingTranscriptRef.current) {
      centerSegment(
        state.activeSegmentIndex,
        shouldStabilizeActiveSegmentCenter(
          previousActiveSegmentIndex,
          state.activeSegmentIndex,
        ),
      );
    }
    return () => {
      cancelActiveSegmentStabilizerRef.current?.();
      cancelActiveSegmentStabilizerRef.current = null;
    };
  }, [bundle?.id, centerSegment, state.activeSegmentIndex]);

  useEffect(() => {
    onVisibleSegmentRangeChange?.(visibleRange);
  }, [onVisibleSegmentRangeChange, visibleRange]);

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

  const visible =
    transcriptVisibility === "show" ||
    manuallyRevealedSegmentIndexes.has(state.activeSegmentIndex) ||
    replayRevealedSegmentIndexes.has(state.activeSegmentIndex);
  const readPosition = useCallback(
    () => audioRef?.current?.currentTime,
    [audioRef],
  );
  const nextSegment = activeSegment && segments[activeSegment.index + 1];
  const wordFocus = usePodcastWordFocus({
    text: activeSegment?.text ?? "",
    spans: wordFocusEnabled && visible ? activeSegment?.timedSpans : undefined,
    nextStart: nextSegment
      ? nextSegment.startTime - subtitleOffsetSeconds
      : undefined,
    // Negative offsets may have clamped the first displayed row to zero.
    start: activeSegment?.startTime
      ? activeSegment.startTime - subtitleOffsetSeconds
      : 0,
    end: (activeSegment?.endTime ?? 0) - subtitleOffsetSeconds,
    position: state.currentTime,
    offset: subtitleOffsetSeconds,
    playing: state.isPlaying && !state.isLoading && !state.error,
    rate: state.playbackRate,
    readPosition,
  });

  const activeSegmentSentenceKey = useMemo(() => {
    if (!activeSegment || !getSentenceKey) return null;
    return getSentenceKey(activeSegment);
  }, [activeSegment, getSentenceKey]);

  const isActiveSegmentBookmarked =
    activeSegmentSentenceKey != null &&
    Boolean(bookmarkedSentenceKeys?.has(activeSegmentSentenceKey));

  const reportReplay = useCallback(
    (
      segmentIndex: number,
      trigger: AudioRendererReplayContext["trigger"],
      triggerDetail: string,
    ) => {
      const segment = segments[segmentIndex];
      if (!segment || segmentIndex < 0) return;
      onAudioSegmentReplay?.({
        segmentIndex,
        startSec: segment.startTime,
        endSec: segment.endTime,
        trigger,
        triggerDetail,
      });
    },
    [onAudioSegmentReplay, segments],
  );

  // Playback ticks replace the actions object. Rows need a stable interaction
  // delegate, not new props on every speed/position update. Publish only committed
  // state so clicks still use the latest player and replay authority.
  const segmentInteractionRef = useRef({
    actions,
    followSegment,
    reportReplay,
    state,
  });
  useLayoutEffect(() => {
    segmentInteractionRef.current = {
      actions,
      followSegment,
      reportReplay,
      state,
    };
  }, [actions, followSegment, reportReplay, state]);
  const handleSegmentClick = useCallback((index: number) => {
    const current = segmentInteractionRef.current;
    current.followSegment(index);
    if (index === current.state.activeSegmentIndex) {
      current.reportReplay(index, "button", "active_segment");
      current.actions.seekToSegment(index);
      void current.actions.play();
      return;
    }

    current.actions.seekToSegment(index);
    if (!current.state.isPlaying) {
      void current.actions.play();
    }
  }, []);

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

    followSegment(target);
    actions.seekToSegment(target);
    reportReplay(target, "button", "previous_segment");
    if (!state.isPlaying) {
      actions.play();
    }
  }, [
    actions,
    followSegment,
    reportReplay,
    segments,
    state.activeSegmentIndex,
    state.isPlaying,
  ]);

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

    followSegment(target);
    actions.seekToSegment(target);
    if (!state.isPlaying) {
      actions.play();
    }
  }, [
    actions,
    followSegment,
    segments,
    state.activeSegmentIndex,
    state.isPlaying,
  ]);

  const handleSeek = useCallback(
    (time: number) => {
      if (time + 0.5 < state.currentTime) {
        const containingIndex = segments.findIndex(
          (segment) => time >= segment.startTime && time <= segment.endTime,
        );
        const nextIndex = segments.reduce((bestIndex, segment, index) => {
          if (segment.startTime < time) return bestIndex;
          if (bestIndex < 0) return index;
          return segment.startTime < segments[bestIndex]!.startTime
            ? index
            : bestIndex;
        }, -1);
        const targetIndex = containingIndex >= 0 ? containingIndex : nextIndex;
        if (targetIndex >= 0) {
          reportReplay(targetIndex, "seek", "progress_rewind");
        }
      }
      actions.seekTo(time);
    },
    [actions, reportReplay, segments, state.currentTime],
  );

  const handleSkip = useCallback(
    (seconds: number) => {
      if (seconds < 0) {
        const targetTime = Math.max(
          0,
          Math.min(state.duration, state.currentTime + seconds),
        );
        const containingIndex = segments.findIndex(
          (segment) =>
            targetTime >= segment.startTime && targetTime <= segment.endTime,
        );
        const nextIndex = segments.reduce((bestIndex, segment, index) => {
          if (segment.startTime < targetTime) return bestIndex;
          if (bestIndex < 0) return index;
          return segment.startTime < segments[bestIndex]!.startTime
            ? index
            : bestIndex;
        }, -1);
        const targetIndex = containingIndex >= 0 ? containingIndex : nextIndex;
        if (targetIndex >= 0) {
          reportReplay(targetIndex, "seek", "rewind_30_seconds");
        }
      }
      actions.skip(seconds);
    },
    [actions, reportReplay, segments, state.currentTime, state.duration],
  );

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
        {segments.length > 0 ? (
          <div className="relative flex h-full min-h-0 flex-col overflow-hidden bg-surface-canvas">
            <div
              className="min-h-0 flex-1"
              onWheelCapture={pauseTranscriptFollow}
              onTouchMoveCapture={pauseTranscriptFollow}
              onPointerDownCapture={(event) => {
                // Native scrollbar/background gestures, not sentence clicks.
                if (
                  event.target instanceof Element &&
                  !event.target.closest("[data-audio-segment-index]")
                ) {
                  pauseTranscriptFollow();
                }
              }}
              onKeyDownCapture={(event) => {
                if (["PageUp", "PageDown", "Home", "End"].includes(event.key)) {
                  pauseTranscriptFollow();
                }
              }}
            >
              <TranscriptViewport
                virtuosoRef={virtuosoRef}
                transcriptScrollerRef={transcriptScrollerRef}
                segments={segments}
                activeSegmentIndex={state.activeSegmentIndex}
                wordFocus={wordFocus}
                wordFocusEnabled={wordFocusEnabled}
                visibleRange={visibleRange}
                onVisibleRangeChange={handleVirtuosoRangeChange}
                onSelectSegment={handleSegmentClick}
                transcriptVisibility={transcriptVisibility}
                replayRevealedSegmentIndexes={replayRevealedSegmentIndexes}
                manuallyRevealedSegmentIndexes={manuallyRevealedSegmentIndexes}
                onMaskedPeek={handleMaskedPeek}
                highlightSet={highlightSet}
                studyWordSet={studyWordSet}
                studyPhraseSet={studyPhraseSet}
                wordbookPhraseSet={wordbookPhraseSet}
                knownWords={knownWords}
                showHighlights={showHighlights}
                getCollocations={getCollocations}
                onWordClick={onWordClick}
                bookmarkedSentenceKeys={bookmarkedSentenceKeys}
                getSentenceKey={getSentenceKey}
                onToggleSentenceBookmark={
                  showPodcastIntensiveControls
                    ? undefined
                    : onToggleSentenceBookmark
                }
                bookmarkShortcut={
                  bundle.source_type === "podcast" ? "B" : undefined
                }
                clippedSegmentIndexes={clippedSegmentIndexes}
                onClipSegment={
                  !showPodcastIntensiveControls && onClipCurrentMoment
                    ? () => onClipCurrentMoment()
                    : undefined
                }
              />
            </div>
            {showPodcastIntensiveControls &&
            onPodcastMark &&
            activeSegment &&
            onToggleSentenceBookmark ? (
              <PodcastTranscriptActionDock
                unclearCount={podcastUnclearCount}
                bookmarked={isActiveSegmentBookmarked}
                clipped={isCurrentMomentClipped}
                onMark={onPodcastMark}
                onToggleBookmark={() => onToggleSentenceBookmark(activeSegment)}
                onToggleClip={onClipCurrentMoment}
                onReturnToPlaying={returnToPlayingSegment}
              />
            ) : null}
          </div>
        ) : (
          <div className="text-center text-text-muted py-12 space-y-4">
            <div>
              <p>{t("content:audio.noSubtitles")}</p>
              <p className="text-sm mt-2 opacity-60">
                {t("content:audio.audioWithoutText")}
              </p>
            </div>

            {onTranscribe && (
              <button
                onClick={onTranscribe}
                disabled={isTranscribing}
                className="
                    inline-flex items-center gap-2 px-4 py-2
                    bg-surface-card hover:bg-surface-raisedHover active:bg-border/40
                    border border-border rounded-full
                    text-sm font-medium text-text-secondary transition-all
                    disabled:opacity-50 disabled:cursor-not-allowed
                  "
              >
                {isTranscribing ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>{t("content:audio.startingTranscription")}</span>
                  </>
                ) : (
                  <>
                    <span className="relative flex h-2 w-2">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-action-primary-bg opacity-75"></span>
                      <span className="relative inline-flex rounded-full h-2 w-2 bg-action-primary-bg"></span>
                    </span>
                    <span>{t("content:audio.autoTranscribe")}</span>
                  </>
                )}
              </button>
            )}
          </div>
        )}
      </div>

      {state.error && !audioRecovery ? (
        <section
          role="alert"
          className="mx-3 mb-3 rounded-xl border border-status-error-fg/35 bg-status-error-fg/10 px-4 py-3 text-sm text-status-error-fg sm:mx-6"
        >
          <p>
            {t(
              state.error === "play_blocked"
                ? "content:audio.playBlocked"
                : "content:audio.playFailed",
            )}
          </p>
          <button
            type="button"
            onClick={actions.retry}
            className="mt-2 rounded-lg border border-status-error-fg/40 px-3 py-2 font-semibold transition-colors hover:bg-status-error-fg/10"
          >
            {t("common:actions.retry")}
          </button>
        </section>
      ) : null}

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
        onRetryAudio={audioRecovery?.onRetry}
        onSeek={handleSeek}
        onSkip={handleSkip}
        onPrevSegment={handlePrevSegment}
        onNextSegment={handleNextSegment}
        hasSegments={segments.length > 0}
        onRateChange={actions.setPlaybackRate}
        onToggleSegmentLoop={actions.toggleSegmentLoop}
        onSetABStart={actions.setABStart}
        onSetABEnd={actions.setABEnd}
        onClearABLoop={actions.clearABLoop}
        onToggleABLoop={actions.toggleABLoop}
        podcastABLoopControl={
          showPodcastIntensiveControls ? (
            <PodcastABLoopControl state={state} actions={actions} />
          ) : undefined
        }
        showShortcutHints={showPodcastIntensiveControls}
        keymapMode={podcastKeymapMode}
      />
    </div>
  );
}

// ============================================================
// Main Component
// ============================================================

function AudioContentRendererComponent(props: ContentRendererProps) {
  const { bundle } = props;
  const { onAudioPlaybackContextChange, onAudioSegmentReplay } =
    props as ContentRendererProps & AudioContextCallbacks;

  const segments = useMemo(
    () => buildAudioSegments(bundle.blocks, bundle.source_type),
    [bundle.blocks, bundle.source_type],
  );

  const handleLoopReplay = useCallback(
    (event: {
      mode: "segment" | "ab";
      segmentIndex?: number;
      startTime: number;
      endTime: number;
    }) => {
      onAudioSegmentReplay?.({
        segmentIndex: event.segmentIndex,
        startSec: event.startTime,
        endSec: event.endTime,
        trigger: "loop",
        triggerDetail: `${event.mode}_loop_replay`,
      });
    },
    [onAudioSegmentReplay],
  );

  const handleAudioFailure = useCallback((failure: AudioPlayerFailure) => {
    reportWebActionFailure(
      {
        code: failure.code,
        message:
          failure.cause instanceof Error ? failure.cause.message : undefined,
      },
      { operation: "content.audio.playback" },
    );
  }, []);

  // Audio player hook
  const { state, actions, audioRef } = useAudioPlayer({
    audioUrl: resolveBackendResourceUrl(bundle.audio_url || "", {
      accessTokenFallback: "never",
    }),
    segments,
    onLoopReplay: handleLoopReplay,
    onError: handleAudioFailure,
  });

  const contextPositionSec = Math.floor(Math.max(0, state.currentTime));
  const contextDurationSec = Math.floor(Math.max(0, state.duration));
  useEffect(() => {
    onAudioPlaybackContextChange?.({
      isPlaying: state.isPlaying,
      isLoading: state.isLoading,
      positionSec: contextPositionSec,
      durationSec: contextDurationSec,
      playbackRate: state.playbackRate,
      activeSegmentIndex: state.activeSegmentIndex,
      loopMode: state.loopMode,
      loopStart: state.loopStart,
      loopEnd: state.loopEnd,
    });
  }, [
    contextDurationSec,
    contextPositionSec,
    onAudioPlaybackContextChange,
    state.activeSegmentIndex,
    state.isLoading,
    state.isPlaying,
    state.loopEnd,
    state.loopMode,
    state.loopStart,
    state.playbackRate,
  ]);

  return (
    <AudioPlayerUI
      {...props}
      segments={segments}
      audioRef={audioRef}
      state={state}
      actions={actions}
      onAudioSegmentReplay={onAudioSegmentReplay}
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
