import { useI18n } from "@lumoralingo/i18n/react";
import { BookOpen } from "lucide-react";

import UnifiedArticleListView from "../../shared/UnifiedArticleListView";

interface StudyProgress {
  studied_count: number;
  total: number;
}

interface ArticleItem {
  source_id: string;
  title: string;
  preview?: string;
  status?: "completed" | "in_progress" | "not_started";
  word_count?: number;
  content_progress?: {
    anchor?: { kind: "sentence" | "page"; index: number } | null;
    current_index: number;
    total: number;
    updated_at?: string | null;
  };
  study_progress?: StudyProgress;
}

interface BookItem {
  filename?: string;
  id?: string;
  title: string;
  size_bytes: number;
}

interface ArticleListViewProps {
  selectedBook?: BookItem | null;
  articles: ArticleItem[];
  loading?: boolean;
  onBack?: () => void;
  onSelectArticle: (sourceId: string) => void;
  books?: BookItem[];
  onSelectBook: (bookId: string) => void;
}

const ArticleListView = (props: ArticleListViewProps) => {
  const { t } = useI18n();
  // Extract ID from selectedBook object if present
  const selectedBookId = props.selectedBook?.filename || props.selectedBook?.id;

  return (
    <UnifiedArticleListView
      {...props}
      title={t("learning:sentenceStudy.title")}
      icon={BookOpen}
      showSearch={true}
      showStats={true}
      // Prop Mapping
      isLoading={props.loading}
      selectedBookId={selectedBookId}
      onBookSelect={props.onSelectBook}
      onArticleSelect={props.onSelectArticle}
      onBack={props.onBack}
    />
  );
};

export default ArticleListView;
