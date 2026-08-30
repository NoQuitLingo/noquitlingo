import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  podcastReviewApi,
  type PodcastReviewInventoryResponse,
  type PodcastReviewSessionResponse,
} from "@lumoralingo/api";

export type PodcastReviewQueueKind = "new" | "due";
export type PodcastReviewOutcome = "understood" | "still_unclear";

export interface UsePodcastReviewOptions {
  queueKind?: PodcastReviewQueueKind;
  sessionId?: number | null;
  autoStart?: boolean;
  limit?: number;
}

export function usePodcastReview(options: UsePodcastReviewOptions = {}) {
  const [inventory, setInventory] =
    useState<PodcastReviewInventoryResponse | null>(null);
  const [session, setSession] = useState<PodcastReviewSessionResponse | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const requestIdRef = useRef(0);

  const refreshInventory = useCallback(async () => {
    const value = await podcastReviewApi.getInventory();
    setInventory(value);
    return value;
  }, []);

  const load = useCallback(async () => {
    const requestId = ++requestIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const inventoryValue = await podcastReviewApi.getInventory();
      let sessionValue: PodcastReviewSessionResponse | null = null;
      if (options.sessionId) {
        sessionValue = await podcastReviewApi.getSession(options.sessionId);
      } else if (options.autoStart && options.queueKind) {
        const queueCount =
          options.queueKind === "new"
            ? inventoryValue.new_count
            : inventoryValue.due_count;
        if (queueCount > 0) {
          sessionValue = await podcastReviewApi.startSession(
            options.queueKind,
            options.limit ?? 20,
          );
        }
      }
      if (requestId !== requestIdRef.current) return null;
      setInventory(inventoryValue);
      setSession(sessionValue);
      return sessionValue;
    } catch (loadError) {
      if (requestId === requestIdRef.current) setError(loadError);
      return null;
    } finally {
      if (requestId === requestIdRef.current) setLoading(false);
    }
  }, [options.autoStart, options.limit, options.queueKind, options.sessionId]);

  useEffect(() => {
    void load();
    return () => {
      requestIdRef.current += 1;
    };
  }, [load]);

  const currentItem = useMemo(
    () => session?.items.find((item) => item.status === "pending") ?? null,
    [session],
  );

  const start = useCallback(
    async (queueKind: PodcastReviewQueueKind) => {
      setLoading(true);
      setError(null);
      try {
        const value = await podcastReviewApi.startSession(
          queueKind,
          options.limit ?? 20,
        );
        setSession(value);
        return value;
      } catch (startError) {
        setError(startError);
        return null;
      } finally {
        setLoading(false);
      }
    },
    [options.limit],
  );

  const answer = useCallback(
    async (
      outcome: PodcastReviewOutcome,
      assistance: Record<string, boolean> = {},
    ) => {
      if (!session || !currentItem || submitting) return null;
      setSubmitting(true);
      setError(null);
      try {
        const value = await podcastReviewApi.answer(
          session.id,
          currentItem.id,
          { outcome, assistance },
        );
        setSession(value.session);
        await refreshInventory();
        return value;
      } catch (answerError) {
        setError(answerError);
        return null;
      } finally {
        setSubmitting(false);
      }
    },
    [currentItem, refreshInventory, session, submitting],
  );

  return {
    data: {
      inventory,
      session,
      currentItem,
      loading,
      submitting,
      error,
      completed: session?.status === "completed",
    },
    actions: {
      load,
      refreshInventory,
      start,
      answer,
    },
  };
}
