import {
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";
import { ApiError, type components } from "@lumoralingo/api";
import { normalizeStudyHighlights } from "./collocationHighlight";
import { getActionFailureFeedback } from "./actionFailureFeedback";
import type { SourceTextLayout } from "./sourceTextLayout";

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

export interface ContentBlock extends SourceTextLayout {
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
  core_revision?: string;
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
  /** Live chapter lookup membership; absent on older servers and offline core. */
  lookupTerms?: string[];
  unclearSentenceMap?: Record<number, any>;
  collocation_bootstrap?: CollocationBootstrapSnapshot;
  reader_bootstrap?: ReaderBootstrap;
  readerDiagnostics?: ArticleReaderDiagnostics;
  metadata: {
    filename: string;
    [key: string]: any;
  };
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
  const { studyHighlightMap, studyWordSet, studyPhraseSet } =
    normalizeStudyHighlights(
      raw.studyHighlightSet || raw.study_highlights || [],
    );
  normalized.studyHighlightSet = studyHighlightMap;
  normalized.studyWordSet = studyWordSet;
  normalized.studyPhraseSet = studyPhraseSet;
  if (!raw.highlightSet && Array.isArray(raw.highlights)) {
    const fallbackMap: Record<string, number> = {};
    for (const word of raw.highlights) {
      if (typeof word !== "string") continue;
      const key = word.toLowerCase().trim();
      if (key) fallbackMap[key] = 1;
    }
    normalized.highlightSet = fallbackMap;
  }
  if (!raw.unclearSentenceMap && Array.isArray(raw.unclear_sentences)) {
    normalized.unclearSentenceMap = Object.fromEntries(
      raw.unclear_sentences.map((entry) => [entry.sentence_index, entry]),
    );
  }
  return normalized;
}

export type ArticleReaderTrackingOwner = "reading" | "review";

export interface ArticleReaderOptions {
  trackingOwner?: ArticleReaderTrackingOwner;
  includeCollocationBootstrap?: boolean;
  includeSentences?: boolean;
}
