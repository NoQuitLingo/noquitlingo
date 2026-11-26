import { Modal, Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useI18n } from "@lumoralingo/i18n/react";
import type { AudiobookTranscriptChoicesModel } from "@lumoralingo/shared";
import { rgbaToken } from "../../styles/tokens";
import { createThemedStyles } from "../../theme/mobileTheme";
import { useThemedStyles } from "../../theme/mobileThemeContext";

export function AudiobookTranscriptPicker({
  model,
}: {
  model: AudiobookTranscriptChoicesModel;
}) {
  const { t, formatter } = useI18n();
  const styles = useThemedStyles(pickerStyles);
  const insets = useSafeAreaInsets();
  const { data, actions } = model;
  if (!data.available) return null;
  const busy = data.loading || data.saving;
  const showPagination = data.canBack || data.canNext;
  const { text, button } = styles;
  return (
    <>
      <Pressable
        accessibilityRole="button"
        testID="audiobook-transcript-picker-open"
        onPress={actions.open}
        style={[button, styles.headerButton]}
      >
        <Text numberOfLines={1} style={text}>
          {t("content:transcriptChoices.title")}
        </Text>
      </Pressable>
      <Modal
        visible={data.open}
        transparent
        animationType="none"
        onRequestClose={actions.close}
      >
        <View
          accessibilityViewIsModal
          style={[
            styles.overlay,
            { paddingTop: insets.top + 16, paddingBottom: insets.bottom + 16 },
          ]}
        >
          <View style={styles.sheet}>
            <Text accessibilityRole="header" style={[styles.title, text]}>
              {t("content:transcriptChoices.title")}
            </Text>
            <Text style={text}>{t("content:transcriptChoices.scope")}</Text>
            <ScrollView style={styles.list} contentContainerStyle={styles.rows}>
              {busy ? (
                <Text accessibilityLiveRegion="polite" style={text}>
                  {t("common:status.loading")}
                </Text>
              ) : null}
              {data.error ? (
                <View accessibilityLiveRegion="polite" style={styles.rows}>
                  <Text accessibilityRole="alert" style={text}>
                    {t(`content:transcriptChoices.${data.error}`)}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    onPress={actions.retry}
                    style={button}
                  >
                    <Text style={text}>{t("common:actions.retry")}</Text>
                  </Pressable>
                </View>
              ) : null}
              {data.page && !data.page.items.length ? (
                <Text style={text}>{t("content:transcriptChoices.empty")}</Text>
              ) : null}
              {data.page?.items.map((item) => (
                <Pressable
                  key={item.publication_id}
                  accessibilityRole="button"
                  accessibilityState={{
                    disabled: busy,
                    selected:
                      data.page?.selected_publication_id ===
                      item.publication_id,
                  }}
                  testID={`audiobook-transcript-choice-${item.publication_id}`}
                  disabled={busy}
                  onPress={() => void actions.choose(item.publication_id)}
                  style={button}
                >
                  <Text style={text}>
                    {formatter.formatInstant(item.created_at, {
                      dateStyle: "medium",
                      timeStyle: "short",
                    })}
                  </Text>
                  <Text style={text}>
                    {t("content:transcriptChoices.segments", {
                      segments: formatter.formatNumber(item.segment_count),
                    })}
                  </Text>
                  {data.page?.selected_publication_id ===
                  item.publication_id ? (
                    <Text style={text}>
                      {t("content:transcriptChoices.selected")}
                    </Text>
                  ) : null}
                  {data.page?.default_publication_id === item.publication_id ? (
                    <Text style={text}>
                      {t("content:transcriptChoices.importedDefault")}
                    </Text>
                  ) : null}
                </Pressable>
              ))}
            </ScrollView>
            <View style={styles.footer}>
              {showPagination ? (
                <>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ disabled: busy || !data.canBack }}
                    disabled={busy || !data.canBack}
                    onPress={actions.back}
                    style={button}
                  >
                    <Text style={text}>{t("common:actions.back")}</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ disabled: busy || !data.canNext }}
                    disabled={busy || !data.canNext}
                    onPress={actions.next}
                    style={button}
                  >
                    <Text style={text}>
                      {t("content:transcriptChoices.next")}
                    </Text>
                  </Pressable>
                </>
              ) : null}
              <Pressable
                accessibilityRole="button"
                onPress={actions.close}
                style={[button, styles.closeButton]}
              >
                <Text style={text}>{t("common:actions.close")}</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </>
  );
}
const pickerStyles = createThemedStyles(({ colors }) => ({
  overlay: {
    flex: 1,
    justifyContent: "center",
    paddingHorizontal: 16,
    backgroundColor: rgbaToken(colors.overlay.scrimRgb, 0.55),
  },
  sheet: {
    maxHeight: "90%",
    borderRadius: 16,
    padding: 16,
    gap: 12,
    backgroundColor: colors.surface.card,
  },
  text: { color: colors.text.primary },
  title: { fontSize: 18, fontWeight: "600" },
  button: {
    minHeight: 44,
    borderColor: colors.border.default,
    backgroundColor: colors.surface.card,
    borderWidth: 1,
    borderRadius: 8,
    paddingVertical: 10,
    paddingHorizontal: 12,
    justifyContent: "center",
    gap: 4,
  },
  headerButton: { paddingVertical: 0, flexShrink: 1 },
  closeButton: { marginStart: "auto" },
  list: { flexShrink: 1 },
  rows: { gap: 8 },
  footer: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
}));
