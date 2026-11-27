import { SlidersHorizontal } from "lucide-react-native";
import { Pressable, type StyleProp, type ViewStyle } from "react-native";

import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";

export function ToolsToggleButton({
  accessibilityLabel,
  expanded,
  onPress,
  style,
  testID,
}: {
  accessibilityLabel: string;
  expanded: boolean;
  onPress: () => void;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  return (
    <Pressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={{ expanded }}
      hitSlop={4}
      onPress={onPress}
      style={[themedStyles.button, style]}
      testID={testID}
    >
      <SlidersHorizontal
        size={15}
        color={expanded ? colors.text.primary : colors.text.secondary}
      />
    </Pressable>
  );
}

const styles = createThemedStyles(({ surfaces }) => ({
  button: {
    ...surfaces.card,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    minHeight: 36,
    width: 36,
    borderRadius: 8,
    borderWidth: 1,
  },
}));
