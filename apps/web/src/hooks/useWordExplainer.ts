import { useMemo } from "react";
import {
  useWordExplainer as useSharedWordExplainer,
  type ContextualLookupTelemetryEvent,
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
import { recordDesktopLocalLookupEvent } from "../utils/localLearningEvents";

export function useWordExplainer(options: UseWordExplainerOptions = {}) {
  const {
    onContextualLookupTelemetry: callerTelemetryObserver,
    onLookupLogged: callerLookupObserver,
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
        console.error("Failed to record local dictionary lookup:", error);
      });
      callerLookupObserver?.(payload);
    };
  }, [callerLookupObserver, localOnlyMode]);

  return useSharedWordExplainer({
    ...options,
    logLookups: localOnlyMode ? false : options.logLookups,
    onLookupLogged,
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
}

export default useWordExplainer;
