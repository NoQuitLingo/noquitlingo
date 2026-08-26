import React from "react";
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { BookOpen } from "lucide-react-native";

import {
  STYLE_PLAYER_SPEED_OPTION,
  STYLE_TINT_DANGER,
  STYLE_TINT_PRIMARY,
} from "../../components/podcast/podcastStyles";
import { colorTokens } from "../../styles/tokens";
import type { PodcastTranscriptAction } from "./transcriptionAction";

type PodcastTranscriptActionButtonProps = {
  action: PodcastTranscriptAction;
  isStarting?: boolean;
  onPress: () => void | Promise<void>;
};

export function PodcastTranscriptActionButton({
  action,
  isStarting = false,
  onPress,
}: PodcastTranscriptActionButtonProps) {
  const isBusy = isStarting || action.kind === "wait";
  const isDisabled = isStarting || action.disabled;
  const stateLabel =
    action.kind === "open"
      ? "Ready"
      : action.kind === "wait"
        ? "Working"
        : action.kind === "retry"
          ? null
          : "AI";
  const actionStyle =
    action.kind === "open"
      ? STYLE_TINT_PRIMARY
      : action.kind === "retry"
        ? STYLE_TINT_DANGER
        : STYLE_PLAYER_SPEED_OPTION;

  return (
    <TouchableOpacity
      testID="podcast-transcript-action"
      accessibilityRole="button"
      accessibilityLabel={`${action.label}: ${action.description}${
        stateLabel ? `. ${stateLabel}` : ""
      }`}
      accessibilityState={{ disabled: isDisabled, busy: isBusy }}
      disabled={isDisabled}
      onPress={() => {
        void onPress();
      }}
      className="h-11 rounded-full border flex-row items-center justify-center gap-1"
      style={[styles.actionButton, actionStyle]}
    >
      <View
        testID="podcast-transcript-action-icon-slot"
        style={styles.actionIconSlot}
      >
        {isBusy ? (
          <ActivityIndicator size="small" color={colorTokens.text.primary} />
        ) : (
          <BookOpen size={18} color={colorTokens.text.primary} />
        )}
      </View>
      <Text
        className="font-mono text-[11px] font-bold"
        style={styles.primaryActionText}
        numberOfLines={1}
      >
        {action.label}
      </Text>
      {stateLabel ? (
        <Text className="font-mono text-[9px] font-bold uppercase text-text-muted">
          {stateLabel}
        </Text>
      ) : null}
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  actionButton: {
    flexGrow: 0,
    flexShrink: 0,
    minWidth: 92,
    paddingHorizontal: 8,
  },
  actionIconSlot: {
    alignItems: "center",
    height: 18,
    justifyContent: "center",
    width: 18,
  },
  primaryActionText: {
    color: colorTokens.text.primary,
  },
});
