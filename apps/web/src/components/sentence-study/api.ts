/**
 * Sentence Study API Client
 * Unified API calls for the SentenceStudy module.
 */
import { authFetch, apiGet, apiPost } from "../../api/auth";
import {
  readingApi,
  sentenceStudyApi as sharedSentenceStudyApi,
} from "@lumoralingo/api";
import { epubStudyCatalogResource } from "@lumoralingo/shared/client-cache";
import {
  getLocalDataRuntime,
  readLocalResource,
  snapshotLocalResource,
} from "@lumoralingo/shared/local-data";
import { getWebClientCache } from "../../lib/webClientCache";
import { setLexicalMastery } from "../../api/client";
import {
  isLearningLanguage,
  lexicalFields,
  type LearningLanguage,
} from "@lumoralingo/language-core";
import type { ExplainWordPayload } from "@lumoralingo/shared";
import { dictionaryApi } from "../../api/dictionary";
import { contentProgressAdapter } from "../../utils/contentProgressAdapter";
import { reportWebActionFailure } from "../../utils/actionFailureReporting";
import {
  getReadingBundle,
  getReadingCatalog,
  getReadingUnitsWithStatus,
} from "../../utils/readingContentAdapter";
import {
  getDesktopRuntimeInfo,
  isDesktopRuntime,
  loadDesktopSettingsSnapshot,
  type DesktopSettingsSnapshot,
} from "../../utils/desktopBridge";

const BASE_URL = "";

export function getSentenceStudySourceType(sourceId?: string | null): string {
  const normalized = (sourceId || "").trim();
  const separatorIndex = normalized.indexOf(":");
  if (separatorIndex <= 0) {
    return "epub";
  }
  return normalized.slice(0, separatorIndex);
}

export function getSentenceStudyItemId(
  sourceId?: string | null,
): string | null {
  const normalized = (sourceId || "").trim();
  const parts = normalized.split(":");
  return parts.length >= 3 && parts[1] ? parts[1] : null;
}

async function getDesktopLocalSentenceStudySettings(): Promise<DesktopSettingsSnapshot | null> {
  if (!isDesktopRuntime()) {
    return null;
  }
  return loadDesktopSettingsSnapshot();
}

async function shouldUseDesktopLocalSentenceStudy(
  settings?: DesktopSettingsSnapshot | null,
): Promise<boolean> {
  const snapshot =
    settings === undefined
      ? await getDesktopLocalSentenceStudySettings()
      : settings;
  if (snapshot?.desktopRuntimeMode !== "local-only") {
    return false;
  }
  try {
    const runtimeInfo = await getDesktopRuntimeInfo();
    return (
      runtimeInfo?.backendMode === "managed" ||
      runtimeInfo?.backendMode === "sidecar"
    );
  } catch {
    return true;
  }
}

export const sentenceStudyApi = {
  getProgress: sharedSentenceStudyApi.getProgress,

  async getContentProgress(sourceId: string) {
    const settings = await getDesktopLocalSentenceStudySettings();
    return contentProgressAdapter.getProgress(
      getSentenceStudySourceType(sourceId),
      sourceId,
      settings,
    );
  },

  async putContentProgress(sourceId: string, sentenceIndex: number) {
    const settings = await getDesktopLocalSentenceStudySettings();
    return contentProgressAdapter.putProgress(
      {
        source_type: getSentenceStudySourceType(sourceId),
        source_id: sourceId,
        anchor: { kind: "sentence", index: sentenceIndex },
      },
      settings,
    );
  },

  async postContentActivity(
    sourceId: string,
    localDate: string,
    activeSecondsDelta: number,
  ) {
    const settings = await getDesktopLocalSentenceStudySettings();
    return contentProgressAdapter.postActivity(
      {
        source_type: getSentenceStudySourceType(sourceId),
        source_id: sourceId,
        mode: "sentence_study",
        local_date: localDate,
        active_seconds_delta: activeSecondsDelta,
      },
      settings,
    );
  },

  recordLearning: sharedSentenceStudyApi.recordLearning,
  recordReviewEvidence: sharedSentenceStudyApi.recordReviewEvidence,

  async getBooks(options?: { refresh?: boolean }) {
    const settings = await getDesktopLocalSentenceStudySettings();
    if (await shouldUseDesktopLocalSentenceStudy(settings)) {
      return getReadingCatalog(settings);
    }
    const runtime = getLocalDataRuntime(getWebClientCache());
    if (!runtime) throw new Error("Local data unavailable");
    return readLocalResource(
      runtime,
      snapshotLocalResource("library", epubStudyCatalogResource(authFetch)),
      options,
    );
  },

  async getArticles(itemId?: string) {
    const settings = await getDesktopLocalSentenceStudySettings();
    if (await shouldUseDesktopLocalSentenceStudy(settings)) {
      return getReadingUnitsWithStatus(itemId || "", undefined, settings);
    }
    return readingApi.getArticlesWithStatus(itemId, {
      mode: "sentence_study",
    });
  },

  async getArticle(sourceId: string) {
    const settings = await getDesktopLocalSentenceStudySettings();
    if (await shouldUseDesktopLocalSentenceStudy(settings)) {
      return getReadingBundle(sourceId, { includeSentences: true }, settings);
    }
    const params = new URLSearchParams({ source_id: sourceId });
    return apiGet(`${BASE_URL}/api/content/bundle?${params}`);
  },

  async getLastSession(learningLanguage: string) {
    if (!isLearningLanguage(learningLanguage)) return null;
    try {
      return await apiGet(
        `${BASE_URL}/api/sentence-study/last-session?learning_language=${learningLanguage}`,
      );
    } catch {
      return null;
    }
  },

  // Prefetch collocations for upcoming sentences (fire-and-forget)
  prefetchCollocations(sentences: string[], signal?: AbortSignal) {
    if (!sentences || sentences.length === 0) return;
    apiPost(
      `${BASE_URL}/api/sentence-study/prefetch-collocations`,
      {
        learning_language: "en",
        sentences: sentences.slice(0, 5),
      },
      { signal },
    ).catch((error) => {
      if (signal?.aborted || error?.code === "ai.consent.required") return;
      reportWebActionFailure(error, {
        operation: "sentence_study.collocations.prefetch",
        severity: "warning",
      });
    });
  },

  // Get all words/phrases looked up during study (for COMPLETED view)
  getStudyHighlights: sharedSentenceStudyApi.getStudyHighlights,

  // Fetch collocations for a sentence
  async detectCollocations(
    sentence: string,
    options?: { cacheOnly: boolean; signal: AbortSignal },
  ) {
    try {
      return await apiPost(
        `${BASE_URL}/api/sentence-study/detect-collocations`,
        {
          sentence,
          learning_language: "en",
          ...(options?.cacheOnly && { cache_only: true }),
        },
        ...(options ? [{ signal: options.signal }] : []),
      );
    } catch (error) {
      if (options) throw error;
      return { collocations: [] };
    }
  },

  // Stream word explanation
  async streamExplainWord(data: ExplainWordPayload) {
    return authFetch(`${BASE_URL}/api/sentence-study/explain-word`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
  },

  // Fetch dictionary entry
  async getDictionary(word: string) {
    try {
      const response = await dictionaryApi.lookupSources(word);
      const results = Array.isArray(response?.results) ? response.results : [];
      return results.find((result) => result?.found && result?.entry) || null;
    } catch {
      return null;
    }
  },

  async markWordAsMastered(word: string, language: LearningLanguage | null) {
    return setLexicalMastery({
      ...lexicalFields(word, language),
      text: word,
      mastered: true,
    });
  },
};

export default sentenceStudyApi;
