import { Pressable } from "react-native";

import { useMobileTheme } from "../../theme/mobileThemeContext";
import { BackChevronIcon } from "./DirectionalIcons";

interface HeaderBackButtonProps {
  accessibilityLabel: string;
  className?: string;
  onPress: () => void;
  testID?: string;
}

export function HeaderBackButton({
  accessibilityLabel,
  className,
  onPress,
  testID,
}: HeaderBackButtonProps) {
  const { colors } = useMobileTheme();

  return (
    <Pressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      className={`h-10 w-10 items-center justify-center active:opacity-60 ${className ?? ""}`.trim()}
      hitSlop={4}
      onPress={onPress}
      testID={testID}
    >
      <BackChevronIcon color={colors.text.primary} size={20} />
    </Pressable>
  );
}
