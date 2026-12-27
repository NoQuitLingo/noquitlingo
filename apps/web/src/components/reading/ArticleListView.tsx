import UnifiedArticleListView from "../shared/UnifiedArticleListView";
import { BookOpen } from "lucide-react";
import type { EpubTocItem } from "@noquitlingo/shared";
import { useI18n } from "@noquitlingo/i18n/react";

interface StudyProgress {
  studied_count: number;
  total: number;
}

interface ReadingProgress {
  anchor?: { kind: "sentence" | "page"; index: number } | null;
  current_index: number;
  total: number;
  updated_at?: string | null;
}

interface ArticleItem {
  source_id: string;
  index?: number;
  title: string;
  preview?: string;
  status?: "completed" | "in_progress" | "not_started";
  sentence_count?: number;
  word_count?: number;
  progress_total?: number;
  progress_unit?: string;
  content_progress?: ReadingProgress;
  study_progress?: StudyProgress;
  reading_progress?: ReadingProgress;
}

interface BookItem {
  filename?: string;
  id?: string;
  title: string;
  size_bytes: number;
}

interface ArticleListViewProps {
  articles: ArticleItem[];
  toc?: EpubTocItem[];
  totalArticleCount?: number;
  isLoading?: boolean;
  books?: BookItem[];
  selectedBookFilename?: string;
  onBookSelect: (bookId: string) => void;
  onBack?: () => void;
  onArticleClick: (sourceId: string) => void;
  onArticleMarkRead?: (article: ArticleItem) => void | Promise<void>;
  markingReadSourceIds?: Set<string>;
  onLoadMore?: () => void;
  isLoadingMore?: boolean;
  hasMore?: boolean;
}

const ArticleListView = (props: ArticleListViewProps) => {
  const { t } = useI18n();
  return (
    <UnifiedArticleListView
      {...props}
      title={t("reading:modeTitle")}
      icon={BookOpen}
      showSearch={true}
      showStats={true}
      showModeLabel={false}
      // Map Reading Mode specific props to Unified props if names differ
      // ReadingMode passes: articles, isLoading, books, selectedBookFilename, onBookSelect, onArticleClick
      selectedBookId={props.selectedBookFilename}
      onArticleSelect={props.onArticleClick}
      onArticleMarkRead={props.onArticleMarkRead}
      markingReadSourceIds={props.markingReadSourceIds}
    />
  );
};

export default ArticleListView;
