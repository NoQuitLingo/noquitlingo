import { Image } from "expo-image";
import { useIsFocused } from "expo-router";
import { useEffect, useState } from "react";
import {
  AccessibilityInfo,
  AppState,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import Animated, { type CSSAnimationKeyframes } from "react-native-reanimated";

import { rgbaToken } from "../../styles/tokens";
import { createThemedStyles } from "../../theme/mobileTheme";
import { useThemedStyles } from "../../theme/mobileThemeContext";

// All eight website gallery screenshots, regrouped into three phone-width columns.
const columns = [
  [
    (): number => require("../../../assets/home-orbit/reader.webp"),
    (): number => require("../../../assets/home-orbit/books.webp"),
    (): number => require("../../../assets/home-orbit/podcasts.webp"),
  ],
  [
    (): number => require("../../../assets/home-orbit/podcast-listen.webp"),
    (): number => require("../../../assets/home-orbit/lookup.webp"),
  ],
  [
    (): number => require("../../../assets/home-orbit/listening.webp"),
    (): number => require("../../../assets/home-orbit/stats.webp"),
    (): number => require("../../../assets/home-orbit/podcast-ranking.webp"),
  ],
];
const gap = 7;

export function WelcomeArtwork({ paused }: { paused: boolean }) {
  const themedStyles = useThemedStyles(styles);
  const focused = useIsFocused();
  const { width } = useWindowDimensions();
  const tileWidth = Math.min(190, Math.ceil(width / columns.length));
  const tileHeight = Math.round((tileWidth * 1912) / 880);
  const step = tileHeight + gap;
  const [foreground, setForeground] = useState(
    AppState.currentState === "active",
  );
  const [reduced, setReduced] = useState(true);

  useEffect(() => {
    const state = AppState.addEventListener("change", (value) =>
      setForeground(value === "active"),
    );
    let pending = true;
    const motion = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      (value) => {
        pending = false;
        setReduced(value);
      },
    );
    void AccessibilityInfo.isReduceMotionEnabled().then(
      (value) => {
        if (pending) setReduced(value);
      },
      () => undefined,
    );
    return () => {
      pending = false;
      motion.remove();
      state.remove();
    };
  }, []);

  return (
    <View
      pointerEvents="none"
      importantForAccessibility="no-hide-descendants"
      style={[themedStyles.frame, { maxHeight: Math.min(420, step * 1.55) }]}
    >
      <View style={themedStyles.wall}>
        {columns.map((slides, column) => {
          const reverse = column % 2 === 1;
          // Center two copies and travel exactly one run, including its gaps.
          const halfRun = (slides.length * step) / 2;
          const drift: CSSAnimationKeyframes = {
            from: { transform: [{ translateY: halfRun }] },
            to: { transform: [{ translateY: -halfRun }] },
          };
          return (
            <Animated.View
              key={column}
              style={[
                themedStyles.strip,
                {
                  top: reverse ? 16 : -16,
                  transform: [{ translateY: halfRun }],
                  animationName: reduced ? undefined : drift,
                  animationDuration: slides.length * (reverse ? 10500 : 13000),
                  animationDirection: reverse ? "reverse" : "normal",
                  animationIterationCount: "infinite",
                  animationTimingFunction: "linear",
                  animationPlayState:
                    focused && foreground && !paused ? "running" : "paused",
                },
              ]}
            >
              {[...slides, ...slides].map((source, index) => (
                <Image
                  key={index}
                  accessible={false}
                  source={source()}
                  contentFit="contain"
                  cachePolicy="memory"
                  style={[
                    themedStyles.tile,
                    { width: tileWidth, height: tileHeight },
                  ]}
                />
              ))}
            </Animated.View>
          );
        })}
      </View>
      <View style={themedStyles.fade} />
    </View>
  );
}

const styles = createThemedStyles(({ colors, colorScheme }) => {
  const wash = (opacity: number) =>
    rgbaToken(colors.surface.canvasRgb, opacity);
  return {
    frame: {
      position: "absolute",
      top: 0,
      start: 0,
      end: 0,
      height: "38%",
      alignItems: "center",
      justifyContent: "center",
      overflow: "hidden",
      backgroundColor: colors.border.strong,
    },
    wall: {
      flexDirection: "row",
      alignItems: "center",
      gap,
      transform: [{ rotate: "-5deg" }],
    },
    strip: { gap },
    tile: {
      borderRadius: 7,
      backgroundColor: colors.surface.card,
      boxShadow: [
        {
          offsetX: 0,
          offsetY: 3,
          blurRadius: 6,
          color: rgbaToken(colors.overlay.scrimRgb, 0.15),
        },
      ],
    },
    fade: {
      ...StyleSheet.absoluteFill,
      experimental_backgroundImage: `linear-gradient(to bottom, ${wash(0.82)}, ${wash(colorScheme === "dark" ? 0.62 : 0.12)} 22%, ${wash(colorScheme === "dark" ? 0.66 : 0.22)} 41%, ${wash(0.86)} 65%, ${colors.surface.canvas} 88%)`,
    },
  };
});
