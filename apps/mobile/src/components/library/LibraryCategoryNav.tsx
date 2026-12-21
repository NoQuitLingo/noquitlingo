import { useCallback } from "react";
import { featureReleaseStatus } from "@lumoralingo/shared/feature-release";
import { useFeatureEnabled } from "../../hooks/useFeatureEnabled";
import { I18nManager, ScrollView, View } from "react-native";
import { ChromeText as Text } from "../ui/ChromeText";
import { useRouter } from "expo-router";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  BookOpen,
  Headphones,
  Images,
  type LucideIcon,
} from "lucide-react-native";

import { mobileRoutes } from "../../navigation/routes";
import { StyledPressable } from "../ui/StyledPressable";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";

export type LibraryCategoryId = "books" | "audiobooks" | "comics";

type LibraryCategory = {
  id: LibraryCategoryId;
  Icon: LucideIcon;
  messageId:
    | "navigation:dashboard.collections.reading.title"
    | "navigation:dashboard.collections.audiobook.title"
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
  const comicsEnabled = useFeatureEnabled(
    "comics",
    activeCategory === "comics" ? "comic-library" : undefined,
  );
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
        style={styles.tabBar}
        contentContainerStyle={[
          styles.content,
          I18nManager.isRTL ? styles.contentRtl : null,
        ]}
        keyboardShouldPersistTaps="handled"
        showsHorizontalScrollIndicator={false}
      >
        {MOBILE_LIBRARY_CATEGORIES.filter(
          (category) => category.id !== "comics" || comicsEnabled,
        ).map((category) => {
          const active = category.id === activeCategory;
          const label =
            category.id === "comics" && featureReleaseStatus.comics === "beta"
              ? t("settings:betaFeatures.label", {
                  title: t(category.messageId),
                })
              : t(category.messageId);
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
                I18nManager.isRTL ? styles.categoryRtl : null,
                pressed ? styles.categoryPressed : null,
              ]}
              testID={`mobile-library-category-${category.id}`}
            >
              <category.Icon
                color={active ? colors.text.primary : colors.text.muted}
                size={14}
              />
              <Text
                numberOfLines={1}
                style={active ? styles.labelActive : styles.labelInactive}
              >
                {label}
              </Text>
              {active ? (
                <View
                  pointerEvents="none"
                  style={styles.indicator}
                  testID={`mobile-library-category-${category.id}-indicator`}
                />
              ) : null}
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
    flexDirection: "row",
    flexShrink: 0,
    gap: 6,
    minHeight: 44,
    paddingHorizontal: 12,
  },
  categoryPressed: {
    opacity: 0.65,
  },
  categoryRtl: {
    flexDirection: "row-reverse",
  },
  content: {
    direction: "ltr",
    flexDirection: "row",
  },
  contentRtl: {
    flexDirection: "row-reverse",
  },
  indicator: {
    backgroundColor: colors.action.primaryBg,
    bottom: 0,
    height: 2,
    left: 0,
    position: "absolute",
    right: 0,
  },
  labelActive: {
    color: colors.text.primary,
    fontSize: 12,
    fontWeight: "700",
  },
  labelInactive: {
    color: colors.text.muted,
    fontSize: 12,
    fontWeight: "700",
  },
  shell: {
    flexShrink: 0,
  },
  tabBar: {
    direction: "ltr",
    flexGrow: 0,
    marginHorizontal: 16,
  },
}));
