import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AccessibilityInfo,
  BackHandler,
  Platform,
  Pressable,
  StyleSheet,
  Switch,
  Text,
  View,
  type ViewStyle,
} from "react-native";
import {
  Gesture,
  GestureDetector,
  GestureHandlerRootView,
} from "react-native-gesture-handler";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import Animated, {
  cancelAnimation,
  Easing,
  Extrapolation,
  interpolate,
  ReduceMotion,
  useAnimatedReaction,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";
import {
  CannonConfetti,
  type CannonConfettiMethods,
} from "react-native-fast-confetti";
import {
  BOOK_COPY,
  BOOK_TITLE,
  closeDuration,
  foldForPull,
  PALETTE,
  PULL_DEAD_ZONE,
  PULL_THRESHOLD,
} from "./motion";

const serif = Platform.OS === "ios" ? "Georgia" : "serif";

// Keep atlas/particle configuration stable while the gesture updates React labels.
const NativeBurst = React.memo(function NativeBurst({
  width,
  height,
  burstRef,
}: {
  width: number;
  height: number;
  burstRef: React.RefObject<CannonConfettiMethods | null>;
}) {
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
      colors={PALETTE.confetti}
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

function Finale() {
  const startupReduced = useReducedMotion();
  const [systemReduced, setSystemReduced] = useState(startupReduced);
  const [forceReduced, setForceReduced] = useState(false);
  const reduced = systemReduced || forceReduced;
  const [size, setSize] = useState({ width: 1, height: 1 });
  const [phase, setPhase] = useState<
    "reading" | "closing" | "celebrating" | "opening"
  >("reading");
  const [ready, setReady] = useState(false);
  const cannon = useRef<CannonConfettiMethods>(null);
  const alive = useRef(true);
  const fold = useSharedValue(0);
  const state = useSharedValue(0); // 0 reading, 1 closing, 2 closed, 3 opening
  const generation = useSharedValue(0);
  const pullReady = useSharedValue(false);
  const reveal = useSharedValue(0);
  const coverWidth = Math.min(190, size.width * 0.5, size.height * 0.25);
  const coverHeight = coverWidth * 1.5;
  const lift = -size.height * 0.07;

  useEffect(() => {
    let current = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => {
      if (current) setSystemReduced(value);
    });
    const listener = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      setSystemReduced,
    );
    return () => {
      current = false;
      listener.remove();
    };
  }, []);
  useEffect(() => {
    if (reduced) cannon.current?.reset();
  }, [reduced]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      generation.value += 1;
      cancelAnimation(fold);
      cancelAnimation(reveal);
    };
  }, [fold, generation, reveal]);
  useAnimatedReaction(
    () => pullReady.value,
    (next, previous) => {
      if (next !== previous) scheduleOnRN(setReady, next);
    },
  );

  const didClose = useCallback(
    (id: number) => {
      if (!alive.current || generation.value !== id) return;
      setPhase("celebrating");
      if (!reduced) cannon.current?.restart();
      AccessibilityInfo.announceForAccessibility(
        "You did it! One book further.",
      );
    },
    [generation, reduced],
  );
  const didOpen = useCallback(
    (id: number) => {
      if (alive.current && generation.value === id) setPhase("reading");
    },
    [generation],
  );
  const closing = useCallback(() => {
    "worklet";
    if (state.value !== 0) return;
    state.value = 1;
    const id = ++generation.value;
    scheduleOnRN(setPhase, "closing");
    fold.value = withTiming(
      1,
      {
        duration: reduced ? 120 : closeDuration(fold.value),
        easing: Easing.out(Easing.cubic),
        reduceMotion: ReduceMotion.Never,
      },
      (finished) => {
        if (!finished || id !== generation.value) return;
        state.value = 2;
        reveal.value = withTiming(1, { duration: reduced ? 0 : 180 });
        scheduleOnRN(didClose, id);
      },
    );
  }, [didClose, fold, generation, reduced, reveal, state]);
  const reopen = useCallback(() => {
    cannon.current?.reset();
    setPhase("opening");
    scheduleOnUI(() => {
      "worklet";
      const id = ++generation.value;
      state.value = 3;
      pullReady.value = false;
      cancelAnimation(reveal);
      reveal.value = 0;
      fold.value = withTiming(
        0,
        {
          duration: reduced ? 120 : 360,
          easing: Easing.out(Easing.cubic),
          reduceMotion: ReduceMotion.Never,
        },
        (finished) => {
          if (!finished || id !== generation.value) return;
          state.value = 0;
          scheduleOnRN(didOpen, id);
        },
      );
    });
  }, [didOpen, fold, generation, pullReady, reduced, reveal, state]);
  useEffect(() => {
    if (phase === "reading") return;
    const listener = BackHandler.addEventListener("hardwareBackPress", () => {
      reopen();
      return true;
    });
    return () => listener.remove();
  }, [phase, reopen]);

  const pan = useMemo(
    () =>
      Gesture.Pan()
        .enabled(phase === "reading")
        .activeOffsetY([-6, 6])
        .failOffsetX([-35, 35])
        .onBegin(() => {
          if (state.value === 0) cancelAnimation(fold);
        })
        .onUpdate((event) => {
          if (state.value !== 0) return;
          const distance = Math.max(0, -event.translationY - PULL_DEAD_ZONE);
          pullReady.value = distance >= PULL_THRESHOLD;
          fold.value = reduced ? 0 : foldForPull(distance);
        })
        .onEnd((_event, success) => {
          if (state.value !== 0) return;
          if (success && pullReady.value) closing();
        })
        .onFinalize(() => {
          pullReady.value = false;
          if (state.value === 0)
            fold.value = withTiming(0, { duration: reduced ? 0 : 180 });
        }),
    [closing, fold, phase, pullReady, reduced, state],
  );

  const bookMotion = useAnimatedStyle((): ViewStyle => ({
    transform: reduced
      ? []
      : [
          { translateY: lift * fold.value },
          {
            scaleX: interpolate(
              fold.value,
              [0, 1],
              [1, coverWidth / size.width],
            ),
          },
          {
            scaleY: interpolate(
              fold.value,
              [0, 1],
              [1, coverHeight / size.height],
            ),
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
  const celebrationMotion = useAnimatedStyle(() => ({
    opacity: reveal.value,
    transform: [{ translateY: reduced ? 0 : (1 - reveal.value) * 12 }],
  }));
  const isReading = phase === "reading";
  return (
    <SafeAreaView style={styles.screen}>
      <View style={styles.toolbar}>
        <View>
          <Text style={styles.kicker}>MOTION STUDY 01</Text>
          <Text style={styles.labTitle}>Book Finale Lab</Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Reset demo"
          onPress={reopen}
          style={styles.reset}
        >
          <Text style={styles.resetText}>Reset</Text>
        </Pressable>
      </View>
      <GestureDetector gesture={pan}>
        <View
          style={styles.stage}
          testID="finale-stage"
          onLayout={({ nativeEvent: { layout } }) =>
            setSize((old) =>
              old.width === layout.width && old.height === layout.height
                ? old
                : { width: layout.width, height: layout.height },
            )
          }
        >
          <Animated.View style={[StyleSheet.absoluteFill, bookMotion]}>
            <Animated.View
              renderToHardwareTextureAndroid
              style={[
                StyleSheet.absoluteFill,
                styles.page,
                styles.hinge,
                pageMotion,
              ]}
              pointerEvents={isReading ? "auto" : "none"}
              accessibilityElementsHidden={!isReading}
              importantForAccessibility={
                isReading ? "auto" : "no-hide-descendants"
              }
            >
              <Text style={styles.chapter}>THE LAST PAGE</Text>
              <Text style={styles.pageTitle}>A little further.</Text>
              <Text style={styles.prose}>{BOOK_COPY}</Text>
              <View style={styles.pullPrompt}>
                <Text style={styles.arrow}>↑</Text>
                <Text style={styles.prompt}>
                  {ready ? "Release to celebrate" : "Pull up to close the book"}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Play without pulling"
                  onPress={() => scheduleOnUI(closing)}
                  style={styles.play}
                >
                  <Text style={styles.muted}>or tap to play</Text>
                </Pressable>
              </View>
            </Animated.View>
            <Animated.View
              renderToHardwareTextureAndroid
              pointerEvents="none"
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
                style={[
                  styles.cover,
                  {
                    width: coverWidth,
                    height: coverHeight,
                    transform: reduced
                      ? []
                      : [
                          { scaleX: size.width / coverWidth },
                          { scaleY: size.height / coverHeight },
                        ],
                  },
                ]}
              >
                <View style={styles.spine} />
                <Text style={styles.coverLabel}>A LITTLE EVERY DAY</Text>
                <Text style={styles.coverTitle}>{BOOK_TITLE}</Text>
                <View style={styles.coverOrnament}>
                  <Text style={styles.coverStar}>✦</Text>
                </View>
                <Text style={styles.coverBottom}>LUMORA · MOTION STUDY</Text>
              </View>
            </Animated.View>
          </Animated.View>
          {size.width > 1 && (
            <View
              pointerEvents="none"
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={StyleSheet.absoluteFill}
            >
              <NativeBurst
                burstRef={cannon}
                width={size.width}
                height={size.height}
              />
            </View>
          )}
          <Animated.View
            style={[
              styles.celebration,
              { top: size.height / 2 + lift + coverHeight / 2 + 18 },
              celebrationMotion,
            ]}
            pointerEvents={phase === "celebrating" ? "auto" : "none"}
            accessibilityElementsHidden={phase !== "celebrating"}
            importantForAccessibility={
              phase === "celebrating" ? "auto" : "no-hide-descendants"
            }
          >
            <Text accessibilityRole="header" style={styles.cheer}>
              You did it!
            </Text>
            <Text style={styles.subtitle}>
              One book further. Keep that feeling.
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Open book again"
              testID="finale-replay"
              onPress={reopen}
              style={styles.replay}
            >
              <Text style={styles.replayText}>Open book again</Text>
            </Pressable>
          </Animated.View>
        </View>
      </GestureDetector>
      <View style={styles.footer}>
        <View>
          <Text style={styles.footerTitle}>Reduced motion</Text>
          <Text style={styles.footnote}>Standalone · Fast Confetti / Skia</Text>
        </View>
        <Switch
          accessibilityLabel="Reduced motion"
          value={reduced}
          disabled={systemReduced}
          onValueChange={(next) => {
            reopen();
            setForceReduced(next);
          }}
          trackColor={{ true: PALETTE.cover }}
        />
      </View>
    </SafeAreaView>
  );
}
export default function NativeDemo() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <Finale />
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: PALETTE.backdrop },
  toolbar: {
    height: 68,
    paddingHorizontal: 22,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  kicker: {
    color: PALETTE.muted,
    fontSize: 9,
    fontWeight: "700",
    letterSpacing: 2,
  },
  labTitle: {
    color: PALETTE.ink,
    fontSize: 17,
    fontWeight: "600",
    marginTop: 4,
  },
  reset: {
    minWidth: 48,
    minHeight: 44,
    justifyContent: "center",
    alignItems: "center",
  },
  resetText: { color: PALETTE.cover, fontSize: 14, fontWeight: "600" },
  stage: { flex: 1, overflow: "hidden" },
  page: {
    backgroundColor: PALETTE.paper,
    paddingHorizontal: 30,
    paddingTop: 34,
  },
  hinge: { transformOrigin: "left center", backfaceVisibility: "hidden" },
  chapter: {
    fontSize: 10,
    color: PALETTE.muted,
    letterSpacing: 3,
    textAlign: "center",
  },
  pageTitle: {
    fontFamily: serif,
    color: PALETTE.ink,
    fontSize: 32,
    textAlign: "center",
    marginTop: 22,
    marginBottom: 24,
  },
  prose: {
    fontFamily: serif,
    fontSize: 16,
    lineHeight: 25,
    color: PALETTE.ink,
    maxWidth: 480,
    alignSelf: "center",
  },
  pullPrompt: {
    position: "absolute",
    bottom: 20,
    left: 12,
    right: 12,
    alignItems: "center",
  },
  arrow: { fontSize: 27, color: PALETTE.cover, marginBottom: 8 },
  prompt: { fontSize: 14, color: PALETTE.ink, fontWeight: "600" },
  play: { minHeight: 44, paddingHorizontal: 20, justifyContent: "center" },
  muted: { color: PALETTE.muted, fontSize: 12 },
  coverFace: { alignItems: "center", justifyContent: "center" },
  cover: {
    backgroundColor: PALETTE.cover,
    borderRadius: 5,
    overflow: "hidden",
    padding: 20,
    alignItems: "center",
    justifyContent: "space-between",
  },
  spine: {
    position: "absolute",
    left: 5,
    top: 0,
    bottom: 0,
    width: 3,
    backgroundColor: PALETTE.spine,
  },
  coverLabel: { fontSize: 6, letterSpacing: 1.5, color: PALETTE.coverInk },
  coverTitle: {
    fontFamily: serif,
    fontSize: 24,
    color: PALETTE.coverInk,
    textAlign: "center",
    lineHeight: 29,
  },
  coverOrnament: {
    borderWidth: 1,
    borderColor: PALETTE.coverInk,
    borderRadius: 40,
    width: 45,
    height: 45,
    alignItems: "center",
    justifyContent: "center",
  },
  coverStar: { color: PALETTE.coverInk, fontSize: 26 },
  coverBottom: { fontSize: 6, letterSpacing: 1, color: PALETTE.coverInk },
  celebration: {
    position: "absolute",
    left: 12,
    right: 12,
    alignItems: "center",
    gap: 8,
  },
  cheer: { fontSize: 28, fontWeight: "700", color: PALETTE.ink },
  subtitle: { fontSize: 12, color: PALETTE.muted },
  replay: {
    backgroundColor: PALETTE.cover,
    minHeight: 44,
    borderRadius: 24,
    paddingHorizontal: 22,
    justifyContent: "center",
    marginTop: 8,
  },
  replayText: { color: PALETTE.coverInk, fontSize: 13, fontWeight: "600" },
  footer: {
    minHeight: 66,
    paddingHorizontal: 22,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  footerTitle: { fontSize: 12, color: PALETTE.ink },
  footnote: { fontSize: 9, marginTop: 4, color: PALETTE.muted },
});
