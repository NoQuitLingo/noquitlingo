import { useContext, type ReactNode } from "react";
import { TouchableOpacity, View } from "react-native";
import { ChromeFontScale, LayoutText as Text } from "../../components/ui/ChromeText";
import { createThemedStyles, useThemedStyles } from "../../theme";

/** Compact current-list presentation; the domain owns selection and actions. */
export function AudioCurrentListRow({
  title,
  subtitle,
  leading,
  selected,
  variant = "card",
  disabled = false,
  onSelect,
  label,
  actions,
  testID,
}: {
  title: string;
  subtitle: string;
  leading: ReactNode;
  selected: boolean;
  variant?: "card" | "plain";
  disabled?: boolean;
  onSelect: () => void;
  label?: string;
  actions?: ReactNode;
  testID?: string;
}) {
  const s = useThemedStyles(styles);
  const lines = useContext(ChromeFontScale) > 1.6 ? 2 : 1;
  return (
    <View
      testID={testID}
      style={[s.row, variant === "plain" && s.plain, selected && s.selected]}
    >
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ selected, disabled }}
        disabled={disabled}
        onPress={onSelect}
        style={s.identity}
      >
        <View style={s.leading}>{leading}</View>
        <View style={s.text}>
          <Text style={s.title} numberOfLines={lines}>
            {title}
          </Text>
          <Text style={s.subtitle} numberOfLines={lines}>
            {subtitle}
          </Text>
        </View>
      </TouchableOpacity>
      {actions && <View style={s.actions}>{actions}</View>}
    </View>
  );
}
const styles = createThemedStyles(({ colors }) => ({
  row: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.border.default,
    backgroundColor: colors.surface.canvas,
    paddingHorizontal: 12,
  },
  plain: {
    borderRadius: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    paddingHorizontal: 6,
  },
  selected: { backgroundColor: colors.surface.subtle },
  identity: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 12,
    minHeight: 64,
  },
  leading: {
    minWidth: 18,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
    marginEnd: 12,
  },
  text: { flex: 1, minWidth: 0 },
  title: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "600",
    color: colors.text.primary,
  },
  subtitle: {
    fontSize: 12,
    lineHeight: 16,
    marginTop: 2,
    color: colors.text.muted,
  },
  actions: { flexDirection: "row", alignItems: "center", marginStart: 4 },
}));
