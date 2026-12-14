import { Pressable } from "react-native";
import { ChromeText as Text } from "../../../components/ui/ChromeText";
import { ListChecks } from "lucide-react-native";
import { BackChevronIcon } from "../../../components/ui/DirectionalIcons";
import { getReadingLookupTriggerStyle } from "../readingHeader";
import { useMobileTheme } from "../../../theme/mobileThemeContext";

/** The compact edge entry used by Reading lookups and the Review chapter agenda. */
export function ReadingSideEntry({
  label,
  countLabel,
  onPress,
  expanded,
  testID,
}: {
  label: string;
  countLabel: string;
  onPress: () => void;
  expanded?: boolean;
  testID?: string;
}) {
  const { colors } = useMobileTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded }}
      onPress={onPress}
      style={[
        getReadingLookupTriggerStyle(),
        {
          alignItems: "center",
          gap: 4,
          borderWidth: 1,
          borderColor: colors.border.default,
          backgroundColor: colors.surface.card,
          minWidth: 36,
          paddingHorizontal: 8,
          paddingVertical: 8,
        },
      ]}
    >
      <ListChecks color={colors.text.secondary} size={17} />
      <Text
        maxFontSizeMultiplier={1.8}
        style={{ color: colors.text.muted, fontWeight: "700", fontSize: 10 }}
      >
        {countLabel}
      </Text>
      <BackChevronIcon color={colors.text.secondary} size={15} />
    </Pressable>
  );
}
