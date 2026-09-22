import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocalSearchParams } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { BookOpen, Headphones, Images } from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";

import { MobileNavBackdrop } from "../../src/components/nav/MobileNavBackdrop";
import { MobileTopTabPager } from "../../src/components/ui/MobileTopTabPager";
import AudiobookLibraryScreen from "../../src/features/audiobook/screens/AudiobookLibraryScreen";
import { BooksLibraryScreen } from "../../src/features/sources/screens/BooksLibraryScreen";
import ComicLibraryScreen from "../../src/features/visual-reading/ComicLibraryScreen";
import { useMobileTheme } from "../../src/theme/mobileThemeContext";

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
  const { category } = useLocalSearchParams<{
    category?: string | string[];
  }>();
  const { t } = useI18n();
  const { surfaces } = useMobileTheme();
  const requestedCategory = resolveLibraryTabCategory(category);
  const [activeCategory, setActiveCategory] =
    useState<LibraryTabCategory>(requestedCategory);
  const [navigationRequest, setNavigationRequest] = useState<{
    tab: LibraryTabCategory;
  }>();
  const previousRequestedCategory = useRef(requestedCategory);

  useEffect(() => {
    if (previousRequestedCategory.current === requestedCategory) return;
    previousRequestedCategory.current = requestedCategory;
    setActiveCategory(requestedCategory);
    setNavigationRequest({ tab: requestedCategory });
  }, [requestedCategory]);

  const tabs = useMemo(
    () => [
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
        label: t("navigation:dashboard.collections.visualReading.title"),
        Icon: Images,
      },
    ],
    [t],
  );

  const handleCategoryChange = useCallback((nextCategory: string) => {
    if (!isLibraryTabCategory(nextCategory)) return;
    setActiveCategory(nextCategory);
  }, []);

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
    <SafeAreaView
      className="flex-1 bg-surface-canvas"
      edges={["top", "left", "right"]}
      style={surfaces.page}
    >
      <MobileNavBackdrop />
      <MobileTopTabPager
        activeTab={activeCategory}
        mountAllPages
        navigationRequest={navigationRequest}
        onTabChange={handleCategoryChange}
        renderPage={renderPage}
        tabs={tabs}
        testIDPrefix="library"
      />
    </SafeAreaView>
  );
}
