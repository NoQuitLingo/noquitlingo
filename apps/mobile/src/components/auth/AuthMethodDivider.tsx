import { StyleSheet, Text, View } from "react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import { useMobileTheme } from "../../theme/mobileThemeContext";

export function AuthMethodDivider() {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const rule = [styles.rule, { backgroundColor: colors.border.default }];
  return (
    <View style={styles.separator}>
      <View style={rule} />
      <Text style={{ color: colors.text.muted, fontSize: 13 }}>
        {t("auth:social.or")}
      </Text>
      <View style={rule} />
    </View>
  );
}

const styles = StyleSheet.create({
  separator: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 3,
  },
  rule: { height: StyleSheet.hairlineWidth, flex: 1 },
});
