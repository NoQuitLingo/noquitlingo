import { useEffect, useState } from "react";
import { Image } from "expo-image";
import { useI18n } from "@noquitlingo/i18n/react";
import { AccessibilityInfo, StyleSheet, Text, View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Circle, Ellipse, G, Path } from "react-native-svg";
import { ForwardArrowIcon } from "../../../components/ui/DirectionalIcons";
import { StyledPressable } from "../../../components/ui/StyledPressable";
import { rgbaToken } from "../../../styles/tokens";
import { createThemedStyles } from "../../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";

const ART_WIDTH = 360;
const ORBIT_HEIGHT = 340;
// Leave space for the tilted cards and their full range of motion.
const MIN_SCENE_HEIGHT = 632;
const GOLDEN_RATIO = (1 + Math.sqrt(5)) / 2;
const TALL_SHARE = 1 / GOLDEN_RATIO;
const TALL_SLOT_CENTER = TALL_SHARE / 2;
const SHORT_SLOT_CENTER = (1 - TALL_SHARE) / 2;
const SHORT_SHOT_HEIGHT = 200;
const TALL_SHOT_HEIGHT = SHORT_SHOT_HEIGHT * GOLDEN_RATIO;
const LEFT_SHOT_CENTER = ART_WIDTH / 4;
const RIGHT_SHOT_CENTER = ART_WIDTH - LEFT_SHOT_CENTER;
const CENTER_X = ART_WIDTH / 2;
const CENTER_Y = ORBIT_HEIGHT / 2;
const TILT = -19;
const TILT_RADIANS = (TILT * Math.PI) / 180;
const TILT_COS = Math.cos(TILT_RADIANS);
const TILT_SIN = Math.sin(TILT_RADIANS);
const TURN = 2 * Math.PI;
const ORBIT_CYCLE_MS = 4800;
const INNER_RING = { rx: 146, ry: 97 };
const OUTER_RING = { rx: 161, ry: 117 };

// The two columns mirror the golden split, so the tall cards occupy the
// opposite corners while still reaching into the middle.
const SHOTS = [
  {
    id: "intensive-listening",
    source: (): number =>
      require("../../../../assets/home-orbit/listening.webp"),
    position: { top: "42%" },
    centerX: RIGHT_SHOT_CENTER,
    centerY: SHORT_SLOT_CENTER,
    width: 157,
    height: SHORT_SHOT_HEIGHT,
    tilt: "7deg",
    lift: -7,
    phaseOffset: 0.25,
  },
  {
    id: "books",
    source: (): number => require("../../../../assets/home-orbit/books.webp"),
    position: { top: "15%" },
    centerX: LEFT_SHOT_CENTER,
    centerY: 1 - SHORT_SLOT_CENTER,
    width: 157,
    height: SHORT_SHOT_HEIGHT,
    tilt: "-7deg",
    lift: 6,
    phaseOffset: 0.55,
  },
  {
    id: "podcast-listen",
    source: (): number =>
      require("../../../../assets/home-orbit/podcast-listen.webp"),
    position: { top: "97%" },
    centerX: LEFT_SHOT_CENTER,
    centerY: TALL_SLOT_CENTER,
    width: 166,
    height: TALL_SHOT_HEIGHT,
    tilt: "-7deg",
    lift: -6,
    phaseOffset: 0,
  },
  {
    id: "stats",
    source: (): number => require("../../../../assets/home-orbit/stats.webp"),
    position: { top: "84%" },
    centerX: RIGHT_SHOT_CENTER,
    centerY: 1 - TALL_SLOT_CENTER,
    width: 166,
    height: TALL_SHOT_HEIGHT,
    tilt: "7deg",
    lift: 5,
    phaseOffset: 0,
  },
] as const;

type OrbitMotion = { phase: SharedValue<number>; scale: number };
type Shot = (typeof SHOTS)[number];

const styles = createThemedStyles(({ colors }) => ({
  root: { flexGrow: 1, alignItems: "center" },
  artworkArea: {
    direction: "ltr",
    flexGrow: 1,
    justifyContent: "center",
    position: "relative",
  },
  artwork: { position: "relative" },
  absolute: { position: "absolute" },
  shot: {
    flex: 1,
    backgroundColor: colors.surface.card,
    borderColor: colors.border.strong,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  guideAction: {
    minHeight: 48,
    maxWidth: "100%",
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  guideActionPressed: { backgroundColor: colors.surface.raised },
  guideActionLabel: {
    flexShrink: 1,
    color: colors.text.secondary,
    fontSize: 14,
    fontWeight: "600",
  },
}));

function useOrbitMotion(active: boolean) {
  const [reduced, setReduced] = useState(true);
  const phase = useSharedValue(0);

  useEffect(() => {
    let pending = true;
    const listener = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      (enabled) => {
        pending = false;
        setReduced(enabled);
      },
    );
    // Keep the art still until the OS preference is known.
    void AccessibilityInfo.isReduceMotionEnabled().then(
      (enabled) => {
        if (pending) setReduced(enabled);
      },
      () => undefined,
    );
    return () => {
      pending = false;
      listener?.remove();
    };
  }, []);

  useEffect(() => {
    if (reduced) phase.set(0);
    if (!active || reduced) return;
    phase.set(0);
    phase.set(
      withRepeat(
        withTiming(1, { duration: ORBIT_CYCLE_MS, easing: Easing.linear }),
        -1,
        false,
        undefined,
        // This effect gates motion on the live OS preference, including re-enabling it.
        ReduceMotion.Never,
      ),
    );
    return () => cancelAnimation(phase);
  }, [active, phase, reduced]);

  return phase;
}

function OrbitShot({ phase, scale, shot }: OrbitMotion & { shot: Shot }) {
  const style = useThemedStyles(styles);
  const { colors, colorScheme } = useMobileTheme();
  const { lift, phaseOffset, tilt } = shot;
  const motion = useAnimatedStyle(() => {
    const wave = Math.cos((phase.get() + phaseOffset) * TURN);
    return {
      transform: [
        { translateY: ((1 - wave) / 2) * lift * scale },
        { rotate: tilt },
      ] as const,
    };
  });
  const width = shot.width * scale;
  const height = shot.height * scale;
  const top: `${number}%` = `${shot.centerY * 100}%`;
  const borderRadius = 13 * scale;
  return (
    <Animated.View
      style={[
        style.absolute,
        {
          start: shot.centerX * scale - width / 2,
          top,
          marginTop: -height / 2,
          width,
          height,
          borderRadius,
          // Paint the shadow outside the image's rounded clipping boundary.
          boxShadow: [
            {
              offsetX: 0,
              offsetY: 2 * scale,
              blurRadius: 10 * scale,
              color: rgbaToken(
                colors.overlay.scrimRgb,
                colorScheme === "dark" ? 0.28 : 0.1,
              ),
            },
          ],
        },
        motion,
      ]}
    >
      <Image
        source={shot.source()}
        contentFit="cover"
        contentPosition={shot.position}
        style={[style.shot, { borderRadius }]}
      />
    </Animated.View>
  );
}

function OrbitMarker({
  phase,
  scale,
  spark = false,
}: OrbitMotion & { spark?: boolean }) {
  const style = useThemedStyles(styles);
  const { colors } = useMobileTheme();
  const { rx, ry } = spark ? OUTER_RING : INNER_RING;
  const size = (spark ? 16 : 8) * scale;
  const motion = useAnimatedStyle(() => {
    const turn = phase.get() * TURN;
    const angle = spark ? turn : Math.PI - turn;
    const x = rx * Math.cos(angle);
    const y = ry * Math.sin(angle);
    return {
      transform: [
        { translateX: (x * TILT_COS - y * TILT_SIN) * scale },
        { translateY: (x * TILT_SIN + y * TILT_COS) * scale },
      ] as const,
    };
  });
  return (
    <Animated.View
      style={[
        style.absolute,
        {
          start: CENTER_X * scale - size / 2,
          top: CENTER_Y * scale - size / 2,
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: spark ? undefined : colors.text.muted,
        },
        motion,
      ]}
    >
      {spark ? (
        <Svg width={size} height={size} viewBox="-8 -8 16 16">
          <Path
            d="M0-8 2.2-2.2 8 0 2.2 2.2 0 8-2.2 2.2-8 0-2.2-2.2Z"
            fill={colors.text.primary}
            rotation={TILT}
          />
        </Svg>
      ) : null}
    </Animated.View>
  );
}

export function HomeEmptyShowcase({
  availableWidth,
  availableHeight,
  active,
  onOpenGuide,
}: {
  availableWidth: number;
  availableHeight: number;
  active: boolean;
  onOpenGuide: () => void;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const style = useThemedStyles(styles);
  const insets = useSafeAreaInsets();
  // Fit portrait viewports without pushing the setup action below the tabs. When the
  // screen is very short or text wraps, the parent can still scroll.
  const scale = Math.min(
    1,
    Math.max(0, availableWidth - insets.left - insets.right) / ART_WIDTH,
    Math.max(200, availableHeight - insets.top) / MIN_SCENE_HEIGHT,
  );
  const width = ART_WIDTH * scale;
  const orbitHeight = ORBIT_HEIGHT * scale;
  const phase = useOrbitMotion(active);
  const outline = colors.border.strong;

  return (
    <View style={style.root}>
      <View
        style={[
          style.artworkArea,
          { width, minHeight: MIN_SCENE_HEIGHT * scale },
        ]}
        pointerEvents="none"
        aria-hidden
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <View style={[style.artwork, { width, height: orbitHeight }]}>
          <Svg
            width={width}
            height={orbitHeight}
            viewBox={`0 0 ${ART_WIDTH} ${ORBIT_HEIGHT}`}
          >
            <G
              transform={`rotate(${TILT} ${CENTER_X} ${CENTER_Y})`}
              fill="none"
              stroke={outline}
            >
              <Ellipse
                cx={CENTER_X}
                cy={CENTER_Y}
                rx={170}
                ry={142}
                opacity={0.48}
              />
              <Ellipse cx={CENTER_X} cy={CENTER_Y} {...OUTER_RING} />
              <Ellipse cx={CENTER_X} cy={CENTER_Y} {...INNER_RING} />
            </G>
            <G fill={outline}>
              <Circle cx={54} cy={CENTER_Y - 115} r={2} />
              <Circle cx={313} cy={CENTER_Y - 106} r={2.5} />
              <Circle cx={76} cy={CENTER_Y + 114} r={2} />
            </G>
          </Svg>
          <OrbitMarker phase={phase} scale={scale} />
          <OrbitMarker phase={phase} scale={scale} spark />
        </View>
        {SHOTS.map((shot) => (
          <OrbitShot key={shot.id} shot={shot} phase={phase} scale={scale} />
        ))}
      </View>
      <StyledPressable
        accessibilityRole="button"
        accessibilityLabel={t("navigation:dashboard.setup.show")}
        onPress={onOpenGuide}
        style={({ pressed }) => [
          style.guideAction,
          pressed && style.guideActionPressed,
        ]}
      >
        <Text style={style.guideActionLabel}>
          {t("navigation:dashboard.setup.title")}
        </Text>
        <ForwardArrowIcon size={16} color={colors.text.secondary} />
      </StyledPressable>
    </View>
  );
}
