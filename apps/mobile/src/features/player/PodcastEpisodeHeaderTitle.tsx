import { memo, useEffect, useState } from "react";
import {
  AccessibilityInfo,
  I18nManager,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Animated, {
  useReducedMotion,
  type CSSAnimationKeyframes,
} from "react-native-reanimated";

import { createThemedStyles } from "../../theme/mobileTheme";
import { useThemedStyles } from "../../theme/mobileThemeContext";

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

export const PodcastEpisodeHeaderTitle = memo(
  function PodcastEpisodeHeaderTitle({
    title,
    active,
  }: {
    title: string;
    active: boolean;
  }) {
    const [viewportWidth, setViewportWidth] = useState(0);
    const [titleWidth, setTitleWidth] = useState(0);
    const [expanded, setExpanded] = useState(false);
    const initialReducedMotion = useReducedMotion();
    const [reducedMotion, setReducedMotion] = useState(initialReducedMotion);
    const { title: titleStyle } = useThemedStyles(themedStyles);

    useEffect(() => {
      let initialReadIsCurrent = true;
      const subscription = AccessibilityInfo.addEventListener(
        "reduceMotionChanged",
        (value) => {
          initialReadIsCurrent = false;
          setReducedMotion(value);
        },
      );
      void AccessibilityInfo.isReduceMotionEnabled().then((value) => {
        if (initialReadIsCurrent) setReducedMotion(value);
      });
      return () => {
        initialReadIsCurrent = false;
        subscription.remove();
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
    const animation =
      active && overflows && !showFullTitle && !reducedMotion
        ? titleScrollStyle(rtl ? overflow : -overflow)
        : undefined;

    return (
      <Pressable
        accessible
        accessibilityLabel={name}
        accessibilityRole={overflows ? "button" : "text"}
        accessibilityState={overflows ? { expanded: showFullTitle } : undefined}
        onPress={overflows ? () => setExpanded((value) => !value) : undefined}
        onLayout={({ nativeEvent }) =>
          setViewportWidth(nativeEvent.layout.width)
        }
        style={[styles.slot, { direction: rtl ? "rtl" : "ltr" }]}
      >
        <Text
          accessible={false}
          importantForAccessibility="no"
          numberOfLines={showFullTitle ? undefined : 1}
          style={[titleStyle, animation && styles.hidden]}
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
            testID="podcast-header-title-track"
          >
            <Text numberOfLines={1} style={titleStyle}>
              {name}
            </Text>
          </Animated.View>
        </View>
      </Pressable>
    );
  },
);

const styles = StyleSheet.create({
  slot: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    justifyContent: "center",
    overflow: "hidden",
  },
  // Yoga measures a scroll-overflow row's children at their natural width.
  track: { flexDirection: "row", alignItems: "center", overflow: "scroll" },
  singleLine: { flexShrink: 0 },
  hidden: { opacity: 0 },
});

const themedStyles = createThemedStyles(({ colors }) => ({
  title: {
    color: colors.text.primary,
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "700",
    writingDirection: "auto",
  },
}));
