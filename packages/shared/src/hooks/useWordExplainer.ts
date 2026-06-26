import {
  useState,
  useEffect,
  useRef,
  useCallback,
  type SetStateAction,
} from "react";
import { parseJSONSSEStream } from "../utils/sseParser";
import { apiPost, apiGet, authFetch } from "@lumoralingo/api";

export interface ExtraContext {
  prevSentence: string | null;
  nextSentence: string | null;
}

export interface InspectorData {
  word: string;
  ldoce: any;
  collins: any;
  sources: InspectorSourceData[];
  found: boolean;
}

export interface InspectorSourceData {
  sourceId: string;
  displayName: string;
  found: boolean;
  entry?: any;
  entries: any[];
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

export interface LookupSourceMeta {
  sourceType?: string;
  sourceId?: string | null;
}

export interface LookupLoggedPayload {
  id?: number;
  lookupWord: string;
  selectedText: string;
  contextSentence: string;
  sourceType: string;
  sourceId?: string | null;
}

export interface UseWordExplainerOptions {
  onLookupLogged?: (payload: LookupLoggedPayload) => void;
  streamExplanation?: WordExplanationStreamer;
  prefetchExplanation?: WordExplanationPrefetcher;
  deferDictionaryLookup?: boolean;
  dictionaryLookupDelayMs?: number;
  logLookups?: boolean;
  dictionarySourceIds?: string[];
  getDictionarySourceIds?: () => string[] | null | undefined;
}

export interface ExplainWordPayload {
  text: string;
  sentence: string;
  prev_sentence?: string | null;
  next_sentence?: string | null;
  style: string;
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

const defaultStreamExplanation: WordExplanationStreamer = async (
  payload,
  handlers,
) => {
  const res = await authFetch("/api/sentence-study/explain-word", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

  if (!handlers.isCurrent()) return;
  if (!res.ok) throw new Error("Failed to fetch");

  await parseJSONSSEStream(res, {
    onChunk: (text) => {
      if (handlers.isCurrent()) {
        handlers.onChunk(text);
      }
    },
    onEvent: (type: string, data: any) => {
      console.log("[useWordExplainer] SSE Event:", type, data);
      if (type === "image_check" && handlers.isCurrent()) {
        if (data.suitable && data.image_prompt) {
          console.log("[useWordExplainer] Image suitable, prompt received");
          handlers.onImagePrompt(data.image_prompt);
        }
      }
    },
    onError: handlers.onError,
  });

  handlers.onDone();
};

const defaultPrefetchExplanation: WordExplanationPrefetcher = async (
  payload,
) => {
  const res = await authFetch("/api/sentence-study/explain-word", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    return;
  }

  await parseJSONSSEStream(res);
};

const getExplanationRequestKey = (payload: ExplainWordPayload) =>
  JSON.stringify([
    payload.text,
    payload.sentence,
    payload.prev_sentence || "",
    payload.next_sentence || "",
    payload.style,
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

const getDefaultDictionarySourceIds = (
  sources: DictionarySourceSummary[],
): string[] => {
  const readyEntrySources = sources.filter(isReadyEntrySource);
  const freeSourceIds = readyEntrySources
    .filter(
      (source) =>
        source.kind === "free" || source.license?.redistributable === true,
    )
    .map((source) => source.source_id);

  return freeSourceIds.length > 0
    ? freeSourceIds
    : readyEntrySources.map((source) => source.source_id);
};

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

const sourceLooksLike = (source: any, pattern: RegExp) => {
  const values = [
    source?.source_id,
    source?.display_name,
    source?.format,
    source?.compiler_version,
    source?.parser_version,
  ];
  return values.some((value) =>
    pattern.test(String(value || "").toLowerCase()),
  );
};

const getPrimaryDefinition = (definitions: any[] | undefined) =>
  (definitions || []).find((definition) => definition?.text)?.text || "";

const getPrimaryTranslation = (sense: any) =>
  (sense?.translations || []).find(Boolean) ||
  (sense?.definitions || []).find((definition: any) => definition?.translation)
    ?.translation ||
  "";

const toDisplayExamples = (examples: any[] | undefined) =>
  (examples || []).map((example) => ({
    text: example?.text,
    translation: example?.translation,
    source: example?.source,
    grammar_pattern: example?.metadata?.grammar_pattern,
  }));

const toDisplaySenses = (entry: any) => {
  const senses = Array.isArray(entry?.senses) ? entry.senses : [];
  if (senses.length > 0) {
    return senses.map((sense: any, index: number) => ({
      index: sense?.index ?? index + 1,
      grammar: sense?.grammar,
      part_of_speech: sense?.part_of_speech,
      domain: sense?.metadata?.domain,
      definition: sense?.definition || getPrimaryDefinition(sense?.definitions),
      definition_cn: sense?.definition_cn || getPrimaryTranslation(sense),
      examples: toDisplayExamples(sense?.examples),
      synonyms: (sense?.related_terms || [])
        .filter((term: any) => term?.relation === "synonym")
        .map((term: any) => term?.term)
        .filter(Boolean),
      note: sense?.metadata?.note,
    }));
  }

  const definitions = Array.isArray(entry?.definitions)
    ? entry.definitions
    : [];
  if (definitions.length === 0) {
    return [];
  }

  return definitions.map((definition: any, index: number) => ({
    index: index + 1,
    definition: definition?.text,
    definition_cn: definition?.translation,
    examples: toDisplayExamples(entry?.examples),
  }));
};

const toDisplayEntry = (entry: any) => {
  if (!entry) {
    return null;
  }

  const pronunciations = Array.isArray(entry?.pronunciations)
    ? entry.pronunciations
    : [];
  const ukPronunciation = pronunciations.find(
    (item: any) => String(item?.region || "").toLowerCase() === "uk",
  );
  const usPronunciation = pronunciations.find(
    (item: any) => String(item?.region || "").toLowerCase() === "us",
  );
  const primaryPronunciation = pronunciations[0];
  const senses = toDisplaySenses(entry);

  return {
    headword: entry.headword || entry.word,
    part_of_speech: senses.find((sense: any) => sense.part_of_speech)
      ?.part_of_speech,
    pronunciation: primaryPronunciation?.value,
    pronunciation_uk: ukPronunciation?.value,
    pronunciation_us: usPronunciation?.value,
    audio_uk: ukPronunciation?.audio,
    audio_us: usPronunciation?.audio,
    inflections: (entry.forms || []).map((form: any) => ({
      form: form?.form,
      label: form?.label,
    })),
    senses,
    phrasal_verbs: (entry.phrases || [])
      .filter((phrase: any) => phrase?.type === "phrasal_verb")
      .map((phrase: any) => ({
        phrase: phrase?.phrase,
        definition: getPrimaryDefinition(phrase?.definitions),
        definition_cn:
          (phrase?.translations || []).find(Boolean) ||
          phrase?.definitions?.find(
            (definition: any) => definition?.translation,
          )?.translation,
      })),
    collocations: (entry.collocations || []).map((phrase: any) => ({
      pattern: phrase?.phrase,
      examples: toDisplayExamples(phrase?.examples),
    })),
  };
};

const toInspectorSourceData = (
  lookup: any,
  sourceMeta?: any,
): InspectorSourceData => {
  const displayEntry = toDisplayEntry(lookup?.entry);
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

const fetchLegacyDictionaries = async (
  word: string,
): Promise<InspectorData> => {
  const [ldoceData, collinsData] = await Promise.all([
    apiGet(`/api/dictionary/ldoce/${encodeURIComponent(word)}`).catch(
      () => null,
    ),
    apiGet(`/api/dictionary/collins/${encodeURIComponent(word)}`).catch(
      () => null,
    ),
  ]);

  const sources: InspectorSourceData[] = [];
  if (ldoceData) {
    sources.push({
      sourceId: "ldoce",
      displayName: "LDOCE",
      found: Boolean(ldoceData?.found),
      entries: ldoceData?.entries || [],
      raw: ldoceData,
    });
  }
  if (collinsData) {
    sources.push({
      sourceId: "collins",
      displayName: "Collins",
      found: Boolean(collinsData?.found),
      entry: collinsData?.entry,
      entries: collinsData?.entry ? [collinsData.entry] : [],
      raw: collinsData,
    });
  }

  return {
    word,
    ldoce: ldoceData,
    collins: collinsData,
    sources,
    found: !!(ldoceData?.found || collinsData?.found),
  };
};

/**
 * useWordExplainer - Shared hook for word/phrase explanation functionality
 */
export function useWordExplainer(options: UseWordExplainerOptions = {}) {
  const {
    onLookupLogged,
    streamExplanation = defaultStreamExplanation,
    prefetchExplanation = defaultPrefetchExplanation,
    deferDictionaryLookup = false,
    dictionaryLookupDelayMs = 350,
    logLookups = true,
    dictionarySourceIds,
    getDictionarySourceIds,
  } = options;
  // State
  const [selectedWord, setSelectedWord] = useState<string | null>(null);
  const [lookupWord, setLookupWord] = useState<string | null>(null);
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

  // Extra context for enhanced explanations
  const [extraContext, setExtraContext] = useState<ExtraContext>({
    prevSentence: null,
    nextSentence: null,
  });
  const extraContextRef = useRef<ExtraContext>(extraContext);

  // Streaming explanation state
  const [contextExplanation, setContextExplanation] = useState("");
  const [isExplaining, setIsExplaining] = useState(false);
  const [explainStyle, setExplainStyle] = useState("default");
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

  // Fetch dictionary data when lookupWord changes
  useEffect(() => {
    if (!lookupWord) {
      setInspectorData(null);
      if (!dictionaryLookupTimerRef.current) {
        setIsInspecting(false);
      }
      return;
    }

    let cancelled = false;
    setIsInspecting(true);

    const fetchConfiguredDictionaries = async (
      word: string,
    ): Promise<InspectorData> => {
      try {
        const sourcesResponse = await apiGet("/api/dictionary/sources");
        const sourceItems: DictionarySourceSummary[] = Array.isArray(
          sourcesResponse?.items,
        )
          ? sourcesResponse.items
          : [];
        if (sourceItems.length === 0) {
          throw new Error("No dictionary sources returned");
        }

        const directSourceIds = normalizeSourceIds(dictionarySourceIds);
        const getterSourceIds = normalizeSourceIds(getDictionarySourceIds?.());
        const persistedSourceIds = getPersistedDictionarySourceIds();
        const selectedSourceIds =
          directSourceIds.length > 0
            ? directSourceIds
            : getterSourceIds.length > 0
              ? getterSourceIds
              : persistedSourceIds;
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
        if (hasExplicitSourceSelection && sourceIds.length === 0) {
          return {
            word,
            ldoce: null,
            collins: null,
            sources: [],
            found: false,
          };
        }
        const query =
          sourceIds.length > 0
            ? `?${sourceIds
                .map((sourceId) => `source_id=${encodeURIComponent(sourceId)}`)
                .join("&")}`
            : "";
        const lookupResponse = await apiGet(
          `/api/dictionary/sources/lookup/${encodeURIComponent(word)}${query}`,
        );
        const lookupResults = Array.isArray(lookupResponse?.results)
          ? lookupResponse.results
          : [];
        const sourceMetaById = new Map(
          sourceItems.map((source) => [source.source_id, source]),
        );
        const sourceResults = lookupResults.map((lookup: any) =>
          toInspectorSourceData(lookup, sourceMetaById.get(lookup?.source_id)),
        );

        const ldoceSource = sourceResults.find((source: InspectorSourceData) =>
          sourceLooksLike(
            sourceMetaById.get(source.sourceId) || source,
            /ldoce|longman/,
          ),
        );
        const collinsSource = sourceResults.find(
          (source: InspectorSourceData) =>
            sourceLooksLike(
              sourceMetaById.get(source.sourceId) || source,
              /collins|cobuild/,
            ),
        );
        const ldoceData = ldoceSource
          ? {
              word,
              found: ldoceSource.found,
              entries: ldoceSource.entries,
            }
          : null;
        const collinsData = collinsSource
          ? {
              word,
              found: collinsSource.found,
              entry: collinsSource.entry,
            }
          : null;

        return {
          word,
          ldoce: ldoceData,
          collins: collinsData,
          sources: sourceResults,
          found: sourceResults.some(
            (source: InspectorSourceData) => source.found,
          ),
        };
      } catch (error) {
        const configuredSourceIds =
          normalizeSourceIds(dictionarySourceIds).length > 0
            ? normalizeSourceIds(dictionarySourceIds)
            : normalizeSourceIds(getDictionarySourceIds?.()).length > 0
              ? normalizeSourceIds(getDictionarySourceIds?.())
              : getPersistedDictionarySourceIds();
        if (configuredSourceIds.length > 0) {
          console.warn(
            "[useWordExplainer] Configured source registry lookup failed; legacy dictionary fallback is suppressed.",
            error,
          );
          return {
            word,
            ldoce: null,
            collins: null,
            sources: [],
            found: false,
          };
        }
        console.warn(
          "[useWordExplainer] Source registry lookup failed; falling back to legacy endpoints.",
          error,
        );
        return fetchLegacyDictionaries(word);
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
              }).catch((err) => {
                console.error("Failed to log vocab lookup:", err);
                return null;
              })
            : Promise.resolve(null);

        // 1. Try initial lookup (either keyWord or full phrase)
        let combinedData = await fetchConfiguredDictionaries(lookupWord);
        if (!cancelled) {
          setInspectorData(combinedData);
        }

        // 2. Heuristic Fallback: If not found and it's a phrase, try to find a key word
        if (!combinedData.found && lookupWord.includes(" ")) {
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
          });
        }
      } catch (e) {
        console.error("Dictionary fetch error:", e);
      } finally {
        if (!cancelled) setIsInspecting(false);
      }
    };

    fetchData();
    return () => {
      cancelled = true;
    };
    // Note: currentSentenceContext is intentionally excluded from deps
    // because we only want to log/fetch when lookupWord changes.
    // The context is captured at the time of lookup.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    lookupWord,
    lookupSource,
    logLookups,
    dictionarySourceIdsKey,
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
    (wordToLookup: string) => {
      clearPendingDictionaryLookup();

      if (!deferDictionaryLookup) {
        setLookupWord(wordToLookup);
        return;
      }

      setIsInspecting(true);
      dictionaryLookupTimerRef.current = setTimeout(() => {
        dictionaryLookupTimerRef.current = null;
        setLookupWord(wordToLookup);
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
            onError: (err) => {
              console.error("Stream error:", err);
              if (isCurrent()) setIsExplaining(false);
              clearCurrentCleanup();
            },
          });

          if (typeof maybeCleanup === "function") {
            if (cancelled) {
              maybeCleanup();
            } else {
              cleanupStream = maybeCleanup;
            }
          }
        } catch (e) {
          console.error("Stream error:", e);
          if (isCurrent()) {
            setIsExplaining(false);
          }
          clearCurrentCleanup();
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
    };

    if (activeExplanationKeyRef.current === getExplanationRequestKey(payload)) {
      return;
    }

    return startContextExplanation(payload);
  }, [
    selectedWord,
    currentSentenceContext,
    explainStyle,
    extraContext,
    startContextExplanation,
  ]);

  // Handle word/phrase click
  const handleWordClick = useCallback(
    (
      word: string,
      sentence: string,
      keyWord?: string,
      sourceMeta?: LookupSourceMeta,
    ) => {
      if (!word) return;
      const cleanWord = word.toLowerCase().trim();
      if (cleanWord.length < 2) return;

      const hasMultipleWords = cleanWord.includes(" ");

      setIsPhrase(hasMultipleWords);
      setInspectorData(null);
      setIsInspecting(false);
      clearPendingDictionaryLookup();
      setLookupWord(null);
      setCurrentSentenceContext(sentence || "");
      setContextExplanation("");
      setGeneratedImage(null);
      setIsGeneratingImage(false);
      setImagePrompt(null);
      setExplainStyle("default");
      setLookupSource({
        sourceType: sourceMeta?.sourceType || "sentence_study",
        sourceId: sourceMeta?.sourceId || null,
      });

      setSelectedWord(cleanWord);

      if (sentence) {
        const explanationContext = extraContextRef.current;
        startContextExplanation({
          text: cleanWord,
          sentence,
          prev_sentence: explanationContext.prevSentence,
          next_sentence: explanationContext.nextSentence,
          style: "default",
        });
      }

      const wordToLookup =
        keyWord && keyWord.trim() ? keyWord.toLowerCase().trim() : cleanWord;
      scheduleDictionaryLookup(wordToLookup);
    },
    [
      clearPendingDictionaryLookup,
      scheduleDictionaryLookup,
      startContextExplanation,
    ],
  );

  // Close inspector
  const closeInspector = useCallback(() => {
    cancelActiveExplanation();
    clearPendingDictionaryLookup();
    setSelectedWord(null);
    setLookupWord(null);
    setInspectorData(null);
    setIsInspecting(false);
    setContextExplanation("");
    setIsExplaining(false);
    setGeneratedImage(null);
    setImagePrompt(null);
    setIsPhrase(false);
    setLookupSource({ sourceType: "sentence_study", sourceId: null });
  }, [cancelActiveExplanation]);

  // Change explanation style
  const changeExplainStyle = useCallback((newStyle: string) => {
    setExplainStyle(newStyle);
  }, []);

  const generateImage = useCallback(async () => {
    if (!imagePrompt || !selectedWord) return;

    setIsGeneratingImage(true);
    try {
      const genData = await apiPost("/api/generated-images/generate", {
        word: selectedWord,
        sentence: currentSentenceContext,
        image_prompt: imagePrompt,
      });

      console.log("[useWordExplainer] Image URL received:", genData.image_url);
      setGeneratedImage(genData.image_url);
    } catch (e) {
      console.error("[useWordExplainer] Image generation failed", e);
    } finally {
      setIsGeneratingImage(false);
    }
  }, [imagePrompt, selectedWord, currentSentenceContext]);

  const prefetchContextExplanation = useCallback(
    (word: string, sentence: string, style = "default") => {
      const cleanWord = (word || "").toLowerCase().trim();
      const cleanSentence = (sentence || "").trim();
      const cleanStyle = (style || "default").trim() || "default";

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
          });
        } catch (e) {
          console.error("[useWordExplainer] Prefetch explanation failed:", e);
        }
      })();

      prefetchInFlightRef.current.set(key, prefetchPromise);
      void prefetchPromise.finally(() => {
        prefetchInFlightRef.current.delete(key);
      });
    },
    [prefetchExplanation],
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
    handleWordClick,
    closeInspector,
    changeExplainStyle,
    setCurrentSentenceContext,
    setExtraContext: updateExtraContext,
    generateImage,
    prefetchContextExplanation,
  };
}

export default useWordExplainer;
