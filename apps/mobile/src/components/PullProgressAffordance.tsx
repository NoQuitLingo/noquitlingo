import type { ReactElement } from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import Reanimated, {
  useAnimatedProps,
  useAnimatedStyle,
  type SharedValue,
} from "react-native-reanimated";
import Svg, { Circle } from "react-native-svg";

import { rgbaToken } from "../styles/tokens";
import { useMobileTheme, useThemedStyles } from "../theme/mobileThemeContext";
import { createThemedStyles } from "../theme/mobileTheme";

const PULL_RING_SIZE = 46;
const PULL_RING_RADIUS = 19;
const PULL_RING_CIRCUMFERENCE = 2 * Math.PI * PULL_RING_RADIUS;

const AnimatedCircle = Reanimated.createAnimatedComponent(Circle);

type PullProgressAffordanceProps = {
  children: ReactElement;
  direction: "right" | "up" | "down";
  idleVisible?: boolean;
  reducedMotion?: boolean;
  progressRingTestID?: string;
  pullValue: SharedValue<number>;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  tone?: "error" | "primary";
  translateDistance?: number;
  triggerValue?: number;
};

export function PullProgressAffordance({
  children,
  direction,
  idleVisible = false,
  reducedMotion = false,
  progressRingTestID,
  pullValue,
  style,
  testID,
  tone = "primary",
  translateDistance = 10,
  triggerValue = 1,
}: PullProgressAffordanceProps) {
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const accentColor =
    tone === "error" ? colors.status.error : colors.action.primaryBg;
  const animatedStyle = useAnimatedStyle<ViewStyle>(() => {
    const rawValue = Math.max(0, pullValue.value);
    const pullRatio = rawValue / Math.max(triggerValue, 0.001);
    const progress = Math.min(1, pullRatio);
    const translate = reducedMotion
      ? 0
      : (direction === "down" ? 1 : -1) * pullRatio * translateDistance;
    const opacity = idleVisible
      ? 0.84 + progress * 0.16
      : rawValue > 0
        ? 0.35 + progress * 0.65
        : 0;
    const scale = reducedMotion ? 1 : 0.92 + progress * 0.12;

    return direction === "right"
      ? {
          opacity,
          transform: [{ translateX: translate }, { scale }] as const,
        }
      : {
          opacity,
          transform: [{ translateY: translate }, { scale }] as const,
        };
  });
  const progressRingProps = useAnimatedProps(() => {
    const rawValue = Math.max(0, pullValue.value);
    const progress = Math.min(1, rawValue / Math.max(triggerValue, 0.001));

    return {
      opacity: rawValue > 0 ? 1 : 0,
      strokeDashoffset: PULL_RING_CIRCUMFERENCE * (1 - progress),
    };
  });

  return (
    <Reanimated.View
      style={[themedStyles.container, style, animatedStyle]}
      testID={testID}
    >
      <Svg
        height={PULL_RING_SIZE}
        pointerEvents="none"
        style={themedStyles.progressRing}
        viewBox={`0 0 ${PULL_RING_SIZE} ${PULL_RING_SIZE}`}
        width={PULL_RING_SIZE}
      >
        <Circle
          cx={PULL_RING_SIZE / 2}
          cy={PULL_RING_SIZE / 2}
          fill="none"
          r={PULL_RING_RADIUS}
          stroke={rgbaToken(colors.overlay.scrimRgb, 0.28)}
          strokeWidth={3}
        />
        <AnimatedCircle
          animatedProps={progressRingProps}
          cx={PULL_RING_SIZE / 2}
          cy={PULL_RING_SIZE / 2}
          fill="none"
          r={PULL_RING_RADIUS}
          stroke={accentColor}
          strokeDasharray={PULL_RING_CIRCUMFERENCE}
          strokeLinecap="round"
          strokeWidth={3}
          testID={progressRingTestID}
          transform={`rotate(-90 ${PULL_RING_SIZE / 2} ${PULL_RING_SIZE / 2})`}
        />
      </Svg>
      <View
        style={[
          themedStyles.button,
          tone === "error"
            ? themedStyles.errorButton
            : themedStyles.primaryButton,
        ]}
      >
        {children}
      </View>
    </Reanimated.View>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  button: {
    alignItems: "center",
    borderColor: colors.border.default,
    borderCurve: "continuous",
    borderRadius: 999,
    borderWidth: 1,
    height: 38,
    justifyContent: "center",
    width: 38,
  },
  container: {
    alignItems: "center",
    height: PULL_RING_SIZE,
    justifyContent: "center",
    width: PULL_RING_SIZE,
  },
  errorButton: {
    backgroundColor: colors.status.error,
  },
  primaryButton: {
    backgroundColor: colors.action.primaryBg,
  },
  progressRing: {
    height: PULL_RING_SIZE,
    position: "absolute",
    width: PULL_RING_SIZE,
  },
}));
