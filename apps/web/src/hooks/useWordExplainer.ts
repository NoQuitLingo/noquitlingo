import { useMemo } from "react";
import {
  useWordExplainer as useSharedWordExplainer,
  type DictionaryLookupClient,
  type LookupLoggedPayload,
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
        sourceTitle: payload.sourceTitle,
        chapterTitle: payload.chapterTitle,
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
  });
}

export default useWordExplainer;
