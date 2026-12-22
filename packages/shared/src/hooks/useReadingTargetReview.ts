import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import {
  authService,
  getLocalLearningAccess,
  type LocalLearningAccess,
  type ReadingTarget,
  type ReadingTargetHelpKind,
  type ReadingTargetReviewState,
} from "@noquitlingo/api";
import type { LearningLanguage } from "@noquitlingo/language-core";
import { LocalDataError } from "../localData/contracts";
import { newLocalEvidenceId } from "../localData/identity";
import { getLocalDataRuntime } from "../localData/runtime";
import { learningSubjectResource } from "../localData/features/learning";
import { localChangeAffectsResource } from "../localData/changes";

export type { ReadingTargetHelpKind } from "@noquitlingo/api";

export interface ReadingTargetReviewData {
  target: ReadingTarget | null;
  contentRevision: string | null;
  ready: boolean;
  accepted: boolean;
  busy: boolean;
  error: unknown;
  evidenceCount: number;
  attemptId: string | null;
  /** Stable within this admission/attempt/material, independent of receipt basis. */
  helpExposureKey: string | null;
}
interface Owner {
  active: boolean;
  current: () => boolean;
  access?: LocalLearningAccess;
  model?: ReadingTargetReviewState;
  loading: boolean;
  dirty: boolean;
  closing: boolean;
  helps: number;
  failedHelps: Map<
    string,
    {
      eventId: string;
      responseEventId?: string;
      kind: ReadingTargetHelpKind;
      error: unknown;
    }
  >;
  read: number;
  error: unknown;
  completionError: unknown;
}
// A receipt can rotate the basis without changing the admitted attempt. Keep UI
// callbacks stable across that sync; saves read the current learning_version.
const bindingOf = (model?: ReadingTargetReviewState) =>
  JSON.stringify([
    model?.target.id,
    model?.target.learning_language,
    model?.target.source_id,
    model?.learning_version.content_revision,
    model?.cycle,
    model?.attempt?.id,
  ]);
const empty: ReadingTargetReviewData = {
  target: null,
  contentRevision: null,
  ready: false,
  accepted: false,
  busy: false,
  error: null,
  evidenceCount: 0,
  attemptId: null,
  helpExposureKey: null,
};

const preparing = { ...empty, busy: true };

/** Durable assistance facts and completion only. The server owns every grade/date. */
export function useReadingTargetReview({
  targetId,
  learningLanguage,
  enabled,
}: {
  learningLanguage?: LearningLanguage;
  targetId: string | null;
  enabled: boolean;
}) {
  const runtime = getLocalDataRuntime();
  const admission = useSyncExternalStore(
    useCallback(
      (notify) => runtime?.subscribe(notify) ?? (() => {}),
      [runtime],
    ),
    useCallback(
      () => JSON.stringify(runtime?.getAdmission() ?? null),
      [runtime],
    ),
    () => "null",
  );
  const owner = useMemo<Owner>(
    () => ({
      active: false,
      current: () => false,
      loading: false,
      dirty: false,
      closing: false,
      helps: 0,
      failedHelps: new Map(),
      read: 0,
      error: null,
      completionError: null,
    }),
    [runtime, admission, targetId, enabled, learningLanguage],
  );
  const [state, setState] = useState<{
    owner: Owner;
    data: ReadingTargetReviewData;
    binding: string;
  }>();
  const publish = useCallback(() => {
    if (!owner.current()) return;
    const model = owner.model;
    setState({
      owner,
      binding: bindingOf(model),
      data: {
        target: model?.target ?? null,
        contentRevision: model?.learning_version.content_revision ?? null,
        ready: Boolean(
          model?.eligible &&
          model.attempt &&
          !model.completed &&
          !model.failure &&
          !owner.loading,
        ),
        accepted: model?.completed === true,
        busy: owner.loading || owner.closing || owner.helps > 0,
        error: model?.failure
          ? new LocalDataError(model.failure)
          : ((model?.completed ? null : owner.completionError) ??
            owner.error ??
            owner.failedHelps.values().next().value?.error ??
            null),
        evidenceCount: model?.attempt?.evidence_count ?? 0,
        attemptId: model?.attempt?.id ?? null,
        helpExposureKey: model?.attempt
          ? JSON.stringify([admission, bindingOf(model)])
          : null,
      },
    });
  }, [owner, admission]);
  const acceptModel = useCallback(
    (next: ReadingTargetReviewState) => {
      const old = owner.model;
      if (old && bindingOf(old) === bindingOf(next)) {
        // Concurrent local reads can finish out of order. Never roll back a
        // committed disclosure watermark or accepted completion within an attempt.
        if (
          (old.attempt?.evidence_count ?? 0) >
          (next.attempt?.evidence_count ?? 0)
        )
          next = { ...next, attempt: old.attempt };
        next = {
          ...next,
          target: old.target,
          completed: old.completed || next.completed,
        };
      } else if (old) {
        owner.failedHelps.clear();
        owner.completionError = null;
      }
      owner.model = next;
    },
    [owner],
  );
  const load = useCallback(
    async (refresh = false, localOnly = false) => {
      if (!owner.current() || !targetId || !owner.access) return;
      const read = ++owner.read;
      if (!localOnly) owner.loading = true;
      if (!localOnly && !owner.failedHelps.size) owner.error = null;
      // The initial render already shows preparation. Background receipt
      // reads leave the current attempt usable and do not change its status.
      if (!localOnly && owner.model) publish();
      const current = () => owner.current() && owner.read === read;
      try {
        let model = await owner.access.read<ReadingTargetReviewState>({
          type: "target.item",
          targetId,
          learningLanguage,
          refresh,
          localOnly,
        });
        if (!current()) return;
        if (
          model.eligible &&
          !model.completed &&
          !model.failure &&
          !model.attempt
        ) {
          if (!owner.loading) {
            owner.loading = true;
            publish();
          }
          const attemptId = newLocalEvidenceId();
          const saved = await owner.access.save(
            "reading-target",
            targetId,
            { type: "target.start", attempt_id: attemptId },
            model.learning_version,
          );
          if (!current()) return;
          // Like target.help, start returns the committed attempt. Do not
          // wait for a second SQLite read before publishing its watermark.
          if (
            saved.status !== "saved-local" ||
            saved.target_attempt?.id !== attemptId
          )
            throw new LocalDataError("invalid-data");
          model = { ...model, attempt: saved.target_attempt };
        }
        acceptModel(model);
        if (!owner.failedHelps.size) owner.error = null;
      } catch (error) {
        if (current()) owner.error = error;
      } finally {
        if (current()) {
          owner.loading = false;
          publish();
          if (owner.dirty && !owner.closing && !owner.helps) {
            owner.dirty = false;
            void load(false, true);
          }
        }
      }
    },
    [owner, targetId, learningLanguage, publish, acceptModel],
  );
  useLayoutEffect(() => {
    if (!enabled || !targetId) return;
    owner.active = true;
    const guard = authService.captureLocalAdmissionGuard();
    const initialAdmission = runtime?.getAdmission();
    owner.current = () => {
      const now = runtime?.getAdmission();
      return (
        owner.active &&
        guard() &&
        now?.scope === initialAdmission?.scope &&
        now?.epoch === initialAdmission?.epoch
      );
    };
    owner.access = getLocalLearningAccess();
    if (!runtime || !owner.access || !initialAdmission) {
      owner.error = new LocalDataError("storage-unavailable");
      publish();
      return () => {
        owner.active = false;
      };
    }
    const resource = learningSubjectResource(
      "reading-target",
      targetId,
      learningLanguage,
    );
    const unsubscribe = runtime.subscribe((change) => {
      if (
        !owner.current() ||
        change?.kind !== "commit" ||
        !localChangeAffectsResource(resource, change)
      )
        return;
      if (owner.loading || owner.closing || owner.helps) {
        owner.dirty = true;
        return;
      }
      void load(false, true);
    });
    void load();
    return () => {
      owner.active = false;
      unsubscribe();
    };
  }, [owner, runtime, targetId, learningLanguage, enabled, load, publish]);

  const binding = state?.owner === owner ? state.binding : bindingOf();
  const recordHelp = useCallback(
    async (kind: ReadingTargetHelpKind, responseEventId?: string) => {
      const model = owner.model;
      if (
        !owner.current() ||
        bindingOf(model) !== binding ||
        !targetId ||
        !owner.access ||
        owner.loading ||
        owner.closing ||
        !model?.attempt ||
        !model.eligible ||
        model.completed ||
        model.failure
      )
        return false;
      // Presentation retries supply the same response UUID. A different response
      // of the same kind must not consume or clear another failed admission.
      const retryKey = responseEventId
        ? `response:${responseEventId}`
        : `unkeyed:${kind}`;
      const eventId =
        responseEventId ??
        owner.failedHelps.get(retryKey)?.eventId ??
        newLocalEvidenceId();
      owner.helps++;
      owner.error = null;
      publish();
      const current = () =>
        owner.current() && bindingOf(owner.model) === binding;
      try {
        const saved = await owner.access.save(
          "reading-target",
          targetId,
          {
            type: "target.help",
            attempt_id: model.attempt.id,
            event_id: eventId,
            kind,
          },
          model.learning_version,
        );
        if (!current()) return false;
        if (saved.status !== "saved-local")
          throw new LocalDataError("invalid-data");
        const attempt = saved.target_attempt;
        if (
          !attempt ||
          attempt.id !== model.attempt.id ||
          attempt.evidence_count < model.attempt.evidence_count
        )
          throw new LocalDataError("invalid-data");
        // The save supplies its durable watermark. No fallible next read stands
        // between acceptance and display, and no count is guessed from clicks.
        acceptModel({ ...owner.model!, attempt });
        owner.failedHelps.delete(retryKey);
        return true;
      } catch (error) {
        if (current()) {
          owner.error = error;
          owner.failedHelps.set(retryKey, {
            eventId,
            responseEventId,
            kind,
            error,
          });
        }
        return false;
      } finally {
        owner.helps--;
        if (owner.current()) {
          publish();
          if (!owner.helps && owner.dirty) {
            owner.dirty = false;
            void load(false, true);
          }
        }
      }
    },
    [owner, binding, targetId, publish, acceptModel, load],
  );
  // A successful global mastery write invalidates this attempt's scheduling
  // basis. Fence disclosure and Continue before saving, without closing the
  // attempt on the server or emitting a completion. A failed write is retryable.
  const retireForMastery = useCallback(
    async (save: () => Promise<unknown>) => {
      if (!owner.current() || owner.loading || owner.closing || owner.helps)
        return false;
      owner.closing = true;
      publish();
      try {
        await save();
        if (!owner.current()) return false;
        owner.active = false;
        return true;
      } finally {
        owner.closing = false;
        if (owner.current()) {
          publish();
          if (owner.dirty) {
            owner.dirty = false;
            void load(false, true);
          }
        }
      }
    },
    [owner, publish, load],
  );
  const complete = useCallback(async () => {
    const model = owner.model;
    if (
      !owner.current() ||
      bindingOf(model) !== binding ||
      !targetId ||
      !owner.access ||
      owner.loading ||
      owner.closing ||
      owner.helps ||
      owner.failedHelps.size > 0 ||
      !model?.attempt ||
      model.failure
    )
      return false;
    if (model.completed) return true;
    if (!model.eligible) return false;
    owner.closing = true;
    owner.completionError = null;
    owner.error = null;
    publish();
    const current = () => owner.current() && bindingOf(owner.model) === binding;
    try {
      const saved = await owner.access.save(
        "reading-target",
        targetId,
        {
          type: "target.complete",
          attempt_id: model.attempt.id,
          evidence_count: model.attempt.evidence_count,
        },
        model.learning_version,
      );
      if (!current() || saved.status !== "saved-local") return false;
      // Publish acceptance immediately after the atomic record/outbox commit.
      // No next queue/material read is allowed to turn this success into failure.
      owner.model = { ...owner.model!, completed: true };
      return true;
    } catch (error) {
      // An observer reread (for example, after a receipt) does not recover
      // an unsaved user action. Keep Retry until the learner acts again.
      if (current()) owner.completionError = error;
      return false;
    } finally {
      owner.closing = false;
      if (owner.current()) {
        publish();
        if (owner.dirty) {
          owner.dirty = false;
          void load(false, true);
        }
      }
    }
  }, [owner, binding, targetId, publish, load]);
  const retry = useCallback(async () => {
    if (
      !owner.current() ||
      owner.loading ||
      owner.closing ||
      owner.helps ||
      owner.model?.completed
    )
      return;
    const expectedBinding = bindingOf(owner.model);
    // Keep completion blocked across the entire retry, including preparation.
    // A closed inspector may have retired the response UI, but not its failed
    // evidence admission. Retry that exact event, never a replacement response.
    owner.helps++;
    owner.completionError = null;
    publish();
    try {
      await load(true);
      if (!owner.current() || bindingOf(owner.model) !== expectedBinding)
        return;
      for (const [key, failed] of Array.from(owner.failedHelps)) {
        if (!owner.current() || bindingOf(owner.model) !== expectedBinding)
          return;
        if (owner.failedHelps.get(key) !== failed) continue;
        if (!(await recordHelp(failed.kind, failed.responseEventId))) return;
      }
    } finally {
      owner.helps--;
      if (owner.current()) {
        publish();
        if (!owner.helps && owner.dirty) {
          owner.dirty = false;
          void load(false, true);
        }
      }
    }
  }, [owner, load, publish, recordHelp]);
  const actions = useMemo(
    () => ({ complete, recordHelp, retry, retireForMastery }),
    [complete, recordHelp, retry, retireForMastery],
  );
  return {
    data:
      !enabled || !targetId
        ? empty
        : state?.owner === owner
          ? state.data
          : preparing,
    actions,
  };
}
