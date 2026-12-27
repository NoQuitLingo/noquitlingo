import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import {
  clipTranscriptPosition,
  projectTimedSpans,
  splitClipTranscript,
  type ClipTimedSpans,
} from "../utils/clipTranscriptTiming";

interface PlaybackClock {
  position: number;
  playing: boolean;
  rate: number;
  readPosition: () => number | undefined;
}

// A timeout is only a wake-up hint. Re-read the media clock on every wake;
// a stalled decoder must never advance the transcript by itself.
function watchBoundary(
  position: number,
  next: number | undefined,
  rate: number,
  readPosition: PlaybackClock["readPosition"],
  update: (seconds: number) => number | undefined,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  function schedule(now: number, boundary: number | undefined) {
    if (
      boundary === undefined ||
      !Number.isFinite(boundary) ||
      !Number.isFinite(now) ||
      !Number.isFinite(rate) ||
      rate <= 0
    )
      return;
    const delay = Math.round(((boundary - now) * 1000) / rate);
    timer = setTimeout(
      () => {
        const live = readPosition();
        if (live === undefined) return;
        schedule(live, update(live));
      },
      Math.max(16, Math.min(delay, 2_147_483_647)),
    );
  }
  schedule(position, next);
  return () => clearTimeout(timer);
}

type TimedSegment = {
  startTime: number;
  endTime: number;
  timedSpans?: ClipTimedSpans;
};

/**
 * Sentence lookahead/hold can swallow a final or initial word. Prefer the
 * exact, offset-adjusted row while it has timing, and sample the playhead at
 * the next timed row's start instead of waiting for a coarse progress event.
 * Untimed rows, gaps and unordered transcripts retain the player's policy.
 */
export function useTimedSegmentIndex(
  segments: readonly TimedSegment[],
  { position, playing, rate, readPosition }: PlaybackClock,
  onBoundary: (seconds: number) => void,
  enabled: boolean,
) {
  const ordered = useMemo(
    () =>
      enabled &&
      segments.some((segment) => segment.timedSpans?.length) &&
      segments.every(
        (segment, i) =>
          Number.isFinite(segment.startTime) &&
          (!i || segment.startTime >= segments[i - 1].startTime),
      ),
    [enabled, segments],
  );
  let low = 0,
    high = ordered ? segments.length : 0;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (segments[mid].startTime <= position) low = mid + 1;
    else high = mid;
  }
  const current = segments[low - 1];
  const next =
    ordered && segments[low]?.timedSpans?.length
      ? segments[low].startTime
      : undefined;
  useLayoutEffect(() => {
    if (!playing || next === undefined) return;
    const now = readPosition() ?? position;
    if (Number.isFinite(now) && now >= next) {
      onBoundary(now);
      return;
    }
    return watchBoundary(now, next, rate, readPosition, (live) => {
      if (live < next) return next;
      if (Number.isFinite(live)) onBoundary(live);
    });
  }, [next, onBoundary, playing, position, rate, readPosition]);
  return current?.timedSpans?.length && position < current.endTime
    ? low - 1
    : null;
}

// An alignment seam isn't a pause. For a short breath, release the ink
// within its first third, using at most 200 ms of the actual media clock.
const JOIN_GAP_MS = 80;
const SOFT_FADE_MS = 200;

function prepareFocus(
  text: string,
  spans: ClipTimedSpans,
  start: number,
  end: number,
) {
  if (
    !spans?.length ||
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    end <= start
  )
    return null;
  const valid = projectTimedSpans(
    spans,
    text,
    Math.round(start * 1000),
    Math.round(end * 1000),
  );
  if (!valid) return null;

  // Timings use Unicode code points. Both rendering engines use JS string offsets.
  const parts = splitClipTranscript(text, valid).map(
    ({ offset, text, spanIndex }) => ({
      start: offset,
      end: offset + text.length,
      index: spanIndex,
    }),
  );
  const listeners = new Set<() => void>();
  let current = -1;
  let validPosition = true;
  // Only the departing word has a numeric tone (remaining emphasis, 1 → 0).
  let release: number | undefined;
  return {
    parts,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    tone(index: number) {
      if (!validPosition) return "normal";
      if (index < 0 || index !== current) return "quiet";
      return release ?? "spoken";
    },
    update(seconds: number, nextStart: number, reduceMotion: boolean) {
      const { active, next } = clipTranscriptPosition(valid, seconds);
      const after = valid[next];
      let index = active;
      let strength: number | undefined;
      let boundary = active >= 0 ? valid[active].end_ms : after?.start_ms;
      if (active < 0 && next > 0 && !reduceMotion) {
        const lastEnd = valid[next - 1].end_ms;
        const gap = (after?.start_ms ?? nextStart * 1000) - lastEnd;
        const fade = Math.min(SOFT_FADE_MS, gap / 3);
        const ms = Math.round(seconds * 1_000_000) / 1000;
        if (gap > JOIN_GAP_MS && ms < lastEnd + fade) {
          index = next - 1;
          strength = 1 - (ms - lastEnd) / fade;
          // Reuse the boundary timer only during the release. Pauses, seeks
          // and stalls therefore preserve the exact ink at that playhead.
          boundary = Math.min(ms + 1000 / 60, lastEnd + fade);
        }
      }
      const finite = Number.isFinite(seconds);
      if (
        index !== current ||
        release !== strength ||
        validPosition !== finite
      ) {
        current = index;
        release = strength;
        validPosition = finite;
        listeners.forEach((notify) => notify());
      }
      return boundary;
    },
  };
}

export const PodcastWordFocusContext =
  createContext<ReturnType<typeof prepareFocus>>(null);
const noSubscription = () => () => {};

/** Only the outgoing and incoming text runs change during continuous speech. */
export function usePodcastWordTone(index: number) {
  const focus = useContext(PodcastWordFocusContext);
  const snapshot = () => focus?.tone(index) ?? "normal";
  return useSyncExternalStore(
    focus?.subscribe ?? noSubscription,
    snapshot,
    snapshot,
  );
}

/** One boundary timer for the visible sentence. Never advance on wall time alone. */
export function usePodcastWordFocus({
  text,
  spans,
  start,
  end,
  position,
  offset,
  nextStart = Infinity,
  reduceMotion = false,
  playing,
  rate,
  readPosition,
}: PlaybackClock & {
  text: string;
  spans?: ClipTimedSpans;
  /** Unshifted bounds and position are in seconds. */
  start: number;
  end: number;
  offset: number;
  /** Unshifted onset of the next sentence, when known. */
  nextStart?: number;
  reduceMotion?: boolean;
}) {
  const focus = useMemo(() => {
    const row = prepareFocus(text, spans, start, end);
    // Paint the incoming word on the first commit. Waiting for the layout
    // effect adds a second native text pass that can outlast a short word.
    // Clock inputs only seed new rows. The effect keeps the same store live.
    row?.update(position - offset, nextStart, reduceMotion);
    return row;
  }, [text, spans, start, end]);
  useLayoutEffect(() => {
    if (!focus) return;
    const sync = (seconds: number) => {
      const next = focus.update(seconds - offset, nextStart, reduceMotion);
      return next === undefined ? undefined : next / 1000 + offset;
    };
    const live = playing ? readPosition() : undefined;
    const next = sync(live ?? position);
    if (live !== undefined)
      return watchBoundary(live, next, rate, readPosition, sync);
  }, [
    focus,
    position,
    offset,
    nextStart,
    reduceMotion,
    playing,
    rate,
    readPosition,
  ]);
  return focus;
}
