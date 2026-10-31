import { useState, useRef, useCallback } from "react";
import { apiGet, apiPost, authService } from "@lumoralingo/api";
import { message, type MessageDescriptor } from "@lumoralingo/i18n";
import {
  getActionFailureFeedback,
  reportSharedActionFailure,
} from "../utils/actionFailureFeedback";
import { useUsageCapabilities } from "./useUsageCapabilities";
import {
  DEFAULT_EXPLANATION_LOCALE,
  normalizeExplanationLocale,
  type ExplanationLocale,
} from "../language/explanationLanguage";
import {
  DEFAULT_LEARNING_LANGUAGE,
  normalizeLearningLanguage,
} from "../language/learningLanguage";

export interface VoicePracticeState {
  sessionId: string;
  currentText: string;
  isTextVisible: boolean;
  step: "original" | "explain_target" | "explain_support" | "verify";
  isLoading: boolean;
  errorDescriptor: MessageDescriptor | null;
  scaffoldUsed: boolean;
  // Scaffolds
  sourceWord: string;
  definition: string;
  translation: string;
  contextScenario: string;
  // Navigation
  historyIndex: number;
  canGoBack: boolean;
  canGoForward: boolean;
}

export interface VoicePracticeActions {
  start: () => Promise<void>;
  interact: (intention: "huh" | "got_it" | "continue") => Promise<void>;
  toggleText: () => void;
  goBack: () => void;
  goForward: () => void;
  skip: () => Promise<void>;
  speak: (text: string, lang?: string) => Promise<void>; // UI implements this
}

export interface VoicePracticeLanguageOptions {
  learningLanguage?: string;
  explanationLocale?: ExplanationLocale;
}

export function useVoicePracticeSession(
  playAudio: (text: string, lang?: string) => Promise<void>,
  {
    learningLanguage: requestedLearningLanguage = DEFAULT_LEARNING_LANGUAGE,
    explanationLocale: requestedExplanationLocale = DEFAULT_EXPLANATION_LOCALE,
  }: VoicePracticeLanguageOptions = {},
) {
  const usage = useUsageCapabilities();
  const usageRef = useRef(usage);
  usageRef.current = usage;
  const learningLanguage = normalizeLearningLanguage(requestedLearningLanguage);
  const explanationLocale = normalizeExplanationLocale(
    requestedExplanationLocale,
  );
  const [state, setState] = useState<VoicePracticeState>({
    sessionId: `session-${Date.now()}`,
    currentText: "The ubiquity of smartphones has changed how we communicate.",
    isTextVisible: false,
    step: "original",
    isLoading: false,
    errorDescriptor: null,
    scaffoldUsed: false,
    sourceWord: "",
    definition: "",
    translation: "",
    contextScenario: "",
    historyIndex: -1,
    canGoBack: false,
    canGoForward: false,
  });

  const stepHistory = useRef<any[]>([]);
  const voicesRef = useRef<any[]>([]);

  // Fetch content
  const fetchNextContent = useCallback(
    async (excludeWord?: string) => {
      const current = authService.captureRuntimeGuard();
      try {
        const url = excludeWord
          ? `/api/voice-practice/next-content?exclude=${encodeURIComponent(excludeWord)}`
          : "/api/voice-practice/next-content";

        const data = await apiGet(url);
        if (!current()) return;
        setState((prev) => ({
          ...prev,
          currentText: data.text,
          errorDescriptor: null,
          sourceWord: data.source_word || "",
          definition: data.definition || "",
          translation: data.translation || "",
          // Reset scaffolds
          step: "original",
          isTextVisible: false,
          scaffoldUsed: false,
          contextScenario: "",
        }));

        // Speak
        await playAudio(data.text);

        // Fetch Context
        if (current() && data.source_word && data.definition) {
          fetchContext(data.source_word, data.definition, data.text);
        }
      } catch (error) {
        if (!current()) return;
        reportSharedActionFailure(error, {
          operation: "voice_practice.content.load",
        });
        setState((prev) => ({
          ...prev,
          errorDescriptor: message("voice:practice.nextContentError"),
        }));
      }
    },
    [playAudio],
  );

  const fetchContext = async (word: string, def: string, sentence: string) => {
    if (!usageRef.current.canGenerate("text_ai")) return;
    const current = authService.captureRuntimeGuard();
    const owner = usageRef.current;
    try {
      const data = await apiPost("/api/voice-practice/context", {
        word,
        definition: def,
        target_sentence: sentence,
      });
      if (current())
        setState((prev) => ({ ...prev, contextScenario: data.scenario }));
    } catch (error) {
      if (!current()) return;
      owner.reportFailure("text_ai", error);
      reportSharedActionFailure(error, {
        operation: "voice_practice.context.load",
        severity: "warning",
      });
    }
  };

  const interact = async (intention: "huh" | "got_it" | "continue") => {
    if (!usageRef.current.canGenerate("text_ai")) return;
    const current = authService.captureRuntimeGuard();
    const owner = usageRef.current;
    setState((prev) => ({ ...prev, isLoading: true, errorDescriptor: null }));
    try {
      const body: any = {
        session_id: state.sessionId,
        user_intention: intention,
        learning_language: learningLanguage,
        explanation_locale: explanationLocale,
      };

      // Context logic (simplified for now)
      if (intention === "huh" && state.step === "original") {
        body.context = {
          target_content: state.currentText,
          source_type: "dictionary",
          definition: state.definition,
          translation_hint: state.translation,
        };
      }

      const data = await apiPost("/api/voice-practice/interact", body);
      if (!current()) return;

      // Update History
      const currentSnap = { ...state };
      stepHistory.current = [
        ...stepHistory.current.slice(0, state.historyIndex + 1),
        currentSnap,
      ];

      setState((prev) => ({
        ...prev,
        currentText: data.audio_text,
        step: data.next_step,
        historyIndex: prev.historyIndex + 1,
        canGoBack: true,
        isLoading: false,
      }));

      // Speak
      const languageHint =
        data.next_step === "explain_support"
          ? explanationLocale
          : learningLanguage;
      await playAudio(data.audio_text, languageHint);

      if (current() && data.next_step === "original") {
        // Reset for new round
        setState((prev) => ({
          ...prev,
          sessionId: `session-${Date.now()}`,
          historyIndex: -1,
          canGoBack: false,
          stepHistory: [],
        }));
        stepHistory.current = [];
        fetchNextContent();
      }
    } catch (error) {
      if (!current()) return;
      owner.reportFailure("text_ai", error);
      reportSharedActionFailure(error, {
        operation: "voice_practice.interaction.run",
      });
      setState((prev) => ({
        ...prev,
        isLoading: false,
        errorDescriptor: getActionFailureFeedback(error, {
          messageDescriptor: message("voice:practice.continueError"),
        }).messageDescriptor,
      }));
    }
  };

  const start = async () => {
    setState((prev) => ({ ...prev, isLoading: true, errorDescriptor: null }));
    await fetchNextContent();
    setState((prev) => ({ ...prev, isLoading: false }));
  };

  const toggleText = () =>
    setState((prev) => ({
      ...prev,
      isTextVisible: !prev.isTextVisible,
      scaffoldUsed: true,
    }));

  const skip = async () => {
    await fetchNextContent(state.sourceWord);
  };

  return {
    state,
    canGenerateText: usage.canGenerate("text_ai"),
    actions: {
      start,
      interact,
      toggleText,
      skip,
      speak: playAudio, // re-export
      goBack: () => {}, // TODO
      goForward: () => {}, // TODO
    },
  };
}
