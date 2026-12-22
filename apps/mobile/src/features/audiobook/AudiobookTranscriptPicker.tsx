import { Modal, Pressable, ScrollView, Text, View } from "react-native";
import {
  modalSupportedOrientations,
  useModalInsets,
} from "../../components/ui/modalLayout";
import { useI18n } from "@noquitlingo/i18n/react";
import type { AudiobookTranscriptChoicesModel } from "@noquitlingo/shared";
import { Check, X } from "lucide-react-native";
import { CompactHeaderButton } from "../../components/ui/CompactHeaderButton";
import { IconButton } from "../../components/ui/IconButton";
import { rgbaToken } from "../../styles/tokens";
import { createThemedStyles } from "../../theme/mobileTheme";
import { useThemedStyles } from "../../theme/mobileThemeContext";

export function AudiobookTranscriptPicker({
  model,
  showTrigger = true,
}: {
  model: AudiobookTranscriptChoicesModel;
  showTrigger?: boolean;
}) {
  const { t, formatter } = useI18n();
  const styles = useThemedStyles(pickerStyles);
  const insets = useModalInsets(16);
  const { data, actions } = model;
  if (!data.available) return null;
  const busy = data.loading || data.saving;
  const showPagination = data.canBack || data.canNext;
  const { text, button } = styles;
  const title = t("content:transcriptChoices.title");
  return (
    <>
      {showTrigger ? (
        <CompactHeaderButton
          accessibilityLabel={title}
          testID="audiobook-transcript-picker-open"
          onPress={actions.open}
        >
          <Text numberOfLines={1} style={[text, styles.openerLabel]}>
            {title}
          </Text>
        </CompactHeaderButton>
      ) : null}
      <Modal
        supportedOrientations={modalSupportedOrientations}
        visible={data.open}
        transparent
        animationType="none"
        onRequestClose={actions.close}
      >
        <View
          accessibilityViewIsModal
          style={[
            styles.overlay,
            insets.sidePadding,
            { paddingTop: insets.top + 16, paddingBottom: insets.bottom + 16 },
          ]}
        >
          <View style={styles.sheet}>
            <View style={styles.header}>
              <Text accessibilityRole="header" style={[styles.title, text]}>
                {title}
              </Text>
              <IconButton
                accessibilityLabel={t("common:actions.close")}
                onPress={actions.close}
                icon={<X size={17} color={styles.detail.color} />}
                style={styles.closeButton}
              />
            </View>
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
              {data.page?.items.map((item) => {
                const selected =
                  data.page?.selected_publication_id === item.publication_id;
                const imported =
                  data.page?.default_publication_id === item.publication_id;
                return (
                  <Pressable
                    key={item.publication_id}
                    accessibilityRole="button"
                    accessibilityState={{ disabled: busy, selected }}
                    testID={`audiobook-transcript-choice-${item.publication_id}`}
                    disabled={busy}
                    onPress={() => void actions.choose(item.publication_id)}
                    style={[button, styles.choice]}
                  >
                    <View style={styles.choiceContent}>
                      <Text style={[text, styles.timestamp]}>
                        {formatter.formatInstant(item.created_at, {
                          dateStyle: "medium",
                          timeStyle: "short",
                        })}
                      </Text>
                      <Text style={styles.detail}>
                        <Text>
                          {t("content:transcriptChoices.segments", {
                            segments: formatter.formatNumber(
                              item.segment_count,
                            ),
                          })}
                        </Text>
                        {imported ? (
                          <>
                            {" · "}
                            <Text>
                              {t("content:transcriptChoices.importedDefault")}
                            </Text>
                          </>
                        ) : null}
                      </Text>
                    </View>
                    {selected ? (
                      <Check
                        size={18}
                        color={styles.selectedIcon.color}
                        accessibilityElementsHidden
                        importantForAccessibility="no-hide-descendants"
                      />
                    ) : null}
                  </Pressable>
                );
              })}
            </ScrollView>
            {showPagination ? (
              <View style={styles.footer}>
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
              </View>
            ) : null}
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
    alignSelf: "center",
    width: "100%",
    maxWidth: 420,
    maxHeight: "90%",
    borderRadius: 16,
    padding: 12,
    gap: 8,
    backgroundColor: colors.surface.card,
  },
  header: { alignItems: "center", flexDirection: "row", gap: 8 },
  text: { color: colors.text.primary },
  title: { flex: 1, fontSize: 18, fontWeight: "600" },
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
  openerLabel: { flexShrink: 1 },
  closeButton: { borderWidth: 0, flexShrink: 0 },
  choice: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    paddingVertical: 8,
  },
  choiceContent: { flex: 1, gap: 2 },
  timestamp: { fontWeight: "600" },
  detail: { color: colors.text.secondary, fontSize: 12 },
  selectedIcon: { color: colors.action.primaryBg },
  list: { flexShrink: 1 },
  rows: { gap: 8 },
  footer: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
}));
