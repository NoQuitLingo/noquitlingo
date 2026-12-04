import { useCallback, useMemo } from "react";
import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { ApiError, contextualLookupApi } from "@lumoralingo/api";
import { useOptionalToast } from "../components/ui/Toast";
import { createLinkedDictionaryReader } from "@lumoralingo/shared/local-dictionaries/reader";
import {
  buildLookupObservationAnalyticsEvent,
  createCachedDictionaryReader,
  getActionFailureFeedback,
  useWordExplainer as useSharedWordExplainer,
  type ContextualLookupTelemetryEvent,
  type LookupObservation,
  type UseWordExplainerOptions,
  type WordExplanationPrefetcher,
  type WordExplanationStreamer,
} from "@lumoralingo/shared";

import { useGlobalState } from "../context/GlobalContext";
import { useOptionalDesktopRuntime } from "../context/DesktopRuntimeContext";
import { authFetch } from "../api/auth";
import { getWebClientCache } from "../lib/webClientCache";
import { buildContextualLookupAnalyticsPayload } from "../contextualLookup/contextualLookupAnalytics";
import { createWebContextualLookupStreamClient } from "../contextualLookup/webContextualLookupStreamClient";
import { useAiFeaturePermission } from "./useAiPermissions";
import {
  prefetchWebExplanation,
  streamWebExplanation,
} from "../contextualLookup/webWordExplanationStream";
import { trackEvent } from "../utils/analyticsTracker";
import { setLexicalMastery } from "../api/client";
import { useActivitySource } from "../utils/currentActivity";
import {
  recordLookupObservationActivity,
  type ActivityContributionV1,
} from "@lumoralingo/shared/current-activity";
import { getActivityPlatform } from "../currentActivity/platform";

export function useWordExplainer(options: UseWordExplainerOptions = {}) {
  const {
    onContextualLookupTelemetry: callerTelemetryObserver,
    onLookupLogged: callerLookupObserver,
    onLookupObservation: callerLookupObservation,
  } = options;
  const {
    state: { settings },
  } = useGlobalState();
  const desktopRuntime = useOptionalDesktopRuntime();
  const permission = useAiFeaturePermission(
    "phrase",
    options.lookupPolicy !== "local-only",
  );
  const { canUse, confirm } = permission;
  const streamExplanation = useCallback<WordExplanationStreamer>(
    async (payload, handlers) => {
      if (!(await confirm()) || !handlers.isCurrent()) return;
      return streamWebExplanation(payload, handlers);
    },
    [confirm],
  );
  const prefetchExplanation = useCallback<WordExplanationPrefetcher>(
    async (payload) => {
      if ((await confirm()) && canUse()) await prefetchWebExplanation(payload);
    },
    [canUse, confirm],
  );
  const contextualLookupStreamClient = useMemo(
    () =>
      createWebContextualLookupStreamClient(async (payload, signal) => {
        if (!(await confirm()) || !canUse() || signal.aborted)
          throw new ApiError(403, "AI permission required", undefined, {
            code: "ai.consent.required",
            params: {},
            retryable: false,
          });
        return contextualLookupApi.streamFollowUp(payload, signal);
      }),
    [canUse, confirm],
  );
  const toast = useOptionalToast();
  const { formatMessage } = useI18n();
  const onActionFailure = useCallback(
    (error: unknown, operation: "explanation" | "image") => {
      if (options.onActionFailure)
        return options.onActionFailure(error, operation);
      const feedback = getActionFailureFeedback(error, {
        messageDescriptor: describeMessage(
          operation === "image"
            ? "dictionary:media.imageFailed"
            : "learning:sentenceStudy.errors.explanationUnavailableMessage",
        ),
      });
      toast?.addToast(formatMessage(feedback.messageDescriptor), "warning");
    },
    [options.onActionFailure, toast, formatMessage],
  );

  const devicePort =
    typeof window !== "undefined" &&
    window.lumoraDesktop?.localDictionaries?.available
      ? window.lumoraDesktop.localDictionaries
      : undefined;
  const dictionaryReader = useMemo(() => {
    const remote = createCachedDictionaryReader(getWebClientCache(), authFetch);
    return devicePort
      ? createLinkedDictionaryReader(devicePort, remote)
      : remote;
  }, [devicePort]);

  const onContextualLookupTelemetry = useMemo(
    () => (event: ContextualLookupTelemetryEvent) => {
      trackEvent(
        buildContextualLookupAnalyticsPayload(
          event,
          desktopRuntime?.isDesktop ? "desktop" : "web",
        ),
      );
      callerTelemetryObserver?.(event);
    },
    [callerTelemetryObserver, desktopRuntime?.isDesktop],
  );

  const onLookupObservation = useMemo(
    () => (observation: LookupObservation) => {
      recordLookupObservationActivity(observation, "web:lookup-inspector");
      const analyticsEvent = buildLookupObservationAnalyticsEvent(
        observation,
        desktopRuntime?.isDesktop ? "desktop" : "web",
      );
      if (analyticsEvent) trackEvent(analyticsEvent);
      callerLookupObservation?.(observation);
    },
    [callerLookupObservation, desktopRuntime?.isDesktop],
  );

  const explainer = useSharedWordExplainer({
    ...options,
    onActionFailure,
    learningLanguage: options.learningLanguage ?? settings.learningLanguage,
    explanationLocale: options.explanationLocale ?? settings.explanationLocale,
    onLookupLogged: callerLookupObserver,
    onLookupObservation,
    lookupPolicy: options.lookupPolicy,
    dictionarySourceIds:
      options.dictionarySourceIds !== undefined
        ? options.dictionarySourceIds
        : settings.enabledDictionarySourceSelectionExplicit ||
            settings.enabledDictionarySourceIds.length
          ? settings.enabledDictionarySourceIds
          : undefined,
    contextualLookupMaxTurns:
      options.contextualLookupMaxTurns ?? settings.contextualLookupMaxTurns,
    dictionaryReader:
      options.dictionaryReader ??
      (options.dictionaryLookupClient ? undefined : dictionaryReader),
    aiPermission: options.aiPermission ?? permission,
    streamExplanation: options.streamExplanation ?? streamExplanation,
    prefetchExplanation: options.prefetchExplanation ?? prefetchExplanation,
    contextualLookupStreamClient:
      options.contextualLookupStreamClient ?? contextualLookupStreamClient,
    onContextualLookupTelemetry,
  });

  const { recordLookupInteraction } = explainer;
  const addToReview = useCallback(
    async (word: string) => {
      const term = word.trim();
      if (!term) return;
      await setLexicalMastery({ text: term, mastered: false });
      recordLookupInteraction({
        type: "vocabulary_review_enrolled",
      });
    },
    [recordLookupInteraction],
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
      id: "web:lookup-inspector",
      platform: getActivityPlatform(),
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
  useActivitySource("web:lookup-inspector", lookupSourceInput);

  // Source availability must not override the user’s pronunciation preference.
  const automaticLookupAudioAllowed = explainer.lookupPolicy !== "local-only";
  return { ...explainer, addToReview, automaticLookupAudioAllowed };
}

export default useWordExplainer;
