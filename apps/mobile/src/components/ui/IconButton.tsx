import { TouchableOpacity } from "react-native";
import type { ReactNode } from "react";
import type { ViewStyle } from "react-native";
import { useMobileTheme } from "../../theme/mobileThemeContext";

interface IconButtonProps {
  accessibilityLabel: string;
  icon: ReactNode;
  onPress: () => void;
  disabled?: boolean;
  className?: string;
  style?: ViewStyle | ViewStyle[];
}

export function IconButton({
  accessibilityLabel,
  icon,
  onPress,
  disabled,
  className,
  style,
}: IconButtonProps) {
  const { surfaces } = useMobileTheme();

  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: Boolean(disabled) }}
      onPress={onPress}
      disabled={disabled}
      className={`h-9 w-9 items-center justify-center rounded-lg border bg-surface-raised ${
        disabled ? "opacity-50" : ""
      } ${className || ""}`.trim()}
      style={[surfaces.elevatedCard, style].flat()}
    >
      {icon}
    </TouchableOpacity>
  );
}
