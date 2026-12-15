import {
  useState,
  useEffect,
  useRef,
  useCallback,
  useMemo,
  type SetStateAction,
} from "react";
import {
  apiGet,
  dictionaryLanguagePath,
  createUsageIdempotencyKey,
  vocabularyApi,
  authService,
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
  resolveTeachingLanguage,
} from "../language/learningLanguage";
import {
  canonicalizeText,
  identifyLexicalItem,
  type LearningLanguage,
  type ItemType,
} from "@lumoralingo/language-core";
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
  contentLanguage?: string | null;
  contentRevision?: string;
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
  learningLanguage: LearningLanguage;
  itemType: ItemType;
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
  operationId: string;
  learningLanguage: LearningLanguage;
  contentLanguage: string;
  itemType: ItemType;
  selectedText: string;
  isAdmitted: () => boolean;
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

const normalizeLookupInput = canonicalizeText;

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
  /** Account default for standalone or undecided material only. */
  learningLanguage?: string;
  contentLanguage?: string | null;
  explanationLocale?: ExplanationLocale;
  onLookupLogged?: (payload: LookupLoggedPayload) => void;
  onLookupObservation?: (observation: LookupObservation) => void;
  onActionFailure?: (error: unknown) => void;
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
  learning_language: LearningLanguage;
  content_language?: string;
  explanation_locale: ExplanationLocale;
}

export interface WordExplanationStreamHandlers {
  /** The generation owner assigns this once; never infer it from chunks/style. */
  responseId?: string;
  onChunk: (text: string) => void;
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
    payload.content_language,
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
  const material = resolveTeachingLanguage(
    options.contentLanguage,
    requestedLearningLanguage,
  );
  const [captured, setCaptured] = useState<{
    learningLanguage: LearningLanguage;
    contentLanguage: string;
    revision?: string;
  } | null>(null);
  const { learningLanguage, contentLanguage } = captured ?? material;
  const explanationLocale = normalizeExplanationLocale(
    requestedExplanationLocale,
  );
  const dictionaryReadPort = useMemo(
    () =>
      dictionaryReader ??
      createDictionaryReader(
        dictionaryLookupClient ?? {
          listSources: (options) =>
            apiGet(
              dictionaryLanguagePath(
                "/api/dictionary/sources",
                options?.learningLanguage,
              ),
            ),
          lookupSources: (word, sourceIds, options) =>
            apiGet(
              dictionaryLanguagePath(
                `/api/dictionary/sources/lookup/${encodeURIComponent(word)}${sourceIds?.length ? "?" + sourceIds.map((id) => "source_id=" + encodeURIComponent(id)).join("&") : ""}`,
                options?.learningLanguage,
              ),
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
    contentLanguage,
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
    if (!word || !lookupRequest?.isAdmitted()) {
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
      learningLanguage: lookupRequest.learningLanguage,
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
                learningLanguage: lookupRequest.learningLanguage,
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
    if (
      !lookupWord ||
      !lookupRequest.isAdmitted() ||
      !automaticNetworkAllowed
    ) {
      setIsLookupLogging(false);
      return;
    }
    // Definitions can render immediately, but history must wait for this write.
    setIsLookupLogging(Boolean(logLookups && selectedWord));
    let cancelled = false;
    const admissionCurrent = authService.captureLocalAdmissionGuard();
    const inspector = lookupObservationContextRef.current;
    const selectedText = lookupRequest.selectedText;
    const log = async () => {
      let logRes: { id?: number } | null = null;
      let saveFailed = false;
      if (logLookups && selectedWord) {
        try {
          const saved = await runWithRequestDeadline(
            () =>
              vocabularyApi.logLookup({
                word: selectedText,
                operation_id: lookupRequest.operationId,
                learning_language: lookupRequest.learningLanguage,
                content_language: lookupRequest.contentLanguage,
                item_type: lookupRequest.itemType,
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
          saveFailed = true;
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
        // A definition can succeed independently of the history write. Do not
        // present a failed save as a persisted highlight or review enrollment.
        if (saveFailed) return;
        onLookupLogged?.({
          id: typeof logRes?.id === "number" ? logRes.id : undefined,
          lookupWord,
          selectedText,
          learningLanguage: lookupRequest.learningLanguage,
          itemType: lookupRequest.itemType,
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
          if (!failureShown) onActionFailure.current?.(error);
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
    if (!selectedWord || !currentSentenceContext || !learningLanguage) return;

    const payload: ExplainWordPayload = {
      text: selectedWord,
      sentence: currentSentenceContext,
      prev_sentence: extraContext.prevSentence,
      next_sentence: extraContext.nextSentence,
      style: explainStyle,
      learning_language: learningLanguage,
      content_language: contentLanguage,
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
    contentLanguage,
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
      const sourceLanguage =
        input.source?.contentLanguage ?? options.contentLanguage;
      const context =
        input.lookupOrigin && captured
          ? captured
          : resolveTeachingLanguage(sourceLanguage, requestedLearningLanguage);
      const language = context.learningLanguage;
      if (!language) {
        closeInspectorRef.current();
        onActionFailure.current?.(new Error("unsupported_language"));
        return;
      }
      const cleanWord = normalizeLookupInput(input.text, language);
      const dictionaryQuery = input.text.trim().replace(/\s+/g, " ");
      if (!dictionaryQuery || !cleanWord) return;
      const revision = input.source?.contentRevision ?? options.contentRevision;
      const identity = identifyLexicalItem(input.text, language);
      setCaptured({
        learningLanguage: language,
        contentLanguage: context.contentLanguage,
        revision,
      });
      prefetchOwnerRef.current = { denied: false };
      const origin = input.lookupOrigin as LookupOrigin | undefined;
      if (origin?.sourceTerm?.trim()) {
        emitLookupObservation({
          type: "related_term_selected",
          selectedTerm: cleanWord,
          relation: origin.relation?.trim() || undefined,
        });
      }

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
          ? { session: frozenSession, contentRevision: revision }
          : null,
      );

      const sentence = input.sentence || "";
      const sourceMeta = input.source;
      const hasMultipleWords = identity.itemType === "phrase";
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
        learningLanguage: language,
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
          learning_language: language,
          content_language: context.contentLanguage,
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
        contentRevision: revision,
        contentLanguage: context.contentLanguage,
        learningLanguage: language,
        itemType: identity.itemType,
        selectedText: input.text,
        operationId: createUsageIdempotencyKey(),
        isAdmitted: authService.captureLocalAdmissionGuard(),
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
      captured,
      requestedLearningLanguage,
      options.contentLanguage,
      options.contentRevision,
      resetConversation,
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
              contentLanguage: sourceMeta.contentLanguage,
              contentRevision: sourceMeta.contentRevision,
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
    cancelActiveExplanation();
    resetConversation();
    clearPendingDictionaryLookup();
    setFrozenLookup(null);
    setCaptured(null);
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
      if (!canUseAi() || owner.denied || !material.learningLanguage) return;
      const runtimeCurrent = authService.captureRuntimeGuard();
      const cleanWord = canonicalizeText(word || "", material.learningLanguage);
      const cleanSentence = (sentence || "").trim();
      const requestedStyle = (style || "default").trim() || "default";
      const cleanStyle = ["default", "simple", "deep"].includes(requestedStyle)
        ? (requestedStyle as ExplanationStyle)
        : "default";

      if (!cleanWord || cleanWord.length < 2 || !cleanSentence) {
        return;
      }

      const key = JSON.stringify([
        material.learningLanguage,
        material.contentLanguage,
        explanationLocale,
        cleanWord,
        cleanSentence,
        cleanStyle,
      ]);
      if (prefetchInFlightRef.current.has(key)) {
        return;
      }

      const prefetchPromise = (async () => {
        try {
          await prefetchExplanation({
            text: cleanWord,
            sentence: cleanSentence,
            style: cleanStyle,
            learning_language: material.learningLanguage,
            content_language: material.contentLanguage,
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
    [
      explanationLocale,
      material.learningLanguage,
      material.contentLanguage,
      prefetchExplanation,
      canUseAi,
    ],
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
    learningLanguage,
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
    recordLookupInteraction,
    prefetchContextExplanation,
  };
}

export default useWordExplainer;
