import { useLocalSearchParams, useRouter } from "expo-router";
import { useI18n } from "@lumoralingo/i18n/react";
import { contentProgressApi, readingApi } from "@lumoralingo/api";
import UnifiedArticleListMobile, {
  type UnifiedArticleListMobileDataSource,
} from "../../src/components/UnifiedArticleListMobile";
import {
  buildReadingArticleRoute,
  normalizeInitialReadingBookId,
} from "../../src/features/reading/readingEntryRoute";
import { useReadingFlowExit } from "../../src/features/reading/useReadingFlowExit";
import { getMobileReadingCatalog } from "../../src/lib/mobileReadingCatalog";

const readingArticleListDataSource: UnifiedArticleListMobileDataSource = {
  getBooks: getMobileReadingCatalog,
  getArticles: (itemId, options) =>
    readingApi.getArticlesWithStatus(itemId, options),
  putProgress: (payload) => contentProgressApi.putProgress(payload),
};

export default function ReadingIndexRoute() {
  const router = useRouter();
  const exitReading = useReadingFlowExit();
  const { t } = useI18n();
  const { book_id } = useLocalSearchParams<{ book_id?: string | string[] }>();

  return (
    <UnifiedArticleListMobile
      title={t("reading:title")}
      emptyText={t("reading:library.emptyReading")}
      metricType="words"
      showMarkRead
      initialBookId={normalizeInitialReadingBookId(book_id)}
      dataSource={readingArticleListDataSource}
      onBackPress={exitReading}
      onArticlePress={(sourceId, sourceTitle) =>
        router.push(buildReadingArticleRoute(sourceId, sourceTitle) as never)
      }
    />
  );
}
