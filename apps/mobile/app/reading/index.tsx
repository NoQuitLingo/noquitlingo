import { useLocalSearchParams, useRouter } from "expo-router";
import UnifiedArticleListMobile from "../../src/components/UnifiedArticleListMobile";
import {
  buildReadingArticleRoute,
  normalizeInitialReadingBookId,
} from "../../src/features/reading/readingEntryRoute";

export default function ReadingIndexRoute() {
  const router = useRouter();
  const { book_id } = useLocalSearchParams<{ book_id?: string | string[] }>();

  return (
    <UnifiedArticleListMobile
      title="Reading"
      emptyText="No reading chapters available"
      metricType="words"
      initialBookId={normalizeInitialReadingBookId(book_id)}
      onArticlePress={(sourceId) =>
        router.push(buildReadingArticleRoute(sourceId) as never)
      }
    />
  );
}
