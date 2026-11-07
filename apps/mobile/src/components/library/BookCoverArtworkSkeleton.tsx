import { useCallback, useEffect, useId, useState, type ReactNode } from "react";
import {
  AccessibilityInfo,
  AppState,
  Platform,
  StyleSheet,
  View,
} from "react-native";
import Animated, {
  interpolateColor,
  useAnimatedStyle,
  useReducedMotion,
  type SharedValue,
} from "react-native-reanimated";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

import { createThemedValues } from "../../theme/mobileTheme";
import { useThemedValue } from "../../theme/mobileThemeContext";

import {
  BookCoverAnimationProvider,
  getBookCoverPulse,
  getBookCoverRotation,
  useBookCoverAnimation,
} from "./BookCoverAnimation";

/** Continuously circling Four Points + Soft Hinge. The card owns readiness. */
export function BookCoverArtworkSkeleton({
  animated = true,
}: {
  animated?: boolean;
}) {
  return (
    <BookCoverAnimationProvider>
      <BookCoverArtwork animated={animated} />
    </BookCoverAnimationProvider>
  );
}

/** Frequent cached-cover reveals need an indicator, not per-card worklets. */
export function StaticBookCoverArtworkSkeleton() {
  const theme = useThemedValue(skeletonThemes);
  return (
    <BookCoverSurface>
      <View testID="book-cover-points" style={styles.points}>
        {pointPositions.map((position, index) => (
          <View
            key={index}
            testID="book-cover-point"
            style={[styles.point, theme.styles.point, position]}
          />
        ))}
      </View>
    </BookCoverSurface>
  );
}

function BookCoverArtwork({ animated }: { animated: boolean }) {
  const theme = useThemedValue(skeletonThemes);
  const initiallyReduced = useReducedMotion();
  const [reduced, setReduced] = useState(initiallyReduced);
  const [foreground, setForeground] = useState(
    AppState.currentState === "active",
  );

  useEffect(() => {
    if (!animated) return;
    let active = true;
    setForeground(AppState.currentState === "active");
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => {
      if (active) setReduced(value);
    });
    const state = AppState.addEventListener("change", (value) =>
      setForeground(value === "active"),
    );
    const motion = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      setReduced,
    );
    return () => {
      active = false;
      state.remove();
      motion.remove();
    };
  }, [animated]);

  const { elapsed, readElapsed } = useBookCoverAnimation(
    animated && foreground && !reduced,
  );
  // iOS entering runs at native insertion, not JS render. The old cover keeps
  // moving during that gap, so seed from the live clock in this worklet.
  const enterOrbit = useCallback(() => {
    "worklet";
    const rotate = `${reduced ? 0 : getBookCoverRotation(readElapsed())}deg`;
    return {
      initialValues: { transform: [{ rotate }] },
      // Concrete targets are zero-duration. Keep separate objects: Reanimated
      // replaces targets with animation objects while starting the entry.
      animations: { transform: [{ rotate }] },
    };
  }, [readElapsed, reduced]);
  const orbitStyle = useAnimatedStyle(() => ({
    transform: [
      { rotate: `${reduced ? 0 : getBookCoverRotation(elapsed.value)}deg` },
    ],
  }));

  return (
    <BookCoverSurface>
      <Animated.View
        testID="book-cover-points"
        entering={Platform.OS === "ios" ? enterOrbit : undefined}
        style={[styles.points, orbitStyle]}
      >
        {pointPositions.map((position, index) => (
          <BookCoverPoint
            key={index}
            index={index}
            elapsed={elapsed}
            readElapsed={readElapsed}
            reduced={reduced}
            color={theme.styles.point.backgroundColor}
            position={position}
          />
        ))}
      </Animated.View>
    </BookCoverSurface>
  );
}

function BookCoverSurface({ children }: { children: ReactNode }) {
  const gradientId = useId();
  const theme = useThemedValue(skeletonThemes);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      testID="book-cover-artwork-skeleton"
      style={theme.styles.cover}
    >
      <Svg
        style={StyleSheet.absoluteFill}
        width="100%"
        height="100%"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
      >
        <Defs>
          <LinearGradient id={gradientId} x1="0" y1="0" x2="1" y2="0">
            {/* Opaque stops avoid iOS mixed-alpha gradient interpolation. */}
            <Stop offset="0" stopColor={theme.edge} />
            <Stop offset="0.06" stopColor={theme.shoulder} />
            <Stop offset="0.15" stopColor={theme.face} />
            <Stop offset="1" stopColor={theme.face} />
          </LinearGradient>
        </Defs>
        <Rect width="100" height="100" fill={`url(#${gradientId})`} />
      </Svg>
      <View style={theme.styles.seam} />
      <View style={theme.styles.seamHighlight} />
      {children}
    </View>
  );
}

function BookCoverPoint({
  index,
  elapsed,
  readElapsed,
  reduced,
  color,
  position,
}: {
  index: number;
  elapsed: SharedValue<number>;
  readElapsed: () => number;
  reduced: boolean;
  color: string;
  position: (typeof pointPositions)[number];
}) {
  const enterPoint = useCallback(() => {
    "worklet";
    const pulse = reduced
      ? { opacity: 0.45, scale: 1 }
      : getBookCoverPulse(readElapsed(), index);
    return {
      initialValues: {
        opacity: pulse.opacity,
        transform: [{ scale: pulse.scale }],
      },
      animations: {
        opacity: pulse.opacity,
        transform: [{ scale: pulse.scale }],
      },
    };
  }, [index, readElapsed, reduced]);
  const pulseStyle = useAnimatedStyle(() => {
    const pulse = reduced
      ? { opacity: 0.45, scale: 1 }
      : getBookCoverPulse(elapsed.value, index);
    return { opacity: pulse.opacity, transform: [{ scale: pulse.scale }] };
  });
  return (
    <Animated.View
      testID="book-cover-point"
      entering={Platform.OS === "ios" ? enterPoint : undefined}
      style={[styles.point, { backgroundColor: color }, position, pulseStyle]}
    />
  );
}

const pointPositions = Object.values(
  StyleSheet.create({
    topLeft: { left: "24%", top: "24%" },
    topRight: { right: "24%", top: "24%" },
    bottomRight: { right: "24%", bottom: "24%" },
    bottomLeft: { left: "24%", bottom: "24%" },
  }),
);

const styles = StyleSheet.create({
  // Two-column book covers reach the approved 47-point cap. An explicit square
  // avoids Yoga calculating aspectRatio before applying a percentage maxWidth.
  points: { width: 47, height: 47 },
  point: {
    position: "absolute",
    width: "15%",
    height: "15%",
    borderRadius: 50,
    opacity: 0.45,
  },
});

const skeletonThemes = createThemedValues(({ colors }) => ({
  // gamma: 1 matches the web's sRGB color-mix; every result remains opaque.
  edge: interpolateColor(
    0.1,
    [0, 1],
    [colors.surface.subtle, colors.surface.mediaCanvas],
    "RGB",
    { gamma: 1 },
  ),
  shoulder: interpolateColor(
    0.2,
    [0, 1],
    [colors.surface.subtle, colors.surface.card],
    "RGB",
    { gamma: 1 },
  ),
  face: colors.surface.subtle,
  styles: StyleSheet.create({
    cover: {
      ...StyleSheet.absoluteFill,
      backgroundColor: colors.surface.subtle,
      alignItems: "center",
      justifyContent: "center",
    },
    seam: {
      position: "absolute",
      top: 0,
      bottom: 0,
      left: "9%",
      width: 1,
      backgroundColor: colors.border.subtle,
    },
    seamHighlight: {
      position: "absolute",
      top: 0,
      bottom: 0,
      left: "9%",
      width: 1,
      transform: [{ translateX: 1 }],
      backgroundColor: colors.surface.card,
    },
    point: {
      backgroundColor: interpolateColor(
        0.2,
        [0, 1],
        [colors.text.muted, colors.surface.subtle],
        "RGB",
        { gamma: 1 },
      ),
    },
  }),
}));
