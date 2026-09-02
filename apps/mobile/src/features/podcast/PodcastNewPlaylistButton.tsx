import { Plus } from "lucide-react-native";
import { StyleSheet, TouchableOpacity } from "react-native";

import { useMobileTheme } from "../../theme/mobileThemeContext";
interface PodcastNewPlaylistButtonProps {
  onPress: () => void;
}

export function PodcastNewPlaylistButton({
  onPress,
}: PodcastNewPlaylistButtonProps) {
  const { colors } = useMobileTheme();
  return (
    <TouchableOpacity
      accessibilityLabel="Create a new playlist"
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
