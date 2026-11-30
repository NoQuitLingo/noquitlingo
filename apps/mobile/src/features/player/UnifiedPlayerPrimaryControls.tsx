import { Text } from "react-native";
import { Flag } from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import { StyledPressable } from "../../components/ui/StyledPressable";
import { PodcastPlayButtonSurface } from "../podcast/PodcastPlayButtonSurface";

import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";

const primaryControlStyles = createThemedStyles(({ colors }) => ({
  button: { backgroundColor: colors.action.primaryBg },
  pressed: { backgroundColor: colors.action.primaryBgPressed },
  label: { color: colors.action.primaryFg },
}));

export function PodcastMarkButton({ onPress }: { onPress: () => void }) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(primaryControlStyles);
  return (
    <StyledPressable
      accessibilityRole="button"
      accessibilityLabel={t("player:hotkeys.markUnclear")}
      onPress={onPress}
      className="h-9 flex-1 rounded-lg flex-row items-center justify-center gap-1.5"
      style={({ pressed }) => [styles.button, pressed ? styles.pressed : null]}
    >
      <Flag
        testID="podcast-mark-icon"
        size={14}
        color={colors.action.primaryFg}
      />
      <Text className="text-[10px] font-bold uppercase" style={styles.label}>
        {t("player:actions.mark")}
      </Text>
    </StyledPressable>
  );
}

export function UnifiedPlayerPlayButton({
  isPlaying,
  isBusy,
  disabled,
  onPress,
}: {
  isPlaying: boolean;
  isBusy: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const { t } = useI18n();
  return (
    <PodcastPlayButtonSurface
      isPlaying={isPlaying}
      isBuffering={isBusy}
      disabled={disabled}
      label={t(
        isPlaying ? "player:actions.pauseAudio" : "player:actions.playAudio",
      )}
      onPress={onPress}
    />
  );
}
