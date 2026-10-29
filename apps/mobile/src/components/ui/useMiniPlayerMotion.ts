import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AppState,
  Platform,
  type AppStateStatus,
  type LayoutChangeEvent,
  type ViewProps,
  type ViewStyle,
} from "react-native";
import { Gesture } from "react-native-gesture-handler";
import {
  cancelAnimation,
  Easing,
  Extrapolation,
  interpolate,
  ReduceMotion,
  runOnUI,
  useAnimatedProps,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withRepeat,
  withSpring,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { rgbaToken } from "../../styles/tokens";
import { useMobileTheme } from "../../theme/mobileThemeContext";

export type PlayerBarHandoff = {
  active: SharedValue<boolean>;
  destination: SharedValue<"mini" | "full">;
  progress: SharedValue<number>;
};

const MIN_HEIGHT = 58;
const DETAILS_FADE_END = 0.08;
const BACKING_FADE_END = 0.18;
// Outset box shadows require Android 9; retain the existing lift below that.
const USE_LEGACY_ARTWORK_SHADOW =
  Platform.OS === "android" && Number(Platform.Version) < 28;
// Glass sweep / Liquid crown uses a 12:64 corner-to-cover ratio.
export const MINI_PLAYER_FOLDED_ARTWORK_RADIUS_RATIO = 12 / 64;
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
  playing = false,
  handoff,
}: {
  collapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
  visible?: boolean;
  playing?: boolean;
  handoff?: PlayerBarHandoff;
}) {
  const { colors, floatingGlassSurface } = useMobileTheme();
  const surfaceElevation =
    typeof floatingGlassSurface.elevation === "number"
      ? floatingGlassSurface.elevation
      : 0;
  const clearSurface = rgbaToken(colors.surface.cardRgb, 0);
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
  const crownPulse = useSharedValue(0);
  const plateOpacity = useDerivedValue(() =>
    interpolate(
      progress.value,
      [DETAILS_FADE_END, BACKING_FADE_END],
      [1, 0],
      Extrapolation.CLAMP,
    ),
  );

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

  useEffect(() => {
    // Animate only the small crown, on the UI thread, while visibly playing.
    // No timer, progress subscription or animated cover measurement is needed.
    cancelAnimation(crownPulse);
    crownPulse.value = 0;
    if (!visible || !collapsed || !playing) return;
    const update = (state: AppStateStatus) => {
      cancelAnimation(crownPulse);
      crownPulse.value =
        state === "active"
          ? withRepeat(
              withTiming(1, {
                duration: 1800,
                easing: Easing.inOut(Easing.sin),
                reduceMotion: ReduceMotion.System,
              }),
              -1,
              true,
              undefined,
              ReduceMotion.System,
            )
          : 0;
    };
    update(AppState.currentState);
    const subscription = AppState.addEventListener("change", update);
    return () => {
      subscription.remove();
      cancelAnimation(crownPulse);
    };
  }, [collapsed, crownPulse, playing, visible]);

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
  const backingStyle = useAnimatedStyle(() => ({
    // This is the stationary, full-width layer. The details are already gone
    // before it fades, and return only after it is fully painted again.
    opacity: plateOpacity.value,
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
    borderRadius: 16 - 5 * progress.value,
    // Only the foreground travels. Its transparent border preserves layout;
    // it must not paint a shrinking plate or cast a rectangle-shaped shadow.
    borderWidth: 1,
    backgroundColor: clearSurface,
    borderColor: clearSurface,
    // Android sorts native elevation as well as sibling zIndex. Keep this
    // transparent foreground above the stationary glass without its own shadow.
    elevation: surfaceElevation + 1,
    shadowColor: clearSurface,
    shadowOpacity: 0,
  }));
  const clipStyle = useAnimatedStyle(() => ({
    // A circular clip would cut off both the square cover and corner crown.
    borderRadius: 15 - 5 * progress.value,
  }));
  const rowStyle = useAnimatedStyle(() => ({
    width: width.value > 0 ? Math.max(0, width.value - 2) : ("100%" as const),
  }));
  const detailsStyle = useAnimatedStyle(() => ({
    opacity: interpolate(
      progress.value,
      [0, DETAILS_FADE_END],
      [1, 0],
      Extrapolation.CLAMP,
    ),
  }));
  const progressRingStyle = useAnimatedStyle((): ViewStyle => {
    const canvas = height.value - 2;
    const reveal = interpolate(
      progress.value,
      [0.78, 1],
      [0, 1],
      Extrapolation.CLAMP,
    );
    return {
      left: canvas * (36 / 56),
      top: canvas * (36 / 56),
      width: canvas * (19 / 56),
      height: canvas * (19 / 56),
      opacity: reveal,
      transform: [
        { translateX: -3 * (1 - reveal) },
        { translateY: -3 * (1 - reveal) },
        { scale: 0.8 + 0.2 * reveal },
      ],
    };
  });
  // Breathe light inside the crown, not its size or the surrounding shadow.
  const crownSheenStyle = useAnimatedStyle(() => ({
    opacity: 0.28 * crownPulse.value,
  }));
  const artworkPose = useDerivedValue((): ViewStyle => ({
    borderRadius:
      6 + (40 * MINI_PLAYER_FOLDED_ARTWORK_RADIUS_RATIO - 6) * progress.value,
    // Share the exact pose with the decorative shadow outside the row's clip.
    // The same measured image still owns the full-player handoff.
    transform: [
      { translateX: ((height.value - 2) * (26 / 56) - 28) * progress.value },
      { translateY: -(height.value - 2) * (2 / 56) * progress.value },
      {
        scale: 1 + (((height.value - 2) * (44 / 56)) / 40 - 1) * progress.value,
      },
    ],
  }));
  const artworkClipStyle = useAnimatedStyle(() => ({
    borderRadius: artworkPose.value.borderRadius,
  }));
  const artworkStyle = useAnimatedStyle((): ViewStyle => ({
    ...artworkPose.value,
    opacity: handoff?.active.value ? 0 : 1,
    backgroundColor: colors.surface.mediaCanvas,
    ...(USE_LEGACY_ARTWORK_SHADOW
      ? { elevation: 2 * progress.value, shadowColor: colors.overlay.scrim }
      : {}),
  }));
  const artworkShadowStyle = useAnimatedStyle((): ViewStyle => ({
    ...artworkPose.value,
    // Center inside the 1pt border, including when larger text grows the bar.
    top: (height.value - 2 - 40) / 2,
    opacity: handoff?.active.value ? 0 : progress.value,
  }));
  const artworkEdgeStyle = useAnimatedStyle(() => ({
    borderRadius: artworkPose.value.borderRadius,
    opacity: progress.value,
  }));

  return {
    collapsed,
    isMoving,
    expand,
    gesture,
    onLayout,
    visibilityStyle,
    interactionProps,
    backingStyle,
    surfaceStyle,
    clipStyle,
    rowStyle,
    detailsStyle,
    artworkStyle,
    artworkClipStyle,
    artworkShadowStyle,
    artworkEdgeStyle,
    progressRingStyle,
    crownSheenStyle,
  };
}
