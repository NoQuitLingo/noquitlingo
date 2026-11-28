import React from "react";
import { Text } from "react-native";
import { Eye, EyeOff } from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";

import { CompactHeaderButton } from "../../components/ui/CompactHeaderButton";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import type { MobileTranscriptVisibility } from "./mobileUnifiedPlayerLayout";

export function PodcastTranscriptVisibilityButton({
  value,
  onChange,
}: {
  value: MobileTranscriptVisibility;
  onChange: (value: MobileTranscriptVisibility) => void;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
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
    <CompactHeaderButton
      accessibilityLabel={actionLabel}
      testID="player-transcript-visibility-toggle"
      onPress={() => onChange(nextValue)}
    >
      {nextValue === "show" ? (
        <Eye size={14} color={colors.text.secondary} />
      ) : (
        <EyeOff size={14} color={colors.text.secondary} />
      )}
      <Text
        className="shrink text-text-secondary text-[9px] font-bold uppercase"
        numberOfLines={1}
      >
        {buttonLabel}
      </Text>
    </CompactHeaderButton>
  );
}
