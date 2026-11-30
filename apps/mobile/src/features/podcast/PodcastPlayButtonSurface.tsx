import { ActivityIndicator, StyleSheet } from "react-native";
import { StyledPressable } from "../../components/ui/StyledPressable";
import { Pause, Play, RefreshCw } from "lucide-react-native";
import { usePodcastStyles } from "../../components/podcast/podcastStyles";
import { useMobileTheme } from "../../theme";
import { StateTransition } from "../../components/ui/StateTransition";

export function PodcastPlayButtonSurface({
  isPlaying,
  isBuffering = false,
  showRetry = false,
  disabled = false,
  size = 80,
  appearance = "disc",
  label,
  onPress,
}: {
  isPlaying: boolean;
  isBuffering?: boolean;
  showRetry?: boolean;
  disabled?: boolean;
  size?: number;
  appearance?: "disc" | "bare";
  label: string;
  onPress: () => void;
}) {
  const { colors } = useMobileTheme();
  const { STYLE_PLAYER_PRIMARY_BUTTON } = usePodcastStyles();
  const bare = appearance === "bare";
  const ink = bare ? colors.text.primary : colors.text.inverse;
  const iconSize = Math.round(size * (bare ? 0.63 : 0.4));
  return (
    <StyledPressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, busy: isBuffering }}
      style={({ pressed }) => [
        styles.button,
        { width: size, height: size },
        !bare && { borderRadius: size / 2 },
        !bare && STYLE_PLAYER_PRIMARY_BUTTON,
        pressed &&
          !disabled &&
          (bare
            ? styles.barePressed
            : { backgroundColor: colors.action.primaryBgPressed }),
        // Initializing and native buffering share one visual loading state.
        // Keep the tap/accessibility guard without a grey-to-black flash.
        disabled && !isBuffering ? { opacity: 0.5 } : null,
      ]}
    >
      <StateTransition
        stateKey={
          isBuffering
            ? "buffering"
            : showRetry
              ? "retry"
              : isPlaying
                ? "playing"
                : "paused"
        }
        animate={!isBuffering}
      >
        {isBuffering ? (
          <ActivityIndicator color={ink} />
        ) : showRetry ? (
          <RefreshCw color={ink} size={iconSize} />
        ) : isPlaying ? (
          <Pause color={ink} size={iconSize} fill={ink} />
        ) : (
          <Play
            color={ink}
            size={iconSize}
            fill={ink}
            className={bare ? undefined : "ml-1"}
          />
        )}
      </StateTransition>
    </StyledPressable>
  );
}

const styles = StyleSheet.create({
  barePressed: { opacity: 0.55 },
  button: {
    alignItems: "center",
    justifyContent: "center",
  },
});
