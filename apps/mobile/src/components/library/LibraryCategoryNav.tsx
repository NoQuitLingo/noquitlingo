import { useCallback } from "react";
import { I18nManager, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  BookOpen,
  Headphones,
  Images,
  Radio,
  type LucideIcon,
} from "lucide-react-native";

import { mobileRoutes } from "../../navigation/routes";
import { StyledPressable } from "../ui/StyledPressable";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";

export type LibraryCategoryId = "books" | "audiobooks" | "podcasts" | "comics";

type LibraryCategory = {
  id: LibraryCategoryId;
  Icon: LucideIcon;
  messageId:
    | "navigation:dashboard.collections.reading.title"
    | "navigation:dashboard.collections.audiobook.title"
    | "navigation:dashboard.collections.podcast.title"
    | "navigation:dashboard.collections.visualReading.title";
  path: string;
};

export const MOBILE_LIBRARY_CATEGORIES: readonly LibraryCategory[] = [
  {
    id: "books",
    Icon: BookOpen,
    messageId: "navigation:dashboard.collections.reading.title",
    path: mobileRoutes.tabLibrary(),
  },
  {
    id: "audiobooks",
    Icon: Headphones,
    messageId: "navigation:dashboard.collections.audiobook.title",
    path: mobileRoutes.audiobookLibrary(),
  },
  {
    id: "podcasts",
    Icon: Radio,
    messageId: "navigation:dashboard.collections.podcast.title",
    path: mobileRoutes.podcastRoot(),
  },
  {
    id: "comics",
    Icon: Images,
    messageId: "navigation:dashboard.collections.visualReading.title",
    path: mobileRoutes.visualReadingLibrary(),
  },
];

export function LibraryCategoryNav({
  activeCategory,
}: {
  activeCategory: LibraryCategoryId;
}) {
  const router = useRouter();
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(categoryNavStyles);
  const openCategory = useCallback(
    (category: LibraryCategory) => {
      if (category.id === activeCategory) return;
      router.replace(category.path as never);
    },
    [activeCategory, router],
  );

  return (
    <View
      accessibilityLabel={t("navigation:tabs.library")}
      style={styles.shell}
      testID="mobile-library-category-nav"
    >
      <ScrollView
        horizontal
        contentContainerStyle={[
          styles.content,
          I18nManager.isRTL ? styles.contentRtl : null,
        ]}
        keyboardShouldPersistTaps="handled"
        showsHorizontalScrollIndicator={false}
      >
        {MOBILE_LIBRARY_CATEGORIES.map((category) => {
          const active = category.id === activeCategory;
          const label = t(category.messageId);
          return (
            <StyledPressable
              accessibilityLabel={label}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              disabled={active}
              key={category.id}
              onPress={() => openCategory(category)}
              style={({ pressed }) => [
                styles.category,
                active ? styles.categoryActive : styles.categoryInactive,
                pressed ? styles.categoryPressed : null,
              ]}
              testID={`mobile-library-category-${category.id}`}
            >
              <category.Icon
                color={active ? colors.action.primaryFg : colors.text.secondary}
                size={16}
              />
              <Text
                numberOfLines={1}
                style={active ? styles.labelActive : styles.labelInactive}
              >
                {label}
              </Text>
            </StyledPressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

const categoryNavStyles = createThemedStyles(({ colors }) => ({
  category: {
    alignItems: "center",
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    gap: 7,
    minHeight: 44,
    paddingHorizontal: 14,
  },
  categoryActive: {
    backgroundColor: colors.action.primaryBg,
    borderColor: colors.action.primaryBg,
  },
  categoryInactive: {
    backgroundColor: colors.surface.card,
    borderColor: colors.border.default,
  },
  categoryPressed: {
    backgroundColor: colors.surface.cardHover,
  },
  content: {
    flexDirection: "row",
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  contentRtl: {
    flexDirection: "row-reverse",
  },
  labelActive: {
    color: colors.action.primaryFg,
    fontSize: 13,
    fontWeight: "700",
  },
  labelInactive: {
    color: colors.text.secondary,
    fontSize: 13,
    fontWeight: "700",
  },
  shell: {
    backgroundColor: colors.surface.canvas,
    borderBottomColor: colors.border.default,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexShrink: 0,
  },
}));
