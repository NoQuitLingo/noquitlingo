import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DictionarySourceSummary } from "@lumoralingo/api";
import {
  areDictionarySourceSelectionsEqual,
  getDefaultDictionarySourceIds,
  normalizeDictionarySourceSelection,
  setDictionarySourceSelectionEnabled,
} from "@lumoralingo/shared";

import { reorderDictionarySourceSelection } from "../dictionarySourceSelection";

const DEFAULT_SAVE_DELAY_MS = 800;

const isQueryableDictionarySource = (source: DictionarySourceSummary) =>
  source.status === "ready" && source.capabilities.includes("entry");

type UseDictionarySourceSelectionOptions = {
  sources: DictionarySourceSummary[];
  configuredSourceIds?: string[];
  updateSelection: (sourceIds: string[]) => void;
  saveDelayMs?: number;
};

export function useDictionarySourceSelection({
  sources,
  configuredSourceIds,
  updateSelection,
  saveDelayMs = DEFAULT_SAVE_DELAY_MS,
}: UseDictionarySourceSelectionOptions) {
  const [draftSourceIds, setDraftSourceIds] = useState<string[] | undefined>(
    undefined,
  );
  const [savePending, setSavePending] = useState(false);
  const sourceIdsRef = useRef<string[] | undefined>(undefined);
  const localIntentRef = useRef(false);
  const sourceOrderRef = useRef<string[]>([]);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSourceIdsRef = useRef<string[] | null>(null);
  const updateSelectionRef = useRef(updateSelection);

  const readySources = useMemo(
    () => sources.filter(isQueryableDictionarySource),
    [sources],
  );
  const readySourceIds = useMemo(
    () => readySources.map((source) => source.source_id),
    [readySources],
  );
  const defaultSourceIds = useMemo(
    () => getDefaultDictionarySourceIds(sources),
    [sources],
  );
  const persistedSourceIds = useMemo(
    () =>
      configuredSourceIds !== undefined
        ? [...new Set(configuredSourceIds)]
        : defaultSourceIds,
    [configuredSourceIds, defaultSourceIds, readySourceIds],
  );
  const activeSourceIds = useMemo(
    () =>
      normalizeDictionarySourceSelection(
        draftSourceIds ?? persistedSourceIds,
        readySourceIds,
      ),
    [draftSourceIds, persistedSourceIds, readySourceIds],
  );
  const orderedSources = useMemo(() => {
    const sourceById = new Map(
      sources.map((source) => [source.source_id, source]),
    );
    return [
      ...activeSourceIds
        .map((sourceId) => sourceById.get(sourceId))
        .filter((source): source is DictionarySourceSummary => Boolean(source)),
      ...sources.filter(
        (source) => !activeSourceIds.includes(source.source_id),
      ),
    ];
  }, [activeSourceIds, sources]);
  const hasUnsavedChanges = !areDictionarySourceSelectionsEqual(
    draftSourceIds ?? persistedSourceIds,
    persistedSourceIds,
  );

  const getPreferredSourceOrder = useCallback(
    () =>
      normalizeDictionarySourceSelection(
        [...sourceOrderRef.current, ...activeSourceIds, ...readySourceIds],
        readySourceIds,
      ),
    [activeSourceIds, readySourceIds],
  );

  const rememberSourceOrder = useCallback(
    (sourceIds: string[]) => {
      sourceOrderRef.current = normalizeDictionarySourceSelection(
        [...sourceIds, ...getPreferredSourceOrder()],
        readySourceIds,
      );
    },
    [getPreferredSourceOrder, readySourceIds],
  );

  useEffect(() => {
    updateSelectionRef.current = updateSelection;
  }, [updateSelection]);

  useEffect(() => {
    // A control can receive input after its DOM commit but before this passive
    // initialization runs. Render-captured booleans still describe the old
    // draft; the synchronous pending intent must win over that initialization.
    if (pendingSourceIdsRef.current || savePending) {
      return;
    }
    if (localIntentRef.current) {
      if (
        !sourceIdsRef.current ||
        !areDictionarySourceSelectionsEqual(
          sourceIdsRef.current,
          persistedSourceIds,
        )
      )
        return;
      localIntentRef.current = false;
    }
    sourceIdsRef.current = persistedSourceIds;
    rememberSourceOrder(persistedSourceIds);
    setDraftSourceIds((current) =>
      current !== undefined &&
      areDictionarySourceSelectionsEqual(current, persistedSourceIds)
        ? current
        : persistedSourceIds,
    );
  }, [hasUnsavedChanges, persistedSourceIds, rememberSourceOrder, savePending]);

  useEffect(
    () => () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      const pendingSourceIds = pendingSourceIdsRef.current;
      if (pendingSourceIds) {
        pendingSourceIdsRef.current = null;
        updateSelectionRef.current(pendingSourceIds);
      }
    },
    [],
  );

  const scheduleSave = (sourceIds: string[]) => {
    pendingSourceIdsRef.current = sourceIds;
    setSavePending(true);
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      const pendingSourceIds = pendingSourceIdsRef.current;
      pendingSourceIdsRef.current = null;
      setSavePending(false);
      if (pendingSourceIds) {
        updateSelectionRef.current(pendingSourceIds);
      }
    }, saveDelayMs);
  };

  const setSourceEnabled = (
    sourceId: string,
    nextEnabled: boolean,
    options?: { replaceSelection?: boolean; saveImmediately?: boolean },
  ) => {
    if (!readySourceIds.includes(sourceId)) {
      return;
    }
    const current = options?.replaceSelection
      ? []
      : localIntentRef.current
        ? (sourceIdsRef.current ?? persistedSourceIds)
        : persistedSourceIds;
    const readyNext = setDictionarySourceSelectionEnabled(
      current,
      readySourceIds,
      sourceId,
      nextEnabled,
      getPreferredSourceOrder(),
    );
    const next = [
      ...readyNext,
      ...current.filter((id) => !readySourceIds.includes(id)),
    ];
    if (areDictionarySourceSelectionsEqual(current, next)) {
      return;
    }
    sourceIdsRef.current = next;
    localIntentRef.current = true;
    if (next.includes(sourceId)) {
      rememberSourceOrder(next);
    }
    setDraftSourceIds(next);
    if (options?.saveImmediately) {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
      pendingSourceIdsRef.current = null;
      setSavePending(false);
      updateSelectionRef.current(next);
    } else {
      scheduleSave(next);
    }
  };

  const moveSourceTo = (sourceId: string, targetSourceId: string) => {
    const current = localIntentRef.current
      ? (sourceIdsRef.current ?? persistedSourceIds)
      : persistedSourceIds;
    const readyNext = reorderDictionarySourceSelection(
      current,
      readySourceIds,
      sourceId,
      targetSourceId,
    );
    const next = [
      ...readyNext,
      ...current.filter((id) => !readySourceIds.includes(id)),
    ];
    if (areDictionarySourceSelectionsEqual(current, next)) {
      return;
    }
    sourceIdsRef.current = next;
    localIntentRef.current = true;
    rememberSourceOrder(next);
    setDraftSourceIds(next);
    scheduleSave(next);
  };

  return {
    data: {
      activeSourceIds,
      orderedSources,
      readySourceIds,
      readySources,
      savePending,
    },
    actions: {
      moveSourceTo,
      setSourceEnabled,
    },
  };
}
