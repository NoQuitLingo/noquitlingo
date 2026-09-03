import {
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";
import { useQuery } from "@tanstack/react-query";
import {
  ApiError,
  readingApi,
  type components,
  type ContentAnchor,
} from "@lumoralingo/api";
import {
  getPendingReadingProgress,
  useReadingTracker,
} from "./useReadingTracker";
import { useMemo } from "react";
import { normalizeStudyHighlights } from "../utils/collocationHighlight";
import { parseResumeAnchor } from "../utils/contentReaderMode";
import type { Collocation } from "./useCollocationLoader";
import { getActionFailureFeedback } from "../utils/actionFailureFeedback";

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

export type CollocationBootstrapEntry =
  components["schemas"]["CollocationBootstrapEntry"];
export type CollocationBootstrapSnapshot =
  components["schemas"]["CollocationBootstrapSnapshot"];
export type ReaderBootstrap = components["schemas"]["ReaderBootstrap"];

export interface ArticleReaderDiagnostics {
  bundleRequestDurationMs: number;
  collocationBootstrapRequested: boolean;
  collocationAnchorHint: number | null;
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
  if (error instanceof ApiError) return error.code;
  if (!error || typeof error !== "object") return "";
  const code = (error as { code?: unknown }).code;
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

export function getArticleReaderErrorDescriptor(
  error: unknown,
): MessageDescriptor {
  if (getArticleReaderErrorCode(error) === "epub.migration.blocked") {
    return describeMessage("reading:errors.migrationBlocked");
  }
  const status = articleReaderApiStatus(error);
  if (status === 409) {
    return describeMessage("reading:errors.preparing");
  }
  if (status === 404) {
    return describeMessage("reading:errors.notInLibrary");
  }
  return getActionFailureFeedback(error, {
    titleDescriptor: describeMessage("reading:errors.unavailableTitle"),
    messageDescriptor: describeMessage("reading:errors.loadFailed"),
  }).messageDescriptor;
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
  collocation_bootstrap?: CollocationBootstrapSnapshot;
  reader_bootstrap?: ReaderBootstrap;
  readerDiagnostics?: ArticleReaderDiagnostics;
  metadata: {
    filename: string;
    [key: string]: any;
  };
}

export function applyPendingReadingProgress(
  article: ArticleDetail,
  pendingAnchor: ContentAnchor | null,
): ArticleDetail {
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

export async function mergePendingReadingProgress(
  articleId: string,
  article: ArticleDetail,
): Promise<ArticleDetail> {
  const pendingAnchor = await getPendingReadingProgress({
    id: articleId,
    source_id: article.source_id,
    source_type: article.source_type || "epub",
  });
  return applyPendingReadingProgress(article, pendingAnchor);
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
  includeCollocationBootstrap?: boolean;
  includeSentences?: boolean;
}

export function getCollocationBootstrapAnchorHint(
  pendingAnchor: ContentAnchor | null,
): number | null {
  return pendingAnchor?.kind === "sentence" ? pendingAnchor.index : null;
}

export function inferReadingSourceType(articleId: string): string {
  const separatorIndex = articleId.indexOf(":");
  return separatorIndex > 0 ? articleId.slice(0, separatorIndex) : "epub";
}

export async function loadArticleReaderDetail(
  articleId: string,
  options: Required<
    Pick<
      UseArticleReaderOptions,
      "trackingOwner" | "includeCollocationBootstrap"
    >
  > &
    Pick<UseArticleReaderOptions, "includeSentences">,
): Promise<ArticleDetail> {
  const {
    trackingOwner,
    includeCollocationBootstrap,
    includeSentences = true,
  } = options;
  const sourceType = inferReadingSourceType(articleId);
  let pendingAnchor =
    trackingOwner === "reading"
      ? await getPendingReadingProgress({
          id: articleId,
          source_id: articleId,
          source_type: sourceType,
        })
      : null;
  let collocationAnchorHint = getCollocationBootstrapAnchorHint(pendingAnchor);
  let bundleRequestDurationMs = 0;

  const requestBundle = async (anchorHint: number | null) => {
    const requestStartedAt = Date.now();
    try {
      return (await readingApi.getArticleDetail(articleId, {
        includeCollocationBootstrap,
        collocationAnchorIndex: anchorHint ?? undefined,
        ...(includeSentences ? {} : { includeSentences: false }),
      })) as Record<string, any>;
    } finally {
      bundleRequestDurationMs += Date.now() - requestStartedAt;
    }
  };

  let raw = await requestBundle(collocationAnchorHint);
  let normalized = normalizeArticleDetail(raw);
  if (
    trackingOwner === "reading" &&
    !pendingAnchor &&
    normalized.source_id &&
    normalized.source_id !== articleId
  ) {
    pendingAnchor = await getPendingReadingProgress({
      id: articleId,
      source_id: normalized.source_id,
      source_type: normalized.source_type || sourceType,
    });
    const stableIdAnchorHint = getCollocationBootstrapAnchorHint(pendingAnchor);
    if (
      includeCollocationBootstrap &&
      stableIdAnchorHint !== null &&
      normalized.collocation_bootstrap &&
      normalized.collocation_bootstrap.anchor_index !== stableIdAnchorHint
    ) {
      // Alias resolution is the only path where the stable pending-progress key
      // becomes known after the first request. Re-read the cached bundle window
      // before publishing article data so the first native commit still uses the
      // local anchor. Canonical source ids keep the one-request fast path.
      collocationAnchorHint = stableIdAnchorHint;
      try {
        raw = await requestBundle(collocationAnchorHint);
        normalized = normalizeArticleDetail(raw);
      } catch {
        // The first bundle is already usable and collocations are decoration.
        // Drop its now-misaligned snapshot, keep local progress authoritative,
        // and let the ordinary foreground loader fill the restored window.
        delete normalized.collocation_bootstrap;
      }
    } else if (stableIdAnchorHint !== null) {
      collocationAnchorHint = stableIdAnchorHint;
    }
  }
  normalized.readerDiagnostics = {
    bundleRequestDurationMs,
    collocationBootstrapRequested: includeCollocationBootstrap,
    collocationAnchorHint,
  };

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
    ? applyPendingReadingProgress(normalized, pendingAnchor)
    : normalized;
}

export function useArticleReader(
  articleId: string,
  options: UseArticleReaderOptions = {},
) {
  const trackingOwner = options.trackingOwner ?? "reading";
  const includeCollocationBootstrap =
    options.includeCollocationBootstrap ?? false;
  const includeSentences = options.includeSentences ?? true;
  // 1. Fetch Article Data
  const query = useQuery({
    queryKey: [
      "article",
      articleId,
      trackingOwner,
      includeCollocationBootstrap ? "collocation-bootstrap" : "baseline",
      includeSentences ? "sentences" : "blocks-only",
    ],
    queryFn: () =>
      loadArticleReaderDetail(articleId, {
        trackingOwner,
        includeCollocationBootstrap,
        includeSentences,
      }),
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
      { resume_anchor?: unknown } | null | undefined;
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
    errorDescriptor: query.error
      ? getArticleReaderErrorDescriptor(query.error)
      : null,
    errorCode: query.error ? getArticleReaderErrorCode(query.error) : null,
    refetch: query.refetch,
    tracker,
  };
}
