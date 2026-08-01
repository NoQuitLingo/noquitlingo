import { useQuery } from "@tanstack/react-query";
import { readingApi } from "@lumoralingo/api";
import {
  getPendingReadingProgress,
  useReadingTracker,
} from "./useReadingTracker";
import { useMemo } from "react";
import { normalizeStudyHighlights } from "../utils/collocationHighlight";
import { parseResumeAnchor } from "../utils/contentReaderMode";

// Types (Mirrored from Mobile/Web)
export interface ContentInlineSpan {
  kind: string;
  start: number;
  end: number;
  attributes?: Record<string, string>;
}

export interface ContentSentenceSpan {
  start: number;
  end: number;
}

export interface ContentBlock {
  type: "paragraph" | "heading" | "image" | "subtitle" | "horizontal_rule";
  block_id?: string;
  anchor_id?: string;
  page_index?: number;
  image_width?: number;
  image_height?: number;
  text?: string;
  sentences?: string[];
  sentence_spans?: ContentSentenceSpan[];
  inline_spans?: ContentInlineSpan[];
  semantic_role?: string;
  white_space?: "normal" | "pre";
  list_kind?: "unordered" | "ordered";
  list_level?: number;
  list_index?: number;
  level?: number;
  image_path?: string;
  alt?: string;
  caption?: string;
}

export interface ArticleDetail {
  id: number | string;
  title: string;
  author: string;
  content: string;
  created_at: string;
  updated_at: string;
  book_code: string;
  source_id?: string;
  status: "not_started" | "in_progress" | "completed";
  blocks: ContentBlock[];
  sentence_count: number;
  word_count: number;
  highlightSet?: Record<string, number>;
  studyHighlightSet?: Record<string, boolean>;
  studyWordSet?: Set<string>;
  studyPhraseSet?: Set<string>;
  highlights?: string[];
  study_highlights?: string[];
  unclearSentenceMap?: Record<number, any>;
  metadata: {
    filename: string;
    [key: string]: any;
  };
}

export async function mergePendingReadingProgress(
  articleId: string,
  article: ArticleDetail,
): Promise<ArticleDetail> {
  const pendingAnchor = await getPendingReadingProgress({
    id: articleId,
    source_id: article.source_id,
    source_type:
      (article as ArticleDetail & { source_type?: string }).source_type ||
      "epub",
  });
  if (!pendingAnchor) {
    return article;
  }

  const metadata = article.metadata || { filename: "" };

  return {
    ...article,
    metadata: {
      ...metadata,
      resume_anchor: pendingAnchor,
    },
  };
}

export function resolveReadingTrackerArticleId(
  routeArticleId: string,
  article?: ArticleDetail | null,
): string {
  return String(
    article?.source_id || article?.id || routeArticleId || "",
  ).trim();
}

export function normalizeArticleDetail(
  raw: Record<string, any>,
): ArticleDetail {
  const normalized = { ...raw } as ArticleDetail;
  if (typeof raw.content !== "string" && typeof raw.full_text === "string") {
    normalized.content = raw.full_text;
  }
  const canonicalSourceId = String(raw.source_id || raw.id || "").trim();
  if (canonicalSourceId) {
    normalized.source_id = canonicalSourceId;
  }
  return normalized;
}

export function useArticleReader(articleId: string) {
  // 1. Fetch Article Data
  const query = useQuery({
    queryKey: ["article", articleId],
    queryFn: async () => {
      const raw = (await readingApi.getArticleDetail(articleId)) as Record<
        string,
        any
      >;

      const normalized = normalizeArticleDetail(raw);

      // Normalize study highlights from backend payload (legacy: study_highlights[]).
      const studyHighlightsSource =
        raw.studyHighlightSet || raw.study_highlights || [];
      const { studyHighlightMap, studyWordSet, studyPhraseSet } =
        normalizeStudyHighlights(studyHighlightsSource);

      normalized.studyHighlightSet = studyHighlightMap;
      normalized.studyWordSet = studyWordSet;
      normalized.studyPhraseSet = studyPhraseSet;

      // Normalize vocabulary highlight map if backend returns a plain string list.
      if (!raw.highlightSet && Array.isArray(raw.highlights)) {
        const fallbackMap: Record<string, number> = {};
        raw.highlights.forEach((word: unknown) => {
          if (typeof word === "string") {
            const key = word.toLowerCase().trim();
            if (key) fallbackMap[key] = 1;
          }
        });
        normalized.highlightSet = fallbackMap;
      }

      return mergePendingReadingProgress(articleId, normalized);
    },
    enabled: !!articleId,
  });

  const article = query.data;
  const trackerArticleId = useMemo(
    () => resolveReadingTrackerArticleId(articleId, article),
    [article, articleId],
  );
  const initialProgressSuppressed = useMemo(() => {
    const metadata = article?.metadata as
      | { resume_anchor?: unknown }
      | null
      | undefined;
    const anchor = parseResumeAnchor({ metadata: metadata ?? null });
    return Boolean(anchor && anchor.index > 0);
  }, [article?.metadata]);

  // 2. Prepare Sentences for Tracker
  const sentences = useMemo(() => {
    if (!article?.blocks) return [];
    const s: string[] = [];
    article.blocks.forEach((block) => {
      if (block.type === "paragraph" && block.sentences) {
        s.push(...block.sentences);
      }
    });
    return s;
  }, [article]);

  // 3. Initialize Tracker
  const tracker = useReadingTracker({
    articleId: trackerArticleId,
    articleTitle: article?.title || "",
    sentences,
    sourceType: "epub", // Assuming EPUB for now
    initialProgressSuppressed,
  });

  return {
    article,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    error: query.error ? (query.error as Error).message : null,
    refetch: query.refetch,
    tracker,
  };
}
