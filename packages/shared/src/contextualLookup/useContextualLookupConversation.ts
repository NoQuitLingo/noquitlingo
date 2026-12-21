import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { ExplanationLocale } from "../language/explanationLanguage";
import { resolveTeachingLanguage } from "../language/learningLanguage";
import type {
  ContextualLookupErrorCode,
  ContextualLookupHistoryMessage,
  ContextualLookupSession,
  ContextualLookupSseEvent,
  ContextualLookupStreamClient,
  ContextualLookupStreamHandlers,
  ContextualLookupTransportError,
  ContextualLookupTurnRequest,
} from "./contracts";
import {
  DEFAULT_CONTEXTUAL_LOOKUP_MAX_TURNS,
  MAX_CONTEXTUAL_LOOKUP_HISTORY_MESSAGES,
  normalizeContextualLookupMaxTurns,
} from "./limits";
import {
  INITIAL_CONTEXTUAL_LOOKUP_CONVERSATION_STATE,
  contextualLookupConversationReducer,
  type ContextualLookupConversationAction,
  type ContextualLookupConversationError,
  type ContextualLookupConversationMessage,
  type ContextualLookupConversationState,
  type ContextualLookupConversationStatus,
} from "./conversationReducer";

const MAX_QUESTION_CHARS = 1000;
const MAX_ASSISTANT_CHARS = 12000;

export type ContextualLookupTelemetryEvent =
  | {
      name: "contextual_lookup_follow_up_submit";
      sceneKind: ContextualLookupSession["context"]["scene"]["kind"];
      turnIndex: number;
      isRetry: boolean;
    }
  | {
      name: "contextual_lookup_follow_up_completed";
      sceneKind: ContextualLookupSession["context"]["scene"]["kind"];
      turnIndex: number;
      isRetry: boolean;
      durationMs: number;
      responseChars: number;
    }
  | {
      name: "contextual_lookup_follow_up_failed";
      sceneKind: ContextualLookupSession["context"]["scene"]["kind"];
      turnIndex: number;
      isRetry: boolean;
      durationMs: number;
      errorCode: ContextualLookupErrorCode;
    };

export interface UseContextualLookupConversationOptions {
  session: ContextualLookupSession | null;
  streamClient?: ContextualLookupStreamClient;
  initialExplanation: string;
  initialExplanationSettled: boolean;
  dictionarySourceIds?: string[];
  maxTurns?: number;
  learningLanguage: string | null;
  contentLanguage?: string | null;
  explanationLocale: ExplanationLocale;
  onTelemetry?: (event: ContextualLookupTelemetryEvent) => void;
}

export interface ContextualLookupConversationViewModel {
  data: {
    messages: ContextualLookupConversationMessage[];
    status: ContextualLookupConversationStatus;
    error: ContextualLookupConversationError | null;
    canSubmit: boolean;
    remainingTurns: number;
    maxTurns: number;
  };
  actions: {
    submit(question: string): void;
    /** Optional domain gate; false preserves the composer draft. */
    submitAccepted?(question: string): Promise<boolean>;
    retry(assistantMessageId: string): void;
    cancel(): void;
    reset(): void;
  };
}

interface ActiveTurn {
  requestEpoch: number;
  sessionEpoch: number;
  assistantMessageId: string;
  userMessageId: string;
  turnIndex: number;
  isRetry: boolean;
  startedAt: number;
  responseChars: number;
  failed: boolean;
  telemetryFinished: boolean;
  cleanup: (() => void) | null;
}

function normalizeQuestion(value: string): string {
  return value.trim();
}

function normalizedQuestionKey(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

function userTurnCount(
  messages: ContextualLookupConversationMessage[],
): number {
  return messages.filter((message) => message.role === "user").length;
}

function buildCompletedHistory(
  messages: ContextualLookupConversationMessage[],
  excludedUserMessageId?: string,
): ContextualLookupHistoryMessage[] {
  const history: ContextualLookupHistoryMessage[] = [];
  for (let index = 0; index < messages.length - 1; index += 2) {
    const user = messages[index];
    const assistant = messages[index + 1];
    if (
      !user ||
      !assistant ||
      user.role !== "user" ||
      assistant.role !== "assistant" ||
      user.id === excludedUserMessageId ||
      assistant.status !== "complete"
    ) {
      continue;
    }
    history.push(
      { role: "user", content: user.content },
      { role: "assistant", content: assistant.content },
    );
  }
  const bounded = history.slice(-MAX_CONTEXTUAL_LOOKUP_HISTORY_MESSAGES);
  while (bounded.reduce((total, item) => total + item.content.length, 0) > 8000)
    bounded.splice(0, 2);
  return bounded;
}

function normalizeDictionarySourceIds(sourceIds: string[]): string[] {
  return Array.from(
    new Set(sourceIds.map((sourceId) => sourceId.trim()).filter(Boolean)),
  ).slice(0, 4);
}

export function useContextualLookupConversation(
  options: UseContextualLookupConversationOptions,
): ContextualLookupConversationViewModel {
  const { learningLanguage, contentLanguage } = resolveTeachingLanguage(
    options.contentLanguage,
    options.learningLanguage,
  );
  const supported =
    learningLanguage && learningLanguage === options.learningLanguage;
  return useFollowUpConversation({
    session:
      supported && options.session
        ? {
            key: JSON.stringify([
              options.session.key,
              learningLanguage,
              contentLanguage,
              options.explanationLocale,
            ]),
            sceneKind: options.session.context.scene.kind,
          }
        : null,
    ready: options.initialExplanationSettled,
    maxTurns: options.maxTurns,
    onTelemetry: options.onTelemetry,
    streamClient:
      supported && options.streamClient && options.session
        ? {
            streamTurn(turn, handlers) {
              return options.streamClient!.streamTurn(
                {
                  context: options.session!
                    .context as unknown as ContextualLookupTurnRequest["context"],
                  learning_language: learningLanguage,
                  content_language: contentLanguage,
                  explanation_locale: options.explanationLocale,
                  dictionary_source_ids: normalizeDictionarySourceIds(
                    options.dictionarySourceIds ?? [],
                  ),
                  initial_explanation: options.initialExplanation,
                  ...turn,
                },
                handlers,
              );
            },
          }
        : undefined,
  });
}

export interface FollowUpTurn {
  history: ContextualLookupHistoryMessage[];
  question: string;
}
export interface FollowUpStreamClient {
  streamTurn(
    request: FollowUpTurn,
    handlers: ContextualLookupStreamHandlers,
  ): () => void;
}

/** Conversation lifecycle shared by word lookup and independent segment questions. */
export function useFollowUpConversation({
  session,
  streamClient,
  ready: initialExplanationSettled,
  maxTurns: requestedMaxTurns = DEFAULT_CONTEXTUAL_LOOKUP_MAX_TURNS,
  onTelemetry,
}: {
  session: {
    key: string;
    sceneKind: ContextualLookupSession["context"]["scene"]["kind"];
  } | null;
  streamClient?: FollowUpStreamClient;
  ready: boolean;
  maxTurns?: number;
  onTelemetry?: (event: ContextualLookupTelemetryEvent) => void;
}): ContextualLookupConversationViewModel {
  const maxTurns = normalizeContextualLookupMaxTurns(requestedMaxTurns);
  const [state, setState] = useState<ContextualLookupConversationState>(
    INITIAL_CONTEXTUAL_LOOKUP_CONVERSATION_STATE,
  );
  const stateRef = useRef(state);
  const sessionRef = useRef(session);
  const streamClientRef = useRef(streamClient);
  const telemetryRef = useRef(onTelemetry);
  const initialSettledRef = useRef(initialExplanationSettled);
  const maxTurnsRef = useRef(maxTurns);
  const activeTurnRef = useRef<ActiveTurn | null>(null);
  const sessionEpochRef = useRef(0);
  const requestEpochRef = useRef(0);
  const messageIdRef = useRef(0);

  sessionRef.current = session;
  streamClientRef.current = streamClient;
  telemetryRef.current = onTelemetry;
  initialSettledRef.current = initialExplanationSettled;
  maxTurnsRef.current = maxTurns;

  const apply = useCallback((action: ContextualLookupConversationAction) => {
    const next = contextualLookupConversationReducer(stateRef.current, action);
    stateRef.current = next;
    setState(next);
  }, []);

  const invalidateActiveTurn = useCallback(() => {
    requestEpochRef.current += 1;
    const active = activeTurnRef.current;
    activeTurnRef.current = null;
    active?.cleanup?.();
    return active;
  }, []);

  const emitTelemetry = useCallback((event: ContextualLookupTelemetryEvent) => {
    try {
      telemetryRef.current?.(event);
    } catch {
      // Telemetry is observational and must not alter lookup behavior.
    }
  }, []);

  const finishTelemetry = useCallback(
    (
      active: ActiveTurn,
      outcome:
        | { type: "completed" }
        | { type: "failed"; errorCode: ContextualLookupErrorCode },
    ) => {
      if (active.telemetryFinished) return;
      active.telemetryFinished = true;
      const durationMs = Math.max(0, Date.now() - active.startedAt);
      const currentSession = sessionRef.current;
      if (!currentSession) return;
      if (outcome.type === "completed") {
        emitTelemetry({
          name: "contextual_lookup_follow_up_completed",
          sceneKind: currentSession.sceneKind,
          turnIndex: active.turnIndex,
          isRetry: active.isRetry,
          durationMs,
          responseChars: active.responseChars,
        });
      } else {
        emitTelemetry({
          name: "contextual_lookup_follow_up_failed",
          sceneKind: currentSession.sceneKind,
          turnIndex: active.turnIndex,
          isRetry: active.isRetry,
          durationMs,
          errorCode: outcome.errorCode,
        });
      }
    },
    [emitTelemetry],
  );

  const isActive = useCallback((active: ActiveTurn) => {
    return (
      activeTurnRef.current === active &&
      active.requestEpoch === requestEpochRef.current &&
      active.sessionEpoch === sessionEpochRef.current
    );
  }, []);

  const closeActiveTransport = useCallback((active: ActiveTurn) => {
    if (activeTurnRef.current === active) {
      activeTurnRef.current = null;
    }
    active.cleanup?.();
  }, []);

  const startTurn = useCallback(
    ({
      question,
      userMessageId,
      assistantMessageId,
      turnIndex,
      isRetry,
      history,
    }: {
      question: string;
      userMessageId: string;
      assistantMessageId: string;
      turnIndex: number;
      isRetry: boolean;
      history: ContextualLookupHistoryMessage[];
    }) => {
      const currentSession = sessionRef.current;
      const client = streamClientRef.current;
      if (!currentSession || !client || !initialSettledRef.current) return;

      const active: ActiveTurn = {
        requestEpoch: ++requestEpochRef.current,
        sessionEpoch: sessionEpochRef.current,
        assistantMessageId,
        userMessageId,
        turnIndex,
        isRetry,
        startedAt: Date.now(),
        responseChars: 0,
        failed: false,
        telemetryFinished: false,
        cleanup: null,
      };
      activeTurnRef.current = active;
      emitTelemetry({
        name: "contextual_lookup_follow_up_submit",
        sceneKind: currentSession.sceneKind,
        turnIndex,
        isRetry,
      });

      const request: FollowUpTurn = { history, question };

      const fail = (
        error: ContextualLookupTransportError,
        closeTransport: boolean,
      ) => {
        if (!isActive(active) || active.failed) return;
        active.failed = true;

        apply({
          type: "fail",
          assistantMessageId,
          error: {
            code: error.code,
            retryable: error.retryable,
            ...(error.params ? { params: error.params } : {}),
          },
        });
        finishTelemetry(active, {
          type: "failed",
          errorCode: error.code,
        });
        if (closeTransport) closeActiveTransport(active);
      };

      const onEvent = (event: ContextualLookupSseEvent) => {
        if (!isActive(active)) return;
        if (event.type === "chunk") {
          if (active.failed) return;
          if (
            active.responseChars + event.content.length >
            MAX_ASSISTANT_CHARS
          ) {
            fail(
              {
                code: "protocol_error",
                retryable: true,
              },
              true,
            );
            return;
          }
          active.responseChars += event.content.length;
          apply({
            type: "chunk",
            assistantMessageId,
            content: event.content,
          });
          return;
        }
        if (event.type === "error") {
          fail(
            {
              code: event.code,
              retryable: event.retryable,
              ...(event.params ? { params: event.params } : {}),
            },
            false,
          );
          return;
        }
        if (active.failed) {
          closeActiveTransport(active);
          return;
        }
        apply({ type: "done", assistantMessageId });
        finishTelemetry(active, { type: "completed" });
        closeActiveTransport(active);
      };

      const onTransportError = (error: ContextualLookupTransportError) => {
        if (!isActive(active)) return;
        if (active.failed) {
          closeActiveTransport(active);
          return;
        }
        fail(error, true);
      };

      try {
        const cleanup = client.streamTurn(request, {
          onEvent,
          onTransportError,
        });
        if (activeTurnRef.current === active) {
          active.cleanup = cleanup;
        } else {
          cleanup();
        }
      } catch {
        onTransportError({
          code: "network_error",
          retryable: true,
        });
      }
    },
    [apply, closeActiveTransport, emitTelemetry, finishTelemetry, isActive],
  );

  const submit = useCallback(
    (rawQuestion: string) => {
      const question = normalizeQuestion(rawQuestion);
      const currentState = stateRef.current;
      if (
        !question ||
        question.length > MAX_QUESTION_CHARS ||
        !sessionRef.current ||
        !streamClientRef.current ||
        !initialSettledRef.current ||
        currentState.disabled ||
        activeTurnRef.current
      ) {
        return;
      }

      const existingQuestions = new Set(
        currentState.messages
          .filter((message) => message.role === "user")
          .map((message) => normalizedQuestionKey(message.content)),
      );
      if (existingQuestions.has(normalizedQuestionKey(question))) return;

      const currentTurnCount = userTurnCount(currentState.messages);
      if (currentTurnCount >= maxTurnsRef.current) {
        apply({ type: "limit_reached" });
        return;
      }

      const sequence = ++messageIdRef.current;
      const userMessage: ContextualLookupConversationMessage = {
        id: `contextual-lookup-user-${sequence}`,
        role: "user",
        content: question,
        status: "complete",
      };
      const assistantMessage: ContextualLookupConversationMessage = {
        id: `contextual-lookup-assistant-${sequence}`,
        role: "assistant",
        content: "",
        status: "streaming",
      };
      const history = buildCompletedHistory(currentState.messages);
      apply({ type: "start_new", userMessage, assistantMessage });
      startTurn({
        question,
        userMessageId: userMessage.id,
        assistantMessageId: assistantMessage.id,
        turnIndex: currentTurnCount + 1,
        isRetry: false,
        history,
      });
    },
    [apply, startTurn],
  );

  const retry = useCallback(
    (assistantMessageId: string) => {
      const currentState = stateRef.current;
      const assistantIndex = currentState.messages.findIndex(
        (message) =>
          message.id === assistantMessageId && message.role === "assistant",
      );
      const assistant = currentState.messages[assistantIndex];
      const user = currentState.messages[assistantIndex - 1];
      if (
        !assistant ||
        !user ||
        assistant.status !== "error" ||
        !assistant.error?.retryable ||
        user.role !== "user" ||
        activeTurnRef.current ||
        currentState.disabled ||
        !sessionRef.current ||
        !streamClientRef.current ||
        !initialSettledRef.current
      ) {
        return;
      }

      apply({ type: "start_retry", assistantMessageId });
      startTurn({
        question: user.content,
        userMessageId: user.id,
        assistantMessageId,
        turnIndex: currentState.messages
          .slice(0, assistantIndex)
          .filter((message) => message.role === "user").length,
        isRetry: true,
        history: buildCompletedHistory(currentState.messages, user.id),
      });
    },
    [apply, startTurn],
  );

  const cancel = useCallback(() => {
    const active = invalidateActiveTurn();
    if (active) {
      apply({
        type: "cancel_active",
        assistantMessageId: active.assistantMessageId,
      });
    }
  }, [apply, invalidateActiveTurn]);

  const reset = useCallback(() => {
    invalidateActiveTurn();
    sessionEpochRef.current += 1;
    apply({ type: "reset" });
  }, [apply, invalidateActiveTurn]);

  const sessionKey = session?.key ?? null;
  useEffect(() => {
    invalidateActiveTurn();
    sessionEpochRef.current += 1;
    apply({ type: "reset" });
  }, [apply, invalidateActiveTurn, sessionKey]);

  useEffect(
    () => () => {
      invalidateActiveTurn();
      sessionEpochRef.current += 1;
    },
    [invalidateActiveTurn],
  );

  const turns = userTurnCount(state.messages);
  const remainingTurns = Math.max(0, maxTurns - turns);
  const status =
    state.status === "idle" && turns >= maxTurns
      ? "limit_reached"
      : state.status;
  const canSubmit = Boolean(
    session &&
    streamClient &&
    initialExplanationSettled &&
    !state.disabled &&
    !activeTurnRef.current &&
    turns < maxTurns,
  );

  return useMemo(
    () => ({
      data: {
        messages: state.messages,
        status,
        error: state.error,
        canSubmit,
        remainingTurns,
        maxTurns,
      },
      actions: { submit, retry, cancel, reset },
    }),
    [
      canSubmit,
      cancel,
      maxTurns,
      remainingTurns,
      reset,
      retry,
      state.error,
      state.messages,
      status,
      submit,
    ],
  );
}
