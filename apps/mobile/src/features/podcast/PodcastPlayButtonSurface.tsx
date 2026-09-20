import { ActivityIndicator, TouchableOpacity } from "react-native";
import { Pause, Play } from "lucide-react-native";
import { usePodcastStyles } from "../../components/podcast/podcastStyles";
import { useMobileTheme } from "../../theme";

export function PodcastPlayButtonSurface({
  isPlaying,
  isBuffering = false,
  disabled = false,
  label,
  onPress,
}: {
  isPlaying: boolean;
  isBuffering?: boolean;
  disabled?: boolean;
  label: string;
  onPress: () => void;
}) {
  const { colors } = useMobileTheme();
  const { STYLE_PLAYER_PRIMARY_BUTTON } = usePodcastStyles();
  return (
    <TouchableOpacity
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, busy: isBuffering }}
      className="w-20 h-20 rounded-full items-center justify-center"
      style={STYLE_PLAYER_PRIMARY_BUTTON}
    >
      {isBuffering ? (
        <ActivityIndicator color={colors.text.inverse} />
      ) : isPlaying ? (
        <Pause
          color={colors.text.inverse}
          size={32}
          fill={colors.text.inverse}
        />
      ) : (
        <Play
          color={colors.text.inverse}
          size={32}
          fill={colors.text.inverse}
          className="ml-1"
        />
      )}
    </TouchableOpacity>
  );
}
