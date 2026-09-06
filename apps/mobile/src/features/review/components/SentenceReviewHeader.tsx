import { Pressable, Text, View } from "react-native";
import { useI18n } from "@lumoralingo/i18n/react";

import { BackArrowIcon } from "../../../components/ui/DirectionalIcons";
import { createThemedStyles } from "../../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";

const styles = createThemedStyles(({ colors }) => ({
  header: {
    borderBottomWidth: 1,
    borderBottomColor: colors.border.subtle,
    flexShrink: 0,
  },
  row: {
    width: "100%",
    maxWidth: 768,
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  back: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: "transparent",
    alignItems: "center",
    justifyContent: "center",
  },
  identity: { flex: 1, gap: 4 },
  title: {
    color: colors.text.primary,
    fontSize: 16,
    lineHeight: 22,
    fontWeight: "600",
  },
  progress: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 12,
    rowGap: 2,
  },
  caption: {
    color: colors.text.secondary,
    fontSize: 12,
    lineHeight: 18,
    fontVariant: ["tabular-nums"],
  },
  pending: { color: colors.text.muted },
}));

export function SentenceReviewHeader({
  currentIndex,
  queueLength,
  onBack,
}: {
  currentIndex: number;
  queueLength: number;
  onBack: () => void;
}) {
  const { t, formatter } = useI18n();
  const { colors } = useMobileTheme();
  const s = useThemedStyles(styles);
  return (
    <View style={s.header} testID="sentence-review-header">
      <View style={s.row}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("learning:sentenceReview.backToHub")}
          onPress={onBack}
          style={s.back}
          android_ripple={{ color: colors.surface.card }}
        >
          <BackArrowIcon size={18} color={colors.text.secondary} />
        </Pressable>
        <View style={s.identity}>
          <Text accessibilityRole="header" style={s.title}>
            {t("learning:sentenceReview.title")}
          </Text>
          {queueLength > 0 ? (
            <View style={s.progress}>
              <Text style={s.caption}>
                {t("learning:sentenceReview.cardPosition", {
                  current: formatter.formatNumber(currentIndex + 1),
                  total: formatter.formatNumber(queueLength),
                })}
              </Text>
              <Text style={[s.caption, s.pending]}>
                {t("learning:sentenceReview.pendingCount", {
                  count: formatter.formatNumber(
                    Math.max(0, queueLength - currentIndex),
                  ),
                })}
              </Text>
            </View>
          ) : null}
        </View>
      </View>
    </View>
  );
}
