import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  podcastReviewApi,
  authService,
  getLocalPodcastClipAccess,
  type PodcastReviewInventoryResponse,
  type PodcastReviewSessionResponse,
} from "@lumoralingo/api";
import { LocalDataError } from "../localData/contracts";

export type PodcastReviewQueueKind = "new" | "due";
export type PodcastReviewOutcome = "understood" | "still_unclear";

export interface UsePodcastReviewOptions {
  queueKind?: PodcastReviewQueueKind;
  sessionId?: string | number | null;
  autoStart?: boolean;
  limit?: number;
  episodeId?: number;
  preferredClipId?: number;
}

const captureReviewGuard = () =>
  getLocalPodcastClipAccess()
    ? authService.captureLocalAdmissionGuard()
    : authService.captureRuntimeGuard();

export function usePodcastReview(options: UsePodcastReviewOptions = {}) {
  const [inventory, setInventory] =
    useState<PodcastReviewInventoryResponse | null>(null);
  const [session, setSession] = useState<PodcastReviewSessionResponse | null>(
    null,
  );
  const [selectedItemId, setSelectedItemId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const requestIdRef = useRef(0);
  const busyRef = useRef<number | null>(null);
  const observationErrorRef = useRef<unknown>(null);

  const refreshInventory = useCallback(async () => {
    const guard = captureReviewGuard();
    const requestId = requestIdRef.current;
    const value = await podcastReviewApi.getInventory();
    if (guard() && requestId === requestIdRef.current) setInventory(value);
    return value;
  }, []);

  const load = useCallback(
    async (retry = false, exactSessionId?: string | number) => {
      const requestId = ++requestIdRef.current;
      const guard = captureReviewGuard();
      const current = () => guard() && requestId === requestIdRef.current;
      busyRef.current = requestId;
      setLoading(true);
      setSubmitting(false);
      setError(null);
      try {
        const local = getLocalPodcastClipAccess();
        if (retry && local) {
          const queues = options.queueKind
            ? [options.queueKind]
            : (["new", "due"] as const);
          for (const queue of queues) {
            if (options.episodeId) await local.retry(queue, options.episodeId);
            else await local.retry(queue);
          }
        }
        if (!current()) return null;
        let sessionValue: PodcastReviewSessionResponse | null = null;
        const id = exactSessionId ?? options.sessionId;
        if (id != null) {
          // A completed session may no longer have an active pointer.
          sessionValue = await podcastReviewApi.getSession(id);
        } else if (
          (options.autoStart || options.episodeId) &&
          options.queueKind &&
          local
        ) {
          sessionValue = await local.resume(
            options.queueKind,
            options.episodeId,
          );
        }
        if (!current()) return null;
        // Session evidence survives an empty or unavailable queue snapshot. Restore
        // it without making inventory acquisition a prerequisite for continuing.
        if (sessionValue) {
          setSession(sessionValue);
          void refreshInventory().catch(() => undefined);
          return sessionValue;
        }
        const inventoryValue = await podcastReviewApi.getInventory();
        if (!current()) return null;
        if (options.autoStart && options.queueKind) {
          const count =
            options.queueKind === "new"
              ? inventoryValue.new_count
              : inventoryValue.due_count;
          if (count > 0) {
            sessionValue = await podcastReviewApi.startSession(
              options.queueKind,
              options.limit ?? 20,
              options.episodeId,
              options.preferredClipId,
            );
          }
        }
        if (!current()) return null;
        setInventory(inventoryValue);
        setSession(sessionValue);
        return sessionValue;
      } catch (loadError) {
        if (current()) setError(loadError);
        return null;
      } finally {
        if (busyRef.current === requestId) busyRef.current = null;
        if (current()) setLoading(false);
      }
    },
    [
      options.autoStart,
      options.limit,
      options.queueKind,
      options.sessionId,
      options.episodeId,
      options.preferredClipId,
      refreshInventory,
    ],
  );

  useEffect(() => {
    void load();
    return () => {
      requestIdRef.current += 1;
      busyRef.current = null;
    };
  }, [load]);

  const sessionId = session?.id;
  useEffect(() => {
    const local = getLocalPodcastClipAccess();
    if (!local) return;
    let observation = 0;
    let disposed = false;
    const observe = () => {
      if (busyRef.current !== null) return;
      const currentObservation = ++observation;
      const requestId = requestIdRef.current;
      const guard = captureReviewGuard();
      const publish = () =>
        !disposed &&
        guard() &&
        currentObservation === observation &&
        requestId === requestIdRef.current &&
        busyRef.current === null;
      void Promise.allSettled([
        local.inventory({ localOnly: true }),
        sessionId ? local.session(sessionId) : Promise.resolve(null),
      ]).then(([inventoryResult, sessionResult]) => {
        if (!publish()) return;
        if (inventoryResult.status === "fulfilled")
          setInventory(inventoryResult.value);
        if (sessionResult.status === "fulfilled") {
          if (sessionResult.value) setSession(sessionResult.value);
          const previous = observationErrorRef.current;
          if (previous) {
            setError((value: unknown) => (value === previous ? null : value));
            observationErrorRef.current = null;
          }
        } else if (
          sessionResult.reason instanceof LocalDataError &&
          ["restricted", "conflict", "retired"].includes(
            sessionResult.reason.code,
          )
        ) {
          observationErrorRef.current = sessionResult.reason;
          setError(sessionResult.reason);
        }
        // A temporary inventory or storage read failure cannot withdraw an
        // admitted session or turn a successfully saved answer into a failure.
      });
    };
    const unsubscribe = local.subscribe((change) => {
      if (disposed) return;
      if (change === "scope") {
        observation++;
        requestIdRef.current++;
        busyRef.current = null;
        observationErrorRef.current = null;
        setInventory(null);
        setSession(null);
        setError(null);
        setSubmitting(false);
        void load();
      } else observe();
    });
    // Close the gap between the action's last read/commit and this subscription.
    observe();
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [sessionId, loading, submitting, load]);

  const scopedItems = useMemo(
    () =>
      session?.items.filter(
        (item) =>
          !options.episodeId || item.clip.episode_id === options.episodeId,
      ) ?? [],
    [session, options.episodeId],
  );
  const currentItem = useMemo(
    () =>
      scopedItems.find((item) => item.id === selectedItemId) ??
      scopedItems.find((item) => item.status === "pending") ??
      (options.episodeId ? scopedItems.at(-1) : null) ??
      null,
    [scopedItems, selectedItemId, options.episodeId],
  );
  const select = useCallback(
    (itemId: number) => {
      if (
        busyRef.current === null &&
        scopedItems.some((item) => item.id === itemId)
      )
        setSelectedItemId(itemId);
    },
    [scopedItems],
  );

  const start = useCallback(
    async (queueKind: PodcastReviewQueueKind, preferredClipId?: number) => {
      if (busyRef.current !== null) return null;
      const requestId = ++requestIdRef.current;
      const guard = captureReviewGuard();
      const current = () => guard() && requestId === requestIdRef.current;
      busyRef.current = requestId;
      setLoading(true);
      setError(null);
      try {
        const value = await podcastReviewApi.startSession(
          queueKind,
          options.limit ?? 20,
          options.episodeId,
          preferredClipId ?? options.preferredClipId,
        );
        if (!current()) return null;
        setSession(value);
        return value;
      } catch (startError) {
        if (current()) setError(startError);
        return null;
      } finally {
        if (busyRef.current === requestId) busyRef.current = null;
        if (current()) setLoading(false);
      }
    },
    [options.limit, options.episodeId, options.preferredClipId],
  );

  const answer = useCallback(
    async (
      outcome: PodcastReviewOutcome,
      assistance: Record<string, boolean> = {},
    ) => {
      if (
        !session ||
        !currentItem ||
        currentItem.status !== "pending" ||
        busyRef.current !== null
      )
        return null;
      const requestId = ++requestIdRef.current;
      const guard = captureReviewGuard();
      const current = () => guard() && requestId === requestIdRef.current;
      busyRef.current = requestId;
      setSubmitting(true);
      setError(null);
      try {
        const value = await podcastReviewApi.answer(
          session.id,
          currentItem.id,
          { outcome, assistance },
        );
        if (!current()) return null;
        setSession(value.session);
        const eligible = value.session.items.filter(
          (item) =>
            !options.episodeId || item.clip.episode_id === options.episodeId,
        );
        const next =
          eligible.find(
            (item) =>
              item.status === "pending" && item.position > currentItem.position,
          ) ?? eligible.find((item) => item.status === "pending");
        setSelectedItemId(
          next?.id ?? (options.episodeId ? currentItem.id : null),
        );
        void refreshInventory().catch(() => undefined);
        return value;
      } catch (answerError) {
        if (current()) setError(answerError);
        return null;
      } finally {
        if (busyRef.current === requestId) busyRef.current = null;
        if (current()) setSubmitting(false);
      }
    },
    [currentItem, refreshInventory, session, options.episodeId],
  );

  return {
    data: {
      inventory,
      session,
      currentItem,
      loading,
      submitting,
      error,
      items: scopedItems,
      completed: options.episodeId
        ? scopedItems.length > 0 &&
          scopedItems.every((item) => item.status === "answered")
        : session?.status === "completed",
    },
    actions: { load, refreshInventory, start, answer, select },
  };
}
