import type { AiFeaturePermission } from "./useAiPermissions";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  authService,
  type ReadingTargetHelpKind,
  type SentenceSimplifyInput,
} from "@noquitlingo/api";
import type { LearningLanguage } from "@noquitlingo/language-core";
import { resolveTeachingLanguage } from "../language/learningLanguage";
import type { ExplanationLocale } from "../language/explanationLanguage";
import type {
  ContextualLookupStreamClient,
  ContextualLookupStreamHandlers,
  ContextualLookupSseEvent,
} from "../contextualLookup/contracts";
import {
  useFollowUpConversation,
  type FollowUpTurn,
} from "../contextualLookup/useContextualLookupConversation";
import { openSavedTextResult } from "../localData/features/savedResults";
import { newLocalEvidenceId } from "../localData/identity";
import { disclosureEventId } from "./useHelpDisclosure";

export interface SentenceHelpTarget {
  /** Identifies the selected sentence in its current study session or review attempt. */
  key: string;
  learningLanguage: LearningLanguage;
  contentLanguage: string;
  text: string;
  sourceId: string;
  sourceType?: string;
  revision?: string | null;
  sentenceIndex?: number | null;
  previousSentence?: string | null;
  nextSentence?: string | null;
}
// The shared popup uses the existing whole-sentence prompts and cache keys.
// These are transport IDs, not steps in either learner's workflow.
const SENTENCE_HELP_STAGES = { default: 1, simple: 3, deep: 4 } as const;
export type SentenceHelpMode = keyof typeof SENTENCE_HELP_STAGES;

function boundedNeighbor(text?: string | null) {
  return text?.trim() && text.length <= 1200 ? text : undefined;
}

export interface SentenceHelpExplanationClient {
  streamTurn(
    request: SentenceSimplifyInput,
    handlers: ContextualLookupStreamHandlers,
  ): () => void;
}

/** One bounded memory buffer and one durable disclosure per logical response.
 * Empty failures never call expose; a partial release remains admitted on cancel. */
function releaseAfterExposure(
  start: (handlers: ContextualLookupStreamHandlers) => () => void,
  handlers: ContextualLookupStreamHandlers,
  current: () => boolean,
  expose?: () => Promise<boolean>,
) {
  let cancelled = false;
  let stop: (() => void) | undefined;
  let admitted = !expose,
    pending = false,
    failed = false,
    ended = false;
  let buffered = "";
  let terminal: ContextualLookupSseEvent | undefined;
  let transport:
    | Parameters<ContextualLookupStreamHandlers["onTransportError"]>[0]
    | undefined;
  const active = () => !cancelled && current();
  const failAdmission = () => {
    if (!active()) return;
    failed = true;
    buffered = "";
    handlers.onTransportError({ code: "protocol_error", retryable: true });
    stop?.();
  };
  const release = () => {
    if (!active() || failed) return;
    if (buffered) handlers.onEvent({ type: "chunk", content: buffered });
    buffered = "";
    if (terminal) handlers.onEvent(terminal);
    if (transport) handlers.onTransportError(transport);
  };
  const forwarding: ContextualLookupStreamHandlers = {
    onEvent(event) {
      if (!active() || failed || ended) return;
      if (event.type !== "chunk") ended = true;
      if (admitted) {
        handlers.onEvent(event);
        return;
      }
      if (event.type !== "chunk") {
        if (pending) terminal = event;
        else handlers.onEvent(event);
        return;
      }
      if (!event.content) return;
      buffered += event.content;
      if (buffered.length > 12000) {
        failAdmission();
        return;
      }
      if (pending || !buffered.trim()) return;
      pending = true;
      // Invoke synchronously so the target owner blocks Complete immediately.
      try {
        void expose!().then((ok) => {
          if (!active() || failed) return;
          if (!ok) {
            failAdmission();
            return;
          }
          admitted = true;
          release();
        }, failAdmission);
      } catch {
        failAdmission();
      }
    },
    onTransportError(error) {
      if (!active() || failed || ended) return;
      ended = true;
      if (pending && !admitted) transport = error;
      else handlers.onTransportError(error);
    },
  };
  try {
    stop = start(forwarding);
  } catch (failure) {
    // If content already arrived, admit and release that partial response before
    // reporting transport failure. An empty failed request remains neutral.
    if (!pending) throw failure;
    forwarding.onTransportError({ code: "network_error", retryable: true });
  }
  if (failed) stop?.();
  return () => {
    cancelled = true;
    buffered = "";
    stop?.();
  };
}

export type SentenceHelpSelection = {
  target: SentenceHelpTarget | null;
  beforeReveal: () => Promise<boolean>;
  isCurrent?: () => boolean;
  onModeRequested?: (mode: SentenceHelpMode) => void;
} & (
  | {
      sceneKind?: "review";
      /** Only set for the admitted target in this exact canonical context. */
      reviewTargetKind?: "word" | "phrase" | "sentence";
      /** Binds the exact attempt to one response or explicit action. */
      onHelpExposure?: (
        kind: ReadingTargetHelpKind,
        eventId: string,
      ) => Promise<boolean>;
    }
  | {
      sceneKind: "sentence_study";
      reviewTargetKind?: never;
      onHelpExposure?: never;
    }
);

type SentenceHelpOptions = SentenceHelpSelection & {
  explanationLocale: ExplanationLocale;
  explanationClient: SentenceHelpExplanationClient;
  generationPermission?: AiFeaturePermission;
  onPermissionDismissed?: () => void;
  followUpClient?: ContextualLookupStreamClient;
};

/** Readiness and Review disclosure are separate from requesting an explanation. */
export function useSentenceHelp({
  target,
  sceneKind = "review",
  explanationLocale,
  explanationClient,
  generationPermission,
  onPermissionDismissed,
  followUpClient,
  beforeReveal,
  isCurrent,
  onModeRequested,
  onHelpExposure,
  reviewTargetKind,
}: SentenceHelpOptions) {
  const { learningLanguage, contentLanguage } = resolveTeachingLanguage(
    target?.contentLanguage,
    target?.learningLanguage,
  );
  const supported =
    learningLanguage && learningLanguage === target?.learningLanguage;
  const identity = JSON.stringify([
    target?.key,
    target?.sourceId,
    target?.revision,
    target?.sentenceIndex,
    target?.text,
    sceneKind,
    reviewTargetKind,
    learningLanguage,
    contentLanguage,
    explanationLocale,
  ]);
  const currentIdentity = useRef(identity);
  const gate = useRef(beforeReveal);
  const selectionGuard = useRef(isCurrent);
  const modeRequested = useRef(onModeRequested);
  const exposure = useRef(onHelpExposure);
  useLayoutEffect(() => {
    currentIdentity.current = identity;
    gate.current = beforeReveal;
    selectionGuard.current = isCurrent;
    modeRequested.current = onModeRequested;
    exposure.current = onHelpExposure;
  }, [identity, beforeReveal, isCurrent, onModeRequested, onHelpExposure]);
  const selectionIsCurrent = useCallback(
    () =>
      currentIdentity.current === identity &&
      (selectionGuard.current?.() ?? true),
    [identity],
  );
  const [mode, setMode] = useState<SentenceHelpMode>("default");
  // The requested mode owns Retry; only admitted text takes over the display.
  // Keep the last complete pair as a fallback if a replacement is interrupted.
  const [completed, setCompleted] = useState<{
    mode: SentenceHelpMode;
    text: string;
  } | null>(null);
  const [streamText, setStreamText] = useState("");
  const displayMode = streamText ? mode : (completed?.mode ?? mode);
  const explanation = streamText || completed?.text || "";
  const explanationRef = useRef(explanation);
  useLayoutEffect(() => {
    explanationRef.current = explanation;
  }, [explanation]);
  const previousSentence = boundedNeighbor(target?.previousSentence);
  const nextSentence = boundedNeighbor(target?.nextSentence);
  const [loading, setLoading] = useState(false);
  const [gating, setGating] = useState(false);
  const [reportedUnclear, setReportedUnclear] = useState(false);
  const [unclearError, setUnclearError] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // Don't mount a blank inspector underneath first-use consent. Once shown,
  // keep it mounted across retries, permission changes and mode switches.
  const [presentedStudy, setPresentedStudy] = useState<string | null>(null);
  const hideForPermission =
    sceneKind === "sentence_study" &&
    generationPermission?.allowed === false &&
    !explanation &&
    !error &&
    presentedStudy !== identity;
  useLayoutEffect(() => {
    if (!target || sceneKind !== "sentence_study") setPresentedStudy(null);
    else if (!hideForPermission) setPresentedStudy(identity);
  }, [identity, hideForPermission, sceneKind, target]);

  const stream = useRef<(() => void) | null>(null);
  const generating = useRef(false);
  const canGenerate = generationPermission?.canUse;
  const requestGeneration = generationPermission?.request;
  const generation = useRef(0);
  const gateBusy = useRef(false);
  const cancelExplanation = useCallback(() => {
    generation.current++;
    stream.current?.();
    stream.current = null;
    generating.current = false;
    setStreamText("");
    gateBusy.current = false;
    setGating(false);
    setLoading(false);
  }, []);
  useLayoutEffect(() => {
    cancelExplanation();
    gateBusy.current = false;
    setGating(false);
    setCompleted(null);
    setMode("default");
    setReportedUnclear(false);
    setUnclearError(false);
    setError(null);
    return cancelExplanation;
  }, [identity, cancelExplanation]);
  useLayoutEffect(() => {
    if (generationPermission?.allowed === false && generating.current)
      cancelExplanation();
  }, [generationPermission?.allowed, cancelExplanation]);
  const admit = useCallback(async () => {
    if (!target || gateBusy.current || !selectionIsCurrent()) return false;
    if (sceneKind === "review" && target.text.length > 1200) {
      setError(new Error("review_sentence_too_long"));
      return false;
    }
    const guard = authService.captureLocalAdmissionGuard();
    const epoch = generation.current;
    const current = () =>
      guard() && epoch === generation.current && selectionIsCurrent();
    gateBusy.current = true;
    setGating(true);
    setError(null);
    try {
      return (await gate.current()) && current();
    } catch (failure) {
      if (current()) setError(failure);
      return false;
    } finally {
      if (epoch === generation.current) {
        gateBusy.current = false;
        setGating(false);
      }
    }
  }, [sceneKind, selectionIsCurrent, target]);
  const reportStillUnclear = useCallback(async () => {
    const recordExposure = exposure.current;
    if (
      !target ||
      !reviewTargetKind ||
      !recordExposure ||
      reportedUnclear ||
      gateBusy.current ||
      currentIdentity.current !== identity
    )
      return false;
    const guard = authService.captureLocalAdmissionGuard();
    const epoch = generation.current;
    const current = () =>
      guard() &&
      epoch === generation.current &&
      currentIdentity.current === identity &&
      recordExposure === exposure.current;
    gateBusy.current = true;
    setGating(true);
    setError(null);
    setUnclearError(false);
    try {
      // This explicit statement is the evidence, not a request for generated help.
      // The exposure callback validates the exact selection and synchronously
      // enters the target owner's write boundary, blocking completion immediately.
      const admitted = await recordExposure(
        "still_unclear",
        disclosureEventId(JSON.stringify([identity, "still_unclear"])),
      );
      if (!current()) return false;
      if (!admitted) {
        setError(new Error("review_help_not_saved"));
        setUnclearError(true);
        return false;
      }
      setReportedUnclear(true);
      return true;
    } catch (failure) {
      if (current()) {
        setError(failure);
        setUnclearError(true);
      }
      return false;
    } finally {
      if (
        epoch === generation.current &&
        currentIdentity.current === identity
      ) {
        gateBusy.current = false;
        setGating(false);
      }
    }
  }, [identity, reportedUnclear, reviewTargetKind, target]);
  const requestMode = useCallback(
    async (requested: SentenceHelpMode) => {
      if (!supported || !target || gateBusy.current || !selectionIsCurrent())
        return false;
      cancelExplanation();
      const allowedAtStart = canGenerate?.() ?? true;
      const epoch = generation.current;
      const guard = authService.captureLocalAdmissionGuard();
      const selectionCurrent = () =>
        epoch === generation.current && selectionIsCurrent() && guard();
      setMode(requested);
      setLoading(true);
      setUnclearError(false);
      modeRequested.current?.(requested);
      if (!(await admit())) {
        if (selectionCurrent()) {
          setLoading(false);
          setError(
            (failure: unknown) => failure ?? new Error("review_help_not_ready"),
          );
        }
        return false;
      }
      if (!selectionCurrent()) return false;
      const recordExposure = exposure.current;
      const current = () =>
        selectionCurrent() && recordExposure === exposure.current;
      // In Review the reader owns whether this exact context applies to an
      // attempt. Sentence Study never records a Review disclosure.
      const kind = "full_meaning";
      const stage = SENTENCE_HELP_STAGES[requested];
      const payload: SentenceSimplifyInput = {
        sentence: target.text,
        // A separate cache identity from the legacy stage 1 vocabulary hints.
        simplify_type: requested === "default" ? "contextual" : "meaning",
        workflow: "review" as const,
        stage,
        learning_language: learningLanguage,
        content_language: contentLanguage,
        explanation_locale: explanationLocale,
        prev_sentence: previousSentence,
        next_sentence: nextSentence,
      };
      const saved = await openSavedTextResult({
        kind: "sentence-simplification",
        ...payload,
      }).catch(() => null);
      const restored = await saved?.readResponse().catch(() => null);
      if (!current()) return false;
      // Allocate once before streaming; terminal cache metadata retains this
      // identity so revealing the same response cannot create another event.
      const responseId = restored?.text.trim()
        ? restored.responseId
        : newLocalEvidenceId();
      const eventId = disclosureEventId(
        JSON.stringify([identity, kind, stage, responseId]),
      );
      if (restored?.text.trim()) {
        try {
          if (recordExposure && !(await recordExposure(kind, eventId))) {
            if (current()) {
              setError(new Error("review_help_not_saved"));
              setLoading(false);
            }
            return false;
          }
          if (!current()) return false;
          setCompleted({ mode: requested, text: restored.text });
          setLoading(false);
          return true;
        } catch (failure) {
          if (current()) {
            setError(failure);
            setLoading(false);
          }
          return false;
        }
      }
      const startStream = (cacheOnly: boolean): boolean => {
        generating.current = !cacheOnly;
        let text = "",
          failed = false;
        const fail = (failure: unknown) => {
          if (!current()) return;
          failed = true;
          generating.current = false;
          if (completed) setStreamText("");
          setError(failure);
          setLoading(false);
        };
        // Only an explicit Study action can ask, and only after both caches miss.
        // Continue this same admitted request without recording a second answer
        // or prompting again if the generation itself is denied.
        const resume = (approved: boolean) => {
          if (!current()) return;
          if (approved && canGenerate?.()) {
            startStream(false);
            return;
          }
          setLoading(false);
          if (!completed) onPermissionDismissed?.();
        };
        try {
          stream.current = releaseAfterExposure(
            (handlers) =>
              explanationClient.streamTurn(
                { ...payload, ...(cacheOnly && { cache_only: true }) },
                handlers,
              ),
            {
              onEvent(event) {
                if (!current()) return;
                if (event.type === "chunk" && !failed) {
                  text += event.content;
                  if (text.trim()) setStreamText(text);
                } else if (event.type === "error") {
                  if (
                    cacheOnly &&
                    sceneKind === "sentence_study" &&
                    event.code === "ai.consent.required" &&
                    requestGeneration
                  ) {
                    void requestGeneration().then(resume, fail);
                  } else fail(event);
                } else if (event.type === "done" && !failed) {
                  if (!text.trim()) {
                    fail(new Error("review_help_empty"));
                    return;
                  }
                  generating.current = false;
                  setCompleted({ mode: requested, text });
                  setLoading(false);
                  void saved?.save(text, responseId).catch(() => undefined);
                }
              },
              onTransportError: fail,
            },
            current,
            recordExposure ? () => recordExposure(kind, eventId) : undefined,
          );
        } catch (failure) {
          fail(failure);
          return false;
        }
        return true;
      };
      return startStream(!allowedAtStart || canGenerate?.() === false);
    },
    [
      admit,
      cancelExplanation,
      canGenerate,
      requestGeneration,
      onPermissionDismissed,
      sceneKind,
      completed,
      target,
      identity,
      selectionIsCurrent,
      learningLanguage,
      contentLanguage,
      supported,
      explanationLocale,
      explanationClient,
      previousSentence,
      nextSentence,
    ],
  );
  const stage = SENTENCE_HELP_STAGES[displayMode];
  const context = useMemo(
    () =>
      target && target.text.trim().length >= 2 && target.text.length <= 1200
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
              kind: sceneKind,
              // The exact target lives separately. The scene requires at least
              // one bounded snippet, including in a single-sentence source.
              snippets: [previousSentence, target.text, nextSentence]
                .filter((value): value is string => value !== undefined)
                .map((text) => ({ text: text.trim().slice(0, 600) })),
            },
          }
        : null,
    [target, stage, sceneKind, previousSentence, nextSentence],
  );
  const conversationClient = useMemo(
    () =>
      supported && context && followUpClient
        ? {
            streamTurn(
              turn: FollowUpTurn,
              handlers: ContextualLookupStreamHandlers,
            ) {
              const guard = authService.captureLocalAdmissionGuard();
              const recordExposure = exposure.current;
              // A retry starts an actual new provider response, even when the
              // conversation reuses the assistant message slot or question.
              const eventId = disclosureEventId(
                JSON.stringify([identity, "follow_up", newLocalEvidenceId()]),
              );
              const current = () =>
                selectionIsCurrent() &&
                recordExposure === exposure.current &&
                guard();
              return releaseAfterExposure(
                (guarded) =>
                  followUpClient.streamTurn(
                    {
                      context,
                      learning_language: learningLanguage,
                      content_language: contentLanguage,
                      explanation_locale: explanationLocale,
                      dictionary_source_ids: [],
                      initial_explanation: explanationRef.current.slice(
                        0,
                        3000,
                      ),
                      ...turn,
                    },
                    guarded,
                  ),
                handlers,
                current,
                recordExposure
                  ? () => recordExposure("follow_up", eventId)
                  : undefined,
              );
            },
          }
        : undefined,
    [
      context,
      identity,
      selectionIsCurrent,
      followUpClient,
      learningLanguage,
      contentLanguage,
      supported,
      explanationLocale,
    ],
  );
  const conversation = useFollowUpConversation({
    session: conversationClient ? { key: identity, sceneKind } : null,
    ready: !loading,
    streamClient: conversationClient,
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
    async (requested: SentenceHelpMode) => {
      if (gateBusy.current) return false;
      conversation.actions.cancel();
      return requestMode(requested);
    },
    [conversation.actions, requestMode],
  );
  const startDefaultExplanation = useEffectEvent(() => {
    if (target) void reveal("default");
  });
  useEffect(() => {
    startDefaultExplanation();
  }, [identity]);
  const cancel = useCallback(() => {
    cancelExplanation();
    conversation.actions.cancel();
  }, [cancelExplanation, conversation.actions]);
  return {
    sessionKey: identity,
    sceneKind,
    hideForPermission,
    mode,
    displayMode,
    explanation,
    streamed: Boolean(streamText),
    loading,
    gating,
    error,
    reportedUnclear,
    unclearError,
    showStillUnclear: Boolean(reviewTargetKind),
    canReportStillUnclear: Boolean(
      reviewTargetKind &&
      onHelpExposure &&
      !reportedUnclear &&
      !loading &&
      !gating &&
      (!followUpClient || conversation.data.canSubmit),
    ),
    followUpEnabled: Boolean(conversationClient),
    reportStillUnclear,
    requestMode: reveal,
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
