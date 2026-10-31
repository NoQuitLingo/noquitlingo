import React, { useState, useEffect, useRef } from "react";
import {
  Volume2,
  HelpCircle,
  Eye,
  Play,
  SkipForward,
  Gauge,
  Layers,
} from "lucide-react";
import { escapeHtml } from "../../utils/security";
import VoiceSessionTracker from "../../utils/VoiceSessionTracker";
import { ScaffoldPanel } from "./ScaffoldPanel";
import { SourceSelectorPanel } from "./SourceSelectorPanel";
import { useVoiceTtsPlayback } from "./useVoiceTtsPlayback";
import {
  useSavedVoiceHistory,
  useUsageCapabilities,
  getActionFailureFeedback,
  type ExplanationLocale,
} from "@lumoralingo/shared";
import { openVoiceHistory } from "@lumoralingo/shared/local-data";
import { authService } from "@lumoralingo/api";
import { voicePracticeActivity } from "@lumoralingo/shared/current-activity";
import { useDetailedActivitySource } from "../../currentActivity/useDetailedActivitySource";
import { reportWebActionFailure } from "../../utils/actionFailureReporting";
import {
  message as describeMessage,
  type MessageDescriptor,
  type MessageKey,
} from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { useGlobalState } from "../../context/GlobalContext";
import {
  BackChevronIcon,
  ForwardArrowIcon,
  ForwardChevronIcon,
} from "../ui/DirectionalIcons";

import { apiGet, apiPost, apiPut } from "../../api/auth";

type StepType =
  "original" | "explain_target" | "explain_support" | "verify" | string;

interface BookOption {
  code: string;
  name: string;
}

interface BookRange {
  start: number | null;
  end: number | null;
}

interface ExampleItem {
  text: string;
  translation?: string;
}

interface SenseItem {
  index?: string;
  definition: string;
  grammar_pattern?: string;
  examples: ExampleItem[];
}

interface EntryItem {
  senses: SenseItem[];
}

interface WordExampleSet {
  word: string;
  entries: EntryItem[];
  total_examples: number;
  total_senses: number;
}

interface StepSnapshot {
  text: string;
  step: StepType;
  sourceWord: string;
  definition: string;
  translation: string;
  senseIndex: number;
  exampleIndex: number;
}

interface CustomIndices {
  articleIdx: number;
  sentenceIdx: number;
}

interface InteractionContext {
  target_content: string;
  source_type: string;
  definition: string;
  part_of_speech: string;
  translation_hint: string;
}

interface InteractionRequest {
  session_id: string;
  user_intention: string;
  learning_language: string;
  explanation_locale: ExplanationLocale;
  context?: InteractionContext;
}

interface InteractionResponse {
  audio_text: string;
  next_step: StepType;
}

interface ContentResponse {
  text: string;
  source_word?: string;
  definition?: string;
  translation?: string;
  highlights?: string[];
  article_title?: string;
  article_link?: string;
  article_idx?: number;
  sentence_idx?: number;
  total_sentences?: number;
  has_next?: boolean;
  raw_content?: string;
}

function createSessionId() {
  return `session-${Date.now()}`;
}

function getStepMessageId(step: StepType): MessageKey {
  if (step === "explain_target") return "voice:legacyPractice.steps.target";
  if (step === "explain_support") return "voice:legacyPractice.steps.support";
  if (step === "verify") return "voice:legacyPractice.steps.verify";
  return "voice:legacyPractice.steps.original";
}

/**
 * @deprecated Implementation of the legacy Web /voice flow. New voice work
 * belongs in the current realtime voice experience, not this interface.
 */
const VoicePracticeInterface = () => {
  const { formatMessage, formatter, t } = useI18n();
  const usage = useUsageCapabilities();
  const {
    state: { settings },
  } = useGlobalState();
  const [sessionId, setSessionId] = useState(createSessionId);
  const contentHistorySequence = useRef(0);
  const [currentText, setCurrentText] = useState(
    "The ubiquity of smartphones has changed how we communicate.",
  );
  const [isTextVisible, setIsTextVisible] = useState(false);
  const [step, setStep] = useState<StepType>("original");
  const [isLoading, setIsLoading] = useState(false);
  const [hasStarted, setHasStarted] = useState(false);
  const [actionFeedback, setActionFeedback] =
    useState<MessageDescriptor | null>(null);

  // Scaffolding tracking
  const [scaffoldUsed, setScaffoldUsed] = useState(false);
  const [needsContext, setNeedsContext] = useState(false);
  const [sourceWord, setSourceWord] = useState("");
  const [definition, setDefinition] = useState("");
  const [translation, setTranslation] = useState("");
  const [contextScenario, setContextScenario] = useState("");
  const [isContextLoading, setIsContextLoading] = useState(false);

  // Scaffold visibility
  const [showDefinition, setShowDefinition] = useState(false);
  const [showTranslation, setShowTranslation] = useState(false);

  // Step history for back navigation
  const [stepHistory, setStepHistory] = useState<StepSnapshot[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const savedHistory = useSavedVoiceHistory("practice");
  useEffect(() => {
    if (hasStarted || !savedHistory.data?.length) return;
    const rows = savedHistory.data.map((row) => ({
      text: row.text,
      step: row.step ?? "original",
      sourceWord: row.sourceWord ?? "",
      definition: row.definition ?? "",
      translation: row.translation ?? "",
      senseIndex: 0,
      exampleIndex: 0,
    }));
    const latest = rows[rows.length - 1];
    setStepHistory(rows);
    setHistoryIndex(rows.length - 1);
    setCurrentText(latest.text);
    setStep(latest.step);
    setSourceWord(latest.sourceWord);
    setDefinition(latest.definition);
    setTranslation(latest.translation);
    setNeedsContext(true);
    setIsTextVisible(true);
    setHasStarted(true);
  }, [hasStarted, savedHistory.data]);

  // Multi-example navigation
  const [wordExamples, setWordExamples] = useState<WordExampleSet | null>(null); // WordExampleSet from API
  const [currentSenseIndex, setCurrentSenseIndex] = useState(0);
  const [currentExampleIndex, setCurrentExampleIndex] = useState(0);

  // Book selection
  const [books] = useState<BookOption[]>([]);
  const [selectedBook, setSelectedBook] = useState("");
  const [bookRange, setBookRange] = useState<BookRange>({
    start: null,
    end: null,
  });

  // RSS Feed
  const [rssUrl, setRssUrl] = useState("");
  const [isRssMode, setIsRssMode] = useState(false);
  // EPUB Mode
  const [isEpubMode, setIsEpubMode] = useState(false);
  const [epubFile] = useState("TheEconomist.2025.12.27.epub");
  const [highlightedWords, setHighlightedWords] = useState<string[]>([]); // Array of words to highlight
  const [articleTitle, setArticleTitle] = useState("");
  const [articleLink, setArticleLink] = useState("");
  // Sequential reading state
  const [rssArticleIdx, setRssArticleIdx] = useState(0);
  const [rssSentenceIdx, setRssSentenceIdx] = useState(0);
  const [rssTotalSentences, setRssTotalSentences] = useState(0);
  const [rssHasNext, setRssHasNext] = useState(false);
  // Session Tracker
  const trackerRef = useRef<VoiceSessionTracker | null>(null);

  const {
    isSpeaking,
    playbackSpeed,
    playbackError,
    clearPlaybackError,
    speak,
    toggleSpeed,
  } = useVoiceTtsPlayback({
    onAudioPlay: () => trackerRef.current?.onAudioPlay(),
  });

  // Initialize the session tracker on mount. Legacy built-in word lists are disabled.
  useEffect(() => {
    // Initialize tracker with API adapter to support token refresh
    const trackerApi = {
      post: apiPost,
      put: apiPut,
    };
    trackerRef.current = new VoiceSessionTracker(trackerApi);

    return () => {
      // End session on unmount
      if (trackerRef.current) {
        trackerRef.current.end();
      }
    };
  }, []);

  const getContentUrl = (
    excludeWord: string | null = null,
    customIndices: CustomIndices | null = null,
  ) => {
    let url = selectedBook
      ? `/api/voice-practice/next-content?book=${selectedBook}`
      : "/api/voice-practice/next-content";

    if (selectedBook && bookRange.start !== null) {
      const separator = url.includes("?") ? "&" : "?";
      url += `${separator}book_start=${bookRange.start}&book_end=${bookRange.end}`;
    }

    // Add exclude parameter for SKIP functionality
    if (excludeWord) {
      const separator = url.includes("?") ? "&" : "?";
      url += `${separator}exclude=${encodeURIComponent(excludeWord)}`;
    }

    // Add EPUB file if in EPUB mode
    if (isEpubMode && epubFile) {
      const separator = url.includes("?") ? "&" : "?";
      url += `${separator}epub_file=${encodeURIComponent(epubFile)}`;

      // Add sequential reading indices
      const articleIdx = customIndices?.articleIdx ?? rssArticleIdx;
      const sentenceIdx = customIndices?.sentenceIdx ?? rssSentenceIdx;
      url += `&article_idx=${articleIdx}&sentence_idx=${sentenceIdx}`;
    }
    // Add RSS URL if in RSS mode
    else if (isRssMode && rssUrl) {
      const separator = url.includes("?") ? "&" : "?";
      url += `${separator}rss_url=${encodeURIComponent(rssUrl)}`;

      // Add sequential reading indices
      const articleIdx = customIndices?.articleIdx ?? rssArticleIdx;
      const sentenceIdx = customIndices?.sentenceIdx ?? rssSentenceIdx;
      url += `&article_idx=${articleIdx}&sentence_idx=${sentenceIdx}`;
    }

    return url;
  };

  const handleStart = async () => {
    setHasStarted(true);
    setIsLoading(true);
    setActionFeedback(null);

    try {
      // Start tracking session
      if (trackerRef.current) {
        let sourceType = "dictionary";
        let sourceId = selectedBook || "mixed";

        if (isEpubMode) {
          sourceType = "epub";
          sourceId = epubFile;
        } else if (isRssMode) {
          sourceType = "rss";
          sourceId = rssUrl;
        }

        trackerRef.current.start({ sourceType, sourceId });
      }

      // Fetch real content from dictionary
      const content = await apiGet(getContentUrl()).catch((error) => {
        reportWebActionFailure(error, {
          operation: "voice.practice.content_load",
          severity: "warning",
        });
        setActionFeedback(
          describeMessage("voice:legacyPractice.feedback.offlineExample"),
        );
        return {
          text: "The ubiquity of smartphones has changed how we communicate.",
          source_word: "ubiquity",
          definition: "",
          translation: "",
        };
      });

      setCurrentText(content.text);
      setSourceWord(content.source_word || "");
      setDefinition(content.definition || "");
      setTranslation(content.translation || "");
      setHighlightedWords(content.highlights || []);
      setArticleTitle(content.article_title || "");
      setArticleLink(content.article_link || "");

      // Store sequential reading metadata
      if (content.article_idx !== undefined) {
        setRssArticleIdx(content.article_idx);
        setRssSentenceIdx(content.sentence_idx || 0);
        setRssTotalSentences(content.total_sentences || 0);
        setRssHasNext(content.has_next || false);
      }

      // Also fetch all examples for this word (only in Dictionary mode or when clicked)
      if (content.source_word && !isRssMode) {
        fetchWordExamples(content.source_word);
      }

      // Just speak the content - don't call /interact yet
      // The first /interact call will happen when user clicks HUH? or CONTINUE
      speak(content.text);
      setStep("original");
      setNeedsContext(true); // First interaction needs to pass context

      // Trigger initial context generation
      setContextScenario("");
      if (content.source_word && content.definition) {
        fetchContextScenario(
          content.source_word,
          content.definition,
          content.text,
        );
      }
    } catch (error) {
      reportWebActionFailure(error, {
        operation: "voice.practice.start",
      });
      setActionFeedback(
        describeMessage("voice:legacyPractice.feedback.startFailed"),
      );
      // Keep the starter example available instead of clearing the session.
      speak(currentText);
    }
    setIsLoading(false);
  };

  const handleInteraction = async (intention: string) => {
    if (!usage.canGenerate("text_ai")) return;
    const current = authService.captureRuntimeGuard();
    const saved = await openVoiceHistory("practice").catch(() => null);
    if (!current()) return;
    setIsLoading(true);
    setActionFeedback(null);
    try {
      // Log word inspection when user clicks HUH? (Source-Aware Drill-down)
      if (intention === "huh") {
        if (trackerRef.current) trackerRef.current.onWordLookup(sourceWord);
        if (sourceWord) logWordInspection(sourceWord, currentText);
      } else if (intention === "continue") {
        if (trackerRef.current) trackerRef.current.onGotIt();
      }

      // Build request body
      const requestBody: InteractionRequest = {
        session_id: sessionId,
        user_intention: intention,
        learning_language: settings.learningLanguage,
        explanation_locale: settings.explanationLocale,
      };

      // If we need context (new session after finalize), include it
      if (needsContext) {
        // Get current sense and example data for rich context
        const senses = wordExamples?.entries?.flatMap((e) => e.senses) || [];
        const currentSense = senses[currentSenseIndex];
        const currentExample = currentSense?.examples[currentExampleIndex];

        requestBody.context = {
          target_content: currentText,
          source_type: "dictionary",
          // Rich context fields
          definition: definition || currentSense?.definition || "",
          part_of_speech: currentSense?.grammar_pattern || "unknown", // Using grammar_pattern as proxy for POS/Pattern
          translation_hint: translation || currentExample?.translation || "",
        };
        setNeedsContext(false); // Reset flag
      }

      const data = (await apiPost(
        "/api/voice-practice/interact",
        requestBody,
      )) as InteractionResponse;
      if (!current()) return;
      void saved
        ?.save({
          id: `${sessionId}:${historyIndex + 1}`,
          role: "assistant",
          text: data.audio_text,
          step: data.next_step,
          sourceWord,
          definition,
          translation,
        })
        .catch((error) =>
          reportWebActionFailure(error, {
            operation: "voice.history.save",
            severity: "warning",
          }),
        );
      voicePracticeActivity.responseRecorded({
        sourceId: "web:voice-practice",
        resource: {
          type: "voice_practice",
          id: isEpubMode
            ? "epub"
            : isRssMode
              ? "rss"
              : selectedBook || "dictionary",
          title: articleTitle || undefined,
        },
        intention,
        step,
        prompt: currentText,
        sourceWord,
      });
      handleResponse(data);
    } catch (error) {
      if (!current()) return;
      usage.reportFailure("text_ai", error);
      reportWebActionFailure(error, {
        operation: "voice.practice.interaction",
      });
      setActionFeedback(
        getActionFailureFeedback(error, {
          messageDescriptor: describeMessage(
            "voice:legacyPractice.feedback.responseNotUpdated",
          ),
        }).messageDescriptor,
      );
    }
    setIsLoading(false);
  };

  const handleResponse = (data: InteractionResponse) => {
    // Save current state to history before changing (for back navigation)
    // Include sense/example indices for complete state restoration
    const currentState = {
      text: currentText,
      step,
      sourceWord,
      definition,
      translation,
      senseIndex: currentSenseIndex,
      exampleIndex: currentExampleIndex,
    };

    // Create new state from response (HUH generates simplified text, not from example set)
    const newState = {
      text: data.audio_text,
      step: data.next_step,
      sourceWord,
      definition,
      translation,
      senseIndex: currentSenseIndex, // Keep same position
      exampleIndex: currentExampleIndex,
    };

    // Add both old and new states to history (truncate any forward history first)
    setStepHistory((prev) => [
      ...prev.slice(0, historyIndex + 1),
      currentState,
      newState,
    ]);
    setHistoryIndex((prev) => prev + 2); // Move to the new state position

    setCurrentText(data.audio_text);
    setStep(data.next_step);

    speak(data.audio_text);

    if (data.next_step === "original") {
      setIsTextVisible(false);
      setScaffoldUsed(false);
      // Reset scaffolds for new word
      setShowDefinition(false);
      setShowTranslation(false);
      // Reset history for new sentence
      setStepHistory([]);
      setHistoryIndex(-1);
      // Session was finalized, generate a new session ID for next round
      setSessionId(createSessionId());
      // Fetch REAL content from dictionary
      fetchNextContent();
      setNeedsContext(true); // Flag that next request needs context
    }
  };

  // Go back to previous step in history
  const handleGoBack = () => {
    if (historyIndex > 0) {
      const prevState = stepHistory[historyIndex - 1];
      setHistoryIndex((prev) => prev - 1);
      setCurrentText(prevState.text);
      setStep(prevState.step);
      setDefinition(prevState.definition || "");
      setTranslation(prevState.translation || "");
      // Restore sense/example position
      if (prevState.senseIndex !== undefined)
        setCurrentSenseIndex(prevState.senseIndex);
      if (prevState.exampleIndex !== undefined)
        setCurrentExampleIndex(prevState.exampleIndex);
      speak(prevState.text);
    } else if (historyIndex === 0) {
      // Go back to original
      const originalState = stepHistory[0];
      setCurrentText(originalState.text);
      setStep("original");
      setDefinition(originalState.definition || "");
      setTranslation(originalState.translation || "");
      if (originalState.senseIndex !== undefined)
        setCurrentSenseIndex(originalState.senseIndex);
      if (originalState.exampleIndex !== undefined)
        setCurrentExampleIndex(originalState.exampleIndex);
      speak(originalState.text);
    }
  };

  // Go forward in history (after going back)
  const handleGoForward = () => {
    if (historyIndex < stepHistory.length - 1) {
      const nextState = stepHistory[historyIndex + 1];
      setHistoryIndex((prev) => prev + 1);
      setCurrentText(nextState.text);
      setStep(nextState.step);
      setDefinition(nextState.definition || "");
      setTranslation(nextState.translation || "");
      // Restore sense/example position
      if (nextState.senseIndex !== undefined)
        setCurrentSenseIndex(nextState.senseIndex);
      if (nextState.exampleIndex !== undefined)
        setCurrentExampleIndex(nextState.exampleIndex);
      speak(nextState.text);
    }
  };

  // Check if can go forward
  const canGoForward =
    historyIndex >= 0 && historyIndex < stepHistory.length - 1;

  // Skip current sentence, get a new one
  const handleSkip = async () => {
    setIsLoading(true);
    // Remember current word to exclude
    const currentWord = sourceWord;
    // Reset history
    setStepHistory([]);
    setHistoryIndex(-1);
    setStep("original");
    setIsTextVisible(false);
    setScaffoldUsed(false);
    setShowDefinition(false);
    setShowTranslation(false);
    // Generate new session ID
    setSessionId(createSessionId());
    // Fetch new content, excluding current word
    await fetchNextContent(currentWord);
    setNeedsContext(true);
    setIsLoading(false);
  };

  // Next sentence in RSS sequential reading
  const handleNextSentence = async () => {
    if (!isRssMode) return;

    setIsLoading(true);
    // Reset for new sentence
    setStepHistory([]);
    setHistoryIndex(-1);
    setStep("original");
    setIsTextVisible(false);
    setShowDefinition(false);
    setShowTranslation(false);
    setSessionId(createSessionId());

    // Calculate next indices
    const nextSentenceIdx = rssSentenceIdx + 1;
    await fetchNextContent(null, {
      articleIdx: rssArticleIdx,
      sentenceIdx: nextSentenceIdx,
    });

    setNeedsContext(true);
    setIsLoading(false);
  };

  // Fetch real content from the ContentFeeder API
  const fetchNextContent = async (
    excludeWord: string | null = null,
    customIndices: CustomIndices | null = null,
  ) => {
    setActionFeedback(null);
    const current = authService.captureRuntimeGuard();
    const saved = await openVoiceHistory("practice").catch(() => null);
    if (!current()) return;
    try {
      const data = (await apiGet(
        getContentUrl(excludeWord, customIndices),
      )) as ContentResponse;
      if (!current()) return;
      void saved
        ?.save({
          id: `${sessionId}:content:${++contentHistorySequence.current}`,
          role: "assistant",
          text: data.text,
          step: "original",
          sourceWord: data.source_word,
          definition: data.definition,
          translation: data.translation,
        })
        .catch((error) =>
          reportWebActionFailure(error, {
            operation: "voice.history.save",
            severity: "warning",
          }),
        );
      setCurrentText(data.text);
      setSourceWord(data.source_word || "");
      setDefinition(data.definition || "");
      setTranslation(data.translation || "");
      setHighlightedWords(data.highlights || []);
      setArticleTitle(data.article_title || "");
      setArticleLink(data.article_link || "");

      // Store sequential reading metadata
      if (data.article_idx !== undefined) {
        setRssArticleIdx(data.article_idx);
        setRssSentenceIdx(data.sentence_idx || 0);
        setRssTotalSentences(data.total_sentences || 0);
        setRssHasNext(data.has_next || false);
      }

      // Reset scaffold visibility
      setShowDefinition(false);
      setShowTranslation(false);

      // Also fetch all examples for this word (only in Dictionary mode)
      if (data.source_word && !isRssMode) {
        fetchWordExamples(data.source_word);
      }

      // Speak the new content
      speak(data.text);

      // Trigger context generation
      setContextScenario(""); // Clear previous
      if (data.source_word && data.definition) {
        fetchContextScenario(data.source_word, data.definition, data.text);
      }
    } catch (error) {
      reportWebActionFailure(error, {
        operation: "voice.practice.next_content",
      });
      setActionFeedback(
        describeMessage("voice:legacyPractice.feedback.nextItemFailed"),
      );
    }
  };

  // Fetch context scenario from backend
  const fetchContextScenario = async (
    word: string,
    def: string,
    sentence: string,
  ) => {
    if (!word || !def || !sentence || !usage.canGenerate("text_ai")) return;
    const current = authService.captureRuntimeGuard();

    setIsContextLoading(true);
    try {
      const data = await apiPost("/api/voice-practice/context", {
        word: word,
        definition: def,
        target_sentence: sentence,
        learning_language: settings.learningLanguage,
      });
      if (!current()) return;
      setContextScenario(data.scenario);
    } catch (error) {
      if (!current()) return;
      usage.reportFailure("text_ai", error);
      reportWebActionFailure(error, {
        operation: "voice.practice.context_load",
        severity: "warning",
      });
    }
    setIsContextLoading(false);
  };

  // Fetch all examples for a word
  const fetchWordExamples = async (word: string) => {
    try {
      const data = (await apiGet(
        `/api/voice-practice/word-examples?word=${encodeURIComponent(word)}`,
      )) as WordExampleSet;
      setWordExamples(data);
      setCurrentSenseIndex(0);
      setCurrentExampleIndex(0);
    } catch (error) {
      reportWebActionFailure(error, {
        operation: "voice.practice.examples_load",
        severity: "warning",
      });
      setWordExamples(null);
    }
  };

  // Log word inspection to backend (Source-Aware Drill-down)
  const logWordInspection = async (word: string, contextSentence: string) => {
    if (!word) return;

    // Determine source type and ID based on current mode
    let sourceType = "dictionary";
    let sourceId = null;

    if (isEpubMode) {
      sourceType = "epub";
      sourceId = `epub:${epubFile}:article_${rssArticleIdx}`;
    } else if (isRssMode) {
      sourceType = "rss";
      sourceId = `rss:${btoa(rssUrl).slice(0, 20)}:article_${rssArticleIdx}`;
    } else if (selectedBook) {
      sourceType = "dictionary";
      sourceId = `book:${selectedBook}`;
    }

    try {
      const params = new URLSearchParams({
        word: word.toLowerCase().trim(),
        source_type: sourceType,
        context: contextSentence || currentText || "",
      });
      if (sourceId) params.append("source_id", sourceId);

      // Non-blocking: fire and forget (don't await)
      apiGet(`/api/inspect?${params.toString()}`).catch((error: unknown) => {
        reportWebActionFailure(error, {
          operation: "voice.practice.lookup_record",
          severity: "warning",
        });
      });
    } catch (error) {
      reportWebActionFailure(error, {
        operation: "voice.practice.lookup_record",
        severity: "warning",
      });
    }
  };

  // Navigate to next example within current sense
  const nextExample = () => {
    if (trackerRef.current) trackerRef.current.onExampleNav();
    if (!wordExamples) return;
    // Reset step history when navigating (new context)
    setStepHistory([]);
    setHistoryIndex(-1);
    // Reset session for new context
    setSessionId(createSessionId());
    setNeedsContext(true);
    setStep("original");

    const senses = wordExamples.entries.flatMap((e) => e.senses);
    const currentSense = senses[currentSenseIndex];
    if (
      currentSense &&
      currentExampleIndex < currentSense.examples.length - 1
    ) {
      const newIndex = currentExampleIndex + 1;
      setCurrentExampleIndex(newIndex);
      const example = currentSense.examples[newIndex];
      setCurrentText(example.text);
      setTranslation(example.translation || "");
      setTranslation(example.translation || "");
      speak(example.text);

      // Trigger context generation
      setContextScenario("");
      fetchContextScenario(
        wordExamples.word,
        currentSense.definition,
        example.text,
      );
    } else {
      // Move to next sense if available
      nextSense();
    }
  };

  // Navigate to previous example
  const prevExample = () => {
    if (!wordExamples) return;
    // Reset step history when navigating (new context)
    setStepHistory([]);
    setHistoryIndex(-1);
    // Reset session for new context
    setSessionId(createSessionId());
    setNeedsContext(true);
    setStep("original");

    if (currentExampleIndex > 0) {
      const newIndex = currentExampleIndex - 1;
      setCurrentExampleIndex(newIndex);
      const senses = wordExamples.entries.flatMap((e) => e.senses);
      const example = senses[currentSenseIndex]?.examples[newIndex];
      if (example) {
        setCurrentText(example.text);
        setTranslation(example.translation || "");
        setTranslation(example.translation || "");
        speak(example.text);

        // Trigger context generation
        setContextScenario("");
        fetchContextScenario(
          wordExamples.word,
          senses[currentSenseIndex].definition,
          example.text,
        );
      }
    } else if (currentSenseIndex > 0) {
      // Move to previous sense
      prevSense();
    }
  };

  // Navigate to next sense
  const nextSense = () => {
    if (!wordExamples) return;
    // Reset step history when switching sense (new context)
    setStepHistory([]);
    setHistoryIndex(-1);
    // Reset session for new context
    setSessionId(createSessionId());
    setNeedsContext(true);
    setStep("original");

    const senses = wordExamples.entries.flatMap((e) => e.senses);
    if (currentSenseIndex < senses.length - 1) {
      const newIndex = currentSenseIndex + 1;
      setCurrentSenseIndex(newIndex);
      setCurrentExampleIndex(0);
      const sense = senses[newIndex];
      setDefinition(sense.definition);
      if (sense.examples.length > 0) {
        const example = sense.examples[0];
        setCurrentText(example.text);
        setTranslation(example.translation || "");
        speak(example.text);

        // Trigger context generation
        setContextScenario("");
        fetchContextScenario(wordExamples.word, sense.definition, example.text);
      }
    }
  };

  // Navigate to previous sense
  const prevSense = () => {
    if (!wordExamples || currentSenseIndex <= 0) return;
    // Reset step history when switching sense (new context)
    setStepHistory([]);
    setHistoryIndex(-1);
    // Reset session for new context
    setSessionId(createSessionId());
    setNeedsContext(true);
    setStep("original");

    const newIndex = currentSenseIndex - 1;
    setCurrentSenseIndex(newIndex);
    const senses = wordExamples.entries.flatMap((e) => e.senses);
    const sense = senses[newIndex];
    setCurrentExampleIndex(sense.examples.length - 1);
    setDefinition(sense.definition);
    if (sense.examples.length > 0) {
      const example = sense.examples[sense.examples.length - 1];
      setCurrentText(example.text);
      setTranslation(example.translation || "");
      speak(example.text);

      // Trigger context generation
      setContextScenario("");
      fetchContextScenario(wordExamples.word, sense.definition, example.text);
    }
  };

  // Jump to specific sense
  const goToSense = (senseIdx: number) => {
    if (!wordExamples) return;
    // Reset step history when switching sense (new context)
    setStepHistory([]);
    setHistoryIndex(-1);
    // Reset session for new context
    setSessionId(createSessionId());
    setNeedsContext(true);
    setStep("original");

    const senses = wordExamples.entries.flatMap((e) => e.senses);
    if (senseIdx >= 0 && senseIdx < senses.length) {
      setCurrentSenseIndex(senseIdx);
      setCurrentExampleIndex(0);
      const sense = senses[senseIdx];
      setDefinition(sense.definition);
      if (sense.examples.length > 0) {
        const example = sense.examples[0];
        setCurrentText(example.text);
        setTranslation(example.translation || "");
        speak(example.text);

        // Trigger context generation
        setContextScenario("");
        fetchContextScenario(wordExamples.word, sense.definition, example.text);
      }
    }
  };

  const toggleText = () => {
    setIsTextVisible(!isTextVisible);
    if (!isTextVisible) setScaffoldUsed(true);
  };

  // Replay button
  const handleReplay = () => {
    speak(currentText);
  };

  const handleSourceModeChange = (mode: "dictionary" | "epub" | "rss") => {
    setIsEpubMode(mode === "epub");
    setIsRssMode(mode === "rss");
  };

  const handleToggleDefinition = async () => {
    const newShow = !showDefinition;
    setShowDefinition(newShow);
    if (newShow) {
      setScaffoldUsed(true);
      // In EPUB/RSS mode, fetch definition for first highlighted word if not already loaded
      if (
        (isEpubMode || isRssMode) &&
        !definition &&
        highlightedWords.length > 0
      ) {
        try {
          const wordToLookup = highlightedWords[0];
          const data = await apiGet(
            `/api/voice-practice/word-examples?word=${encodeURIComponent(wordToLookup)}`,
          );
          if (data.entries && data.entries.length > 0) {
            const firstDef = data.entries[0].senses[0]?.definition || "";
            setDefinition(`${wordToLookup.toUpperCase()}: ${firstDef}`);
            // Also store examples for navigation
            setWordExamples(data);
          }
        } catch (error) {
          reportWebActionFailure(error, {
            operation: "voice.practice.definition_load",
          });
          setActionFeedback(
            describeMessage("voice:legacyPractice.feedback.definitionFailed"),
          );
        }
      }
    }
  };

  const handleToggleTranslation = () => {
    setShowTranslation(!showTranslation);
    if (!showTranslation) setScaffoldUsed(true);
  };

  useDetailedActivitySource({
    ownerId: "web:voice-practice",
    domain: "voice",
    activity: "practicing",
    title: t("voice:practice.title"),
    resource: {
      type: "voice_practice",
      id: isEpubMode
        ? "epub"
        : isRssMode
          ? "rss"
          : selectedBook || "dictionary",
      title: articleTitle || undefined,
    },
    data: {
      phase: !hasStarted
        ? "ready"
        : isLoading
          ? "loading"
          : isSpeaking
            ? "speaking"
            : "waiting_for_response",
      sourceMode: isEpubMode ? "epub" : isRssMode ? "rss" : "dictionary",
      step,
      prompt: hasStarted ? currentText : undefined,
      sourceWord: sourceWord || undefined,
      textVisible: isTextVisible,
      scaffold: {
        used: scaffoldUsed,
        definitionVisible: showDefinition,
        translationVisible: showTranslation,
      },
      position:
        isEpubMode || isRssMode
          ? {
              articleIndex: rssArticleIdx,
              sentenceIndex: rssSentenceIdx,
              sentenceCount: rssTotalSentences,
            }
          : undefined,
    },
  });

  // If not started, show start screen
  if (!hasStarted) {
    return (
      <div className="flex flex-col h-full bg-transparent text-text-primary p-4 sm:p-6 max-w-md md:max-w-lg lg:max-w-xl mx-auto items-center justify-center">
        <Volume2 className="w-24 h-24 mb-6 text-status-success-fg" />
        <h2 className="text-2xl font-serif mb-2">
          {t("voice:legacyPractice.modeTitle")}
        </h2>

        {/* Book Selector */}
        <SourceSelectorPanel
          bookRange={bookRange}
          books={books}
          epubFilename={epubFile}
          isEpubMode={isEpubMode}
          isRssMode={isRssMode}
          rssUrl={rssUrl}
          selectedBook={selectedBook}
          onBookRangeChange={setBookRange}
          onModeChange={handleSourceModeChange}
          onRssUrlChange={setRssUrl}
          onSelectedBookChange={setSelectedBook}
        />

        <p className="text-text-muted text-center mb-8">
          {t("voice:legacyPractice.startHint")}
        </p>
        <button
          onClick={handleStart}
          className="group flex items-center gap-3 px-10 py-5 rounded-full bg-action-primary-bg text-action-primary-fg font-bold text-lg hover:bg-action-primary-bg/90 shadow-lg shadow-action-primary-bg/25 hover:shadow-action-primary-bg/40 hover:scale-105 active:scale-95 transition-all duration-300"
        >
          <Play className="w-6 h-6 fill-current" />
          {t("voice:legacyPractice.startSession")}
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col min-h-full bg-transparent text-text-primary p-4 sm:p-6 lg:p-8 max-w-md md:max-w-lg lg:max-w-xl mx-auto lg:justify-center">
      {actionFeedback || playbackError ? (
        <div
          role="alert"
          className="mb-4 rounded-xl border border-status-warning-border bg-status-warning-bg px-4 py-3 text-sm text-status-warning-fg"
        >
          <p>{formatMessage(playbackError ?? actionFeedback!)}</p>
          <div className="mt-3 flex gap-3">
            {playbackError ? (
              <button
                type="button"
                className="font-semibold underline underline-offset-2"
                onClick={handleReplay}
              >
                {t("voice:legacyPractice.tryAudioAgain")}
              </button>
            ) : null}
            <button
              type="button"
              className="font-semibold underline underline-offset-2"
              onClick={() => {
                setActionFeedback(null);
                clearPlaybackError();
              }}
            >
              {t("voice:legacyPractice.dismiss")}
            </button>
          </div>
        </div>
      ) : null}
      {/* Source Context Badge - Show Article for RSS, Word for Dictionary */}
      {isRssMode && articleTitle ? (
        <div className="mb-3 flex flex-col items-center gap-1">
          <a
            href={articleLink}
            target="_blank"
            rel="noopener noreferrer"
            className="px-3 py-1 rounded-full bg-action-info-bg/10 border border-action-info-bg/30 text-action-info-bg font-mono text-xs hover:bg-action-info-bg/20 transition-colors truncate max-w-[280px]"
            title={articleTitle}
          >
            📰 {articleTitle}
          </a>
          {rssTotalSentences > 0 && (
            <span className="text-xs text-text-muted font-mono">
              {t("voice:legacyPractice.sentencePosition", {
                current: formatter.formatNumber(rssSentenceIdx + 1),
                total: formatter.formatNumber(rssTotalSentences),
              })}
            </span>
          )}
        </div>
      ) : (
        sourceWord && (
          <div className="mb-3 flex justify-center">
            <span className="px-3 py-1 rounded-full bg-status-success-fg/10 border border-status-success-fg/30 text-status-success-fg font-mono text-xs">
              📖 {sourceWord.toUpperCase()}
            </span>
          </div>
        )
      )}
      {/* === HERO CARD: Sentence + Audio === */}
      <div className="mb-6">
        <div
          className={`relative p-8 rounded-3xl border transition-all duration-500 ${
            isSpeaking
              ? "border-action-primary-bg/50 bg-action-primary-bg/5 shadow-accent"
              : "border-border-subtle bg-surface-card/70 hover:bg-surface-raisedHover shadow-card"
          } backdrop-blur-xl`}
        >
          {/* Sentence Text */}
          <div
            role="button"
            tabIndex={0}
            onClick={toggleText}
            onKeyDown={(e) =>
              (e.key === "Enter" || e.key === " ") && toggleText()
            }
            className={`text-2xl md:text-3xl font-serif leading-relaxed mb-8 cursor-pointer transition-all duration-700 outline-none ${
              isTextVisible
                ? "blur-0 opacity-100"
                : "blur-lg opacity-40 hover:opacity-60"
            }`}
          >
            {isRssMode && highlightedWords.length > 0 ? (
              // Render with clickable highlights
              <span>
                {currentText.split(/\b/).map((part, i) => {
                  const lowerPart = part.toLowerCase();
                  const isHighlighted = highlightedWords.some(
                    (w) => w.toLowerCase() === lowerPart,
                  );

                  if (isHighlighted) {
                    return (
                      <span
                        key={i}
                        className="text-status-warning-fg font-bold border-b border-status-warning-fg/30 hover:bg-status-warning-fg/20 cursor-pointer px-0.5 rounded transition-colors"
                        onClick={(e) => {
                          e.stopPropagation(); // Prevent toggling text blur
                          speak(part);
                          // Trigger deep study for this word
                          setSourceWord(part);
                          fetchWordExamples(part);
                          // Could also trigger context generation here specifically for this word
                        }}
                      >
                        {part}
                      </span>
                    );
                  }
                  return part;
                })}
              </span>
            ) : (
              currentText
            )}
          </div>

          {/* Context Scenario (if available) */}
          {(contextScenario || isContextLoading) &&
            isTextVisible &&
            step === "original" && (
              <div className="mt-4 pt-4 border-t border-border/50 text-base text-text-secondary font-serif leading-relaxed animate-in fade-in slide-in-from-bottom-2">
                {isContextLoading ? (
                  <span className="flex items-center gap-2 text-text-muted italic text-sm">
                    <span className="w-2 h-2 bg-action-info-bg rounded-full animate-ping" />
                    {t("voice:legacyPractice.scenarioLoading")}
                  </span>
                ) : (
                  <span
                    dangerouslySetInnerHTML={{
                      __html: escapeHtml(contextScenario).replace(
                        escapeHtml(currentText).replace(
                          /[.*+?^${}()|[\]\\]/g,
                          "\\$&",
                        ), // Escape regex chars
                        `<strong class="text-action-info-bg">${escapeHtml(currentText)}</strong>`,
                      ),
                    }}
                  />
                )}
              </div>
            )}

          {/* Text Reveal Hint */}
          {!isTextVisible && (
            <div className="absolute top-4 end-4 text-xs text-text-muted font-mono flex items-center gap-1">
              <Eye size={12} /> {t("voice:legacyPractice.revealText")}
            </div>
          )}

          {/* Audio Control - Embedded */}
          <div className="flex items-center justify-center gap-3 pt-4 border-t border-border/50">
            {/* Back Button - only show if there's history */}
            {stepHistory.length > 0 && (
              <button
                onClick={handleGoBack}
                disabled={historyIndex <= 0}
                className="p-2 rounded-full bg-surface-card text-text-muted hover:text-text-primary hover:bg-surface-raisedHover transition-all disabled:opacity-30"
                title={t("voice:legacyPractice.previousStep")}
                aria-label={t("voice:legacyPractice.previousStep")}
              >
                <BackChevronIcon className="w-5 h-5" />
              </button>
            )}

            {/* Forward Button - only show if can go forward */}
            {canGoForward && (
              <button
                onClick={handleGoForward}
                className="p-2 rounded-full bg-surface-card text-text-muted hover:text-text-primary hover:bg-surface-raisedHover transition-all"
                title={t("voice:legacyPractice.nextStep")}
                aria-label={t("voice:legacyPractice.nextStep")}
              >
                <ForwardChevronIcon className="w-5 h-5" />
              </button>
            )}

            {/* Play Button */}
            <button
              onClick={handleReplay}
              disabled={isLoading}
              className={`flex items-center gap-2 px-5 py-2.5 rounded-full font-mono text-sm transition-all ${
                isSpeaking
                  ? "bg-status-warning-fg text-text-inverse"
                  : "bg-surface-card text-text-secondary hover:bg-surface-raisedHover"
              }`}
            >
              <Volume2
                className={`w-5 h-5 ${isSpeaking ? "animate-pulse" : ""}`}
              />
              {isSpeaking
                ? t("voice:legacyPractice.playing")
                : isLoading
                  ? t("voice:legacyPractice.loading")
                  : `▶ ${t("voice:legacyPractice.play")}`}
            </button>

            {/* Speed Toggle */}
            <button
              onClick={toggleSpeed}
              className={`p-2 rounded-full transition-all ${
                playbackSpeed < 1
                  ? "bg-action-info-bg/20 text-action-info-bg"
                  : "bg-surface-card text-text-muted hover:text-text-primary"
              }`}
              title={t("voice:legacyPractice.speedTitle", {
                speed: formatter.formatNumber(playbackSpeed),
              })}
              aria-label={t("voice:legacyPractice.speedA11y", {
                speed: formatter.formatNumber(playbackSpeed),
              })}
            >
              <Gauge className="w-5 h-5" />
            </button>

            {/* Speed Label */}
            {playbackSpeed < 1 && (
              <span className="text-xs text-action-info-bg font-mono">
                {playbackSpeed}x
              </span>
            )}

            {/* Step Indicator */}
            <span className="text-xs text-text-muted font-mono">
              {step === "original" ? "" : t(getStepMessageId(step))}
            </span>
          </div>
        </div>

        {/* === SCAFFOLDS SECTION === */}
        <ScaffoldPanel
          definition={definition}
          showDefinition={showDefinition}
          showTranslation={showTranslation}
          translation={translation}
          onToggleDefinition={handleToggleDefinition}
          onToggleTranslation={handleToggleTranslation}
        />
      </div>
      {/* === EXAMPLE NAVIGATION === */}
      {wordExamples && wordExamples.total_examples > 1 && (
        <div className="mb-4 space-y-2">
          {/* Sense Tabs */}
          {wordExamples.total_senses > 1 && (
            <div className="flex items-center gap-2 overflow-x-auto pb-1">
              <Layers size={14} className="text-text-muted flex-shrink-0" />
              <div className="flex gap-1">
                {wordExamples.entries.flatMap((e, ei) =>
                  e.senses.map((s, si) => {
                    const flatIndex =
                      wordExamples.entries
                        .slice(0, ei)
                        .reduce((acc, entry) => acc + entry.senses.length, 0) +
                      si;
                    return (
                      <button
                        key={`${ei}-${si}`}
                        onClick={() => goToSense(flatIndex)}
                        className={`px-2 py-1 rounded text-xs font-mono transition-all ${
                          flatIndex === currentSenseIndex
                            ? "bg-status-success-fg/20 text-status-success-fg border border-status-success-fg/50"
                            : "bg-surface-card text-text-muted hover:text-text-secondary"
                        }`}
                      >
                        {s.index}
                      </button>
                    );
                  }),
                )}
              </div>
              <span className="text-xs text-text-muted font-mono ms-auto">
                {t("voice:legacyPractice.senseCount", {
                  count: wordExamples.total_senses,
                  formattedCount: formatter.formatNumber(
                    wordExamples.total_senses,
                  ),
                })}
              </span>
            </div>
          )}

          {/* Example Navigator */}
          <div className="flex items-center justify-between gap-2 p-2 rounded-lg bg-surface-card/50 border border-border">
            <button
              onClick={prevExample}
              disabled={currentSenseIndex === 0 && currentExampleIndex === 0}
              className="p-2 rounded-full bg-surface-raised hover:bg-border-hover/20 disabled:opacity-30 disabled:cursor-not-allowed transition-all"
              aria-label={t("voice:legacyPractice.previousExample")}
            >
              <BackChevronIcon size={16} />
            </button>

            <div className="text-center flex-1">
              <span className="text-xs text-text-muted font-mono">
                {t("voice:legacyPractice.examplePosition", {
                  current: formatter.formatNumber(currentExampleIndex + 1),
                  total: formatter.formatNumber(
                    wordExamples.entries.flatMap((e) => e.senses)[
                      currentSenseIndex
                    ]?.examples.length || 0,
                  ),
                })}
              </span>
            </div>

            <button
              onClick={nextExample}
              disabled={
                currentSenseIndex >= wordExamples.total_senses - 1 &&
                currentExampleIndex >=
                  (wordExamples.entries.flatMap((e) => e.senses)[
                    currentSenseIndex
                  ]?.examples.length || 0) -
                    1
              }
              className="p-2 rounded-full bg-surface-raised hover:bg-border-hover/20 disabled:opacity-30 disabled:cursor-not-allowed transition-all"
              aria-label={t("voice:legacyPractice.nextExample")}
            >
              <ForwardChevronIcon size={16} />
            </button>
          </div>
        </div>
      )}{" "}
      {/* === ACTION BUTTONS === */}
      <div className="pt-6 pb-20 lg:pb-6">
        <div className="grid grid-cols-3 gap-3 md:gap-4">
          <button
            onClick={() => handleInteraction("huh")}
            disabled={isLoading || !usage.canGenerate("text_ai")}
            className="group flex flex-col items-center justify-center gap-2 rounded-2xl border border-border-default bg-surface-card/50 p-4 transition-all hover:border-status-error-fg/50 hover:bg-status-error-fg/10 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <div className="p-2 rounded-full bg-status-error-fg/10 text-status-error-fg group-hover:scale-110 transition-transform">
              <HelpCircle className="w-6 h-6" />
            </div>
            <span className="font-mono font-bold text-xs tracking-wider text-text-secondary group-hover:text-status-error-fg">
              {t("voice:legacyPractice.huh")}
            </span>
          </button>

          {isRssMode ? (
            <button
              onClick={handleNextSentence}
              disabled={isLoading || !rssHasNext}
              className="group flex flex-col items-center justify-center gap-2 rounded-2xl border border-border-default bg-surface-card/50 p-4 transition-all hover:border-status-warning-fg/50 hover:bg-status-warning-fg/10 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <div className="p-2 rounded-full bg-status-warning-fg/10 text-status-warning-fg group-hover:scale-110 transition-transform">
                <ForwardArrowIcon className="w-6 h-6" />
              </div>
              <span className="font-mono font-bold text-xs tracking-wider text-text-secondary group-hover:text-status-warning-fg">
                {t("voice:legacyPractice.next")}
              </span>
            </button>
          ) : (
            <button
              onClick={handleSkip}
              disabled={isLoading}
              className="group flex flex-col items-center justify-center gap-2 rounded-2xl border border-border-default bg-surface-card/50 p-4 transition-all hover:border-status-warning-fg/50 hover:bg-status-warning-fg/10 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <div className="p-2 rounded-full bg-status-warning-fg/10 text-status-warning-fg group-hover:scale-110 transition-transform">
                <SkipForward className="w-6 h-6" />
              </div>
              <span className="font-mono font-bold text-xs tracking-wider text-text-secondary group-hover:text-status-warning-fg">
                {t("voice:legacyPractice.skip")}
              </span>
            </button>
          )}

          <button
            onClick={() => handleInteraction("continue")}
            disabled={isLoading || !usage.canGenerate("text_ai")}
            className="group flex flex-col items-center justify-center gap-2 p-4 rounded-2xl bg-action-primary-bg/10 border border-action-primary-bg/30 hover:bg-action-primary-bg/20 hover:border-action-primary-bg/60 active:scale-95 transition-all disabled:opacity-50 disabled:cursor-not-allowed shadow-lg shadow-action-primary-bg/5 hover:shadow-action-primary-bg/20"
          >
            <div className="p-2 rounded-full bg-action-primary-bg/20 text-action-primary-bg group-hover:scale-110 transition-transform">
              <ForwardArrowIcon className="w-6 h-6" />
            </div>
            <span className="font-mono text-xs font-bold tracking-wider text-action-primary-bg group-hover:text-text-primary">
              {t("voice:legacyPractice.gotIt")}
            </span>
          </button>
        </div>

        {/* Minimal Status */}
        <div className="mt-4 flex items-center justify-center gap-3 text-[10px] md:text-xs text-text-muted font-mono uppercase tracking-widest opacity-60">
          <span>
            {scaffoldUsed
              ? `📚 ${t("voice:legacyPractice.scaffoldsActive")}`
              : `🎧 ${t("voice:legacyPractice.audioFocus")}`}
          </span>
          <span className="w-1 h-1 rounded-full bg-text-muted/30" />
          <span>{t(getStepMessageId(step))}</span>
          {stepHistory.length > 0 && (
            <>
              <span className="w-1 h-1 rounded-full bg-text-muted/30" />
              <span>
                {t("voice:legacyPractice.stepCount", {
                  count: stepHistory.length,
                  formattedCount: formatter.formatNumber(stepHistory.length),
                })}
              </span>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export default VoicePracticeInterface;
