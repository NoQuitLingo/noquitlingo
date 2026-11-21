import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  authService,
  type ReviewWorkspaceEntry,
  type ReviewWorkspaceScope,
} from "@lumoralingo/api";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import {
  getPodcastReviewClipId,
  resolveReviewWorkspaceTask,
  useReviewBrowseReadModel,
} from "./useReviewBrowseReadModel";
import { PodcastReviewScopeConflict } from "../localData/features/podcastClips";
import {
  usePodcastReview,
  type PodcastReviewOutcome,
} from "./usePodcastReview";

type PodcastReviewEntry = ReviewWorkspaceEntry & {
  task: ReviewWorkspaceEntry["task"] & {
    kind: "podcast_clip";
    item_id: number;
  };
};

/** One episode surface, two original scheduling owners, independent playback selection. */
export function usePodcastEpisodeReview({
  cache,
  request,
  episodeId,
  initialClipId,
  query,
  scope,
}: {
  cache: ClientReadCache;
  request?: NavigationRequest;
  episodeId: number;
  initialClipId?: number;
  query?: string;
  scope?: ReviewWorkspaceScope;
}) {
  const entries = useReviewBrowseReadModel({
    cache,
    request,
    view: "entries",
    scope: { category: "podcast", unit_id: `episode:${episodeId}`, query },
  });
  const due = usePodcastReview({
    queueKind: "due",
    episodeId,
    autoStart: false,
  });
  const fresh = usePodcastReview({
    queueKind: "new",
    episodeId,
    autoStart: false,
  });
  const [selected, setSelected] = useState<number | undefined>(initialClipId);
  const [scopeFinished, setScopeFinished] = useState(false);
  const [scopeError, setScopeError] = useState<unknown>(null);
  const [continuing, setContinuing] = useState(false);
  const continuationFlight = useRef(false);
  const generation = useRef(0);
  useEffect(() => {
    setScopeFinished(false);
    setScopeError(null);
    setContinuing(false);
    return () => {
      generation.current++;
    };
  }, [episodeId, scope?.source_id, scope?.query]);
  useEffect(() => {
    setSelected(initialClipId);
  }, [episodeId, initialClipId]);
  const seenStart = useRef(new Set<string>());
  const [starting, setStarting] = useState(false);
  const retryFlight = useRef(false);
  const [retrying, setRetrying] = useState(false);
  const [completedHere, setCompletedHere] = useState<Set<number>>(
    () => new Set(),
  );
  const [continueFrom, setContinueFrom] = useState<number | null>(null);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const [assistance, setAssistance] = useState<
    Record<number, Record<string, boolean>>
  >({});
  const items = useMemo(
    () =>
      entries.data.items.filter(
        (entry): entry is PodcastReviewEntry =>
          getPodcastReviewClipId(entry.task) !== null,
      ),
    [entries.data.items],
  );
  const current =
    items.find((item) => item.task.item_id === selected) ??
    (!selected ? items[0] : undefined);
  const owner = current?.task.queue_kind === "due" ? due : fresh;
  const membership = owner.data.items.find(
    (item) => item.clip.id === current?.task.item_id,
  );
  const select = useCallback((entry: ReviewWorkspaceEntry) => {
    const clipId = getPodcastReviewClipId(entry.task);
    if (clipId === null) return;
    setContinueFrom(null);
    setSelected(clipId);
  }, []);
  useEffect(() => {
    if (selected && !current && entries.data.hasMore)
      entries.actions.loadMore();
  }, [selected, current, entries.data.hasMore, entries.actions.loadMore]);
  useEffect(() => {
    if (membership && owner.data.currentItem?.id !== membership.id)
      owner.actions.select(membership.id);
  }, [membership, owner.actions.select, owner.data.currentItem?.id]);
  const prepare = useCallback(async () => {
    if (
      !current?.task.eligible ||
      owner.data.loading ||
      owner.data.submitting ||
      starting
    )
      return;
    setStarting(true);
    try {
      await owner.actions.start(
        current.task.queue_kind ?? "new",
        current.task.item_id,
      );
    } finally {
      setStarting(false);
    }
  }, [
    current,
    owner.actions.start,
    owner.data.loading,
    owner.data.submitting,
    starting,
  ]);
  useEffect(() => {
    if (
      !current?.task.eligible ||
      owner.data.loading ||
      owner.data.error ||
      starting ||
      membership
    )
      return;
    if (
      owner.data.session?.status === "active" &&
      owner.data.items.some((item) => item.status === "pending")
    )
      return;
    const key = `${current.task.queue_kind}:${current.task.item_id}`;
    if (seenStart.current.has(key)) return;
    seenStart.current.add(key);
    void prepare();
  }, [
    current,
    owner.data.loading,
    owner.data.error,
    owner.data.session,
    owner.data.items,
    membership,
    starting,
    prepare,
  ]);
  const markAssistance = useCallback(
    (kind: string) => {
      if (current)
        setAssistance((previous) => ({
          ...previous,
          [current.task.item_id]: {
            ...previous[current.task.item_id],
            [kind]: true,
          },
        }));
    },
    [current?.task.item_id],
  );
  const answer = useCallback(
    async (outcome: PodcastReviewOutcome) => {
      if (
        !current ||
        !membership ||
        membership.status !== "pending" ||
        owner.data.currentItem?.id !== membership.id
      )
        return;
      const selectedAtStart = selectedRef.current;
      const result = await owner.actions.answer(
        outcome,
        assistance[current.task.item_id] ?? {},
      );
      if (!result) return;
      setCompletedHere((ids) => new Set([...ids, current.task.item_id]));
      if (selectedRef.current !== selectedAtStart) return;
      const pending = result.session.items.filter(
        (item) =>
          item.status === "pending" && item.clip.episode_id === episodeId,
      );
      const next =
        pending.find((item) => item.position > membership.position) ??
        pending[0];
      if (next) setSelected(next.clip.id);
      else setContinueFrom(current.task.item_id);
    },
    [
      current,
      membership,
      owner.actions.answer,
      owner.data.currentItem?.id,
      assistance,
      episodeId,
      items,
      due.data.items,
      fresh.data.items,
    ],
  );
  const answeredIds = useMemo(
    () =>
      new Set([
        ...completedHere,
        ...items
          .filter((entry) => {
            const items =
              entry.task.queue_kind === "due"
                ? due.data.items
                : fresh.data.items;
            return items.some(
              (item) =>
                item.clip.id === entry.task.item_id &&
                item.status === "answered",
            );
          })
          .map((entry) => entry.task.item_id),
      ]),
    [completedHere, items, due.data.items, fresh.data.items],
  );
  useEffect(() => {
    if (continueFrom == null) return;
    const next = items.find(
      (entry) => entry.task.eligible && !answeredIds.has(entry.task.item_id),
    );
    if (next) {
      setSelected(next.task.item_id);
      setContinueFrom(null);
    } else if (entries.data.hasMore) entries.actions.loadMore();
    else setContinueFrom(null);
  }, [
    continueFrom,
    items,
    entries.data.hasMore,
    entries.actions.loadMore,
    answeredIds,
  ]);
  const continueScope = useCallback(async () => {
    if (!scope || continuationFlight.current) return null;
    const admitted = authService.captureLocalAdmissionGuard();
    const epoch = generation.current;
    const current = () => admitted() && epoch === generation.current;
    continuationFlight.current = true;
    setContinuing(true);
    setScopeError(null);
    try {
      const task = await resolveReviewWorkspaceTask(cache, scope, {
        request,
        excludeUnits: new Set([`episode:${episodeId}`]),
        refresh: true,
      });
      if (!current()) return null;
      if (!task) {
        setScopeFinished(true);
        return null;
      }
      const clipId = getPodcastReviewClipId(task);
      if (clipId === null) throw new Error("invalid_podcast_review_task");
      setScopeFinished(false);
      return { ...task, item_id: clipId };
    } catch (error) {
      if (current()) setScopeError(error);
      return null;
    } finally {
      continuationFlight.current = false;
      if (current()) setContinuing(false);
    }
  }, [cache, request, scope, episodeId]);
  const scopeConflict =
    owner.data.error instanceof PodcastReviewScopeConflict
      ? owner.data.error.canRecover
        ? "recoverable"
        : "saved-answers"
      : null;
  const errorSource = scopeConflict
    ? "queue"
    : entries.data.error
      ? "entries"
      : owner.data.error
        ? "queue"
        : scopeError
          ? "continuation"
          : null;
  const retry = async () => {
    if (retryFlight.current || scopeConflict === "saved-answers") return;
    if (
      errorSource === "entries"
        ? entries.data.isRefreshing
        : owner.data.loading || owner.data.submitting || starting
    )
      return;

    retryFlight.current = true;
    setRetrying(true);
    try {
      if (errorSource === "entries") {
        await entries.actions.refresh();
      } else {
        if (current)
          seenStart.current.delete(
            `${current.task.queue_kind}:${current.task.item_id}`,
          );
        // Resume the owned session first. Automatic preparation can run again
        // once the owner is ready and only if no pending session was restored.
        await owner.actions.load(true);
      }
    } catch {
      // A retired admission can reject an explicit read. Its replacement owns
      // the next state; ordinary failures are exposed by the underlying model.
    } finally {
      retryFlight.current = false;
      setRetrying(false);
    }
  };
  return {
    data: {
      ...entries.data,
      items,
      current,
      clip: membership?.clip ?? current?.clip,
      loading: entries.data.isLoading,
      submitting: owner.data.submitting || starting,
      error: scopeConflict
        ? owner.data.error
        : (entries.data.error ?? owner.data.error ?? scopeError),
      errorSource,
      scopeConflict,
      retrying,
      selectionUnavailable:
        !entries.data.isLoading && !entries.data.hasMore && !current,
      scopeFinished,
      continuing,
      canContinueScope: Boolean(scope) && !scopeFinished,
      canAnswer:
        !owner.data.error &&
        membership?.status === "pending" &&
        owner.data.currentItem?.id === membership.id,
      answeredIds,
      completed:
        !entries.data.isLoading &&
        !entries.data.error &&
        Boolean(current) &&
        !entries.data.hasMore &&
        items.every(
          (entry) =>
            !entry.task.eligible || answeredIds.has(entry.task.item_id),
        ),
      needsPreparation: Boolean(
        current?.task.eligible && !membership && !owner.data.error,
      ),
    },
    actions: {
      ...entries.actions,
      select,
      continueScope,
      answer,
      markAssistance,
      prepare,
      retry,
    },
  };
}
