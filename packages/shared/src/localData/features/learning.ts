import {
  apiGet,
  apiPost,
  ApiError,
  authService,
  bindLocalLearningAccess,
  runWithRequestDeadline,
  type LearningCommand,
  type LearningDomain,
  type LearningRead,
  type LearningReceipt,
  type LearningSnapshot,
  type LearningVersion,
  type LocalLearningSaved,
  type ReadingReviewSignal,
  type SentenceReviewAction,
} from "@lumoralingo/api";
import {
  prepareReadingMaterial,
  type ReadingMaterialOwner,
} from "./readingMaterial";
import { readingPreparationCandidates } from "./reading";
import {
  acceptedReviewRecord,
  readReviewAcknowledgements,
} from "./reviewEligibility";
import { readingCoreResource } from "../../clientCache/resources/readingCore";
import { isSentenceStudyCapableBundle } from "../../utils/sentenceStudyCapabilities";
import { canonicalizeLexicalText } from "../../utils/lexicalIdentity";
import { localInputDigest, newLocalEvidenceId } from "../identity";
import {
  LocalDataError,
  type LocalReadContext,
  type LocalResource,
  type LocalRecord,
} from "../contracts";
import { projectedRecord, readRecord, readRecords } from "../records";
import {
  getLocalDataRuntime,
  readLocalResource,
  type LocalDataRuntime,
} from "../runtime";
import { defineFeatureData } from "../registry";
import {
  BACKGROUND_PREPARATION_REFRESH_MS,
  preparationRevision,
  prepareResource,
} from "../preparation";

export const learningData = defineFeatureData({
  id: "learning",
  preparation: {
    mode: "coordinated",
    owner: "registerLearning",
    detail:
      "Rotate saved queue candidates, Reading text/images and current/recent Study material; scheduling remains server-owned.",
  },
  resources: [
    {
      id: "hub-previews",
      policy: "synced-records",
      owner: "learning",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
      reason:
        "As-of display only; normalized evidence and destination owners retain launch authority.",
    },
    {
      id: "workspace-directory",
      policy: "synced-records",
      owner: "reviewWorkspace",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
      reason: "Bounded browse membership and counts; never answer authority.",
    },
    {
      id: "prepared-evidence",
      policy: "synced-records",
      owner: "learning",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
    },
  ],
  commands: [
    { id: "learning.evidence", mode: "local", owner: "learning" },
    {
      id: "scheduling",
      mode: "online",
      owner: "review-scheduling",
      reason:
        "Only the domain server derives Ratings and due dates from accepted evidence.",
    },
  ],
});

type Progress = {
  source_id: string;
  studied_count: number;
  clear_count: number;
  unclear_count: number;
  current_index: number;
};
type PreparedData = {
  eligible?: boolean;
  item?: Record<string, unknown>;
  progress?: Progress | { sentence_index?: number | null } | null;
  studied_indexes?: number[];
  studied_responses?: Record<string, "clear" | "unclear">;
  sentence_total?: number;
  session_id?: number | null;
  signals?: unknown[];
  review_targets?: unknown[];
  highlight_sentence_indexes?: number[];
  progress_state?: Record<string, unknown> | null;
  highlights?: Record<string, unknown>;
};
interface Subject {
  snapshot: LearningSnapshot;
  data: PreparedData;
  head: string | null;
  acceptedBasis?: string;
  sessionRef?: string | number;
  answerRef?: string;
  action?: SentenceReviewAction;
  completed?: boolean;
  preparedAt: number;
  failure?: "conflict" | "restricted";
}
const requestDeadlineMs = 10_000;
function getPrepared<T>(path: string, signal: AbortSignal): Promise<T> {
  return runWithRequestDeadline(
    (active) => apiGet<T>(path, { signal: active }),
    requestDeadlineMs,
    signal,
  );
}
const subjectId = (domain: LearningDomain, target: string) =>
  `${domain}:${localInputDigest(target)}`;
const fenceId = (id: string) => `learning:edit:${id}`;
const marker = (id: string, operation: string) => ({
  id: fenceId(id),
  recipe: 1,
  cursor: null,
  snapshot: operation,
  coverage: "complete" as const,
  synchronizedAt: Date.now(),
});
const subjectRecord = (subject: Subject) =>
  projectedRecord(
    "review-items",
    subjectId(subject.snapshot.domain, subject.snapshot.target),
    subject,
    {
      parent: subject.snapshot.domain,
      revision: subject.snapshot.content_revision,
    },
  );
async function subject(
  context: LocalReadContext,
  domain: LearningDomain,
  target: string,
) {
  return (await readRecord(context, "review-items", subjectId(domain, target)))
    ?.value as unknown as Subject | undefined;
}
function validateSnapshot(
  value: LearningSnapshot,
  domain: LearningDomain,
  target: string,
) {
  if (
    !value ||
    value.protocol_version !== 1 ||
    value.domain !== domain ||
    value.target !== target ||
    !/^sha256:[a-f0-9]{64}$/.test(value.basis) ||
    !value.content_revision ||
    !value.data ||
    typeof value.data !== "object"
  )
    throw new LocalDataError("invalid-data");
  return value;
}
export function learningSubjectResource(
  domain: LearningDomain,
  target: string,
): LocalResource<Subject> {
  const id = subjectId(domain, target);
  return {
    id: `learning:${id}`,
    feature: "learning",
    collections: ["review-items"],
    async read(context) {
      const data = await subject(context, domain, target);
      return { data, complete: !!data };
    },
    async synchronize(context) {
      const fence = {
        id: fenceId(id),
        snapshot: (await context.checkpoint(fenceId(id)))?.snapshot ?? null,
      };
      const old = await subject(context, domain, target);
      // Pending and conflicted evidence owns its frozen basis and material.
      if (old?.head || old?.failure) return;
      let snapshot: LearningSnapshot;
      try {
        snapshot = validateSnapshot(
          await getPrepared<LearningSnapshot>(
            `/api/learning/local/prepare/${domain}/${encodeURIComponent(target)}`,
            context.signal,
          ),
          domain,
          target,
        );
      } catch (error) {
        if (
          old &&
          error instanceof ApiError &&
          [403, 404, 410].includes(error.status)
        )
          await context.commit({
            origin: "remote",
            ifCheckpoint: fence,
            checkpoint: marker(id, `restricted:${newLocalEvidenceId()}`),
            upserts: [subjectRecord({ ...old, failure: "restricted" })],
          });
        throw error;
      }
      // Keep the opened answer/session's identity after our own acknowledgments.
      // A new due cycle or another device's mutation must acquire a fresh basis.
      const same =
        (old?.acceptedBasis ?? old?.snapshot.basis) === snapshot.basis &&
        snapshot.content_revision === old?.snapshot.content_revision;
      const keepSession =
        same && !(snapshot.data.eligible && (old?.action || old?.completed));
      await context.commit({
        origin: "remote",
        ifCheckpoint: fence,
        upserts: [
          subjectRecord({
            snapshot: keepSession && old ? old.snapshot : snapshot,
            data: snapshot.data as PreparedData,
            head: null,
            preparedAt: Date.now(),
            ...(keepSession && old
              ? {
                  acceptedBasis: old.acceptedBasis,
                  sessionRef: old.sessionRef,
                  answerRef: old.answerRef,
                  action: old.action,
                  completed: old.completed,
                }
              : {}),
          }),
        ],
      });
    },
  };
}

export function learningContentRevision(content: {
  metadata?: Record<string, unknown>;
  core_revision?: string;
}): string {
  return String(
    content.metadata?.artifact_key ??
      content.metadata?.document_revision ??
      content.core_revision ??
      "",
  );
}

export async function prepareLearningContent(
  sourceId: string,
  revision: string,
  runtime = getLocalDataRuntime(),
  options: { force?: boolean; signal?: AbortSignal } = {},
) {
  if (!runtime) return undefined;
  const resource = learningSubjectResource("study", sourceId);
  // Only a direct user retry bypasses this resource's failed-read cooldown.
  // Ordinary entry and preparation recipes retain their existing scheduling.
  const saved = await readLocalResource(runtime, resource, {
    refresh: options.force,
    signal: options.signal,
  });
  if (saved.failure) throw new LocalDataError(saved.failure);
  if (saved.snapshot.content_revision !== revision) {
    if (saved.head) throw new LocalDataError("conflict");
    const updated = await readLocalResource(runtime, resource, {
      refresh: true,
      signal: options.signal,
    });
    if (updated.snapshot.content_revision !== revision)
      throw new LocalDataError("conflict");
    return updated.data.progress as Progress;
  }
  return saved.data.progress as Progress;
}

export async function prepareReadingReviewContent(
  itemId: string | number,
  sourceId: string,
  revision: string,
) {
  const runtime = getLocalDataRuntime();
  if (!runtime) return false;
  const saved = await readLocalResource(
    runtime,
    learningSubjectResource("reading", String(itemId)),
  );
  if (
    saved.snapshot.content_revision !== revision ||
    saved.data.item?.unit_source_id !== sourceId ||
    saved.failure ||
    saved.completed
  )
    throw new LocalDataError("conflict");
  return true;
}

interface Queue {
  items: Array<{ id: number | string; learning_version?: LearningVersion }>;
  count?: number;
  due_count?: number;
  total_count?: number;
  /** Evidence coverage only; audio and document assets have separate owners. */
  preparation?: {
    window: number;
    ready: number;
    missing: number;
    conflicts: number;
  };
}
/** Overlay only committed local evidence; browsing never prepares a task. */
export async function readLearningTaskStates(
  context: LocalReadContext,
  tasks: readonly {
    key: string;
    kind: string;
    item_id: number;
    due_at?: string | null;
    eligible?: boolean;
    cycle?: number;
  }[],
): Promise<Set<string>> {
  const candidates = tasks.filter(
    (task) => task.kind === "sentence" || task.kind === "reading",
  );
  const rows = await readRecords(
    context,
    "review-items",
    candidates.map((task) =>
      subjectId(task.kind as "sentence" | "reading", String(task.item_id)),
    ),
  );
  const byId = new Map(
    rows.map((row) => [row.id, row.value as unknown as Subject]),
  );
  const accepted = await readReviewAcknowledgements(
    context,
    candidates.map((task) => task.key),
  );
  return new Set(
    candidates
      .filter((task) => {
        const value = byId.get(
          subjectId(task.kind as "sentence" | "reading", String(task.item_id)),
        );
        const acknowledgement = accepted.get(task.key);
        if (
          value?.failure ||
          (value?.head && (value.action || value.completed))
        )
          return true;
        if (acknowledgement && task.cycle !== undefined)
          return task.cycle < acknowledgement.transition;
        if (!value) return false;
        // An acknowledged previous cycle cannot suppress a newly due task forever.
        // Pending evidence retains its frozen basis until replay is confirmed.
        const preparedDue = value.data.item?.due_at;
        const sameCycle =
          !task.due_at ||
          typeof preparedDue !== "string" ||
          Date.parse(preparedDue) === Date.parse(task.due_at);
        return Boolean(
          value.failure ||
          (value.head && (value.action || value.completed)) ||
          (sameCycle &&
            (value.action || value.completed || value.data.eligible === false)),
        );
      })
      .map((task) => task.key),
  );
}

function versionOf(value: Subject): LearningVersion {
  return {
    basis: value.snapshot.basis,
    content_revision: value.snapshot.content_revision,
  };
}
function assertVersion(value: Subject, version?: LearningVersion) {
  if (
    !version ||
    version.content_revision !== value.snapshot.content_revision ||
    (version.basis != null && version.basis !== value.snapshot.basis)
  )
    throw new LocalDataError("conflict");
}
export function learningQueueResource(
  domain: "sentence" | "reading" | "podcast",
  random = false,
): LocalResource<Queue> {
  const id = `learning:queue:${domain}:${random ? "random" : "due"}`;
  const path =
    domain === "sentence"
      ? `/api/review/${random ? "random" : "queue"}`
      : domain === "reading"
        ? "/api/reading-review/queue"
        : "/api/content-review/podcast/queue";
  return {
    id,
    feature: "learning",
    collections: ["resource-snapshots", "review-items"],
    checkpoints: [],
    recordIds: { "resource-snapshots": [id] },
    async read(context) {
      const row = await readRecord(context, "resource-snapshots", id);
      if (!row) return { complete: false };
      const value = row.value as unknown as Queue,
        items: Queue["items"] = [];
      // A prepared window is bounded to 100 items. Fetch subjects together,
      // then preserve queue order (including duplicates) and evidence filtering.
      const subjects = new Map(
        (
          await readRecords(
            context,
            "review-items",
            value.items.map((item) => subjectId(domain, String(item.id))),
          )
        ).map((row) => [row.id, row.value as unknown as Subject]),
      );
      let missing = 0,
        conflicts = 0,
        answered = 0;
      for (const item of value.items) {
        const local = subjects.get(subjectId(domain, String(item.id)));
        if (!local) {
          missing++;
          continue;
        }
        if (local.failure) {
          conflicts++;
          continue;
        }
        // The random sentence queue admits active items before they are due.
        // Prepared eligibility gates scheduled answers; practice stays local.
        if (
          local.completed ||
          local.action ||
          (local.data.eligible === false && !(domain === "sentence" && random))
        ) {
          answered++;
          continue;
        }
        items.push({
          ...item,
          ...local.data.item,
          id: item.id,
          learning_version: versionOf(local),
        });
      }
      return {
        data: {
          ...value,
          items,
          preparation: {
            window: value.items.length,
            ready: items.length,
            missing,
            conflicts,
          },
          ...(value.count != null
            ? { count: Math.max(0, value.count - answered) }
            : {}),
          ...(value.due_count != null
            ? { due_count: Math.max(0, value.due_count - answered) }
            : {}),
        },
        complete: missing === 0 && conflicts === 0,
      };
    },
    async synchronize(context) {
      const value = await getPrepared<Queue>(
        `${path}?limit=100`,
        context.signal,
      );
      if (!Array.isArray(value.items) || value.items.length > 100)
        throw new LocalDataError("invalid-data");
      await context.commit({
        origin: "remote",
        upserts: [projectedRecord("resource-snapshots", id, value)],
      });
    },
  };
}
function savedRead<T>(id: string, path: string): LocalResource<T> {
  return {
    id,
    feature: "learning",
    collections: ["resource-snapshots"],
    async read(context) {
      const row = await readRecord(context, "resource-snapshots", id);
      return { data: row?.value as T | undefined, complete: !!row };
    },
    async synchronize(context) {
      const value = await getPrepared<T>(path, context.signal);
      await context.commit({
        origin: "remote",
        upserts: [projectedRecord("resource-snapshots", id, value)],
      });
    },
  };
}

export function registerLearning(
  runtime: LocalDataRuntime,
  content?: ReadingMaterialOwner,
) {
  const flights = new Map<string, Promise<unknown>>();
  function serial<T>(
    key: string,
    action: (context: LocalReadContext) => Promise<T>,
  ): Promise<T> {
    const current = authService.captureLocalAdmissionGuard(),
      epoch = runtime.getAdmission()?.epoch;
    const work = (flights.get(key) ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => {
        const context = await runtime.context();
        if (!current() || runtime.getAdmission()?.epoch !== epoch)
          throw new LocalDataError("retired");
        return action(context);
      })
      .finally(() => {
        if (flights.get(key) === work) flights.delete(key);
      });
    flights.set(key, work);
    return work;
  }
  async function prepared(
    domain: LearningDomain,
    target: string,
    signal?: AbortSignal,
  ) {
    const value = await readLocalResource(
      runtime,
      learningSubjectResource(domain, target),
      { signal },
    );
    if (value.failure) throw new LocalDataError(value.failure);
    return value;
  }
  // Persist per-target retry state so a missing first item cannot monopolize the
  // recipe after either a transient failure or a process restart.
  async function attemptPreparation(
    context: LocalReadContext,
    id: string,
    action: () => Promise<void>,
    retry = false,
    input?: string,
  ) {
    const checkpoint = await context.checkpoint(id);
    const previous =
      checkpoint?.snapshot === (input ?? null)
        ? (checkpoint.cursor as
            { retryAt?: number; failures?: number } | undefined)
        : undefined;
    if (!retry && (previous?.retryAt ?? 0) > Date.now()) return false;
    let failures = 0;
    try {
      await action();
    } catch (error) {
      if (
        context.signal.aborted ||
        (error instanceof LocalDataError && error.code === "retired")
      )
        throw error;
      failures = Math.min(8, (previous?.failures ?? 0) + 1);
    }
    // Never swallow a failed checkpoint write or claim durable preparation from
    // an HTTP response. The action must reopen its committed owner first.
    await context.commit({
      origin: "remote",
      checkpoint: {
        id,
        recipe: 1,
        snapshot: input ?? null,
        coverage: failures ? "partial" : "complete",
        cursor: {
          failures,
          retryAt:
            Date.now() +
            (failures
              ? Math.min(300_000, 2000 * 2 ** failures)
              : input
                ? BACKGROUND_PREPARATION_REFRESH_MS
                : 300_000),
        },
        synchronizedAt: Date.now(),
      },
    });
    return true;
  }
  async function prepareQueueCandidate(
    context: LocalReadContext,
    domain: "sentence" | "reading" | "podcast",
    queueId: string,
    missingOnly = false,
    retry = false,
    attempted?: Set<string>,
  ) {
    const row = await readRecord(context, "resource-snapshots", queueId);
    for (const item of (row?.value as unknown as Queue | undefined)?.items ??
      []) {
      const target = String(item.id),
        saved = await subject(context, domain, target);
      const sourceId =
        domain === "sentence"
          ? saved?.data.item?.source_id
          : saved?.data.item?.unit_source_id;
      if (
        attempted?.has(target) ||
        saved?.head ||
        saved?.failure ||
        (!retry && saved && missingOnly)
      )
        continue;
      if (
        await attemptPreparation(
          context,
          `learning:prepare:${subjectId(domain, target)}`,
          async () => {
            await runtime.synchronize(
              learningSubjectResource(domain, target),
              true,
            );
            if (!(await subject(context, domain, target)))
              throw new LocalDataError("missing");
          },
          retry,
          await preparationRevision(
            context,
            "learning",
            localInputDigest(
              JSON.stringify([
                domain,
                item,
                (await context.checkpoint(fenceId(subjectId(domain, target))))
                  ?.snapshot ?? null,
              ]),
            ),
            typeof sourceId === "string" ? sourceId : undefined,
          ),
        )
      ) {
        attempted?.add(target);
        return true;
      }
    }
    return false;
  }
  async function saveIn(
    context: LocalReadContext,
    domain: LearningDomain,
    target: string,
    command: LearningCommand,
    version?: LearningVersion,
  ): Promise<LocalLearningSaved> {
    const id = subjectId(domain, target);
    const fence = {
      id: fenceId(id),
      snapshot: (await context.checkpoint(fenceId(id)))?.snapshot ?? null,
    };
    const old = await subject(context, domain, target);
    if (!old) throw new LocalDataError("missing");
    if (old.failure) throw new LocalDataError(old.failure);
    if (domain === "study" || domain === "sentence" || version)
      assertVersion(old, version);
    if (
      "session" in command &&
      command.session !==
        (typeof old.sessionRef === "string"
          ? old.sessionRef.slice(6)
          : old.sessionRef)
    )
      throw new LocalDataError("conflict");
    const operationId = newLocalEvidenceId();
    const value: Subject = JSON.parse(JSON.stringify(old));
    const basis = old.head
      ? `after:${old.head}`
      : (old.acceptedBasis ?? old.snapshot.basis);
    const type = command.type;
    const upserts: LocalRecord[] = [];
    let savedSignal: ReadingReviewSignal | undefined;
    if (
      type === "study.record" ||
      type === "study.enroll" ||
      type === "reading.lookup"
    ) {
      if (
        command.value.source_id !== target ||
        !Number.isSafeInteger(command.value.sentence_index) ||
        command.value.sentence_index == null ||
        command.value.sentence_index < 0 ||
        command.value.sentence_index >= (old.data.sentence_total ?? 0)
      )
        throw new LocalDataError("invalid-data");
    }
    if (type === "sentence.answer" || type === "sentence.correct") {
      if (type === "sentence.answer" && (!old.data.eligible || old.action))
        throw new LocalDataError("conflict");
      if (old.action === "forgot" && command.action !== "forgot")
        throw new LocalDataError("conflict");
      if (
        type === "sentence.correct" &&
        (!old.answerRef || command.answer !== old.answerRef)
      )
        throw new LocalDataError("conflict");
      value.action = command.action;
      value.answerRef =
        type === "sentence.answer" ? operationId : old.answerRef;
    } else if (type === "reading.start" || type === "podcast.start") {
      if (!old.data.eligible || old.completed)
        throw new LocalDataError("conflict");
      value.sessionRef = `local:${operationId}`;
      if (domain === "reading" && !value.data.progress)
        value.data.progress = {
          sentence_index: value.data.highlight_sentence_indexes?.[0] ?? null,
        };
      upserts.push(
        projectedRecord("review-sessions", value.sessionRef, {
          domain,
          target,
        }),
      );
    } else if (type === "reading.signal") {
      if (old.completed) throw new LocalDataError("conflict");
      const query = canonicalizeLexicalText(command.value.query);
      const signals = (value.data.signals ?? []) as ReadingReviewSignal[];
      if (
        !signals.some(
          (signal) =>
            signal.sentence_index === command.value.sentence_index &&
            signal.normalized_query === query,
        )
      ) {
        if (
          command.value.unit_source_id !== old.data.item?.unit_source_id ||
          command.value.sentence_index < 0 ||
          command.value.sentence_index >= (old.data.sentence_total ?? 0) ||
          !query
        )
          throw new LocalDataError("invalid-data");
        signals.push({
          signal_key: `local:${localInputDigest([command.value.unit_source_id, command.value.sentence_index, query])}`,
          query_type: query.includes(" ") ? "phrase" : "word",
          normalized_query: query,
          sentence_index: command.value.sentence_index,
          sentence_text: command.value.sentence_text,
          observed_at: new Date().toISOString(),
          metadata: command.value.metadata ?? {},
        });
      }
      savedSignal = signals.find(
        (signal) =>
          signal.sentence_index === command.value.sentence_index &&
          signal.normalized_query === query,
      );
      value.data.signals = signals;
    } else if (type === "reading.progress") {
      if (old.completed) throw new LocalDataError("conflict");
      if (
        command.sentence_index != null &&
        (!Number.isSafeInteger(command.sentence_index) ||
          command.sentence_index < 0 ||
          command.sentence_index >= (old.data.sentence_total ?? 0))
      )
        throw new LocalDataError("invalid-data");
      value.data.progress = { sentence_index: command.sentence_index ?? null };
    } else if (type === "podcast.progress") {
      if (old.completed) throw new LocalDataError("conflict");
      value.data.progress_state = command.value as unknown as Record<
        string,
        unknown
      >;
    } else if (
      ["reading.complete", "podcast.complete", "podcast.abandon"].includes(type)
    ) {
      if (old.completed) throw new LocalDataError("conflict");
      value.completed = true;
    } else if (type === "study.record") {
      const progress = value.data.progress as Progress,
        indexes = value.data.studied_indexes ?? [];
      const isNew = !indexes.includes(command.value.sentence_index);
      if (isNew) indexes.push(command.value.sentence_index);
      value.data.studied_indexes = indexes;
      const responses = value.data.studied_responses ?? {};
      responses[String(command.value.sentence_index)] =
        command.value.initial_response;
      value.data.studied_responses = responses;
      const clear = Object.values(responses).filter(
        (response) => response === "clear",
      ).length;
      value.data.progress = {
        ...progress,
        studied_count: indexes.length,
        clear_count: clear,
        unclear_count: indexes.length - clear,
        current_index: Math.max(
          progress.current_index,
          command.value.sentence_index + 1,
        ),
      };
      const highlights = value.data.highlights;
      if (highlights) {
        highlights.word_clicks = [
          ...new Set([
            ...((highlights.word_clicks as string[]) ?? []),
            ...(command.value.word_clicks ?? []),
          ]),
        ];
        highlights.phrase_clicks = [
          ...new Set([
            ...((highlights.phrase_clicks as string[]) ?? []),
            ...(command.value.phrase_clicks ?? []),
          ]),
        ];
        highlights.studied_count = (
          value.data.progress as Progress
        ).studied_count;
        highlights.clear_count = (value.data.progress as Progress).clear_count;
        const previous = (
          (highlights.unclear_sentences as Array<{ sentence_index: number }>) ??
          []
        ).filter((row) => row.sentence_index !== command.value.sentence_index);
        highlights.unclear_sentences =
          command.value.initial_response === "unclear"
            ? [
                ...previous,
                {
                  sentence_index: command.value.sentence_index,
                  unclear_choice: command.value.unclear_choice,
                  max_simplify_stage: Math.max(
                    0,
                    ...(command.value.interaction_events ?? []).map((event) =>
                      event.action === "simplify_stage" &&
                      typeof event.stage === "number"
                        ? event.stage
                        : 0,
                    ),
                  ),
                },
              ]
            : previous;
      }
    }
    value.head = operationId;
    await context.commit({
      origin: "local",
      ifCheckpoint: fence,
      checkpoint: marker(id, operationId),
      upserts: [subjectRecord(value), ...upserts],
      operation: {
        id: operationId,
        command: "learning.evidence",
        collection: "review-items",
        entityId: id,
        basis,
        payload: {
          protocol_version: 1,
          domain,
          target,
          content_revision: old.snapshot.content_revision,
          basis,
          command,
        } as never,
      },
    });
    void runtime.flush().catch(() => undefined);
    return {
      status: "saved-local",
      operation_id: operationId,
      ...(value.answerRef ? { answer_operation_id: value.answerRef } : {}),
      ...(savedSignal ? { signal: savedSignal } : {}),
      ...(type === "study.record"
        ? { progress: value.data.progress as Progress }
        : {}),
    };
  }
  async function save(
    domain: LearningDomain,
    target: string,
    command: LearningCommand,
    version?: LearningVersion,
  ) {
    // Saving never fetches a replacement basis for material already on screen.
    return serial(subjectId(domain, target), (context) =>
      saveIn(context, domain, target, command, version),
    );
  }
  async function sentenceContext(target: string, signal?: AbortSignal) {
    const guard = authService.captureLocalAdmissionGuard();
    const cacheAdmission = content?.cache.getAdmission();
    const starting = runtime.getAdmission();
    const context = await runtime.context();
    const admission = starting ?? runtime.getAdmission();
    const check = () => {
      const current = runtime.getAdmission();
      if (
        signal?.aborted ||
        context.signal.aborted ||
        !guard() ||
        !admission ||
        current?.epoch !== admission.epoch ||
        current.scope !== context.scope ||
        (content &&
          (content.cache.getAdmission() !== cacheAdmission ||
            content.cache.getScope() !== context.scope))
      )
        throw new LocalDataError("retired");
    };
    check();
    const saved = await prepared("sentence", target, signal);
    check();
    const item = saved.data.item;
    if (typeof item?.sentence_text !== "string")
      throw new LocalDataError("invalid-data");
    const result = {
      source_id: typeof item.source_id === "string" ? item.source_id : null,
      content_revision: saved.snapshot.content_revision,
      sentence_index: null as number | null,
      locator_status: "unavailable" as "exact" | "unavailable",
      target_sentence: item.sentence_text,
      previous_sentence: null as string | null,
      next_sentence: null as string | null,
      source_title:
        typeof item.source_title === "string" ? item.source_title : null,
      chapter_title:
        typeof item.chapter_title === "string" ? item.chapter_title : null,
    };
    const sourceId = item.source_id;
    // Missing/non-Reading provenance or an absent index cannot authorize a
    // guessed chapter/ordinal. The prepared target itself remains factual.
    if (
      !content ||
      typeof sourceId !== "string" ||
      !/^(?:epub|plain_text):.+:\d+$/.test(sourceId) ||
      !Number.isSafeInteger(item.sentence_index)
    )
      return result;
    const controller = new AbortController();
    const abort = () => controller.abort();
    context.signal.addEventListener("abort", abort, { once: true });
    signal?.addEventListener("abort", abort, { once: true });
    try {
      check();
      const material = await content.cache.read(
        readingCoreResource(content.request, {
          sourceId,
          locale: "en-US",
          includeSentences: true,
          delivery: content.delivery,
        }),
        { signal: controller.signal },
      );
      check();
      const core = material.data;
      const revisions = [
        core.metadata.artifact_key,
        core.metadata.document_revision,
      ].filter((value) => value !== undefined);
      if (
        core.id !== sourceId ||
        core.core_revision !== saved.snapshot.content_revision ||
        !revisions.length ||
        revisions.some((value) => value !== saved.snapshot.content_revision)
      )
        throw new LocalDataError("conflict");
      const sentences = core.blocks.flatMap((block) =>
        block.type === "paragraph" ? (block.sentences ?? []) : [],
      );
      let index = item.sentence_index as number;
      if (
        index < 0 ||
        index >= sentences.length ||
        sentences[index] !== item.sentence_text
      ) {
        const matches = sentences.flatMap((text, index) =>
          text === item.sentence_text ? [index] : [],
        );
        index = matches.length === 1 ? matches[0] : -1;
      }
      // Only an exact indexed match (or a unique text match) provides neighbors.
      // Duplicate or absent targets never borrow unrelated nearby sentences.
      result.previous_sentence = index > 0 ? sentences[index - 1] : null;
      result.next_sentence =
        index >= 0 && index < sentences.length - 1
          ? sentences[index + 1]
          : null;
      result.chapter_title = core.title;
      result.sentence_index = index >= 0 ? index : null;
      result.locator_status = index >= 0 ? "exact" : "unavailable";
      return result;
    } catch (error) {
      check();
      throw error;
    } finally {
      context.signal.removeEventListener("abort", abort);
      signal?.removeEventListener("abort", abort);
    }
  }
  const unbind = bindLocalLearningAccess({
    save,
    async read<T>(request: LearningRead, signal?: AbortSignal): Promise<T> {
      let result: unknown;
      switch (request.type) {
        case "sentence.queue":
        case "reading.queue":
        case "podcast.queue": {
          const domain = request.type.split(".")[0] as
            "sentence" | "reading" | "podcast";
          const resource = learningQueueResource(
            domain,
            request.type === "sentence.queue" && request.random,
          );
          let value = await readLocalResource(runtime, resource, {
            signal,
            refresh: request.refresh,
          });
          // An available local window never waits for another item's acquisition.
          // A bounded cold-start batch skips completed/conflicted items and moves
          // past failed candidates. Remaining work belongs to the same recipe.
          const context = await runtime.context();
          const attempted = new Set<string>();
          for (
            let attempt = 0;
            attempt < 3 &&
            !value.items.length &&
            (value.preparation?.missing || request.refresh);
            attempt++
          ) {
            if (signal?.aborted) throw new LocalDataError("retired");
            if (
              !(await prepareQueueCandidate(
                context,
                domain,
                resource.id,
                true,
                request.refresh,
                attempted,
              ))
            )
              break;
            value = (await resource.read(context)).data ?? value;
          }
          runtime.wakeRecipe(`learning:prepare:${domain}`);
          if (
            !value.items.length &&
            (value.preparation?.missing ?? 0) +
              (value.preparation?.conflicts ?? 0) >
              0
          )
            throw new LocalDataError(
              value.preparation?.conflicts ? "conflict" : "missing",
            );
          result = {
            ...value,
            items: value.items.slice(
              0,
              Math.min(100, Math.max(1, request.limit)),
            ),
          };
          break;
        }
        case "sentence.stats":
          result = await readLocalResource(
            runtime,
            savedRead("learning:sentence:stats", "/api/review/stats"),
            { signal, refresh: request.refresh },
          );
          break;
        case "sentence.context": {
          result = await sentenceContext(String(request.itemId), signal);
          break;
        }
        case "sentence.item": {
          const value = await prepared(
            "sentence",
            String(request.itemId),
            signal,
          );
          if (value.failure) throw new LocalDataError(value.failure);
          result = {
            ...value.data.item,
            learning_version: versionOf(value),
            eligible:
              value.data.eligible === true && !value.completed && !value.action,
            ...(value.action && value.answerRef
              ? {
                  recorded_action: value.action,
                  recorded_result: {
                    status: "saved-local",
                    operation_id: value.answerRef,
                    answer_operation_id: value.answerRef,
                  },
                }
              : {}),
          };
          break;
        }
        case "podcast.item":
        case "podcast.signals": {
          const value = await prepared(
            "podcast",
            String(request.itemId),
            signal,
          );
          result =
            request.type === "podcast.item"
              ? { ...value.data.item, learning_version: versionOf(value) }
              : value.data.signals;
          break;
        }
        case "study.progress":
        case "study.highlights": {
          const value = await prepared("study", request.sourceId, signal);
          result =
            request.type === "study.progress"
              ? value.data.progress
              : {
                  ...value.data.highlights,
                  is_complete:
                    (value.data.progress as Progress).studied_count >=
                    (request.total || Infinity),
                };
          break;
        }
      }
      if (signal?.aborted) throw new LocalDataError("retired");
      return result as T;
    },
    async start<T>(
      domain: "reading" | "podcast",
      itemId: string | number,
      version?: LearningVersion,
    ): Promise<T> {
      const target = String(itemId),
        guard = authService.captureLocalAdmissionGuard(),
        epoch = runtime.getAdmission()?.epoch;
      await prepared(domain, target);
      if (!guard() || runtime.getAdmission()?.epoch !== epoch)
        throw new LocalDataError("retired");
      return serial(subjectId(domain, target), async (context) => {
        let value = (await subject(context, domain, target))!;
        if (value.completed || value.failure)
          throw new LocalDataError(value.failure ?? "conflict");
        if (version) assertVersion(value, version);
        const resumed = !!value.sessionRef || !!value.data.session_id;
        if (!value.sessionRef) {
          await saveIn(context, domain, target, { type: `${domain}.start` });
          value = (await subject(context, domain, target))!;
        }
        const data = value.data;
        return (
          domain === "reading"
            ? { ...data, session_id: value.sessionRef, resumed }
            : {
                item: data.item,
                review_session_id: value.sessionRef,
                progress_state: data.progress_state,
                resumed,
              }
        ) as T;
      });
    },
    async session(domain, reference, command) {
      const guard = authService.captureLocalAdmissionGuard(),
        epoch = runtime.getAdmission()?.epoch;
      const context = await runtime.context();
      const pointer = (
        await readRecord(context, "review-sessions", String(reference))
      )?.value as unknown as
        { domain: LearningDomain; target: string } | undefined;
      if (!guard() || runtime.getAdmission()?.epoch !== epoch)
        throw new LocalDataError("retired");
      if (!pointer || pointer.domain !== domain)
        throw new LocalDataError("missing");
      return serial(subjectId(domain, pointer.target), (captured) =>
        saveIn(captured, domain, pointer.target, command),
      );
    },
  });
  runtime.registerCommand({
    id: "learning.evidence",
    async execute(operation, context) {
      const payload = operation.payload as unknown as {
        protocol_version: 1;
        domain: LearningDomain;
        target: string;
        content_revision: string;
        basis: string;
        command: LearningCommand;
      };
      try {
        const receipt = await runWithRequestDeadline(
          (signal) =>
            apiPost<LearningReceipt>(
              "/api/learning/local/evidence",
              { ...payload, operation_id: operation.id },
              { signal },
            ),
          requestDeadlineMs,
          context.signal,
        );
        if (
          receipt.protocol_version !== 1 ||
          receipt.operation_id !== operation.id ||
          receipt.domain !== payload.domain ||
          receipt.target !== payload.target ||
          receipt.content_revision !== payload.content_revision ||
          receipt.command_type !== payload.command.type ||
          !/^sha256:[a-f0-9]{64}$/.test(receipt.basis)
        )
          throw new LocalDataError("invalid-data");
        const old = await subject(context, payload.domain, payload.target);
        const records: LocalRecord[] = [];
        if (payload.domain === "sentence" || payload.domain === "reading") {
          const accepted = await acceptedReviewRecord(
            context,
            `${payload.domain}:${payload.target}`,
            receipt.result.transition_id,
            operation.id,
          );
          if (accepted) records.push(accepted);
        }
        if (old && old.head === operation.id) {
          const value: Subject = {
            ...old,
            acceptedBasis: receipt.basis,
            head: null,
          };
          if (payload.domain === "study" && receipt.result.progress)
            value.data = {
              ...old.data,
              progress: receipt.result.progress as Progress,
              studied_indexes: receipt.result.studied_indexes as number[],
              studied_responses: receipt.result.studied_responses as Record<
                string,
                "clear" | "unclear"
              >,
              ...(receipt.result.highlights
                ? {
                    highlights: receipt.result.highlights as Record<
                      string,
                      unknown
                    >,
                  }
                : {}),
            };
          records.push(subjectRecord(value));
        }
        return {
          status: "acknowledged",
          records,
          checkpoint: marker(operation.entityId, `${operation.id}:ack`),
        };
      } catch (error) {
        if (
          !(error instanceof ApiError) ||
          ![400, 403, 404, 409, 410, 413, 422].includes(error.status)
        )
          throw error;
        // Preserve both the original evidence and its current projection for recovery.
        const fence = {
          id: fenceId(operation.entityId),
          snapshot:
            (await context.checkpoint(fenceId(operation.entityId)))?.snapshot ??
            null,
        };
        const old = await subject(context, payload.domain, payload.target);
        const failure = [403, 404, 410].includes(error.status)
          ? "restricted"
          : "conflict";
        if (old)
          await context.commit({
            origin: "local",
            ifCheckpoint: fence,
            checkpoint: marker(
              operation.entityId,
              `${operation.id}:${failure}`,
            ),
            upserts: [subjectRecord({ ...old, failure })],
          });
        return { status: failure };
      }
    },
  });
  const removers = (["sentence", "reading", "podcast"] as const).flatMap(
    (domain) => {
      const resource = learningQueueResource(domain);
      return [
        runtime.registerRecipe({
          id: resource.id,
          feature: "learning",
          kind: "metadata",
          async run(context) {
            await prepareResource(
              context,
              `learning:refresh:${resource.id}`,
              await preparationRevision(context, "learning", resource.id),
              async () => {
                await runtime.synchronize(resource, true);
                return Boolean(
                  await readRecord(context, "resource-snapshots", resource.id),
                );
              },
              300_000,
            );
            return false;
          },
        }),
        runtime.registerRecipe({
          id: `learning:prepare:${domain}`,
          feature: "learning",
          kind: "metadata",
          async run(context) {
            if (await prepareQueueCandidate(context, domain, resource.id))
              return true;
            return (
              domain === "sentence" &&
              (await prepareQueueCandidate(
                context,
                domain,
                "learning:queue:sentence:random",
              ))
            );
          },
        }),
      ];
    },
  );
  if (content)
    for (const domain of ["sentence", "reading"] as const)
      removers.push(
        runtime.registerRecipe({
          id: `learning:${domain}-material`,
          feature: "learning",
          kind: "asset",
          async run(context) {
            const queue = await readRecord(
              context,
              "resource-snapshots",
              `learning:queue:${domain}:due`,
            );
            const random =
              domain === "sentence"
                ? await readRecord(
                    context,
                    "resource-snapshots",
                    "learning:queue:sentence:random",
                  )
                : undefined;
            const items = [
              ...new Map(
                [
                  ...((queue?.value as unknown as Queue | undefined)?.items ??
                    []),
                  ...((random?.value as unknown as Queue | undefined)?.items ??
                    []),
                ].map((item) => [String(item.id), item]),
              ).values(),
            ];
            const checkpoint = await context.checkpoint(
              `learning:${domain}-material`,
            );
            const last = (checkpoint?.cursor as { after?: string } | undefined)
              ?.after;
            const start = Math.max(
              0,
              items.findIndex((item) => String(item.id) === last) + 1,
            );
            for (let offset = 0; offset < items.length; offset++) {
              const item = items[(start + offset) % items.length];
              const saved = await subject(context, domain, String(item.id));
              const sourceId =
                domain === "sentence"
                  ? saved?.data.item?.source_id
                  : saved?.data.item?.unit_source_id;
              if (
                !saved ||
                saved.failure ||
                saved.completed ||
                typeof sourceId !== "string" ||
                !/^(?:epub|plain_text):.+:\d+$/.test(sourceId) ||
                (domain === "sentence" &&
                  !Number.isSafeInteger(saved.data.item?.sentence_index))
              )
                continue;
              // Sentence context needs the sentence representation; Reading keeps
              // its block representation. Both reuse the exact retained text/images owner.
              const result = await prepareReadingMaterial(
                context,
                content,
                sourceId,
                saved.snapshot.content_revision,
                domain === "sentence",
              );
              if (result.attempted) {
                await context.commit({
                  origin: "remote",
                  checkpoint: {
                    id: `learning:${domain}-material`,
                    recipe: 2,
                    snapshot: null,
                    cursor: { after: String(item.id) },
                    coverage: "partial",
                    synchronizedAt: Date.now(),
                  },
                });
                return true;
              }
            }
            return false;
          },
        }),
      );
  removers.push(
    runtime.registerRecipe({
      id: "learning:study-material",
      feature: "learning",
      kind: "metadata",
      async run(context) {
        // Current/recent Reading entries and normally prepared neighbors share the
        // Study evidence owner. No provider work is started by this preparation.
        const candidates = await readingPreparationCandidates(context);
        // Include recently retained material from other entry points (for example
        // Review), while the full bounded Reading neighborhood stays eligible.
        const prepared = await context.query({
          collection: "open-targets",
          parent: "reading:prepared",
          limit: 20,
        });
        const sources = new Set(candidates.map((entry) => entry.sourceId));
        for (const entry of prepared.records) {
          const sourceId = (entry.value as { sourceId?: string }).sourceId;
          if (sourceId && entry.revision && !sources.has(sourceId)) {
            candidates.push({ sourceId, revision: entry.revision });
            sources.add(sourceId);
          }
        }
        const checkpoint = await context.checkpoint("learning:study-material");
        const last = (checkpoint?.cursor as { after?: string } | undefined)
          ?.after;
        const start = Math.max(
          0,
          candidates.findIndex((entry) => entry.sourceId === last) + 1,
        );
        for (let offset = 0; offset < candidates.length; offset++) {
          const { sourceId, revision } =
            candidates[(start + offset) % candidates.length];
          const saved = await subject(context, "study", sourceId);
          if (saved?.head || saved?.failure) continue;
          if (
            await attemptPreparation(
              context,
              `learning:prepare:${subjectId("study", sourceId)}`,
              async () => {
                if (content) {
                  if (content.cache.getScope() !== context.scope)
                    throw new LocalDataError("retired");
                  const core = await content.cache.read(
                    readingCoreResource(content.request, {
                      sourceId,
                      locale: "en-US",
                      includeSentences: false,
                      delivery: content.delivery,
                    }),
                    { signal: context.signal },
                  );
                  if (
                    context.signal.aborted ||
                    content.cache.getScope() !== context.scope
                  )
                    throw new LocalDataError("retired");
                  if (
                    core.data.id !== sourceId ||
                    learningContentRevision(core.data) !== revision
                  )
                    throw new LocalDataError("conflict");
                  // A retained Reading neighbor is not necessarily a Study
                  // subject. PAGEs can carry live text without sentence learning.
                  if (!isSentenceStudyCapableBundle(core.data)) return;
                }
                await runtime.synchronize(
                  learningSubjectResource("study", sourceId),
                  true,
                );
                if (!(await subject(context, "study", sourceId)))
                  throw new LocalDataError("missing");
              },
              false,
              await preparationRevision(
                context,
                "learning",
                localInputDigest(
                  JSON.stringify([
                    sourceId,
                    revision,
                    (
                      await context.checkpoint(
                        fenceId(subjectId("study", sourceId)),
                      )
                    )?.snapshot ?? null,
                  ]),
                ),
                sourceId,
              ),
            )
          ) {
            await context.commit({
              origin: "remote",
              checkpoint: {
                id: "learning:study-material",
                recipe: 2,
                snapshot: null,
                cursor: { after: sourceId },
                coverage: "partial",
                synchronizedAt: Date.now(),
              },
            });
            return true;
          }
        }
        return false;
      },
    }),
  );
  const stats = savedRead("learning:sentence:stats", "/api/review/stats");
  removers.push(
    runtime.registerRecipe({
      id: stats.id,
      feature: "learning",
      kind: "metadata",
      async run() {
        await runtime.synchronize(stats);
        return false;
      },
    }),
  );
  return () => {
    unbind();
    removers.forEach((remove) => remove());
  };
}
