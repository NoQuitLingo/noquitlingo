import { useState, useEffect, useRef, useCallback } from "react";
import { apiGet, apiPost, authFetch } from "@lumoralingo/api";
import EventSource from "react-native-sse";
import { getApiBaseUrl } from "../lib/platform-init";
import { buildAuthenticatedSseOptions } from "../lib/authenticatedSse";

export interface ExtraContext {
  prevSentence: string | null;
  nextSentence: string | null;
}

export interface InspectorData {
  word: string;
  ldoce: any;
  collins: any;
  found: boolean;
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

interface UseWordExplainerOptions {
  onLookupLogged?: (payload: LookupLoggedPayload) => void;
}

/**
 * useWordExplainer for React Native Mobile
 * Uses react-native-sse for real-time streaming
 */
export function useWordExplainer(options: UseWordExplainerOptions = {}) {
  const { onLookupLogged } = options;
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

  const [extraContext, setExtraContext] = useState<ExtraContext>({
    prevSentence: null,
    nextSentence: null,
  });

  const [contextExplanation, setContextExplanation] = useState("");
  const [isExplaining, setIsExplaining] = useState(false);
  const [explainStyle, setExplainStyle] = useState("default");
  const [generatedImage, setGeneratedImage] = useState<string | null>(null);
  const [isGeneratingImage, setIsGeneratingImage] = useState(false);
  const [imagePrompt, setImagePrompt] = useState<string | null>(null);

  // Request ID for cancelling stale requests
  const requestIdRef = useRef(0);
  // EventSource instance ref for cleanup
  const eventSourceRef = useRef<EventSource | null>(null);
  const prefetchInFlightRef = useRef<Map<string, Promise<void>>>(new Map());

  // Fetch dictionary data when lookupWord changes
  useEffect(() => {
    if (!lookupWord) {
      setInspectorData(null);
      setIsInspecting(false);
      return;
    }

    let cancelled = false;
    setIsInspecting(true);

    const fetchBothDictionaries = async (
      word: string,
    ): Promise<InspectorData> => {
      try {
        const [ldoceData, collinsData] = await Promise.all([
          apiGet(`/api/dictionary/ldoce/${encodeURIComponent(word)}`).catch(
            () => null,
          ),
          apiGet(`/api/dictionary/collins/${encodeURIComponent(word)}`).catch(
            () => null,
          ),
        ]);

        return {
          word,
          ldoce: ldoceData,
          collins: collinsData,
          found: !!(ldoceData?.found || collinsData?.found),
        };
      } catch (e) {
        console.error("Dictionary fetch error:", e);
        return { word, ldoce: null, collins: null, found: false };
      }
    };

    const fetchData = async () => {
      try {
        if (lookupWord) {
          const logRes = await apiPost("/api/vocabulary/log", {
            word: lookupWord,
            context_sentence: currentSentenceContext,
            source_type: lookupSource.sourceType || "sentence_study",
            source_id: lookupSource.sourceId || undefined,
          }).catch((err) => {
            console.error("Failed to log vocab lookup:", err);
            return null;
          });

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
        }

        let combinedData = await fetchBothDictionaries(lookupWord);

        // Heuristic Fallback: If not found and it's a phrase, try to find a key word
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

          candidates.sort((a, b) => b.length - a.length);

          if (candidates.length > 0) {
            const fallbackWord = candidates[0];
            const fallbackData = await fetchBothDictionaries(fallbackWord);

            if (fallbackData.found) {
              combinedData = fallbackData;
            }
          }
        }

        if (!cancelled) {
          setInspectorData(combinedData);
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
  }, [lookupWord, lookupSource]);

  // Stream context explanation using react-native-sse
  useEffect(() => {
    if (!selectedWord || !currentSentenceContext) {
      return;
    }

    const currentRequestId = ++requestIdRef.current;
    let cancelled = false;

    // Cleanup previous EventSource
    if (eventSourceRef.current) {
      eventSourceRef.current.removeAllEventListeners();
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }

    setIsExplaining(true);
    setContextExplanation("");
    setImagePrompt(null);

    const url = `${getApiBaseUrl()}/api/sentence-study/explain-word`;

    const connect = async () => {
      try {
        const options = await buildAuthenticatedSseOptions({
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "text/event-stream",
          },
          body: JSON.stringify({
            text: selectedWord,
            sentence: currentSentenceContext,
            prev_sentence: extraContext.prevSentence,
            next_sentence: extraContext.nextSentence,
            style: explainStyle,
          }),
          pollingInterval: 0,
          debug: false,
        });

        if (cancelled || requestIdRef.current !== currentRequestId) {
          return;
        }

        const es = new EventSource(url, options);
        eventSourceRef.current = es;

        es.addEventListener("message", (event) => {
          if (requestIdRef.current !== currentRequestId) return;

          const data = event.data;
          if (!data) return;

          try {
            const parsed = JSON.parse(data);

            if (parsed.type === "chunk") {
              setContextExplanation((prev) => prev + parsed.content);
            } else if (parsed.type === "image_check") {
              if (parsed.suitable && parsed.image_prompt) {
                setImagePrompt(parsed.image_prompt);
              }
            } else if (parsed.type === "done") {
              setIsExplaining(false);
            }
          } catch (e) {
            console.error("[useWordExplainer] SSE parse error:", e);
          }
        });

        es.addEventListener("error", (event: any) => {
          if (requestIdRef.current !== currentRequestId) return;

          if (event.type === "error") {
            console.error(
              "[useWordExplainer] SSE Connection error:",
              event.message,
            );
          } else if (event.type === "exception") {
            console.error("[useWordExplainer] SSE Exception:", event.message);
          }
          setIsExplaining(false);
        });

        es.addEventListener("close" as any, () => {
          if (requestIdRef.current === currentRequestId) {
            setIsExplaining(false);
          }
        });
      } catch (error) {
        if (!cancelled && requestIdRef.current === currentRequestId) {
          console.error("[useWordExplainer] Failed to start SSE:", error);
          setIsExplaining(false);
        }
      }
    };

    void connect();

    return () => {
      cancelled = true;
      if (eventSourceRef.current) {
        eventSourceRef.current.removeAllEventListeners();
        eventSourceRef.current.close();
        eventSourceRef.current = null;
      }
    };
  }, [selectedWord, currentSentenceContext, explainStyle, extraContext]);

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

      const wordToLookup =
        keyWord && keyWord.trim() ? keyWord.toLowerCase().trim() : cleanWord;
      setLookupWord(wordToLookup);
    },
    [],
  );

  // Close inspector
  const closeInspector = useCallback(() => {
    // Cleanup EventSource when closing
    if (eventSourceRef.current) {
      eventSourceRef.current.removeAllEventListeners();
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }

    setSelectedWord(null);
    setLookupWord(null);
    setInspectorData(null);
    setContextExplanation("");
    setGeneratedImage(null);
    setImagePrompt(null);
    setIsPhrase(false);
    setLookupSource({ sourceType: "sentence_study", sourceId: null });
  }, []);

  // Change explanation style
  const changeExplainStyle = useCallback((newStyle: string) => {
    setExplainStyle(newStyle);
  }, []);

  // Generate image
  const generateImage = useCallback(async () => {
    if (!imagePrompt || !selectedWord) return;

    setIsGeneratingImage(true);
    try {
      const genData = await apiPost("/api/generated-images/generate", {
        word: selectedWord,
        sentence: currentSentenceContext,
        image_prompt: imagePrompt,
      });
      setGeneratedImage(genData.image_url);
    } catch (e) {
      console.error("Image generation failed", e);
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

      const request = (async () => {
        try {
          const response = await authFetch("/api/sentence-study/explain-word", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              text: cleanWord,
              sentence: cleanSentence,
              style: cleanStyle,
            }),
          });
          if (response.ok) {
            await response.text();
          }
        } catch (error) {
          console.error("[useWordExplainer] Prefetch explanation failed:", error);
        }
      })();

      prefetchInFlightRef.current.set(key, request);
      void request.finally(() => {
        prefetchInFlightRef.current.delete(key);
      });
    },
    [],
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
    setExtraContext,
    generateImage,
    prefetchContextExplanation,
  };
}

export default useWordExplainer;
