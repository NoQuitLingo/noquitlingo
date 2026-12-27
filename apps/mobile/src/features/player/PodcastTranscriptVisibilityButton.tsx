import React from "react";
import type { PressableProps } from "react-native";
import { Eye, EyeOff } from "lucide-react-native";
import { useI18n } from "@noquitlingo/i18n/react";

import { CompactHeaderButton } from "../../components/ui/CompactHeaderButton";
import { StyledPressable } from "../../components/ui/StyledPressable";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import type { MobileTranscriptVisibility } from "./mobileUnifiedPlayerLayout";

export function PodcastTranscriptVisibilityButton({
  value,
  onChange,
  style,
}: {
  value: MobileTranscriptVisibility;
  onChange: (value: MobileTranscriptVisibility) => void;
  style?: PressableProps["style"];
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const nextValue: MobileTranscriptVisibility =
    value === "mask" ? "show" : "mask";
  const actionLabel = t(
    nextValue === "show"
      ? "player:transcript.showA11y"
      : "player:transcript.maskA11y",
  );

  const Icon = nextValue === "show" ? Eye : EyeOff;
  const buttonProps = {
    accessibilityLabel: actionLabel,
    testID: "player-transcript-visibility-toggle",
    onPress: () => onChange(nextValue),
    children: <Icon size={18} color={colors.text.secondary} />,
  };

  return style ? (
    <StyledPressable
      {...buttonProps}
      accessible
      accessibilityRole="button"
      style={style}
    />
  ) : (
    <CompactHeaderButton {...buttonProps} variant="icon" />
  );
}
