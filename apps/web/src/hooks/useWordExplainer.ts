import { useMemo } from "react";
import {
  useWordExplainer as useSharedWordExplainer,
  type DictionaryLookupClient,
  type LookupLoggedPayload,
  type WordExplanationPrefetcher,
  type WordExplanationStreamer,
  type UseWordExplainerOptions,
} from "@lumoralingo/shared";

import { useGlobalState } from "../context/GlobalContext";
import { useOptionalDesktopRuntime } from "../context/DesktopRuntimeContext";
import { dictionaryApi } from "../api/dictionary";
import { recordDesktopLocalLookupEvent } from "../utils/localLearningEvents";

export function useWordExplainer(options: UseWordExplainerOptions = {}) {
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

  const localOnlyStreamExplanation = useMemo<
    WordExplanationStreamer | undefined
  >(
    () =>
      localOnlyMode
        ? async (_payload, handlers) => {
            if (!handlers.isCurrent()) {
              return;
            }
            handlers.onChunk(
              "AI explanations require a configured AI provider adapter in Local-Only mode. Local dictionary lookup remains available.",
            );
            handlers.onDone();
          }
        : undefined,
    [localOnlyMode],
  );

  const localOnlyPrefetchExplanation = useMemo<
    WordExplanationPrefetcher | undefined
  >(
    () =>
      localOnlyMode
        ? async () => {
            // Provider-backed AI prefetch is disabled in Local-Only mode until
            // the AI provider adapter owns this contract.
          }
        : undefined,
    [localOnlyMode],
  );

  const onLookupLogged = useMemo(() => {
    if (!localOnlyMode) {
      return options.onLookupLogged;
    }

    return (payload: LookupLoggedPayload) => {
      void recordDesktopLocalLookupEvent({
        sourceType: payload.sourceType || "dictionary",
        sourceId: payload.sourceId || "local-only",
        word: payload.lookupWord,
        contextSentence: payload.contextSentence,
      }).catch((error) => {
        console.error("Failed to record local dictionary lookup:", error);
      });
      options.onLookupLogged?.(payload);
    };
  }, [localOnlyMode, options.onLookupLogged]);

  return useSharedWordExplainer({
    ...options,
    logLookups: localOnlyMode ? false : options.logLookups,
    onLookupLogged,
    dictionarySourceIds:
      options.dictionarySourceIds ?? settings.enabledDictionarySourceIds,
    dictionaryLookupClient:
      options.dictionaryLookupClient ?? desktopLocalDictionaryClient,
    streamExplanation: options.streamExplanation ?? localOnlyStreamExplanation,
    prefetchExplanation:
      options.prefetchExplanation ?? localOnlyPrefetchExplanation,
  });
}

export default useWordExplainer;
