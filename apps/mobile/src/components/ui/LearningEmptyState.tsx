import { Text, TouchableOpacity, View } from "react-native";
import { createThemedStyles } from "../../theme/mobileTheme";
import { useThemedStyles } from "../../theme/mobileThemeContext";

const styles = createThemedStyles(({ colors }) => ({
  root: { alignItems: "flex-start", gap: 8, paddingTop: 40, paddingBottom: 24 },
  title: { color: colors.text.primary, fontSize: 22, fontWeight: "700" },
  description: { color: colors.text.secondary, fontSize: 15, lineHeight: 22 },
  action: {
    minHeight: 48,
    justifyContent: "center",
    marginTop: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: colors.action.primaryBg,
    borderRadius: 14,
  },
  label: { color: colors.action.primaryFg, fontSize: 14, fontWeight: "600" },
}));

export function LearningEmptyState({
  title,
  description,
  action,
  testID,
}: {
  title: string;
  description?: string;
  action?: { label: string; onPress: () => void; testID?: string };
  testID?: string;
}) {
  const style = useThemedStyles(styles);
  return (
    <View style={style.root} testID={testID}>
      <Text accessibilityRole="header" style={style.title}>
        {title}
      </Text>
      {description ? (
        <Text style={style.description}>{description}</Text>
      ) : null}
      {action ? (
        <TouchableOpacity
          accessibilityRole="button"
          onPress={action.onPress}
          style={style.action}
          testID={action.testID}
        >
          <Text style={style.label}>{action.label}</Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}
