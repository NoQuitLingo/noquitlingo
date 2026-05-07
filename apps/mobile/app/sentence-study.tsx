import { useLocalSearchParams, useRouter } from "expo-router";
import UnifiedArticleListMobile from "../src/components/UnifiedArticleListMobile";
import { mobileRoutes } from "../src/navigation/routes";

export default function SentenceStudyEntryScreen() {
  const router = useRouter();
  const { book_id } = useLocalSearchParams<{ book_id?: string }>();

  return (
    <UnifiedArticleListMobile
      title="Sentence Study"
      emptyText="No study articles available"
      metricType="sentences"
      initialBookId={book_id ?? null}
      onBackPress={() => {
        if (router.canGoBack()) {
          router.back();
          return;
        }
        router.replace(mobileRoutes.tabSources({ tab: "library" }) as never);
      }}
      onArticlePress={(sourceId) =>
        router.push(`/study/${encodeURIComponent(sourceId)}` as never)
      }
    />
  );
}
