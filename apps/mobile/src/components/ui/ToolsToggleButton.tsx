import { MoreHorizontal } from "lucide-react-native";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import { CompactHeaderButton } from "./CompactHeaderButton";

export function ToolsToggleButton({
  accessibilityLabel,
  expanded,
  onPress,
  outlined,
  testID,
}: {
  accessibilityLabel: string;
  expanded: boolean;
  onPress: () => void;
  outlined?: boolean;
  testID?: string;
}) {
  const { colors } = useMobileTheme();
  return (
    <CompactHeaderButton
      accessibilityLabel={accessibilityLabel}
      expanded={expanded}
      onPress={onPress}
      outlined={outlined}
      testID={testID}
      variant="icon"
    >
      <MoreHorizontal
        size={18}
        color={expanded ? colors.text.primary : colors.text.secondary}
      />
    </CompactHeaderButton>
  );
}
