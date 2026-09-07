import {
  ActivityIndicator,
  Pressable,
  Text,
  TouchableOpacity,
} from "react-native";
import { Flag, Pause, Play } from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";

import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";

const primaryControlStyles = createThemedStyles(({ colors }) => ({
  button: { backgroundColor: colors.action.primaryBg },
  label: { color: colors.action.primaryFg },
}));

export function PodcastMarkButton({ onPress }: { onPress: () => void }) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(primaryControlStyles);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("player:hotkeys.markUnclear")}
      onPress={onPress}
      className="h-9 flex-1 rounded-lg flex-row items-center justify-center gap-1.5"
      style={styles.button}
    >
      <Flag
        testID="podcast-mark-icon"
        size={14}
        color={colors.action.primaryFg}
      />
      <Text className="text-[10px] font-bold uppercase" style={styles.label}>
        {t("player:actions.mark")}
      </Text>
    </Pressable>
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
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(primaryControlStyles);
  return (
    <TouchableOpacity
      accessibilityLabel={t(
        isPlaying ? "player:actions.pauseAudio" : "player:actions.playAudio",
      )}
      accessibilityRole="button"
      accessibilityState={{ disabled, busy: isBusy }}
      className="w-14 h-14 rounded-full items-center justify-center"
      style={styles.button}
      onPress={onPress}
      disabled={disabled}
    >
      {isBusy ? (
        <ActivityIndicator
          testID="player-play-busy"
          size="small"
          color={colors.action.primaryFg}
        />
      ) : isPlaying ? (
        <Pause
          testID="player-pause-icon"
          size={22}
          color={colors.action.primaryFg}
        />
      ) : (
        <Play
          testID="player-play-icon"
          size={22}
          color={colors.action.primaryFg}
        />
      )}
    </TouchableOpacity>
  );
}
