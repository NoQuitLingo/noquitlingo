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
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";
import {
  CannonConfetti,
  type CannonConfettiMethods,
} from "react-native-fast-confetti";
import type { SourceShelfItem } from "@lumoralingo/api";
import {
  BOOK_FINALE_HOLD_MS,
  bookCloseDuration,
  bookFoldForPull,
} from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";
import { AnimatedBook } from "../../sources/components/AnimatedBook";
import {
  getBookCoverIdentity,
  getBookModeLayout,
} from "../../sources/components/bookModeLayout";
import { FinaleContext, type FinaleAction } from "./ReadingFinalePull";
import { playMobileHaptic } from "../../../lib/mobileHaptics";
import { useMobileTheme } from "../../../theme/mobileThemeContext";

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

/** The reader stays mounted. The stationary host owns its terminal pan while
 * only the page and Library artwork transform; particles never gate movement. */
export function ReadingFinale({
  enabled,
  item,
  imageAuthToken,
  children,
}: {
  enabled: boolean;
  item: SourceShelfItem | null | undefined;
  imageAuthToken: string | null;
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
    "reading" | "closing" | "celebrating" | "opening"
  >("reading");
  const [pan, registerPanGesture] = useState<ReturnType<
    typeof Gesture.Pan
  > | null>(null);
  const inactivePan = useMemo(() => Gesture.Pan().enabled(false), []);
  const startupReduced = useReducedMotion();
  const [reduced, setReduced] = useState(startupReduced);
  const cannon = useRef<CannonConfettiMethods>(null);
  const alive = useRef(true);
  const pullProgress = useSharedValue(0);
  const settling = useSharedValue(0);
  const mode = useSharedValue(0); // reading, closing, closed, opening
  const generation = useSharedValue(0);
  const reveal = useSharedValue(0);
  const available = enabled && Boolean(item);
  const fold = useDerivedValue(() =>
    !available
      ? 0
      : mode.value === 0
        ? reduced
          ? 0
          : bookFoldForPull(pullProgress.value * 76)
        : settling.value,
  );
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
  const lift = -Math.min(40, height * 0.06);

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
        "complete",
        () => alive.current && generation.value === id,
      );
      if (item) AccessibilityInfo.announceForAccessibility(item.title);
    },
    [generation, item, reduced],
  );
  const finish = useCallback(() => {
    "worklet";
    if (mode.value !== 0 || !available) return;
    settling.value = fold.value;
    mode.value = 1;
    const id = ++generation.value;
    scheduleOnRN(setPhase, "closing");
    settling.value = withTiming(
      1,
      {
        duration: reduced ? 120 : bookCloseDuration(settling.value),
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
  }, [available, didClose, fold, generation, mode, reduced, reveal, settling]);
  const didOpen = useCallback(
    (id: number) => {
      if (alive.current && generation.value === id) setPhase("reading");
    },
    [generation],
  );
  const dismiss = useCallback(() => {
    cannon.current?.reset();
    setPhase("opening");
    scheduleOnUI(() => {
      "worklet";
      const id = ++generation.value;
      mode.value = 3;
      pullProgress.value = 0;
      cancelAnimation(reveal);
      reveal.value = 0;
      settling.value = withTiming(
        0,
        {
          duration: reduced ? 120 : 300,
          easing: Easing.out(Easing.cubic),
          reduceMotion: ReduceMotion.Never,
        },
        (finished) => {
          if (!finished || generation.value !== id) return;
          mode.value = 0;
          scheduleOnRN(didOpen, id);
        },
      );
    });
  }, [didOpen, generation, mode, pullProgress, reduced, reveal, settling]);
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
      cancelAnimation(settling);
      cancelAnimation(pullProgress);
      cancelAnimation(reveal);
    };
  }, [generation, pullProgress, reveal, settling]);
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
  const bookMotion = useAnimatedStyle((): ViewStyle => ({
    transform: reduced
      ? []
      : [
          { translateY: lift * fold.value },
          { scaleX: interpolate(fold.value, [0, 1], [1, coverWidth / width]) },
          {
            scaleY: interpolate(fold.value, [0, 1], [1, coverHeight / height]),
          },
        ],
  }));
  const pageMotion = useAnimatedStyle((): ViewStyle => ({
    opacity: reduced
      ? 1 - fold.value
      : interpolate(fold.value, [0, 0.5, 0.95, 1], [1, 1, 0, 0]),
    transform: reduced
      ? []
      : [{ perspective: 1400 }, { rotateY: `${-78 * fold.value}deg` }],
  }));
  const coverMotion = useAnimatedStyle((): ViewStyle => ({
    opacity: reduced
      ? fold.value
      : interpolate(fold.value, [0, 0.12, 0.38, 1], [0, 0, 1, 1]),
    transform: reduced
      ? [{ translateY: lift }]
      : [
          { perspective: 1400 },
          {
            rotateY: `${interpolate(fold.value, [0, 0.15, 1], [-90, -90, 0], Extrapolation.CLAMP)}deg`,
          },
        ],
  }));
  const titleMotion = useAnimatedStyle(() => ({ opacity: reveal.value }));
  const reading = phase === "reading";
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
            style={[StyleSheet.absoluteFill, bookMotion]}
          >
            <Animated.View
              renderToHardwareTextureAndroid={available}
              pointerEvents={reading ? "auto" : "none"}
              accessibilityElementsHidden={!reading}
              importantForAccessibility={
                reading ? "auto" : "no-hide-descendants"
              }
              style={[
                StyleSheet.absoluteFill,
                styles.hinge,
                { backgroundColor: colors.surface.canvas },
                pageMotion,
              ]}
            >
              {children}
            </Animated.View>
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
                    transform: reduced
                      ? []
                      : [
                          { scaleX: width / coverWidth },
                          { scaleY: height / coverHeight },
                        ],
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
            accessibilityElementsHidden={phase !== "celebrating"}
            importantForAccessibility={
              phase === "celebrating" ? "auto" : "no-hide-descendants"
            }
            style={[
              styles.title,
              { top: height / 2 + lift + coverHeight / 2 + 24 },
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
  title: { position: "absolute", left: 24, right: 24, alignItems: "center" },
  titleText: { fontSize: 20, fontWeight: "700", textAlign: "center" },
});
