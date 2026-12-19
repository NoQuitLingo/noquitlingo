import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  AppState,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  Gesture,
  GestureDetector,
  Pressable,
} from "react-native-gesture-handler";
import Animated, {
  Easing,
  FadeIn,
  FadeInRight,
  ReduceMotion,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
  type CSSAnimationKeyframes,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { Mic, MicOff } from "lucide-react-native";
import { MiniPlayerEdgeView } from "../../../../modules/mini-player-edge";
import { getMiniPlayerReleaseTarget } from "../../../components/ui/miniPlayerDockGeometry";
import { rgbaToken } from "../../../styles/tokens";
import { createThemedStyles } from "../../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";

const reveal = FadeInRight.duration(210)
  .withInitialValues({ opacity: 0, transform: [{ translateX: 22 }] })
  .easing(Easing.bezier(0.23, 1, 0.32, 1))
  .reduceMotion(ReduceMotion.System);

// Move the glyph, not the hit target. Rest between small invitations to tap.
const hover: CSSAnimationKeyframes = {
  "0%": { transform: [{ translateY: 0 }] },
  "13%": { transform: [{ translateY: -3 }] },
  "30%": { transform: [{ translateY: 0 }] },
  "100%": { transform: [{ translateY: 0 }] },
};

export function useAssistantMotion() {
  const initial = useReducedMotion();
  const [reduced, setReduced] = useState(initial);
  const [foreground, setForeground] = useState(
    () => AppState.currentState === "active",
  );
  useEffect(() => {
    let current = true;
    const state = AppState.addEventListener("change", (value) =>
      setForeground(value === "active"),
    );
    const setting = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      (value) => {
        current = false;
        setReduced(value);
      },
    );
    void AccessibilityInfo.isReduceMotionEnabled().then(
      (value) => {
        if (current) setReduced(value);
      },
      () => {},
    );
    return () => {
      current = false;
      state.remove();
      setting.remove();
    };
  }, []);
  return foreground && !reduced;
}

/** Only the control recognises the horizontal pull, never the page behind it. */
export function AssistantDockGesture({
  children,
  folded,
  motion,
  onChange,
}: {
  children: ReactNode;
  folded: boolean;
  motion: boolean;
  onChange: () => void;
}) {
  const offset = useSharedValue(0);
  const slide = useAnimatedStyle(() => ({
    transform: [{ translateX: offset.value }],
  }));
  const pan = Gesture.Pan()
    .maxPointers(1)
    .activeOffsetX([-8, 8])
    .failOffsetY([-12, 12])
    .onUpdate(({ translationX }) => {
      if (motion)
        offset.value = folded
          ? Math.max(-52, Math.min(0, translationX))
          : Math.min(72, Math.max(0, translationX));
    })
    .onEnd(({ translationX, velocityX }, success) => {
      const from = folded ? 1 : 0;
      if (
        success &&
        getMiniPlayerReleaseTarget(from, translationX, velocityX, 120) !== from
      ) {
        scheduleOnRN(onChange);
      }
    })
    .onFinalize(() => {
      offset.value = motion ? withTiming(0, { duration: 155 }) : 0;
    });
  return (
    <GestureDetector gesture={pan}>
      <Animated.View collapsable={false} style={[layout.frame, slide]}>
        {children}
      </Animated.View>
    </GestureDetector>
  );
}

const layout = StyleSheet.create({
  frame: { maxWidth: "100%" },
  shrink: { flexShrink: 1 },
  icon: {
    width: 26,
    height: 26,
    alignItems: "center",
    justifyContent: "center",
  },
  target: {
    alignItems: "center",
    justifyContent: "center",
    width: 48,
    minHeight: 48,
  },
  edge: {
    borderTopRightRadius: 0,
    borderBottomRightRadius: 0,
    borderRightWidth: 0,
  },
  pressed: { transform: [{ scale: 0.96 }] },
});
const floatingStyles = createThemedStyles(({ colors }) => ({
  raised: {
    borderCurve: "continuous",
    boxShadow: `0px 4px 14px ${rgbaToken(colors.overlay.scrimRgb, 0.2)}`,
  },
  dock: {
    backgroundColor: colors.surface.raised,
    borderColor: colors.border.strong,
    borderWidth: 1,
    borderRadius: 16,
    paddingVertical: 3,
  },
  resume: { borderColor: colors.action.secondaryBorder },
  dot: {
    position: "absolute",
    top: 7,
    right: 7,
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.status.success,
  },
  primary: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    minHeight: 56,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 32,
    backgroundColor: colors.action.primaryBg,
  },
  primaryPressed: { backgroundColor: colors.action.primaryBgPressed },
  label: { color: colors.action.primaryFg, fontWeight: "600", fontSize: 14 },
}));

const micOnFade = FadeIn.duration(160).reduceMotion(ReduceMotion.System);

export function AssistantMicDot({ motion }: { motion: boolean }) {
  const styles = useThemedStyles(floatingStyles);
  return (
    <Animated.View
      pointerEvents="none"
      entering={motion ? micOnFade : undefined}
      style={styles.dot}
    />
  );
}

export function AssistantFloatingAction({
  mode,
  label,
  accessibilityHint,
  motion,
  atEdge,
  loading,
  micOn,
  onPress,
  minimizeLabel,
  onDismiss,
  onFold,
}: {
  mode: "shortcut" | "trigger" | "resume";
  label: string;
  accessibilityHint?: string;
  motion: boolean;
  atEdge: boolean;
  loading: boolean;
  micOn: boolean;
  onPress: () => void;
  minimizeLabel: string;
  onDismiss: () => void;
  onFold: () => void;
}) {
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(floatingStyles);
  const trigger = mode === "trigger";
  const resuming = mode === "resume";
  const button = useRef<View>(null);
  const sentFocus = useRef(false);
  useEffect(() => {
    if (!trigger || loading || sentFocus.current || !button.current) return;
    sentFocus.current = true;
    AccessibilityInfo.sendAccessibilityEvent?.(button.current, "focus");
  }, [loading, trigger]);
  const Icon = resuming && !micOn ? MicOff : Mic;
  const color = trigger
    ? colors.action.primaryFg
    : resuming && !micOn && !loading
      ? colors.text.muted
      : colors.text.primary;
  return (
    <AssistantDockGesture
      folded={!trigger}
      motion={motion}
      onChange={trigger ? onFold : onPress}
    >
      <Animated.View
        entering={motion && mode !== "shortcut" ? reveal : undefined}
        style={
          !trigger && [
            styles.raised,
            styles.dock,
            atEdge && layout.edge,
            resuming && styles.resume,
          ]
        }
      >
        {!trigger && atEdge && MiniPlayerEdgeView && (
          <View
            collapsable={false}
            pointerEvents="none"
            importantForAccessibility="no-hide-descendants"
            style={StyleSheet.absoluteFill}
          >
            <MiniPlayerEdgeView active style={StyleSheet.absoluteFill} />
          </View>
        )}
        <Pressable
          ref={button}
          cancelable
          disabled={loading && trigger}
          accessibilityLabel={label}
          accessibilityHint={accessibilityHint}
          accessibilityRole="button"
          accessibilityState={{
            disabled: loading && trigger,
            busy: loading,
            expanded: trigger,
          }}
          accessibilityActions={
            trigger ? [{ name: "longpress", label: minimizeLabel }] : undefined
          }
          onAccessibilityAction={({ nativeEvent }) => {
            if (trigger && nativeEvent.actionName === "longpress") onFold();
          }}
          onAccessibilityEscape={trigger ? onDismiss : undefined}
          testID={resuming ? "live-assistant-resume" : "live-assistant-trigger"}
          onLongPress={trigger ? onFold : undefined}
          onPress={onPress}
          style={layout.shrink}
        >
          {({ pressed }) => (
            <Animated.View
              style={[
                trigger && styles.raised,
                trigger ? styles.primary : layout.target,
                pressed && trigger && styles.primaryPressed,
                motion && {
                  transitionProperty: "transform",
                  transitionDuration: 120,
                },
                motion && pressed && layout.pressed,
              ]}
            >
              {resuming && loading ? (
                <ActivityIndicator color={color} size="small" />
              ) : (
                <Animated.View
                  style={[
                    layout.icon,
                    motion &&
                      !resuming && {
                        animationName: hover,
                        animationDelay: 500,
                        animationDuration: 4800,
                        animationTimingFunction: "ease-in-out",
                        animationIterationCount: "infinite",
                        animationPlayState: pressed ? "paused" : "running",
                      },
                  ]}
                >
                  <Icon size={20} color={color} accessible={false} />
                </Animated.View>
              )}
              {trigger && (
                <Text style={[layout.shrink, styles.label]}>{label}</Text>
              )}
            </Animated.View>
          )}
        </Pressable>
      </Animated.View>
    </AssistantDockGesture>
  );
}
