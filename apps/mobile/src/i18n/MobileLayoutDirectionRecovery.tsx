import { reloadAppAsync } from "expo";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useI18n } from "@lumoralingo/i18n/react";

import { useMobileTheme } from "../theme";
import { reportMobileActionFailure } from "../utils/mobileActionFailure";

/** A failed native restart must not become a blank splash or another auto-reload. */
export function MobileLayoutDirectionRecovery({
  onLayout,
  reloadApp = reloadAppAsync,
}: {
  onLayout: () => void;
  reloadApp?: (reason?: string) => Promise<void>;
}) {
  const { t, direction } = useI18n();
  const { colors, surfaces } = useMobileTheme();
  const [restarting, setRestarting] = useState(false);
  const restart = async () => {
    if (restarting) return;
    setRestarting(true);
    try {
      // Only an explicit user action may retry an unapplied restart. The durable
      // guard stays in place until the next runtime verifies the native direction.
      await reloadApp("Retrying the selected LumoraLingo text direction");
    } catch (error) {
      reportMobileActionFailure(error, { operation: "app.i18n.restart" });
      setRestarting(false);
    }
  };

  return (
    <View
      testID="mobile-layout-direction-recovery"
      onLayout={onLayout}
      style={[styles.container, surfaces.page]}
    >
      <Text
        accessibilityRole="header"
        style={[
          styles.title,
          { color: colors.text.primary, writingDirection: direction },
        ]}
      >
        {t("common:recovery.title")}
      </Text>
      <Text
        style={[
          styles.message,
          { color: colors.text.secondary, writingDirection: direction },
        ]}
      >
        {t("common:recovery.message")}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: restarting, busy: restarting }}
        disabled={restarting}
        onPress={() => void restart()}
        style={[styles.button, { backgroundColor: colors.action.primaryBg }]}
      >
        <Text
          style={{
            color: colors.action.primaryFg,
            writingDirection: direction,
          }}
        >
          {t("common:recovery.action")}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: "center",
    paddingHorizontal: 24,
    paddingVertical: 24,
    gap: 16,
  },
  title: { fontSize: 22, fontWeight: "600" },
  message: { fontSize: 16, lineHeight: 24 },
  button: {
    minHeight: 44,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
});
