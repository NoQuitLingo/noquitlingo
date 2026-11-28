import { SlidersHorizontal } from "lucide-react-native";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import { CompactHeaderButton } from "./CompactHeaderButton";

export function ToolsToggleButton({
  accessibilityLabel,
  expanded,
  onPress,
  testID,
}: {
  accessibilityLabel: string;
  expanded: boolean;
  onPress: () => void;
  testID?: string;
}) {
  const { colors } = useMobileTheme();
  return (
    <CompactHeaderButton
      accessibilityLabel={accessibilityLabel}
      expanded={expanded}
      onPress={onPress}
      testID={testID}
      variant="icon"
    >
      <SlidersHorizontal
        size={15}
        color={expanded ? colors.text.primary : colors.text.secondary}
      />
    </CompactHeaderButton>
  );
}
