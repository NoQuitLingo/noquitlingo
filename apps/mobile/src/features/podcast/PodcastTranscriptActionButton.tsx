import React from "react";
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { BookOpen } from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import { useUsageCapabilities } from "@lumoralingo/shared";

import { usePodcastStyles } from "../../components/podcast/podcastStyles";
import type { PodcastTranscriptAction } from "./transcriptionAction";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";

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
  const { STYLE_TINT_PRIMARY, STYLE_TINT_DANGER, STYLE_PLAYER_SPEED_OPTION } =
    usePodcastStyles();
  const { colors } = useMobileTheme();
  const { formatMessage, t } = useI18n();
  const themedStyles = useThemedStyles(styles);
  const isBusy = isStarting || action.kind === "wait";
  const usage = useUsageCapabilities();
  const isDisabled =
    isStarting ||
    action.disabled ||
    ((action.kind === "start" || action.kind === "retry") &&
      !usage.canGenerate("audio_transcription"));
  const stateLabel =
    action.kind === "open"
      ? t("podcast:transcription.action.ready")
      : action.kind === "wait"
        ? t("podcast:transcription.action.working")
        : action.kind === "retry"
          ? null
          : t("podcast:transcription.action.ai");
  const label = formatMessage(action.labelDescriptor);
  const description = formatMessage(action.descriptionDescriptor);
  const actionStyle =
    action.kind === "open"
      ? STYLE_TINT_PRIMARY
      : action.kind === "retry"
        ? STYLE_TINT_DANGER
        : STYLE_PLAYER_SPEED_OPTION;

  if (
    (action.kind === "start" || action.kind === "retry") &&
    !usage.isEnabled("audio_transcription")
  )
    return null;
  return (
    <TouchableOpacity
      testID="podcast-transcript-action"
      accessibilityRole="button"
      accessibilityLabel={t(
        stateLabel
          ? "podcast:transcription.action.a11y"
          : "podcast:transcription.action.a11yNoState",
        { label, description, state: stateLabel || undefined },
      )}
      accessibilityState={{ disabled: isDisabled, busy: isBusy }}
      disabled={isDisabled}
      onPress={() => {
        void onPress();
      }}
      className="h-11 rounded-full border flex-row items-center justify-center gap-1"
      style={[themedStyles.actionButton, actionStyle]}
    >
      <View
        testID="podcast-transcript-action-icon-slot"
        style={themedStyles.actionIconSlot}
      >
        {isBusy ? (
          <ActivityIndicator size="small" color={colors.text.primary} />
        ) : (
          <BookOpen size={18} color={colors.text.primary} />
        )}
      </View>
      <Text
        className="font-mono text-[11px] font-bold"
        style={themedStyles.primaryActionText}
        numberOfLines={1}
      >
        {label}
      </Text>
      {stateLabel ? (
        <Text className="font-mono text-[9px] font-bold uppercase text-text-muted">
          {stateLabel}
        </Text>
      ) : null}
    </TouchableOpacity>
  );
}

const styles = createThemedStyles(({ colors }) => ({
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
    color: colors.text.primary,
  },
}));
