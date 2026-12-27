import {
  useState,
  useRef,
  useEffect,
  useLayoutEffect,
  useCallback,
} from "react";
import type { AiFeaturePermission } from "./useAiPermissions";
import {
  authFetch,
  authService,
  apiErrorFromResponse,
  usageFailureFromPayload,
  type SentenceSimplifyInput,
} from "@noquitlingo/api";

import { openSavedTextResult } from "../localData/features/savedResults";
import { message, type MessageDescriptor } from "@noquitlingo/i18n";
import {
  DEFAULT_EXPLANATION_LOCALE,
  normalizeExplanationLocale,
  type ExplanationLocale,
} from "../language/explanationLanguage";
import {
  DEFAULT_LEARNING_LANGUAGE,
  resolveTeachingLanguage,
} from "../language/learningLanguage";
import {
  getActionFailureFeedback,
  reportSharedActionFailure,
} from "../utils/actionFailureFeedback";

export interface ExplanationState {
  [stage: number]: string;
}

export interface SentenceExplainerOptions {
  type?: string;
  workflow?: "reading";
  generationPermission?: AiFeaturePermission;
  learningLanguage?: string | null;
  contentLanguage?: string | null;
  explanationLocale?: ExplanationLocale;
}

export function useSentenceExplainer(
  sentence: string | null,
  {
    type = "both",
    workflow = "reading",
    generationPermission,
    learningLanguage: requestedLearningLanguage = DEFAULT_LEARNING_LANGUAGE,
    contentLanguage: sourceLanguage,
    explanationLocale: requestedExplanationLocale = DEFAULT_EXPLANATION_LOCALE,
  }: SentenceExplainerOptions = {},
) {
  const { learningLanguage, contentLanguage } = resolveTeachingLanguage(
    sourceLanguage,
    requestedLearningLanguage,
  );
  const explanationLocale = normalizeExplanationLocale(
    requestedExplanationLocale,
  );
  const [currentStage, setCurrentStage] = useState(1);
  const [explanations, setExplanations] = useState<ExplanationState>({});
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorDescriptor, setErrorDescriptor] =
    useState<MessageDescriptor | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const completedStages = useRef(new Set<number>());
  const generationRequest = useRef<AbortController | null>(null);
  const canGenerate = generationPermission?.canUse;
  useLayoutEffect(() => {
    if (generationPermission?.allowed === false && generationRequest.current) {
      generationRequest.current.abort();
      generationRequest.current = null;
      setIsLoading(false);
    }
  }, [generationPermission?.allowed]);

  const fetchExplanation = useCallback(
    async (stage: number) => {
      if (!sentence || !learningLanguage || requestedLearningLanguage === null)
        return;
      if (completedStages.current.has(stage)) return;

      setIsLoading(true);
      setError(null);
      setErrorDescriptor(null);

      // Abort previous request
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      const controller = new AbortController();
      const allowedAtStart = canGenerate?.() ?? true;
      abortControllerRef.current = controller;
      generationRequest.current = null;
      const runtimeCurrent = authService.captureRuntimeGuard();
      const current = () =>
        !controller.signal.aborted &&
        abortControllerRef.current === controller &&
        runtimeCurrent();

      try {
        const payload: SentenceSimplifyInput = {
          sentence,
          simplify_type: type,
          workflow,
          stage,
          learning_language: learningLanguage,
          content_language: contentLanguage,
          explanation_locale: explanationLocale,
        };
        const saved = await openSavedTextResult({
          kind: "sentence-simplification",
          ...payload,
        }).catch(() => null);
        const restored = await saved?.read().catch(() => null);
        if (!current()) return;
        if (restored) {
          completedStages.current.add(stage);
          setExplanations((prev) => ({ ...prev, [stage]: restored }));
          return;
        }

        const cacheOnly = !allowedAtStart || canGenerate?.() === false;
        if (!cacheOnly) generationRequest.current = controller;
        const response = await authFetch("/api/sentence-study/simplify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...payload,
            ...(cacheOnly && { cache_only: true }),
          }),
          signal: controller.signal,
        });

        if (!response.ok)
          throw await apiErrorFromResponse(response, "Explanation unavailable");
        if (!response.body) throw new Error("No response body");

        // Handle Streaming
        // Note: In React Native, fetch streaming support varies.
        // If using polyfilled fetch or specialized libraries, verify stream support.
        // For standard fetch in RN, it might buffer.
        // However, we are in a shared hook.
        // We assume standard Fetch API behavior or polyfill.

        // NOTE: React Native's Fetch implementation usually DOES NOT support streaming text() or body.getReader() well by default without specific networking libraries or polyfills (like react-native-fetch-api or similar).
        // However, our `authFetch` uses standard `fetch`.
        // If streaming fails in RN, we might fallback to awaiting text().

        // For now, we will try to use a simple text() await if streaming is complex to ensure reliability in RN.
        // But the backend sends SSE-like stream? No, `SentenceInspector` uses `reader.read()`.
        // Let's assume we read the whole text for now to be safe on mobile,
        // OR use a standard loop if possible.

        // Robust Mobile Fallback: Read full text (since simplification is short)
        const text = await response.text();

        // Parse SSE-like format if necessary, OR if the backend sends raw text chunks.
        // The Web code expects "data: { ... }" lines.

        let accumulated = "",
          completed = false,
          failed = false;
        let usageError: unknown = null;
        const lines = text.split("\n");
        for (const line of lines) {
          if (line.startsWith("data: ")) {
            try {
              const data = JSON.parse(line.slice(6));
              if (data.type === "chunk") accumulated += data.content;
              else if (data.type === "done") completed = true;
              else if (data.type === "error") {
                failed = true;
                usageError = usageFailureFromPayload(data);
              }
            } catch (e) {
              // ignore
            }
          }
        }

        if (!current()) return;
        if (accumulated)
          setExplanations((prev) => ({ ...prev, [stage]: accumulated }));
        if (usageError) throw usageError;
        if (!completed || failed) throw new Error("incomplete_explanation");
        completedStages.current.add(stage);
        setExplanations((prev) => ({ ...prev, [stage]: accumulated }));
        await saved?.save(accumulated).catch(() => undefined);
      } catch (errorValue: unknown) {
        if (!current()) return;
        if (
          !(errorValue instanceof Error) ||
          errorValue.name !== "AbortError"
        ) {
          reportSharedActionFailure(errorValue, {
            operation: "sentence.explanation.generate",
          });
          const feedback = getActionFailureFeedback(errorValue, {
            titleDescriptor: message(
              "learning:sentenceAssistance.errors.title",
            ),
            messageDescriptor: message(
              "learning:sentenceAssistance.errors.message",
            ),
          });
          setError(null);
          setErrorDescriptor(feedback.messageDescriptor);
        }
      } finally {
        if (generationRequest.current === controller)
          generationRequest.current = null;
        if (current()) setIsLoading(false);
      }
    },
    [
      sentence,
      type,
      workflow,
      requestedLearningLanguage,
      learningLanguage,
      contentLanguage,
      explanationLocale,
      canGenerate,
    ],
  );

  // Reset when sentence changes
  useEffect(() => {
    completedStages.current.clear();
    setExplanations({});
    setCurrentStage(1);
    setIsLoading(false);
    setError(null);
    setErrorDescriptor(null);
    return () => abortControllerRef.current?.abort();
  }, [
    sentence,
    type,
    workflow,
    learningLanguage,
    contentLanguage,
    explanationLocale,
  ]);

  return {
    currentStage,
    setCurrentStage,
    explanations,
    isLoading,
    error,
    errorDescriptor,
    fetchExplanation,
  };
}
