import { useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useI18n } from "@noquitlingo/i18n/react";
import { useMobileTheme } from "../../theme/mobileThemeContext";

/** Only a local persistence failure is visible; normal saves and sync are quiet. */
export function ReadingLocalSaveNotice({
  onRetry,
}: {
  onRetry: () => Promise<unknown>;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const working = useRef(false);
  const [busy, setBusy] = useState(false);
  const retry = async () => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    try {
      await onRetry();
    } catch {
      /* Keep the same domain-specific recovery, never native error text. */
    } finally {
      working.current = false;
      setBusy(false);
    }
  };
  return (
    <View style={[styles.container, { backgroundColor: colors.surface.card }]}>
      <Text
        accessibilityRole="alert"
        style={[styles.message, { color: colors.text.primary }]}
      >
        {t("content:pageProgress.localSaveFailed")}
      </Text>
      <Pressable
        accessible
        accessibilityRole="button"
        accessibilityLabel={t("reading:actions.tryAgain")}
        disabled={busy}
        onPress={() => void retry()}
        style={styles.button}
      >
        <Text style={{ color: colors.action.primaryBg }}>
          {t("reading:actions.tryAgain")}
        </Text>
      </Pressable>
    </View>
  );
}
const styles = StyleSheet.create({
  container: {
    paddingHorizontal: 16,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  message: { flex: 1, fontSize: 13, lineHeight: 19, paddingVertical: 10 },
  button: { minHeight: 44, justifyContent: "center", paddingHorizontal: 8 },
});
