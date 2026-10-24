import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AccessibilityInfo,
  AppState,
  BackHandler,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type ViewStyle,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Svg, { Path } from "react-native-svg";
import Animated, {
  cancelAnimation,
  Easing,
  Extrapolation,
  interpolate,
  ReduceMotion,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import {
  CannonConfetti,
  type CannonConfettiMethods,
} from "react-native-fast-confetti";
import type { SourceShelfItem } from "@lumoralingo/api";
import { BOOK_FINALE_HOLD_MS, bookCloseDuration } from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";
import { AnimatedBook } from "../../sources/components/AnimatedBook";
import {
  getBookCoverIdentity,
  getBookModeLayout,
} from "../../sources/components/bookModeLayout";
import { FinaleContext, type FinaleAction } from "./ReadingFinalePull";
import { playMobileHaptic } from "../../../lib/mobileHaptics";
import { useMobileTheme } from "../../../theme/mobileThemeContext";
import { rgbaToken } from "../../../styles/tokens";

const FinaleBurst = React.memo(function FinaleBurst({
  width,
  height,
  burstRef,
}: {
  width: number;
  height: number;
  burstRef: React.RefObject<CannonConfettiMethods | null>;
}) {
  const { colors } = useMobileTheme();
  const palette = useMemo(
    () => [
      colors.status.success,
      colors.status.warning,
      colors.status.info,
      colors.action.primaryBg,
    ],
    [colors],
  );
  return (
    <CannonConfetti
      ref={burstRef}
      autoplay={false}
      autoStartDelay={0}
      sprayDuration={0}
      initialScale={0}
      fadeOutOnEnd
      gravity={1.5}
      drag={0.8}
      colors={palette}
      containerStyle={{ width, height }}
      reduceMotion={{ mode: "system", factor: 1 }}
    >
      <CannonConfetti.Origin position="bottom-left" count={30}>
        <CannonConfetti.Flake width={8} height={14} />
      </CannonConfetti.Origin>
      <CannonConfetti.Origin position="bottom-right" count={30}>
        <CannonConfetti.Flake width={8} height={14} />
      </CannonConfetti.Origin>
    </CannonConfetti>
  );
});

/** The continuation circle owns the pull. Only a committed action starts
 * the cover animation; dismissal exits the reader through its route owner. */
export function ReadingFinale({
  enabled,
  item,
  imageAuthToken,
  onExit,
  children,
}: {
  enabled: boolean;
  item: SourceShelfItem | null | undefined;
  imageAuthToken: string | null;
  onExit: () => void;
  children: React.ReactNode;
}) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const dimensions = useWindowDimensions();
  const [size, setSize] = useState({
    width: dimensions.width,
    height: dimensions.height,
  });
  const [phase, setPhase] = useState<
    "reading" | "closing" | "celebrating" | "exiting"
  >("reading");
  const [pan, registerPanGesture] = useState<ReturnType<
    typeof Gesture.Pan
  > | null>(null);
  const inactivePan = useMemo(() => Gesture.Pan().enabled(false), []);
  const startupReduced = useReducedMotion();
  const [reduced, setReduced] = useState(startupReduced);
  const cannon = useRef<CannonConfettiMethods>(null);
  const alive = useRef(true);
  const exiting = useRef(false);
  const pullProgress = useSharedValue(0);
  // Pull progress belongs only to the footer. Once committed, retain the
  // fold even if navigation withdraws the reader's book eligibility.
  const fold = useSharedValue(0);
  const mode = useSharedValue(0); // reading, closing, closed, exiting
  const generation = useSharedValue(0);
  const reveal = useSharedValue(0);
  const available = enabled && Boolean(item);
  const depth = useDerivedValue(() =>
    interpolate(fold.value, [0.65, 1], [0, 1], Extrapolation.CLAMP),
  );
  const width = Math.max(1, size.width);
  const height = Math.max(1, size.height);
  const coverWidth = getBookModeLayout({
    width,
    height,
    fontScale: dimensions.fontScale,
  }).bookWidth;
  const coverHeight = coverWidth * 1.5;
  const centerY = height * 0.6;
  const waveHeight = Math.min(width * 0.12, 48);

  useEffect(() => {
    let current = true;
    let eventReceived = false;
    const listener = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      (value) => {
        eventReceived = true;
        if (current) setReduced(value);
      },
    );
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => {
      if (current && !eventReceived) setReduced(value);
    });
    return () => {
      current = false;
      listener.remove();
    };
  }, []);
  useEffect(() => {
    if (reduced) cannon.current?.reset();
  }, [reduced]);

  const didClose = useCallback(
    (id: number) => {
      if (!alive.current || generation.value !== id) return;
      setPhase("celebrating");
      if (!reduced) cannon.current?.restart();
      playMobileHaptic(
        "celebrate",
        () => alive.current && generation.value === id,
      );
      if (item) AccessibilityInfo.announceForAccessibility(item.title);
    },
    [generation, item, reduced],
  );
  const finish = useCallback(() => {
    "worklet";
    if (mode.value !== 0 || !available) return;
    mode.value = 1;
    const id = ++generation.value;
    scheduleOnRN(setPhase, "closing");
    fold.value = withTiming(
      1,
      {
        duration: reduced ? 120 : bookCloseDuration(fold.value),
        easing: Easing.out(Easing.cubic),
        reduceMotion: ReduceMotion.Never,
      },
      (finished) => {
        if (!finished || generation.value !== id) return;
        mode.value = 2;
        reveal.value = withTiming(1, { duration: reduced ? 0 : 180 });
        scheduleOnRN(didClose, id);
      },
    );
  }, [available, didClose, fold, generation, mode, reduced, reveal]);
  const dismiss = useCallback(() => {
    if (!alive.current || exiting.current) return;
    exiting.current = true;
    generation.value += 1;
    mode.value = 3;
    cancelAnimation(fold);
    cancelAnimation(reveal);
    cannon.current?.reset();
    setPhase("exiting");
    // Leave the cover in place until the route owner retires the reader.
    // Never reverse the fold and briefly expose the completed chapter.
    onExit();
  }, [fold, generation, mode, onExit, reveal]);
  useEffect(() => {
    if (phase !== "celebrating") return;
    const timer = setTimeout(dismiss, BOOK_FINALE_HOLD_MS);
    return () => clearTimeout(timer);
  }, [dismiss, phase]);
  useEffect(() => {
    if (phase === "reading") return;
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      dismiss();
      return true;
    });
    const app = AppState.addEventListener("change", (state) => {
      if (state !== "active") dismiss();
    });
    return () => {
      back.remove();
      app.remove();
    };
  }, [dismiss, phase]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      generation.value += 1;
      cancelAnimation(fold);
      cancelAnimation(pullProgress);
      cancelAnimation(reveal);
    };
  }, [fold, generation, pullProgress, reveal]);
  const action = useMemo<FinaleAction | null>(
    () =>
      available
        ? {
            pullProgress,
            active: phase !== "reading",
            finish,
            registerPanGesture,
          }
        : null,
    [available, finish, phase, pullProgress],
  );
  // A portrait-sized cover owns one uniform scale, independently of the
  // reader. Stretching both to a full-screen rectangle squashes the artwork.
  const bookMotion = useAnimatedStyle((): ViewStyle => ({
    transform: reduced
      ? [{ translateY: height * 0.1 }]
      : [
          { translateY: height * 0.1 * fold.value },
          { scale: interpolate(fold.value, [0, 1], [height / coverHeight, 1]) },
        ],
  }));
  const pageMotion = useAnimatedStyle((): ViewStyle => ({
    // Retain reading position without showing the chapter behind the sheet.
    opacity: reduced
      ? 1 - fold.value
      : interpolate(
          fold.value,
          [0, 0.2, 0.55, 1],
          [1, 1, 0, 0],
          Extrapolation.CLAMP,
        ),
    transform:
      reduced || fold.value >= 0.65
        ? []
        : [{ perspective: 1400 }, { rotateY: `${-78 * fold.value}deg` }],
  }));
  const backdropMotion = useAnimatedStyle(() => ({ opacity: fold.value }));
  const sheetMotion = useAnimatedStyle(() => {
    const progress = interpolate(
      fold.value,
      [0.5, 1],
      [0, 1],
      Extrapolation.CLAMP,
    );
    return {
      opacity: reduced ? fold.value : progress,
      transform: reduced
        ? []
        : [{ translateY: (height - centerY) * (1 - progress) }],
    };
  });
  const coverMotion = useAnimatedStyle((): ViewStyle => ({
    opacity: reduced
      ? fold.value
      : interpolate(fold.value, [0, 0.12, 0.38, 1], [0, 0, 1, 1]),
    transform: reduced
      ? []
      : [
          { perspective: 1400 },
          {
            rotateY: `${interpolate(fold.value, [0, 0.15, 1], [-90, -90, 0], Extrapolation.CLAMP)}deg`,
          },
        ],
  }));
  const titleMotion = useAnimatedStyle(() => ({ opacity: reveal.value }));
  const reading = phase === "reading";
  const titleVisible = phase === "celebrating" || phase === "exiting";
  const artworkReady = useCallback(() => {}, []);
  return (
    <FinaleContext.Provider value={action}>
      <GestureDetector gesture={pan ?? inactivePan}>
        <View
          style={[styles.stage, { backgroundColor: colors.surface.canvas }]}
          testID="reading-finale-stage"
          onLayout={({ nativeEvent: { layout } }) =>
            setSize((old) =>
              old.width === layout.width && old.height === layout.height
                ? old
                : { width: layout.width, height: layout.height },
            )
          }
        >
          <Animated.View
            testID="reading-finale-reader"
            renderToHardwareTextureAndroid={available}
            pointerEvents={reading ? "auto" : "none"}
            accessibilityElementsHidden={!reading}
            importantForAccessibility={reading ? "auto" : "no-hide-descendants"}
            style={[
              StyleSheet.absoluteFill,
              styles.hinge,
              { backgroundColor: colors.surface.canvas },
              pageMotion,
            ]}
          >
            {children}
          </Animated.View>
          <Animated.View
            testID="reading-finale-backdrop"
            pointerEvents="none"
            style={[
              StyleSheet.absoluteFill,
              { backgroundColor: rgbaToken(colors.overlay.scrimRgb, 0.48) },
              backdropMotion,
            ]}
          />
          <Animated.View
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            testID="reading-finale-sheet"
            style={[styles.sheet, { top: centerY }, sheetMotion]}
          >
            <Svg
              width="100%"
              height={waveHeight}
              viewBox="0 0 100 32"
              preserveAspectRatio="none"
            >
              <Path
                d="M 0 0 Q 50 24 100 0 L 100 32 L 0 32 Z"
                fill={colors.surface.card}
              />
            </Svg>
            <View
              style={[
                StyleSheet.absoluteFill,
                {
                  top: waveHeight - StyleSheet.hairlineWidth,
                  backgroundColor: colors.surface.card,
                },
              ]}
            />
          </Animated.View>
          {!reading && (
            <Pressable
              testID="reading-finale-dismiss"
              accessibilityRole="button"
              accessibilityLabel={t("reading:finale.dismiss")}
              onPress={dismiss}
              style={StyleSheet.absoluteFill}
            />
          )}
          <Animated.View
            pointerEvents="box-none"
            style={[
              styles.book,
              {
                width: coverWidth,
                height: coverHeight,
                left: (width - coverWidth) / 2,
                top: (height - coverHeight) / 2,
              },
              bookMotion,
            ]}
          >
            {available && item && (
              <Animated.View
                pointerEvents={reading ? "none" : "box-none"}
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                style={[
                  StyleSheet.absoluteFill,
                  styles.coverFace,
                  styles.hinge,
                  coverMotion,
                ]}
              >
                <View
                  onStartShouldSetResponder={() => !reading}
                  style={{
                    width: coverWidth,
                    height: coverHeight,
                  }}
                >
                  <AnimatedBook
                    key={getBookCoverIdentity(item, "reading")}
                    item={item}
                    activeSourceType="reading"
                    imageAuthToken={imageAuthToken}
                    width={coverWidth}
                    depth={depth}
                    reducedMotion={reduced}
                    interactionEnabled={false}
                    onArtworkReady={artworkReady}
                  />
                </View>
              </Animated.View>
            )}
          </Animated.View>
          {available && (
            <View
              pointerEvents="none"
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={StyleSheet.absoluteFill}
            >
              <FinaleBurst burstRef={cannon} width={width} height={height} />
            </View>
          )}
          <Animated.View
            pointerEvents="none"
            accessibilityElementsHidden={!titleVisible}
            importantForAccessibility={
              titleVisible ? "auto" : "no-hide-descendants"
            }
            style={[
              styles.title,
              { top: centerY + coverHeight / 2 + 24 },
              titleMotion,
            ]}
          >
            <Text
              testID="reading-finale-title"
              accessibilityRole="header"
              numberOfLines={3}
              style={[styles.titleText, { color: colors.text.primary }]}
            >
              {item?.title}
            </Text>
          </Animated.View>
        </View>
      </GestureDetector>
    </FinaleContext.Provider>
  );
}
const styles = StyleSheet.create({
  stage: { flex: 1, overflow: "hidden" },
  hinge: { transformOrigin: "left center" },
  coverFace: { alignItems: "center", justifyContent: "center" },
  book: { position: "absolute" },
  sheet: { position: "absolute", left: 0, right: 0, bottom: 0 },
  title: { position: "absolute", left: 24, right: 24, alignItems: "center" },
  titleText: { fontSize: 20, fontWeight: "700", textAlign: "center" },
});
