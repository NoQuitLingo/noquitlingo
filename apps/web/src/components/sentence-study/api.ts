/**
 * Sentence Study API Client
 * Unified API calls for the SentenceStudy module.
 */
import { authFetch, apiGet, apiPost, apiPut } from "../../api/auth";
import { dictionaryApi } from "../../api/dictionary";
import { contentProgressAdapter } from "../../utils/contentProgressAdapter";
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

type JsonRecord = Record<string, unknown>;

interface StudyHighlightsResponse {
  word_clicks: string[];
  phrase_clicks: string[];
  unclear_sentences?: Array<{
    sentence_index: number;
    unclear_choice?: string;
  }>;
  studied_count?: number;
  clear_count?: number;
  unclear_count?: number;
  is_complete?: boolean;
}

export function getSentenceStudySourceType(sourceId?: string | null): string {
  const normalized = (sourceId || "").trim();
  const separatorIndex = normalized.indexOf(":");
  if (separatorIndex <= 0) {
    return "epub";
  }
  return normalized.slice(0, separatorIndex);
}

export function getSentenceStudyItemId(sourceId?: string | null): string | null {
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
      runtimeInfo?.backendMode === "managed" || runtimeInfo?.backendMode === "sidecar"
    );
  } catch {
    return true;
  }
}

export const sentenceStudyApi = {
  async getProgress(sourceId: string) {
    return apiGet(
      `${BASE_URL}/api/sentence-study/${encodeURIComponent(sourceId)}/progress`,
    );
  },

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

  async recordLearning(data: JsonRecord) {
    return apiPost(`${BASE_URL}/api/sentence-study/record`, data);
  },

  async simplify(data: JsonRecord) {
    return apiPost(`${BASE_URL}/api/sentence-study/simplify`, data);
  },

  async simplifyStreaming(data: JsonRecord, signal?: AbortSignal) {
    return authFetch(`${BASE_URL}/api/sentence-study/simplify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
      signal,
    });
  },

  async getBooks() {
    const settings = await getDesktopLocalSentenceStudySettings();
    if (await shouldUseDesktopLocalSentenceStudy(settings)) {
      return getReadingCatalog(settings);
    }
    return apiGet(`${BASE_URL}/api/content/catalog/epub`);
  },

  async getArticles(itemId?: string) {
    const settings = await getDesktopLocalSentenceStudySettings();
    if (await shouldUseDesktopLocalSentenceStudy(settings)) {
      return getReadingUnitsWithStatus(itemId || "", undefined, settings);
    }
    const targetId = itemId || "";
    const params = new URLSearchParams({
      item_id: targetId,
      include_status: "true",
    });
    return apiGet(`${BASE_URL}/api/content/units/epub?${params.toString()}`);
  },

  async getArticle(sourceId: string) {
    const settings = await getDesktopLocalSentenceStudySettings();
    if (await shouldUseDesktopLocalSentenceStudy(settings)) {
      return getReadingBundle(sourceId, { includeSentences: true }, settings);
    }
    const params = new URLSearchParams({ source_id: sourceId });
    return apiGet(`${BASE_URL}/api/content/bundle?${params}`);
  },

  async getOverview(
    title: string,
    fullText: string | undefined,
    totalSentences: number,
    signal?: AbortSignal,
  ) {
    return authFetch(`${BASE_URL}/api/sentence-study/overview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title,
        full_text: fullText || "",
        total_sentences: totalSentences,
      }),
      signal,
    });
  },

  async getLastSession() {
    try {
      return await apiGet(`${BASE_URL}/api/sentence-study/last-session`);
    } catch {
      return null;
    }
  },

  // Prefetch collocations for upcoming sentences (fire-and-forget)
  prefetchCollocations(sentences: string[]) {
    if (!sentences || sentences.length === 0) return;
    apiPost(`${BASE_URL}/api/sentence-study/prefetch-collocations`, {
      sentences: sentences.slice(0, 5),
    }).catch(() => {});
  },

  // Get all words/phrases looked up during study (for COMPLETED view)
  async getStudyHighlights(
    sourceId: string,
    totalSentences: number,
  ): Promise<StudyHighlightsResponse> {
    try {
      return await apiGet(
        `${BASE_URL}/api/sentence-study/${encodeURIComponent(sourceId)}/study-highlights?total_sentences=${totalSentences}`,
      );
    } catch {
      return { word_clicks: [], phrase_clicks: [], is_complete: false };
    }
  },

  // Fetch collocations for a sentence
  async detectCollocations(sentence: string) {
    try {
      return await apiPost(
        `${BASE_URL}/api/sentence-study/detect-collocations`,
        {
          sentence,
        },
      );
    } catch {
      return { collocations: [] };
    }
  },

  // Stream word explanation
  async streamExplainWord(data: JsonRecord) {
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
      return results.find((result: any) => result?.found && result?.entry) || null;
    } catch {
      return null;
    }
  },

  async markWordAsMastered(word: string) {
    return apiPut(`${BASE_URL}/api/proficiency/word`, {
      word,
      status: "mastered",
    });
  },
};

export default sentenceStudyApi;
