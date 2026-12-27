import { useLocalSearchParams, useRouter } from "expo-router";
import { useI18n } from "@noquitlingo/i18n/react";
import { authService, contentProgressApi, readingApi } from "@noquitlingo/api";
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
  async putProgress(payload) {
    const revision = payload.document_revision;
    if (!revision) return contentProgressApi.putProgress(payload);

    // Use the rendered directory's revision, not a replacement chapter that
    // happens to have the same ordinal when this mark reaches the server.
    const isCurrent = authService.captureRuntimeGuard();
    const { source_id, anchor } = payload;
    const resolved = await contentProgressApi.resolveReadingProgress({
      source_type: "epub",
      source_id,
      anchor,
    });
    if (
      !isCurrent() ||
      resolved.source_id !== source_id ||
      resolved.document_revision !== revision ||
      resolved.anchor.kind !== anchor.kind ||
      resolved.anchor.index !== anchor.index
    ) {
      throw new Error("Reading chapter changed before it could be marked read");
    }
    return contentProgressApi.replayReadingProgress({
      source_type: "epub",
      source_id,
      anchor,
      document_revision: revision,
      content_version: resolved.content_version,
      progress_version: resolved.progress_version,
    });
  },
};

export default function ReadingIndexRoute() {
  const router = useRouter();
  const exitReading = useReadingFlowExit();
  const { t } = useI18n();
  const { book_id } = useLocalSearchParams<{ book_id?: string | string[] }>();

  return (
    <UnifiedArticleListMobile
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
