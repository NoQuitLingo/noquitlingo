import { memo, useCallback, useEffect, useId } from "react";
import { I18nManager, StyleSheet, View } from "react-native";
import Animated, {
  FadeIn,
  ReduceMotion,
  useAnimatedStyle,
  useFrameCallback,
  useSharedValue,
  type FrameInfo,
} from "react-native-reanimated";
import Svg, { Defs, RadialGradient, Rect, Stop } from "react-native-svg";
import { useMobileTheme } from "../../../theme/mobileThemeContext";

// Each color has a broad halo and a narrow, feathered core. Neither moves.
const halo = [
  [0, 0.58],
  [0.26, 0.18],
  [0.65, 0.025],
  [1, 0],
] as const;
const core = [
  [0, 0.88],
  [0.35, 0.55],
  [0.7, 0.1],
  [1, 0],
] as const;

const Ribbon = memo(function Ribbon() {
  const { colors } = useMobileTheme();
  const id = useId().replace(/:/g, "");
  const gold = colors.category.voiceBg;
  const rose = colors.data.studyTimeVoice;
  const layers = [
    { color: gold, cy: "39%", rx: "100%", ry: "39%", stops: halo },
    { color: rose, cy: "61%", rx: "100%", ry: "39%", stops: halo },
    { color: gold, cy: "37%", rx: "30%", ry: "36%", stops: core },
    { color: rose, cy: "63%", rx: "30%", ry: "36%", stops: core },
  ];
  return (
    <Svg width="100%" height="100%" pointerEvents="none">
      <Defs>
        {layers.map(({ color, cy, rx, ry, stops }, index) => (
          <RadialGradient
            key={index}
            id={`ribbon${id}-${index}`}
            cx="0%"
            cy={cy}
            rx={rx}
            ry={ry}
          >
            {stops.map(([offset, opacity]) => (
              <Stop
                key={offset}
                offset={offset}
                stopColor={color}
                stopOpacity={opacity}
              />
            ))}
          </RadialGradient>
        ))}
      </Defs>
      {layers.map((_, index) => (
        <Rect
          key={index}
          width="100%"
          height="100%"
          fill={`url(#ribbon${id}-${index})`}
        />
      ))}
    </Svg>
  );
});

const Glint = memo(function Glint() {
  const { colors, colorScheme } = useMobileTheme();
  const id = useId().replace(/:/g, "");
  // Warm the paper in light mode instead of washing out the ribbon with white.
  const light = colorScheme === "light";
  const tint = light ? colors.data.series5 : colors.overlay.white;
  return (
    <Svg width="100%" height="100%" pointerEvents="none">
      <Defs>
        <RadialGradient id={`glint${id}`} cx="0%" cy="50%" rx="35%" ry="50%">
          <Stop
            offset="0.04"
            stopColor={tint}
            stopOpacity={light ? 0.42 : 0.62}
          />
          <Stop offset="1" stopColor={tint} stopOpacity={0} />
        </RadialGradient>
      </Defs>
      <Rect width="100%" height="100%" fill={`url(#glint${id})`} />
    </Svg>
  );
});

const styles = StyleSheet.create({
  field: {
    ...StyleSheet.absoluteFill,
    flexDirection: I18nManager.isRTL ? "row-reverse" : "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  edge: { width: 40, height: "52%" },
  opposite: { transform: [{ scaleX: -1 }] },
  ribbon: { flex: 1, transformOrigin: "left center" },
  glint: { position: "absolute", top: "27%", width: "100%", height: "46%" },
});

const cycleMs = 7200;
const appear = FadeIn.duration(200).reduceMotion(ReduceMotion.System);
const transition = {
  transitionDuration: 360,
  transitionTimingFunction: "ease-in-out",
} as const;
const light = {
  connecting: { opacity: 0.6, spread: 0.88 },
  quiet: { opacity: 0.36, spread: 0.8 },
  listening: { opacity: 0.86, spread: 0.94 },
  replying: { opacity: 1, spread: 1.08 },
} as const;

export function AssistantCallLight({
  phase,
  minimized,
  motion,
}: {
  phase: keyof typeof light;
  minimized: boolean;
  motion: boolean;
}) {
  const { opacity, spread } = light[phase];
  const active = phase === "listening" || phase === "replying";
  const running = motion && active;
  // Both edges share one sweep. Pause in place so even a quick mute/unmute
  // or a change of speaker never sends the reflection back to the middle.
  const elapsed = useSharedValue(0);
  const tick = useCallback(
    ({ timeSincePreviousFrame }: FrameInfo) => {
      "worklet";
      elapsed.value =
        (elapsed.value + Math.min(timeSincePreviousFrame ?? 0, 50)) % cycleMs;
    },
    [elapsed],
  );
  const frame = useFrameCallback(tick, false);
  useEffect(() => {
    frame.setActive(running);
    return () => frame.setActive(false);
  }, [frame, running]);
  const drift = useAnimatedStyle(() => ({
    transform: [
      { translateY: 28 * Math.sin((2 * Math.PI * elapsed.value) / cycleMs) },
    ],
  }));

  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={styles.field}
    >
      {["left", "right"].map((side) => (
        <Animated.View
          key={side}
          entering={motion ? appear : undefined}
          style={[styles.edge, side === "right" && styles.opposite]}
        >
          <Animated.View
            style={[
              styles.ribbon,
              {
                opacity: minimized ? opacity * 0.8 : opacity,
                transform: [
                  { scaleX: spread },
                  { scaleY: minimized ? 0.8 : 1 },
                ],
              },
              motion && {
                ...transition,
                transitionProperty: ["opacity", "transform"],
              },
            ]}
          >
            <Ribbon />
            <Animated.View
              style={[
                styles.glint,
                drift,
                { opacity: active ? 1 : 0 },
                motion && { ...transition, transitionProperty: "opacity" },
              ]}
            >
              <Glint />
            </Animated.View>
          </Animated.View>
        </Animated.View>
      ))}
    </View>
  );
}
