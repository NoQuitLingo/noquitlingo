import { Plus } from "lucide-react-native";
import { StyleSheet, TouchableOpacity } from "react-native";
import { useI18n } from "@lumoralingo/i18n/react";

import { useMobileTheme } from "../../theme/mobileThemeContext";
interface PodcastNewPlaylistButtonProps {
  onPress: () => void;
}

export function PodcastNewPlaylistButton({
  onPress,
}: PodcastNewPlaylistButtonProps) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  return (
    <TouchableOpacity
      accessibilityLabel={t("podcast:playlists.createNewA11y")}
      accessibilityRole="button"
      activeOpacity={0.55}
      hitSlop={4}
      onPress={onPress}
      style={styles.button}
    >
      <Plus color={colors.action.secondaryBg} size={20} strokeWidth={1.8} />
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  button: {
    alignItems: "center",
    height: 36,
    justifyContent: "center",
    marginRight: 8,
    width: 34,
  },
});
