import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  authService,
  type ReviewWorkspaceEntry,
  type ReviewWorkspaceScope,
} from "@noquitlingo/api";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import { LocalDataError } from "../localData/contracts";
import { getLocalDataRuntime, readLocalResource } from "../localData/runtime";
import {
  loadedReviewRows,
  reviewMasteryKey,
  reviewWorkspaceResource,
} from "../localData/features/reviewWorkspace";
import {
  identifyLexicalItem,
  isLearningLanguage,
  type LearningLanguage,
} from "@noquitlingo/language-core";
import { masteryKey } from "../localData/features/vocabulary";
import { learningSubjectResource } from "../localData/features/learning";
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
  scope: inputScope,
  initialTaskKey,
  initialEntryId,
  initialUnitId,
  preload = false,
}: {
  cache: ClientReadCache;
  request?: NavigationRequest;
  scope: ReviewWorkspaceScope;
  initialTaskKey?: string;
  initialEntryId?: string;
  initialUnitId?: string;
  /** Warm only navigation and material, never an attempt or evidence. */
  preload?: boolean;
}) {
  const admission = useCacheAdmission(cache);
  const identity = JSON.stringify([
    inputScope,
    admission.scope,
    admission.epoch,
  ]);
  const scope = useMemo(() => inputScope, [identity]);
  const [selection, setSelection] = useState<{
    identity: string;
    entry: ReviewWorkspaceEntry;
    explicit: boolean;
  } | null>(null);
  const [visited, setVisited] = useState<{
    identity: string;
    completed: Set<string>;
    skipped: Set<string>;
    mastered: Set<string>;
  }>({
    identity,
    completed: new Set(),
    skipped: new Set(),
    mastered: new Set(),
  });
  const [end, setEnd] = useState<{
    identity: string;
    outcome: "completed" | "skipped";
  } | null>(null);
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
  // An explicit route already names the opening Unit. Resolve its target from
  // that agenda without paging across the entire toolbar selection. Advancement
  // still uses the original scope, including any other eligible Units.
  const openingScope =
    initialUnitId && !scope.unit_id && (initialTaskKey || initialEntryId)
      ? { ...scope, unit_id: initialUnitId }
      : scope;
  const entries = useReviewBrowseReadModel({
    cache,
    request,
    scope: openingScope,
    view: "entries",
  });
  const {
    completed: completedCycles,
    skipped: skippedCycles,
    mastered,
  } = useMemo(
    () =>
      visited.identity === identity
        ? visited
        : {
            completed: new Set<string>(),
            skipped: new Set<string>(),
            mastered: new Set<string>(),
          },
    [visited, identity],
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
  const explicitOpening = Boolean(initialEntryId || initialTaskKey);
  const needsMoreEntries =
    !selected &&
    !preferred &&
    Boolean(preferredEntry || preferredTask || !entries.data.items.length) &&
    entries.data.hasMore;
  const pagingSelection =
    needsMoreEntries && !entries.data.error && !entries.data.isDeferred;
  const isResolvingSelection =
    waitingForCheckpoint || entries.data.isSettling || pagingSelection;
  const selectionReadComplete =
    !isResolvingSelection &&
    !entries.data.error &&
    !entries.data.isDeferred &&
    entries.data.coverage === "complete";
  const invalidSelection =
    !selected &&
    Boolean(
      (preferred &&
        ((initialTaskKey && preferred.task.key !== initialTaskKey) ||
          (initialUnitId && preferred.task.unit_id !== initialUnitId))) ||
      (initialUnitId && scope.unit_id && initialUnitId !== scope.unit_id) ||
      (explicitOpening && !preferred && selectionReadComplete),
    );
  const current =
    selected ??
    (waitingForCheckpoint || invalidSelection
      ? undefined
      : (preferred ??
        (explicitOpening || needsMoreEntries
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
    if (pagingSelection) entries.actions.loadMore();
  }, [pagingSelection, entries.actions.loadMore]);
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
  // Reflect the accepted write immediately, even while the retained agenda
  // is rereading or the server still has the previous membership.
  const agendaItems = useMemo(
    () =>
      mastered.size
        ? agenda.data.items.filter(
            (entry) => !mastered.has(reviewMasteryKey(entry)),
          )
        : agenda.data.items,
    [agenda.data.items, mastered],
  );
  const taskEntries = useMemo(
    () => [
      ...new Map(agendaItems.map((entry) => [entry.task.key, entry])).values(),
    ],
    [agendaItems],
  );
  const currentKnown = Boolean(
    current && mastered.size && mastered.has(reviewMasteryKey(current)),
  );
  // The coordinator keeps the selection stable during acknowledgements. It
  // is not proof of continued membership: require the same occurrence in
  // the current retained agenda, independently of live attempt eligibility.
  const retainedBrowseEntry =
    current &&
    !current.task.eligible &&
    !currentKnown &&
    !completedCycles.has(taskCycleKey(current.task)) &&
    entries.data.availability !== "restricted" &&
    agenda.data.availability !== "restricted" &&
    agenda.data.value?.retainedBrowseTaskKeys?.includes(current.task.key)
      ? agendaItems.find(
          (entry) =>
            entry.id === current.id &&
            taskCycleKey(entry.task) === taskCycleKey(current.task) &&
            entry.task.learning_language === current.task.learning_language &&
            entry.task.unit_id === current.task.unit_id &&
            entry.task.source_id === current.task.source_id &&
            entry.material_status === current.material_status &&
            entry.kind === current.kind &&
            entry.text === current.text &&
            entry.revision === current.revision &&
            entry.sentence_index === current.sentence_index &&
            entry.context === current.context,
        )
      : undefined;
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
  const outcome = end?.identity === identity ? end.outcome : null;
  const isPending = (entry: ReviewWorkspaceEntry) => {
    const key = taskCycleKey(entry.task);
    return (
      entry.task.eligible &&
      !completedCycles.has(key) &&
      !skippedCycles.has(key)
    );
  };
  // While this chapter has work to do, the arrows keep learners in that work.
  // The agenda still exposes all entries; a browse-only visit can page them too.
  const pendingNavigation = !outcome && taskEntries.some(isPending);
  const neighbor = (step: -1 | 1) => {
    if (taskIndex < 0) return undefined;
    for (
      let i = taskIndex + step;
      i >= 0 && i < taskEntries.length;
      i += step
    ) {
      const entry = taskEntries[i];
      if (!pendingNavigation || isPending(entry)) return entry;
    }
    return undefined;
  };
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
      !currentKnown &&
      agenda.data.hasMore &&
      (taskIndex < 0 || taskIndex === taskEntries.length - 1)
    )
      agenda.actions.loadMore();
  }, [
    current?.id,
    currentKnown,
    taskIndex,
    taskEntries.length,
    agenda.data.hasMore,
    agenda.actions.loadMore,
  ]);
  const nextTask = neighbor(1);
  const nextPending = taskEntries.find(
    (entry) => entry.task.key !== current?.task.key && isPending(entry),
  );
  const warming = Boolean(
    preload &&
    scope.category === "reading" &&
    current?.task.eligible &&
    !currentKnown &&
    current.material_status !== "unresolved" &&
    !outcome,
  );
  // Only look outside the chapter when its loaded agenda is exhausted. The
  // toolbar scope (including the search query) still owns the destination.
  const boundary =
    warming &&
    !scope.unit_id &&
    !nextPending &&
    taskIndex >= 0 &&
    !agenda.data.hasMore
      ? selectionRef.current.generation
      : null;
  const [upcoming, setUpcoming] = useState<{
    generation: number;
    entry: ReviewWorkspaceEntry;
    resource: ReturnType<typeof reviewWorkspaceResource<"entries">>;
    fetchedAt: number;
  }>();
  const nextChapter = upcoming?.generation === boundary ? upcoming : undefined;
  useEffect(() => {
    const runtime = getLocalDataRuntime(cache);
    if (boundary == null || !current || advancing || !runtime?.canSynchronize())
      return;
    let cancelled = false;
    const guard = authService.captureLocalAdmissionGuard();
    const active = () =>
      !cancelled &&
      guard() &&
      cache.getAdmission() === admission &&
      selectionRef.current.generation === boundary;
    const warmChapter = async () => {
      const head = await readLocalResource(
        runtime,
        reviewWorkspaceResource(request, "tasks", scope, 100, 100),
      );
      if (!active()) return;
      const hint = head.items.find(
        (task) =>
          task.eligible &&
          task.key !== current.task.key &&
          !completedCycles.has(taskCycleKey(task)) &&
          !skippedCycles.has(taskCycleKey(task)),
      );
      if (!hint || hint.unit_id === current.task.unit_id) return;
      const resource = reviewWorkspaceResource(
        request,
        "entries",
        { ...scope, unit_id: hint.unit_id },
        40,
      );
      await runtime.synchronize(resource, true);
      if (!active()) return;
      const page = await readLocalResource(runtime, resource, {
        localOnly: true,
      });
      const entry = page.items.find(
        (row) =>
          row.task.eligible && taskCycleKey(row.task) === taskCycleKey(hint),
      );
      if (entry && active())
        setUpcoming({
          generation: boundary,
          entry,
          resource,
          fetchedAt: Date.now(),
        });
    };
    void warmChapter().catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [
    admission,
    advancing,
    boundary,
    cache,
    current,
    request,
    scope,
    completedCycles,
    skippedCycles,
  ]);

  // Next follows the arrow order; Continue resumes the first pending cycle.
  // They need not be the same after browsing. The normal resource preserves
  // pending/conflicted owners and coalesces a concurrent foreground read.
  const arrow = nextTask && isPending(nextTask) ? nextTask : undefined;
  const continuation = nextPending ?? nextChapter?.entry;
  const arrowId =
    arrow?.material_status !== "unresolved" ? arrow?.task.item_id : null;
  const continueId =
    continuation?.material_status !== "unresolved"
      ? continuation?.task.item_id
      : null;
  const arrowLanguage = arrow?.task.learning_language;
  const continueLanguage = continuation?.task.learning_language;
  useEffect(() => {
    const runtime = getLocalDataRuntime(cache);
    if (
      !warming ||
      !runtime?.canSynchronize() ||
      cache.getAdmission() !== admission
    )
      return;
    for (const id of new Set([arrowId, continueId])) {
      const language = id === arrowId ? arrowLanguage : continueLanguage;
      if (typeof id === "string" && isLearningLanguage(language))
        void runtime
          .synchronize(learningSubjectResource("reading-target", id, language))
          .catch(() => undefined);
    }
  }, [
    admission,
    cache,
    warming,
    arrowId,
    continueId,
    arrowLanguage,
    continueLanguage,
  ]);

  const select = useCallback(
    (entry: ReviewWorkspaceEntry) => {
      if (mastered.size && mastered.has(reviewMasteryKey(entry))) return;
      selectionRef.current.generation++;
      setSelection({ identity, entry, explicit: true });
      // Browsing does not reopen a finished scope or make its Return disappear.
      setAdvanceFailure(null);
    },
    [identity, mastered],
  );
  const moveForward = useCallback(
    async (
      reason: "complete" | "skip" | { known: string },
      accept?: () => Promise<boolean>,
    ) => {
      if (!current) return;
      const runtime = getLocalDataRuntime(cache);
      if (!runtime) throw new LocalDataError("missing");
      const owner = runtime.getAdmission();
      const admitted = authService.captureLocalAdmissionGuard();
      const sameAdmission = () => {
        const now = runtime.getAdmission();
        return (
          admitted() &&
          now?.scope === owner?.scope &&
          now?.epoch === owner?.epoch
        );
      };
      const selectionGeneration = selectionRef.current.generation;
      const isCurrent = () =>
        sameAdmission() &&
        selectionRef.current.generation === selectionGeneration;
      const removing = typeof reason === "object";
      const known = removing ? new Set(mastered).add(reason.known) : mastered;
      const isKnown = (entry: ReviewWorkspaceEntry) =>
        known.size > 0 && known.has(reviewMasteryKey(entry));
      if (removing && reviewMasteryKey(current) !== reason.known) {
        setVisited({
          identity,
          completed: completedCycles,
          skipped: skippedCycles,
          mastered: known,
        });
        return;
      }
      // At a chapter boundary, verify the scoped page alongside the durable
      // save, before the save's receipt wakes the other browse subscriptions.
      // Never publish navigation or mark the visit complete until accepted.
      const acceptance = accept?.();
      const age = nextChapter ? Date.now() - nextChapter.fetchedAt : -1;
      const destination =
        nextChapter &&
        nextChapter.generation === selectionGeneration &&
        age >= 0 &&
        age < (nextChapter.resource.refreshMs ?? 0) &&
        runtime.canSynchronize()
          ? readLocalResource(runtime, nextChapter.resource, {
              localOnly: true,
            }).catch(() => undefined)
          : undefined;
      if (acceptance && (!(await acceptance) || !isCurrent())) return;

      const key = taskCycleKey(current.task);
      const completed = new Set(completedCycles);
      const skipped = new Set(skippedCycles);
      if (reason === "complete") {
        completed.add(key);
        skipped.delete(key);
      } else if (reason === "skip") {
        skipped.add(key);
      }
      const excluded = new Set(agenda.data.value?.masteredTaskKeys);
      if (known.size) {
        for (const entry of [current, ...taskEntries]) {
          if (isKnown(entry)) excluded.add(entry.task.key);
        }
      }
      const canAdvanceTo = (task: ReviewWorkspaceEntry["task"]) => {
        const nextKey = taskCycleKey(task);
        return (
          task.eligible &&
          !excluded.has(task.key) &&
          !completed.has(nextKey) &&
          !skipped.has(nextKey)
        );
      };
      const moveTo = (entry: ReviewWorkspaceEntry) => {
        if (!isCurrent()) throw new LocalDataError("retired");
        setSelection({ identity, entry, explicit: false });
        setEnd(null);
      };
      const finishVisit = () =>
        setEnd({ identity, outcome: skipped.size ? "skipped" : "completed" });
      // The domain has already handled acceptance. A failed next read retains
      // that result, and a skipped cycle is navigation state only for this visit.
      setVisited({ identity, completed, skipped, mastered: known });
      setAdvanceFailure(null);
      setAdvancing(true);
      try {
        // Selection is not write authority. Reuse the loaded chapter agenda for
        // immediate same-reader navigation; the target owner still validates the
        // next attempt before accepting help or completion. Do not refetch both
        // directory pages and full chapter state after every Continue.
        const pending = (entry: ReviewWorkspaceEntry) =>
          canAdvanceTo(entry.task);
        if (removing) {
          // Prefer the following row, then wrap. Don't reopen a finished
          // scope or convert a browse-only visit into a completed answer.
          const following = taskEntries.slice(taskIndex + 1);
          const next = following.find(pending);
          if (next && !outcome) return moveTo(next);
          if (
            outcome ||
            (!current.task.eligible && !taskEntries.some(pending))
          ) {
            const visible = (entry: ReviewWorkspaceEntry) => !isKnown(entry);
            const browse = following.find(visible) ?? taskEntries.find(visible);
            if (browse)
              setSelection({ identity, entry: browse, explicit: true });
            if (browse || outcome) return;
          }
        }
        const nearby = taskEntries.find(pending);
        if (nearby) return moveTo(nearby);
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
              (item) => pending(item) && !isKnown(item),
            );
            if (entry) return moveTo(entry);
            if (!page.hasMore) return finishVisit();
            if (loadedReviewRows(page) < size)
              throw new LocalDataError("missing");
          }
        }
        // A changed cycle, missing page or failed read cannot prove exhaustion.
        if (destination && nextChapter) {
          const page = await destination;
          if (!isCurrent()) throw new LocalDataError("retired");
          const hint = nextChapter.entry.task;
          const entry = page?.items.find(
            (row) =>
              taskCycleKey(row.task) === taskCycleKey(hint) &&
              pending(row) &&
              !isKnown(row),
          );
          if (entry) return moveTo(entry);
        }
        const taskWindow = (size: number) =>
          reviewWorkspaceResource(request, "tasks", scope, size, 100);
        const head = taskWindow(100);
        const locate = async (next: ReviewWorkspaceEntry["task"]) => {
          for (let size = 40; ; size += 40) {
            const resource = reviewWorkspaceResource(
              request,
              "entries",
              { ...scope, unit_id: next.unit_id },
              size,
              40,
            );
            if (runtime.canSynchronize())
              await runtime.synchronize(resource, true);
            const page = await readLocalResource(runtime, resource, {
              localOnly: true,
            });
            if (!isCurrent()) throw new LocalDataError("retired");
            // Task windows only have IDs. Check the chapter before admitting
            // a different occurrence of the same newly mastered term.
            for (const key of page.masteredTaskKeys ?? []) excluded.add(key);
            const entry = page.items.find((item) => item.task.key === next.key);
            if (entry && isKnown(entry)) excluded.add(next.key);
            if (excluded.has(next.key)) return undefined;
            if (entry)
              return canAdvanceTo(entry.task) &&
                taskCycleKey(entry.task) === taskCycleKey(next)
                ? entry
                : undefined;
            if (!page.hasMore) return undefined;
            if (loadedReviewRows(page) < size)
              throw new LocalDataError("missing");
          }
        };

        // The toolbar already loaded a task window. Use it to locate a candidate
        // directly in its freshly checked chapter instead of fetching both lists
        // on each chapter change. A cached window never proves exhaustion.
        const cached = await readLocalResource(runtime, head, {
          localOnly: true,
        }).catch((error: unknown) => {
          if (error instanceof LocalDataError && error.code === "missing")
            return undefined;
          throw error;
        });
        if (!isCurrent()) throw new LocalDataError("retired");
        const hint = cached?.items.find(canAdvanceTo);
        if (hint && runtime.canSynchronize()) {
          const entry = await locate(hint);
          if (entry) return moveTo(entry);
        }

        for (let size = 100; ; size += 100) {
          const resource = size === 100 ? head : taskWindow(size);
          if (runtime.canSynchronize())
            await runtime.synchronize(resource, true);
          const tasks = await readLocalResource(runtime, resource, {
            localOnly: true,
          });
          if (!isCurrent()) throw new LocalDataError("retired");
          for (const next of tasks.items) {
            if (!canAdvanceTo(next)) continue;
            const entry = await locate(next);
            if (entry) return moveTo(entry);
            if (!excluded.has(next.key)) throw new LocalDataError("missing");
          }
          if (!tasks.hasMore) return finishVisit();
          if (tasks.items.length < size) throw new LocalDataError("missing");
        }
      } catch (error) {
        if (isCurrent()) setAdvanceFailure({ identity, error });
        throw error;
      } finally {
        if (sameAdmission()) setAdvancing(false);
      }
    },
    [
      cache,
      request,
      scope,
      current,
      completedCycles,
      skippedCycles,
      taskEntries,
      taskIndex,
      outcome,
      mastered,
      agenda.data.value?.masteredTaskKeys,
      nextChapter,
      identity,
    ],
  );
  const advance = useCallback(
    (accept?: () => Promise<boolean>) => moveForward("complete", accept),
    [moveForward],
  );
  const skipCurrent = useCallback(() => moveForward("skip"), [moveForward]);
  // Called only after durable mastery. Retrying navigation never writes again.
  const removeKnown = useCallback(
    async (
      term: string,
      language: LearningLanguage | null | undefined = current?.task
        .learning_language,
    ) => {
      if (!term || !isLearningLanguage(language)) return;
      return moveForward({
        known: masteryKey(identifyLexicalItem(term, language)),
      });
    },
    [moveForward, current?.task.learning_language],
  );
  return {
    data: {
      ...entries.data,
      current,
      currentKnown,
      retainedBrowseEntry,
      completedKeys,
      currentCompleted: Boolean(
        current && completedCycles.has(taskCycleKey(current.task)),
      ),
      advancing,
      advanceError:
        advanceFailure?.identity === identity ? advanceFailure.error : null,
      invalidSelection,
      items: current ? agendaItems : entries.data.items,
      hasMore: current ? agenda.data.hasMore : entries.data.hasMore,
      error: entries.data.error ?? agenda.data.error,
      previousTask: neighbor(-1),
      nextTask,
      nextChapter: nextChapter?.entry,
      isLoading: !current && isResolvingSelection,
      selectionReadComplete,
      completed: outcome === "completed",
      endedWithSkippedTargets: outcome === "skipped",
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
      skipCurrent,
      removeKnown,
    },
  };
}
