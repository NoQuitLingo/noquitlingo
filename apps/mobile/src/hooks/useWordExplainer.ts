import {
  authFetch,
  apiErrorFromResponse,
  authService,
  lexicalMasteryApi,
  type ReadingMasteryTarget,
  ApiError,
  isUsageErrorCode,
  safeUsageParams,
  usageFailureFromPayload,
} from "@lumoralingo/api";
import { playMobileHaptic } from "../lib/mobileHaptics";
import { createLinkedDictionaryReader } from "@lumoralingo/shared/local-dictionaries/reader";
import {
  localDictionaryPort,
  isLocalDictionaryAvailable,
} from "../../modules/local-dictionaries";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { message as describeMessage } from "@lumoralingo/i18n";
import { showNativeNotice } from "../components/ui/nativeNotice";
import {
  buildLookupObservationAnalyticsEvent,
  createCachedDictionaryReader,
  getActionFailureFeedback,
  useWordExplainer as useSharedWordExplainer,
  type ContextualLookupTelemetryEvent,
  type ExplainWordPayload,
  type LookupObservation,
  type UseWordExplainerOptions,
  type WordExplanationCleanup,
  type WordExplanationPrefetcher,
  type WordExplanationStreamer,
} from "@lumoralingo/shared";
import {
  recordLookupObservationActivity,
  type ActivityContributionV1,
} from "@lumoralingo/shared/current-activity";
import { useSettingsStore } from "@lumoralingo/store";
import EventSource, { type EventSourceOptions } from "react-native-sse";

import { buildContextualLookupAnalyticsPayload } from "../contextualLookup/contextualLookupAnalytics";
import {
  createMobileExplanationStore,
  type MobileExplanationStore,
} from "../contextualLookup/mobileExplanationStore";
import { createMobileContextualLookupStreamClient } from "../contextualLookup/mobileContextualLookupStreamClient";
import { useAiFeaturePermission } from "../features/ai-consent/useAiPermissions";
import { createBufferedMobileChunkDispatcher } from "../contextualLookup/mobileSseChunkBuffer";
import {
  buildAuthenticatedSseOptions,
  buildCachedAuthenticatedSseOptions,
} from "../lib/authenticatedSse";
import { getApiBaseUrl } from "../lib/platform-init";
import { getMobileClientCache } from "../lib/mobileClientCache";
import { trackEvent } from "../utils/analyticsTracker";
import { useFocusedActivitySource } from "../currentActivity/useFocusedActivitySource";

export type {
  ExtraContext,
  InspectorData,
  LookupLoggedPayload,
  LookupSourceMeta,
  UseWordExplainerOptions,
} from "@lumoralingo/shared";
export { createBufferedMobileChunkDispatcher } from "../contextualLookup/mobileSseChunkBuffer";

const explainWordPath = "/api/sentence-study/explain-word";
const MOBILE_EXPLANATION_START_TIMEOUT_MS = 15_000;

export const buildExplanationSseOptions = (
  payload: ExplainWordPayload,
): EventSourceOptions => ({
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
  },
  body: JSON.stringify(payload),
  pollingInterval: 0,
  timeoutBeforeConnection: 0,
  debug: false,
});

/**
 * Native initial-explanation transport. It returns cleanup synchronously so a
 * modal close can cancel even while account-scoped auth is still resolving.
 */
const streamMobileExplanation: WordExplanationStreamer = (
  payload,
  handlers,
) => {
  let closed = false;
  let finishing = false;
  let transportClosed = false;
  let source: EventSource | null = null;
  let startWatchdog: ReturnType<typeof setTimeout> | null = null;
  const chunkDispatcher = createBufferedMobileChunkDispatcher({
    isCurrent: handlers.isCurrent,
    onChunk: handlers.onChunk,
  });

  const clearStartWatchdog = () => {
    if (startWatchdog === null) return;
    clearTimeout(startWatchdog);
    startWatchdog = null;
  };

  const closeTransport = () => {
    clearStartWatchdog();
    if (transportClosed) return;
    transportClosed = true;
    source?.removeAllEventListeners();
    source?.close();
    source = null;
  };

  const cleanup: WordExplanationCleanup = () => {
    if (closed) return;
    closed = true;
    chunkDispatcher.cancel();
    closeTransport();
  };

  const fail = (message: string | Error) => {
    if (closed || finishing) return;
    chunkDispatcher.flushNow();
    closed = true;
    closeTransport();
    if (handlers.isCurrent())
      handlers.onError(message instanceof Error ? message : new Error(message));
  };

  const finish = () => {
    if (closed || finishing) return;
    finishing = true;
    closeTransport();
    chunkDispatcher.finish(() => {
      if (closed) return;
      closed = true;
      if (handlers.isCurrent()) handlers.onDone();
    });
  };

  const connect = (options: EventSourceOptions) => {
    if (closed || !handlers.isCurrent()) return;
    try {
      source = new EventSource(`${getApiBaseUrl()}${explainWordPath}`, options);
    } catch {
      fail("Unable to start the initial AI explanation.");
      return;
    }

    source.addEventListener("open", clearStartWatchdog);
    source.addEventListener("message", (event) => {
      clearStartWatchdog();
      if (closed || finishing || !handlers.isCurrent() || !event.data) return;
      try {
        const parsed = JSON.parse(event.data) as Record<string, unknown>;
        if (parsed.type === "chunk" && typeof parsed.content === "string") {
          chunkDispatcher.push(parsed.content);
        } else if (parsed.type === "image_check") {
          if (
            parsed.suitable === true &&
            typeof parsed.image_prompt === "string"
          ) {
            handlers.onImagePrompt(parsed.image_prompt);
          }
        } else if (parsed.type === "error") {
          fail(
            isUsageErrorCode(parsed.code) ||
              parsed.code === "ai.consent.required"
              ? new ApiError(
                  parsed.code === "ai.consent.required" ? 403 : 429,
                  "AI unavailable",
                  undefined,
                  {
                    code: parsed.code,
                    params: safeUsageParams(parsed.params),
                    retryable: false,
                  },
                )
              : typeof parsed.message === "string"
                ? parsed.message
                : "Initial AI explanation failed.",
          );
        } else if (parsed.type === "done") {
          finish();
        } else {
          fail("Initial AI explanation returned an invalid stream.");
        }
      } catch {
        fail("Initial AI explanation returned an invalid stream.");
      }
    });

    source.addEventListener("error", (event) => {
      let failure: ReturnType<typeof usageFailureFromPayload> = null;
      try {
        failure = usageFailureFromPayload(
          JSON.parse("message" in event ? event.message : ""),
        );
      } catch {
        /* No response body. */
      }
      fail(
        failure
          ? new ApiError(429, "AI unavailable", undefined, failure)
          : "Unable to reach the initial AI explanation service.",
      );
    });
    source.addEventListener("close", () => {
      if (!finishing) {
        fail("Initial AI explanation stream ended before completion.");
      }
    });
  };

  startWatchdog = setTimeout(() => {
    fail("Initial AI explanation connection timed out. Please try again.");
  }, MOBILE_EXPLANATION_START_TIMEOUT_MS);

  const baseOptions = buildExplanationSseOptions(payload);
  const cachedOptions = buildCachedAuthenticatedSseOptions(baseOptions);
  if (cachedOptions) {
    connect(cachedOptions);
  } else {
    void buildAuthenticatedSseOptions(baseOptions)
      .then(connect)
      .catch(() => {
        fail("Unable to authenticate the initial AI explanation request.");
      });
  }

  return cleanup;
};

export const createStoreBackedExplanationStreamer =
  (
    streamer: WordExplanationStreamer,
    store: MobileExplanationStore,
  ): WordExplanationStreamer =>
  (payload, handlers) => {
    store.reset(handlers.responseId);
    let fullText = "";
    let settled = false;

    const commitFullText = () => {
      if (settled) return;
      settled = true;
      if (fullText && handlers.isCurrent()) {
        handlers.onChunk(fullText);
      }
    };

    return streamer(payload, {
      ...handlers,
      onChunk: (text) => {
        if (settled || !handlers.isCurrent() || !text) return;
        fullText += text;
        store.append(text);
      },
      onDone: () => {
        commitFullText();
        handlers.onDone();
      },
      onError: (error) => {
        commitFullText();
        handlers.onError(error);
      },
    });
  };

const prefetchMobileExplanation = async (
  payload: ExplainWordPayload,
  isCurrent: () => boolean,
) => {
  const response = await authFetch(explainWordPath, {
    isCurrent,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

  if (!response.ok)
    throw await apiErrorFromResponse(response, "Explanation unavailable");
  for (const line of (await response.text()).split("\n")) {
    if (!line.startsWith("data:")) continue;
    let value: unknown;
    try {
      value = JSON.parse(line.slice(5));
    } catch {
      continue;
    }
    const failure = usageFailureFromPayload(value);
    if (failure) throw new ApiError(429, "AI unavailable", undefined, failure);
  }
};

export function useWordExplainer(options: UseWordExplainerOptions = {}) {
  const aiPermission = useAiFeaturePermission(
    "phrase",
    options.lookupPolicy !== "local-only",
  );
  const { allowed: aiAllowed, canUse } = aiPermission;
  const contextualLookupStreamClient = useMemo(
    () => createMobileContextualLookupStreamClient({ canUse }),
    [canUse],
  );
  const prefetch = useCallback<WordExplanationPrefetcher>(
    (payload) => prefetchMobileExplanation(payload, canUse),
    [canUse],
  );
  const onActionFailure = useCallback(
    (error: unknown, operation: "explanation" | "image") => {
      if (options.onActionFailure)
        return options.onActionFailure(error, operation);
      showNativeNotice({
        message: getActionFailureFeedback(error, {
          messageDescriptor: describeMessage(
            operation === "image"
              ? "dictionary:media.imageFailed"
              : "learning:sentenceStudy.errors.explanationUnavailableMessage",
          ),
        }).messageDescriptor,
        tone: "warning",
        dedupeKey: `dictionary-${operation}-failed`,
      });
    },
    [options.onActionFailure],
  );
  const devicePort = isLocalDictionaryAvailable()
    ? localDictionaryPort
    : undefined;
  const dictionaryReader = useMemo(() => {
    const remote = createCachedDictionaryReader(
      getMobileClientCache(),
      authFetch,
    );
    return devicePort
      ? createLinkedDictionaryReader(devicePort, remote)
      : remote;
  }, [devicePort]);
  const explanationStoreRef = useRef<MobileExplanationStore | null>(null);
  if (!explanationStoreRef.current) {
    explanationStoreRef.current = createMobileExplanationStore();
  }
  const explanationStore = explanationStoreRef.current;
  useEffect(() => {
    if (!aiAllowed) explanationStore.reset();
  }, [aiAllowed, explanationStore]);
  const streamExplanation = useMemo(
    () =>
      createStoreBackedExplanationStreamer(
        options.streamExplanation ?? streamMobileExplanation,
        explanationStore,
      ),
    [explanationStore, options.streamExplanation],
  );
  const enabledDictionarySourceIds = useSettingsStore(
    (state) => state.enabledDictionarySourceIds,
  );
  const enabledDictionarySourceSelectionExplicit = useSettingsStore(
    (state) => state.enabledDictionarySourceSelectionExplicit,
  );
  const contextualLookupMaxTurns = useSettingsStore(
    (state) => state.contextualLookupMaxTurns,
  );
  const learningLanguage = useSettingsStore((state) => state.learningLanguage);
  const explanationLocale = useSettingsStore(
    (state) => state.explanationLocale,
  );
  const onContextualLookupTelemetry = useCallback(
    (event: ContextualLookupTelemetryEvent) => {
      trackEvent(buildContextualLookupAnalyticsPayload(event));
      options.onContextualLookupTelemetry?.(event);
    },
    [options.onContextualLookupTelemetry],
  );
  const onLookupObservation = useCallback(
    (observation: LookupObservation) => {
      recordLookupObservationActivity(observation, "mobile:lookup-inspector");
      const analyticsEvent = buildLookupObservationAnalyticsEvent(
        observation,
        "mobile",
      );
      if (analyticsEvent) trackEvent(analyticsEvent);
      options.onLookupObservation?.(observation);
    },
    [options.onLookupObservation],
  );

  const explainer = useSharedWordExplainer({
    ...options,
    aiPermission,
    onActionFailure,
    dictionaryReader:
      options.dictionaryReader ??
      (options.dictionaryLookupClient ? undefined : dictionaryReader),
    learningLanguage: options.learningLanguage ?? learningLanguage,
    explanationLocale:
      options.explanationLocale ?? explanationLocale ?? "en-US",
    streamExplanation,
    prefetchExplanation: options.prefetchExplanation ?? prefetch,
    contextualLookupStreamClient:
      options.contextualLookupStreamClient ?? contextualLookupStreamClient,
    onContextualLookupTelemetry,
    onLookupObservation,
    deferDictionaryLookup: options.deferDictionaryLookup ?? false,
    lookupPolicy: options.lookupPolicy,
    dictionarySourceIds:
      options.dictionarySourceIds !== undefined
        ? options.dictionarySourceIds
        : enabledDictionarySourceSelectionExplicit ||
            enabledDictionarySourceIds.length
          ? enabledDictionarySourceIds
          : undefined,
    contextualLookupMaxTurns:
      options.contextualLookupMaxTurns ?? contextualLookupMaxTurns,
  });

  const addToReview = useCallback(
    async (word: string, readingTarget?: ReadingMasteryTarget) => {
      const term = word.trim();
      if (!term) return;
      const current = authService.captureRuntimeGuard();
      await lexicalMasteryApi.set({
        text: term,
        mastered: false,
        ...(readingTarget ? { reading_target: readingTarget } : {}),
      });
      playMobileHaptic("confirm", current);
      explainer.recordLookupInteraction({
        type: "vocabulary_review_enrolled",
      });
    },
    [explainer.recordLookupInteraction],
  );

  const lookupContribution = useMemo<ActivityContributionV1 | null>(() => {
    const context = explainer.lookupObservationContext;
    if (
      !context ||
      !explainer.selectedWord ||
      explainer.lookupPolicy === "local-only"
    )
      return null;
    const turnCount = explainer.conversation.data.messages.filter(
      (message) => message.role === "user",
    ).length;
    return {
      id: "mobile:lookup-inspector",
      platform: "mobile",
      domain: "lookup",
      activity: "inspecting_term",
      priority: 60,
      updatedAt: new Date().toISOString(),
      resource: {
        type: context.sourceType || context.sceneKind || "lookup",
        id: context.resourceId || context.inspectorSessionId,
      },
      state: {
        type: "generic",
        kind: "lookup",
        data: {
          inspectorSessionId: context.inspectorSessionId,
          sceneKind: context.sceneKind,
          term: context.term,
          activeSection: explainer.activeInspectorSection,
          explanationStyle: explainer.explainStyle,
          explanationStatus: explainer.isExplaining ? "loading" : "ready",
          visualizationStatus: explainer.isGeneratingImage
            ? "loading"
            : explainer.generatedImage
              ? "ready"
              : "idle",
          conversationStatus: explainer.conversation.data.status,
          turnCount,
        },
      },
    };
  }, [
    explainer.activeInspectorSection,
    explainer.conversation.data.messages,
    explainer.conversation.data.status,
    explainer.explainStyle,
    explainer.generatedImage,
    explainer.isExplaining,
    explainer.isGeneratingImage,
    explainer.lookupObservationContext,
    explainer.lookupPolicy,
    explainer.selectedWord,
  ]);

  const lookupSourceInput = useMemo(
    () =>
      lookupContribution
        ? {
            contribution: lookupContribution,
            role: "companion" as const,
            attention: "focused" as const,
            signature: `${explainer.lookupObservationContext?.inspectorSessionId || ""}:${lookupContribution.updatedAt}`,
          }
        : null,
    [
      explainer.lookupObservationContext?.inspectorSessionId,
      lookupContribution,
    ],
  );
  useFocusedActivitySource("mobile:lookup-inspector", lookupSourceInput);

  // Source availability must not override the user’s pronunciation preference.
  const automaticLookupAudioAllowed = explainer.lookupPolicy !== "local-only";
  return {
    ...explainer,
    addToReview,
    explanationStore: aiAllowed ? explanationStore : undefined,
    aiConversation:
      aiAllowed && explainer.contextualLookupSession
        ? explainer.conversation
        : undefined,
    automaticLookupAudioAllowed,
  };
}

export default useWordExplainer;
