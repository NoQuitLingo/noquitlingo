import type { LucideIcon } from "lucide-react-native";
import { useEffect, useState } from "react";
import { AccessibilityInfo, StyleSheet, View } from "react-native";
import Animated, { type CSSAnimationKeyframes } from "react-native-reanimated";

import { useMobileTheme } from "../../theme/mobileThemeContext";

const ICON_SIZE = 20;
const SHEEN_WIDTH = 3;
const PAUSE_MS = 1900;
const CYCLE_MS = PAUSE_MS + 650;

function sweep(from: number, to: number) {
  const start = { transform: [{ translateX: from }] };
  const animationName: CSSAnimationKeyframes = {
    from: start,
    [`${(PAUSE_MS / CYCLE_MS) * 100}%`]: start,
    to: { transform: [{ translateX: to }] },
  };
  return {
    ...start,
    animationName,
    animationDuration: CYCLE_MS,
    animationTimingFunction: "ease-in-out",
    animationIterationCount: "infinite",
  } as const;
}

// Slide the clipping window while keeping the highlighted strokes on the base icon.
const sweepWindow = sweep(-SHEEN_WIDTH, ICON_SIZE);
const counterSweep = sweep(SHEEN_WIDTH, -ICON_SIZE);

export function GlossyIcon({
  icon: Icon,
  color,
}: {
  icon: LucideIcon;
  color?: string;
}) {
  const { colors } = useMobileTheme();
  const [reducedMotion, setReducedMotion] = useState(true);

  useEffect(() => {
    let initialReadIsCurrent = true;
    const motion = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      (reduced) => {
        initialReadIsCurrent = false;
        setReducedMotion(reduced);
      },
    );
    void AccessibilityInfo.isReduceMotionEnabled()
      .then((reduced) => {
        if (initialReadIsCurrent) setReducedMotion(reduced);
      })
      .catch(() => undefined);
    return () => {
      initialReadIsCurrent = false;
      motion.remove();
    };
  }, []);

  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={styles.frame}
    >
      <Icon color={color ?? colors.text.secondary} size={ICON_SIZE} />
      {!reducedMotion ? (
        <Animated.View style={[styles.window, sweepWindow]}>
          <Animated.View style={counterSweep}>
            <Icon color={colors.overlay.white} size={ICON_SIZE} />
          </Animated.View>
        </Animated.View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  frame: {
    direction: "ltr",
    width: ICON_SIZE,
    height: ICON_SIZE,
    overflow: "hidden",
  },
  window: {
    position: "absolute",
    start: 0,
    top: 0,
    width: SHEEN_WIDTH,
    height: ICON_SIZE,
    overflow: "hidden",
  },
});
