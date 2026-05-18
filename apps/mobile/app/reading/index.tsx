import { useLocalSearchParams, useRouter } from "expo-router";
import UnifiedArticleListMobile from "../../src/components/UnifiedArticleListMobile";
import {
  buildReadingArticleRoute,
  normalizeInitialReadingBookId,
} from "../../src/features/reading/readingEntryRoute";
import { mobileRoutes } from "../../src/navigation/routes";

export default function ReadingIndexRoute() {
  const router = useRouter();
  const { book_id } = useLocalSearchParams<{ book_id?: string | string[] }>();

  return (
    <UnifiedArticleListMobile
      title="Reading"
      emptyText="No reading chapters available"
      metricType="words"
      showMarkRead
      initialBookId={normalizeInitialReadingBookId(book_id)}
      onBackPress={() => {
        if (router.canGoBack()) {
          router.back();
          return;
        }
        router.replace(mobileRoutes.tabSources({ tab: "library" }) as never);
      }}
      onArticlePress={(sourceId) =>
        router.push(buildReadingArticleRoute(sourceId) as never)
      }
    />
  );
}
