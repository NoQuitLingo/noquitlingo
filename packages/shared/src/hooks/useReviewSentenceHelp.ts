import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { authService } from "@lumoralingo/api";
import type { ExplanationLocale } from "../language/explanationLanguage";
import type {
  ContextualLookupStreamClient,
  ContextualLookupStreamHandlers,
} from "../contextualLookup/contracts";
import { useFollowUpConversation } from "../contextualLookup/useContextualLookupConversation";
import { openSavedTextResult } from "../localData/features/savedResults";

export interface ReviewSentenceHelpTarget {
  key: string;
  text: string;
  sourceId: string;
  sourceType?: string;
  revision?: string | null;
  sentenceIndex?: number | null;
  previousSentence?: string | null;
  nextSentence?: string | null;
}
export interface ReviewHelpExplanationClient {
  streamTurn(
    request: Record<string, unknown>,
    handlers: ContextualLookupStreamHandlers,
  ): () => void;
}

/** Selection is independent of the task. Only the task owner supplies the Forgot gate. */
export function useReviewSentenceHelp({
  target,
  learningLanguage,
  explanationLocale,
  explanationClient,
  followUpClient,
  beforeReveal,
}: {
  target: ReviewSentenceHelpTarget | null;
  learningLanguage: string;
  explanationLocale: ExplanationLocale;
  explanationClient: ReviewHelpExplanationClient;
  followUpClient: ContextualLookupStreamClient;
  beforeReveal: () => Promise<boolean>;
}) {
  const identity = JSON.stringify([
    target?.key,
    learningLanguage,
    explanationLocale,
  ]);
  const currentIdentity = useRef(identity);
  currentIdentity.current = identity;
  const gate = useRef(beforeReveal);
  gate.current = beforeReveal;
  const [stage, setStage] = useState(1);
  const [results, setResults] = useState<Record<number, string>>({});
  const [loading, setLoading] = useState(false);
  const [gating, setGating] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const stream = useRef<(() => void) | null>(null);
  const generation = useRef(0);
  const gateBusy = useRef(false);
  const cancel = useCallback(() => {
    generation.current += 1;
    stream.current?.();
    stream.current = null;
    setLoading(false);
  }, []);
  useEffect(() => {
    cancel();
    setStage(1);
    setResults({});
    setError(null);
    return cancel;
  }, [identity, cancel]);
  const admit = useCallback(async () => {
    if (!target || gateBusy.current) return false;
    if (target.text.length > 1200) {
      setError(new Error("review_sentence_too_long"));
      return false;
    }
    const current = authService.captureLocalAdmissionGuard();
    const epoch = generation.current;
    gateBusy.current = true;
    setGating(true);
    setError(null);
    try {
      const accepted = await gate.current();
      return (
        accepted &&
        current() &&
        epoch === generation.current &&
        currentIdentity.current === identity
      );
    } catch (failure) {
      if (current() && currentIdentity.current === identity) setError(failure);
      return false;
    } finally {
      gateBusy.current = false;
      setGating(false);
    }
  }, [identity, target]);
  const requestStage = useCallback(
    async (requested: number) => {
      if (!target || requested < 1 || requested > 4 || !(await admit()))
        return false;
      cancel();
      const epoch = ++generation.current;
      const guard = authService.captureLocalAdmissionGuard();
      const current = () =>
        epoch === generation.current &&
        currentIdentity.current === identity &&
        guard();
      setStage(requested);
      setLoading(true);
      const payload = {
        sentence: target.text,
        simplify_type: "meaning",
        workflow: "review" as const,
        stage: requested,
        learning_language: learningLanguage,
        explanation_locale: explanationLocale,
        prev_sentence:
          target.previousSentence && target.previousSentence.length <= 1200
            ? target.previousSentence
            : undefined,
        next_sentence:
          target.nextSentence && target.nextSentence.length <= 1200
            ? target.nextSentence
            : undefined,
      };
      const saved = await openSavedTextResult({
        kind: "sentence-simplification",
        ...payload,
      }).catch(() => null);
      const restored = await saved?.read().catch(() => null);
      if (!current()) return false;
      if (restored) {
        setResults((values) => ({ ...values, [requested]: restored }));
        setLoading(false);
        return true;
      }
      let text = "",
        failed = false;
      setResults((values) => ({ ...values, [requested]: "" }));
      const fail = (failure: unknown) => {
        if (!current()) return;
        failed = true;
        setError(failure);
        setLoading(false);
      };
      try {
        stream.current = explanationClient.streamTurn(payload, {
          onEvent(event) {
            if (!current()) return;
            if (event.type === "chunk") {
              text += event.content;
              setResults((values) => ({ ...values, [requested]: text }));
            } else if (event.type === "error") fail(event);
            else if (!failed) {
              setLoading(false);
              if (text) void saved?.save(text).catch(() => undefined);
            }
          },
          onTransportError: fail,
        });
      } catch (failure) {
        fail(failure);
        return false;
      }
      return true;
    },
    [
      admit,
      cancel,
      target,
      identity,
      learningLanguage,
      explanationLocale,
      explanationClient,
    ],
  );
  const context = useMemo(
    () =>
      target
        ? {
            version: 1 as const,
            target: { kind: "sentence" as const, text: target.text, stage },
            source: {
              type: target.sourceType ?? "epub",
              id: target.sourceId,
              locator_id: target.sourceId,
              revision: target.revision ?? undefined,
            },
            selection: {
              sentence: target.text,
              sentence_index: target.sentenceIndex ?? undefined,
            },
            scene: {
              kind: "review" as const,
              snippets: [target.previousSentence, target.nextSentence]
                .filter(
                  (value): value is string =>
                    Boolean(value) && value!.length <= 1200,
                )
                .map((text) => ({ text })),
            },
          }
        : null,
    [target, stage],
  );
  const conversation = useFollowUpConversation({
    session: target ? { key: identity, sceneKind: "review" } : null,
    ready: !loading,
    streamClient: context
      ? {
          streamTurn(turn, handlers) {
            return followUpClient.streamTurn(
              {
                context,
                learning_language: learningLanguage as "en",
                explanation_locale: explanationLocale,
                dictionary_source_ids: [],
                initial_explanation: (results[stage] ?? "").slice(0, 3000),
                ...turn,
              },
              handlers,
            );
          },
        }
      : undefined,
  });
  const submit = useCallback(
    async (question: string) => {
      if (!question.trim() || !conversation.data.canSubmit || !(await admit()))
        return false;
      conversation.actions.submit(question);
      return true;
    },
    [admit, conversation.actions, conversation.data.canSubmit],
  );
  const reveal = useCallback(
    async (requested: number) => {
      conversation.actions.cancel();
      return requestStage(requested);
    },
    [conversation.actions, requestStage],
  );
  return {
    stage,
    results,
    loading,
    gating,
    error,
    requestStage: reveal,
    cancel,
    conversation: {
      ...conversation,
      data: {
        ...conversation.data,
        canSubmit: conversation.data.canSubmit && !gating,
      },
      actions: {
        ...conversation.actions,
        submit: (question: string) => {
          void submit(question);
        },
        submitAccepted: submit,
      },
    },
  };
}
