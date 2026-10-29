import { useId } from "react";
import Svg, {
  Circle,
  Defs,
  LinearGradient,
  Path,
  RadialGradient,
  Stop,
} from "react-native-svg";

import { useMobileTheme } from "../../theme/mobileThemeContext";

const SIZE = 56;
const RADIUS = 20;
const STROKE_WIDTH = 3;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
const CROWN_OUTLINE =
  "M 6 2 C 15 2 16 0 28 0 A 28 28 0 1 1 0 28 C 0 16 2 15 2 6 Q 2 2 6 2 Z";

/** Liquid crown face. The enclosing mini-player owns all touch handling. */
export function MiniPlayerProgressRing({
  positionMillis = 0,
  durationMillis = 0,
}: {
  positionMillis?: number;
  durationMillis?: number;
}) {
  const { colors } = useMobileTheme();
  const gradientId = `mini-crown-${useId().replace(/:/g, "")}`;
  const progress =
    Number.isFinite(positionMillis) &&
    Number.isFinite(durationMillis) &&
    // The podcast store uses 1 ms as its not-yet-known duration sentinel.
    durationMillis > 1
      ? Math.max(0, Math.min(1, positionMillis / durationMillis))
      : 0;

  return (
    <Svg
      width="100%"
      height="100%"
      viewBox={`0 0 ${SIZE} ${SIZE}`}
      pointerEvents="none"
      accessible={false}
    >
      <Defs>
        <LinearGradient id={gradientId} x1="0%" y1="0%" x2="100%" y2="100%">
          <Stop offset="0%" stopColor={colors.action.primaryBg} />
          <Stop offset="100%" stopColor={colors.action.primaryBgPressed} />
        </LinearGradient>
      </Defs>
      {/* A soft upper-left neck joins the cover instead of adding a white rim. */}
      <Path d={CROWN_OUTLINE} fill={`url(#${gradientId})`} />
      <Circle
        cx={SIZE / 2}
        cy={SIZE / 2}
        r={RADIUS}
        fill="none"
        stroke={colors.action.primaryFg}
        opacity={0.2}
        strokeWidth={STROKE_WIDTH}
      />
      <Circle
        testID="mini-player-progress-arc"
        cx={SIZE / 2}
        cy={SIZE / 2}
        r={RADIUS}
        fill="none"
        stroke={colors.action.primaryFg}
        strokeWidth={STROKE_WIDTH}
        strokeLinecap="round"
        strokeDasharray={CIRCUMFERENCE}
        strokeDashoffset={CIRCUMFERENCE * (1 - progress)}
        // Hide the round cap at zero/unknown progress instead of drawing a dot.
        opacity={progress > 0 ? 1 : 0}
        transform={`rotate(-90 ${SIZE / 2} ${SIZE / 2})`}
      />
      {progress > 0 && progress < 1 ? (
        <Circle
          cx={SIZE / 2 + RADIUS * Math.sin(progress * Math.PI * 2)}
          cy={SIZE / 2 - RADIUS * Math.cos(progress * Math.PI * 2)}
          r={2}
          fill={colors.action.primaryFg}
        />
      ) : null}
      <Path
        d="M 22 25 V 31 M 28 23 V 33 M 34 25 V 31"
        fill="none"
        stroke={colors.action.primaryFg}
        strokeWidth={1.8}
        strokeLinecap="round"
        opacity={0.5}
      />
    </Svg>
  );
}

/** Static paint; the parent animates opacity on the UI thread, not SVG props. */
export function MiniPlayerCrownSheen() {
  const { colors } = useMobileTheme();
  const gradientId = `mini-crown-sheen-${useId().replace(/:/g, "")}`;
  return (
    <Svg
      width="100%"
      height="100%"
      viewBox={`0 0 ${SIZE} ${SIZE}`}
      pointerEvents="none"
      accessible={false}
    >
      <Defs>
        <RadialGradient id={gradientId} cx="30%" cy="24%" r="80%">
          <Stop offset="0%" stopColor={colors.action.primaryFg} />
          <Stop
            offset="100%"
            stopColor={colors.action.primaryFg}
            stopOpacity={0}
          />
        </RadialGradient>
      </Defs>
      <Path d={CROWN_OUTLINE} fill={`url(#${gradientId})`} />
    </Svg>
  );
}
