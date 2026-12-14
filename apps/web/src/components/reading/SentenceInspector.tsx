import {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useCallback,
} from "react";
import { useAiFeaturePermission } from "../../hooks/useAiPermissions";
import type { ReactElement, ReactNode } from "react";
import {
  message,
  type MessageDescriptor,
  type MessageKey,
} from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { AlertCircle, BookOpenText, Loader2, X } from "lucide-react";
import ReactMarkdown from "react-markdown";
import { getGapTypeInfo } from "../sentence-study/constants";
import { authFetch } from "../../api/auth";
import {
  apiErrorFromResponse,
  usageFailureFromPayload,
  type SentenceSimplifyInput,
} from "@lumoralingo/api";
import { resolveTeachingLanguage } from "@lumoralingo/shared";
import { resolveWebActionFailure } from "../../utils/actionFailureReporting";
import { useModalFocus } from "../../hooks/useModalFocus";
import { useGlobalState } from "../../context/GlobalContext";
import { ForwardChevronIcon } from "../ui/DirectionalIcons";
import { openSavedTextResult } from "@lumoralingo/shared/local-data";

// Get difficulty type label and color

// Markdown components for styled rendering
interface UnclearInfo {
  sentence_index?: number;
  unclear_choice?: string;
  max_simplify_stage?: number;
}

type SentenceAssistanceTrigger =
  "inspector_opened" | "stage_selected" | "go_deeper";

interface SentenceInspectorProps {
  sentence: string | null;
  learningLanguage?: string;
  contentLanguage?: string;
  unclearInfo?: UnclearInfo | null;
  onClose: () => void;
  isOpen?: boolean;
  onAssistanceRequested?: (
    stage: number,
    trigger: SentenceAssistanceTrigger,
  ) => void;
}

interface SimplifyStreamChunk {
  type: "chunk" | "done" | "error";
  content?: string;
  message?: string;
}

const READING_STAGE_MESSAGE_IDS: Record<1 | 2 | 3, MessageKey> = {
  1: "learning:sentenceAssistance.readingStages.1",
  2: "learning:sentenceAssistance.readingStages.2",
  3: "learning:sentenceAssistance.readingStages.3",
};

const markdownComponents: Record<
  string,
  ({ children }: { children?: ReactNode }) => ReactElement
> = {
  p: ({ children }) => <p className="mb-2 last:mb-0">{children}</p>,
  ul: ({ children }) => (
    <ul className="mb-2 list-disc space-y-1 ps-4">{children}</ul>
  ),
  ol: ({ children }) => (
    <ol className="mb-2 list-decimal space-y-1 ps-4">{children}</ol>
  ),
  li: ({ children }) => (
    <li className="ps-1 marker:text-action-primary-bg">{children}</li>
  ),
  strong: ({ children }) => (
    <strong className="text-action-primary-bg font-bold">{children}</strong>
  ),
  em: ({ children }) => (
    <em className="text-status-warning-fg not-italic">{children}</em>
  ),
  code: ({ children }) => (
    <code className="bg-surface-raised px-1 rounded text-action-primary-bg font-mono text-xs">
      {children}
    </code>
  ),
  h1: ({ children }) => (
    <h1 className="text-lg font-bold mb-2 text-text-primary">{children}</h1>
  ),
  h2: ({ children }) => (
    <h2 className="text-base font-bold mb-2 text-text-primary">{children}</h2>
  ),
  h3: ({ children }) => (
    <h3 className="text-sm font-bold mb-2 text-text-primary">{children}</h3>
  ),
};

/**
 * Sentence Inspector Panel - Shows sentence explanation for unclear sentences
 * Called simplify API to get progressive explanations (Stage 1/2/3)
 */
const SentenceInspector = ({
  sentence,
  learningLanguage: capturedLanguage,
  contentLanguage: sourceLanguage,
  unclearInfo,
  onClose,
  isOpen = false,
  onAssistanceRequested,
}: SentenceInspectorProps) => {
  const { t, formatMessage } = useI18n();
  const {
    state: { settings },
  } = useGlobalState();
  const { learningLanguage, contentLanguage } = resolveTeachingLanguage(
    sourceLanguage,
    capturedLanguage ?? settings.learningLanguage,
  );
  const [currentStage, setCurrentStage] = useState(1);
  const [explanations, setExplanations] = useState<Record<number, string>>({});
  const explanationsRef = useRef<Record<number, string>>({});
  const completedStagesRef = useRef<Set<number>>(new Set());
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<MessageDescriptor | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const { allowed, canUse } = useAiFeaturePermission("phrase", isOpen);
  const generationRequest = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    if (!allowed) generationRequest.current?.abort();
  }, [allowed]);
  const openedSentenceRef = useRef<string | null>(null);
  const onAssistanceRequestedRef = useRef(onAssistanceRequested);
  const dialogRef = useModalFocus<HTMLDivElement>({
    open: Boolean(isOpen && sentence),
    onClose,
  });

  useEffect(() => {
    onAssistanceRequestedRef.current = onAssistanceRequested;
  }, [onAssistanceRequested]);

  const selectStage = useCallback(
    (
      stage: number,
      trigger: Exclude<SentenceAssistanceTrigger, "inspector_opened">,
    ) => {
      const normalizedStage = Math.max(1, Math.min(3, Math.floor(stage)));
      if (normalizedStage === currentStage) return;
      setCurrentStage(normalizedStage);
      onAssistanceRequestedRef.current?.(normalizedStage, trigger);
    },
    [currentStage],
  );

  // Fetch explanation for current stage
  const fetchExplanation = useCallback(
    async (stage: number) => {
      if (!learningLanguage || completedStagesRef.current.has(stage)) return;

      setIsLoading(true);
      setError(null);

      // Abort previous request if any
      abortControllerRef.current?.abort();
      const controller = new AbortController();
      const allowedAtStart = canUse();
      abortControllerRef.current = controller;
      generationRequest.current = null;

      if (explanationsRef.current[stage]) {
        const nextExplanations = { ...explanationsRef.current };
        delete nextExplanations[stage];
        explanationsRef.current = nextExplanations;
        setExplanations(nextExplanations);
      }

      try {
        const input: SentenceSimplifyInput = {
          sentence: sentence ?? "",
          simplify_type: unclearInfo?.unclear_choice || "both",
          workflow: "reading" as const,
          stage,
          learning_language: learningLanguage,
          content_language: contentLanguage,
          explanation_locale: settings.explanationLocale,
        };
        const saved = await openSavedTextResult({
          kind: "sentence-simplification",
          ...input,
        }).catch(() => null);
        const restored = await saved?.read().catch(() => null);
        if (controller.signal.aborted) return;
        if (restored) {
          explanationsRef.current = {
            ...explanationsRef.current,
            [stage]: restored,
          };
          setExplanations(explanationsRef.current);
          completedStagesRef.current.add(stage);
          return;
        }
        const cacheOnly = !allowedAtStart || !canUse();
        if (!cacheOnly) generationRequest.current = controller;
        const response = await authFetch("/api/sentence-study/simplify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...input,
            ...(cacheOnly && { cache_only: true }),
          }),
          signal: controller.signal,
        });

        if (!response.ok)
          throw await apiErrorFromResponse(response, "Explanation unavailable");
        if (!response.body) throw new Error("Streaming body not available");

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let accumulated = "";
        let buffered = "";
        let completed = false;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (controller.signal.aborted) {
            await reader.cancel();
            break;
          }
          if (!value) continue;

          buffered += decoder.decode(value, { stream: true });
          const lines = buffered.split("\n");
          buffered = lines.pop() || "";

          for (const line of lines) {
            if (line.startsWith("data: ")) {
              try {
                const data = JSON.parse(line.slice(6)) as SimplifyStreamChunk;
                if (data.type === "chunk") {
                  accumulated += data.content || "";
                  explanationsRef.current = {
                    ...explanationsRef.current,
                    [stage]: accumulated,
                  };
                  setExplanations(explanationsRef.current);
                } else if (data.type === "done") {
                  completed = true;
                } else if (data.type === "error") {
                  throw (
                    usageFailureFromPayload(data) ??
                    new Error("Explanation unavailable")
                  );
                }
              } catch (streamError) {
                if (streamError instanceof SyntaxError) {
                  // Ignore parse errors for incomplete chunks.
                  continue;
                }
                throw streamError;
              }
            }
          }
        }
        if (!controller.signal.aborted) {
          if (!completed) throw new Error("incomplete_explanation");
          completedStagesRef.current.add(stage);
          await saved?.save(accumulated).catch(() => undefined);
        }
      } catch (errorValue: unknown) {
        if (
          !controller.signal.aborted &&
          (!(errorValue instanceof Error) || errorValue.name !== "AbortError")
        ) {
          const feedback = resolveWebActionFailure(
            errorValue,
            {
              title: t("learning:sentenceAssistance.errors.title"),
              message: t("learning:sentenceAssistance.errors.message"),
              titleDescriptor: message(
                "learning:sentenceAssistance.errors.title",
              ),
              messageDescriptor: message(
                "learning:sentenceAssistance.errors.message",
              ),
            },
            { operation: "sentence.explanation.generate" },
          );
          setError(feedback.messageDescriptor);
        }
      } finally {
        if (generationRequest.current === controller)
          generationRequest.current = null;
        if (abortControllerRef.current === controller) {
          setIsLoading(false);
        }
      }
    },
    [
      sentence,
      unclearInfo?.unclear_choice,
      learningLanguage,
      contentLanguage,
      settings.explanationLocale,
      canUse,
      t,
    ],
  );

  // Clear stage caches before the fetch effect handles a new sentence.
  useEffect(() => {
    completedStagesRef.current.clear();
    explanationsRef.current = {};
    setExplanations({});
    setCurrentStage(1);
    setIsLoading(false);
    setError(null);
  }, [
    sentence,
    unclearInfo?.unclear_choice,
    learningLanguage,
    contentLanguage,
    settings.explanationLocale,
  ]);

  // Fetch explanation when opened or stage changes.
  useEffect(() => {
    if (!isOpen || !sentence) {
      openedSentenceRef.current = null;
      if (currentStage !== 1) setCurrentStage(1);
    } else {
      const sentenceChanged = openedSentenceRef.current !== sentence;
      if (sentenceChanged) {
        openedSentenceRef.current = sentence;
        onAssistanceRequestedRef.current?.(1, "inspector_opened");
      }
      if (!sentenceChanged || currentStage === 1) {
        void fetchExplanation(currentStage);
      }
    }
    return () => {
      abortControllerRef.current?.abort();
    };
  }, [isOpen, sentence, currentStage, fetchExplanation]);

  if (!isOpen || !sentence) return null;

  const difficultyInfo = getGapTypeInfo(unclearInfo?.unclear_choice || "both");
  const difficultyLabel = t(difficultyInfo.messageId);
  const stageLabels: Record<1 | 2 | 3, string> = {
    1: t(READING_STAGE_MESSAGE_IDS[1]),
    2: t(READING_STAGE_MESSAGE_IDS[2]),
    3: t(READING_STAGE_MESSAGE_IDS[3]),
  };
  const normalizedCurrentStage = Math.max(1, Math.min(3, currentStage)) as
    1 | 2 | 3;

  return (
    <div className="fixed inset-0 z-[60] pointer-events-none flex flex-col justify-end md:justify-center md:items-end md:pe-8">
      {/* Backdrop */}
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-surface-canvas/80 md:bg-surface-canvas/50 pointer-events-auto"
        onClick={onClose}
      />

      {/* Panel */}
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="sentence-inspector-title"
        aria-describedby="sentence-inspector-sentence"
        tabIndex={-1}
        className="pointer-events-auto relative flex h-[85dvh] w-full flex-col overflow-hidden border-t border-border bg-surface-card md:w-[480px] md:border md:shadow-[4px_4px_0px_0px_rgb(var(--color-action-primary-bg-rgb)/0.2)] lg:h-auto lg:max-h-[85vh]"
      >
        {/* Header */}
        <div className="p-4 border-b border-border bg-surface-raised shrink-0">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <AlertCircle
                className={`w-4 h-4 ${difficultyInfo.cssClasses.text}`}
              />
              <span
                id="sentence-inspector-title"
                className={`text-xs font-mono uppercase tracking-wider ${difficultyInfo.cssClasses.text}`}
              >
                {t("learning:sentenceAssistance.inspector.title", {
                  type: difficultyLabel,
                })}
              </span>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label={t("learning:sentenceAssistance.inspector.close")}
              className="w-8 h-8 flex items-center justify-center border border-border text-text-muted hover:border-status-error-fg hover:text-status-error-fg transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          {/* Sentence preview */}
          <p
            id="sentence-inspector-sentence"
            className="text-sm text-text-primary font-serif leading-relaxed line-clamp-3"
          >
            {sentence}
          </p>
        </div>

        {/* Stage Tabs */}
        <div
          role="tablist"
          aria-label={t("learning:sentenceAssistance.inspector.detailLabel")}
          className="flex border-b border-border bg-surface-card shrink-0"
        >
          {[1, 2, 3].map((stage) => (
            <button
              key={stage}
              type="button"
              role="tab"
              aria-selected={currentStage === stage}
              aria-label={t("learning:sentenceAssistance.stageA11y", {
                stageLabel: t("learning:sentenceAssistance.stage", { stage }),
                description: stageLabels[stage as 1 | 2 | 3],
              })}
              onClick={() => selectStage(stage, "stage_selected")}
              className={`flex-1 py-3 text-xs font-mono uppercase tracking-wider transition-colors ${
                currentStage === stage
                  ? "text-action-primary-bg border-b-2 border-action-primary-bg bg-action-primary-bg/5"
                  : "text-text-muted hover:text-text-secondary"
              }`}
            >
              {t("learning:sentenceAssistance.stage", { stage })}
            </button>
          ))}
        </div>

        {/* Content */}
        <div
          role="tabpanel"
          aria-label={stageLabels[normalizedCurrentStage]}
          className="flex-1 overflow-y-auto p-4 custom-scrollbar"
        >
          {/* Stage Label */}
          <div className="flex items-center gap-2 mb-3">
            <BookOpenText className="w-4 h-4 text-action-primary-bg" />
            <span className="text-xs text-action-primary-bg uppercase tracking-wider font-mono">
              {stageLabels[normalizedCurrentStage]}
            </span>
            {isLoading && (
              <Loader2 className="w-3 h-3 animate-spin text-action-primary-bg ms-auto" />
            )}
          </div>

          {/* Explanation Content */}
          <div className="text-sm text-text-primary leading-relaxed font-serif">
            {error ? (
              <div role="alert" className="py-4 text-center">
                <p className="text-status-error-fg">{formatMessage(error)}</p>
                <button
                  type="button"
                  onClick={() => void fetchExplanation(currentStage)}
                  className="mt-3 rounded-full bg-action-primary-bg px-4 py-2 text-xs font-semibold text-text-inverse"
                >
                  {t("learning:study.retry")}
                </button>
              </div>
            ) : null}
            {explanations[currentStage] ? (
              <ReactMarkdown components={markdownComponents}>
                {explanations[currentStage]}
              </ReactMarkdown>
            ) : isLoading ? (
              <div
                role="status"
                aria-live="polite"
                className="flex items-center justify-center py-8 text-text-muted"
              >
                <Loader2
                  aria-hidden="true"
                  className="w-5 h-5 animate-spin me-2"
                />
                <span className="text-xs uppercase tracking-wider font-mono">
                  {t("learning:sentenceAssistance.generating")}
                </span>
              </div>
            ) : error ? null : (
              <div className="text-text-muted text-center py-4">
                {t("learning:sentenceAssistance.inspector.empty")}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="p-4 border-t border-border bg-surface-raised shrink-0">
          {currentStage < 3 && (
            <button
              type="button"
              onClick={() => selectStage(currentStage + 1, "go_deeper")}
              className="w-full py-3 text-xs font-mono uppercase tracking-wider flex items-center justify-center gap-2 border border-border text-text-secondary hover:text-action-primary-bg hover:border-action-primary-bg transition-colors"
            >
              <span>{t("learning:sentenceAssistance.inspector.goDeeper")}</span>
              <ForwardChevronIcon className="w-4 h-4" />
            </button>
          )}
          {currentStage === 3 && (
            <div className="text-center text-xs text-text-muted font-mono">
              {t("learning:sentenceAssistance.inspector.deepestReached")}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default SentenceInspector;
