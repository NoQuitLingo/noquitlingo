import {
  Pressable,
  ScrollView,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { ChromeText as Text } from "../../components/ui/ChromeText";
import type { PodcastCategory } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import { createThemedStyles } from "../../theme/mobileTheme";
import { useThemedStyles } from "../../theme/mobileThemeContext";

const styles = createThemedStyles(({ colors }) => ({
  strip: { flexGrow: 0, flexShrink: 0 },
  content: { alignItems: "center", gap: 8, paddingEnd: 4 },
  chip: {
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.border.default,
    backgroundColor: colors.surface.card,
    minHeight: 36,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  selectedChip: {
    backgroundColor: colors.action.primaryBg,
    borderColor: colors.action.primaryBg,
  },
  label: {
    color: colors.text.secondary,
    fontSize: 12,
    fontWeight: "700",
    textTransform: "uppercase",
  },
  selectedLabel: { color: colors.action.primaryFg },
}));

export function PodcastDiscoveryCategories({
  categories,
  selectedSlug,
  onSelect,
  style,
}: {
  categories: readonly Pick<PodcastCategory, "slug" | "name">[];
  selectedSlug: string | null;
  onSelect: (slug: string | null) => void;
  style?: StyleProp<ViewStyle>;
}) {
  const { t } = useI18n();
  const themedStyles = useThemedStyles(styles);
  if (categories.length === 0) return null;

  return (
    <ScrollView
      testID="podcast-discovery-categories"
      horizontal
      nestedScrollEnabled
      directionalLockEnabled
      keyboardShouldPersistTaps="handled"
      showsHorizontalScrollIndicator={false}
      style={[themedStyles.strip, style]}
      contentContainerStyle={themedStyles.content}
    >
      {[
        { slug: null, name: t("podcast:discovery.allCategories") },
        ...categories,
      ].map(({ slug, name }) => {
        const selected = slug === selectedSlug;
        return (
          <Pressable
            key={slug ?? "all-categories"}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            onPress={() => onSelect(slug)}
            style={[themedStyles.chip, selected && themedStyles.selectedChip]}
          >
            <Text
              maxFontSizeMultiplier={1.7}
              style={[
                themedStyles.label,
                selected && themedStyles.selectedLabel,
              ]}
            >
              {name}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}
