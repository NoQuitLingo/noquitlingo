import React from "react";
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
  const actionLabel = t(
    nextValue === "show"
      ? "player:transcript.showA11y"
      : "player:transcript.maskA11y",
  );

  return (
    <CompactHeaderButton
      accessibilityLabel={actionLabel}
      testID="player-transcript-visibility-toggle"
      variant="icon"
      onPress={() => onChange(nextValue)}
    >
      {nextValue === "show" ? (
        <Eye size={18} color={colors.text.secondary} />
      ) : (
        <EyeOff size={18} color={colors.text.secondary} />
      )}
    </CompactHeaderButton>
  );
}
