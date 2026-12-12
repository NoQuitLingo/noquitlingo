import React from "react";
import { ActivityIndicator, StyleSheet } from "react-native";
import { PodcastTranscriptIcon } from "./PodcastControlIcons";
import { PodcastActionButton } from "./PodcastListenLayout";
import { useI18n } from "@lumoralingo/i18n/react";

import { usePodcastStyles } from "../../components/podcast/podcastStyles";
import type { PodcastTranscriptAction } from "./transcriptionAction";
import { useMobileTheme } from "../../theme/mobileThemeContext";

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
  const { STYLE_TINT_DANGER } = usePodcastStyles();
  const { formatMessage, t } = useI18n();
  const isBusy = isStarting || action.kind === "wait";

  const isDisabled = isStarting || action.disabled;
  const isReady = action.kind === "open";
  const stateLabel =
    action.kind === "open" || action.kind === "retry"
      ? null
      : action.kind === "wait"
        ? t("podcast:transcription.action.working")
        : t("podcast:transcription.action.ai");
  const label = formatMessage(action.labelDescriptor);
  const description = formatMessage(action.descriptionDescriptor);

  return (
    <TranscriptActionButton
      testID="podcast-transcript-action"
      checked={isReady}
      busy={isBusy}
      label={label}
      statusLabel={stateLabel}
      accessibilityLabel={t(
        stateLabel
          ? "podcast:transcription.action.a11y"
          : "podcast:transcription.action.a11yNoState",
        { label, description, state: stateLabel || undefined },
      )}
      disabled={isDisabled}
      onPress={onPress}
      style={action.kind === "retry" && STYLE_TINT_DANGER}
    />
  );
}

export function TranscriptActionButton({
  testID,
  checked,
  busy,
  onPress,
  disabled = busy,
  style,
  ...labels
}: Pick<
  React.ComponentProps<typeof PodcastActionButton>,
  | "label"
  | "accessibilityLabel"
  | "statusLabel"
  | "style"
  | "testID"
  | "disabled"
> & {
  checked: boolean;
  busy: boolean;
  onPress: () => void | Promise<void>;
}) {
  const { colors } = useMobileTheme();
  return (
    <PodcastActionButton
      {...labels}
      testID={testID}
      iconSlotTestID={testID && `${testID}-icon-slot`}
      accessibilityState={{ disabled, busy }}
      disabled={disabled}
      onPress={() => void onPress()}
      style={[style, styles.outline]}
    >
      {busy ? (
        <ActivityIndicator size="small" color={colors.text.muted} />
      ) : (
        <PodcastTranscriptIcon checked={checked} />
      )}
    </PodcastActionButton>
  );
}

const styles = StyleSheet.create({
  outline: { backgroundColor: "transparent" },
});
