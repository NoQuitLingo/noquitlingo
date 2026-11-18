import { useEffect, useRef } from "react";
import {
  cancelAnimation,
  ReduceMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

/** Ease only toward reported progress; never extrapolate or run past a correction. */
export function useSmoothedProgress(progress: number) {
  const target = Number.isFinite(progress)
    ? Math.min(1, Math.max(0, progress))
    : 0;
  const value = useSharedValue(target);
  const previous = useRef(target);
  useEffect(() => {
    if (target > previous.current) {
      value.value = withTiming(target, {
        duration: 180,
        reduceMotion: ReduceMotion.System,
      });
    } else {
      cancelAnimation(value);
      value.value = target;
    }
    previous.current = target;
  }, [target, value]);
  useEffect(() => () => cancelAnimation(value), [value]);
  return value;
}
