/**
 * useAudioPlayer - Cross-platform audio playback hook for audiobooks
 *
 * Features:
 * - Audio playback control (play, pause, seek, playback rate)
 * - Segment tracking for subtitle sync
 * - Time update events for progress display
 *
 * Usage:
 * ```tsx
 * const { state, actions, audioRef } = useAudioPlayer({
 *   audioUrl: '/api/content/audiobook/book1/audio',
 *   segments: [{ index: 0, text: 'Hello', sentences: ['Hello'], startTime: 0, endTime: 2 }],
 *   onSegmentChange: handleSegmentChange,
 * });
 * ```
 */

import { useState, useRef, useEffect, useCallback, useMemo } from "react";
import { useTimedSegmentIndex } from "./usePodcastWordFocus";
import type { ClipTimedSpans } from "../utils/clipTranscriptTiming";

// ============================================================
// Types
// ============================================================

export interface AudioSegment {
  index: number;
  text: string;
  sentences: string[];
  startTime: number; // seconds
  endTime: number; // seconds
  timedSpans?: ClipTimedSpans;
}

export type AudioPlayerErrorCode =
  "source_unavailable" | "play_blocked" | "playback_failed";

export interface AudioPlayerFailure {
  code: AudioPlayerErrorCode;
  cause?: unknown;
}

export interface UseAudioPlayerOptions {
  /** Audio file URL */
  audioUrl: string;

  /** Whether the caller is still resolving the preferred audio source. */
  sourcePending?: boolean;

  /** Subtitle segments for sync */
  segments?: AudioSegment[];

  /** Opt in to exact timed-word row boundaries instead of sentence lookahead. */
  wordFocusEnabled?: boolean;

  /** Callback when active segment changes */
  onSegmentChange?: (index: number) => void;

  /** Initial playback rate (default: 1.0) */
  initialPlaybackRate?: number;

  /** Set before loading a readable media source; never switch it on mid-playback. */
  crossOrigin?: "anonymous";

  /** Auto-play when audio loads (default: false) */
  autoPlay?: boolean;

  /** Called before this player starts or resumes playback. */
  onBeforePlay?: (audio: HTMLAudioElement) => void;

  /** Called when segment or A-B playback automatically jumps back. */
  onLoopReplay?: (event: AudioLoopReplayEvent) => void;

  /** Called after setting the playhead on a ready audio element. */
  onSeekApplied?: (event: { fromTime: number; toTime: number }) => void;

  /** Called with a bounded failure code and an optional diagnostic cause. */
  onError?: (failure: AudioPlayerFailure) => void;
}

export interface AudioLoopReplayEvent {
  mode: "segment" | "ab";
  segmentIndex?: number;
  startTime: number;
  endTime: number;
}

export interface AudioPlayerState {
  /** Whether audio is currently playing */
  isPlaying: boolean;

  /** Whether audio is loading/buffering */
  isLoading: boolean;

  /** Current playback position in seconds */
  currentTime: number;

  /** Total duration in seconds */
  duration: number;

  /** Playback rate (0.5 - 2.0) */
  playbackRate: number;

  /** Currently active segment index (-1 if none) */
  activeSegmentIndex: number;

  /** Progress percentage (0-100) */
  progress: number;

  /** Loop mode: off | current subtitle segment | A-B */
  loopMode: "off" | "segment" | "ab";

  /** A-B loop start in seconds */
  loopStart: number | null;

  /** A-B loop end in seconds */
  loopEnd: number | null;

  /** Stable failure code for recovery UI; never contains transport details. */
  error: AudioPlayerErrorCode | null;
}

export interface AudioPlayerActions {
  /** Start playback */
  play: () => Promise<void>;

  /** Pause playback */
  pause: () => void;

  /** Toggle play/pause */
  togglePlay: () => void;

  /** Seek to specific time in seconds */
  seekTo: (seconds: number, origin?: "user") => void;

  /** Seek to start of a specific segment */
  seekToSegment: (index: number, origin?: "user") => void;

  /** Set playback rate */
  setPlaybackRate: (rate: number) => void;

  /** Skip forward/backward by seconds */
  skip: (seconds: number, origin?: "user") => void;

  /** Toggle current-segment loop */
  toggleSegmentLoop: () => void;

  /** Set A marker at current time and enable A-B mode */
  setABStart: () => void;

  /** Set B marker at current time and enable A-B mode */
  setABEnd: () => void;

  /** Clear A-B markers and disable A-B loop */
  clearABLoop: () => void;

  /** Toggle A-B loop (requires both A and B markers) */
  toggleABLoop: () => void;

  /** Retry loading or playback after the latest failure. */
  retry: () => void;
}

export interface UseAudioPlayerReturn {
  state: AudioPlayerState;
  actions: AudioPlayerActions;
  audioRef: React.RefObject<HTMLAudioElement | null>;
}

// ============================================================
// Constants
// ============================================================

const DEFAULT_PLAYBACK_RATE = 1.0;
const PLAYBACK_RATES = [0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0];
const SEGMENT_SYNC_TOLERANCE_SECONDS = 0.35;

export function getAudioPlayerErrorCode(error: unknown): AudioPlayerErrorCode {
  return error instanceof Error && error.name === "NotAllowedError"
    ? "play_blocked"
    : "playback_failed";
}

export function shouldResumeAfterSourceSwap(
  wasPlayingBeforeSwap: boolean,
  autoPlay: boolean,
): boolean {
  return wasPlayingBeforeSwap || autoPlay;
}

function getSourceOrigin(url: string): string {
  if (!url) return "http://localhost";
  try {
    return new URL(url).origin;
  } catch {
    return "http://localhost";
  }
}

function normalizeAudioSourceUrl(url: string, baseOrigin: string): string {
  if (!url) return "";
  try {
    const parsed = new URL(url, baseOrigin);
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return url;
  }
}

export function shouldReloadAudioSource(
  currentSrc: string,
  nextSrc: string,
): boolean {
  if (!currentSrc) return true;
  const baseOrigin = getSourceOrigin(currentSrc);
  return (
    normalizeAudioSourceUrl(currentSrc, baseOrigin) !==
    normalizeAudioSourceUrl(nextSrc, baseOrigin)
  );
}

type SegmentTiming = Pick<AudioSegment, "startTime" | "endTime">;

function getSegmentBounds(segment: SegmentTiming): {
  start: number;
  end: number;
} {
  const start = Number.isFinite(segment.startTime) ? segment.startTime : 0;
  const rawEnd = Number.isFinite(segment.endTime) ? segment.endTime : start;
  // Defensive guard for imperfect transcript timestamps.
  const end = rawEnd > start ? rawEnd : start + 0.05;
  return { start, end };
}

interface ActiveSegmentEntry {
  originalIndex: number;
  start: number;
  end: number;
}

export interface ActiveSegmentLookup {
  segments: readonly SegmentTiming[];
  entries: ActiveSegmentEntry[];
  canUseIndexedLookup: boolean;
}

export function buildActiveSegmentLookup(
  segments: readonly SegmentTiming[],
): ActiveSegmentLookup {
  const entries = segments.map((segment, originalIndex) => ({
    originalIndex,
    ...getSegmentBounds(segment),
  }));

  let canUseIndexedLookup = true;
  for (let i = 1; i < entries.length; i++) {
    const previous = entries[i - 1];
    const current = entries[i];
    if (current.start < previous.start || current.start < previous.end) {
      canUseIndexedLookup = false;
      break;
    }
  }

  return { segments, entries, canUseIndexedLookup };
}

function findActiveSegmentIndexLinear(
  time: number,
  segments: readonly SegmentTiming[],
  tolerance: number,
): number {
  if (segments.length === 0) return -1;

  // Robust linear selection for overlapping / slightly unsorted timestamps.
  // Prefer the most recently started matching segment to avoid snapping backward.
  let activeIndex = -1;
  let activeStart = -Infinity;
  let activeEnd = -Infinity;

  let upcomingIndex = -1;
  let upcomingDelta = Infinity;

  let farthestEnd = -Infinity;
  let farthestEndIndex = -1;
  let previousGapIndex = -1;
  let previousGapEnd = -Infinity;
  let nextGapStart = Infinity;

  for (let i = 0; i < segments.length; i++) {
    const { start, end } = getSegmentBounds(segments[i]);

    if (end > farthestEnd) {
      farthestEnd = end;
      farthestEndIndex = i;
    }

    if (time >= start - tolerance && time < end + tolerance) {
      if (
        start > activeStart ||
        (start === activeStart && end > activeEnd) ||
        (start === activeStart && end === activeEnd && i > activeIndex)
      ) {
        activeIndex = i;
        activeStart = start;
        activeEnd = end;
      }
      continue;
    }

    if (start > time) {
      const delta = start - time;
      if (delta <= tolerance && delta < upcomingDelta) {
        upcomingIndex = i;
        upcomingDelta = delta;
      }
      if (start < nextGapStart) {
        nextGapStart = start;
      }
    }

    if (end <= time && end > previousGapEnd) {
      previousGapIndex = i;
      previousGapEnd = end;
    }
  }

  if (activeIndex >= 0) {
    return activeIndex;
  }

  if (upcomingIndex >= 0) {
    return upcomingIndex;
  }

  // During natural playback, transcript timestamps often leave a small gap
  // between adjacent sentences. Keep the previous sentence active until the
  // next one becomes active so the subtitle highlight does not flash off.
  if (previousGapIndex >= 0 && nextGapStart < Infinity) {
    return previousGapIndex;
  }

  // If playback is past all segments, keep the final segment active.
  if (farthestEndIndex >= 0 && time >= farthestEnd) {
    return farthestEndIndex;
  }

  return -1;
}

function findActiveSegmentIndexFromIndex(
  time: number,
  lookup: ActiveSegmentLookup,
  tolerance: number,
): number {
  const { entries } = lookup;
  if (entries.length === 0) return -1;

  let low = 0;
  let high = entries.length - 1;
  let candidateIndex = -1;
  const latestStartWithinTolerance = time + tolerance;

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    if (entries[mid].start <= latestStartWithinTolerance) {
      candidateIndex = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  for (let i = candidateIndex; i >= 0; i--) {
    const entry = entries[i];
    if (entry.end + tolerance <= time) {
      break;
    }
    if (time >= entry.start - tolerance && time < entry.end + tolerance) {
      return entry.originalIndex;
    }
  }

  if (candidateIndex >= 0) {
    const candidateEntry = entries[candidateIndex];
    const nextEntry = entries[candidateIndex + 1];
    if (candidateEntry.end <= time && nextEntry && time < nextEntry.start) {
      return candidateEntry.originalIndex;
    }
  }

  const finalEntry = entries[entries.length - 1];
  if (time >= finalEntry.end) {
    return finalEntry.originalIndex;
  }

  return -1;
}

export function findActiveSegmentIndex(
  time: number,
  lookup: ActiveSegmentLookup,
  tolerance: number,
): number {
  if (!lookup.canUseIndexedLookup) {
    return findActiveSegmentIndexLinear(time, lookup.segments, tolerance);
  }
  return findActiveSegmentIndexFromIndex(time, lookup, tolerance);
}

export function resolveAudioLoopReplay(input: {
  loopMode: AudioPlayerState["loopMode"];
  loopSegmentIndex: number | null;
  activeSegmentIndex: number;
  segments: AudioSegment[];
  currentTime: number;
  loopStart: number | null;
  loopEnd: number | null;
}): AudioLoopReplayEvent | undefined {
  if (input.loopMode === "segment") {
    const targetIndex =
      input.loopSegmentIndex != null && input.loopSegmentIndex >= 0
        ? input.loopSegmentIndex
        : input.activeSegmentIndex;
    const segment = input.segments[targetIndex];
    if (!segment || input.currentTime < segment.endTime - 0.03) {
      return undefined;
    }
    return {
      mode: "segment",
      segmentIndex: segment.index,
      startTime: segment.startTime,
      endTime: segment.endTime,
    };
  }

  if (
    input.loopMode !== "ab" ||
    input.loopStart == null ||
    input.loopEnd == null ||
    input.loopEnd <= input.loopStart ||
    input.currentTime < input.loopEnd - 0.03
  ) {
    return undefined;
  }

  const segmentPosition = findActiveSegmentIndex(
    input.loopStart,
    buildActiveSegmentLookup(input.segments),
    SEGMENT_SYNC_TOLERANCE_SECONDS,
  );
  return {
    mode: "ab",
    segmentIndex: input.segments[segmentPosition]?.index,
    startTime: input.loopStart,
    endTime: input.loopEnd,
  };
}

// ============================================================
// Hook Implementation
// ============================================================

export function useAudioPlayer(
  options: UseAudioPlayerOptions,
): UseAudioPlayerReturn {
  const {
    audioUrl,
    segments = [],
    wordFocusEnabled = false,
    onSegmentChange,
    initialPlaybackRate = DEFAULT_PLAYBACK_RATE,
    autoPlay = false,
    crossOrigin,
    sourcePending = false,
    onBeforePlay,
    onLoopReplay,
    onSeekApplied,
    onError,
  } = options;

  // Refs
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const lastSegmentIndexRef = useRef<number>(-1);
  const resumePlaybackAfterSourceSwapRef = useRef<boolean>(false);

  // State
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackRate, setPlaybackRateState] = useState(initialPlaybackRate);
  const [loopMode, setLoopMode] = useState<"off" | "segment" | "ab">("off");
  const [loopStart, setLoopStart] = useState<number | null>(null);
  const [loopEnd, setLoopEnd] = useState<number | null>(null);
  const [error, setError] = useState<AudioPlayerErrorCode | null>(null);
  const [loopSegmentIndex, setLoopSegmentIndex] = useState<number | null>(null);
  const lastLoopJumpRef = useRef(0);

  const reportFailure = useCallback(
    (code: AudioPlayerErrorCode, cause?: unknown) => {
      setError(code);
      onError?.({ code, cause });
    },
    [onError],
  );

  const activeSegmentLookup = useMemo(() => {
    return buildActiveSegmentLookup(segments);
  }, [segments]);

  const readPosition = useCallback(() => audioRef.current?.currentTime, []);
  const timedIndex = useTimedSegmentIndex(
    segments,
    {
      position: currentTime,
      playing: isPlaying && !isLoading && !error,
      rate: playbackRate,
      readPosition,
    },
    setCurrentTime,
    wordFocusEnabled,
  );
  const activeSegmentIndex = useMemo(() => {
    return (
      timedIndex ??
      findActiveSegmentIndex(
        currentTime,
        activeSegmentLookup,
        SEGMENT_SYNC_TOLERANCE_SECONDS,
      )
    );
  }, [activeSegmentLookup, currentTime, timedIndex]);

  // Computed: progress percentage
  const progress = useMemo(() => {
    if (duration === 0) return 0;
    return (currentTime / duration) * 100;
  }, [currentTime, duration]);

  // Notify segment change
  useEffect(() => {
    if (activeSegmentIndex !== lastSegmentIndexRef.current) {
      lastSegmentIndexRef.current = activeSegmentIndex;
      onSegmentChange?.(activeSegmentIndex);
    }
  }, [activeSegmentIndex, onSegmentChange]);

  // Initialize audio element and event listeners
  useEffect(() => {
    // MediaElementSource permanently attaches to an element. A readable source
    // must not leave Web Audio attached when switching to a no-CORS publisher,
    // otherwise the browser silently mutes normal playback.
    let previousWasPlaying = false;
    if (
      audioRef.current &&
      (audioRef.current.crossOrigin || undefined) !== crossOrigin
    ) {
      previousWasPlaying = !audioRef.current.paused && !audioRef.current.ended;
      audioRef.current.pause();
      audioRef.current.src = "";
      audioRef.current = null;
    }
    if (!audioRef.current) {
      audioRef.current = new Audio();
      audioRef.current.preload = "metadata";
      if (crossOrigin) audioRef.current.crossOrigin = crossOrigin;
    }

    const audio = audioRef.current;

    // Keep the player inert while callers resolve an offline or native source.
    if (sourcePending) {
      audio.pause();
      resumePlaybackAfterSourceSwapRef.current = false;
      setIsPlaying(false);
      setIsLoading(true);
      setError(null);
      setCurrentTime(0);
      setDuration(0);
      return;
    }

    if (!audioUrl) {
      audio.pause();
      resumePlaybackAfterSourceSwapRef.current = false;
      setIsPlaying(false);
      setIsLoading(false);
      setError(null);
      setCurrentTime(0);
      setDuration(0);
      return;
    }

    if (shouldReloadAudioSource(audio.src, audioUrl)) {
      const wasPlayingBeforeSwap =
        previousWasPlaying || (!audio.paused && !audio.ended);
      resumePlaybackAfterSourceSwapRef.current = shouldResumeAfterSourceSwap(
        wasPlayingBeforeSwap,
        autoPlay,
      );
      if (crossOrigin) audio.crossOrigin = crossOrigin;
      else if (audio.crossOrigin) audio.removeAttribute("crossorigin");
      audio.src = audioUrl;
      audio.playbackRate = playbackRate;
      setError(null);
      setIsLoading(true);
    } else {
      setIsLoading(audio.readyState < 1);
      if (Number.isFinite(audio.duration)) {
        setDuration(audio.duration);
      }
    }

    // Event handlers
    const handleLoadedMetadata = () => {
      setDuration(audio.duration);
      setError(null);
      setIsLoading(false);
    };

    const handleTimeUpdate = () => {
      setCurrentTime(audio.currentTime);
    };

    const handleEnded = () => {
      setIsPlaying(false);
    };

    const handleWaiting = () => {
      setIsLoading(true);
    };

    const handleCanPlay = () => {
      setError(null);
      setIsLoading(false);
      if (!resumePlaybackAfterSourceSwapRef.current) {
        return;
      }
      resumePlaybackAfterSourceSwapRef.current = false;
      try {
        onBeforePlay?.(audio);
      } catch (playError) {
        reportFailure(getAudioPlayerErrorCode(playError), playError);
        return;
      }
      audio.play().catch((playError) => {
        reportFailure(getAudioPlayerErrorCode(playError), playError);
      });
    };

    const handlePlay = () => {
      setError(null);
      setIsPlaying(true);
    };

    const handlePause = () => {
      setCurrentTime(audio.currentTime);
      setIsPlaying(false);
    };

    const handleError = (mediaError: Event) => {
      reportFailure("source_unavailable", mediaError);
      setIsLoading(false);
      setIsPlaying(false);
    };

    // Attach listeners
    audio.addEventListener("loadedmetadata", handleLoadedMetadata);
    audio.addEventListener("timeupdate", handleTimeUpdate);
    audio.addEventListener("ended", handleEnded);
    audio.addEventListener("waiting", handleWaiting);
    audio.addEventListener("canplay", handleCanPlay);
    audio.addEventListener("play", handlePlay);
    audio.addEventListener("pause", handlePause);
    audio.addEventListener("error", handleError);

    // Cleanup
    return () => {
      audio.removeEventListener("loadedmetadata", handleLoadedMetadata);
      audio.removeEventListener("timeupdate", handleTimeUpdate);
      audio.removeEventListener("ended", handleEnded);
      audio.removeEventListener("waiting", handleWaiting);
      audio.removeEventListener("canplay", handleCanPlay);
      audio.removeEventListener("play", handlePlay);
      audio.removeEventListener("pause", handlePause);
      audio.removeEventListener("error", handleError);
    };
  }, [
    audioUrl,
    autoPlay,
    crossOrigin,
    onBeforePlay,
    playbackRate,
    reportFailure,
    sourcePending,
  ]);

  useEffect(() => {
    if (!audioRef.current) return;
    audioRef.current.playbackRate = playbackRate;
  }, [playbackRate]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.src = "";
      }
    };
  }, []);

  // Actions
  const play = useCallback(async () => {
    if (sourcePending || !audioUrl || !audioRef.current) return;
    try {
      setError(null);
      onBeforePlay?.(audioRef.current);
      if (!audioRef.current) return;
      await audioRef.current.play();
    } catch (playError) {
      reportFailure(getAudioPlayerErrorCode(playError), playError);
    }
  }, [audioUrl, onBeforePlay, reportFailure, sourcePending]);

  const retry = useCallback(() => {
    const audio = audioRef.current;
    if (sourcePending || !audioUrl || !audio) return;

    setError(null);
    if (audio.error) {
      setIsLoading(true);
      audio.load();
      return;
    }
    void play();
  }, [audioUrl, play, sourcePending]);

  const pause = useCallback(() => {
    if (!audioRef.current) return;
    audioRef.current.pause();
  }, []);

  const togglePlay = useCallback(() => {
    if (isPlaying) {
      pause();
    } else {
      play();
    }
  }, [isPlaying, play, pause]);

  const seekTo = useCallback(
    (seconds: number, origin?: "user") => {
      const audio = audioRef.current;
      if (!audio) return;
      const fromTime = audio.currentTime;
      const clampedTime = Math.max(0, Math.min(seconds, audio.duration || 0));
      audio.currentTime = clampedTime;
      setCurrentTime(clampedTime);
      if (origin === "user" && audio.readyState > 0) {
        onSeekApplied?.({ fromTime, toTime: clampedTime });
      }

      if (loopMode === "segment") {
        const nextSegmentIndex = findActiveSegmentIndex(
          clampedTime,
          activeSegmentLookup,
          SEGMENT_SYNC_TOLERANCE_SECONDS,
        );
        if (nextSegmentIndex >= 0) {
          setLoopSegmentIndex(nextSegmentIndex);
        }
      }
    },
    [activeSegmentLookup, loopMode, onSeekApplied],
  );

  const seekToSegment = useCallback(
    (index: number, origin?: "user") => {
      if (index < 0 || index >= segments.length) return;
      const segment = segments[index];
      if (loopMode === "segment") {
        setLoopSegmentIndex(index);
      }
      seekTo(segment.startTime, origin);
    },
    [loopMode, segments, seekTo],
  );

  const setPlaybackRate = useCallback((rate: number) => {
    // Clamp to valid range
    const clampedRate = Math.max(0.5, Math.min(2.0, rate));
    if (audioRef.current) {
      audioRef.current.playbackRate = clampedRate;
    }
    setPlaybackRateState(clampedRate);
  }, []);

  const skip = useCallback(
    (seconds: number, origin?: "user") => {
      seekTo(currentTime + seconds, origin);
    },
    [currentTime, seekTo],
  );

  const toggleSegmentLoop = useCallback(() => {
    setLoopMode((prev) => {
      if (prev === "segment") {
        setLoopSegmentIndex(null);
        return "off";
      }

      const currentIndex =
        activeSegmentIndex >= 0
          ? activeSegmentIndex
          : findActiveSegmentIndex(
              currentTime,
              activeSegmentLookup,
              SEGMENT_SYNC_TOLERANCE_SECONDS,
            );
      if (currentIndex >= 0) {
        setLoopSegmentIndex(currentIndex);
      }
      return "segment";
    });
  }, [activeSegmentIndex, activeSegmentLookup, currentTime]);

  const setABStart = useCallback(() => {
    setLoopStart(currentTime);
    setLoopEnd((prev) => (prev != null && prev <= currentTime ? null : prev));
    setLoopMode("ab");
  }, [currentTime]);

  const setABEnd = useCallback(() => {
    const nextEnd =
      loopStart != null && currentTime <= loopStart
        ? loopStart + 0.1
        : currentTime;
    setLoopEnd(nextEnd);
    setLoopMode("ab");
  }, [currentTime, loopStart]);

  const clearABLoop = useCallback(() => {
    setLoopStart(null);
    setLoopEnd(null);
    setLoopMode((prev) => (prev === "ab" ? "off" : prev));
  }, []);

  const toggleABLoop = useCallback(() => {
    setLoopMode((prev) => {
      if (prev === "ab") return "off";
      if (loopStart != null && loopEnd != null && loopEnd > loopStart)
        return "ab";
      return prev;
    });
  }, [loopStart, loopEnd]);

  useEffect(() => {
    const now = performance.now();
    if (now - lastLoopJumpRef.current < 120) {
      return;
    }

    const replay = resolveAudioLoopReplay({
      loopMode,
      loopSegmentIndex,
      activeSegmentIndex,
      segments,
      currentTime,
      loopStart,
      loopEnd,
    });
    if (!replay) return;
    const audio = audioRef.current;
    const playing = audio && !audio.paused && audio.readyState > 0;
    seekTo(replay.startTime);
    if (playing) onLoopReplay?.(replay);
    lastLoopJumpRef.current = now;
  }, [
    loopMode,
    loopSegmentIndex,
    activeSegmentIndex,
    segments,
    currentTime,
    loopStart,
    loopEnd,
    onLoopReplay,
    seekTo,
  ]);

  // Build return object
  const state: AudioPlayerState = {
    isPlaying,
    isLoading,
    currentTime,
    duration,
    playbackRate,
    activeSegmentIndex,
    progress,
    loopMode,
    loopStart,
    loopEnd,
    error,
  };

  const actions: AudioPlayerActions = {
    play,
    pause,
    togglePlay,
    seekTo,
    seekToSegment,
    setPlaybackRate,
    skip,
    toggleSegmentLoop,
    setABStart,
    setABEnd,
    clearABLoop,
    toggleABLoop,
    retry,
  };

  return { state, actions, audioRef };
}

// Export constants for external use
export { PLAYBACK_RATES };

export default useAudioPlayer;
