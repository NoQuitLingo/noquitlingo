import { useEffect, useMemo, useState } from "react";
import {
  AccessibilityInfo,
  AppState,
  I18nManager,
  Pressable,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import Animated, { type CSSAnimationKeyframes } from "react-native-reanimated";

const TITLE_SCROLL_DP_PER_SECOND = 28;
const TITLE_EDGE_PAUSE_MS = 900;

function titleScrollStyle(translateX: number) {
  const travelMs = (Math.abs(translateX) / TITLE_SCROLL_DP_PER_SECOND) * 1000;
  const animationDuration = travelMs + 2 * TITLE_EDGE_PAUSE_MS;
  const pausePercent = (100 * TITLE_EDGE_PAUSE_MS) / animationDuration;
  const start = { transform: [{ translateX: 0 }] };
  const end = { transform: [{ translateX }] };
  const animationName: CSSAnimationKeyframes = {
    "0%": start,
    [`${pausePercent}%`]: start,
    [`${100 - pausePercent}%`]: end,
    "100%": end,
  };

  return {
    animationName,
    animationDuration,
    animationDirection: "alternate",
    animationIterationCount: "infinite",
    animationTimingFunction: "linear",
  } as const;
}

export function OverflowMarquee({
  title,
  active,
  textStyle,
  style,
  testID,
  heading,
  expandOnPress = false,
}: {
  title: string;
  active: boolean;
  textStyle: StyleProp<TextStyle>;
  style?: StyleProp<ViewStyle>;
  testID: string;
  heading?: boolean;
  expandOnPress?: boolean;
}) {
  const [viewportWidth, setViewportWidth] = useState(0);
  const [titleWidth, setTitleWidth] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [foreground, setForeground] = useState(
    AppState.currentState === "active",
  );
  const [reducedMotion, setReducedMotion] = useState(true);

  useEffect(() => {
    let initialReadIsCurrent = true;
    const state = AppState.addEventListener("change", (value) =>
      setForeground(value === "active"),
    );
    const motion = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      (value) => {
        initialReadIsCurrent = false;
        setReducedMotion(value);
      },
    );
    void AccessibilityInfo.isReduceMotionEnabled().then(
      (value) => {
        if (initialReadIsCurrent) setReducedMotion(value);
      },
      () => {
        // Stay still if the preference cannot be read.
      },
    );
    return () => {
      initialReadIsCurrent = false;
      state.remove();
      motion.remove();
    };
  }, []);

  // Titles can use a different language from the app UI.
  const name = title.replace(/\s+/g, " ");
  const firstLetter = name.match(/\p{Letter}/u)?.[0];
  const rtl = firstLetter
    ? /[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(firstLetter)
    : I18nManager.isRTL;
  const overflow = titleWidth - viewportWidth;
  const overflows = viewportWidth > 0 && overflow > 0;
  const showFullTitle = overflows && expanded;
  const shouldScroll =
    active && foreground && overflows && !showFullTitle && !reducedMotion;
  const animation = useMemo(
    () =>
      shouldScroll ? titleScrollStyle(rtl ? overflow : -overflow) : undefined,
    [shouldScroll, overflow, rtl],
  );
  const viewport = {
    testID,
    onLayout: ({ nativeEvent }: LayoutChangeEvent) =>
      setViewportWidth(nativeEvent.layout.width),
    style: [styles.viewport, style, rtl ? styles.rtl : styles.ltr],
  };
  const contents = (
    <>
      <Text
        accessible={expandOnPress ? false : undefined}
        importantForAccessibility={expandOnPress ? "no" : undefined}
        accessibilityRole={heading ? "header" : undefined}
        numberOfLines={showFullTitle ? undefined : 1}
        style={[textStyle, animation && styles.hidden]}
      >
        {name}
      </Text>
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          styles.track,
          !animation && styles.hidden,
        ]}
      >
        <Animated.View
          onLayout={({ nativeEvent }) =>
            setTitleWidth(nativeEvent.layout.width)
          }
          style={[styles.singleLine, animation]}
          testID={`${testID}-track`}
        >
          <Text numberOfLines={1} style={textStyle}>
            {name}
          </Text>
        </Animated.View>
      </View>
    </>
  );

  if (!expandOnPress) {
    return (
      <View {...viewport} pointerEvents="none">
        {contents}
      </View>
    );
  }
  return (
    <Pressable
      {...viewport}
      accessible
      accessibilityLabel={name}
      accessibilityRole={overflows ? "button" : "text"}
      accessibilityState={overflows ? { expanded: showFullTitle } : undefined}
      onPress={overflows ? () => setExpanded((value) => !value) : undefined}
    >
      {contents}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  viewport: { minWidth: 0, justifyContent: "center", overflow: "hidden" },
  // Yoga measures a scroll-overflow row's children at their natural width.
  track: { flexDirection: "row", alignItems: "center", overflow: "scroll" },
  singleLine: { flexShrink: 0 },
  hidden: { opacity: 0 },
  ltr: { direction: "ltr" },
  rtl: { direction: "rtl" },
});
