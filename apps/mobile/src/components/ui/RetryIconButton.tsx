import { RefreshCw } from "lucide-react-native";
import { ActivityIndicator, StyleSheet } from "react-native";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import { StyledPressable } from "./StyledPressable";

export function RetryIconButton({
  onPress,
  busy = false,
  accessibilityLabel,
  onMediaCanvas = false,
  appearance = "plain",
  testID,
}: {
  onPress: () => void;
  busy?: boolean;
  accessibilityLabel: string;
  onMediaCanvas?: boolean;
  appearance?: "plain" | "filled";
  testID?: string;
}) {
  const { colors } = useMobileTheme();
  const filled = appearance === "filled";
  const color = filled
    ? colors.action.primaryFg
    : onMediaCanvas
      ? colors.overlay.white
      : colors.text.primary;
  return (
    <StyledPressable
      accessible
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ busy, disabled: busy }}
      disabled={busy}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => [
        styles.button,
        filled && [styles.filled, { backgroundColor: colors.action.primaryBg }],
        pressed && styles.pressed,
      ]}
    >
      {busy ? (
        <ActivityIndicator size="small" color={color} />
      ) : (
        <RefreshCw size={20} color={color} />
      )}
    </StyledPressable>
  );
}

const styles = StyleSheet.create({
  button: {
    alignItems: "center",
    flexShrink: 0,
    height: 44,
    justifyContent: "center",
    width: 44,
  },
  filled: { borderRadius: 22 },
  pressed: { opacity: 0.55 },
});
