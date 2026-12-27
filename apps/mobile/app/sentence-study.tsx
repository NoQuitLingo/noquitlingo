import { useLocalSearchParams, useRouter } from "expo-router";
import { useI18n } from "@noquitlingo/i18n/react";
import { contentProgressApi, readingApi } from "@noquitlingo/api";
import UnifiedArticleListMobile, {
  type UnifiedArticleListMobileDataSource,
} from "../src/components/UnifiedArticleListMobile";
import { mobileRoutes } from "../src/navigation/routes";
import { getMobileReadingCatalog } from "../src/lib/mobileReadingCatalog";

const studyArticleListDataSource: UnifiedArticleListMobileDataSource = {
  getBooks: getMobileReadingCatalog,
  getArticles: (itemId, options) =>
    readingApi.getArticlesWithStatus(itemId, {
      ...options,
      mode: "sentence_study",
    }),
  putProgress: (payload) => contentProgressApi.putProgress(payload),
};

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
      dataSource={studyArticleListDataSource}
      onBackPress={() => {
        if (router.canGoBack()) {
          router.back();
          return;
        }
        router.replace(mobileRoutes.tabLibrary() as never);
      }}
      onArticlePress={(sourceId) =>
        router.push(`/study/${encodeURIComponent(sourceId)}` as never)
      }
    />
  );
}
