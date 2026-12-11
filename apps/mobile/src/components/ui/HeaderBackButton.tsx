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
  compact?: boolean;
  onPress: () => void;
  onMediaCanvas?: boolean;
  testID?: string;
}

export function HeaderBackButton({
  accessibilityLabel,
  className,
  compact = false,
  onPress,
  onMediaCanvas = false,
  testID,
}: HeaderBackButtonProps) {
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);

  return (
    <StyledPressable
      accessible
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      className={className}
      style={({ pressed }) => [
        themedStyles.button,
        compact && themedStyles.compact,
        pressed &&
          (onMediaCanvas ? themedStyles.mediaPressed : themedStyles.pressed),
      ]}
      hitSlop={compact ? 6 : 4}
      onPress={onPress}
      testID={testID}
    >
      <BackChevronIcon
        color={onMediaCanvas ? colors.overlay.white : colors.text.primary}
        size={20}
      />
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
  compact: { width: 32, height: 32 },
  pressed: {
    backgroundColor: colors.action.ghostBgHover,
  },
  mediaPressed: { opacity: 0.55 },
}));
