import React from "react";
import { Pressable, Text, type StyleProp, type ViewStyle } from "react-native";
import { Eye, EyeOff } from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";

import { useMobileTheme } from "../../theme/mobileThemeContext";
import type { MobileTranscriptVisibility } from "./mobileUnifiedPlayerLayout";

export function PodcastTranscriptVisibilityButton({
  value,
  onChange,
  style,
}: {
  value: MobileTranscriptVisibility;
  onChange: (value: MobileTranscriptVisibility) => void;
  style?: StyleProp<ViewStyle>;
}) {
  const { t } = useI18n();
  const { colors, nativeWindFallbacks } = useMobileTheme();
  const nextValue: MobileTranscriptVisibility =
    value === "mask" ? "show" : "mask";
  const buttonLabel = t(
    nextValue === "show" ? "player:transcript.show" : "player:transcript.mask",
  );
  const actionLabel = t(
    nextValue === "show"
      ? "player:transcript.showA11y"
      : "player:transcript.maskA11y",
  );

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={actionLabel}
      testID="player-transcript-visibility-toggle"
      hitSlop={4}
      onPress={() => onChange(nextValue)}
      className="h-9 shrink-0 flex-row items-center justify-center gap-1.5 rounded-lg border border-border-default bg-surface-card px-2.5"
      style={[nativeWindFallbacks.borderDefault, style]}
    >
      {nextValue === "show" ? (
        <Eye size={14} color={colors.text.secondary} />
      ) : (
        <EyeOff size={14} color={colors.text.secondary} />
      )}
      <Text
        className="text-text-secondary text-[9px] font-bold uppercase"
        numberOfLines={1}
      >
        {buttonLabel}
      </Text>
    </Pressable>
  );
}
