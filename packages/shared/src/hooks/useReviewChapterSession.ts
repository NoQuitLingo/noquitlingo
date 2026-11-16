import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  authService,
  type ReviewWorkspaceEntry,
  type ReviewWorkspaceScope,
} from "@lumoralingo/api";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import { LocalDataError } from "../localData/contracts";
import { getLocalDataRuntime, readLocalResource } from "../localData/runtime";
import { reviewWorkspaceResource } from "../localData/features/reviewWorkspace";
import { useCacheAdmission } from "./useCacheAdmission";
import { useReviewBrowseReadModel } from "./useReviewBrowseReadModel";
import { localInputDigest } from "../localData/identity";
import { projectedRecord, readRecord } from "../localData/records";

const taskCycleKey = (task: ReviewWorkspaceEntry["task"]) =>
  `${task.key}@${task.cycle ?? 0}`;

/** Coordinates locations and domain owners; never computes or saves a rating. */
export function useReviewChapterSession({
  cache,
  request,
  scope,
  initialTaskKey,
  initialEntryId,
  initialUnitId,
}: {
  cache: ClientReadCache;
  request?: NavigationRequest;
  scope: ReviewWorkspaceScope;
  initialTaskKey?: string;
  initialEntryId?: string;
  initialUnitId?: string;
}) {
  const admission = useCacheAdmission(cache);
  const identity = JSON.stringify([scope, admission.scope, admission.epoch]);
  const [selection, setSelection] = useState<{
    identity: string;
    entry: ReviewWorkspaceEntry;
    explicit: boolean;
  } | null>(null);
  const [finished, setFinished] = useState<{
    identity: string;
    keys: Set<string>;
  }>({ identity, keys: new Set() });
  const [endIdentity, setEndIdentity] = useState<string | null>(null);
  const [advancing, setAdvancing] = useState(false);
  const [advanceFailure, setAdvanceFailure] = useState<{
    identity: string;
    error: unknown;
  } | null>(null);
  const [restored, setRestored] = useState<{
    identity: string;
    entryId?: string;
    taskKey?: string;
  } | null>(null);
  const checkpointId = `review:selection:${localInputDigest(scope)}`;
  useEffect(() => {
    let cancelled = false;
    const runtime = getLocalDataRuntime(cache);
    if (!runtime) {
      setRestored({ identity });
      return;
    }
    void runtime
      .context()
      .then(async (context) => {
        const saved = (
          await readRecord(context, "resource-snapshots", checkpointId)
        )?.value as { entryId?: string; taskKey?: string } | undefined;
        if (!cancelled && !context.signal.aborted)
          setRestored({
            identity,
            entryId: saved?.entryId,
            taskKey: saved?.taskKey,
          });
      })
      .catch(() => {
        if (!cancelled) setRestored({ identity });
      });
    return () => {
      cancelled = true;
    };
  }, [cache, identity, checkpointId]);
  const entries = useReviewBrowseReadModel({
    cache,
    request,
    scope,
    view: "entries",
  });
  const completedCycles = useMemo(
    () => (finished.identity === identity ? finished.keys : new Set<string>()),
    [finished, identity],
  );
  const waitingForCheckpoint =
    !initialEntryId && !initialTaskKey && restored?.identity !== identity;
  const preferredEntry =
    initialEntryId ??
    (!initialTaskKey && restored?.identity === identity
      ? restored.entryId
      : undefined);
  const preferredTask =
    initialTaskKey ??
    (restored?.identity === identity ? restored.taskKey : undefined);
  const preferred = preferredEntry
    ? entries.data.items.find((entry) => entry.id === preferredEntry)
    : preferredTask
      ? entries.data.items.find((entry) => entry.task.key === preferredTask)
      : undefined;
  const selected =
    selection?.identity === identity ? selection.entry : undefined;
  const invalidSelection =
    !selected &&
    Boolean(
      (preferred &&
        ((initialTaskKey && preferred.task.key !== initialTaskKey) ||
          (initialUnitId && preferred.task.unit_id !== initialUnitId))) ||
      (initialUnitId && scope.unit_id && initialUnitId !== scope.unit_id) ||
      (!preferred &&
        (initialEntryId || initialTaskKey) &&
        !entries.data.isLoading &&
        !entries.data.isRefreshing &&
        entries.data.version &&
        !entries.data.hasMore),
    );
  const current =
    selected ??
    (waitingForCheckpoint || invalidSelection
      ? undefined
      : (preferred ??
        ((preferredEntry || preferredTask) && entries.data.hasMore
          ? undefined
          : (entries.data.items.find(
              (entry) =>
                entry.task.eligible &&
                !completedCycles.has(taskCycleKey(entry.task)),
            ) ?? entries.data.items[0]))));
  useEffect(() => {
    // Once admitted, selection belongs to the coordinator. Queue eligibility can
    // change as soon as an answer commits, before its continuation finishes.
    if (current && !selected)
      setSelection({
        identity,
        entry: current,
        explicit: Boolean(initialEntryId),
      });
  }, [current, selected, identity, initialEntryId]);
  useEffect(() => {
    if (!preferred && (preferredEntry || preferredTask) && entries.data.hasMore)
      entries.actions.loadMore();
  }, [
    preferred,
    preferredEntry,
    preferredTask,
    entries.data.hasMore,
    entries.actions.loadMore,
  ]);
  useEffect(() => {
    if (!current || waitingForCheckpoint) return;
    const runtime = getLocalDataRuntime(cache);
    void runtime
      ?.context()
      .then((context) =>
        context.commit({
          origin: "local",
          upserts: [
            projectedRecord("resource-snapshots", checkpointId, {
              entryId: current.id,
              taskKey: current.task.key,
            }),
          ],
        }),
      )
      .catch(() => undefined);
  }, [cache, checkpointId, current?.id, current?.task.key]);
  const agenda = useReviewBrowseReadModel({
    cache,
    request,
    scope: { ...scope, unit_id: current?.task.unit_id ?? initialUnitId },
    view: "entries",
    enabled: Boolean(current),
  });
  const taskEntries = useMemo(
    () => [
      ...new Map(
        agenda.data.items.map((entry) => [entry.task.key, entry]),
      ).values(),
    ],
    [agenda.data.items],
  );
  const completedKeys = useMemo(
    () =>
      new Set(
        [...entries.data.items, ...taskEntries, ...(current ? [current] : [])]
          .filter((entry) => completedCycles.has(taskCycleKey(entry.task)))
          .map((entry) => entry.task.key),
      ),
    [entries.data.items, taskEntries, current, completedCycles],
  );
  const taskIndex = taskEntries.findIndex(
    (entry) => entry.task.key === current?.task.key,
  );
  const selectionRef = useRef({
    identity,
    id: current?.id,
    cycle: current?.task.cycle,
    generation: 0,
  });
  if (
    selectionRef.current.identity !== identity ||
    selectionRef.current.id !== current?.id ||
    selectionRef.current.cycle !== current?.task.cycle
  ) {
    selectionRef.current = {
      identity,
      id: current?.id,
      cycle: current?.task.cycle,
      generation: selectionRef.current.generation + 1,
    };
  }
  useEffect(() => {
    if (
      current &&
      agenda.data.hasMore &&
      (taskIndex < 0 || taskIndex === taskEntries.length - 1)
    )
      agenda.actions.loadMore();
  }, [
    current?.id,
    taskIndex,
    taskEntries.length,
    agenda.data.hasMore,
    agenda.actions.loadMore,
  ]);
  const select = useCallback(
    (entry: ReviewWorkspaceEntry) => {
      selectionRef.current.generation++;
      setSelection({ identity, entry, explicit: true });
      setEndIdentity(null);
      setAdvanceFailure(null);
    },
    [identity],
  );
  const advance = useCallback(async () => {
    if (!current) return;
    const runtime = getLocalDataRuntime(cache);
    if (!runtime) throw new LocalDataError("missing");
    const owner = runtime.getAdmission();
    const admitted = authService.captureLocalAdmissionGuard();
    const sameAdmission = () => {
      const now = runtime.getAdmission();
      return (
        admitted() && now?.scope === owner?.scope && now?.epoch === owner?.epoch
      );
    };
    const selectionGeneration = selectionRef.current.generation;
    const isCurrent = () =>
      sameAdmission() &&
      selectionRef.current.generation === selectionGeneration;
    const excluded = new Set(completedCycles).add(taskCycleKey(current.task));
    // Acceptance belongs to the caller's domain action. A failed next read keeps
    // this evidence so retry advances without answering the previous task again.
    setFinished({ identity, keys: excluded });
    setAdvanceFailure(null);
    setAdvancing(true);
    try {
      // Selection is not write authority. Reuse the loaded chapter agenda for
      // immediate same-reader navigation; the target owner still validates the
      // next attempt before accepting help or completion. Do not refetch both
      // directory pages and full chapter state after every Continue.
      const nearby = taskEntries.find(
        (entry) =>
          entry.task.eligible && !excluded.has(taskCycleKey(entry.task)),
      );
      if (nearby && isCurrent()) {
        setSelection({ identity, entry: nearby, explicit: false });
        setEndIdentity(null);
        return;
      }
      if (!runtime.canSynchronize()) {
        // Browsing retains entries in 40-item pages. Reuse that exact identity:
        // a direct chapter visit need not have prepared a separate tasks resource.
        for (let size = 40; ; size += 40) {
          const page = await readLocalResource(
            runtime,
            reviewWorkspaceResource(request, "entries", scope, size, 40),
            { localOnly: true },
          );
          if (!isCurrent()) throw new LocalDataError("retired");
          const entry = page.items.find(
            (item) =>
              item.task.eligible && !excluded.has(taskCycleKey(item.task)),
          );
          if (entry) {
            setSelection({ identity, entry, explicit: false });
            setEndIdentity(null);
            return;
          }
          if (!page.hasMore) {
            setEndIdentity(identity);
            return;
          }
          if (page.items.length < size) throw new LocalDataError("missing");
        }
      }
      for (let size = 100; ; size += 100) {
        const taskResource = reviewWorkspaceResource(
          request,
          "tasks",
          scope,
          size,
          100,
        );
        if (runtime.canSynchronize())
          await runtime.synchronize(taskResource, true);
        const tasks = await readLocalResource(runtime, taskResource, {
          localOnly: true,
        });
        if (!isCurrent()) throw new LocalDataError("retired");
        const next = tasks.items.find(
          (task) => task.eligible && !excluded.has(taskCycleKey(task)),
        );
        if (!next && tasks.hasMore) {
          if (tasks.items.length < size) throw new LocalDataError("missing");
          continue;
        }
        if (!next) {
          setEndIdentity(identity);
          return;
        }
        for (let entryWindow = 40; ; entryWindow += 40) {
          const entryResource = reviewWorkspaceResource(
            request,
            "entries",
            {
              ...scope,
              unit_id: next.unit_id,
            },
            entryWindow,
            40,
          );
          if (runtime.canSynchronize())
            await runtime.synchronize(entryResource, true);
          const page = await readLocalResource(runtime, entryResource, {
            localOnly: true,
          });
          if (!isCurrent()) throw new LocalDataError("retired");
          const entry = page.items.find((item) => item.task.key === next.key);
          if (entry) {
            setSelection({ identity, entry, explicit: false });
            setEndIdentity(null);
            return;
          }
          if (!page.hasMore || page.items.length < entryWindow)
            throw new LocalDataError("missing");
        }
      }
    } catch (error) {
      if (isCurrent()) setAdvanceFailure({ identity, error });
      throw error;
    } finally {
      if (sameAdmission()) setAdvancing(false);
    }
  }, [cache, request, scope, current, completedCycles, taskEntries, identity]);
  return {
    data: {
      ...entries.data,
      current,
      completedKeys,
      currentCompleted: Boolean(
        current && completedCycles.has(taskCycleKey(current.task)),
      ),
      advancing,
      advanceError:
        advanceFailure?.identity === identity ? advanceFailure.error : null,
      invalidSelection,
      items: current ? agenda.data.items : entries.data.items,
      hasMore: current ? agenda.data.hasMore : entries.data.hasMore,
      error: entries.data.error ?? agenda.data.error,
      previousTask: taskIndex > 0 ? taskEntries[taskIndex - 1] : undefined,
      nextTask: taskIndex >= 0 ? taskEntries[taskIndex + 1] : undefined,
      isLoading: entries.data.isLoading || waitingForCheckpoint,
      completed: endIdentity === identity,
      explicitSelection:
        selection?.identity === identity
          ? selection.explicit
          : Boolean(initialEntryId),
    },
    actions: {
      ...entries.actions,
      loadMore: current ? agenda.actions.loadMore : entries.actions.loadMore,
      refresh: async () => {
        await Promise.all([
          entries.actions.refresh(),
          agenda.actions.refresh(),
        ]);
      },
      select,
      advance,
    },
  };
}
