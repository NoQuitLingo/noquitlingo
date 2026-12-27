import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Image } from "expo-image";
import Animated, {
  Easing,
  ReduceMotion,
  cancelAnimation,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { useI18n } from "@noquitlingo/i18n/react";
import { formatDuration } from "@noquitlingo/shared";

import { useEventCallback } from "../../hooks/useEventCallback";
import {
  PodcastArtworkTitleStage,
  PodcastListenBody,
  PodcastSkipButton,
} from "../podcast/PodcastListenLayout";
import { PodcastLiveCaptionControl } from "../podcast/PodcastLiveCaptionControl";
import { PodcastLiveCaptionStage } from "../podcast/PodcastLiveCaptionStage";
import { PodcastPlaybackSpeedControl } from "../podcast/PodcastPlaybackSpeedControl";
import { PodcastPlayButtonSurface } from "../podcast/PodcastPlayButtonSurface";
import { PodcastSeekBar } from "../podcast/PodcastSeekBar";
import { getPodcastSpeedSteps } from "../podcast/playerControls";
import { usePodcastPlayerAdjustment } from "../podcast/usePodcastPlayerAdjustment";
import { ConsentDemoPhone, useConsentDemoViewport } from "./ConsentDemoPhone";
import { useConsentSampleAutoplay } from "./useConsentSampleAutoplay";

// The player presentation is real; its clock and captions are local samples.
const artwork = require("./assets/consent-rainy-morning.svg");
const episodeTitle = "A rainy morning";
const durationMillis = 108_000;
const skipMillis = 15_000;
const tickMillis = 500;
const defaultLead = 4;
const minLead = -3;
const maxLead = 8;
const sampleCaptions = [
  "The rain got heavier.",
  "We made a beeline for the café.",
  "By the time we got to the door, our shoes were soaked.",
];
const stageExitTiming = {
  duration: 120,
  easing: Easing.bezier(0.23, 1, 0.32, 1),
  reduceMotion: ReduceMotion.System,
};
const stageEnterTiming = { ...stageExitTiming, duration: 180 };

export function ConsentLiveCaptionDemo() {
  const { t, formatter } = useI18n();
  const reducedMotion = useReducedMotion();
  const { viewport, onScreenLayout } = useConsentDemoViewport();
  const {
    activeAdjustment,
    expandAdjustmentControl,
    collapseAdjustmentControl,
    resetAdjustmentAutoFold,
  } = usePodcastPlayerAdjustment();
  const [positionMillis, setPositionMillis] = useState(42_000);
  const [playing, setPlaying] = useState(true);
  const [rate, setRate] = useState(1);
  const [captionStart, setCaptionStart] = useState<number | null>(null);
  const [captionLead, setCaptionLead] = useState(defaultLead);
  const stageVisibility = useSharedValue(1);
  const switchingStage = useRef(false);
  const captionsEnabled = captionStart !== null;
  const captionsExpanded = activeAdjustment === "caption-offset";
  const isPlaying = playing && positionMillis < durationMillis;
  const { slower, faster } = getPodcastSpeedSteps(rate);
  const elapsedSeconds =
    (positionMillis - (captionStart ?? positionMillis)) / 1000 +
    (captionLead - defaultLead);
  const visibleCaptionCount = reducedMotion
    ? sampleCaptions.length
    : Math.max(0, Math.ceil(elapsedSeconds / 2));

  useEffect(() => {
    if (!isPlaying) return;
    const timer = setInterval(() => {
      setPositionMillis((position) =>
        Math.min(durationMillis, position + tickMillis * rate),
      );
    }, tickMillis);
    return () => clearInterval(timer);
  }, [isPlaying, rate]);

  const stageMotion = useAnimatedStyle(() => {
    const visibility = stageVisibility.get();
    return {
      opacity: visibility,
      transform: [
        { translateY: (1 - visibility) * 10 },
        { scale: 0.98 + visibility * 0.02 },
      ] as const,
    };
  });

  const commitStage = useEventCallback((showCaptions: boolean) => {
    setCaptionStart(showCaptions ? positionMillis : null);
  });

  useLayoutEffect(() => {
    switchingStage.current = false;
    stageVisibility.set(reducedMotion ? 1 : withTiming(1, stageEnterTiming));
  }, [captionsEnabled, reducedMotion, stageVisibility]);

  useEffect(() => () => cancelAnimation(stageVisibility), [stageVisibility]);

  function changeStage(showCaptions: boolean) {
    if (reducedMotion) {
      commitStage(showCaptions);
      return;
    }
    switchingStage.current = true;
    // Swap only the stage once the outgoing cover or captions have faded.
    stageVisibility.set(
      withTiming(0, stageExitTiming, (finished) => {
        if (finished) scheduleOnRN(commitStage, showCaptions);
      }),
    );
  }

  function openCaptions() {
    expandAdjustmentControl("caption-offset");
    changeStage(true);
  }

  const { cancel: cancelAutoplay } = useConsentSampleAutoplay(
    openCaptions,
    1600,
  );

  function toggleCaptions() {
    cancelAutoplay();
    if (switchingStage.current) return;
    if (!captionsEnabled) {
      openCaptions();
    } else if (!captionsExpanded) {
      expandAdjustmentControl("caption-offset");
    } else {
      collapseAdjustmentControl();
      changeStage(false);
    }
  }

  function seek(millis: number) {
    const position = Math.max(0, Math.min(millis, durationMillis));
    setPositionMillis(position);
    if (captionsEnabled) setCaptionStart(position);
  }

  function togglePlayback() {
    if (positionMillis === durationMillis) {
      seek(0);
      setPlaying(true);
    } else {
      setPlaying(!playing);
    }
  }

  function stepLead(direction: -1 | 1) {
    setCaptionLead((lead) =>
      Math.max(minLead, Math.min(maxLead, lead + direction * 0.5)),
    );
    resetAdjustmentAutoFold();
  }

  function changeRate(next: number) {
    setRate(next);
    resetAdjustmentAutoFold();
  }

  const recentSegments = sampleCaptions.slice(0, visibleCaptionCount);
  const connecting = isPlaying && recentSegments.length === 0;

  return (
    <ConsentDemoPhone
      onScreenLayout={onScreenLayout}
      testID="consent-live-cc-phone"
    >
      <PodcastListenBody
        pinPlayback
        liveCaptionsVisible={captionsEnabled}
        stage={(artworkHeightBudget) =>
          captionsEnabled ? (
            <Animated.View style={[styles.captionStage, stageMotion]}>
              <PodcastLiveCaptionStage
                episodeTitle={episodeTitle}
                liveCaptions={{
                  status: !isPlaying
                    ? "paused"
                    : connecting
                      ? "connecting"
                      : "listening",
                  partialText: "",
                  recentSegments,
                }}
              />
            </Animated.View>
          ) : (
            <Animated.View style={[styles.coverStage, stageMotion]}>
              <PodcastArtworkTitleStage
                artwork={
                  <Image
                    source={artwork}
                    contentFit="cover"
                    style={StyleSheet.absoluteFill}
                  />
                }
                artworkAspectRatio={320 / 296}
                artworkViewport={viewport}
                artworkHeightBudget={artworkHeightBudget}
                title={episodeTitle}
              />
            </Animated.View>
          )
        }
        actions={
          <>
            <PodcastPlaybackSpeedControl
              expanded={activeAdjustment === "speed"}
              rate={rate}
              rateLabel={`${formatter.formatNumber(rate, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}×`}
              canDecrease={slower < rate}
              canIncrease={faster > rate}
              onExpand={() => expandAdjustmentControl("speed")}
              onCollapse={collapseAdjustmentControl}
              onDecrease={() => changeRate(slower)}
              onIncrease={() => changeRate(faster)}
            />
            <PodcastLiveCaptionControl
              enabled={captionsEnabled}
              expanded={captionsExpanded}
              connecting={captionsEnabled && connecting}
              unavailable={false}
              unavailableMessage=""
              timingLabel={formatter.formatNumber(captionLead, {
                signDisplay: captionLead > 0 ? "always" : "auto",
                maximumFractionDigits: 1,
                style: "unit",
                unit: "second",
                unitDisplay: "short",
              })}
              canDecrease={captionLead > minLead}
              canIncrease={captionLead < maxLead}
              onPress={toggleCaptions}
              onDecrease={() => stepLead(-1)}
              onIncrease={() => stepLead(1)}
            />
          </>
        }
        progress={
          <View className="w-full mb-8">
            <PodcastSeekBar
              positionMillis={positionMillis}
              durationMillis={durationMillis}
              onSeek={seek}
            />
            <View className="flex-row justify-between">
              <Text className="text-text-muted text-xs font-mono">
                {formatDuration(positionMillis / 60_000)}
              </Text>
              <Text className="text-text-muted text-xs font-mono">
                {formatDuration((durationMillis - positionMillis) / 60_000)}
              </Text>
            </View>
          </View>
        }
        transport={
          <>
            <PodcastSkipButton
              direction="back"
              label={t("player:actions.skipBack")}
              onPress={() => seek(positionMillis - skipMillis)}
            />
            <PodcastPlayButtonSurface
              isPlaying={isPlaying}
              label={t(
                isPlaying
                  ? "player:actions.pauseAudio"
                  : "player:actions.playAudio",
              )}
              onPress={togglePlayback}
            />
            <PodcastSkipButton
              direction="forward"
              label={t("player:actions.skipForward")}
              onPress={() => seek(positionMillis + skipMillis)}
            />
          </>
        }
      />
    </ConsentDemoPhone>
  );
}

const styles = StyleSheet.create({
  coverStage: { width: "100%", alignItems: "center" },
  captionStage: { flex: 1, minHeight: 0 },
});
