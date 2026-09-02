import React from "react";
import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { Gauge, Minus, Plus, Radio, X } from "lucide-react-native";

import { usePodcastStyles } from "../../components/podcast/podcastStyles";
import type { PodcastPlayerAdjustmentMode } from "./playerControls";

import { useMobileTheme } from "../../theme/mobileThemeContext";
type AdjustmentMode = Exclude<PodcastPlayerAdjustmentMode, null>;

interface PodcastPlayerAdjustmentModalProps {
  visible: boolean;
  mode: AdjustmentMode;
  playbackRateLabel: string;
  canDecreaseSpeed: boolean;
  canIncreaseSpeed: boolean;
  captionLookaheadLabel: string;
  canDecreaseCaptionLookahead: boolean;
  canIncreaseCaptionLookahead: boolean;
  liveCaptionsOpen: boolean;
  liveCaptionStatus: string;
  onClose: () => void;
  onDecreaseSpeed: () => void;
  onIncreaseSpeed: () => void;
  onDecreaseCaptionLookahead: () => void;
  onIncreaseCaptionLookahead: () => void;
  onStopLiveCaptions: () => void;
}

interface StepperProps {
  canDecrease: boolean;
  canIncrease: boolean;
  decreaseTestID: string;
  increaseTestID: string;
  label: string;
  onDecrease: () => void;
  onIncrease: () => void;
}

function AdjustmentStepper({
  canDecrease,
  canIncrease,
  decreaseTestID,
  increaseTestID,
  label,
  onDecrease,
  onIncrease,
}: StepperProps) {
  const { STYLE_BORDER_DEFAULT, STYLE_PLAYER_SPEED_OPTION } =
    usePodcastStyles();
  const { colors } = useMobileTheme();
  return (
    <View
      className="flex-row items-center justify-between rounded-2xl border bg-surface-canvas px-3 py-3"
      style={STYLE_BORDER_DEFAULT}
    >
      <TouchableOpacity
        testID={decreaseTestID}
        accessibilityRole="button"
        accessibilityState={{ disabled: !canDecrease }}
        disabled={!canDecrease}
        onPress={onDecrease}
        className="h-10 w-10 items-center justify-center rounded-full border"
        style={canDecrease ? STYLE_PLAYER_SPEED_OPTION : STYLE_BORDER_DEFAULT}
      >
        <Minus
          size={17}
          color={canDecrease ? colors.text.primary : colors.text.muted}
        />
      </TouchableOpacity>
      <Text className="font-mono text-lg font-bold text-text-primary">
        {label}
      </Text>
      <TouchableOpacity
        testID={increaseTestID}
        accessibilityRole="button"
        accessibilityState={{ disabled: !canIncrease }}
        disabled={!canIncrease}
        onPress={onIncrease}
        className="h-10 w-10 items-center justify-center rounded-full border"
        style={canIncrease ? STYLE_PLAYER_SPEED_OPTION : STYLE_BORDER_DEFAULT}
      >
        <Plus
          size={17}
          color={canIncrease ? colors.text.primary : colors.text.muted}
        />
      </TouchableOpacity>
    </View>
  );
}

const liveCaptionStatusLabels: Record<string, string> = {
  idle: "Off",
  connecting: "Connecting",
  listening: "Listening",
  paused: "Paused",
  unavailable: "Unavailable",
  error: "Needs attention",
};

export function PodcastPlayerAdjustmentModal({
  visible,
  mode,
  playbackRateLabel,
  canDecreaseSpeed,
  canIncreaseSpeed,
  captionLookaheadLabel,
  canDecreaseCaptionLookahead,
  canIncreaseCaptionLookahead,
  liveCaptionsOpen,
  liveCaptionStatus,
  onClose,
  onDecreaseSpeed,
  onIncreaseSpeed,
  onDecreaseCaptionLookahead,
  onIncreaseCaptionLookahead,
  onStopLiveCaptions,
}: PodcastPlayerAdjustmentModalProps) {
  const {
    STYLE_PLAYER_FLOATING_SURFACE,
    STYLE_TINT_PRIMARY,
    STYLE_BORDER_DEFAULT,
    STYLE_PLAYER_SPEED_OPTION,
    STYLE_TINT_DANGER,
  } = usePodcastStyles();
  const { colors } = useMobileTheme();
  const isSpeedMode = mode === "speed";
  const title = isSpeedMode ? "Playback speed" : "Live CC timing";
  const description = isSpeedMode
    ? "Fine-tune the current speed in 0.1x steps."
    : "Nudge captions earlier or later while listening.";
  const liveCaptionStatusLabel = liveCaptionsOpen
    ? liveCaptionStatusLabels[liveCaptionStatus] || liveCaptionStatus
    : "Off";

  if (!visible) {
    return null;
  }

  return (
    <View
      testID="player-adjustment-overlay"
      pointerEvents="box-none"
      style={styles.overlay}
    >
      <TouchableOpacity
        accessible={false}
        importantForAccessibility="no"
        onPress={onClose}
        style={StyleSheet.absoluteFill}
      />
      <View
        className="px-4 pb-6"
        pointerEvents="box-none"
        style={styles.sheetWrap}
      >
        <View
          className="rounded-3xl border bg-surface-card p-4"
          style={STYLE_PLAYER_FLOATING_SURFACE}
        >
          <View className="mb-4 flex-row items-start justify-between gap-3">
            <View className="flex-1">
              <View className="mb-2 flex-row items-center gap-2">
                {isSpeedMode ? (
                  <Gauge size={17} color={colors.text.primary} />
                ) : (
                  <Radio size={17} color={colors.text.primary} />
                )}
                <Text className="text-lg font-bold text-text-primary">
                  {title}
                </Text>
              </View>
              <Text className="text-sm leading-5 text-text-muted">
                {description}
              </Text>
            </View>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Close player settings"
              onPress={onClose}
              className="h-9 w-9 items-center justify-center rounded-full bg-surface-canvas"
            >
              <X size={18} color={colors.text.muted} />
            </TouchableOpacity>
          </View>

          {isSpeedMode ? (
            <AdjustmentStepper
              canDecrease={canDecreaseSpeed}
              canIncrease={canIncreaseSpeed}
              decreaseTestID="playback-speed-decrease"
              increaseTestID="playback-speed-increase"
              label={playbackRateLabel}
              onDecrease={onDecreaseSpeed}
              onIncrease={onIncreaseSpeed}
            />
          ) : (
            <>
              <View
                className="mb-3 rounded-2xl border px-3 py-3"
                style={
                  liveCaptionsOpen ? STYLE_TINT_PRIMARY : STYLE_BORDER_DEFAULT
                }
              >
                <View className="flex-row items-start justify-between gap-3">
                  <View className="flex-1">
                    <Text className="text-xs font-bold uppercase tracking-widest text-text-muted">
                      Timing offset
                    </Text>
                    <Text className="mt-1 text-sm font-semibold text-text-primary">
                      Current lead: {captionLookaheadLabel}
                    </Text>
                  </View>
                  <View
                    testID="live-caption-status-pill"
                    className="rounded-full border px-3 py-1"
                    style={
                      liveCaptionsOpen
                        ? STYLE_PLAYER_SPEED_OPTION
                        : STYLE_BORDER_DEFAULT
                    }
                  >
                    <Text className="text-[10px] font-bold uppercase tracking-wide text-text-muted">
                      {liveCaptionStatusLabel}
                    </Text>
                  </View>
                </View>
              </View>
              <AdjustmentStepper
                canDecrease={canDecreaseCaptionLookahead}
                canIncrease={canIncreaseCaptionLookahead}
                decreaseTestID="caption-offset-decrease"
                increaseTestID="caption-offset-increase"
                label={captionLookaheadLabel}
                onDecrease={onDecreaseCaptionLookahead}
                onIncrease={onIncreaseCaptionLookahead}
              />
              <View
                className="mt-3 rounded-2xl border bg-surface-canvas px-3 py-3"
                style={STYLE_BORDER_DEFAULT}
              >
                <Text className="text-center text-xs font-semibold text-text-muted">
                  Captions late? Tap +. Early? Tap -.
                </Text>
              </View>
              {liveCaptionsOpen ? (
                <TouchableOpacity
                  testID="live-caption-stop-button"
                  accessibilityRole="button"
                  accessibilityLabel="Turn off Live CC"
                  onPress={onStopLiveCaptions}
                  className="mt-3 items-center rounded-2xl border px-4 py-3"
                  style={STYLE_TINT_DANGER}
                >
                  <Text className="text-xs font-bold uppercase tracking-widest text-status-error-fg">
                    Turn off Live CC
                  </Text>
                </TouchableOpacity>
              ) : null}
            </>
          )}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFill,
    justifyContent: "flex-end",
  },
  sheetWrap: {
    width: "100%",
  },
});
