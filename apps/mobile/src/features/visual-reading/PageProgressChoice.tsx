import { useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useI18n } from "@noquitlingo/i18n/react";
import { useMobileTheme } from "../../theme/mobileThemeContext";

export function PageProgressChoice({
  conflict,
  onChoose,
}: {
  conflict: { localPage: number; remotePage: number } | null;
  onChoose(choice: "local" | "remote"): Promise<unknown>;
}) {
  const { t, formatter } = useI18n();
  const { colors } = useMobileTheme();
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!conflict) return null;
  const choose = async (choice: "local" | "remote") => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setFailed(false);
    try {
      await onChoose(choice);
    } catch {
      setFailed(true);
    } finally {
      busy.current = false;
      setPending(false);
    }
  };
  return (
    <View style={[styles.container, { backgroundColor: colors.surface.card }]}>
      <Text style={[styles.title, { color: colors.text.primary }]}>
        {t("content:pageProgress.chooseTitle")}
      </Text>
      <View style={styles.actions}>
        {(["local", "remote"] as const).map((choice) => (
          <Pressable
            key={choice}
            accessibilityRole="button"
            disabled={pending}
            onPress={() => void choose(choice)}
            style={[
              styles.button,
              {
                borderColor: colors.border.default,
                opacity: pending ? 0.5 : 1,
              },
            ]}
          >
            <Text style={{ color: colors.text.primary }}>
              {t(
                choice === "local"
                  ? "content:pageProgress.localChoice"
                  : "content:pageProgress.remoteChoice",
                {
                  page: formatter.formatNumber(
                    (choice === "local"
                      ? conflict.localPage
                      : conflict.remotePage) + 1,
                  ),
                },
              )}
            </Text>
          </Pressable>
        ))}
      </View>
      {failed ? (
        <Text accessibilityRole="alert" style={{ color: colors.text.primary }}>
          {t("content:pageProgress.choiceFailed")}
        </Text>
      ) : null}
    </View>
  );
}
const styles = StyleSheet.create({
  container: { padding: 12, gap: 8 },
  title: { fontSize: 14, fontWeight: "600" },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  button: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
  },
});
