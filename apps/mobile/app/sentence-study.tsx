import { useLocalSearchParams, useRouter } from "expo-router";
import UnifiedArticleListMobile from "../src/components/UnifiedArticleListMobile";

export default function SentenceStudyEntryScreen() {
  const router = useRouter();
  const { book_id } = useLocalSearchParams<{ book_id?: string }>();

  return (
    <UnifiedArticleListMobile
      title="Sentence Study"
      emptyText="No study articles available"
      metricType="sentences"
      initialBookId={book_id ?? null}
      onArticlePress={(sourceId) =>
        router.push(`/study/${encodeURIComponent(sourceId)}` as never)
      }
    />
  );
}
