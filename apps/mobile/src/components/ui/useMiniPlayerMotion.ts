import { useCallback, useEffect, useMemo, useState } from "react";
import type { LayoutChangeEvent, ViewProps, ViewStyle } from "react-native";
import { Gesture } from "react-native-gesture-handler";
import {
  cancelAnimation,
  Extrapolation,
  interpolate,
  ReduceMotion,
  runOnUI,
  useAnimatedProps,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  type SharedValue,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

export type PlayerBarHandoff = {
  active: SharedValue<boolean>;
  destination: SharedValue<"mini" | "full">;
  progress: SharedValue<number>;
};

const MIN_HEIGHT = 58;
const SPRING = {
  damping: 26,
  stiffness: 260,
  mass: 0.9,
  overshootClamping: true,
  reduceMotion: ReduceMotion.System,
};

export function useMiniPlayerMotion({
  collapsed: controlledCollapsed,
  onCollapsedChange,
  visible = true,
  handoff,
}: {
  collapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
  visible?: boolean;
  handoff?: PlayerBarHandoff;
}) {
  const [localCollapsed, setLocalCollapsed] = useState(false);
  const [isMoving, setIsMoving] = useState(false);
  const collapsed = controlledCollapsed ?? localCollapsed;
  const isControlled = controlledCollapsed !== undefined;
  const progress = useSharedValue(collapsed ? 1 : 0);
  const target = useSharedValue(collapsed ? 1 : 0);
  const width = useSharedValue(0);
  const height = useSharedValue(MIN_HEIGHT);
  const dragOrigin = useSharedValue(0);
  const dragDistance = useSharedValue(1);
  const dragging = useSharedValue(false);

  const commitCollapsed = useCallback(
    (next: boolean) => {
      if (!isControlled) setLocalCollapsed(next);
      onCollapsedChange?.(next);
    },
    [isControlled, onCollapsedChange],
  );

  const expand = useCallback(() => {
    // Block a second tap immediately; the mode effect starts the same spring
    // used by a swipe, without invoking the owner's navigation callback.
    setIsMoving(true);
    commitCollapsed(false);
  }, [commitCollapsed]);

  const settle = useCallback(
    (next: number, velocity = 0) => {
      "worklet";
      target.value = next;
      progress.value = withSpring(next, { ...SPRING, velocity }, (finished) => {
        // An interrupted spring must not re-enable buttons during the new drag.
        if (finished) scheduleOnRN(setIsMoving, false);
      });
    },
    [progress, target],
  );

  useEffect(() => {
    // The owner remembers the mode across route changes. It can also change it
    // externally; gesture commits already have this target and don't restart.
    runOnUI((next: number) => {
      if (target.value === next) return;
      cancelAnimation(progress);
      dragging.value = false;
      scheduleOnRN(setIsMoving, true);
      settle(next);
    })(collapsed ? 1 : 0);
  }, [collapsed, dragging, progress, settle, target]);

  useEffect(
    () => () => {
      cancelAnimation(progress);
    },
    [progress],
  );

  const onLayout = useCallback(
    ({ nativeEvent }: LayoutChangeEvent) => {
      // Measure the stationary host, never the surface whose width is animated.
      width.value = nativeEvent.layout.width;
      height.value = Math.max(MIN_HEIGHT, nativeEvent.layout.height);
    },
    [height, width],
  );

  const gesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(visible)
        .onTouchesDown((_event, manager) => {
          if (handoff?.active.value) manager.fail();
        })
        .activeOffsetX([-10, 10])
        .failOffsetY([-12, 12])
        .maxPointers(1)
        .shouldCancelWhenOutside(false)
        .onStart(() => {
          if (width.value <= height.value) return;
          cancelAnimation(progress);
          dragOrigin.value = progress.value;
          dragDistance.value = Math.max(1, width.value - height.value);
          dragging.value = true;
          scheduleOnRN(setIsMoving, true);
        })
        .onUpdate((event) => {
          if (!dragging.value) return;
          progress.value = Math.max(
            0,
            Math.min(
              1,
              dragOrigin.value + event.translationX / dragDistance.value,
            ),
          );
        })
        .onEnd((event, success) => {
          if (!dragging.value) return;
          dragging.value = false;
          if (!success) {
            settle(target.value);
            return;
          }
          const distance = dragDistance.value;
          const isFling =
            Math.abs(event.velocityX) >= 550 &&
            Math.abs(event.translationX) >= 12;
          const isSwipe =
            Math.abs(event.translationX) >= Math.min(48, distance * 0.25);
          let next = target.value;
          if (isFling) next = event.velocityX > 0 ? 1 : 0;
          else if (isSwipe) next = event.translationX > 0 ? 1 : 0;

          const changed = next !== target.value;
          settle(next, event.velocityX / distance);
          if (changed) scheduleOnRN(commitCollapsed, next === 1);
        })
        .onFinalize(() => {
          // Recover an active drag if cancellation bypassed onEnd. Ordinary
          // taps must leave the current spring alone.
          if (!dragging.value) return;
          dragging.value = false;
          settle(target.value);
        }),
    [
      commitCollapsed,
      dragDistance,
      dragOrigin,
      dragging,
      handoff,
      height,
      progress,
      settle,
      target,
      visible,
      width,
    ],
  );

  const visibilityStyle = useAnimatedStyle(() => ({
    opacity:
      handoff?.active.value && handoff.destination.value === "mini"
        ? interpolate(
            handoff.progress.value,
            [0.55, 0.9],
            [0, 1],
            Extrapolation.CLAMP,
          )
        : !visible
          ? 0
          : handoff?.active.value
            ? interpolate(
                handoff.progress.value,
                [0, 0.3],
                [1, 0],
                Extrapolation.CLAMP,
              )
            : 1,
  }));
  const interactionProps = useAnimatedProps<ViewProps>(() => ({
    pointerEvents: !visible || handoff?.active.value ? "none" : "box-none",
    accessibilityElementsHidden: !visible || Boolean(handoff?.active.value),
    importantForAccessibility:
      !visible || handoff?.active.value ? "no-hide-descendants" : "auto",
  }));
  const surfaceStyle = useAnimatedStyle(() => ({
    // Animate real bounds, not scaleX: borders, clipping and native hit testing
    // must describe the same shape. The fixed-width inner row never reflows.
    width:
      width.value > 0
        ? width.value +
          (Math.min(height.value, width.value) - width.value) * progress.value
        : collapsed
          ? height.value
          : ("100%" as const),
    borderRadius: 16 + (height.value / 2 - 16) * progress.value,
    // Keep the theme's thin outline without adding a padded ring.
    borderWidth: 1,
  }));
  const clipStyle = useAnimatedStyle(() => ({
    borderRadius: 15 + (height.value / 2 - 16) * progress.value,
  }));
  const rowStyle = useAnimatedStyle(() => ({
    width: width.value > 0 ? Math.max(0, width.value - 2) : ("100%" as const),
  }));
  const detailsStyle = useAnimatedStyle(() => ({
    opacity: interpolate(progress.value, [0, 0.2], [1, 0], Extrapolation.CLAMP),
  }));
  const artworkStyle = useAnimatedStyle((): ViewStyle => ({
    opacity: handoff?.active.value ? 0 : 1,
    borderRadius: 6 + 14 * progress.value,
    // Fill right up to the inner edge of the one-point outline, including
    // with larger fonts. Scaling leaves the row's layout unchanged.
    transform: [
      { translateX: ((height.value - MIN_HEIGHT) / 2) * progress.value },
      { scale: 1 + ((height.value - 2) / 40 - 1) * progress.value },
    ],
  }));

  return {
    collapsed,
    isMoving,
    expand,
    gesture,
    onLayout,
    visibilityStyle,
    interactionProps,
    surfaceStyle,
    clipStyle,
    rowStyle,
    detailsStyle,
    artworkStyle,
  };
}
