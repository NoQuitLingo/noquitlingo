import { useState, useCallback, useRef, useEffect, useMemo } from "react";
import { contentProgressApi, sentenceStudyApi, readingApi } from "@lumoralingo/api";
import { parseJSONSSEStream, parseTextSSEStream } from "../utils/sseParser";
import {
  getSentenceStudySentenceCount,
  isSentenceStudyCapableBundle,
} from "../utils/sentenceStudyCapabilities";
import { useWordExplainer } from "./useWordExplainer";

export interface StudyProgress {
  studied_count: number;
  current_index: number;
  clear_count: number;
  unclear_count: number;
}

export type ViewState =
  | "LOADING"
  | "OVERVIEW"
  | "STUDYING"
  | "COMPLETED"
  | "ERROR";

function getLocalDateString(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function getValidSentenceAnchorIndex(anchor: unknown, total: number): number | null {
  if (!anchor || typeof anchor !== "object") {
    return null;
  }
  const record = anchor as { kind?: unknown; index?: unknown };
  if (record.kind !== "sentence" || typeof record.index !== "number") {
    return null;
  }
  const index = Math.floor(record.index);
  if (!Number.isFinite(index) || index < 0 || index >= total) {
    return null;
  }
  return index;
}

export function useSentenceStudy(sourceId: string) {
  // State
  const [view, setView] = useState<ViewState>("LOADING");
  const [article, setArticle] = useState<any>(null);
  const [progress, setProgress] = useState<StudyProgress>({
    studied_count: 0,
    current_index: 0,
    clear_count: 0,
    unclear_count: 0,
  });
  const [currentIndex, setCurrentIndex] = useState(0);
  const [overview, setOverview] = useState<any>(null);
  const [overviewStream, setOverviewStream] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Simplification State
  const [isSimplifying, setIsSimplifying] = useState(false);
  const [simplifiedText, setSimplifiedText] = useState<string | null>(null);
  const [simplifyStage, setSimplifyStage] = useState(1);
  const [simplifyingType, setSimplifyingType] = useState<string | null>(null);

  // Stats Tracking
  const [startTime, setStartTime] = useState(Date.now());
  const [wordClicks, setWordClicks] = useState<string[]>([]);
  const [phraseClicks, setPhraseClicks] = useState<string[]>([]);
  const [studyHighlights, setStudyHighlights] = useState<any>(null);
  const [collocations, setCollocations] = useState<any[]>([]);

  // External hooks
  const explainer = useWordExplainer();

  // Helper: Flatten Sentences
  const flatSentences = useMemo(() => {
    if (!article?.blocks) return article?.sentences || [];
    const sentences: any[] = [];
    article.blocks.forEach((block: any) => {
      if (block.type === "paragraph" && block.sentences) {
        block.sentences.forEach((text: string) => sentences.push({ text }));
      }
    });
    return sentences;
  }, [article]);

  const currentSentence = flatSentences[currentIndex];

  // Initialize
  const init = useCallback(async () => {
    setView("LOADING");
    try {
      console.log(
        "[useSentenceStudy] Fetching article and progress for:",
        sourceId,
      );

      let art, prog, contentProgress;

      try {
        art = await readingApi.getArticleDetail(sourceId);
        console.log("[useSentenceStudy] Article loaded:", art?.id);
      } catch (e) {
        console.error("[useSentenceStudy] getArticleDetail failed:", e);
        throw e;
      }

      try {
        prog = await sentenceStudyApi.getProgress(sourceId);
        console.log("[useSentenceStudy] Progress loaded:", prog);
      } catch (e) {
        console.error("[useSentenceStudy] getProgress failed:", e);
        // If progress fails, use default
        prog = {
          studied_count: 0,
          current_index: 0,
          clear_count: 0,
          unclear_count: 0,
        };
      }

      try {
        contentProgress = await contentProgressApi.getProgress("epub", sourceId);
        console.log("[useSentenceStudy] Content progress loaded:", contentProgress);
      } catch (e) {
        console.error("[useSentenceStudy] getContentProgress failed:", e);
        contentProgress = null;
      }

      const total = getSentenceStudySentenceCount(art);
      const contentResumeIndex = getValidSentenceAnchorIndex(
        contentProgress?.anchor,
        total,
      );
      const resumeIndex =
        contentResumeIndex ??
        (Number.isFinite(prog.current_index) ? prog.current_index || 0 : 0);
      const completedByContentProgress =
        contentResumeIndex !== null && total > 0 && contentResumeIndex >= total - 1;
      const mergedProgress = { ...prog, current_index: resumeIndex };
      if (!isSentenceStudyCapableBundle(art)) {
        setArticle(art);
        setProgress(mergedProgress);
        setErrorMessage(
          "This content is not available for Sentence Study. Open it in Reading instead.",
        );
        setView("ERROR");
        return;
      }

      setErrorMessage(null);
      setArticle(art);
      setProgress(mergedProgress);

      // Check if completed
      if (
        completedByContentProgress ||
        (mergedProgress.current_index >= total && total > 0)
      ) {
        const highlights = await sentenceStudyApi.getStudyHighlights(
          sourceId,
          total,
        );
        setStudyHighlights(highlights);
        setView("COMPLETED");
        return;
      }

      setCurrentIndex(resumeIndex);
      setView("OVERVIEW");

      // Start Overview Stream
      const res = await sentenceStudyApi.getOverview(
        art.title,
        art.full_text,
        total,
      );

      // Check if response is SSE stream (text/event-stream)
      const contentType = res.headers?.get?.("content-type") || "";
      const isStream =
        contentType.includes("text/event-stream") || res.body !== null;

      if (isStream) {
        // Handle SSE stream
        try {
          await parseJSONSSEStream(res, {
            onChunk: (c) => setOverviewStream((p) => p + c),
            onDone: (d) => setOverview(d.overview),
          });
        } catch (e) {
          console.error("[useSentenceStudy] SSE parse error:", e);
          // Fallback: use stream content directly
          setOverview({
            overview: overviewStream || "Overview generation failed.",
          });
        }
      } else {
        // Handle JSON response
        const json = await res.json();
        console.log("[useSentenceStudy] Overview JSON:", json);
        setOverview(json);
      }
    } catch (e) {
      console.error("[useSentenceStudy] Full error:", e);
      setErrorMessage("Failed to load this Sentence Study session.");
      setView("ERROR");
    }
  }, [sourceId]);

  // Start Studying
  const startStudying = useCallback(() => {
    setStartTime(Date.now());
    setView("STUDYING");
  }, []);

  const saveContentProgress = useCallback(
    (index: number) => {
      if (!Number.isFinite(index) || flatSentences.length === 0) {
        return;
      }
      const boundedIndex = Math.max(
        0,
        Math.min(Math.floor(index), flatSentences.length - 1),
      );
      void contentProgressApi
        .putProgress({
          source_type: "epub",
          source_id: sourceId,
          anchor: { kind: "sentence", index: boundedIndex },
        })
        .catch((error) => {
          console.error("[useSentenceStudy] putContentProgress failed:", error);
        });
    },
    [flatSentences.length, sourceId],
  );

  const reportStudyActivity = useCallback(
    (dwellTimeMs: number) => {
      const seconds = Math.floor(dwellTimeMs / 1000);
      if (seconds <= 0) {
        return;
      }
      void contentProgressApi
        .postActivity({
          source_type: "epub",
          source_id: sourceId,
          mode: "sentence_study",
          local_date: getLocalDateString(),
          active_seconds_delta: seconds,
        })
        .catch((error) => {
          console.error("[useSentenceStudy] postActivity failed:", error);
        });
    },
    [sourceId],
  );

  // Handlers
  const handleWordClick = useCallback(
    (word: string, sentence?: string) => {
      const clean = word.toLowerCase().trim();
      if (clean.includes(" ")) {
        if (!phraseClicks.includes(clean))
          setPhraseClicks((p) => [...p, clean]);
      } else {
        if (!wordClicks.includes(clean)) setWordClicks((p) => [...p, clean]);
      }
      explainer.handleWordClick(word, sentence || currentSentence?.text);
    },
    [phraseClicks, wordClicks, currentSentence, explainer],
  );

  const advance = useCallback(
    async (result: "clear" | "unclear") => {
      const nextIndex = currentIndex + 1;

      // Update local progress
      setProgress((prev) => ({
        ...prev,
        studied_count: prev.studied_count + 1,
        current_index: nextIndex,
        clear_count:
          result === "clear" ? prev.clear_count + 1 : prev.clear_count,
        unclear_count:
          result === "unclear" ? prev.unclear_count + 1 : prev.unclear_count,
      }));

      if (nextIndex < flatSentences.length) {
        setCurrentIndex(nextIndex);
        saveContentProgress(nextIndex);
        // Reset interaction state
        setWordClicks([]);
        setPhraseClicks([]);
        setSimplifiedText(null);
        setSimplifyStage(1);
        setStartTime(Date.now());
      } else {
        saveContentProgress(flatSentences.length - 1);
        // Completed
        const highlights = await sentenceStudyApi.getStudyHighlights(
          sourceId,
          flatSentences.length,
        );
        setStudyHighlights(highlights);
        setView("COMPLETED");
      }
    },
    [currentIndex, flatSentences, saveContentProgress, sourceId],
  );

  const handleClear = useCallback(async () => {
    const dwellTime = Date.now() - startTime;
    await sentenceStudyApi.recordLearning({
      source_type: "epub",
      source_id: sourceId,
      sentence_index: currentIndex,
      sentence_text: currentSentence?.text,
      initial_response: "clear",
      word_clicks: wordClicks,
      phrase_clicks: phraseClicks,
      dwell_time_ms: dwellTime,
      word_count: currentSentence?.text?.split(" ").length || 0,
    });
    reportStudyActivity(dwellTime);
    advance("clear");
  }, [
    sourceId,
    currentIndex,
    currentSentence,
    wordClicks,
    phraseClicks,
    startTime,
    advance,
    reportStudyActivity,
  ]);

  const handleSimplify = useCallback(
    async (type = "meaning", stage = 1) => {
      setIsSimplifying(true);
      setSimplifyingType(type);
      setSimplifyStage(stage);
      setSimplifiedText("");

      try {
        const res = await sentenceStudyApi.simplify({
          sentence: currentSentence?.text,
          simplify_type: type,
          stage,
          // Add context
          prev_sentence:
            currentIndex > 0 ? flatSentences[currentIndex - 1]?.text : null,
          next_sentence:
            currentIndex < flatSentences.length - 1
              ? flatSentences[currentIndex + 1]?.text
              : null,
        });

        await parseJSONSSEStream(res, {
          onChunk: (c) => setSimplifiedText((p) => (p || "") + c),
          onDone: (d) => setSimplifyStage(d.stage),
        });
      } catch (e) {
        console.error(e);
        setSimplifiedText("Failed to simplify.");
      } finally {
        setIsSimplifying(false);
      }
    },
    [currentSentence, currentIndex, flatSentences],
  );

  const handleUnclearResponse = useCallback(
    async (gotIt: boolean) => {
      const dwellTime = Date.now() - startTime;
      await sentenceStudyApi.recordLearning({
        source_type: "epub",
        source_id: sourceId,
        sentence_index: currentIndex,
        sentence_text: currentSentence?.text,
        initial_response: "unclear",
        unclear_choice: simplifyingType || "meaning",
        simplified_response: gotIt ? "got_it" : "still_unclear",
        word_clicks: wordClicks,
        phrase_clicks: phraseClicks,
        dwell_time_ms: dwellTime,
        word_count: currentSentence?.text?.split(" ").length || 0,
        max_simplify_stage: simplifyStage,
      });

      reportStudyActivity(dwellTime);

      if (gotIt) {
        advance("unclear");
      } else if (simplifyStage < 4) {
        handleSimplify(simplifyingType || "meaning", simplifyStage + 1);
      } else {
        advance("unclear");
      }
    },
    [
      sourceId,
      currentIndex,
      currentSentence,
      simplifyingType,
      simplifyStage,
      wordClicks,
      phraseClicks,
      startTime,
      advance,
      reportStudyActivity,
      handleSimplify,
    ],
  );

  useEffect(() => {
    init();
  }, [init]);

  // Fetch collocations when current sentence changes
  useEffect(() => {
    if (!currentSentence?.text) {
      setCollocations([]);
      return;
    }

    let cancelled = false;
    const fetchCollocations = async () => {
      try {
        // @ts-ignore - assume detectCollocations exists on API
        const data = await sentenceStudyApi.detectCollocations(
          currentSentence.text,
        );
        if (!cancelled) {
          setCollocations(data.collocations || []);
        }
      } catch (e) {
        console.error("Failed to fetch collocations:", e);
      }
    };

    fetchCollocations();

    return () => {
      cancelled = true;
    };
  }, [currentSentence?.text]);

  return {
    view,
    article,
    overview: overview || { overview: overviewStream }, // Fallback to stream content
    errorMessage,
    progress,
    currentSentence,
    currentIndex,
    totalSentences: flatSentences.length,
    // Simplification
    isSimplifying,
    simplifiedText,
    simplifyStage,
    // Actions
    startStudying,
    handleWordClick,
    handleClear,
    handleSimplify,
    handleUnclearResponse,
    // Explainer
    explainer,
    // Completed Data
    studyHighlights,
    collocations,
  };
}
