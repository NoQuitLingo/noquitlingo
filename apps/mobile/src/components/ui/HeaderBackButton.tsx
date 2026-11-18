import { StyledPressable } from "./StyledPressable";

import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";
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
  const themedStyles = useThemedStyles(styles);

  return (
    <StyledPressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      className={className}
      style={({ pressed }) => [
        themedStyles.button,
        pressed ? themedStyles.pressed : null,
      ]}
      hitSlop={4}
      onPress={onPress}
      testID={testID}
    >
      <BackChevronIcon color={colors.text.primary} size={20} />
    </StyledPressable>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  button: {
    height: 40,
    width: 40,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 8,
    backgroundColor: colors.action.ghostBg,
  },
  pressed: {
    backgroundColor: colors.action.ghostBgHover,
  },
}));
