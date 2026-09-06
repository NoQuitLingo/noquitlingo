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
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: colors.border.subtle,
  },
  back: {
    width: 44,
    height: 44,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border.default,
    backgroundColor: "transparent",
    alignItems: "center",
    justifyContent: "center",
  },
  progress: {
    flexDirection: "row",
    flexWrap: "wrap",
    flexShrink: 1,
    justifyContent: "flex-end",
    alignItems: "center",
    gap: 10,
  },
  caption: { color: colors.text.secondary, fontSize: 10, lineHeight: 16 },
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
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("learning:sentenceReview.backToHub")}
        onPress={onBack}
        style={s.back}
      >
        <BackArrowIcon size={16} color={colors.text.secondary} />
      </Pressable>
      <View style={s.progress}>
        <Text style={s.caption}>
          {t("learning:sentenceReview.cardPosition", {
            current: formatter.formatNumber(currentIndex + 1),
            total: formatter.formatNumber(queueLength),
          })}
        </Text>
        <Text style={s.caption}>
          {t("learning:sentenceReview.pendingCount", {
            count: formatter.formatNumber(queueLength),
          })}
        </Text>
      </View>
    </View>
  );
}
