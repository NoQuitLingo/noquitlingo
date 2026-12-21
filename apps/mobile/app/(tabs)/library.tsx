import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocalSearchParams } from "expo-router";
import { Platform } from "react-native";
import { MobileTabScreen } from "../../src/navigation/MobileTabScreen";
import { BookOpen, Headphones, Images } from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";

import { MobileNavBackdrop } from "../../src/components/nav/MobileNavBackdrop";
import { MobileTopTabPager } from "../../src/components/ui/MobileTopTabPager";
import AudiobookLibraryScreen from "../../src/features/audiobook/screens/AudiobookLibraryScreen";
import { BooksLibraryScreen } from "../../src/features/sources/screens/BooksLibraryScreen";
import ComicLibraryScreen from "../../src/features/visual-reading/ComicLibraryScreen";
import { featureReleaseStatus } from "@lumoralingo/shared/feature-release";
import {
  useBetaFeatureReleaseReady,
  useFeatureEnabled,
} from "../../src/hooks/useFeatureEnabled";

type LibraryTabCategory = "books" | "audiobooks" | "comics";

const resolveLibraryTabCategory = (
  category: string | string[] | undefined,
): LibraryTabCategory => {
  if (category === "audiobooks" || category === "comics") return category;
  return "books";
};

const isLibraryTabCategory = (
  category: string,
): category is LibraryTabCategory =>
  category === "books" || category === "audiobooks" || category === "comics";

export default function LibraryTabRoute() {
  const { category, libraryEntry } = useLocalSearchParams<{
    category?: string | string[];
    libraryEntry?: string | string[];
  }>();
  const { t } = useI18n();
  const comicsOffered = useFeatureEnabled("comics");
  const betaReleaseReady = useBetaFeatureReleaseReady();
  const parsedCategory = resolveLibraryTabCategory(category);
  const categoryReady =
    parsedCategory !== "comics" ||
    featureReleaseStatus.comics !== "beta" ||
    betaReleaseReady;
  const requestedCategory =
    parsedCategory === "comics" && !comicsOffered ? "books" : parsedCategory;
  const [selectedCategory, setActiveCategory] =
    useState<LibraryTabCategory>(requestedCategory);
  const comicsEnabled = useFeatureEnabled(
    "comics",
    selectedCategory === "comics" ? "library-comics" : undefined,
  );
  const activeCategory =
    selectedCategory === "comics" && !comicsEnabled
      ? "books"
      : selectedCategory;
  const [navigationRequest, setNavigationRequest] = useState<{
    tab: LibraryTabCategory;
  }>();
  const requestKey = `${parsedCategory}:${typeof libraryEntry === "string" ? libraryEntry : ""}`;
  const previousRequest = useRef(categoryReady ? requestKey : null);

  useEffect(() => {
    if (!categoryReady || previousRequest.current === requestKey) return;
    // Consume each route command once. A later Beta toggle must not replay it
    // after the learner has moved to a different shelf.
    previousRequest.current = requestKey;
    setActiveCategory(requestedCategory);
    setNavigationRequest({ tab: requestedCategory });
  }, [categoryReady, requestedCategory, requestKey]);

  useEffect(() => {
    if (selectedCategory === "comics" && !comicsEnabled) {
      setActiveCategory("books");
      setNavigationRequest({ tab: "books" });
    }
  }, [comicsEnabled, selectedCategory]);

  const tabs = useMemo(
    () =>
      [
        {
          key: "books",
          label: t("navigation:dashboard.collections.reading.title"),
          Icon: BookOpen,
        },
        {
          key: "audiobooks",
          label: t("navigation:dashboard.collections.audiobook.title"),
          Icon: Headphones,
        },
        {
          key: "comics",
          label:
            featureReleaseStatus.comics === "beta"
              ? t("settings:betaFeatures.label", {
                  title: t(
                    "navigation:dashboard.collections.visualReading.title",
                  ),
                })
              : t("navigation:dashboard.collections.visualReading.title"),
          Icon: Images,
        },
      ].filter((tab) => tab.key !== "comics" || comicsEnabled),
    [t, comicsEnabled],
  );

  const handleCategoryChange = useCallback(
    (nextCategory: string) => {
      if (
        !isLibraryTabCategory(nextCategory) ||
        (nextCategory === "comics" && !comicsEnabled)
      )
        return;
      setActiveCategory(nextCategory);
    },
    [comicsEnabled],
  );

  const renderPage = useCallback(
    (tab: string) => {
      if (tab === "audiobooks") {
        return <AudiobookLibraryScreen embeddedInLibraryPager />;
      }
      if (tab === "comics") {
        return (
          <ComicLibraryScreen
            embeddedInLibraryPager
            activeInLibraryPager={activeCategory === "comics"}
          />
        );
      }
      return (
        <BooksLibraryScreen
          embeddedInLibraryPager
          activeInLibraryPager={activeCategory === "books"}
          hideBack
        />
      );
    },
    [activeCategory],
  );

  return (
    <MobileTabScreen
      preferNavigatorTopInset
      avoidBottomTabs
      testID="library-screen"
    >
      <MobileNavBackdrop />
      <MobileTopTabPager
        activeTab={activeCategory}
        mountAdjacentPages={Platform.OS !== "android"}
        navigationRequest={navigationRequest}
        onTabChange={handleCategoryChange}
        renderPage={renderPage}
        tabs={tabs}
        testIDPrefix="library"
      />
    </MobileTabScreen>
  );
}
