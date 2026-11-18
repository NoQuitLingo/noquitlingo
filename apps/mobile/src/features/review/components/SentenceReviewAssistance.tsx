import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { useI18n } from "@lumoralingo/i18n/react";

import { SimpleMarkdown } from "../../../components/SimpleMarkdown";
import { ForwardArrowIcon } from "../../../components/ui/DirectionalIcons";
import { createThemedStyles } from "../../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";

const styles = createThemedStyles(({ colors }) => ({
  dock: {
    marginTop: 12,
    padding: 20,
    gap: 12,
    backgroundColor: colors.surface.card,
    borderWidth: 1,
    borderColor: colors.border.subtle,
    borderTopStartRadius: 26,
    borderTopEndRadius: 26,
    borderBottomStartRadius: 12,
    borderBottomEndRadius: 12,
  },
  segments: { flexDirection: "row", gap: 6 },
  segment: {
    flex: 1,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.surface.subtle,
  },
  segmentDone: { backgroundColor: colors.action.primaryBg },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    flexWrap: "wrap",
  },
  title: {
    color: colors.text.muted,
    fontSize: 12,
    lineHeight: 18,
    fontWeight: "400",
  },
  caption: { color: colors.text.secondary, fontSize: 12, lineHeight: 18 },
  markdown: { color: colors.text.secondary, fontSize: 14, lineHeight: 23 },
  english: { direction: "ltr", writingDirection: "ltr", textAlign: "left" },
  rtl: { direction: "rtl", writingDirection: "rtl", textAlign: "right" },
  loading: { paddingVertical: 16, alignItems: "center" },
  footer: {
    borderTopWidth: 1,
    borderTopColor: colors.border.subtle,
    paddingTop: 12,
    gap: 8,
  },
  row: { flexDirection: "row", gap: 10 },
  action: {
    flex: 1,
    minHeight: 52,
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 8,
    gap: 4,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: colors.border.default,
    backgroundColor: colors.surface.card,
  },
  primary: {
    backgroundColor: colors.action.primaryBg,
    borderColor: colors.action.primaryBg,
  },
  actionText: {
    color: colors.text.primary,
    fontSize: 13,
    lineHeight: 19,
    fontWeight: "600",
    textAlign: "center",
  },
  primaryText: { color: colors.action.primaryFg },
  meta: { color: colors.text.muted, fontSize: 11, lineHeight: 16 },
  skip: { minHeight: 44, alignItems: "center", justifyContent: "center" },
  disabled: { opacity: 0.5 },
}));

export function SentenceReviewHelpPanel({
  helpContent,
  helpStage,
  isLoadingHelp,
  explanationDirection = "ltr",
}: {
  helpContent: string;
  helpStage: number;
  isLoadingHelp: boolean;
  explanationDirection?: "ltr" | "rtl";
}) {
  const { colors } = useMobileTheme();
  const { t, formatter } = useI18n();
  const s = useThemedStyles(styles);
  const stage = Math.min(4, Math.max(1, helpStage));
  const stageLabel = t("learning:sentenceAssistance.stageProgress", {
    stage: formatter.formatNumber(stage),
    total: formatter.formatNumber(4),
  });
  const direction =
    stage >= 4 && explanationDirection === "rtl" ? s.rtl : s.english;
  return (
    <View
      style={s.dock}
      testID="sentence-review-help-dock"
      accessibilityState={{ busy: isLoadingHelp }}
    >
      <View
        style={s.segments}
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel={t("learning:sentenceAssistance.analysis")}
        accessibilityValue={{ min: 1, max: 4, now: stage, text: stageLabel }}
      >
        {[1, 2, 3, 4].map((number) => (
          <View
            key={number}
            style={[s.segment, number <= stage && s.segmentDone]}
          />
        ))}
      </View>
      <View style={s.header}>
        <Text style={s.title}>{t("learning:sentenceAssistance.analysis")}</Text>
        <Text style={s.caption}>{stageLabel}</Text>
      </View>
      {isLoadingHelp && !helpContent ? (
        <View style={s.loading}>
          <ActivityIndicator
            color={colors.text.primary}
            accessibilityLabel={stageLabel}
          />
        </View>
      ) : (
        <View style={direction}>
          <SimpleMarkdown compact style={[s.markdown, direction]}>
            {helpContent}
          </SimpleMarkdown>
        </View>
      )}
    </View>
  );
}

export function SentenceReviewHelpActions({
  helpStage,
  isSubmitting,
  onHelpResponse,
  onSkipHelp,
}: {
  helpStage: number;
  isSubmitting: boolean;
  onHelpResponse: (remembered: boolean) => void;
  onSkipHelp: () => void;
}) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const s = useThemedStyles(styles);
  return (
    <View style={s.footer}>
      <View style={s.row}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("learning:sentenceReview.stillUnclear")}
          disabled={isSubmitting}
          onPress={() => onHelpResponse(false)}
          style={[s.action, isSubmitting && s.disabled]}
        >
          <Text style={s.actionText}>
            {t("learning:sentenceReview.stillUnclear")}
          </Text>
          <Text style={s.meta}>
            {t(
              helpStage >= 4
                ? "learning:sentenceReview.next"
                : "learning:sentenceReview.nextStage",
            )}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("learning:sentenceReview.understandNow")}
          disabled={isSubmitting}
          onPress={() => onHelpResponse(true)}
          style={[s.action, s.primary, isSubmitting && s.disabled]}
        >
          <Text style={[s.actionText, s.primaryText]}>
            {t("learning:sentenceReview.understandNow")}
          </Text>
          <ForwardArrowIcon size={14} color={colors.action.primaryFg} />
        </Pressable>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("learning:sentenceReview.skipForNow")}
        disabled={isSubmitting}
        onPress={onSkipHelp}
        style={[s.skip, isSubmitting && s.disabled]}
      >
        <Text style={s.meta}>{t("learning:sentenceReview.skipForNow")}</Text>
      </Pressable>
    </View>
  );
}
