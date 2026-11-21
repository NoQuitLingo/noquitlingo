import { StyledPressable } from "./StyledPressable";
import type { ReactNode } from "react";
import type { ViewStyle } from "react-native";
import { createThemedStyles } from "../../theme/mobileTheme";
import { useThemedStyles } from "../../theme/mobileThemeContext";

interface IconButtonProps {
  accessibilityLabel: string;
  icon: ReactNode;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  className?: string;
  style?: ViewStyle | ViewStyle[];
  testID?: string;
}

export function IconButton({
  accessibilityLabel,
  icon,
  onPress,
  disabled,
  busy,
  className,
  style,
  testID,
}: IconButtonProps) {
  const themedStyles = useThemedStyles(styles);

  return (
    <StyledPressable
      accessible
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: Boolean(disabled), busy }}
      onPress={onPress}
      disabled={disabled}
      hitSlop={4}
      className={className}
      testID={testID}
      style={({ pressed }) => [
        themedStyles.button,
        pressed && !disabled ? themedStyles.pressed : null,
        style,
        disabled ? themedStyles.disabled : null,
      ]}
    >
      {icon}
    </StyledPressable>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  button: {
    alignItems: "center",
    justifyContent: "center",
    height: 36,
    width: 36,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border.default,
    backgroundColor: colors.surface.raised,
  },
  pressed: {
    backgroundColor: colors.surface.raisedHover,
  },
  disabled: {
    opacity: 0.5,
  },
}));
