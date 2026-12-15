import {
  apiGet,
  apiPost,
  ApiError,
  authService,
  bindLocalLearningAccess,
  isReadingTargetId,
  isValidVocabularyLookup,
  publishApiMutation,
  type LearningEvidencePayload,
  runWithRequestDeadline,
  type LearningCommand,
  type LearningDomain,
  type LearningRead,
  type LearningReceipt,
  type LearningSnapshot,
  type LearningVersion,
  type LocalLearningSaved,
  type ReadingTarget,
  type ReadingTargetAttempt,
  type ReadingTargetHelpKind,
  type ReadingTargetPrepared,
  type ReadingTargetReviewState,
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
import {
  readingCoreResource,
  type ReadingCore,
} from "../../clientCache/resources/readingCore";
import { getEpubClientReaderMode } from "../../utils/contentReaderMode";
import {
  DEFAULT_LEARNING_LANGUAGE,
  enabledLanguages,
  identifyLexicalItem,
  isLearningLanguage,
  materialLanguage,
  resolveLanguageContext,
  type LearningLanguage,
} from "@lumoralingo/language-core";
import { localInputDigest, newLocalEvidenceId } from "../identity";
import {
  LocalDataError,
  type LocalReadContext,
  type LocalResource,
  type LocalRecord,
} from "../contracts";
import { projectedRecord, readRecord, readRecords } from "../records";
import { localValue } from "../validation";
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
      representation: 2,
      platforms: ["mobile", "desktop", "browser"],
      reason: "Bounded browse membership and counts; never answer authority.",
    },
    {
      id: "prepared-evidence",
      policy: "synced-records",
      owner: "learning",
      representation: 3,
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
  learning_language: LearningLanguage;
  source_id: string;
  studied_count: number;
  clear_count: number;
  unclear_count: number;
  current_index: number;
};
type PreparedData = {
  source_type?: string;
  target?: ReadingTarget;
  cycle?: number;
  attempt?: ReadingTargetAttempt | null;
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
// Retained numeric owners remain historical read models, never evidence targets.
type StoredLearningDomain = LearningDomain | "sentence" | "reading";
type StoredLearningSnapshot = Omit<LearningSnapshot, "domain"> & {
  domain: StoredLearningDomain;
};
interface Subject {
  snapshot: StoredLearningSnapshot;
  data: PreparedData;
  head: string | null;
  acceptedBasis?: string;
  sessionRef?: string | number;
  answerRef?: string;
  action?: SentenceReviewAction;
  completed?: boolean;
  completionOperationId?: string;
  targetStartOperationId?: string;
  helpEvents?: Record<
    string,
    { kind: ReadingTargetHelpKind; count: number; operation: string }
  >;
  acknowledgedEvidenceCount?: number;
  preparedAt: number;
  /** Historical projections can be displayed, never used as protocol 3 evidence. */
  requiresPreparation?: boolean;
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
// A review UUID (or whole-episode review ID) already names an immutable
// language binding. Study material can be reclassified without a new source ID.
const subjectId = (
  domain: StoredLearningDomain,
  target: string,
  language?: LearningLanguage,
) =>
  domain === "study"
    ? `study:v3:${language ?? DEFAULT_LEARNING_LANGUAGE}:${localInputDigest(target)}`
    : `${domain}:${localInputDigest(target)}`;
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
    subjectId(
      subject.snapshot.domain,
      subject.snapshot.target,
      subject.snapshot.learning_language,
    ),
    subject,
    {
      parent:
        subject.snapshot.domain === "study"
          ? `study:${subject.snapshot.learning_language}`
          : subject.snapshot.domain,
      revision: subject.snapshot.content_revision,
    },
  );
async function subject(
  context: LocalReadContext,
  domain: StoredLearningDomain,
  target: string,
  language?: LearningLanguage,
) {
  const saved = (
    await readRecord(
      context,
      "review-items",
      subjectId(domain, target, language),
    )
  )?.value as unknown as Subject | undefined;
  if (
    saved &&
    ((!saved.requiresPreparation && saved.snapshot.protocol_version !== 3) ||
      !isLearningLanguage(saved.snapshot.learning_language) ||
      saved.snapshot.domain !== domain ||
      saved.snapshot.target !== target ||
      (language !== undefined && saved.snapshot.learning_language !== language))
  )
    throw new LocalDataError("conflict");
  return saved;
}
const helpKinds: readonly ReadingTargetHelpKind[] = [
  "hint",
  "full_meaning",
  "follow_up",
  "still_unclear",
];
const helpStrength = {
  none: 0,
  hint: 1,
  follow_up: 2,
  full_meaning: 3,
  still_unclear: 4,
};
const nonnegativeInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
function readingTargetData(data: PreparedData): ReadingTargetPrepared {
  const target = data.target,
    attempt = data.attempt;
  if (
    !target ||
    !isReadingTargetId(target.id) ||
    !isLearningLanguage(target.learning_language) ||
    typeof target.source_id !== "string" ||
    !target.source_id ||
    typeof target.source_type !== "string" ||
    !target.source_type ||
    !nonnegativeInteger(target.sentence_index) ||
    typeof target.sentence_text !== "string" ||
    !target.sentence_text ||
    !["word", "phrase", "sentence"].includes(target.kind) ||
    typeof target.text !== "string" ||
    !target.text ||
    !nonnegativeInteger(data.cycle) ||
    typeof data.eligible !== "boolean" ||
    (attempt !== null &&
      (!attempt ||
        !isReadingTargetId(attempt.id) ||
        !nonnegativeInteger(attempt.evidence_count) ||
        !["none", ...helpKinds].includes(attempt.strongest_help) ||
        (attempt.evidence_count === 0) !== (attempt.strongest_help === "none")))
  )
    throw new LocalDataError("invalid-data");
  return {
    target: {
      id: target.id,
      learning_language: target.learning_language,
      source_id: target.source_id,
      source_type: target.source_type,
      sentence_index: target.sentence_index,
      sentence_text: target.sentence_text,
      kind: target.kind,
      text: target.text,
    },
    cycle: data.cycle,
    eligible: data.eligible,
    attempt: attempt
      ? {
          id: attempt.id,
          evidence_count: attempt.evidence_count,
          strongest_help: attempt.strongest_help,
        }
      : null,
  };
}
function targetState(value: Subject): ReadingTargetReviewState {
  const data = readingTargetData(value.data);
  if (value.requiresPreparation && !value.failure)
    throw new LocalDataError("conflict");
  if (
    data.target.learning_language !== value.snapshot.learning_language ||
    data.target.id !== value.snapshot.target
  )
    throw new LocalDataError("conflict");
  return {
    ...data,
    learning_version: versionOf(value),
    completed: value.completed === true,
    ...(value.failure ? { failure: value.failure } : {}),
  };
}
function validateSnapshot(
  value: LearningSnapshot,
  domain: LearningDomain,
  target: string,
  language?: LearningLanguage,
) {
  if (
    !value ||
    value.protocol_version !== 3 ||
    !isLearningLanguage(value.learning_language) ||
    (language !== undefined && value.learning_language !== language) ||
    value.domain !== domain ||
    value.target !== target ||
    !/^sha256:[a-f0-9]{64}$/.test(value.basis) ||
    typeof value.content_revision !== "string" ||
    !value.content_revision ||
    !value.data ||
    Array.isArray(value.data) ||
    typeof value.data !== "object"
  )
    throw new LocalDataError("invalid-data");
  if (domain === "reading-target") {
    const data = readingTargetData(value.data as PreparedData);
    if (
      data.target.id !== target ||
      data.target.learning_language !== value.learning_language
    )
      throw new LocalDataError("invalid-data");
    return { ...value, data: data as unknown as LearningSnapshot["data"] };
  }
  return value;
}
export function learningSubjectResource(
  domain: StoredLearningDomain,
  target: string,
  language?: LearningLanguage,
): LocalResource<Subject> {
  const expected =
    domain === "study" && language === undefined
      ? DEFAULT_LEARNING_LANGUAGE
      : language;
  if (expected !== undefined && !isLearningLanguage(expected))
    throw new LocalDataError("invalid-data");
  const id = subjectId(domain, target, expected);
  return {
    // Item reads may discover a language that session start already knows.
    // Share their flight and cooldown; subject() still checks every binding.
    id: `learning:v3:${id}`,
    feature: "learning",
    collections: ["review-items"],
    checkpoints: [],
    recordIds: { "review-items": [id] },
    async read(context) {
      const data = await subject(context, domain, target, expected);
      return { data, complete: !!data && !data.requiresPreparation };
    },
    async synchronize(context) {
      if (domain === "sentence" || domain === "reading") return;
      const fence = {
        id: fenceId(id),
        snapshot: (await context.checkpoint(fenceId(id)))?.snapshot ?? null,
      };
      const old = await subject(context, domain, target, expected);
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
          expected ?? old?.snapshot.learning_language,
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
        !old?.requiresPreparation &&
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
            data:
              domain === "reading-target" && keepSession && old?.completed
                ? old.data
                : (snapshot.data as PreparedData),
            head: null,
            preparedAt: Date.now(),
            ...(keepSession && old
              ? {
                  acceptedBasis: old.acceptedBasis,
                  sessionRef: old.sessionRef,
                  answerRef: old.answerRef,
                  action: old.action,
                  completed: old.completed,
                  completionOperationId: old.completionOperationId,
                  targetStartOperationId: old.targetStartOperationId,
                  helpEvents: old.helpEvents,
                  acknowledgedEvidenceCount: old.acknowledgedEvidenceCount,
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

// Ordinary taps use the study evidence owner even when a mixed chapter has
// no Sentence Study entry. Page/region coordinates cannot authorize a tap.
function readingLookupLanguage(core: ReadingCore) {
  if (!core.sentence_count || getEpubClientReaderMode(core) === "page") return;
  const context = materialLanguage(core.metadata);
  return context.learningLanguage ? context : undefined;
}

export async function prepareReadingLookups(
  core: ReadingCore,
  cache: ReadingMaterialOwner["cache"],
) {
  const language = readingLookupLanguage(core);
  const runtime = getLocalDataRuntime(cache);
  if (language && runtime)
    await prepareLearningContent(
      core.id,
      learningContentRevision(core),
      runtime,
      language,
    );
}

export async function prepareLearningContent(
  sourceId: string,
  revision: string,
  runtime = getLocalDataRuntime(),
  options: {
    force?: boolean;
    signal?: AbortSignal;
    learningLanguage?: LearningLanguage | null;
    contentLanguage?: string | null;
  } = {},
) {
  if (!runtime) return undefined;
  const language = resolveLanguageContext({
    contentLanguage: options.contentLanguage,
    defaultLanguage: options.learningLanguage ?? undefined,
  }).learningLanguage;
  if (
    !language ||
    (options.learningLanguage !== undefined &&
      language !== options.learningLanguage)
  )
    throw new LocalDataError("restricted");
  const resource = learningSubjectResource("study", sourceId, language);
  // Only a direct user retry bypasses this resource's failed-read cooldown.
  // Ordinary entry and preparation recipes retain their existing scheduling.
  const saved = await readLocalResource(runtime, resource, {
    refresh: options.force,
    signal: options.signal,
  });
  if (saved.failure) throw new LocalDataError(saved.failure);
  if (
    saved.requiresPreparation ||
    saved.snapshot.content_revision !== revision
  ) {
    if (saved.head) throw new LocalDataError("conflict");
    const updated = await readLocalResource(runtime, resource, {
      refresh: true,
      signal: options.signal,
    });
    if (
      updated.requiresPreparation ||
      updated.snapshot.content_revision !== revision
    )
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
    learning_language?: LearningLanguage | null;
    item_id: number | string;
    due_at?: string | null;
    eligible?: boolean;
    cycle?: number;
  }[],
): Promise<Set<string>> {
  const candidates = tasks.filter((task) =>
    ["sentence", "reading", "reading_target"].includes(task.kind),
  );
  const taskSubjectId = (task: (typeof tasks)[number]) =>
    subjectId(
      task.kind === "reading_target"
        ? "reading-target"
        : (task.kind as "sentence" | "reading"),
      String(task.item_id),
    );
  const rows = await readRecords(
    context,
    "review-items",
    candidates.map(taskSubjectId),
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
        const value = byId.get(taskSubjectId(task));
        const acknowledgement = accepted.get(task.key);
        if (task.kind === "reading_target") {
          // A browse-only row cannot clear a restriction or repair a foreign
          // subject. Only a newly eligible cycle can establish new evidence.
          if (
            task.eligible === false &&
            value &&
            (value.failure ||
              value.snapshot?.protocol_version !== 3 ||
              value.snapshot.learning_language !== task.learning_language)
          )
            return true;
          if (
            task.cycle === undefined ||
            !isLearningLanguage(task.learning_language)
          )
            return false;
          if (
            value &&
            (value.snapshot?.protocol_version !== 3 ||
              value.snapshot.learning_language !== task.learning_language)
          )
            return false;
          if (acknowledgement && task.cycle < acknowledgement.transition)
            return true;
          // A pending/conflicted completion retires only its prepared cycle.
          // A fresh server cycle of the same UUID must remain selectable.
          return Boolean(
            value &&
            value.data.cycle === task.cycle &&
            (value.failure || value.completed),
          );
        }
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
    learning_language: value.snapshot.learning_language,
    content_revision: value.snapshot.content_revision,
  };
}
function assertVersion(value: Subject, version?: LearningVersion) {
  if (
    !version ||
    version.learning_language !== value.snapshot.learning_language ||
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
        if (
          local.failure ||
          (local.requiresPreparation
            ? domain === "podcast"
            : local.snapshot.protocol_version !== 3) ||
          !isLearningLanguage(local.snapshot.learning_language)
        ) {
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
      if (domain !== "podcast") return;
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

const commandTypes: Record<LearningDomain, readonly string[]> = {
  study: ["study.record", "study.enroll", "reading.lookup"],
  podcast: [
    "podcast.start",
    "podcast.progress",
    "podcast.complete",
    "podcast.abandon",
  ],
  "reading-target": ["target.start", "target.help", "target.complete"],
};

function validEvidence(
  domain: LearningDomain,
  target: string,
  language: LearningLanguage,
  command: LearningCommand,
) {
  if (
    !isLearningLanguage(language) ||
    !Object.hasOwn(commandTypes, domain) ||
    !commandTypes[domain].includes(command?.type)
  )
    return false;
  if (
    command.type === "reading.lookup" ||
    command.type === "study.record" ||
    command.type === "study.enroll"
  ) {
    const { value } = command;
    return (
      !!value &&
      typeof value === "object" &&
      "learning_language" in value &&
      value.learning_language === language &&
      value.source_id === target &&
      nonnegativeInteger(value.sentence_index) &&
      !("operation_id" in value) &&
      (command.type !== "reading.lookup" ||
        (isValidVocabularyLookup(command.value) &&
          ["epub", "plain_text"].includes(command.value.source_type) &&
          typeof command.value.context_sentence === "string" &&
          !!command.value.context_sentence))
    );
  }
  return domain === "reading-target"
    ? isReadingTargetId(target)
    : /^[1-9]\d*$/.test(target);
}

function freezeCommand(command: LearningCommand): LearningCommand {
  // Copy nested arrays and event data before a serialized write can yield.
  return JSON.parse(JSON.stringify(command));
}

export function registerLearning(
  runtime: LocalDataRuntime,
  content?: ReadingMaterialOwner,
) {
  const flights = new Map<string, Promise<unknown>>();
  function serial<T>(
    key: string,
    action: (context: LocalReadContext, current: () => boolean) => Promise<T>,
  ): Promise<T> {
    const current = authService.captureLocalAdmissionGuard(),
      epoch = runtime.getAdmission()?.epoch;
    const work = (flights.get(key) ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => {
        const context = await runtime.context();
        if (!current() || runtime.getAdmission()?.epoch !== epoch)
          throw new LocalDataError("retired");
        return action(context, current);
      })
      .finally(() => {
        if (flights.get(key) === work) flights.delete(key);
      });
    flights.set(key, work);
    return work;
  }
  async function prepared(
    domain: StoredLearningDomain,
    target: string,
    signal?: AbortSignal,
    language?: LearningLanguage,
  ) {
    const value = await readLocalResource(
      runtime,
      learningSubjectResource(domain, target, language),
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
        (!retry && saved && !saved.requiresPreparation && missingOnly)
      )
        continue;
      if (
        await attemptPreparation(
          context,
          `learning:prepare:v3:${subjectId(domain, target)}`,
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
    allowReread = true,
    preparing?: ReturnType<LocalDataRuntime["pendingSynchronization"]>,
  ): Promise<LocalLearningSaved> {
    const id = subjectId(domain, target, version?.learning_language);
    const fence = {
      id: fenceId(id),
      snapshot: (await context.checkpoint(fenceId(id)))?.snapshot ?? null,
    };
    const old = await subject(
      context,
      domain,
      target,
      version?.learning_language,
    );
    if (preparing && !preparing.isCurrent())
      throw new LocalDataError("retired");
    if (
      allowReread &&
      preparing &&
      !old?.head &&
      !old?.failure &&
      (!old ||
        old.requiresPreparation ||
        old.snapshot.content_revision !== version?.content_revision)
    ) {
      // The reader can display text before the first study snapshot commits.
      // Reopen under the original admission and recheck the exact version and
      // edit fence. Already usable offline snapshots never wait on the network.
      await preparing.work;
      return saveIn(
        context,
        domain,
        target,
        command,
        version,
        false,
        preparing,
      );
    }
    if (!old) throw new LocalDataError("missing");
    if (old.failure) throw new LocalDataError(old.failure);
    if (old.requiresPreparation) throw new LocalDataError("conflict");
    if (domain === "study" || domain === "reading-target" || version)
      assertVersion(old, version);
    if (!validEvidence(domain, target, old.snapshot.learning_language, command))
      throw new LocalDataError("invalid-data");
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
    if (
      type === "study.record" ||
      type === "study.enroll" ||
      type === "reading.lookup"
    ) {
      if (
        (type === "reading.lookup" &&
          old.data.source_type &&
          command.value.source_type !== old.data.source_type) ||
        command.value.sentence_index >= (old.data.sentence_total ?? 0)
      )
        throw new LocalDataError("invalid-data");
    }
    if (
      type === "target.start" ||
      type === "target.help" ||
      type === "target.complete"
    ) {
      const data = readingTargetData(old.data);
      if (
        !isReadingTargetId(command.attempt_id) ||
        data.target.id !== target ||
        data.target.learning_language !== old.snapshot.learning_language
      )
        throw new LocalDataError("invalid-data");
      const attempt = data.attempt;
      if (type === "target.start") {
        if (!data.eligible || old.completed || attempt) {
          if (
            !old.completed &&
            attempt?.id === command.attempt_id &&
            old.targetStartOperationId
          )
            return {
              status: "saved-local",
              operation_id: old.targetStartOperationId,
              target_attempt: attempt,
            };
          throw new LocalDataError("conflict");
        }
        value.data.attempt = {
          id: command.attempt_id,
          evidence_count: 0,
          strongest_help: "none",
        };
        value.targetStartOperationId = operationId;
      } else {
        if (!attempt || attempt.id !== command.attempt_id)
          throw new LocalDataError("conflict");
        if (type === "target.complete") {
          if (
            !nonnegativeInteger(command.evidence_count) ||
            command.evidence_count !== attempt.evidence_count
          )
            throw new LocalDataError("conflict");
          if (old.completed && old.completionOperationId)
            return {
              status: "saved-local",
              operation_id: old.completionOperationId,
            };
          if (!data.eligible || old.completed)
            throw new LocalDataError("conflict");
          value.completed = true;
          value.completionOperationId = operationId;
        } else {
          if (
            !isReadingTargetId(command.event_id) ||
            !helpKinds.includes(command.kind)
          )
            throw new LocalDataError("invalid-data");
          const duplicate = old.helpEvents?.[command.event_id];
          if (duplicate) {
            if (duplicate.kind !== command.kind)
              throw new LocalDataError("conflict");
            return {
              status: "saved-local",
              operation_id: duplicate.operation,
              target_attempt: attempt,
            };
          }
          if (!data.eligible || old.completed)
            throw new LocalDataError("conflict");
          const count = attempt.evidence_count + 1;
          if (!Number.isSafeInteger(count))
            throw new LocalDataError("invalid-data");
          value.data.attempt = {
            ...attempt,
            evidence_count: count,
            strongest_help:
              helpStrength[command.kind] > helpStrength[attempt.strongest_help]
                ? command.kind
                : attempt.strongest_help,
          };
          value.helpEvents = {
            ...old.helpEvents,
            [command.event_id]: {
              kind: command.kind,
              count,
              operation: operationId,
            },
          };
        }
      }
    } else if (type === "podcast.start") {
      if (!old.data.eligible || old.completed)
        throw new LocalDataError("conflict");
      value.sessionRef = `local:${operationId}`;
      upserts.push(
        projectedRecord("review-sessions", value.sessionRef, {
          domain,
          target,
          version: versionOf(old),
        }),
      );
    } else if (type === "podcast.progress") {
      if (old.completed) throw new LocalDataError("conflict");
      value.data.progress_state = command.value as unknown as Record<
        string,
        unknown
      >;
    } else if (["podcast.complete", "podcast.abandon"].includes(type)) {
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
    const committed = await context
      .commit({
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
          payload: localValue({
            protocol_version: 3,
            learning_language: old.snapshot.learning_language,
            domain,
            target,
            content_revision: old.snapshot.content_revision,
            basis,
            command,
          } satisfies LearningEvidencePayload),
        },
      })
      .catch(async (error: unknown) => {
        if (
          allowReread &&
          type === "target.complete" &&
          !context.signal.aborted &&
          error instanceof LocalDataError &&
          error.code === "conflict"
        ) {
          const latest = (await context.checkpoint(fence.id))?.snapshot;
          if (latest?.endsWith(":ack") && latest !== fence.snapshot)
            return null;
        }
        throw error;
      });
    // An acknowledgement can win the local checkpoint race after the tap.
    // No operation was saved; read the same subject once more and recheck the
    // original material, attempt and evidence watermark before committing it.
    if (committed === null)
      return saveIn(context, domain, target, command, version, false);
    void runtime.flush().catch(() => undefined);
    return {
      status: "saved-local",
      operation_id: operationId,
      ...(domain === "reading-target" && value.data.attempt
        ? { target_attempt: value.data.attempt }
        : {}),
      ...(value.answerRef ? { answer_operation_id: value.answerRef } : {}),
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
    const intent = freezeCommand(command);
    const frozenVersion = version && { ...version };
    // Capture at the tap, before the serialized storage read can yield. Never
    // initiate a refresh or follow one started later for different material.
    const preparing =
      domain === "study" &&
      intent.type === "reading.lookup" &&
      frozenVersion?.content_revision
        ? runtime.pendingSynchronization(
            learningSubjectResource(
              domain,
              target,
              frozenVersion.learning_language,
            ),
          )
        : undefined;
    return serial(
      subjectId(domain, target, frozenVersion?.learning_language),
      (context, current) =>
        saveIn(
          context,
          domain,
          target,
          intent,
          frozenVersion,
          true,
          preparing && {
            work: preparing.work,
            isCurrent: () => current() && preparing.isCurrent(),
          },
        ),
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
        case "target.item": {
          if (!isReadingTargetId(request.targetId))
            throw new LocalDataError("invalid-data");
          const guard = authService.captureLocalAdmissionGuard();
          const admission = runtime.getAdmission();
          const context = await runtime.context();
          const check = () => {
            const now = runtime.getAdmission();
            if (
              !guard() ||
              context.signal.aborted ||
              signal?.aborted ||
              now?.scope !== admission?.scope ||
              now?.epoch !== admission?.epoch
            )
              throw new LocalDataError("retired");
          };
          check();
          const old = await subject(
            context,
            "reading-target",
            request.targetId,
            request.learningLanguage,
          );
          check();
          // Restore the exact pending/conflicted owner before considering HTTP.
          // A finished acknowledged owner may discover a later due cycle.
          let value = old;
          if (!old?.head && !old?.failure && !request.localOnly) {
            try {
              const resource = learningSubjectResource(
                "reading-target",
                request.targetId,
                request.learningLanguage,
              );
              const refresh = Boolean(
                request.refresh ||
                old?.requiresPreparation ||
                old?.completed ||
                old?.data.eligible === false,
              );
              // We already opened the durable owner above. Match the normal
              // local-first read rule without queuing the same read twice.
              const sync = runtime.synchronize(resource, refresh);
              if (!old || refresh) {
                await sync;
                check();
                value = await subject(
                  context,
                  "reading-target",
                  request.targetId,
                  request.learningLanguage,
                );
              } else {
                void sync.catch(() => undefined);
              }
            } catch (error) {
              if (!old?.completed) throw error;
              // A failed acquisition cannot undo an already durable completion.
            }
          }
          if (!value) throw new LocalDataError("missing");
          check();
          result = targetState(value);
          break;
        }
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
          const value = await prepared(
            "study",
            request.sourceId,
            signal,
            request.learningLanguage,
          );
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
      domain: "podcast",
      itemId: string | number,
      version?: LearningVersion,
    ): Promise<T> {
      const target = String(itemId),
        frozenVersion = version && { ...version },
        guard = authService.captureLocalAdmissionGuard(),
        epoch = runtime.getAdmission()?.epoch;
      await prepared(
        domain,
        target,
        undefined,
        frozenVersion?.learning_language,
      );
      if (!guard() || runtime.getAdmission()?.epoch !== epoch)
        throw new LocalDataError("retired");
      return serial(subjectId(domain, target), async (context) => {
        let value = (await subject(context, domain, target))!;
        if (value.completed || value.failure || value.requiresPreparation)
          throw new LocalDataError(value.failure ?? "conflict");
        if (frozenVersion) assertVersion(value, frozenVersion);
        const resumed = !!value.sessionRef || !!value.data.session_id;
        if (!value.sessionRef) {
          await saveIn(context, domain, target, { type: `${domain}.start` });
          value = (await subject(context, domain, target))!;
        }
        const data = value.data;
        return {
          item: data.item,
          review_session_id: value.sessionRef,
          progress_state: data.progress_state,
          resumed,
        } as T;
      });
    },
    async session(domain, reference, command) {
      const intent = freezeCommand(command);
      const guard = authService.captureLocalAdmissionGuard(),
        epoch = runtime.getAdmission()?.epoch;
      const context = await runtime.context();
      const pointer = (
        await readRecord(context, "review-sessions", String(reference))
      )?.value as unknown as
        | { domain: LearningDomain; target: string; version: LearningVersion }
        | undefined;
      if (!guard() || runtime.getAdmission()?.epoch !== epoch)
        throw new LocalDataError("retired");
      if (
        !pointer ||
        pointer.domain !== domain ||
        !isLearningLanguage(pointer.version?.learning_language)
      )
        throw new LocalDataError("missing");
      return serial(subjectId(domain, pointer.target), (captured) =>
        saveIn(captured, domain, pointer.target, intent, pointer.version),
      );
    },
  });
  runtime.registerCommand({
    id: "learning.evidence",
    async execute(operation, context) {
      const payload = operation.payload as unknown as LearningEvidencePayload;
      // Incompatible or corrupted journal rows retain their original payload
      // and block dependent work. Never recreate them from current material.
      if (
        payload?.protocol_version !== 3 ||
        "operation_id" in payload ||
        !validEvidence(
          payload.domain,
          payload.target,
          payload.learning_language,
          payload.command,
        ) ||
        operation.collection !== "review-items" ||
        operation.entityId !==
          subjectId(
            payload.domain,
            payload.target,
            payload.learning_language,
          ) ||
        operation.basis !== payload.basis ||
        !isReadingTargetId(operation.id) ||
        !(
          /^sha256:[a-f0-9]{64}$/.test(payload.basis) ||
          (payload.basis?.startsWith("after:") &&
            isReadingTargetId(payload.basis.slice(6)) &&
            payload.basis.slice(6) !== operation.id)
        )
      )
        return { status: "conflict" };
      const owner = await subject(
        context,
        payload.domain,
        payload.target,
        payload.learning_language,
      );
      if (
        !owner?.head ||
        owner.failure ||
        owner.requiresPreparation ||
        owner.snapshot.content_revision !== payload.content_revision
      )
        return { status: "conflict" };
      try {
        const current = authService.captureRuntimeGuard();
        const receipt = await runWithRequestDeadline(
          (signal) =>
            apiPost<LearningReceipt>(
              "/api/learning/local/evidence",
              { ...payload, operation_id: operation.id },
              {
                signal,
                mutationNotification: "none",
              },
            ),
          requestDeadlineMs,
          context.signal,
        );
        if (
          !receipt ||
          receipt.protocol_version !== payload.protocol_version ||
          receipt.learning_language !== payload.learning_language ||
          (payload.domain === "study" &&
            receipt.result?.learning_language !== payload.learning_language) ||
          !receipt.result ||
          typeof receipt.result !== "object" ||
          Array.isArray(receipt.result) ||
          receipt.operation_id !== operation.id ||
          receipt.domain !== payload.domain ||
          receipt.target !== payload.target ||
          receipt.content_revision !== payload.content_revision ||
          receipt.command_type !== payload.command.type ||
          !/^sha256:[a-f0-9]{64}$/.test(receipt.basis)
        )
          throw new LocalDataError("invalid-data");
        const receiptFence = {
          id: fenceId(operation.entityId),
          snapshot:
            (await context.checkpoint(fenceId(operation.entityId)))?.snapshot ??
            null,
        };
        const old = await subject(
          context,
          payload.domain,
          payload.target,
          payload.learning_language,
        );
        if (payload.command.type === "reading.lookup") {
          const expected = identifyLexicalItem(
            payload.command.value.word,
            payload.learning_language,
          );
          const result = receipt.result;
          if (
            "operation_id" in result ||
            result.learning_language !== expected.learningLanguage ||
            result.item_type !== expected.itemType ||
            result.canonical_text !== expected.canonicalText ||
            !nonnegativeInteger(result.id) ||
            result.id < 1 ||
            !["logged", "repeat_recorded", "duplicate_skipped"].includes(
              String(result.status),
            )
          )
            throw new LocalDataError("invalid-data");
        }
        const records: LocalRecord[] = [];
        // Enrollment is owned by a UUID target.
        // Never coerce these IDs to numbers or invent one for local acceptance.
        if (
          payload.domain === "study" &&
          ((payload.command.type === "study.enroll" &&
            !isReadingTargetId(receipt.result.id)) ||
            (payload.command.type === "study.record" &&
              receipt.result.review_item_id != null &&
              !isReadingTargetId(receipt.result.review_item_id)))
        )
          throw new LocalDataError("invalid-data");
        if (payload.domain === "reading-target") {
          const command = payload.command,
            result = receipt.result;
          if (
            !("attempt_id" in command) ||
            result.attempt_id !== command.attempt_id
          )
            throw new LocalDataError("invalid-data");
          if (command.type === "target.complete") {
            if (
              result.target_id !== payload.target ||
              !nonnegativeInteger(result.transition_id) ||
              result.transition_id < 1 ||
              !["Good", "Hard", "Again"].includes(String(result.rating)) ||
              typeof result.next_due_at !== "string" ||
              !Number.isFinite(Date.parse(result.next_due_at)) ||
              typeof result.answered_at !== "string" ||
              !Number.isFinite(Date.parse(result.answered_at))
            )
              throw new LocalDataError("invalid-data");
          } else if (
            command.type === "target.start" ||
            command.type === "target.help"
          ) {
            const expectedCount =
              command.type === "target.start"
                ? 0
                : old?.helpEvents?.[command.event_id]?.count;
            if (
              !nonnegativeInteger(result.evidence_count) ||
              (expectedCount !== undefined &&
                result.evidence_count !== expectedCount) ||
              !["none", ...helpKinds].includes(String(result.strongest_help))
            )
              throw new LocalDataError("invalid-data");
          }
        }
        if (
          payload.domain === "reading-target" &&
          payload.command.type === "target.complete"
        ) {
          const accepted = await acceptedReviewRecord(
            context,
            `reading_target:${payload.target}`,
            receipt.result.transition_id,
            operation.id,
          );
          if (accepted) records.push(accepted);
        }
        if (
          old &&
          (old.head === operation.id || payload.domain === "reading-target")
        ) {
          const value: Subject = {
            ...old,
            ...(old.head === operation.id
              ? { acceptedBasis: receipt.basis, head: null }
              : {}),
          };
          if (
            payload.domain === "reading-target" &&
            nonnegativeInteger(receipt.result.evidence_count)
          )
            value.acknowledgedEvidenceCount = Math.max(
              old.acknowledgedEvidenceCount ?? 0,
              receipt.result.evidence_count,
            );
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
        if (!current() || context.signal.aborted)
          throw new LocalDataError("retired");
        if (
          payload.command.type !== "target.start" &&
          payload.command.type !== "target.help"
        )
          publishApiMutation(
            context.scope,
            "POST",
            "/api/learning/local/evidence",
          );
        return {
          status: "acknowledged",
          records,
          checkpoint: marker(operation.entityId, `${operation.id}:ack`),
          // Replaying the exact receipt may retry; an obsolete projection
          // must not replace a newer local help or completion.
          ifCheckpoint: receiptFence,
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
        const old = await subject(
          context,
          payload.domain,
          payload.target,
          payload.learning_language,
        );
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
  const removers = (["podcast"] as const).flatMap((domain) => {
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
          return prepareQueueCandidate(context, domain, resource.id);
        },
      }),
    ];
  });
  // Prepare only retained workspace members, one target per bounded turn. The
  // catalogue is not a queue of eagerly fetched bodies or a new evidence owner.
  removers.push(
    runtime.registerRecipe({
      id: "learning:prepare:reading-target",
      feature: "learning",
      kind: "metadata",
      async run(context) {
        const id = "learning:prepare:reading-target";
        const cursor = (await context.checkpoint(id))?.cursor as
          { after?: { order: string; id: string } } | undefined;
        const page = await context.query({
          collection: "resource-snapshots",
          after: cursor?.after,
          limit: 100,
        });
        let after = page.next,
          attempted = false;
        for (const record of page.records) {
          if (!record.parent.startsWith("learning:workspace:v4:")) continue;
          const row = record.value as Record<string, unknown>;
          const task = (row.task ?? row) as {
            kind?: string;
            learning_language?: LearningLanguage;
            item_id?: unknown;
            eligible?: boolean;
            cycle?: number;
          };
          if (
            task.kind !== "reading_target" ||
            !isLearningLanguage(task.learning_language) ||
            !task.eligible ||
            !isReadingTargetId(task.item_id)
          )
            continue;
          const target = task.item_id,
            language = task.learning_language;
          const saved = await subject(
            context,
            "reading-target",
            target,
            language,
          );
          if (saved?.head || saved?.failure) continue;
          attempted = await attemptPreparation(
            context,
            `learning:prepare:v3:${language}:${subjectId("reading-target", target)}`,
            async () => {
              await runtime.synchronize(
                learningSubjectResource("reading-target", target, language),
                true,
              );
              if (!(await subject(context, "reading-target", target, language)))
                throw new LocalDataError("missing");
            },
            false,
            localInputDigest([language, target, task.cycle, row.revision]),
          );
          if (attempted) {
            after = { id: record.id, order: record.order };
            break;
          }
        }
        await context.commit({
          origin: "remote",
          checkpoint: {
            id,
            recipe: 1,
            snapshot: null,
            cursor: after
              ? { after: { id: after.id, order: after.order } }
              : {},
            coverage: after ? "partial" : "complete",
            synchronizedAt: Date.now(),
          },
        });
        return attempted || Boolean(after);
      },
    }),
  );
  if (content)
    removers.push(
      runtime.registerRecipe({
        id: "learning:reading-target-material",
        feature: "learning",
        kind: "asset",
        async run(context) {
          const id = "learning:reading-target-material";
          const cursor = (await context.checkpoint(id))?.cursor as
            { after?: { order: string; id: string } } | undefined;
          const page = await context.query({
            collection: "review-items",
            parent: "reading-target",
            after: cursor?.after,
            limit: 20,
          });
          let after = page.next,
            attempted = false;
          for (const record of page.records) {
            const saved = record.value as unknown as Subject;
            const sourceId = saved.data.target?.source_id;
            if (
              saved.snapshot.protocol_version !== 3 ||
              !isLearningLanguage(saved.snapshot.learning_language) ||
              saved.failure ||
              saved.completed ||
              !sourceId ||
              !/^(?:epub|plain_text):.+:\d+$/.test(sourceId)
            )
              continue;
            const result = await prepareReadingMaterial(
              context,
              content,
              sourceId,
              saved.snapshot.content_revision,
              true,
            );
            if (result.attempted) {
              after = { id: record.id, order: record.order };
              attempted = true;
              break;
            }
          }
          await context.commit({
            origin: "remote",
            checkpoint: {
              id,
              recipe: 1,
              snapshot: null,
              cursor: after
                ? { after: { id: after.id, order: after.order } }
                : {},
              coverage: after ? "partial" : "complete",
              synchronizedAt: Date.now(),
            },
          });
          return attempted || Boolean(after);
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
          // This job discovers a chapter's language. Its cursor belongs to
          // the source, not the account default. Once resolved, only the
          // captured language can supply the evidence owner and edit fence.
          const bindings = await Promise.all(
            enabledLanguages.map(async (language) => {
              const saved = await subject(context, "study", sourceId, language);
              const fence = await context.checkpoint(
                fenceId(subjectId("study", sourceId, language)),
              );
              return {
                language,
                blocked: Boolean(saved?.head || saved?.failure),
                edit: fence?.snapshot ?? null,
              };
            }),
          );
          if (bindings.every((binding) => binding.blocked)) continue;
          if (
            await attemptPreparation(
              context,
              `learning:prepare:v3:material:${localInputDigest(sourceId)}`,
              async () => {
                let language = DEFAULT_LEARNING_LANGUAGE;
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
                  const resolved = readingLookupLanguage(core.data);
                  if (!resolved) return;
                  language = resolved.learningLanguage;
                }
                if (
                  !bindings.some(
                    (binding) =>
                      binding.language === language && !binding.blocked,
                  )
                )
                  return;
                await runtime.synchronize(
                  learningSubjectResource("study", sourceId, language),
                  true,
                );
                if (!(await subject(context, "study", sourceId, language)))
                  throw new LocalDataError("missing");
              },
              false,
              await preparationRevision(
                context,
                "learning",
                localInputDigest([sourceId, revision, bindings]),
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
