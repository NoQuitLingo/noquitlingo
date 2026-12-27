import { ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { ContentUploadKind } from "@noquitlingo/api";
import type { ContentUploadDestinationChoice } from "@noquitlingo/shared";
import { useI18n } from "@noquitlingo/i18n/react";
import { NativeBottomSheet } from "../../components/ui/NativeBottomSheet";
import { StyledPressable } from "../../components/ui/StyledPressable";
import { createThemedStyles } from "../../theme/mobileTheme";
import { useThemedStyles } from "../../theme/mobileThemeContext";

const labels = {
  reading: "sources:library.title",
  comic: "content:comic.title",
  audiobook: "content:audiobook.title",
} as const;

export function MobileContentUploadDestinationSheet({
  choices,
  canConfirm,
  onChoose,
  onConfirm,
  onCancel,
}: {
  choices: readonly ContentUploadDestinationChoice[];
  canConfirm: boolean;
  onChoose: (id: number, destination: ContentUploadKind) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const styles = useThemedStyles(sheetStyles);
  const insets = useSafeAreaInsets();
  return (
    <NativeBottomSheet
      visible={choices.length > 0}
      onDismiss={onCancel}
      maxDynamicHeightRatio={0.8}
    >
      <View
        style={[styles.content, { paddingBottom: Math.max(insets.bottom, 16) }]}
      >
        <Text accessibilityRole="header" style={styles.title}>
          {t("sources:uploads.destination.title")}
        </Text>
        <Text style={styles.message}>
          {t("sources:uploads.destination.message")}
        </Text>
        <ScrollView style={styles.list} contentContainerStyle={styles.choices}>
          {choices.map((choice) => (
            <View key={choice.id} style={styles.choice}>
              <Text style={styles.name}>{choice.name}</Text>
              <View
                accessibilityRole="radiogroup"
                accessibilityLabel={choice.name}
                style={styles.row}
              >
                {choice.destinations.map((destination) => (
                  <StyledPressable
                    key={destination}
                    accessibilityRole="radio"
                    accessibilityLabel={t(labels[destination])}
                    accessibilityState={{
                      checked: choice.selected === destination,
                    }}
                    onPress={() => onChoose(choice.id, destination)}
                    style={[
                      styles.option,
                      choice.selected === destination && styles.selected,
                    ]}
                  >
                    <Text
                      style={
                        choice.selected === destination
                          ? styles.selectedText
                          : styles.name
                      }
                    >
                      {t(labels[destination])}
                    </Text>
                  </StyledPressable>
                ))}
              </View>
            </View>
          ))}
        </ScrollView>
        <View style={styles.footer}>
          <StyledPressable
            accessibilityRole="button"
            onPress={onCancel}
            style={styles.option}
          >
            <Text style={styles.name}>{t("common:actions.cancel")}</Text>
          </StyledPressable>
          <StyledPressable
            accessibilityRole="button"
            accessibilityState={{ disabled: !canConfirm }}
            disabled={!canConfirm}
            onPress={onConfirm}
            style={[
              styles.option,
              styles.selected,
              !canConfirm && styles.disabled,
            ]}
          >
            <Text style={styles.selectedText}>{t("common:actions.add")}</Text>
          </StyledPressable>
        </View>
      </View>
    </NativeBottomSheet>
  );
}

const sheetStyles = createThemedStyles(({ colors }) => ({
  content: { paddingHorizontal: 20, flexShrink: 1 },
  title: {
    color: colors.text.primary,
    fontSize: 18,
    fontWeight: "700" as const,
  },
  message: { color: colors.text.secondary, marginTop: 8, marginBottom: 16 },
  list: { flexShrink: 1 },
  choices: { gap: 16 },
  choice: { gap: 8 },
  name: { color: colors.text.primary, fontSize: 14 },
  row: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 8 },
  option: {
    borderWidth: 1,
    borderColor: colors.border.default,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    minHeight: 44,
    justifyContent: "center" as const,
  },
  selected: {
    backgroundColor: colors.action.primaryBg,
    borderColor: colors.action.primaryBg,
  },
  selectedText: {
    color: colors.action.primaryFg,
    fontSize: 14,
    fontWeight: "600" as const,
  },
  disabled: { opacity: 0.45 },
  footer: {
    flexDirection: "row" as const,
    justifyContent: "flex-end" as const,
    gap: 12,
    paddingTop: 16,
  },
}));
