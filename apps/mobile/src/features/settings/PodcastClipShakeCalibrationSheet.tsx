import { Host, Slider } from "@expo/ui";
import { semantics } from "@expo/ui/jetpack-compose/modifiers";
import { accessibilityLabel, tint } from "@expo/ui/swift-ui/modifiers";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  isPodcastClipShakeStrength,
  type PodcastClipShakeStrength,
} from "@noquitlingo/shared/preferences/syncedPreferences";
import { X } from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Platform,
  ScrollView,
  Text,
  useWindowDimensions,
  View,
  type ViewStyle,
} from "react-native";
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Path, Rect } from "react-native-svg";

import { NativeBottomSheet } from "../../components/ui/NativeBottomSheet";
import { StyledPressable } from "../../components/ui/StyledPressable";
import { useEventCallback } from "../../hooks/useEventCallback";
import { playMobileHaptic } from "../../lib/mobileHaptics";
import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { usePodcastClipShake } from "../podcast/usePodcastClipShake";

interface CalibrationProps {
  strength: PodcastClipShakeStrength;
  onStrengthChange: (strength: PodcastClipShakeStrength) => void;
  onDismiss: () => void;
  canUse: () => boolean;
}

export function PodcastClipShakeCalibrationSheet({
  strength,
  onStrengthChange,
  onDismiss,
  canUse,
}: CalibrationProps) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(calibrationStyles);
  const { height } = useWindowDimensions();
  const { bottom } = useSafeAreaInsets();
  const reduceMotion = useReducedMotion();
  const tilt = useSharedValue(0);
  const scale = useSharedValue(1);
  const [detected, setDetected] = useState(false);
  const feedbackTimeout = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const animation = useAnimatedStyle<ViewStyle>(() => ({
    transform: [
      { rotate: `${tilt.value}deg` },
      { scale: scale.value },
    ] as const,
  }));

  useEffect(() => {
    if (reduceMotion) return;
    tilt.value = withDelay(
      280,
      withSequence(
        withTiming(-9, { duration: 115 }),
        withTiming(9, { duration: 160 }),
        withTiming(-6, { duration: 145 }),
        withTiming(0, { duration: 135 }),
      ),
    );
    return () => {
      cancelAnimation(tilt);
      cancelAnimation(scale);
    };
  }, [reduceMotion, scale, tilt]);

  useEffect(() => () => clearTimeout(feedbackTimeout.current), []);
  const onShake = useEventCallback((isListening: () => boolean) => {
    if (!canUse()) return;
    setDetected(true);
    clearTimeout(feedbackTimeout.current);
    feedbackTimeout.current = setTimeout(() => setDetected(false), 1250);
    if (!reduceMotion) {
      tilt.value = withTiming(0, { duration: 100 });
      scale.value = withSequence(
        withTiming(1.09, { duration: 100 }),
        withTiming(1, { duration: 160 }),
      );
    }
    playMobileHaptic("gesture", () => isListening() && canUse());
    AccessibilityInfo.announceForAccessibility(
      t("settings:podcast.shakeCalibration.detected"),
    );
  });
  const sensorAvailable = usePodcastClipShake(true, strength, onShake);
  const title = t("settings:podcast.shakeCalibration.title");
  const sliderModifiers =
    Platform.OS === "ios"
      ? [accessibilityLabel(title), tint(colors.action.primaryBg)]
      : Platform.OS === "android"
        ? [semantics({ contentDescription: title })]
        : undefined;

  // Android's content-sized native sheet can add the navigation inset to its RN body.
  const detent = Platform.OS === "android" ? height / 2 - bottom : "50%";
  return (
    <NativeBottomSheet
      visible
      onDismiss={onDismiss}
      snapPoints={[detent]}
      maxDynamicHeightRatio={0.5}
      showDragIndicator={false}
      testID="podcast-shake-calibration-sheet"
    >
      <ScrollView
        accessibilityViewIsModal
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.header}>
          <Text accessibilityRole="header" style={styles.title}>
            {title}
          </Text>
          <StyledPressable
            accessibilityLabel={t("common:actions.close")}
            accessibilityRole="button"
            onPress={onDismiss}
            style={styles.close}
          >
            <X color={colors.text.secondary} size={20} />
          </StyledPressable>
        </View>

        <View style={styles.hero}>
          <Animated.View
            style={[styles.illustration, animation]}
            testID={detected ? "podcast-shake-detected" : undefined}
          >
            <ShakePhoneIllustration detected={detected} />
          </Animated.View>
          <Text style={styles.hint}>
            {sensorAvailable === false
              ? t("settings:podcast.shakeCalibration.unavailable")
              : t("settings:podcast.shakeCalibration.hint")}
          </Text>
        </View>

        <View style={styles.scale}>
          <Host matchContents={{ vertical: true }} style={styles.sliderHost}>
            <Slider
              value={strength}
              min={1}
              max={5}
              step={1}
              modifiers={sliderModifiers}
              testID="podcast-shake-strength-slider"
              onValueChange={(value) => {
                if (value === strength || !isPodcastClipShakeStrength(value))
                  return;
                clearTimeout(feedbackTimeout.current);
                setDetected(false);
                onStrengthChange(value);
              }}
            />
          </Host>
          <View style={styles.scaleLabels}>
            <View style={styles.gentleLabel}>
              <Text style={styles.scaleLabel}>
                {t("settings:podcast.shakeCalibration.gentle")}
              </Text>
            </View>
            <View style={styles.defaultLabel}>
              <Text style={[styles.scaleLabel, styles.defaultText]}>
                {t("settings:podcast.shakeCalibration.default")}
              </Text>
            </View>
            <View style={styles.firmLabel}>
              <Text style={styles.scaleLabel}>
                {t("settings:podcast.shakeCalibration.firm")}
              </Text>
            </View>
          </View>
        </View>
      </ScrollView>
    </NativeBottomSheet>
  );
}

function ShakePhoneIllustration({ detected }: { detected: boolean }) {
  const { colors } = useMobileTheme();
  const ink = detected ? colors.status.success : colors.text.primary;
  return (
    <Svg
      accessible={false}
      width={88}
      height={88}
      viewBox="0 0 96 96"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {!detected ? (
        <Path
          d="M23 19c-4 3-7 7-8 12M16 16c-5 5-9 11-10 17M72 19c4 3 7 7 8 12M79 16c5 5 9 11 10 17"
          fill="none"
          stroke={colors.text.muted}
          strokeWidth={2.5}
        />
      ) : null}
      <Rect
        x={30}
        y={10}
        width={35}
        height={60}
        rx={7}
        fill={colors.surface.card}
        stroke={ink}
        strokeWidth={3}
      />
      <Path d="M43 17h9" stroke={ink} strokeWidth={2.5} />
      <Path
        d={detected ? "m39 30 6 6 11-12" : "M38 30h5l3-5 4 10 3-5h4"}
        fill="none"
        stroke={ink}
        strokeWidth={2.5}
      />
      <Path
        d="M45 85v-7c-5-1-9-4-12-7L21 58a5 5 0 0 1 7-7l10 9V47a5 5 0 0 1 10 0v9l15-4a8 8 0 0 1 10 8v6c0 6-3 11-8 14v5zM56 54v7m8-9v7"
        fill={colors.surface.card}
        stroke={ink}
        strokeWidth={3}
      />
    </Svg>
  );
}

const calibrationStyles = createThemedStyles(({ colors }) => ({
  content: {
    flexGrow: 1,
    justifyContent: "space-between",
    paddingHorizontal: 24,
    paddingTop: 8,
    paddingBottom: 24,
    gap: 14,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  title: {
    flexShrink: 1,
    fontSize: 19,
    fontWeight: "700",
    color: colors.text.primary,
  },
  close: {
    minWidth: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  hero: {
    alignItems: "center",
    gap: 10,
  },
  illustration: {
    width: 112,
    height: 112,
    borderRadius: 56,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surface.subtle,
  },
  hint: {
    color: colors.text.secondary,
    fontSize: 14,
    textAlign: "center",
  },
  scale: {
    width: "100%",
    alignSelf: "center",
    maxWidth: 420,
  },
  sliderHost: {
    width: "100%",
    minHeight: 44,
    justifyContent: "center",
  },
  scaleLabels: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 6,
  },
  gentleLabel: { flex: 1, alignItems: "flex-start" },
  defaultLabel: { flex: 1, alignItems: "center" },
  firmLabel: { flex: 1, alignItems: "flex-end" },
  scaleLabel: { color: colors.text.secondary, fontSize: 12 },
  defaultText: { color: colors.text.primary, fontWeight: "600" },
}));
