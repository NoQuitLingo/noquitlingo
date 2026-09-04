import { useLocalSearchParams, useRouter } from "expo-router";
import { useI18n } from "@lumoralingo/i18n/react";
import UnifiedArticleListMobile from "../src/components/UnifiedArticleListMobile";
import { mobileRoutes } from "../src/navigation/routes";

export default function SentenceStudyEntryScreen() {
  const router = useRouter();
  const { t } = useI18n();
  const { book_id } = useLocalSearchParams<{ book_id?: string }>();

  return (
    <UnifiedArticleListMobile
      title={t("learning:sentenceStudy.title")}
      emptyText={t("reading:library.emptyStudy")}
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
