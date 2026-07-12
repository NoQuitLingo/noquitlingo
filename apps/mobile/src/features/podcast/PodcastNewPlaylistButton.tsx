import { Plus } from "lucide-react-native";
import { StyleSheet, TouchableOpacity } from "react-native";

import { colorTokens } from "../../styles/tokens";

interface PodcastNewPlaylistButtonProps {
  onPress: () => void;
}

export function PodcastNewPlaylistButton({
  onPress,
}: PodcastNewPlaylistButtonProps) {
  return (
    <TouchableOpacity
      accessibilityLabel="Create a new playlist"
      accessibilityRole="button"
      activeOpacity={0.55}
      hitSlop={4}
      onPress={onPress}
      style={styles.button}
    >
      <Plus
        color={colorTokens.action.secondaryBg}
        size={20}
        strokeWidth={1.8}
      />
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
