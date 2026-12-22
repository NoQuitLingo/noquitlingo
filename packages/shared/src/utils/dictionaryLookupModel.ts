import type { DictionaryRuntimeState } from "@noquitlingo/api";
import type {
  DictionaryHtmlBody,
  DictionarySourceRef,
  LocalDictionaryErrorCode,
} from "../localDictionaries/types";
import {
  toDictionaryDisplayEntry,
  type DictionaryDisplayEntry,
} from "./dictionaryDisplay";
import { normalizeDictionaryRuntimeState } from "./dictionaryAvailability";
import {
  DEFAULT_LEARNING_LANGUAGE,
  resolveCapability,
  type CapabilityReason,
  type LearningLanguage,
} from "@noquitlingo/language-core";
import {
  getDefaultDictionarySourceIds,
  matchesDictionaryLanguage,
  resolveDictionarySourceSelection,
  type DictionarySourceSelectionSummary,
} from "./dictionarySourceSelection";

export interface InspectorData {
  learningLanguage?: LearningLanguage;
  word: string;
  sources: InspectorSourceData[];
  found: boolean;
  dictionaryState?: DictionaryRuntimeState;
  dictionaryReason?: CapabilityReason;
  refreshFailed?: boolean;
  lookupPolicy?: "local-only" | "selected-online";
  /** A linked lookup resolves to remote only after every enabled device source misses. */
  lookupOwnership?: "device" | "remote";
  preferredSourceId?: string;
}

export interface InspectorSourceData {
  sourceId: string;
  displayName: string;
  found: boolean;
  entry?: DictionaryDisplayEntry;
  entries: DictionaryDisplayEntry[];
  raw?: any;
  source?: DictionarySourceRef;
  revision?: string;
  body?:
    | DictionaryHtmlBody
    | { kind: "structured"; entries: DictionaryDisplayEntry[] };
  status?: "pending" | "found" | "not-found" | "unavailable" | "error";
  code?: LocalDictionaryErrorCode;
}

export type DictionarySourceSummary = DictionarySourceSelectionSummary;

export interface DictionarySourceListResult {
  items: DictionarySourceSummary[];
  runtime?: { state?: DictionaryRuntimeState };
}

export interface DictionaryMultiLookupResult {
  word: string;
  found: boolean;
  results: unknown[];
}

export interface DictionaryLookupClient {
  listSources: (options?: {
    learningLanguage: LearningLanguage;
  }) => Promise<DictionarySourceListResult>;
  lookupSources: (
    word: string,
    sourceIds?: string[],
    options?: { learningLanguage: LearningLanguage },
  ) => Promise<DictionaryMultiLookupResult>;
}

export const normalizeSourceIds = (sourceIds?: unknown): string[] => {
  if (!Array.isArray(sourceIds)) {
    return [];
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of sourceIds) {
    const sourceId = String(raw || "").trim();
    if (!sourceId || seen.has(sourceId)) {
      continue;
    }
    seen.add(sourceId);
    result.push(sourceId);
  }
  return result;
};

const isReadyEntrySource = (source: DictionarySourceSummary) =>
  source?.status === "ready" &&
  Array.isArray(source?.capabilities) &&
  source.capabilities.includes("entry");

export const toInspectorSourceData = (
  lookup: any,
  sourceMeta?: DictionarySourceSummary,
  explanationLocale = "en-US",
): InspectorSourceData => {
  const headwords = sourceMeta?.headword_language ?? "en";
  const spoken = sourceMeta?.pronunciation_languages ?? ["en"];
  const displayEntry = toDictionaryDisplayEntry(
    lookup?.entry,
    explanationLocale,
    spoken.includes(headwords),
  );
  return {
    sourceId: lookup?.source_id || sourceMeta?.source_id || "",
    displayName:
      sourceMeta?.display_name ||
      lookup?.source_id ||
      sourceMeta?.source_id ||
      "",
    found: Boolean(lookup?.found && displayEntry),
    entry: displayEntry || undefined,
    entries: displayEntry ? [displayEntry] : [],
    body: { kind: "structured", entries: displayEntry ? [displayEntry] : [] },
    raw: lookup,
  };
};

export const mergePhraseAndKeywordInspectorData = (
  phraseData: InspectorData,
  keyWordData: InspectorData,
): InspectorData => {
  if (!phraseData.found) {
    return keyWordData.found ? keyWordData : phraseData;
  }

  const keyWordSourceById = new Map(
    keyWordData.sources.map((source) => [source.sourceId, source]),
  );
  const mergedSources = phraseData.sources.map((source) => {
    if (source.found) return source;
    const fallbackSource = keyWordSourceById.get(source.sourceId);
    return fallbackSource?.found ? fallbackSource : source;
  });

  for (const fallbackSource of keyWordData.sources) {
    if (!fallbackSource.found) continue;
    if (
      mergedSources.some(
        (source) => source.sourceId === fallbackSource.sourceId,
      )
    ) {
      continue;
    }
    mergedSources.push(fallbackSource);
  }

  return {
    word: phraseData.word,
    sources: mergedSources,
    found: mergedSources.some((source) => source.found),
  };
};

export function getDictionaryFallbackWord(
  lookupWord: string,
): string | undefined {
  const stopWords = new Set([
    "of",
    "the",
    "a",
    "an",
    "in",
    "on",
    "at",
    "to",
    "for",
    "with",
    "by",
    "and",
    "or",
    "is",
    "are",
    "was",
    "were",
    "be",
    "been",
    "being",
    "have",
    "has",
    "had",
    "do",
    "does",
    "did",
    "will",
    "would",
    "shall",
    "should",
    "can",
    "could",
    "may",
    "might",
    "must",
    "i",
    "you",
    "he",
    "she",
    "it",
    "we",
    "they",
    "me",
    "him",
    "her",
    "us",
    "them",
    "my",
    "your",
    "his",
    "its",
    "our",
    "their",
    "that",
    "this",
    "these",
    "those",
    "there",
    "here",
    "not",
    "no",
    "but",
    "if",
    "so",
    "as",
    "when",
    "where",
    "why",
    "how",
    "up",
    "down",
    "out",
    "back",
    "about",
    "into",
    "over",
    "after",
    "off",
    "away",
    "from",
    "one",
    "two",
    "three",
    "first",
    "second",
    "third",
    "get",
    "got",
    "make",
    "made",
    "go",
    "went",
    "take",
    "took",
    "come",
    "came",
    "see",
    "saw",
    "know",
    "knew",
    "think",
    "thought",
    "look",
    "looked",
    "want",
    "wanted",
    "give",
    "gave",
    "use",
    "used",
    "find",
    "found",
    "tell",
    "told",
    "ask",
    "asked",
    "work",
    "worked",
    "seem",
    "seemed",
    "feel",
    "felt",
    "try",
    "tried",
    "leave",
    "left",
    "call",
    "called",
  ]);
  const tokens = lookupWord
    .split(/[^a-zA-Z0-9-]/)
    .filter((t) => t && t.length > 2);
  const candidates = tokens.filter((t) => !stopWords.has(t.toLowerCase()));

  // Sort by length descending
  candidates.sort((a, b) => b.length - a.length);

  return candidates[0];
}
export function resolveDictionaryLookupConfig(
  response: DictionarySourceListResult,
  configured?: string[],
  learningLanguage: string | null = DEFAULT_LEARNING_LANGUAGE,
) {
  const items = (Array.isArray(response.items) ? response.items : []).filter(
    (source) =>
      matchesDictionaryLanguage(source.headword_language, learningLanguage),
  );
  const dictionaryState = normalizeDictionaryRuntimeState(
    items.length || response.runtime?.state === "unavailable"
      ? response.runtime?.state
      : undefined,
    items,
  );
  const ready = items
    .filter(isReadyEntrySource)
    .map((source) => source.source_id);
  const sourceIds = resolveDictionarySourceSelection(
    configured,
    ready,
    getDefaultDictionarySourceIds(items, learningLanguage),
  );
  const unavailable = dictionaryState === "unavailable";
  const capability = resolveCapability("lookup", {
    learningLanguage,
    resources:
      (dictionaryState === "ready" && sourceIds.length) || unavailable
        ? ["processor", "dictionary"]
        : ["processor"],
    online: !unavailable,
    networkRequired: true,
  });
  return {
    sourceIds,
    sourceMetaById: new Map(items.map((source) => [source.source_id, source])),
    skipLookup: !capability.available,
    dictionaryReason: capability.reason,
    dictionaryState,
  };
}
