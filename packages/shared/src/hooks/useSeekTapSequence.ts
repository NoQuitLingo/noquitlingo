import { useCallback, useEffect, useRef, useState } from "react";

export type SeekTapDirection = -1 | 1;
type Sequence = { direction: SeekTapDirection; count: number; at: number };
const resetAfterMs = 1000;

function secondsForPress(
  baseSeconds: number,
  baseTapCount: number,
  count: number,
) {
  if (count <= baseTapCount) return baseSeconds;
  if (count <= baseTapCount + 3) return baseSeconds * 2;
  return baseSeconds * 6;
}

/** Repeated presses accelerate independently of playback rate or media length. */
export function useSeekTapSequence(
  mediaId: number | null | undefined,
  baseSeconds: number,
  baseTapCount = 5,
) {
  const latest = useRef<Sequence | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [sequence, setSequence] = useState<Sequence | null>(null);

  const reset = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = undefined;
    latest.current = null;
    setSequence(null);
  }, []);
  useEffect(() => {
    reset();
    return () => clearTimeout(timer.current);
  }, [mediaId, baseSeconds, baseTapCount, reset]);

  const takeDelta = useCallback(
    (direction: SeekTapDirection) => {
      const at = Date.now();
      const previous = latest.current;
      const count =
        previous?.direction === direction && at - previous.at < resetAfterMs
          ? previous.count + 1
          : 1;
      const next = { direction, count, at };
      // Events can arrive before React commits the labels for the next press.
      latest.current = next;
      setSequence(next);
      clearTimeout(timer.current);
      timer.current = setTimeout(reset, resetAfterMs);
      return direction * secondsForPress(baseSeconds, baseTapCount, count);
    },
    [baseSeconds, baseTapCount, reset],
  );

  const nextSeconds = (direction: SeekTapDirection) =>
    secondsForPress(
      baseSeconds,
      baseTapCount,
      sequence?.direction === direction ? sequence.count + 1 : 1,
    );
  return {
    takeDelta,
    reset,
    backwardSeconds: nextSeconds(-1),
    forwardSeconds: nextSeconds(1),
  };
}
