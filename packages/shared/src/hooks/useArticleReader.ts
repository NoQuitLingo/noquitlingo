import { useQuery } from "@tanstack/react-query";
import { ApiError, readingApi } from "@lumoralingo/api";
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

const ARTICLE_READER_MAX_RETRIES = 2;

const articleReaderApiStatus = (error: unknown): number | null => {
  if (error instanceof ApiError) return error.status;
  if (error && typeof error === "object") {
    const status = (error as { status?: unknown }).status;
    return typeof status === "number" && Number.isFinite(status)
      ? status
      : null;
  }
  return null;
};

export const getArticleReaderErrorCode = (error: unknown): string => {
  if (!error || typeof error !== "object") return "";
  const details = (error as { details?: unknown }).details;
  if (!details || typeof details !== "object") return "";
  const code = (details as { code?: unknown }).code;
  return typeof code === "string" ? code.trim() : "";
};

export function shouldRetryArticleReaderRequest(
  failureCount: number,
  error: unknown,
): boolean {
  if (failureCount >= ARTICLE_READER_MAX_RETRIES) return false;
  const status = articleReaderApiStatus(error);
  if (status === null) return true;
  if (status === 408 || status === 409 || status === 429) return true;
  return status >= 500;
}

export function getArticleReaderErrorMessage(error: unknown): string {
  if (getArticleReaderErrorCode(error) === "epub_migration_blocked") {
    return "Saved reading and review positions are being migrated. Your learning data is preserved; try this book again after indexing finishes.";
  }
  const status = articleReaderApiStatus(error);
  if (status === 409) {
    return "This book is still being prepared. Please try again shortly.";
  }
  if (status === 404) {
    return "This book is not available in the current library.";
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }
  return "This book could not be loaded. Please try again.";
}

export interface ArticleDetail {
  id: number | string;
  title: string;
  author: string;
  content: string;
  created_at: string;
  updated_at: string;
  book_code: string;
  source_type?: string;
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
    source_type: article.source_type || "epub",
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

export type ArticleReaderTrackingOwner = "reading" | "review";

export interface UseArticleReaderOptions {
  trackingOwner?: ArticleReaderTrackingOwner;
}

export function useArticleReader(
  articleId: string,
  options: UseArticleReaderOptions = {},
) {
  const trackingOwner = options.trackingOwner ?? "reading";
  // 1. Fetch Article Data
  const query = useQuery({
    queryKey: ["article", articleId, trackingOwner],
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

      return trackingOwner === "reading"
        ? mergePendingReadingProgress(articleId, normalized)
        : normalized;
    },
    enabled: !!articleId,
    retry: shouldRetryArticleReaderRequest,
    retryDelay: (attemptIndex) => Math.min(1000 * 2 ** attemptIndex, 4000),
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
    sourceType: article?.source_type || "epub",
    initialProgressSuppressed,
    enabled: trackingOwner === "reading",
  });

  return {
    article,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    error: query.error ? getArticleReaderErrorMessage(query.error) : null,
    errorCode: query.error ? getArticleReaderErrorCode(query.error) : null,
    refetch: query.refetch,
    tracker,
  };
}
