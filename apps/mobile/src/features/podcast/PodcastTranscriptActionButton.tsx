import React from "react";
import { ActivityIndicator, Text, TouchableOpacity, View } from "react-native";
import { BookOpen, BookOpenCheck } from "lucide-react-native";
import { Path } from "react-native-svg";
import { useI18n } from "@lumoralingo/i18n/react";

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
  const { STYLE_TINT_DANGER, STYLE_PLAYER_SPEED_OPTION } = usePodcastStyles();
  const { colors } = useMobileTheme();
  const { formatMessage, t } = useI18n();
  const themedStyles = useThemedStyles(styles);
  const isBusy = isStarting || action.kind === "wait";

  const isDisabled = isStarting || action.disabled;
  const isReady = action.kind === "open";
  const TranscriptIcon = isReady ? BookOpenCheck : BookOpen;
  const stateLabel =
    action.kind === "open" || action.kind === "retry"
      ? null
      : action.kind === "wait"
        ? t("podcast:transcription.action.working")
        : t("podcast:transcription.action.ai");
  const label = formatMessage(action.labelDescriptor);
  const description = formatMessage(action.descriptionDescriptor);
  const actionStyle =
    action.kind === "retry" ? STYLE_TINT_DANGER : STYLE_PLAYER_SPEED_OPTION;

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
      style={[actionStyle, themedStyles.actionButton]}
    >
      <View
        testID="podcast-transcript-action-icon-slot"
        style={themedStyles.actionIconSlot}
      >
        {isBusy ? (
          <ActivityIndicator size="small" color={colors.text.muted} />
        ) : (
          <TranscriptIcon
            size={18}
            color={isReady ? colors.action.primaryBg : colors.text.muted}
            fill="none"
            strokeWidth={1.5}
          >
            {isReady ? (
              <Path
                d="M3 5v12"
                fill="none"
                stroke={colors.action.primaryBg}
                strokeWidth={2}
                strokeLinecap="round"
              />
            ) : null}
          </TranscriptIcon>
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
    backgroundColor: "transparent",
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
