import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ApiError,
  audiobookApi,
  authService,
  type AudiobookTranscriptChoicesResponse,
  type AudiobookTranscriptSelectionResponse,
} from "@lumoralingo/api";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import { useCacheAdmission } from "./useCacheAdmission";

export interface AudiobookTranscriptChoiceRefresh {
  signal: AbortSignal;
  isCurrent: () => boolean;
}
export interface AudiobookTranscriptChoicesOptions {
  cache: ClientReadCache;
  bookId?: string | null;
  trackId?: string | null;
  sourceRevision?: string | null;
  enabled: boolean;
  onSelected: (
    result: AudiobookTranscriptSelectionResponse,
    operation: AudiobookTranscriptChoiceRefresh,
  ) => Promise<void>;
}
type Failure = "load" | "selection" | "conflict" | "unavailable" | "refresh";
type Owner = {
  active: boolean;
  generation: number;
  controller: AbortController | null;
  runtimeCurrent: () => boolean;
};
type State = {
  owner: Owner;
  open: boolean;
  loading: boolean;
  saving: boolean;
  error: Failure | null;
  page: AudiobookTranscriptChoicesResponse | null;
  cursor: string | null;
  back: (string | null)[];
};
const PAGE_SIZE = 20;
const MAX_BACK_CURSORS = 20;

/** Ephemeral explicit choices: no boot fetch, Query cache, persistence, or ASR.
 * The admission object and runtime guard fence A -> B -> A even when React
 * batches the intermediate render. Closing retires every late callback too. */
export function useAudiobookTranscriptChoices({
  cache,
  bookId,
  trackId,
  sourceRevision,
  enabled,
  onSelected,
}: AudiobookTranscriptChoicesOptions) {
  const admission = useCacheAdmission(cache);
  const owner = useMemo<Owner>(
    () => ({
      active: false,
      generation: 0,
      controller: null,
      runtimeCurrent: () => false,
    }),
    [admission, bookId, trackId, sourceRevision, enabled],
  );
  const [state, setState] = useState<State | null>(null);
  const currentState = useRef<State | null>(null);
  const refresh = useRef(onSelected);
  useLayoutEffect(() => {
    refresh.current = onSelected;
  }, [onSelected]);
  const allowed = Boolean(enabled && admission.scope && bookId && trackId);
  useLayoutEffect(() => {
    owner.active = allowed;
    owner.runtimeCurrent = authService.captureRuntimeGuard();
    const retire = () => {
      owner.active = false;
      owner.generation += 1;
      owner.controller?.abort();
    };
    const unsubscribe = cache.subscribe(() => {
      if (cache.getAdmission() !== admission) retire();
    });
    return () => {
      unsubscribe();
      retire();
    };
  }, [admission, allowed, cache, owner]);

  const isAdmitted = useCallback(
    () =>
      owner.active &&
      owner.runtimeCurrent() &&
      cache.getAdmission() === admission,
    [admission, cache, owner],
  );
  const publish = useCallback((next: State) => {
    currentState.current = next;
    setState(next);
  }, []);
  const begin = useCallback(() => {
    if (!isAdmitted()) return null;
    owner.controller?.abort();
    const controller = new AbortController();
    owner.controller = controller;
    const generation = ++owner.generation;
    return {
      signal: controller.signal,
      isCurrent: () =>
        isAdmitted() &&
        owner.generation === generation &&
        !controller.signal.aborted,
    };
  }, [isAdmitted, owner]);
  const close = useCallback(() => {
    owner.generation += 1;
    owner.controller?.abort();
    if (currentState.current?.owner === owner) {
      currentState.current = null;
      setState(null);
    }
  }, [owner]);
  const load = useCallback(
    async (
      cursor: string | null,
      back: (string | null)[],
      previousRevision?: string,
    ) => {
      const operation = begin();
      if (!operation) return;
      const next: State = {
        owner,
        open: true,
        loading: true,
        saving: false,
        error: null,
        page: null,
        cursor,
        back,
      };
      publish(next);
      try {
        const page = await audiobookApi.listTranscriptChoices(
          bookId!,
          trackId!,
          {
            signal: operation.signal,
            limit: PAGE_SIZE,
            after: cursor,
          },
        );
        if (!operation.isCurrent()) return;
        if (
          page.book_id !== bookId ||
          page.track_id !== trackId ||
          page.items.length > PAGE_SIZE
        )
          throw new Error("invalid_transcript_choices");
        if (
          (sourceRevision && page.source_revision !== sourceRevision) ||
          (previousRevision && page.source_revision !== previousRevision)
        ) {
          publish({ ...next, loading: false, error: "conflict" });
          return;
        }
        publish({ ...next, loading: false, page });
      } catch (error) {
        if (!operation.isCurrent()) return;
        publish({
          ...next,
          loading: false,
          error:
            error instanceof ApiError &&
            [401, 403, 404, 410].includes(error.status)
              ? "unavailable"
              : "load",
        });
      }
    },
    [begin, bookId, owner, publish, sourceRevision, trackId],
  );
  const open = useCallback(() => {
    if (currentState.current?.owner === owner && currentState.current.open)
      return;
    void load(null, []);
  }, [load, owner]);
  const retry = useCallback(() => {
    void load(null, []);
  }, [load]);
  const next = useCallback(() => {
    const snapshot = currentState.current;
    if (
      snapshot?.owner !== owner ||
      snapshot.loading ||
      snapshot.saving ||
      snapshot.error ||
      !snapshot.page?.next_cursor
    )
      return;
    void load(
      snapshot.page.next_cursor,
      [...snapshot.back, snapshot.cursor].slice(-MAX_BACK_CURSORS),
      snapshot.page.source_revision,
    );
  }, [load, owner]);
  const back = useCallback(() => {
    const snapshot = currentState.current;
    if (
      snapshot?.owner !== owner ||
      snapshot.loading ||
      snapshot.saving ||
      snapshot.error ||
      !snapshot.back.length
    )
      return;
    void load(
      snapshot.back[snapshot.back.length - 1],
      snapshot.back.slice(0, -1),
      snapshot.page?.source_revision,
    );
  }, [load, owner]);
  const choose = useCallback(
    async (publicationId: string) => {
      const snapshot = currentState.current;
      if (
        snapshot?.owner !== owner ||
        !snapshot.open ||
        snapshot.loading ||
        snapshot.saving ||
        snapshot.error ||
        !snapshot.page?.items.some(
          (item) => item.publication_id === publicationId,
        )
      )
        return;
      const operation = begin();
      if (!operation) return;
      publish({ ...snapshot, saving: true, error: null });
      let committed = false;
      try {
        const result = await audiobookApi.selectTranscript(
          bookId!,
          trackId!,
          {
            source_revision: snapshot.page.source_revision,
            publication_id: publicationId,
            expected_publication_id: snapshot.page.selected_publication_id,
          },
          { signal: operation.signal },
        );
        if (!operation.isCurrent()) return;
        if (
          result.book_id !== bookId ||
          result.track_id !== trackId ||
          result.source_revision !== snapshot.page.source_revision ||
          result.selected.publication_id !== publicationId
        )
          throw new Error("invalid_transcript_selection");
        committed = true;
        await refresh.current(result, operation);
        if (operation.isCurrent()) close();
      } catch (error) {
        if (!operation.isCurrent()) return;
        // Retry always reads a fresh list/basis; it never replays this mutation.
        publish({
          ...snapshot,
          saving: false,
          page: null,
          error: committed
            ? "refresh"
            : error instanceof ApiError && error.status === 409
              ? "conflict"
              : error instanceof ApiError &&
                  [401, 403, 404, 410].includes(error.status)
                ? "unavailable"
                : "selection",
        });
      }
    },
    [begin, bookId, close, owner, publish, trackId],
  );
  const visible = state?.owner === owner && allowed ? state : null;
  return {
    data: {
      available: allowed,
      open: visible?.open ?? false,
      loading: visible?.loading ?? false,
      saving: visible?.saving ?? false,
      error: visible?.error ?? null,
      page: visible?.page ?? null,
      canBack: Boolean(visible?.back.length && !visible.error),
      canNext: Boolean(visible?.page?.next_cursor && !visible.error),
    },
    actions: { open, close, retry, next, back, choose },
  };
}
export type AudiobookTranscriptChoicesModel = ReturnType<
  typeof useAudiobookTranscriptChoices
>;
