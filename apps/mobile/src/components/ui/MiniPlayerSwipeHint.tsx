import { useEffect, useState } from "react";
import { AccessibilityInfo, AppState, StyleSheet, View } from "react-native";
import Animated, {
  useReducedMotion,
  type CSSAnimationKeyframes,
} from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";
import { rgbaToken } from "../../styles/tokens";
import { useMobileTheme } from "../../theme/mobileThemeContext";

const swipeRight: CSSAnimationKeyframes = {
  "0%": { opacity: 0, transform: [{ translateX: -8 }] },
  "20%": { opacity: 0.75, transform: [{ translateX: -4 }] },
  "65%": { opacity: 0.75, transform: [{ translateX: 5 }] },
  "85%": { opacity: 0, transform: [{ translateX: 9 }] },
  "100%": { opacity: 0, transform: [{ translateX: 9 }] },
};

export function MiniPlayerSwipeHint() {
  const { colors } = useMobileTheme();
  const initiallyReduced = useReducedMotion();
  const [reduced, setReduced] = useState(initiallyReduced);
  const [foreground, setForeground] = useState(
    AppState.currentState === "active",
  );

  useEffect(() => {
    const state = AppState.addEventListener("change", (value) =>
      setForeground(value === "active"),
    );
    const motion = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      setReduced,
    );
    return () => {
      state.remove();
      motion.remove();
    };
  }, []);

  return (
    <View style={[StyleSheet.absoluteFill, styles.center]}>
      <Animated.View
        style={[
          styles.arrow,
          {
            animationName: !reduced && foreground ? swipeRight : undefined,
            animationDuration: 1600,
            animationTimingFunction: "linear",
            animationIterationCount: "infinite",
          },
        ]}
      >
        <Svg width={24} height={24} viewBox="0 0 24 24" fill="none">
          {/* A soft outline keeps the translucent arrow legible over any cover. */}
          <Path
            d="M5 12h14m-6-6 6 6-6 6"
            stroke={rgbaToken(colors.overlay.scrimRgb, 0.5)}
            strokeWidth={4}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <Path
            d="M5 12h14m-6-6 6 6-6 6"
            stroke={colors.overlay.white}
            strokeWidth={2.4}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </Svg>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: "center", justifyContent: "center" },
  arrow: { width: 24, height: 24, opacity: 0.75 },
});
