import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  authService,
  type PodcastReviewSessionResponse,
  type ReviewWorkspaceEntry,
  type ReviewWorkspaceScope,
} from "@noquitlingo/api";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import {
  getPodcastReviewClipId,
  resolveReviewWorkspaceTask,
  useReviewBrowseReadModel,
} from "./useReviewBrowseReadModel";
import { PodcastReviewScopeConflict } from "../localData/features/podcastClips";
import type { ReviewActivityItem } from "../utils/reviewActivityTracker";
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

const unconfirmedAnswerError = new Error("Unconfirmed podcast clip answer");

/** One episode surface, two original scheduling owners, independent playback selection. */
export function usePodcastEpisodeReview({
  cache,
  request,
  episodeId,
  initialClipId,
  resumePendingOnEntry = false,
  query,
  scope,
}: {
  cache: ClientReadCache;
  request?: NavigationRequest;
  episodeId: number;
  initialClipId?: number;
  resumePendingOnEntry?: boolean;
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
  const [unconfirmed, setUnconfirmed] = useState<{
    sessionId: string | number;
    queue: "new" | "due";
    itemId: number;
    clipId: number;
  } | null>(null);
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
  const owner =
    (unconfirmed?.queue ?? current?.task.queue_kind) === "due" ? due : fresh;
  const membership = owner.data.items.find(
    (item) => item.clip.id === current?.task.item_id,
  );
  const select = useCallback(
    (entry: ReviewWorkspaceEntry) => {
      const clipId = getPodcastReviewClipId(entry.task);
      if (clipId === null || unconfirmed) return;
      setContinueFrom(null);
      setSelected(clipId);
    },
    [unconfirmed],
  );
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
      unconfirmed ||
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
    unconfirmed,
    owner.data.loading,
    owner.data.submitting,
    starting,
  ]);
  const pending = owner.data.items.find((item) => item.status === "pending");
  // Episode entry may follow a restored pending item. A direct clip link
  // never changes which audio is being played (even if it is not gradeable).
  const resumeEntry =
    resumePendingOnEntry &&
    selected === undefined &&
    initialClipId === undefined &&
    !unconfirmed;
  const restoringQueues =
    resumeEntry && (due.data.loading || fresh.data.loading);
  const resumeClip =
    resumeEntry && !restoringQueues && membership?.status !== "pending"
      ? [due, fresh]
          .flatMap((queue) =>
            queue.data.session?.status === "active" ? queue.data.items : [],
          )
          .find(
            (item) =>
              item.status === "pending" &&
              items.some((entry) => entry.task.item_id === item.clip.id),
          )?.clip.id
      : undefined;
  useEffect(() => {
    if (resumeClip !== undefined)
      setSelected((previous) => previous ?? resumeClip);
  }, [resumeClip]);
  const startKey =
    current?.task.eligible &&
    !membership &&
    !unconfirmed &&
    !restoringQueues &&
    resumeClip === undefined &&
    !owner.data.error &&
    !(owner.data.session?.status === "active" && pending)
      ? `${current.task.queue_kind}:${current.task.item_id}`
      : null;
  const willStart = startKey !== null && !seenStart.current.has(startKey);
  useEffect(() => {
    if (!willStart || !startKey || starting || owner.data.loading) return;
    seenStart.current.add(startKey);
    void prepare();
  }, [willStart, startKey, starting, owner.data.loading, prepare]);
  const markAssistance = useCallback(
    (kind: string) => {
      if (current)
        setAssistance((previous) =>
          previous[current.task.item_id]?.[kind]
            ? previous
            : {
                ...previous,
                [current.task.item_id]: {
                  ...previous[current.task.item_id],
                  [kind]: true,
                },
              },
        );
    },
    [current?.task.item_id],
  );
  const advance = useCallback(
    (
      session: PodcastReviewSessionResponse,
      clipId: number,
      position: number,
    ) => {
      const pending = session.items.filter(
        (item) =>
          item.status === "pending" && item.clip.episode_id === episodeId,
      );
      const next =
        pending.find((item) => item.position > position) ?? pending[0];
      // With no explicit entry selection, a browse refresh can reorder items[0].
      // Keep the answered passage playable until there is an actual next task.
      setSelected(next?.clip.id ?? clipId);
      setContinueFrom(next ? null : clipId);
    },
    [episodeId],
  );
  const answer = useCallback(
    async (outcome: PodcastReviewOutcome) => {
      if (
        unconfirmed ||
        !owner.data.session ||
        !current ||
        !membership ||
        membership.status !== "pending" ||
        owner.data.currentItem?.id !== membership.id
      )
        return;
      const admitted = authService.captureLocalAdmissionGuard();
      const epoch = generation.current;
      const selectedAtStart = selectedRef.current;
      const result = await owner.actions.answer(
        outcome,
        assistance[current.task.item_id] ?? {},
      );
      if (!admitted() || epoch !== generation.current) return null;
      if (!result) {
        // A missing return value is not proof the write failed. Re-read this
        // exact membership, not a different queue's current pending item.
        setUnconfirmed({
          sessionId: owner.data.session.id,
          queue: owner.data.session.queue_kind,
          itemId: membership.id,
          clipId: current.task.item_id,
        });
        setSelected(current.task.item_id);
        return null;
      }
      setCompletedHere((ids) => new Set([...ids, current.task.item_id]));
      if (selectedRef.current === selectedAtStart)
        advance(result.session, current.task.item_id, membership.position);
      return result;
    },
    [
      current,
      membership,
      owner.actions.answer,
      owner.data.currentItem?.id,
      assistance,
      owner.data.session,
      unconfirmed,
      advance,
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
  const continueScope = useCallback(
    async (onFailure?: () => void) => {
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
        if (current()) {
          setScopeError(error);
          onFailure?.();
        }
        return null;
      } finally {
        continuationFlight.current = false;
        if (current()) setContinuing(false);
      }
    },
    [cache, request, scope, episodeId],
  );
  const scopeConflict =
    owner.data.error instanceof PodcastReviewScopeConflict
      ? owner.data.error.canRecover
        ? "recoverable"
        : "saved-answers"
      : null;
  const errorSource =
    scopeConflict || unconfirmed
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
      if (unconfirmed && !scopeConflict) {
        const admitted = authService.captureLocalAdmissionGuard();
        const epoch = generation.current;
        const session = await owner.actions.load(false, unconfirmed.sessionId);
        if (
          !admitted() ||
          epoch !== generation.current ||
          session?.id !== unconfirmed.sessionId ||
          session.queue_kind !== unconfirmed.queue
        )
          return;
        const item = session.items.find(
          (i) =>
            i.id === unconfirmed.itemId &&
            i.clip.id === unconfirmed.clipId &&
            i.clip.episode_id === episodeId,
        );
        if (!item || (item.status !== "answered" && item.status !== "pending"))
          return;
        if (item.status === "answered") {
          setCompletedHere((ids) => new Set([...ids, item.clip.id]));
          advance(session, item.clip.id, item.position);
        }
        setUnconfirmed(null);
      } else if (errorSource === "entries") {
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
  const canAnswer =
    !unconfirmed &&
    !owner.data.error &&
    membership?.status === "pending" &&
    owner.data.currentItem?.id === membership.id;
  const restoringPendingClip = restoringQueues || resumeClip !== undefined;
  const activeReviewSession =
    canAnswer &&
    !restoringPendingClip &&
    !entries.data.error &&
    owner.data.session?.status === "active"
      ? owner.data.session
      : null;
  const reviewActivityItem = useMemo<ReviewActivityItem | null>(
    () =>
      activeReviewSession && membership
        ? {
            reviewKind: "podcast_clip",
            reviewItemId: String(membership.clip.id),
            reviewMode: activeReviewSession.queue_kind,
            sourceType: "podcast",
            sourceId: `podcast:${episodeId}`,
            reviewSessionId: String(activeReviewSession.id),
          }
        : null,
    [activeReviewSession, episodeId, membership],
  );
  return {
    data: {
      ...entries.data,
      items,
      current,
      // Session membership owns the grade and the exact asset being played. A
      // refreshed browse projection may restore missing text for that same asset.
      clip:
        membership &&
        !membership.clip.transcript?.trim() &&
        current?.clip?.transcript?.trim() &&
        current.clip.asset_sha256 === membership.clip.asset_sha256 &&
        current.clip.asset_id === membership.clip.asset_id
          ? current.clip
          : (membership?.clip ?? current?.clip),
      loading: entries.data.isLoading,
      restoringPendingClip,
      submitting: owner.data.submitting || starting,
      preparing: owner.data.loading || starting,
      autoPreparing:
        restoringQueues ||
        resumeClip !== undefined ||
        owner.data.loading ||
        starting ||
        willStart,
      answeredHere: completedHere.size > 0,
      needsAnswerCheck: Boolean(unconfirmed),
      hasStartedReview: Boolean(owner.data.session) || completedHere.size > 0,
      error: scopeConflict
        ? owner.data.error
        : (entries.data.error ??
          owner.data.error ??
          scopeError ??
          (unconfirmed ? unconfirmedAnswerError : null)),
      errorSource,
      scopeConflict,
      retrying,
      selectionUnavailable:
        !entries.data.isLoading && !entries.data.hasMore && !current,
      scopeFinished,
      continuing,
      canContinueScope: Boolean(scope) && !scopeFinished,
      canAnswer,
      reviewActivityItem,
      answeredIds,
      completed:
        !unconfirmed &&
        !entries.data.isLoading &&
        !entries.data.error &&
        Boolean(current) &&
        !entries.data.hasMore &&
        items.every(
          (entry) =>
            !entry.task.eligible || answeredIds.has(entry.task.item_id),
        ),
      needsPreparation: Boolean(
        current?.task.eligible &&
        !membership &&
        !owner.data.error &&
        !unconfirmed,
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
