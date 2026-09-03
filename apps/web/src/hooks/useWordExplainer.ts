import { useCallback, useMemo } from "react";
import {
  buildLookupObservationAnalyticsEvent,
  useWordExplainer as useSharedWordExplainer,
  type ContextualLookupTelemetryEvent,
  type LookupObservation,
  type DictionaryLookupClient,
  type LookupLoggedPayload,
  type UseWordExplainerOptions,
} from "@lumoralingo/shared";

import { useGlobalState } from "../context/GlobalContext";
import { useOptionalDesktopRuntime } from "../context/DesktopRuntimeContext";
import { dictionaryApi } from "../api/dictionary";
import { buildContextualLookupAnalyticsPayload } from "../contextualLookup/contextualLookupAnalytics";
import { webContextualLookupStreamClient } from "../contextualLookup/webContextualLookupStreamClient";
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
import { recordDesktopLocalLookupEvent } from "../utils/localLearningEvents";
import { reportWebActionFailure } from "../utils/actionFailureReporting";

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
  const localOnlyMode =
    Boolean(desktopRuntime?.isDesktop) &&
    desktopRuntime?.desktopRuntimeMode === "local-only";

  const desktopLocalDictionaryClient = useMemo<
    DictionaryLookupClient | undefined
  >(
    () =>
      localOnlyMode
        ? {
            listSources: () => dictionaryApi.listSources(),
            lookupSources: async (word, sourceIds) =>
              dictionaryApi.lookupSources(word, sourceIds),
          }
        : undefined,
    [localOnlyMode],
  );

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

  const onLookupLogged = useMemo(() => {
    if (!localOnlyMode) {
      return callerLookupObserver;
    }

    return (payload: LookupLoggedPayload) => {
      void recordDesktopLocalLookupEvent({
        sourceType: payload.sourceType || "dictionary",
        sourceId: payload.sourceId || "local-only",
        word: payload.lookupWord,
        contextSentence: payload.contextSentence,
        sourceTitle: payload.sourceTitle,
        chapterTitle: payload.chapterTitle,
      }).catch((error) => {
        reportWebActionFailure(error, {
          operation: "dictionary.local_lookup.record",
          severity: "warning",
        });
      });
      callerLookupObserver?.(payload);
    };
  }, [callerLookupObserver, localOnlyMode]);

  const explainer = useSharedWordExplainer({
    ...options,
    learningLanguage: options.learningLanguage ?? settings.learningLanguage,
    explanationLocale: options.explanationLocale ?? settings.explanationLocale,
    logLookups: localOnlyMode ? false : options.logLookups,
    onLookupLogged,
    onLookupObservation,
    dictionarySourceIds:
      options.dictionarySourceIds ?? settings.enabledDictionarySourceIds,
    contextualLookupMaxTurns:
      options.contextualLookupMaxTurns ?? settings.contextualLookupMaxTurns,
    dictionaryLookupClient:
      options.dictionaryLookupClient ?? desktopLocalDictionaryClient,
    streamExplanation: options.streamExplanation ?? streamWebExplanation,
    prefetchExplanation: options.prefetchExplanation ?? prefetchWebExplanation,
    contextualLookupStreamClient:
      options.contextualLookupStreamClient ?? webContextualLookupStreamClient,
    onContextualLookupTelemetry,
  });

  const addToReview = useCallback(
    async (word: string) => {
      const term = word.trim();
      if (!term) return;
      await setLexicalMastery({ text: term, mastered: false });
      explainer.recordLookupInteraction({
        type: "vocabulary_review_enrolled",
      });
    },
    [explainer.recordLookupInteraction],
  );

  const lookupContribution = useMemo<ActivityContributionV1 | null>(() => {
    const context = explainer.lookupObservationContext;
    if (!context || !explainer.selectedWord) return null;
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

  return { ...explainer, addToReview };
}

export default useWordExplainer;
