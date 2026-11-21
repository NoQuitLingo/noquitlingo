import { RefreshCw } from "lucide-react-native";
import { ActivityIndicator, StyleSheet } from "react-native";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import { StyledPressable } from "./StyledPressable";

export function RetryIconButton({
  onPress,
  busy = false,
  accessibilityLabel,
  onMediaCanvas = false,
  testID,
}: {
  onPress: () => void;
  busy?: boolean;
  accessibilityLabel: string;
  onMediaCanvas?: boolean;
  testID?: string;
}) {
  const { colors } = useMobileTheme();
  const color = onMediaCanvas ? colors.overlay.white : colors.text.primary;
  return (
    <StyledPressable
      accessible
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ busy, disabled: busy }}
      disabled={busy}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => [styles.button, pressed && styles.pressed]}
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
  pressed: { opacity: 0.55 },
});
