import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Gesture } from "react-native-gesture-handler";
import {
  cancelAnimation,
  runOnUI,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { REVIEW_MODE_ORDER, type ReviewModeId } from "./reviewModeSelection";

const SPRING = {
  damping: 28,
  mass: 0.75,
  overshootClamping: true,
  stiffness: 420,
};
const SWIPE_DISTANCE = 36;
const SWIPE_VELOCITY = 520;

/** Native motion is authoritative. React selection acknowledges a completed
 * command; it never writes the position back to the UI runtime. */
export function useReviewModePager(panelWidth: number, rtl: boolean) {
  const [selectedMode, setSelectedMode] = useState<ReviewModeId | null>(null);
  const position = useSharedValue(0);
  const targetIndex = useSharedValue(-1);
  const generation = useSharedValue(0);
  const dragging = useSharedValue(false);
  const dragOrigin = useSharedValue(0);
  const mounted = useRef(true);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const acknowledge = useCallback(
    (index: number, command: number) => {
      if (mounted.current && command === generation.value) {
        setSelectedMode(REVIEW_MODE_ORDER[index]);
      }
    },
    [generation],
  );

  const settle = useCallback(
    (index: number, velocity = 0, animated = true) => {
      "worklet";
      targetIndex.value = index;
      const command = generation.value;
      if (!animated) {
        position.value = index;
        scheduleOnRN(acknowledge, index, command);
        return;
      }
      position.value = withSpring(
        index,
        { ...SPRING, velocity },
        (finished) => {
          if (finished && command === generation.value)
            scheduleOnRN(acknowledge, index, command);
        },
      );
    },
    [acknowledge, generation, position, targetIndex],
  );

  const selectMode = useCallback(
    (mode: ReviewModeId, animated = true) => {
      const index = REVIEW_MODE_ORDER.indexOf(mode);
      runOnUI((next: number, animate: boolean) => {
        "worklet";
        generation.value += 1;
        dragging.value = false;
        cancelAnimation(position);
        settle(next, 0, animate);
      })(index, animated);
    },
    [dragging, generation, position, settle],
  );

  // Geometry changes are explicit commands, unlike delayed React acknowledgments.
  useLayoutEffect(() => {
    runOnUI(() => {
      "worklet";
      generation.value += 1;
      dragging.value = false;
      cancelAnimation(position);
      if (targetIndex.value >= 0) settle(targetIndex.value, 0, false);
    })();
  }, [panelWidth, rtl, dragging, generation, position, settle, targetIndex]);

  const gesture = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX([-10, 10])
        .failOffsetY([-18, 18])
        .onStart(() => {
          if (panelWidth <= 0 || targetIndex.value < 0) return;
          generation.value += 1;
          cancelAnimation(position);
          dragOrigin.value = position.value;
          dragging.value = true;
        })
        .onUpdate((event) => {
          if (!dragging.value) return;
          const next =
            dragOrigin.value -
            (event.translationX * (rtl ? -1 : 1)) / panelWidth;
          const last = REVIEW_MODE_ORDER.length - 1;
          position.value =
            next < 0
              ? next * 0.25
              : next > last
                ? last + (next - last) * 0.25
                : next;
        })
        .onEnd((event) => {
          if (!dragging.value) return;
          dragging.value = false;
          const release =
            Math.abs(event.translationX) >= SWIPE_DISTANCE
              ? event.translationX
              : Math.abs(event.velocityX) >= SWIPE_VELOCITY
                ? event.velocityX
                : 0;
          const delta =
            release === 0 ? 0 : release * (rtl ? -1 : 1) < 0 ? 1 : -1;
          const next = Math.max(
            0,
            Math.min(REVIEW_MODE_ORDER.length - 1, targetIndex.value + delta),
          );
          settle(next, (-event.velocityX * (rtl ? -1 : 1)) / panelWidth);
        })
        .onFinalize(() => {
          if (!dragging.value) return;
          dragging.value = false;
          settle(targetIndex.value);
        }),
    [
      dragOrigin,
      dragging,
      generation,
      panelWidth,
      position,
      rtl,
      settle,
      targetIndex,
    ],
  );

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: (rtl ? 1 : -1) * position.value * panelWidth }],
  }));
  return { selectedMode, selectMode, gesture, animatedStyle, position };
}
