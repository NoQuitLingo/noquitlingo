import {
  useState,
  useEffect,
  useRef,
  useCallback,
  useMemo,
  type SetStateAction,
} from "react";
import {
  apiPost,
  apiGet,
  vocabularyApi,
  authService,
  canonicalGeneratedImagePath,
  runWithRequestDeadline,
  isUsageErrorCode,
} from "@lumoralingo/api";
import { reportSharedActionFailure } from "../utils/actionFailureFeedback";
import { openSavedTextResult } from "../localData/features/savedResults";
import {
  normalizeSourceIds,
  type InspectorData,
  type InspectorSourceData,
  type DictionaryLookupClient,
} from "../utils/dictionaryLookupModel";
import {
  createDictionaryReader,
  observeDictionaryLookup,
  type DictionaryReader,
} from "../utils/dictionaryLookupReader";
export type {
  InspectorData,
  InspectorSourceData,
  DictionarySourceListResult,
  DictionaryMultiLookupResult,
  DictionaryLookupClient,
} from "../utils/dictionaryLookupModel";
import {
  DEFAULT_EXPLANATION_LOCALE,
  normalizeExplanationLocale,
  type ExplanationLocale,
} from "../language/explanationLanguage";
import {
  DEFAULT_LEARNING_LANGUAGE,
  normalizeLearningLanguage,
} from "../language/learningLanguage";
import {
  freezeContextualLookupSession,
  readingMasteryTarget,
  useContextualLookupConversation,
  type ContextualLookupSession,
  type ContextualLookupStreamClient,
  type ContextualLookupTelemetryEvent,
  type OpenLookupInput,
} from "../contextualLookup";

export interface ExtraContext {
  prevSentence: string | null;
  nextSentence: string | null;
}

export interface LookupSourceMeta {
  sourceType?: string;
  sourceId?: string | null;
  sourceTitle?: string | null;
  chapterTitle?: string | null;
  sentenceIndex?: number | null;
}

export interface LookupOrigin {
  sourceTerm: string;
  relation?: string;
  /** UI-only provenance. Never included in remote explanation payloads. */
  dictionarySourceId?: string;
}

export interface LookupLoggedPayload {
  id?: number;
  lookupWord: string;
  selectedText: string;
  contextSentence: string;
  sourceType: string;
  sourceId?: string | null;
  sourceTitle?: string | null;
  chapterTitle?: string | null;
  sentenceIndex?: number | null;
}

interface DictionaryLookupRequest {
  lookupWord: string;
  dictionaryQuery: string;
  keyWord?: string;
  dictionaryKeyWord?: string;
  preferredSourceId?: string;
  contentRevision?: string;
}

const toExplainLookupOrigin = (origin?: LookupOrigin | null) => {
  const sourceTerm = origin?.sourceTerm?.trim();
  if (!sourceTerm) return undefined;
  const relation = origin?.relation?.trim();
  return {
    source_term: sourceTerm,
    ...(relation ? { relation } : {}),
  };
};

const normalizeLookupInput = (value: string): string =>
  value.toLowerCase().trim().replace(/\s+/g, " ");

const inferLookupSceneKind = (
  sourceType?: string,
): ContextualLookupSession["context"]["scene"]["kind"] => {
  const normalized = sourceType?.trim().toLowerCase() || "";
  if (normalized.includes("sentence_study")) return "sentence_study";
  if (normalized.includes("podcast")) return "podcast";
  if (normalized.includes("audiobook")) return "audiobook";
  if (normalized.includes("review")) return "review";
  if (normalized.includes("pdf")) return "pdf";
  if (normalized.includes("comic")) return "comic";
  return "reading";
};

const createDefaultLookupSessionId = (): string => {
  const cryptoRef = globalThis.crypto as
    { randomUUID?: () => string } | undefined;
  if (cryptoRef?.randomUUID) return cryptoRef.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
};

export type LookupInspectorSection =
  "dictionary" | "usages" | "history" | "conversation";

export interface LookupObservationContext {
  inspectorSessionId: string;
  sceneKind: ContextualLookupSession["context"]["scene"]["kind"];
  term: string;
  sourceType?: string;
  resourceId?: string;
}

interface LookupObservationBase extends LookupObservationContext {
  sequence: number;
  observedAt: string;
}

export type LookupObservationDetail =
  | { type: "pronunciation_requested" }
  | { type: "section_viewed"; section: LookupInspectorSection }
  | { type: "related_term_selected"; selectedTerm: string; relation?: string }
  | { type: "explanation_style_selected"; style: string }
  | { type: "visualization_requested" }
  | { type: "visualization_completed" }
  | { type: "visualization_failed"; errorCode: "request_failed" }
  | {
      type: "follow_up_submitted";
      turnIndex: number;
      isRetry: boolean;
    }
  | {
      type: "follow_up_completed";
      turnIndex: number;
      isRetry: boolean;
      durationMs: number;
      responseChars: number;
    }
  | {
      type: "follow_up_failed";
      turnIndex: number;
      isRetry: boolean;
      durationMs: number;
      errorCode: string;
    }
  | { type: "vocabulary_mastery_changed"; mastered: boolean }
  | { type: "vocabulary_review_enrolled" };

export type LookupObservation = LookupObservationBase & LookupObservationDetail;

export type ExplanationStyle = "default" | "simple" | "deep";

export interface UseWordExplainerOptions {
  learningLanguage?: string;
  explanationLocale?: ExplanationLocale;
  onLookupLogged?: (payload: LookupLoggedPayload) => void;
  onLookupObservation?: (observation: LookupObservation) => void;
  onActionFailure?: (
    error: unknown,
    operation: "explanation" | "image",
  ) => void;
  createLookupSessionId?: () => string;
  /** AI is independent of dictionary reads, including remote dictionaries. */
  aiPermission?: { allowed: boolean; canUse: () => boolean };
  streamExplanation?: WordExplanationStreamer;
  prefetchExplanation?: WordExplanationPrefetcher;
  deferDictionaryLookup?: boolean;
  dictionaryLookupDelayMs?: number;
  logLookups?: boolean;
  /** Revision of the reading material that supplied this lookup. */
  contentRevision?: string;
  dictionarySourceIds?: string[];
  /** Explicit caller restriction only; native dictionary availability never sets it. */
  lookupPolicy?: "local-only" | "selected-online";
  getDictionarySourceIds?: () => string[] | null | undefined;
  dictionaryLookupClient?: DictionaryLookupClient;
  dictionaryReader?: DictionaryReader;
  contextualLookupStreamClient?: ContextualLookupStreamClient;
  contextualLookupMaxTurns?: number;
  onContextualLookupTelemetry?: (event: ContextualLookupTelemetryEvent) => void;
}

export interface ExplainWordPayload {
  text: string;
  sentence: string;
  prev_sentence?: string | null;
  next_sentence?: string | null;
  lookup_origin?: {
    source_term: string;
    relation?: string;
  };
  style: ExplanationStyle;
  learning_language: string;
  explanation_locale: ExplanationLocale;
}

export interface WordExplanationStreamHandlers {
  /** The generation owner assigns this once; never infer it from chunks/style. */
  responseId?: string;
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

const platformStreamRequired: WordExplanationStreamer = (
  _payload,
  handlers,
) => {
  // Network transport is a platform seam. Raw shared-hook consumers degrade
  // to dictionary-only behavior instead of assuming a browser fetch runtime.
  handlers.onDone();
};

const platformPrefetchRequired: WordExplanationPrefetcher = () => undefined;

const getExplanationRequestKey = (payload: ExplainWordPayload) =>
  JSON.stringify([
    payload.text,
    payload.sentence,
    payload.prev_sentence || "",
    payload.next_sentence || "",
    payload.lookup_origin?.source_term || "",
    payload.lookup_origin?.relation || "",
    payload.style,
    payload.learning_language,
    payload.explanation_locale,
  ]);

const WEB_SETTINGS_STORAGE_KEY = "user_settings";
const ZUSTAND_SETTINGS_STORAGE_KEY = "lumoralingo-settings";

const getPersistedDictionarySourceIds = (): string[] | undefined => {
  if (typeof window === "undefined") {
    return undefined;
  }

  try {
    const webSettings = window.localStorage.getItem(WEB_SETTINGS_STORAGE_KEY);
    if (webSettings) {
      const parsed = JSON.parse(webSettings);
      if (
        Array.isArray(parsed?.enabledDictionarySourceIds) &&
        (parsed.enabledDictionarySourceSelectionExplicit === true ||
          parsed.enabledDictionarySourceIds.length > 0)
      ) {
        return normalizeSourceIds(parsed.enabledDictionarySourceIds);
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
      if (
        Array.isArray(parsed?.state?.enabledDictionarySourceIds) &&
        (parsed.state.enabledDictionarySourceSelectionExplicit === true ||
          parsed.state.enabledDictionarySourceIds.length > 0)
      )
        return normalizeSourceIds(parsed.state.enabledDictionarySourceIds);
    }
  } catch {
    // Ignore malformed settings and let the backend choose ready sources.
  }

  return undefined;
};

/**
 * useWordExplainer - Shared hook for word/phrase explanation functionality
 */
export function useWordExplainer(options: UseWordExplainerOptions = {}) {
  const {
    learningLanguage: requestedLearningLanguage = DEFAULT_LEARNING_LANGUAGE,
    explanationLocale: requestedExplanationLocale = DEFAULT_EXPLANATION_LOCALE,
    onLookupLogged,
    onLookupObservation,
    createLookupSessionId = createDefaultLookupSessionId,
    aiPermission,
    streamExplanation = platformStreamRequired,
    prefetchExplanation = platformPrefetchRequired,
    deferDictionaryLookup = false,
    dictionaryLookupDelayMs = 350,
    logLookups = true,
    lookupPolicy = "selected-online",
    dictionarySourceIds,
    getDictionarySourceIds,
    dictionaryLookupClient,
    dictionaryReader,
    contextualLookupStreamClient,
    contextualLookupMaxTurns,
    onContextualLookupTelemetry,
  } = options;
  const onActionFailure = useRef(options.onActionFailure);
  useEffect(() => {
    onActionFailure.current = options.onActionFailure;
  }, [options.onActionFailure]);
  const automaticNetworkAllowed = lookupPolicy !== "local-only";
  const aiEnabled = automaticNetworkAllowed && (aiPermission?.allowed ?? true);
  const checkPermission = aiPermission?.canUse;
  const canUseAi = useCallback(
    () => aiEnabled && (checkPermission?.() ?? true),
    [aiEnabled, checkPermission],
  );
  const learningLanguage = normalizeLearningLanguage(requestedLearningLanguage);
  const explanationLocale = normalizeExplanationLocale(
    requestedExplanationLocale,
  );
  const dictionaryReadPort = useMemo(
    () =>
      dictionaryReader ??
      createDictionaryReader(
        dictionaryLookupClient ?? {
          listSources: () => apiGet("/api/dictionary/sources"),
          lookupSources: (word, sourceIds) =>
            apiGet(
              `/api/dictionary/sources/lookup/${encodeURIComponent(word)}${sourceIds?.length ? "?" + sourceIds.map((id) => "source_id=" + encodeURIComponent(id)).join("&") : ""}`,
            ),
        },
      ),
    [dictionaryLookupClient, dictionaryReader],
  );
  const dictionaryOwnerRef = useRef<ReturnType<
    typeof observeDictionaryLookup
  > | null>(null);
  const closeInspectorRef = useRef<() => void>(() => undefined);
  const retryDictionary = useCallback(
    () => dictionaryOwnerRef.current?.retry(),
    [],
  );
  // State
  const [selectedWord, setSelectedWord] = useState<string | null>(null);
  const [lookupRequest, setLookupRequest] =
    useState<DictionaryLookupRequest | null>(null);
  const [isPhrase, setIsPhrase] = useState(false);
  const [inspectorData, setInspectorData] = useState<InspectorData | null>(
    null,
  );
  const [isInspecting, setIsInspecting] = useState(false);
  const [isLookupLogging, setIsLookupLogging] = useState(false);
  const [currentSentenceContext, setCurrentSentenceContext] = useState("");
  const [lookupSource, setLookupSource] = useState<LookupSourceMeta>({
    sourceType: "sentence_study",
    sourceId: null,
  });
  const [lookupOrigin, setLookupOrigin] = useState<LookupOrigin | null>(null);
  const [frozenLookup, setFrozenLookup] = useState<{
    session: ContextualLookupSession;
    contentRevision?: string;
  } | null>(null);
  const contextualLookupSession = frozenLookup?.session ?? null;
  const [lookupObservationContext, setLookupObservationContext] =
    useState<LookupObservationContext | null>(null);
  const [activeInspectorSection, setActiveInspectorSection] =
    useState<LookupInspectorSection>("dictionary");
  const lookupObservationContextRef = useRef<LookupObservationContext | null>(
    null,
  );
  const lookupObservationSequencesRef = useRef(new Map<string, number>());

  const emitLookupObservationForContext = useCallback(
    (
      context: LookupObservationContext | null,
      detail: LookupObservationDetail,
    ) => {
      if (!context || !automaticNetworkAllowed) return;
      const sequence =
        (lookupObservationSequencesRef.current.get(
          context.inspectorSessionId,
        ) || 0) + 1;
      lookupObservationSequencesRef.current.set(
        context.inspectorSessionId,
        sequence,
      );
      const observation = {
        ...context,
        ...detail,
        sequence,
        observedAt: new Date().toISOString(),
      } as LookupObservation;
      try {
        onLookupObservation?.(observation);
      } catch (observationError) {
        reportSharedActionFailure(observationError, {
          operation: "dictionary.lookup.observation",
          severity: "warning",
        });
      }
    },
    [onLookupObservation, automaticNetworkAllowed],
  );

  const emitLookupObservation = useCallback(
    (detail: LookupObservationDetail) => {
      emitLookupObservationForContext(
        lookupObservationContextRef.current,
        detail,
      );
    },
    [emitLookupObservationForContext],
  );

  const handleContextualLookupTelemetry = useCallback(
    (event: ContextualLookupTelemetryEvent) => {
      if (!automaticNetworkAllowed) return;
      try {
        onContextualLookupTelemetry?.(event);
      } catch (telemetryError) {
        reportSharedActionFailure(telemetryError, {
          operation: "dictionary.contextual_lookup.telemetry",
          severity: "warning",
        });
      }

      if (event.name === "contextual_lookup_follow_up_submit") {
        emitLookupObservation({
          type: "follow_up_submitted",
          turnIndex: event.turnIndex,
          isRetry: event.isRetry,
        });
      } else if (event.name === "contextual_lookup_follow_up_completed") {
        emitLookupObservation({
          type: "follow_up_completed",
          turnIndex: event.turnIndex,
          isRetry: event.isRetry,
          durationMs: event.durationMs,
          responseChars: event.responseChars,
        });
      } else {
        emitLookupObservation({
          type: "follow_up_failed",
          turnIndex: event.turnIndex,
          isRetry: event.isRetry,
          durationMs: event.durationMs,
          errorCode: event.errorCode,
        });
      }
    },
    [
      emitLookupObservation,
      onContextualLookupTelemetry,
      automaticNetworkAllowed,
    ],
  );

  // Extra context for enhanced explanations
  const [extraContext, setExtraContext] = useState<ExtraContext>({
    prevSentence: null,
    nextSentence: null,
  });
  const extraContextRef = useRef<ExtraContext>(extraContext);

  // Streaming explanation state
  const [contextExplanation, setContextExplanation] = useState("");
  const [explanationResponseId, setExplanationResponseId] = useState<
    string | null
  >(null);
  const [isExplaining, setIsExplaining] = useState(false);
  const [explainStyle, setExplainStyle] = useState<ExplanationStyle>("default");
  const [generatedImage, setGeneratedImage] = useState<{
    path: string;
    isCurrent: () => boolean;
  } | null>(null);
  const [isGeneratingImage, setIsGeneratingImage] = useState(false);
  const [imagePrompt, setImagePrompt] = useState<string | null>(null);
  const imageInspectorRef = useRef<{
    context: LookupObservationContext;
    isCurrent: () => boolean;
  } | null>(null);
  const imageAttemptRef = useRef<AbortController | null>(null);
  const retireGeneratedImage = useCallback(() => {
    imageInspectorRef.current = null;
    const attempt = imageAttemptRef.current;
    imageAttemptRef.current = null;
    attempt?.abort();
  }, []);

  useEffect(() => {
    const unsubscribe = authService.subscribeAccessToken(() => {
      if (imageInspectorRef.current && !imageInspectorRef.current.isCurrent()) {
        retireGeneratedImage();
        setGeneratedImage(null);
        setIsGeneratingImage(false);
      }
    });
    return () => {
      unsubscribe();
      retireGeneratedImage();
    };
  }, [dictionaryReadPort, retireGeneratedImage]);

  // Request ID ref for cancelling stale streaming requests
  const explainRequestIdRef = useRef(0);
  const explanationCleanupRef = useRef<WordExplanationCleanup | null>(null);
  const activeExplanationKeyRef = useRef<string | null>(null);
  const dictionaryLookupTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const prefetchInFlightRef = useRef<Map<string, Promise<void>>>(new Map());
  const prefetchOwnerRef = useRef({ denied: false });
  const dictionarySourceIdsKey = JSON.stringify(dictionarySourceIds ?? null);
  const contextualLookupDictionarySourceIds = useMemo(
    () =>
      (inspectorData?.sources || [])
        .filter(
          (source) =>
            source.found &&
            source.sourceId &&
            source.source?.origin !== "device",
        )
        .map((source) => source.sourceId),
    [inspectorData?.sources],
  );
  const conversation = useContextualLookupConversation({
    session: aiEnabled ? contextualLookupSession : null,
    streamClient: aiEnabled ? contextualLookupStreamClient : undefined,
    initialExplanation: contextExplanation,
    initialExplanationSettled: !isExplaining,
    dictionarySourceIds: contextualLookupDictionarySourceIds,
    maxTurns: contextualLookupMaxTurns,
    learningLanguage,
    explanationLocale,
    onTelemetry: handleContextualLookupTelemetry,
  });
  const resetConversation = conversation.actions.reset;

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

  // Dictionary refresh is read-only. It must not restart lookup logging or AI.
  useEffect(() => {
    const word = dictionaryReadPort.preservesCase
      ? lookupRequest?.dictionaryQuery
      : lookupRequest?.lookupWord;
    if (!word) {
      setInspectorData(null);
      if (!dictionaryLookupTimerRef.current) setIsInspecting(false);
      return;
    }
    setInspectorData(null);
    setIsInspecting(true);
    const fromGetter = getDictionarySourceIds?.();
    const configured =
      dictionarySourceIds !== undefined
        ? normalizeSourceIds(dictionarySourceIds)
        : Array.isArray(fromGetter)
          ? normalizeSourceIds(fromGetter)
          : getPersistedDictionarySourceIds();
    const owner = observeDictionaryLookup({
      reader: dictionaryReadPort,
      explanationLocale,
      word,
      keyWord: dictionaryReadPort.preservesCase
        ? lookupRequest?.dictionaryKeyWord
        : lookupRequest?.keyWord,
      sourceIds: lookupPolicy === "local-only" ? [] : configured,
      preferredSourceId: lookupRequest?.preferredSourceId,
      onChange: ({ data, pending }) => {
        setInspectorData(
          data
            ? {
                ...data,
                ...(lookupPolicy === "local-only" ? { lookupPolicy } : {}),
                ...(lookupRequest?.preferredSourceId
                  ? { preferredSourceId: lookupRequest.preferredSourceId }
                  : {}),
              }
            : null,
        );
        setIsInspecting(pending && !data?.sources.length);
      },
      onScopeRetired: () => closeInspectorRef.current(),
    });
    dictionaryOwnerRef.current = owner;
    return () => {
      owner.dispose();
      if (dictionaryOwnerRef.current === owner)
        dictionaryOwnerRef.current = null;
    };
    // The scalar key represents source-array content; getter values are sampled
    // for this lookup, not on every explanation-stream render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    lookupRequest,
    dictionarySourceIdsKey,
    dictionaryReadPort,
    explanationLocale,
    getDictionarySourceIds,
    lookupPolicy,
  ]);

  useEffect(() => {
    const lookupWord = lookupRequest?.lookupWord;
    if (!lookupWord || !automaticNetworkAllowed) {
      setIsLookupLogging(false);
      return;
    }
    // Definitions can render immediately, but history must wait for this write.
    setIsLookupLogging(Boolean(logLookups && selectedWord));
    let cancelled = false;
    const admissionCurrent = authService.captureLocalAdmissionGuard();
    const inspector = lookupObservationContextRef.current;
    const selectedText = selectedWord || lookupWord;
    const log = async () => {
      let logRes: { id?: number } | null = null;
      if (logLookups && selectedWord) {
        try {
          const saved = await runWithRequestDeadline(
            () =>
              vocabularyApi.logLookup({
                word: selectedWord,
                context_sentence: currentSentenceContext,
                source_type: lookupSource.sourceType || "sentence_study",
                source_id: lookupSource.sourceId || undefined,
                content_revision: lookupRequest.contentRevision,
                ...(lookupSource.sourceTitle
                  ? { source_title: lookupSource.sourceTitle }
                  : {}),
                ...(lookupSource.chapterTitle
                  ? { chapter_title: lookupSource.chapterTitle }
                  : {}),
                ...(lookupSource.sentenceIndex != null
                  ? { sentence_index: lookupSource.sentenceIndex }
                  : {}),
              }),
            15_000,
          );
          logRes = "id" in saved ? { id: saved.id } : null;
        } catch (error) {
          reportSharedActionFailure(error, {
            operation: "dictionary.lookup.history.save",
            severity: "warning",
          });
        }
      }
      if (
        !cancelled &&
        admissionCurrent() &&
        lookupObservationContextRef.current === inspector
      ) {
        setIsLookupLogging(false);
        onLookupLogged?.({
          id: typeof logRes?.id === "number" ? logRes.id : undefined,
          lookupWord,
          selectedText,
          contextSentence: currentSentenceContext,
          sourceType: lookupSource.sourceType || "sentence_study",
          sourceId: lookupSource.sourceId || null,
          sourceTitle: lookupSource.sourceTitle || null,
          chapterTitle: lookupSource.chapterTitle || null,
          sentenceIndex: lookupSource.sentenceIndex ?? null,
        });
      }
    };
    void log();
    return () => {
      cancelled = true;
    };
    // Capture context and the callback for this user lookup. Background dictionary
    // validation, source settings and streamed explanation renders are not lookups.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lookupRequest, lookupSource, logLookups, automaticNetworkAllowed]);

  const cancelActiveExplanation = useCallback(() => {
    // Even a terminal stream may already have cleared its cleanup callback.
    // Retire its handlers before another lookup/close can reuse the surface.
    explainRequestIdRef.current++;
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
    (request: DictionaryLookupRequest) => {
      clearPendingDictionaryLookup();

      if (!deferDictionaryLookup) {
        setLookupRequest(request);
        return;
      }

      setIsInspecting(true);
      dictionaryLookupTimerRef.current = setTimeout(() => {
        dictionaryLookupTimerRef.current = null;
        setLookupRequest(request);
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
      if (!canUseAi()) return;
      cancelActiveExplanation();

      const requestKey = getExplanationRequestKey(payload);
      const currentRequestId = ++explainRequestIdRef.current;
      const responseId = JSON.stringify([
        lookupObservationContextRef.current?.inspectorSessionId ??
          createDefaultLookupSessionId(),
        currentRequestId,
      ]);
      let cancelled = false;
      let cleanupStream: WordExplanationCleanup | undefined;
      const runtimeCurrent = authService.captureRuntimeGuard();

      activeExplanationKeyRef.current = requestKey;
      setContextExplanation("");
      setExplanationResponseId(responseId);
      imageAttemptRef.current?.abort();
      imageAttemptRef.current = null;
      setIsGeneratingImage(false);
      setGeneratedImage(null);
      setImagePrompt(null);
      setIsExplaining(true);

      const cleanup = () => {
        cancelled = true;
        cleanupStream?.();
      };
      explanationCleanupRef.current = cleanup;

      const isCurrent = () =>
        !cancelled &&
        runtimeCurrent() &&
        canUseAi() &&
        explainRequestIdRef.current === currentRequestId;

      const clearCurrentCleanup = () => {
        if (explanationCleanupRef.current === cleanup) {
          explanationCleanupRef.current = null;
        }
      };

      let hasReportedStreamFailure = false;
      let failureShown = false;
      const showExplanationFailure = (error?: unknown) => {
        if (isCurrent()) {
          if (!failureShown) onActionFailure.current?.(error, "explanation");
          failureShown = true;
          setIsExplaining(false);
        }
        clearCurrentCleanup();
      };

      const startStream = async () => {
        try {
          const saved = await openSavedTextResult({
            kind: "word-explanation",
            ...payload,
          }).catch(() => null);
          const restored = await saved?.readResponse().catch(() => null);
          if (!isCurrent()) return;
          if (restored) {
            setExplanationResponseId(restored.responseId);
            setContextExplanation(restored.text);
            setIsExplaining(false);
            clearCurrentCleanup();
            return;
          }
          let completedText = "";
          const maybeCleanup = await streamExplanation(payload, {
            responseId,
            isCurrent,
            onChunk: (text) => {
              if (isCurrent()) {
                completedText += text;
                setContextExplanation(completedText);
              }
            },
            onImagePrompt: (prompt) => {
              if (isCurrent()) setImagePrompt(prompt);
            },
            onDone: () => {
              if (isCurrent()) {
                setIsExplaining(false);
                if (!hasReportedStreamFailure && completedText)
                  void saved
                    ?.save(completedText, responseId)
                    .catch(() => undefined);
              }
              clearCurrentCleanup();
            },
            onError: (error) => {
              hasReportedStreamFailure = true;
              reportSharedActionFailure(error, {
                operation: "dictionary.explanation.stream",
              });
              if (
                isCurrent() &&
                isUsageErrorCode((error as { code?: unknown })?.code)
              )
                prefetchOwnerRef.current.denied = true;
              showExplanationFailure(error);
            },
          });

          if (typeof maybeCleanup === "function") {
            if (cancelled) {
              maybeCleanup();
            } else {
              cleanupStream = maybeCleanup;
            }
          }
        } catch (error) {
          if (!hasReportedStreamFailure) {
            reportSharedActionFailure(error, {
              operation: "dictionary.explanation.stream",
            });
          }
          if (
            isCurrent() &&
            isUsageErrorCode((error as { code?: unknown })?.code)
          )
            prefetchOwnerRef.current.denied = true;
          showExplanationFailure(error);
        }
      };

      void startStream();

      return cleanup;
    },
    [cancelActiveExplanation, canUseAi, streamExplanation],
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
    if (!aiEnabled) {
      cancelActiveExplanation();
      setContextExplanation("");
      setExplanationResponseId(null);
      setIsExplaining(false);
      return;
    }
    if (!selectedWord || !currentSentenceContext) return;

    const payload: ExplainWordPayload = {
      text: selectedWord,
      sentence: currentSentenceContext,
      prev_sentence: extraContext.prevSentence,
      next_sentence: extraContext.nextSentence,
      style: explainStyle,
      learning_language: learningLanguage,
      explanation_locale: explanationLocale,
      lookup_origin: toExplainLookupOrigin(lookupOrigin),
    };

    if (activeExplanationKeyRef.current === getExplanationRequestKey(payload)) {
      return;
    }

    return startContextExplanation(payload);
  }, [
    selectedWord,
    currentSentenceContext,
    explainStyle,
    learningLanguage,
    explanationLocale,
    extraContext,
    lookupOrigin,
    startContextExplanation,
    aiEnabled,
    cancelActiveExplanation,
  ]);

  // Canonical object-based lookup entry point. The contextual session is
  // captured synchronously so later playback, scrolling, or focus changes do
  // not alter the conversation's grounding.
  const openLookup = useCallback(
    (input: OpenLookupInput) => {
      if (!input.text) return;
      const cleanWord = normalizeLookupInput(input.text);
      const dictionaryQuery = input.text.trim().replace(/\s+/g, " ");
      if (!dictionaryQuery) return;
      prefetchOwnerRef.current = { denied: false };
      const origin = input.lookupOrigin as LookupOrigin | undefined;
      if (origin?.sourceTerm?.trim()) {
        emitLookupObservation({
          type: "related_term_selected",
          selectedTerm: cleanWord,
          relation: origin.relation?.trim() || undefined,
        });
      }

      retireGeneratedImage();
      cancelActiveExplanation();
      resetConversation();
      let frozenSession: ContextualLookupSession | null = null;
      try {
        frozenSession = freezeContextualLookupSession({
          ...input,
          text: cleanWord,
        });
      } catch {
        // Context collection is best-effort and must never block dictionary
        // lookup or the existing initial explanation.
      }
      setFrozenLookup(
        frozenSession
          ? { session: frozenSession, contentRevision: options.contentRevision }
          : null,
      );

      const sentence = input.sentence || "";
      const sourceMeta = input.source;
      const hasMultipleWords = cleanWord.includes(" ");
      const observationContext: LookupObservationContext = {
        inspectorSessionId: createLookupSessionId(),
        sceneKind:
          frozenSession?.context.scene.kind ||
          input.sceneKind ||
          inferLookupSceneKind(input.source?.sourceType),
        term: cleanWord,
        sourceType: sourceMeta?.sourceType?.trim() || undefined,
        resourceId:
          sourceMeta?.resourceId?.trim() ||
          sourceMeta?.sourceId?.trim() ||
          undefined,
      };
      lookupObservationContextRef.current = observationContext;
      const runtimeCurrent = authService.captureRuntimeGuard();
      const scope = dictionaryReadPort.getScope?.();
      const imageInspector = {
        context: observationContext,
        isCurrent: (): boolean =>
          imageInspectorRef.current === imageInspector &&
          runtimeCurrent() &&
          (!dictionaryReadPort.getScope ||
            (Boolean(scope) && dictionaryReadPort.getScope() === scope)),
      };
      // The reader's synchronous scope subscription below retires this identity
      // even on A -> B -> A. Scope equality alone is not admission.
      imageInspectorRef.current = imageInspector;
      if (lookupObservationSequencesRef.current.size >= 32) {
        const oldestSessionId = lookupObservationSequencesRef.current
          .keys()
          .next().value;
        if (oldestSessionId) {
          lookupObservationSequencesRef.current.delete(oldestSessionId);
        }
      }
      lookupObservationSequencesRef.current.set(
        observationContext.inspectorSessionId,
        0,
      );
      setLookupObservationContext(observationContext);
      setActiveInspectorSection("dictionary");

      setIsPhrase(hasMultipleWords);
      setInspectorData({
        word: dictionaryQuery,
        sources: [],
        found: false,
        lookupPolicy,
      });
      setIsInspecting(false);
      clearPendingDictionaryLookup();
      setLookupRequest(null);
      setCurrentSentenceContext(sentence);
      setContextExplanation("");
      setExplanationResponseId(null);
      setIsExplaining(false);
      setGeneratedImage(null);
      setIsGeneratingImage(false);
      setImagePrompt(null);
      setExplainStyle("default");
      setLookupSource({
        sourceType: sourceMeta?.sourceType || "sentence_study",
        sourceId: sourceMeta?.resourceId || sourceMeta?.sourceId || null,
        sourceTitle: sourceMeta?.sourceTitle || null,
        chapterTitle: sourceMeta?.chapterTitle || null,
        sentenceIndex: input.location?.sentenceIndex ?? null,
      });
      setLookupOrigin(origin || null);
      setSelectedWord(cleanWord);

      if (sentence && aiEnabled) {
        const explanationContext = extraContextRef.current;
        startContextExplanation({
          text: cleanWord,
          sentence,
          prev_sentence: explanationContext.prevSentence,
          next_sentence: explanationContext.nextSentence,
          lookup_origin: toExplainLookupOrigin(origin),
          style: "default",
          learning_language: learningLanguage,
          explanation_locale: explanationLocale,
        });
      }

      const normalizedKeyWord = input.keyWord?.trim()
        ? normalizeLookupInput(input.keyWord)
        : undefined;
      scheduleDictionaryLookup({
        lookupWord: cleanWord,
        dictionaryQuery,
        dictionaryKeyWord: input.keyWord?.trim().replace(/\s+/g, " "),
        preferredSourceId: origin?.dictionarySourceId,
        contentRevision: options.contentRevision,
        keyWord:
          normalizedKeyWord && normalizedKeyWord !== cleanWord
            ? normalizedKeyWord
            : undefined,
      });
    },
    [
      cancelActiveExplanation,
      clearPendingDictionaryLookup,
      createLookupSessionId,
      dictionaryReadPort,
      emitLookupObservation,
      explanationLocale,
      learningLanguage,
      options.contentRevision,
      resetConversation,
      retireGeneratedImage,
      scheduleDictionaryLookup,
      startContextExplanation,
      aiEnabled,
      lookupPolicy,
    ],
  );

  // Backward-compatible positional facade. Context-aware call sites migrate to
  // openLookup so they can provide explicit scene, resource, and locator data.
  const handleWordClick = useCallback(
    (
      word: string,
      sentence: string,
      keyWord?: string,
      sourceMeta?: LookupSourceMeta,
      origin?: LookupOrigin,
    ) => {
      openLookup({
        text: word,
        sentence,
        keyWord,
        source: sourceMeta
          ? {
              sourceType: sourceMeta.sourceType,
              sourceId: sourceMeta.sourceId,
              resourceId: sourceMeta.sourceId,
              sourceTitle: sourceMeta.sourceTitle,
              chapterTitle: sourceMeta.chapterTitle,
            }
          : undefined,
        location:
          sourceMeta?.sentenceIndex !== undefined &&
          sourceMeta.sentenceIndex !== null
            ? { sentenceIndex: sourceMeta.sentenceIndex }
            : undefined,
        lookupOrigin: origin,
      });
    },
    [openLookup],
  );

  // Close inspector
  const closeInspector = useCallback(() => {
    prefetchOwnerRef.current = { denied: false };
    retireGeneratedImage();
    cancelActiveExplanation();
    resetConversation();
    clearPendingDictionaryLookup();
    setFrozenLookup(null);
    lookupObservationContextRef.current = null;
    setLookupObservationContext(null);
    setActiveInspectorSection("dictionary");
    setSelectedWord(null);
    setLookupRequest(null);
    setInspectorData(null);
    setIsInspecting(false);
    setContextExplanation("");
    setExplanationResponseId(null);
    setIsExplaining(false);
    setGeneratedImage(null);
    setIsGeneratingImage(false);
    setImagePrompt(null);
    setIsPhrase(false);
    setLookupSource({
      sourceType: "sentence_study",
      sourceId: null,
      sourceTitle: null,
      chapterTitle: null,
    });
    setLookupOrigin(null);
  }, [
    cancelActiveExplanation,
    clearPendingDictionaryLookup,
    resetConversation,
    retireGeneratedImage,
  ]);

  useEffect(() => {
    closeInspectorRef.current = closeInspector;
  }, [closeInspector]);

  // Scope ownership begins before a deferred dictionary read. Retire the intent
  // (including its timer, context and AI) even if no read observer exists yet.
  useEffect(
    () =>
      dictionaryReadPort.subscribe?.((event) => {
        if (event === "scope") closeInspector();
      }),
    [dictionaryReadPort, closeInspector],
  );

  // Change explanation style
  const changeExplainStyle = useCallback(
    (newStyle: string) => {
      const style = newStyle.trim();
      if (
        !canUseAi() ||
        !["default", "simple", "deep"].includes(style) ||
        style === explainStyle
      ) {
        return;
      }
      const nextStyle = style as ExplanationStyle;
      setExplainStyle(nextStyle);
      emitLookupObservation({
        type: "explanation_style_selected",
        style: nextStyle,
      });
    },
    [canUseAi, emitLookupObservation, explainStyle],
  );

  const generateImage = useCallback(async () => {
    const inspector = imageInspectorRef.current;
    const observationContext = lookupObservationContext;
    if (
      !imagePrompt ||
      !selectedWord ||
      !observationContext ||
      !inspector?.isCurrent() ||
      inspector.context !== observationContext ||
      imageAttemptRef.current
    )
      return;

    // Claim before callbacks or awaits, including two presses in the same render.
    const attempt = new AbortController();
    imageAttemptRef.current = attempt;
    const isCurrent = () =>
      imageAttemptRef.current === attempt &&
      !attempt.signal.aborted &&
      inspector.isCurrent() &&
      lookupObservationContextRef.current === observationContext;
    setIsGeneratingImage(true);
    emitLookupObservationForContext(observationContext, {
      type: "visualization_requested",
    });
    try {
      const genData = await runWithRequestDeadline<{ image_url?: unknown }>(
        (signal) =>
          apiPost(
            "/api/generated-images/generate",
            {
              word: selectedWord,
              sentence: currentSentenceContext,
              image_prompt: imagePrompt,
            },
            { signal },
          ),
        90_000,
        attempt.signal,
      );
      if (!isCurrent()) return;
      const path = canonicalGeneratedImagePath(genData?.image_url);
      if (!path) throw new Error("Invalid generated image path");
      setGeneratedImage({ path, isCurrent: inspector.isCurrent });
      emitLookupObservationForContext(observationContext, {
        type: "visualization_completed",
      });
    } catch (error) {
      if (!isCurrent()) return;
      emitLookupObservationForContext(observationContext, {
        type: "visualization_failed",
        errorCode: "request_failed",
      });
      reportSharedActionFailure(error, {
        operation: "dictionary.visualization.generate",
      });
      onActionFailure.current?.(error, "image");
    } finally {
      if (isCurrent()) setIsGeneratingImage(false);
      if (imageAttemptRef.current === attempt) imageAttemptRef.current = null;
      attempt.abort();
    }
  }, [
    currentSentenceContext,
    emitLookupObservationForContext,
    imagePrompt,
    lookupObservationContext,
    selectedWord,
  ]);

  const recordLookupInteraction = useCallback(
    (
      detail: Extract<
        LookupObservationDetail,
        | { type: "pronunciation_requested" }
        | { type: "section_viewed" }
        | { type: "vocabulary_mastery_changed" }
        | { type: "vocabulary_review_enrolled" }
      >,
    ) => {
      if (detail.type === "section_viewed") {
        setActiveInspectorSection(detail.section);
      }
      emitLookupObservationForContext(lookupObservationContext, detail);
    },
    [emitLookupObservationForContext, lookupObservationContext],
  );

  const prefetchContextExplanation = useCallback(
    (word: string, sentence: string, style = "default") => {
      const owner = prefetchOwnerRef.current;
      if (!canUseAi() || owner.denied) return;
      const runtimeCurrent = authService.captureRuntimeGuard();
      const cleanWord = (word || "").toLowerCase().trim();
      const cleanSentence = (sentence || "").trim();
      const requestedStyle = (style || "default").trim() || "default";
      const cleanStyle = ["default", "simple", "deep"].includes(requestedStyle)
        ? (requestedStyle as ExplanationStyle)
        : "default";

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
            learning_language: learningLanguage,
            explanation_locale: explanationLocale,
          });
        } catch (error) {
          if (!runtimeCurrent() || prefetchOwnerRef.current !== owner) return;
          if (isUsageErrorCode((error as { code?: unknown })?.code)) {
            owner.denied = true;
            return;
          }
          reportSharedActionFailure(error, {
            operation: "dictionary.explanation.prefetch",
            severity: "warning",
          });
        }
      })();

      prefetchInFlightRef.current.set(key, prefetchPromise);
      void prefetchPromise.finally(() => {
        prefetchInFlightRef.current.delete(key);
      });
    },
    [explanationLocale, learningLanguage, prefetchExplanation, canUseAi],
  );

  const getReadingMasteryTarget = useCallback(
    (
      sourceId: string,
      revision: string,
      sentences: readonly string[],
      term: string,
    ) =>
      revision === frozenLookup?.contentRevision
        ? readingMasteryTarget(
            frozenLookup.session.context,
            sourceId,
            revision,
            sentences,
            term,
          )
        : undefined,
    [frozenLookup],
  );

  return {
    getReadingMasteryTarget,
    selectedWord,
    dictionaryQuery: lookupRequest?.dictionaryQuery ?? null,
    lookupPolicy,
    isPhrase,
    inspectorData,
    isInspecting: isInspecting || isLookupLogging,
    retryDictionary,
    currentSentenceContext,
    contextExplanation: aiEnabled ? contextExplanation : "",
    explanationResponseId: aiEnabled ? explanationResponseId : null,
    isExplaining: aiEnabled && isExplaining,
    explainStyle,
    generatedImage: generatedImage?.isCurrent() ? generatedImage.path : null,
    isGeneratingImage: Boolean(
      isGeneratingImage && imageInspectorRef.current?.isCurrent(),
    ),
    imagePrompt,
    contextualLookupSession,
    conversation,
    lookupObservationContext,
    activeInspectorSection,
    openLookup,
    handleWordClick,
    closeInspector,
    changeExplainStyle,
    setCurrentSentenceContext,
    setExtraContext: updateExtraContext,
    generateImage,
    recordLookupInteraction,
    prefetchContextExplanation,
  };
}

export default useWordExplainer;
