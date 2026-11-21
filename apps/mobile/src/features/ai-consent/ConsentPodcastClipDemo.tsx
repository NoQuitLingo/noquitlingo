import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ActivityIndicator,
  BackHandler,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
} from "react-native";
import { Image } from "expo-image";
import { AudioLines, X } from "lucide-react-native";
import Animated, {
  Easing,
  ReduceMotion,
  cancelAnimation,
  interpolate,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { message } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";

import { usePodcastStyles } from "../../components/podcast/podcastStyles";
import { showNativeNotice } from "../../components/ui/nativeNotice";
import { useModalSheetMotion } from "../../components/ui/useModalSheetMotion";
import { useEventCallback } from "../../hooks/useEventCallback";
import { playMobileHaptic } from "../../lib/mobileHaptics";
import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import {
  PodcastArtworkTitleStage,
  PodcastListenBody,
  PodcastSkipButton,
} from "../../features/podcast/PodcastListenLayout";
import { PodcastPlayButtonSurface } from "../../features/podcast/PodcastPlayButtonSurface";
import { PodcastSeekBar } from "../../features/podcast/PodcastSeekBar";
import { PodcastSheetFrame } from "../../features/podcast/PodcastSheetFrame";
import { formatClockTime } from "../../features/podcast/podcastHomeHelpers";
import { useConsentSampleAutoplay } from "./useConsentSampleAutoplay";

const clipSeconds = 15;
const duration = 108;
const startingPosition = 42;
const clipPressHoldMs = 280;
const clipPressTiming = { duration: 95, reduceMotion: ReduceMotion.System };
const AnimatedPressable = Animated.createAnimatedComponent(Pressable);
const artwork = require("./assets/consent-rainy-morning.svg");
const artworkAspectRatio = 320 / 296;
const sampleEpisodeName = "A rainy morning";
const sampleShowName = "Small Stories";
const transcript =
  "The rain got heavier, so we made a beeline for the café. By the time we got to the door, our shoes were soaked. We ordered two hot chocolates and waited for the rain to let up.";
const phoneTiming = {
  duration: 340,
  easing: Easing.out(Easing.cubic),
  reduceMotion: ReduceMotion.System,
};
const shakeTiming = { duration: 90, reduceMotion: ReduceMotion.System };
type ShakeDemo = "ready" | "shaking" | "clip" | "returning" | "done";

export function ConsentPodcastClipDemo({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const style = useThemedStyles(styles);
  const { STYLE_PLAYER_SPEED_OPTION } = usePodcastStyles();
  const insets = useSafeAreaInsets();
  const [sceneHeight, setSceneHeight] = useState(0);
  const [position, setPosition] = useState(startingPosition);
  const [playing, setPlaying] = useState(true);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [capturedAt, setCapturedAt] = useState(startingPosition);
  const [transcribing, setTranscribing] = useState(false);
  const [shakeDemo, setShakeDemo] = useState<ShakeDemo>("ready");
  const [clipTouchDown, setClipTouchDown] = useState(false);
  const [clipOpening, setClipOpening] = useState(false);
  const mounted = useRef(false);
  const clipPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wasPlaying = useRef(false);
  const phoneProgress = useSharedValue(0);
  const rotation = useSharedValue(0);
  const reducedMotion = useReducedMotion();
  const playingDemo = shakeDemo !== "ready" && shakeDemo !== "done";
  const clipPressed = clipTouchDown || clipOpening;
  const frameColor = colors.surface.inverse;

  const motion = useModalSheetMotion(
    sheetOpen,
    () => {
      setSheetOpen(false);
      setPlaying(wasPlaying.current);
      if (shakeDemo === "ready" && wasPlaying.current) setShakeDemo("shaking");
    },
    sceneHeight || 800,
  );
  const status =
    playingDemo && !(shakeDemo === "shaking" && motion.presented)
      ? t("settings:aiConsent.demo.shakeHint")
      : shakeDemo === "done"
        ? t("settings:aiConsent.demo.shakeDone")
        : t("settings:aiConsent.demo.clipHint");

  const phoneMotion = useAnimatedStyle<ViewStyle>(() => ({
    borderRadius: interpolate(phoneProgress.value, [0, 1], [0, 40]),
    borderWidth: interpolate(phoneProgress.value, [0, 1], [0, 5]),
    borderColor: frameColor,
    transform: [
      { scale: interpolate(phoneProgress.value, [0, 1], [1, 0.74]) },
      { rotateZ: `${rotation.value}deg` },
    ] as const,
  }));
  const chromeMotion = useAnimatedStyle(() => ({
    opacity: phoneProgress.value,
  }));
  const clipPressMotion = useAnimatedStyle(() => ({
    transform: [
      {
        scale: withTiming(
          clipPressed && !reducedMotion ? 0.94 : 1,
          clipPressTiming,
        ),
      },
    ],
  }));

  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => {
      setPosition((current) => Math.min(duration, current + 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [playing]);

  useEffect(() => {
    if (position === duration) setPlaying(false);
  }, [position]);

  useEffect(() => {
    if (!sheetOpen) return;
    const timer = setTimeout(() => setTranscribing(false), 520);
    return () => clearTimeout(timer);
  }, [sheetOpen]);

  useEffect(() => {
    if (!sheetOpen || shakeDemo !== "clip") return;
    // The real player uses this cue when it accepts a shake capture.
    let current = true;
    playMobileHaptic("gesture", () => current && mounted.current);
    return () => {
      current = false;
    };
  }, [shakeDemo, sheetOpen]);

  const openClip = useEventCallback((fromShake = false) => {
    if (
      !mounted.current ||
      sheetOpen ||
      motion.presented ||
      clipPressTimer.current !== null ||
      (fromShake ? shakeDemo !== "shaking" : playingDemo)
    )
      return;
    if (fromShake && !playing) {
      phoneProgress.value = withTiming(0, phoneTiming);
      setShakeDemo("done");
      return;
    }
    if (!fromShake && position < clipSeconds) {
      showNativeNotice({
        message: message("player:recentTranscription.notReady"),
      });
      return;
    }
    wasPlaying.current = playing;
    setPlaying(false);
    setCapturedAt(position);
    const presentClip = () => {
      setTranscribing(true);
      setSheetOpen(true);
    };
    if (fromShake) {
      setShakeDemo("clip");
      presentClip();
      return;
    }

    // Capture on tap, but give a quick tap visible feedback before the sheet.
    setClipTouchDown(false);
    setClipOpening(true);
    clipPressTimer.current = setTimeout(() => {
      clipPressTimer.current = null;
      if (!mounted.current) return;
      setClipOpening(false);
      presentClip();
    }, clipPressHoldMs);
  });
  const { start: playClipSample, cancel: cancelAutoplay } =
    useConsentSampleAutoplay(() => openClip());

  useEffect(() => {
    if (shakeDemo !== "shaking" || motion.presented) return;
    if (reducedMotion) {
      openClip(true);
      return;
    }
    phoneProgress.value = withTiming(1, phoneTiming);
    rotation.value = withDelay(
      500,
      withSequence(
        withTiming(8, shakeTiming),
        withTiming(-8, shakeTiming),
        withTiming(6, shakeTiming),
        withTiming(-4, shakeTiming),
        withTiming(0, shakeTiming, (finished) => {
          if (finished) scheduleOnRN(openClip, true);
        }),
      ),
    );
  }, [
    motion.presented,
    openClip,
    phoneProgress,
    reducedMotion,
    rotation,
    shakeDemo,
  ]);

  useEffect(() => {
    if (shakeDemo !== "clip" || motion.presented || sheetOpen) return;
    if (reducedMotion) {
      setShakeDemo("done");
      return;
    }
    setShakeDemo("returning");
    phoneProgress.value = withTiming(0, phoneTiming, (finished) => {
      if (finished) scheduleOnRN(setShakeDemo, "done");
    });
  }, [motion.presented, phoneProgress, reducedMotion, shakeDemo, sheetOpen]);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (clipPressTimer.current !== null) clearTimeout(clipPressTimer.current);
      clipPressTimer.current = null;
      cancelAnimation(phoneProgress);
      cancelAnimation(rotation);
    };
  }, [phoneProgress, rotation]);

  useEffect(() => {
    if (!sheetOpen) return;
    const subscription = BackHandler.addEventListener(
      "hardwareBackPress",
      () => {
        motion.close();
        return true;
      },
    );
    return () => subscription.remove();
  }, [motion.close, sheetOpen]);

  const seekTo = (seconds: number) => {
    cancelAutoplay();
    setPosition(Math.min(duration, Math.max(0, Math.round(seconds))));
  };

  return (
    <View
      style={style.scene}
      onLayout={(event) => setSceneHeight(event.nativeEvent.layout.height)}
    >
      <Animated.View style={[style.phone, phoneMotion]}>
        <View style={style.screen}>
          <View
            style={[style.page, { paddingTop: insets.top }]}
            pointerEvents={
              motion.presented || shakeDemo === "returning" ? "none" : "auto"
            }
            accessibilityElementsHidden={motion.backdropVisible}
            importantForAccessibility={
              motion.backdropVisible ? "no-hide-descendants" : "auto"
            }
          >
            {children}
            <ScrollView
              style={style.scroll}
              contentContainerStyle={[
                style.rail,
                { paddingBottom: Math.max(insets.bottom, 22) },
              ]}
              showsVerticalScrollIndicator={false}
            >
              <Text accessibilityLiveRegion="polite" style={style.hint}>
                {status}
              </Text>
              <View
                pointerEvents={playingDemo || clipOpening ? "none" : "auto"}
                accessibilityElementsHidden={playingDemo}
                importantForAccessibility={
                  playingDemo ? "no-hide-descendants" : "auto"
                }
              >
                <PodcastListenBody
                  stage={
                    <PodcastArtworkTitleStage
                      artwork={
                        <Image
                          source={artwork}
                          contentFit="cover"
                          style={StyleSheet.absoluteFill}
                        />
                      }
                      artworkAspectRatio={artworkAspectRatio}
                      title={sampleEpisodeName}
                      subtitle={sampleShowName}
                    />
                  }
                  actions={
                    <AnimatedPressable
                      accessibilityRole="button"
                      accessibilityLabel={t(
                        "player:recentTranscription.action",
                      )}
                      accessibilityState={{ busy: clipOpening }}
                      disabled={playingDemo || clipOpening}
                      onPressIn={() => {
                        cancelAutoplay();
                        setClipTouchDown(true);
                      }}
                      onPressOut={() => setClipTouchDown(false)}
                      onPress={playClipSample}
                      style={[
                        STYLE_PLAYER_SPEED_OPTION,
                        style.clipAction,
                        clipPressed && style.clipActionPressed,
                        clipPressMotion,
                      ]}
                      testID="consent-podcast-clip-action"
                    >
                      <AudioLines
                        size={18}
                        color={
                          clipPressed
                            ? colors.action.primaryFg
                            : colors.text.muted
                        }
                      />
                      <Text
                        className="font-mono text-[11px] font-bold"
                        style={[
                          style.clipLabel,
                          clipPressed && style.clipLabelPressed,
                        ]}
                      >
                        {t("player:actions.clip")}
                      </Text>
                    </AnimatedPressable>
                  }
                  progress={
                    <View style={style.progress}>
                      <PodcastSeekBar
                        positionMillis={position * 1000}
                        durationMillis={duration * 1000}
                        onSeek={(millis) => seekTo(millis / 1000)}
                      />
                      <View style={style.times}>
                        <Text style={style.time}>
                          {formatClockTime(position)}
                        </Text>
                        <Text style={style.time}>
                          −{formatClockTime(duration - position)}
                        </Text>
                      </View>
                    </View>
                  }
                  transport={
                    <>
                      <PodcastSkipButton
                        direction="back"
                        label={t("player:actions.skipBack")}
                        onPress={() => seekTo(position - 15)}
                      />
                      <PodcastPlayButtonSurface
                        isPlaying={playing}
                        label={t(
                          playing
                            ? "player:actions.pauseAudio"
                            : "player:actions.playAudio",
                        )}
                        onPress={() => {
                          cancelAutoplay();
                          if (position === duration)
                            setPosition(startingPosition);
                          setPlaying(!playing);
                        }}
                      />
                      <PodcastSkipButton
                        direction="forward"
                        label={t("player:actions.skipForward")}
                        onPress={() => seekTo(position + 15)}
                      />
                    </>
                  }
                />
              </View>
            </ScrollView>
          </View>
          <PodcastSheetFrame
            embedded
            motion={motion}
            maxHeight="85%"
            testIDPrefix="consent-podcast-clip"
          >
            <View style={style.sheet}>
              <View style={style.sheetHeader}>
                <View style={style.sheetHeading}>
                  <Text accessibilityRole="header" style={style.sheetTitle}>
                    {t("podcast:intensive.clip")}
                  </Text>
                  <Text style={style.time}>
                    {`${formatClockTime(capturedAt - clipSeconds)} – ${formatClockTime(capturedAt)}`}
                  </Text>
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("common:actions.close")}
                  onPress={motion.close}
                  style={style.close}
                >
                  <X size={20} color={colors.text.primary} />
                </Pressable>
              </View>
              <ScrollView
                style={style.sheetScroll}
                contentContainerStyle={style.sheetBody}
              >
                {transcribing ? (
                  <View style={style.loading}>
                    {!reducedMotion && (
                      <ActivityIndicator color={colors.text.primary} />
                    )}
                    <Text style={style.loadingLabel}>
                      {t("player:recentTranscription.loading")}
                    </Text>
                  </View>
                ) : (
                  <Text
                    accessibilityLiveRegion="polite"
                    style={style.transcript}
                  >
                    {transcript}
                  </Text>
                )}
              </ScrollView>
            </View>
          </PodcastSheetFrame>
          <Animated.View
            pointerEvents="none"
            accessible={false}
            style={[style.phoneHome, chromeMotion]}
          />
        </View>
      </Animated.View>
    </View>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  scene: { flex: 1, backgroundColor: colors.surface.subtle },
  phone: {
    flex: 1,
    backgroundColor: colors.surface.canvas,
    overflow: "hidden",
  },
  screen: { flex: 1, backgroundColor: colors.surface.canvas },
  page: { flex: 1 },
  scroll: { flex: 1 },
  rail: {
    alignSelf: "center",
    width: "100%",
    maxWidth: 512,
  },
  phoneHome: {
    position: "absolute",
    alignSelf: "center",
    bottom: 5,
    width: 84,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.surface.inverse,
  },
  hint: {
    marginHorizontal: 24,
    marginTop: 10,
    marginBottom: 20,
    color: colors.text.secondary,
    fontSize: 15,
    lineHeight: 22,
  },
  clipAction: {
    flexDirection: "row",
    flexShrink: 0,
    gap: 4,
    minWidth: 92,
    height: 44,
    paddingHorizontal: 8,
    borderRadius: 22,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  clipActionPressed: {
    backgroundColor: colors.action.primaryBg,
    borderColor: colors.action.primaryBg,
  },
  clipLabel: { color: colors.text.primary },
  clipLabelPressed: { color: colors.action.primaryFg },
  progress: { width: "100%", marginBottom: 18 },
  times: { flexDirection: "row", justifyContent: "space-between" },
  time: {
    color: colors.text.secondary,
    fontSize: 12,
    fontVariant: ["tabular-nums"],
    writingDirection: "ltr",
  },
  loadingLabel: { color: colors.text.secondary, fontSize: 13, lineHeight: 19 },
  sheet: { flexShrink: 1 },
  sheetHeader: {
    flexDirection: "row",
    alignItems: "center",
    padding: 12,
    borderBottomWidth: 1,
    borderBottomColor: colors.border.default,
  },
  sheetHeading: { flex: 1, gap: 2 },
  sheetTitle: { color: colors.text.primary, fontSize: 16, fontWeight: "600" },
  sheetScroll: { flexGrow: 0, flexShrink: 1 },
  sheetBody: { padding: 16 },
  close: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  transcript: { color: colors.text.primary, fontSize: 18, lineHeight: 30 },
  loading: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 120,
    gap: 8,
  },
}));
