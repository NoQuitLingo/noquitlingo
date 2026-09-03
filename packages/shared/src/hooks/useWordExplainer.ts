import {
  useState,
  useEffect,
  useRef,
  useCallback,
  useMemo,
  type SetStateAction,
} from "react";
import { apiPost, apiGet, type DictionaryRuntimeState } from "@lumoralingo/api";
import {
  toDictionaryDisplayEntry,
  type DictionaryDisplayEntry,
} from "../utils/dictionaryDisplay";
import { getDefaultDictionarySourceIds } from "../utils/dictionarySourceSelection";
import { reportSharedActionFailure } from "../utils/actionFailureFeedback";
import { normalizeDictionaryRuntimeState } from "../utils/dictionaryAvailability";
import {
  DEFAULT_EXPLANATION_LOCALE,
  normalizeExplanationLocale,
  type ExplanationLocale,
} from "../language/explanationLanguage";
import {
  DEFAULT_LEARNING_LANGUAGE,
  normalizeLearningLanguage,
} from "../language/learningLanguage";
import {
  freezeContextualLookupSession,
  useContextualLookupConversation,
  type ContextualLookupSession,
  type ContextualLookupStreamClient,
  type ContextualLookupTelemetryEvent,
  type OpenLookupInput,
} from "../contextualLookup";

export interface ExtraContext {
  prevSentence: string | null;
  nextSentence: string | null;
}

export interface InspectorData {
  word: string;
  sources: InspectorSourceData[];
  found: boolean;
  dictionaryState?: DictionaryRuntimeState;
}

export interface InspectorSourceData {
  sourceId: string;
  displayName: string;
  found: boolean;
  entry?: DictionaryDisplayEntry;
  entries: DictionaryDisplayEntry[];
  raw?: any;
}

interface DictionarySourceSummary {
  source_id: string;
  display_name?: string;
  kind?: string;
  format?: string;
  capabilities?: string[];
  status?: string;
  license?: {
    redistributable?: boolean;
  } | null;
}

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
  listSources: () => Promise<DictionarySourceListResult>;
  lookupSources: (
    word: string,
    sourceIds?: string[],
  ) => Promise<DictionaryMultiLookupResult>;
}

export interface LookupSourceMeta {
  sourceType?: string;
  sourceId?: string | null;
  sourceTitle?: string | null;
  chapterTitle?: string | null;
  sentenceIndex?: number | null;
}

export interface LookupOrigin {
  sourceTerm: string;
  relation?: string;
}

export interface LookupLoggedPayload {
  id?: number;
  lookupWord: string;
  selectedText: string;
  contextSentence: string;
  sourceType: string;
  sourceId?: string | null;
  sourceTitle?: string | null;
  chapterTitle?: string | null;
  sentenceIndex?: number | null;
}

interface DictionaryLookupRequest {
  lookupWord: string;
  keyWord?: string;
}

const toExplainLookupOrigin = (origin?: LookupOrigin | null) => {
  const sourceTerm = origin?.sourceTerm?.trim();
  if (!sourceTerm) return undefined;
  const relation = origin?.relation?.trim();
  return {
    source_term: sourceTerm,
    ...(relation ? { relation } : {}),
  };
};

const normalizeLookupInput = (value: string): string =>
  value.toLowerCase().trim().replace(/\s+/g, " ");

const inferLookupSceneKind = (
  sourceType?: string,
): ContextualLookupSession["context"]["scene"]["kind"] => {
  const normalized = sourceType?.trim().toLowerCase() || "";
  if (normalized.includes("sentence_study")) return "sentence_study";
  if (normalized.includes("podcast")) return "podcast";
  if (normalized.includes("audiobook")) return "audiobook";
  if (normalized.includes("review")) return "review";
  if (normalized.includes("pdf")) return "pdf";
  if (normalized.includes("comic")) return "comic";
  return "reading";
};

const createDefaultLookupSessionId = (): string => {
  const cryptoRef = globalThis.crypto as
    { randomUUID?: () => string } | undefined;
  if (cryptoRef?.randomUUID) return cryptoRef.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
};

export type LookupInspectorSection =
  "dictionary" | "usages" | "history" | "conversation";

export interface LookupObservationContext {
  inspectorSessionId: string;
  sceneKind: ContextualLookupSession["context"]["scene"]["kind"];
  term: string;
  sourceType?: string;
  resourceId?: string;
}

interface LookupObservationBase extends LookupObservationContext {
  sequence: number;
  observedAt: string;
}

export type LookupObservationDetail =
  | { type: "pronunciation_requested" }
  | { type: "section_viewed"; section: LookupInspectorSection }
  | { type: "related_term_selected"; selectedTerm: string; relation?: string }
  | { type: "explanation_style_selected"; style: string }
  | { type: "visualization_requested" }
  | { type: "visualization_completed" }
  | { type: "visualization_failed"; errorCode: "request_failed" }
  | {
      type: "follow_up_submitted";
      turnIndex: number;
      isRetry: boolean;
    }
  | {
      type: "follow_up_completed";
      turnIndex: number;
      isRetry: boolean;
      durationMs: number;
      responseChars: number;
    }
  | {
      type: "follow_up_failed";
      turnIndex: number;
      isRetry: boolean;
      durationMs: number;
      errorCode: string;
    }
  | { type: "vocabulary_mastery_changed"; mastered: boolean }
  | { type: "vocabulary_review_enrolled" };

export type LookupObservation = LookupObservationBase & LookupObservationDetail;

export type ExplanationStyle = "default" | "simple" | "deep" | "brief";

export interface UseWordExplainerOptions {
  learningLanguage?: string;
  explanationLocale?: ExplanationLocale;
  onLookupLogged?: (payload: LookupLoggedPayload) => void;
  onLookupObservation?: (observation: LookupObservation) => void;
  createLookupSessionId?: () => string;
  streamExplanation?: WordExplanationStreamer;
  prefetchExplanation?: WordExplanationPrefetcher;
  deferDictionaryLookup?: boolean;
  dictionaryLookupDelayMs?: number;
  logLookups?: boolean;
  dictionarySourceIds?: string[];
  getDictionarySourceIds?: () => string[] | null | undefined;
  dictionaryLookupClient?: DictionaryLookupClient;
  contextualLookupStreamClient?: ContextualLookupStreamClient;
  contextualLookupMaxTurns?: number;
  onContextualLookupTelemetry?: (event: ContextualLookupTelemetryEvent) => void;
}

export interface ExplainWordPayload {
  text: string;
  sentence: string;
  prev_sentence?: string | null;
  next_sentence?: string | null;
  lookup_origin?: {
    source_term: string;
    relation?: string;
  };
  style: ExplanationStyle;
  learning_language: string;
  explanation_locale: ExplanationLocale;
}

export interface WordExplanationStreamHandlers {
  onChunk: (text: string) => void;
  onImagePrompt: (prompt: string) => void;
  onDone: () => void;
  onError: (error: unknown) => void;
  isCurrent: () => boolean;
}

export type WordExplanationCleanup = () => void;

export type WordExplanationStreamer = (
  payload: ExplainWordPayload,
  handlers: WordExplanationStreamHandlers,
) => Promise<WordExplanationCleanup | void> | WordExplanationCleanup | void;

export type WordExplanationPrefetcher = (
  payload: ExplainWordPayload,
) => Promise<void> | void;

const platformStreamRequired: WordExplanationStreamer = (
  _payload,
  handlers,
) => {
  // Network transport is a platform seam. Raw shared-hook consumers degrade
  // to dictionary-only behavior instead of assuming a browser fetch runtime.
  handlers.onDone();
};

const platformPrefetchRequired: WordExplanationPrefetcher = () => undefined;

const getExplanationRequestKey = (payload: ExplainWordPayload) =>
  JSON.stringify([
    payload.text,
    payload.sentence,
    payload.prev_sentence || "",
    payload.next_sentence || "",
    payload.lookup_origin?.source_term || "",
    payload.lookup_origin?.relation || "",
    payload.style,
    payload.learning_language,
    payload.explanation_locale,
  ]);

const WEB_SETTINGS_STORAGE_KEY = "user_settings";
const ZUSTAND_SETTINGS_STORAGE_KEY = "lumoralingo-settings";

const normalizeSourceIds = (sourceIds?: unknown): string[] => {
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

const getPersistedDictionarySourceIds = (): string[] => {
  if (typeof window === "undefined") {
    return [];
  }

  try {
    const webSettings = window.localStorage.getItem(WEB_SETTINGS_STORAGE_KEY);
    if (webSettings) {
      const parsed = JSON.parse(webSettings);
      const sourceIds = normalizeSourceIds(parsed?.enabledDictionarySourceIds);
      if (sourceIds.length > 0) {
        return sourceIds;
      }
    }
  } catch {
    // Ignore malformed settings and let the backend choose ready sources.
  }

  try {
    const zustandSettings = window.localStorage.getItem(
      ZUSTAND_SETTINGS_STORAGE_KEY,
    );
    if (zustandSettings) {
      const parsed = JSON.parse(zustandSettings);
      return normalizeSourceIds(parsed?.state?.enabledDictionarySourceIds);
    }
  } catch {
    // Ignore malformed settings and let the backend choose ready sources.
  }

  return [];
};

const toInspectorSourceData = (
  lookup: any,
  sourceMeta?: any,
): InspectorSourceData => {
  const displayEntry = toDictionaryDisplayEntry(lookup?.entry);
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
    raw: lookup,
  };
};

const mergePhraseAndKeywordInspectorData = (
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

/**
 * useWordExplainer - Shared hook for word/phrase explanation functionality
 */
export function useWordExplainer(options: UseWordExplainerOptions = {}) {
  const {
    learningLanguage: requestedLearningLanguage = DEFAULT_LEARNING_LANGUAGE,
    explanationLocale: requestedExplanationLocale = DEFAULT_EXPLANATION_LOCALE,
    onLookupLogged,
    onLookupObservation,
    createLookupSessionId = createDefaultLookupSessionId,
    streamExplanation = platformStreamRequired,
    prefetchExplanation = platformPrefetchRequired,
    deferDictionaryLookup = false,
    dictionaryLookupDelayMs = 350,
    logLookups = true,
    dictionarySourceIds,
    getDictionarySourceIds,
    dictionaryLookupClient,
    contextualLookupStreamClient,
    contextualLookupMaxTurns,
    onContextualLookupTelemetry,
  } = options;
  const learningLanguage = normalizeLearningLanguage(requestedLearningLanguage);
  const explanationLocale = normalizeExplanationLocale(
    requestedExplanationLocale,
  );
  // State
  const [selectedWord, setSelectedWord] = useState<string | null>(null);
  const [lookupRequest, setLookupRequest] =
    useState<DictionaryLookupRequest | null>(null);
  const [isPhrase, setIsPhrase] = useState(false);
  const [inspectorData, setInspectorData] = useState<InspectorData | null>(
    null,
  );
  const [isInspecting, setIsInspecting] = useState(false);
  const [currentSentenceContext, setCurrentSentenceContext] = useState("");
  const [lookupSource, setLookupSource] = useState<LookupSourceMeta>({
    sourceType: "sentence_study",
    sourceId: null,
  });
  const [lookupOrigin, setLookupOrigin] = useState<LookupOrigin | null>(null);
  const [contextualLookupSession, setContextualLookupSession] =
    useState<ContextualLookupSession | null>(null);
  const [lookupObservationContext, setLookupObservationContext] =
    useState<LookupObservationContext | null>(null);
  const [activeInspectorSection, setActiveInspectorSection] =
    useState<LookupInspectorSection>("dictionary");
  const lookupObservationContextRef = useRef<LookupObservationContext | null>(
    null,
  );
  const lookupObservationSequencesRef = useRef(new Map<string, number>());

  const emitLookupObservationForContext = useCallback(
    (
      context: LookupObservationContext | null,
      detail: LookupObservationDetail,
    ) => {
      if (!context) return;
      const sequence =
        (lookupObservationSequencesRef.current.get(
          context.inspectorSessionId,
        ) || 0) + 1;
      lookupObservationSequencesRef.current.set(
        context.inspectorSessionId,
        sequence,
      );
      const observation = {
        ...context,
        ...detail,
        sequence,
        observedAt: new Date().toISOString(),
      } as LookupObservation;
      try {
        onLookupObservation?.(observation);
      } catch (observationError) {
        reportSharedActionFailure(observationError, {
          operation: "dictionary.lookup.observation",
          severity: "warning",
        });
      }
    },
    [onLookupObservation],
  );

  const emitLookupObservation = useCallback(
    (detail: LookupObservationDetail) => {
      emitLookupObservationForContext(
        lookupObservationContextRef.current,
        detail,
      );
    },
    [emitLookupObservationForContext],
  );

  const handleContextualLookupTelemetry = useCallback(
    (event: ContextualLookupTelemetryEvent) => {
      try {
        onContextualLookupTelemetry?.(event);
      } catch (telemetryError) {
        reportSharedActionFailure(telemetryError, {
          operation: "dictionary.contextual_lookup.telemetry",
          severity: "warning",
        });
      }

      if (event.name === "contextual_lookup_follow_up_submit") {
        emitLookupObservation({
          type: "follow_up_submitted",
          turnIndex: event.turnIndex,
          isRetry: event.isRetry,
        });
      } else if (event.name === "contextual_lookup_follow_up_completed") {
        emitLookupObservation({
          type: "follow_up_completed",
          turnIndex: event.turnIndex,
          isRetry: event.isRetry,
          durationMs: event.durationMs,
          responseChars: event.responseChars,
        });
      } else {
        emitLookupObservation({
          type: "follow_up_failed",
          turnIndex: event.turnIndex,
          isRetry: event.isRetry,
          durationMs: event.durationMs,
          errorCode: event.errorCode,
        });
      }
    },
    [emitLookupObservation, onContextualLookupTelemetry],
  );

  // Extra context for enhanced explanations
  const [extraContext, setExtraContext] = useState<ExtraContext>({
    prevSentence: null,
    nextSentence: null,
  });
  const extraContextRef = useRef<ExtraContext>(extraContext);

  // Streaming explanation state
  const [contextExplanation, setContextExplanation] = useState("");
  const [isExplaining, setIsExplaining] = useState(false);
  const [explainStyle, setExplainStyle] = useState<ExplanationStyle>("default");
  const [generatedImage, setGeneratedImage] = useState<string | null>(null);
  const [isGeneratingImage, setIsGeneratingImage] = useState(false);
  const [imagePrompt, setImagePrompt] = useState<string | null>(null);

  // Request ID ref for cancelling stale streaming requests
  const explainRequestIdRef = useRef(0);
  const explanationCleanupRef = useRef<WordExplanationCleanup | null>(null);
  const activeExplanationKeyRef = useRef<string | null>(null);
  const dictionaryLookupTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const prefetchInFlightRef = useRef<Map<string, Promise<void>>>(new Map());
  const dictionarySourceIdsKey =
    normalizeSourceIds(dictionarySourceIds).join("|");
  const contextualLookupDictionarySourceIds = useMemo(
    () =>
      (inspectorData?.sources || [])
        .filter((source) => source.found && source.sourceId)
        .map((source) => source.sourceId),
    [inspectorData?.sources],
  );
  const conversation = useContextualLookupConversation({
    session: contextualLookupSession,
    streamClient: contextualLookupStreamClient,
    initialExplanation: contextExplanation,
    initialExplanationSettled: !isExplaining,
    dictionarySourceIds: contextualLookupDictionarySourceIds,
    maxTurns: contextualLookupMaxTurns,
    learningLanguage,
    explanationLocale,
    onTelemetry: handleContextualLookupTelemetry,
  });
  const resetConversation = conversation.actions.reset;

  const updateExtraContext = useCallback(
    (nextContext: SetStateAction<ExtraContext>) => {
      const resolvedContext =
        typeof nextContext === "function"
          ? nextContext(extraContextRef.current)
          : nextContext;
      extraContextRef.current = resolvedContext;
      setExtraContext(resolvedContext);
    },
    [],
  );

  // Fetch dictionary data when the lookup request changes.
  useEffect(() => {
    const lookupWord = lookupRequest?.lookupWord;
    if (!lookupWord) {
      setInspectorData(null);
      if (!dictionaryLookupTimerRef.current) {
        setIsInspecting(false);
      }
      return;
    }

    let cancelled = false;
    setIsInspecting(true);

    type DictionaryLookupConfig = {
      sourceIds: string[];
      sourceMetaById: Map<string, DictionarySourceSummary>;
      skipLookup: boolean;
      dictionaryState: DictionaryRuntimeState;
    };

    const getConfiguredSourceIds = () => {
      const directSourceIds = normalizeSourceIds(dictionarySourceIds);
      const getterSourceIds = normalizeSourceIds(getDictionarySourceIds?.());
      if (directSourceIds.length > 0) return directSourceIds;
      if (getterSourceIds.length > 0) return getterSourceIds;
      return getPersistedDictionarySourceIds();
    };

    const loadDictionaryLookupConfig =
      async (): Promise<DictionaryLookupConfig> => {
        const sourcesResponse = dictionaryLookupClient
          ? await dictionaryLookupClient.listSources()
          : await apiGet("/api/dictionary/sources");
        const sourceItems: DictionarySourceSummary[] = Array.isArray(
          sourcesResponse?.items,
        )
          ? sourcesResponse.items
          : [];
        const dictionaryState = normalizeDictionaryRuntimeState(
          sourcesResponse?.runtime?.state,
          sourceItems,
        );
        if (dictionaryState !== "ready") {
          return {
            sourceIds: [],
            sourceMetaById: new Map(),
            skipLookup: true,
            dictionaryState,
          };
        }

        const selectedSourceIds = getConfiguredSourceIds();
        const hasExplicitSourceSelection = selectedSourceIds.length > 0;
        const readyEntrySourceIds = sourceItems
          .filter(isReadyEntrySource)
          .map((source) => source.source_id);
        const defaultSourceIds = getDefaultDictionarySourceIds(sourceItems);
        const sourceIds =
          selectedSourceIds.length > 0
            ? selectedSourceIds.filter((sourceId: string) =>
                readyEntrySourceIds.includes(sourceId),
              )
            : defaultSourceIds;

        return {
          sourceIds,
          sourceMetaById: new Map(
            sourceItems.map((source) => [source.source_id, source]),
          ),
          skipLookup: hasExplicitSourceSelection && sourceIds.length === 0,
          dictionaryState,
        };
      };

    let dictionaryLookupConfigPromise: Promise<DictionaryLookupConfig> | null =
      null;
    const getDictionaryLookupConfig = () => {
      if (!dictionaryLookupConfigPromise) {
        dictionaryLookupConfigPromise = loadDictionaryLookupConfig();
      }
      return dictionaryLookupConfigPromise;
    };

    const fetchConfiguredDictionaries = async (
      word: string,
    ): Promise<InspectorData> => {
      try {
        const lookupConfig = await getDictionaryLookupConfig();
        if (lookupConfig.skipLookup) {
          return {
            word,
            sources: [],
            found: false,
            ...(lookupConfig.dictionaryState !== "ready"
              ? { dictionaryState: lookupConfig.dictionaryState }
              : {}),
          };
        }

        const lookupResponse = dictionaryLookupClient
          ? await dictionaryLookupClient.lookupSources(
              word,
              lookupConfig.sourceIds,
            )
          : await apiGet(
              `/api/dictionary/sources/lookup/${encodeURIComponent(word)}${
                lookupConfig.sourceIds.length > 0
                  ? `?${lookupConfig.sourceIds
                      .map(
                        (sourceId) =>
                          `source_id=${encodeURIComponent(sourceId)}`,
                      )
                      .join("&")}`
                  : ""
              }`,
            );
        const lookupResults = Array.isArray(lookupResponse?.results)
          ? lookupResponse.results
          : [];
        const sourceResults = lookupResults.map((lookup: any) =>
          toInspectorSourceData(
            lookup,
            lookupConfig.sourceMetaById.get(lookup?.source_id),
          ),
        );

        return {
          word,
          sources: sourceResults,
          found: sourceResults.some(
            (source: InspectorSourceData) => source.found,
          ),
        };
      } catch (error) {
        reportSharedActionFailure(error, {
          operation: "dictionary.sources.load",
        });
        return {
          word,
          sources: [],
          found: false,
          dictionaryState: "unavailable",
        };
      }
    };

    const fetchData = async () => {
      try {
        const logPromise =
          logLookups && selectedWord
            ? apiPost("/api/vocabulary/log", {
                word: selectedWord,
                context_sentence: currentSentenceContext,
                source_type: lookupSource.sourceType || "sentence_study",
                source_id: lookupSource.sourceId || undefined,
                ...(lookupSource.sourceTitle
                  ? { source_title: lookupSource.sourceTitle }
                  : {}),
                ...(lookupSource.chapterTitle
                  ? { chapter_title: lookupSource.chapterTitle }
                  : {}),
                ...(lookupSource.sentenceIndex !== undefined &&
                lookupSource.sentenceIndex !== null
                  ? { sentence_index: lookupSource.sentenceIndex }
                  : {}),
              }).catch((error) => {
                reportSharedActionFailure(error, {
                  operation: "dictionary.lookup.history.save",
                  severity: "warning",
                });
                return null;
              })
            : Promise.resolve(null);

        const explicitKeyWord =
          lookupRequest?.keyWord && lookupRequest.keyWord !== lookupWord
            ? lookupRequest.keyWord
            : null;

        let combinedData: InspectorData;
        if (explicitKeyWord) {
          const [phraseData, keyWordData] = await Promise.all([
            fetchConfiguredDictionaries(lookupWord),
            fetchConfiguredDictionaries(explicitKeyWord),
          ]);
          combinedData = mergePhraseAndKeywordInspectorData(
            phraseData,
            keyWordData,
          );
          if (!cancelled) {
            setInspectorData(combinedData);
          }
        } else {
          combinedData = await fetchConfiguredDictionaries(lookupWord);
          if (!cancelled) {
            setInspectorData(combinedData);
          }
        }

        // Heuristic fallback is only needed when the renderer did not provide
        // a collocation keyword. Collocation taps already queried both terms.
        if (
          !explicitKeyWord &&
          !combinedData.found &&
          lookupWord.includes(" ")
        ) {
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
          const candidates = tokens.filter(
            (t) => !stopWords.has(t.toLowerCase()),
          );

          // Sort by length descending
          candidates.sort((a, b) => b.length - a.length);

          if (candidates.length > 0) {
            const fallbackWord = candidates[0];
            const fallbackData =
              await fetchConfiguredDictionaries(fallbackWord);

            if (fallbackData.found) {
              combinedData = fallbackData;
              if (!cancelled) {
                setInspectorData(combinedData);
              }
            }
          }
        }

        const logRes = await logPromise;
        if (!cancelled && onLookupLogged) {
          const lookupId =
            logRes && typeof logRes.id === "number" ? logRes.id : undefined;
          onLookupLogged({
            id: lookupId,
            lookupWord,
            selectedText: selectedWord || lookupWord,
            contextSentence: currentSentenceContext,
            sourceType: lookupSource.sourceType || "sentence_study",
            sourceId: lookupSource.sourceId || null,
            sourceTitle: lookupSource.sourceTitle || null,
            chapterTitle: lookupSource.chapterTitle || null,
            sentenceIndex: lookupSource.sentenceIndex ?? null,
          });
        }
      } catch (error) {
        reportSharedActionFailure(error, {
          operation: "dictionary.lookup.load",
        });
        if (!cancelled) {
          setInspectorData({
            word: lookupWord,
            sources: [],
            found: false,
            dictionaryState: "unavailable",
          });
        }
      } finally {
        if (!cancelled) setIsInspecting(false);
      }
    };

    fetchData();
    return () => {
      cancelled = true;
    };
    // Note: currentSentenceContext is intentionally excluded from deps
    // because we only want to log/fetch when lookupRequest changes.
    // The context is captured at the time of lookup.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    lookupRequest,
    lookupSource,
    logLookups,
    dictionarySourceIdsKey,
    dictionaryLookupClient,
    getDictionarySourceIds,
  ]);

  const cancelActiveExplanation = useCallback(() => {
    explanationCleanupRef.current?.();
    explanationCleanupRef.current = null;
    activeExplanationKeyRef.current = null;
  }, []);

  const clearPendingDictionaryLookup = useCallback(() => {
    if (dictionaryLookupTimerRef.current) {
      clearTimeout(dictionaryLookupTimerRef.current);
      dictionaryLookupTimerRef.current = null;
    }
  }, []);

  const scheduleDictionaryLookup = useCallback(
    (request: DictionaryLookupRequest) => {
      clearPendingDictionaryLookup();

      if (!deferDictionaryLookup) {
        setLookupRequest(request);
        return;
      }

      setIsInspecting(true);
      dictionaryLookupTimerRef.current = setTimeout(() => {
        dictionaryLookupTimerRef.current = null;
        setLookupRequest(request);
      }, dictionaryLookupDelayMs);
    },
    [
      clearPendingDictionaryLookup,
      deferDictionaryLookup,
      dictionaryLookupDelayMs,
    ],
  );

  const startContextExplanation = useCallback(
    (payload: ExplainWordPayload) => {
      cancelActiveExplanation();

      const requestKey = getExplanationRequestKey(payload);
      const currentRequestId = ++explainRequestIdRef.current;
      let cancelled = false;
      let cleanupStream: WordExplanationCleanup | undefined;

      activeExplanationKeyRef.current = requestKey;
      setIsExplaining(true);
      setContextExplanation("");
      setImagePrompt(null);

      const cleanup = () => {
        cancelled = true;
        cleanupStream?.();
      };
      explanationCleanupRef.current = cleanup;

      const isCurrent = () =>
        !cancelled && explainRequestIdRef.current === currentRequestId;

      const clearCurrentCleanup = () => {
        if (explanationCleanupRef.current === cleanup) {
          explanationCleanupRef.current = null;
        }
      };

      let hasReportedStreamFailure = false;
      const showExplanationFailure = () => {
        if (isCurrent()) {
          setContextExplanation(
            (current) =>
              current || "We couldn't load this explanation. Try again.",
          );
          setIsExplaining(false);
        }
        clearCurrentCleanup();
      };

      const startStream = async () => {
        try {
          const maybeCleanup = await streamExplanation(payload, {
            isCurrent,
            onChunk: (text) => {
              if (isCurrent()) setContextExplanation((prev) => prev + text);
            },
            onImagePrompt: (prompt) => {
              if (isCurrent()) setImagePrompt(prompt);
            },
            onDone: () => {
              if (isCurrent()) setIsExplaining(false);
              clearCurrentCleanup();
            },
            onError: (error) => {
              hasReportedStreamFailure = true;
              reportSharedActionFailure(error, {
                operation: "dictionary.explanation.stream",
              });
              showExplanationFailure();
            },
          });

          if (typeof maybeCleanup === "function") {
            if (cancelled) {
              maybeCleanup();
            } else {
              cleanupStream = maybeCleanup;
            }
          }
        } catch (error) {
          if (!hasReportedStreamFailure) {
            reportSharedActionFailure(error, {
              operation: "dictionary.explanation.stream",
            });
          }
          showExplanationFailure();
        }
      };

      void startStream();

      return cleanup;
    },
    [cancelActiveExplanation, streamExplanation],
  );

  useEffect(() => {
    return () => {
      cancelActiveExplanation();
      clearPendingDictionaryLookup();
    };
  }, [cancelActiveExplanation, clearPendingDictionaryLookup]);

  // Stream context explanation when selectedWord changes. Most lookups start
  // immediately in the click handler; this effect is the fallback for style
  // changes or external state changes.
  useEffect(() => {
    if (!selectedWord || !currentSentenceContext) return;

    const payload: ExplainWordPayload = {
      text: selectedWord,
      sentence: currentSentenceContext,
      prev_sentence: extraContext.prevSentence,
      next_sentence: extraContext.nextSentence,
      style: explainStyle,
      learning_language: learningLanguage,
      explanation_locale: explanationLocale,
      lookup_origin: toExplainLookupOrigin(lookupOrigin),
    };

    if (activeExplanationKeyRef.current === getExplanationRequestKey(payload)) {
      return;
    }

    return startContextExplanation(payload);
  }, [
    selectedWord,
    currentSentenceContext,
    explainStyle,
    learningLanguage,
    explanationLocale,
    extraContext,
    lookupOrigin,
    startContextExplanation,
  ]);

  // Canonical object-based lookup entry point. The contextual session is
  // captured synchronously so later playback, scrolling, or focus changes do
  // not alter the conversation's grounding.
  const openLookup = useCallback(
    (input: OpenLookupInput) => {
      if (!input.text) return;
      const cleanWord = normalizeLookupInput(input.text);
      if (cleanWord.length < 2) return;
      const origin = input.lookupOrigin;
      if (origin?.sourceTerm?.trim()) {
        emitLookupObservation({
          type: "related_term_selected",
          selectedTerm: cleanWord,
          relation: origin.relation?.trim() || undefined,
        });
      }

      resetConversation();
      let frozenSession: ContextualLookupSession | null = null;
      try {
        frozenSession = freezeContextualLookupSession({
          ...input,
          text: cleanWord,
        });
      } catch {
        // Context collection is best-effort and must never block dictionary
        // lookup or the existing initial explanation.
      }
      setContextualLookupSession(frozenSession);

      const sentence = input.sentence || "";
      const sourceMeta = input.source;
      const hasMultipleWords = cleanWord.includes(" ");
      const observationContext: LookupObservationContext = {
        inspectorSessionId: createLookupSessionId(),
        sceneKind:
          frozenSession?.context.scene.kind ||
          input.sceneKind ||
          inferLookupSceneKind(input.source?.sourceType),
        term: cleanWord,
        sourceType: sourceMeta?.sourceType?.trim() || undefined,
        resourceId:
          sourceMeta?.resourceId?.trim() ||
          sourceMeta?.sourceId?.trim() ||
          undefined,
      };
      lookupObservationContextRef.current = observationContext;
      if (lookupObservationSequencesRef.current.size >= 32) {
        const oldestSessionId = lookupObservationSequencesRef.current
          .keys()
          .next().value;
        if (oldestSessionId) {
          lookupObservationSequencesRef.current.delete(oldestSessionId);
        }
      }
      lookupObservationSequencesRef.current.set(
        observationContext.inspectorSessionId,
        0,
      );
      setLookupObservationContext(observationContext);
      setActiveInspectorSection("dictionary");

      setIsPhrase(hasMultipleWords);
      setInspectorData(null);
      setIsInspecting(false);
      clearPendingDictionaryLookup();
      setLookupRequest(null);
      setCurrentSentenceContext(sentence);
      setContextExplanation("");
      setGeneratedImage(null);
      setIsGeneratingImage(false);
      setImagePrompt(null);
      setExplainStyle("default");
      setLookupSource({
        sourceType: sourceMeta?.sourceType || "sentence_study",
        sourceId: sourceMeta?.resourceId || sourceMeta?.sourceId || null,
        sourceTitle: sourceMeta?.sourceTitle || null,
        chapterTitle: sourceMeta?.chapterTitle || null,
        sentenceIndex: input.location?.sentenceIndex ?? null,
      });
      setLookupOrigin(origin || null);
      setSelectedWord(cleanWord);

      if (sentence) {
        const explanationContext = extraContextRef.current;
        startContextExplanation({
          text: cleanWord,
          sentence,
          prev_sentence: explanationContext.prevSentence,
          next_sentence: explanationContext.nextSentence,
          lookup_origin: toExplainLookupOrigin(origin),
          style: "default",
          learning_language: learningLanguage,
          explanation_locale: explanationLocale,
        });
      }

      const normalizedKeyWord = input.keyWord?.trim()
        ? normalizeLookupInput(input.keyWord)
        : undefined;
      scheduleDictionaryLookup({
        lookupWord: cleanWord,
        keyWord:
          normalizedKeyWord && normalizedKeyWord !== cleanWord
            ? normalizedKeyWord
            : undefined,
      });
    },
    [
      clearPendingDictionaryLookup,
      createLookupSessionId,
      emitLookupObservation,
      explanationLocale,
      learningLanguage,
      resetConversation,
      scheduleDictionaryLookup,
      startContextExplanation,
    ],
  );

  // Backward-compatible positional facade. Context-aware call sites migrate to
  // openLookup so they can provide explicit scene, resource, and locator data.
  const handleWordClick = useCallback(
    (
      word: string,
      sentence: string,
      keyWord?: string,
      sourceMeta?: LookupSourceMeta,
      origin?: LookupOrigin,
    ) => {
      openLookup({
        text: word,
        sentence,
        keyWord,
        source: sourceMeta
          ? {
              sourceType: sourceMeta.sourceType,
              sourceId: sourceMeta.sourceId,
              resourceId: sourceMeta.sourceId,
              sourceTitle: sourceMeta.sourceTitle,
              chapterTitle: sourceMeta.chapterTitle,
            }
          : undefined,
        location:
          sourceMeta?.sentenceIndex !== undefined &&
          sourceMeta.sentenceIndex !== null
            ? { sentenceIndex: sourceMeta.sentenceIndex }
            : undefined,
        lookupOrigin: origin,
      });
    },
    [openLookup],
  );

  // Close inspector
  const closeInspector = useCallback(() => {
    cancelActiveExplanation();
    resetConversation();
    clearPendingDictionaryLookup();
    setContextualLookupSession(null);
    lookupObservationContextRef.current = null;
    setLookupObservationContext(null);
    setActiveInspectorSection("dictionary");
    setSelectedWord(null);
    setLookupRequest(null);
    setInspectorData(null);
    setIsInspecting(false);
    setContextExplanation("");
    setIsExplaining(false);
    setGeneratedImage(null);
    setIsGeneratingImage(false);
    setImagePrompt(null);
    setIsPhrase(false);
    setLookupSource({
      sourceType: "sentence_study",
      sourceId: null,
      sourceTitle: null,
      chapterTitle: null,
    });
    setLookupOrigin(null);
  }, [
    cancelActiveExplanation,
    clearPendingDictionaryLookup,
    resetConversation,
  ]);

  // Change explanation style
  const changeExplainStyle = useCallback(
    (newStyle: string) => {
      const style = newStyle.trim();
      if (
        !["default", "simple", "deep", "brief"].includes(style) ||
        style === explainStyle
      ) {
        return;
      }
      const nextStyle = style as ExplanationStyle;
      setExplainStyle(nextStyle);
      emitLookupObservation({
        type: "explanation_style_selected",
        style: nextStyle,
      });
    },
    [emitLookupObservation, explainStyle],
  );

  const generateImage = useCallback(async () => {
    const observationContext = lookupObservationContextRef.current;
    if (!imagePrompt || !selectedWord || !observationContext) return;

    const isOriginatingInspectorActive = () =>
      lookupObservationContextRef.current?.inspectorSessionId ===
      observationContext.inspectorSessionId;
    emitLookupObservationForContext(observationContext, {
      type: "visualization_requested",
    });
    setIsGeneratingImage(true);
    try {
      const genData = await apiPost("/api/generated-images/generate", {
        word: selectedWord,
        sentence: currentSentenceContext,
        image_prompt: imagePrompt,
      });

      if (isOriginatingInspectorActive()) {
        setGeneratedImage(genData.image_url);
      }
      emitLookupObservationForContext(observationContext, {
        type: "visualization_completed",
      });
    } catch (error) {
      emitLookupObservationForContext(observationContext, {
        type: "visualization_failed",
        errorCode: "request_failed",
      });
      reportSharedActionFailure(error, {
        operation: "dictionary.visualization.generate",
      });
    } finally {
      if (isOriginatingInspectorActive()) {
        setIsGeneratingImage(false);
      }
    }
  }, [
    currentSentenceContext,
    emitLookupObservationForContext,
    imagePrompt,
    selectedWord,
  ]);

  const recordLookupInteraction = useCallback(
    (
      detail: Extract<
        LookupObservationDetail,
        | { type: "pronunciation_requested" }
        | { type: "section_viewed" }
        | { type: "vocabulary_mastery_changed" }
        | { type: "vocabulary_review_enrolled" }
      >,
    ) => {
      if (detail.type === "section_viewed") {
        setActiveInspectorSection(detail.section);
      }
      emitLookupObservationForContext(lookupObservationContext, detail);
    },
    [emitLookupObservationForContext, lookupObservationContext],
  );

  const prefetchContextExplanation = useCallback(
    (word: string, sentence: string, style = "default") => {
      const cleanWord = (word || "").toLowerCase().trim();
      const cleanSentence = (sentence || "").trim();
      const requestedStyle = (style || "default").trim() || "default";
      const cleanStyle = ["default", "simple", "deep", "brief"].includes(
        requestedStyle,
      )
        ? (requestedStyle as ExplanationStyle)
        : "default";

      if (!cleanWord || cleanWord.length < 2 || !cleanSentence) {
        return;
      }

      const key = `${cleanWord}::${cleanSentence}::${cleanStyle}`;
      if (prefetchInFlightRef.current.has(key)) {
        return;
      }

      const prefetchPromise = (async () => {
        try {
          await prefetchExplanation({
            text: cleanWord,
            sentence: cleanSentence,
            style: cleanStyle,
            learning_language: learningLanguage,
            explanation_locale: explanationLocale,
          });
        } catch (error) {
          reportSharedActionFailure(error, {
            operation: "dictionary.explanation.prefetch",
            severity: "warning",
          });
        }
      })();

      prefetchInFlightRef.current.set(key, prefetchPromise);
      void prefetchPromise.finally(() => {
        prefetchInFlightRef.current.delete(key);
      });
    },
    [explanationLocale, learningLanguage, prefetchExplanation],
  );

  return {
    selectedWord,
    isPhrase,
    inspectorData,
    isInspecting,
    currentSentenceContext,
    contextExplanation,
    isExplaining,
    explainStyle,
    generatedImage,
    isGeneratingImage,
    imagePrompt,
    contextualLookupSession,
    conversation,
    lookupObservationContext,
    activeInspectorSection,
    openLookup,
    handleWordClick,
    closeInspector,
    changeExplainStyle,
    setCurrentSentenceContext,
    setExtraContext: updateExtraContext,
    generateImage,
    recordLookupInteraction,
    prefetchContextExplanation,
  };
}

export default useWordExplainer;
