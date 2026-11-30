import { useI18n } from "@lumoralingo/i18n/react";
import { Pressable, Text, View } from "react-native";

import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { ExpoSettingsSwitch } from "../settings/ExpoSettingsControls";

export function PodcastReplayControls({
  count,
  onCountChange,
  revealOnFinal,
  onRevealOnFinalChange,
}: {
  count: number;
  onCountChange: (count: number) => void;
  revealOnFinal: boolean;
  onRevealOnFinalChange: (value: boolean) => void;
}) {
  const { t, formatter } = useI18n();
  const { colors, nativeWindFallbacks } = useMobileTheme();
  const styles = useThemedStyles(replayStyles);
  const replayLabel = t("player:session.replayAfterMark");
  const revealLabel = t("player:session.revealFinal");

  return (
    <>
      <View className="flex-row items-center justify-between gap-3">
        <Text className="flex-1 text-text-primary text-xs font-semibold">
          {replayLabel}
        </Text>
        <ExpoSettingsSwitch
          label={replayLabel}
          onValueChange={(enabled) => onCountChange(enabled ? 2 : 0)}
          testID="player-replay-after-mark-switch"
          value={count > 0}
        />
      </View>
      <View className="mt-1 flex-row gap-1.5">
        {[1, 2, 3, 4, 5].map((option) => (
          <Pressable
            key={option}
            accessibilityRole="button"
            accessibilityLabel={t("player:session.replayCountA11y", {
              count: option,
            })}
            accessibilityState={{ selected: count === option }}
            onPress={() => onCountChange(option)}
            className="h-8 flex-1 rounded-lg border border-border-default items-center justify-center"
            style={nativeWindFallbacks.borderDefault}
          >
            <Text
              className="text-[10px] font-bold"
              style={count === option ? styles.selected : styles.unselected}
            >
              ×{formatter.formatNumber(option)}
            </Text>
          </Pressable>
        ))}
      </View>
      <View
        className="my-2 h-px bg-border-default"
        style={{ backgroundColor: colors.border.default }}
      />
      <View className="flex-row items-center justify-between gap-3">
        <Text className="flex-1 text-text-primary text-xs font-semibold">
          {revealLabel}
        </Text>
        <ExpoSettingsSwitch
          disabled={count <= 0}
          label={revealLabel}
          onValueChange={onRevealOnFinalChange}
          testID="player-reveal-final-switch"
          value={revealOnFinal}
        />
      </View>
    </>
  );
}

const replayStyles = createThemedStyles(({ colors }) => ({
  selected: { color: colors.text.primary },
  unselected: { color: colors.text.secondary },
}));
