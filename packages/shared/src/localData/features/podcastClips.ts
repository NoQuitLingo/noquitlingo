import {
  apiGet,
  apiPost,
  ApiError,
  bindLocalPodcastClipAccess,
  podcastReviewApi,
  runWithRequestDeadline,
  type PodcastClipBasis,
  type PodcastClipCommand,
  type PodcastClipPreparation,
  type PodcastClipReceipt,
  type PodcastReviewSessionResponse,
  type PodcastReviewInventoryResponse,
  type PodcastReviewEvidenceInput,
  type PodcastClipAudioLease,
} from "@noquitlingo/api";
import type { NavigationRequest } from "../../clientCache/resources/navigation";
import type { ClipTimedSpans } from "../../utils/clipTranscriptTiming";
import { getPodcastClipPlanScopeKey } from "../../utils/podcastClipPlan";
import { isLearningLanguage } from "@noquitlingo/language-core";
import { newLocalEvidenceId } from "../identity";
import { HELD_CLIP_SESSION_REVISION } from "../languageUpgrade";
import {
  LocalDataError,
  type LocalReadContext,
  type LocalResource,
} from "../contracts";
import { projectedRecord, readRecord, readRecords } from "../records";
import {
  getLocalDataRuntime,
  readLocalResource,
  type LocalDataRuntime,
} from "../runtime";
import { defineFeatureData } from "../registry";
import {
  acceptedReviewRecord,
  readReviewAcknowledgements,
} from "./reviewEligibility";
import {
  createPodcastClipAudioOwner,
  type PodcastClipAudioStorage,
} from "./podcastClipAudio";

export const podcastClipData = defineFeatureData({
  id: "podcast-clips",
  preparation: {
    mode: "coordinated",
    owner: "registerPodcastClips",
    detail:
      "Prepare new/due selections and bounded retained audio with retry checkpoints, session pins and playback leases.",
  },
  resources: [
    {
      id: "selection",
      policy: "synced-records",
      owner: "podcast-clips",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
    },
    {
      id: "audio",
      policy: "versioned-content",
      owner: "podcast-clip-audio",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
    },
  ],
  commands: [
    { id: "podcast-clip.evidence", mode: "local", owner: "podcast-clips" },
    { id: "podcast-clip.practice", mode: "local", owner: "podcast-clips" },
    {
      id: "scheduling",
      mode: "online",
      owner: "review-scheduling",
      reason:
        "The Clip owner derives the FSRS rating and due date from accepted evidence.",
    },
  ],
});
type Queue = "new" | "due";
interface ConflictOwner {
  session_id: number;
  queue_kind: Queue;
  scope_key: string;
}
function conflictOwner(value: unknown): ConflictOwner | undefined {
  if (!value || typeof value !== "object") return undefined;
  const owner = value as ConflictOwner;
  return Number.isSafeInteger(owner.session_id) &&
    owner.session_id > 0 &&
    ["new", "due"].includes(owner.queue_kind) &&
    /^(global|episode:[1-9]\d*)$/.test(owner.scope_key)
    ? {
        session_id: owner.session_id,
        queue_kind: owner.queue_kind,
        scope_key: owner.scope_key,
      }
    : undefined;
}
interface Session {
  session: PodcastReviewSessionResponse;
  selection: PodcastClipBasis[];
  startOperation: string;
  head: string | null;
  failure?: "conflict" | "restricted";
  conflictOwner?: ConflictOwner;
  recoveredBy?: string;
}
export class PodcastReviewScopeConflict extends LocalDataError {
  readonly owner: ConflictOwner;
  readonly canRecover: boolean;
  readonly localSessionId: string;
  constructor(value: Session & { conflictOwner: ConflictOwner }) {
    super("conflict");
    this.owner = value.conflictOwner;
    this.localSessionId = String(value.session.id);
    this.canRecover =
      value.head === value.startOperation &&
      value.session.items.every((item) => item.status === "pending");
  }
}
function sessionFailure(value: Session): LocalDataError {
  return value.failure === "conflict" && value.conflictOwner
    ? new PodcastReviewScopeConflict({
        ...value,
        conflictOwner: value.conflictOwner,
      })
    : new LocalDataError(value.failure ?? "conflict");
}
const preparedId = (queue: Queue, episodeId?: number) =>
  `clip:prepared:${queue}${episodeId ? `:episode:${episodeId}` : ""}`;
const admissionId = (queue: Queue) => `clip:admission:${queue}`;
async function assertQueueAdmission(context: LocalReadContext, queue: Queue) {
  if (await readRecord(context, "resource-snapshots", admissionId(queue)))
    throw new LocalDataError("restricted");
}
const activeId = (queue: Queue, episodeId?: number) =>
  `clip:active:${queue}${episodeId ? `:episode:${episodeId}` : ""}`;
const answerId = (clip: number) => `clip:answer:${clip}`;
export async function readPodcastTaskStates(
  context: LocalReadContext,
  tasks: readonly {
    key: string;
    kind: string;
    item_id: number;
    due_at?: string | null;
    queue_kind?: string | null;
    cycle?: number;
  }[],
): Promise<Set<string>> {
  const clips = tasks.filter((task) => task.kind === "podcast_clip");
  const rows = await readRecords(
    context,
    "review-items",
    clips.map((task) => answerId(task.item_id)),
  );
  const byId = new Map(
    rows.map((row) => [
      row.id,
      row.value as {
        session_id?: string;
        answered_at?: string;
        operation?: string;
      },
    ]),
  );
  const sessions = await readRecords(
    context,
    "review-sessions",
    rows.flatMap((row) => {
      const id = (row.value as { session_id?: string }).session_id;
      return id ? [id] : [];
    }),
  );
  const pendingIds = new Set(
    sessions
      .filter((row) => Boolean((row.value as unknown as Session).head))
      .map((row) => row.id),
  );
  const accepted = await readReviewAcknowledgements(
    context,
    clips.map((task) => task.key),
  );
  return new Set(
    clips
      .filter((task) => {
        const answer = byId.get(answerId(task.item_id));
        const acknowledgement = accepted.get(task.key);
        if (acknowledgement && task.cycle !== undefined) {
          const unconfirmed =
            answer?.operation && answer.operation !== acknowledgement.operation;
          return Boolean(
            unconfirmed || task.cycle < acknowledgement.transition,
          );
        }
        return (
          answer &&
          ((answer.session_id && pendingIds.has(answer.session_id)) ||
            task.queue_kind === "new" ||
            (answer.answered_at &&
              task.due_at &&
              Date.parse(task.due_at) <= Date.parse(answer.answered_at)))
        );
      })
      .map((task) => task.key),
  );
}
const fenceId = (id: string) => `clip:edit:${id}`;
const marker = (id: string, operation: string) => ({
  id: fenceId(id),
  recipe: 1,
  cursor: null,
  snapshot: operation,
  coverage: "complete" as const,
  synchronizedAt: Date.now(),
});
const sessionRecord = (value: Session) =>
  projectedRecord("review-sessions", String(value.session.id), value, {
    parent: "clip:sessions",
  });
const token = (value: PodcastClipBasis): PodcastClipBasis => ({
  learning_language: value.learning_language,
  transcript_revision: value.transcript_revision ?? null,
  clip_id: value.clip_id,
  basis: value.basis,
  content_revision: value.content_revision,
});
const pending = (value: Session) =>
  value.session.items.filter((item) => item.status === "pending");
function restoreSession(value: unknown): Session {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new LocalDataError("invalid-data");
  const row = value as Partial<Session>;
  const session = row.session;
  if (
    !session ||
    typeof session !== "object" ||
    Array.isArray(session) ||
    (typeof session.id !== "string" && typeof session.id !== "number") ||
    !["new", "due"].includes(session.queue_kind) ||
    (session.scope_key != null &&
      !/^(global|episode:[1-9]\d*)$/.test(session.scope_key)) ||
    !["active", "completed"].includes(session.status) ||
    !Array.isArray(session.items) ||
    session.items.length > 100 ||
    !Number.isSafeInteger(session.current_position) ||
    session.current_position < 0 ||
    !Number.isSafeInteger(session.total_count) ||
    session.total_count !== session.items.length ||
    typeof row.startOperation !== "string" ||
    !/^[a-f0-9-]{36}$/i.test(row.startOperation) ||
    session.id !== `local:${row.startOperation}` ||
    (row.head !== null &&
      (typeof row.head !== "string" || !/^[a-f0-9-]{36}$/i.test(row.head))) ||
    (row.failure !== undefined &&
      !["conflict", "restricted"].includes(row.failure)) ||
    (row.conflictOwner !== undefined &&
      (!conflictOwner(row.conflictOwner) ||
        row.conflictOwner.queue_kind !== session.queue_kind)) ||
    (row.recoveredBy !== undefined &&
      !/^local:[a-f0-9-]{36}$/i.test(row.recoveredBy)) ||
    !Array.isArray(row.selection) ||
    row.selection.length !== session.items.length ||
    row.selection.some(
      (item) =>
        !item ||
        !isLearningLanguage(item.learning_language) ||
        !Number.isSafeInteger(item.clip_id) ||
        item.clip_id < 1 ||
        !/^sha256:[a-f0-9]{64}$/.test(item.basis) ||
        !/^sha256:[a-f0-9]{64}$/.test(item.content_revision),
    )
  )
    throw new LocalDataError("invalid-data");
  const items = session.items;
  if (
    items.some(
      (item, index) =>
        !item ||
        item.id !== row.selection![index].clip_id ||
        item.position !== index ||
        !["pending", "answered"].includes(item.status),
    ) ||
    session.current_position !==
      (items.find((item) => item.status === "pending")?.position ??
        items.length) ||
    (session.status === "completed") !==
      items.every((item) => item.status === "answered") ||
    (session.completed_at != null &&
      !Number.isFinite(Date.parse(session.completed_at)))
  )
    throw new LocalDataError("invalid-data");
  if (
    session.scope_key?.startsWith("episode:") &&
    items.some(
      (item) => item.clip.episode_id !== Number(session.scope_key!.slice(8)),
    )
  )
    throw new LocalDataError("invalid-data");
  const prepared = projectPreparation(
    {
      protocol_version: 1,
      queue_kind: session.queue_kind,
      session_id: null,
      prepared_at: session.started_at,
      inventory: {
        new_count: 0,
        due_count: 0,
        pending_sync_count: 0,
        upload_failed_count: 0,
      },
      items: row.selection!.map((subject, index) => ({
        ...subject,
        clip: items[index].clip,
      })),
    },
    session.queue_kind,
  );
  return {
    startOperation: row.startOperation,
    head: row.head!,
    failure: row.failure,
    conflictOwner: conflictOwner(row.conflictOwner),
    recoveredBy: row.recoveredBy,
    selection: prepared.items.map(token),
    session: {
      id: session.id,
      queue_kind: session.queue_kind,
      scope_key: session.scope_key ?? "global",
      status: session.status,
      started_at: session.started_at,
      completed_at: session.completed_at,
      current_position: session.current_position,
      total_count: session.total_count,
      items: items.map((item, index) => ({
        id: item.id,
        position: index,
        status: item.status,
        clip: prepared.items[index].clip,
      })),
    },
  };
}

function projectTimedSpans(spans: ClipTimedSpans, text: string) {
  if (!Array.isArray(spans) || !spans.length || spans.length > text.length)
    return undefined;
  const length = Array.from(text).length;
  const projected: NonNullable<ClipTimedSpans> = [];
  let textEnd = 0;
  let timeEnd = 0;
  for (const span of spans) {
    if (!span) return undefined;
    const { text_start, text_end, start_ms, end_ms } = span;
    if (
      ![text_start, text_end, start_ms, end_ms].every(Number.isSafeInteger) ||
      text_start < textEnd ||
      text_end <= text_start ||
      text_end > length ||
      start_ms < timeEnd ||
      end_ms <= start_ms
    )
      return undefined;
    projected.push({ text_start, text_end, start_ms, end_ms });
    textEnd = text_end;
    timeEnd = end_ms;
  }
  return projected;
}

function projectPreparation(
  value: PodcastClipPreparation,
  queue: Queue,
): PodcastClipPreparation {
  if (
    !value ||
    typeof value !== "object" ||
    value.protocol_version !== 1 ||
    value.queue_kind !== queue ||
    !Array.isArray(value.items) ||
    value.items.length > 100 ||
    !Number.isFinite(Date.parse(value.prepared_at)) ||
    (value.session_id != null &&
      (typeof value.session_id !== "number" ||
        !Number.isSafeInteger(value.session_id) ||
        value.session_id < 1)) ||
    new Set(value.items.map((item) => item.clip_id)).size !== value.items.length
  )
    throw new LocalDataError("invalid-data");
  const items = value.items.map((item) => {
    const clip = item?.clip;
    if (!clip || typeof clip !== "object")
      throw new LocalDataError("invalid-data");
    const assetId = clip.asset_id;
    const assetSha256 = clip.asset_sha256;
    if (
      !isLearningLanguage(item.learning_language) ||
      clip.learning_language !== item.learning_language ||
      (clip.transcript_revision ?? null) !==
        (item.transcript_revision ?? null) ||
      clip.id !== item.clip_id ||
      !Number.isSafeInteger(clip.id) ||
      clip.id < 1 ||
      !Number.isSafeInteger(clip.episode_id) ||
      clip.episode_id < 1 ||
      !/^sha256:[a-f0-9]{64}$/.test(item.basis) ||
      !/^sha256:[a-f0-9]{64}$/.test(item.content_revision) ||
      typeof assetId !== "number" ||
      !Number.isSafeInteger(assetId) ||
      assetId < 1 ||
      typeof assetSha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(assetSha256) ||
      clip.status !== (queue === "new" ? "ready_new" : "scheduled") ||
      typeof clip.candidate_key !== "string" ||
      clip.candidate_key.length > 500 ||
      typeof clip.is_manual !== "boolean" ||
      [clip.source_title, clip.previous_context, clip.next_context].some(
        (text) =>
          text != null && (typeof text !== "string" || text.length > 100_000),
      ) ||
      (clip.source_sha256 != null &&
        !/^[a-f0-9]{64}$/.test(clip.source_sha256)) ||
      typeof clip.transcript !== "string" ||
      clip.transcript.length === 0 ||
      clip.transcript.length > 100_000 ||
      !Number.isFinite(clip.start_seconds) ||
      !Number.isFinite(clip.end_seconds) ||
      clip.end_seconds <= clip.start_seconds ||
      !Number.isFinite(clip.duration_seconds) ||
      clip.duration_seconds <= 0 ||
      typeof clip.title !== "string" ||
      clip.title.length > 10_000 ||
      !Array.isArray(clip.reasons) ||
      clip.reasons.length > 50 ||
      clip.reasons.some(
        (reason) => typeof reason !== "string" || reason.length > 500,
      )
    )
      throw new LocalDataError("invalid-data");
    return {
      ...token(item),
      clip: {
        id: clip.id,
        learning_language: clip.learning_language,
        transcript_revision: clip.transcript_revision ?? null,
        episode_id: clip.episode_id,
        candidate_key: clip.candidate_key,
        title: clip.title,
        source_title: clip.source_title,
        start_seconds: clip.start_seconds,
        end_seconds: clip.end_seconds,
        duration_seconds: clip.duration_seconds,
        transcript: clip.transcript,
        timed_spans: projectTimedSpans(clip.timed_spans, clip.transcript),
        previous_context: clip.previous_context,
        next_context: clip.next_context,
        reasons: clip.reasons,
        is_manual: clip.is_manual,
        status: clip.status,
        asset_id: assetId,
        asset_sha256: assetSha256,
        source_sha256: clip.source_sha256,
        asset_url: `/api/podcast-review/assets/${assetId}`,
        upload_error: null,
      },
    };
  });
  const inventory = value.inventory;
  if (!inventory || typeof inventory !== "object")
    throw new LocalDataError("invalid-data");
  for (const count of [
    inventory.due_count,
    inventory.new_count,
    inventory.pending_sync_count,
    inventory.upload_failed_count,
  ])
    if (!Number.isSafeInteger(count) || count < 0)
      throw new LocalDataError("invalid-data");
  if (
    inventory.next_due_at !== null &&
    inventory.next_due_at !== undefined &&
    !Number.isFinite(Date.parse(inventory.next_due_at))
  )
    throw new LocalDataError("invalid-data");
  return {
    protocol_version: 1,
    queue_kind: queue,
    prepared_at: value.prepared_at,
    session_id: value.session_id ?? null,
    episode_id: value.episode_id ?? null,
    inventory: {
      due_count: inventory.due_count,
      new_count: inventory.new_count,
      pending_sync_count: inventory.pending_sync_count,
      upload_failed_count: inventory.upload_failed_count,
      next_due_at: inventory.next_due_at,
      first_due_clip: queue === "due" ? (items[0]?.clip ?? null) : null,
      first_new_clip: queue === "new" ? (items[0]?.clip ?? null) : null,
    },
    items,
  };
}
function preparationResource(
  queue: Queue,
  episodeId?: number,
  preferredClipId?: number,
): LocalResource<PodcastClipPreparation> {
  const id = preparedId(queue, episodeId);
  return {
    id,
    feature: "podcast-clips",
    collections: ["resource-snapshots"],
    async read(context) {
      await assertQueueAdmission(context, queue);
      const row = await readRecord(context, "resource-snapshots", id);
      if (!row) return { data: undefined, complete: false };
      try {
        return {
          data: projectPreparation(
            row.value as unknown as PodcastClipPreparation,
            queue,
          ),
          complete: true,
        };
      } catch {
        // Treat a damaged retained window as unavailable so a fresh bounded
        // preparation can replace it when the selected source is reachable.
        return { data: undefined, complete: false };
      }
    },
    async synchronize(context) {
      let value: PodcastClipPreparation;
      try {
        value = projectPreparation(
          await runWithRequestDeadline(
            (signal) =>
              apiGet<PodcastClipPreparation>(
                `/api/podcast-review/local/prepare/${queue}${episodeId ? `?episode_id=${episodeId}${preferredClipId ? `&preferred_clip_id=${preferredClipId}` : ""}` : ""}`,
                { signal },
              ),
            10_000,
            context.signal,
          ),
          queue,
        );
      } catch (error) {
        if (
          error instanceof ApiError &&
          [403, 404, 410].includes(error.status)
        ) {
          await context.commit({
            origin: "remote",
            upserts: [
              projectedRecord("resource-snapshots", admissionId(queue), {
                restricted: true,
              }),
            ],
          });
        }
        throw error;
      }
      await context.commit({
        origin: "remote",
        removals: [
          { collection: "resource-snapshots", id: admissionId(queue) },
        ],
        upserts: [
          projectedRecord("resource-snapshots", id, value, {
            parent: "clip:prepared",
          }),
        ],
      });
    },
  };
}

export type PodcastClipPracticeEvidence = Omit<
  PodcastReviewEvidenceInput,
  "kind" | "metadata"
> & {
  kind: "subtitle_reveal" | "repeated_replay" | "practice_loop";
  metadata: { transcript_revision?: string };
};

export async function savePodcastClipPractice(
  episodeId: number,
  evidence: PodcastClipPracticeEvidence,
) {
  const runtime = getLocalDataRuntime();
  if (
    !runtime ||
    !isLearningLanguage(evidence.learning_language) ||
    evidence.session_key !== getPodcastClipPlanScopeKey(episodeId)
  ) {
    throw new LocalDataError("invalid-data");
  }
  await runtime.write({
    origin: "local",
    operation: {
      id: newLocalEvidenceId(),
      command: "podcast-clip.practice",
      collection: "resource-snapshots",
      entityId: JSON.stringify([
        evidence.learning_language,
        evidence.transcript_revision,
        evidence.session_key,
        evidence.evidence_key,
      ]),
      payload: { episodeId, evidence },
      basis: null,
    },
  });
}

export function registerPodcastClips(
  runtime: LocalDataRuntime,
  storage: PodcastClipAudioStorage,
  request: NavigationRequest,
) {
  runtime.registerCommand({
    id: "podcast-clip.practice",
    async execute(operation, context) {
      const { episodeId, evidence } = operation.payload as unknown as {
        episodeId: number;
        evidence: PodcastClipPracticeEvidence;
      };
      try {
        const saved = await podcastReviewApi.putEvidence(episodeId, evidence, {
          signal: context.signal,
          mutationNotification: "none",
        });
        if (
          saved.episode_id !== episodeId ||
          saved.learning_language !== evidence.learning_language ||
          (evidence.transcript_revision != null &&
            saved.transcript_revision !== evidence.transcript_revision) ||
          saved.session_key !== evidence.session_key ||
          saved.evidence_key !== evidence.evidence_key
        )
          throw new LocalDataError("invalid-data");
        return { status: "acknowledged" };
      } catch (error) {
        if (error instanceof ApiError) {
          if ([403, 404, 410].includes(error.status))
            return { status: "restricted" };
          if ([400, 409, 413, 422].includes(error.status))
            return { status: "conflict" };
        }
        throw error;
      }
    },
  });
  const audio = createPodcastClipAudioOwner(storage, request);
  const flights = new Map<string, Promise<unknown>>();
  const serial = <T>(
    context: LocalReadContext,
    queue: Queue,
    work: () => Promise<T>,
  ): Promise<T> => {
    const key = `${context.scope}:${queue}`;
    const next = (flights.get(key) ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => {
        await context.checkpoint(activeId(queue));
        return work();
      })
      .finally(() => {
        if (flights.get(key) === next) flights.delete(key);
      });
    flights.set(key, next);
    return next;
  };
  async function resumableSession(
    context: LocalReadContext,
    id: string | number,
  ) {
    const row = await readRecord(context, "review-sessions", String(id));
    if (!row) throw new LocalDataError("missing");
    if (row.revision === HELD_CLIP_SESSION_REVISION) return null;
    return restoreSession(row.value);
  }
  async function readSession(context: LocalReadContext, id: string | number) {
    const session = await resumableSession(context, id);
    if (!session) throw new LocalDataError("conflict");
    return session;
  }
  async function getSession(context: LocalReadContext, id: string | number) {
    const restored = await readSession(context, id);
    await assertQueueAdmission(context, restored.session.queue_kind);
    if (restored.failure) throw sessionFailure(restored);
    return restored;
  }
  async function resume(
    context: LocalReadContext,
    queue: Queue,
    episodeId?: number,
  ) {
    await assertQueueAdmission(context, queue);
    const matches = (value: Session) =>
      value.session.queue_kind === queue &&
      !value.recoveredBy &&
      (value.session.status === "active" || Boolean(value.head)) &&
      (!episodeId ||
        value.session.items.some(
          (item) =>
            item.clip.episode_id === episodeId &&
            (item.status === "pending" || Boolean(value.head)),
        ));
    // A completed pointer must not hide another active scope. Legacy pointers
    // also cover records predating the parent index used for scoped discovery.
    for (const key of [
      ...new Set([activeId(queue, episodeId), activeId(queue)]),
    ]) {
      const pointer = await readRecord(context, "resource-snapshots", key);
      if (!pointer) continue;
      const id = (pointer.value as { id?: unknown } | null)?.id;
      if (typeof id !== "string") throw new LocalDataError("invalid-data");
      const value = await resumableSession(context, id);
      if (!value) continue;
      if (value.session.queue_kind !== queue)
        throw new LocalDataError("invalid-data");
      if (matches(value)) {
        if (value.failure) throw sessionFailure(value);
        return value;
      }
    }
    let after;
    let oldest: Session | null = null;
    do {
      const page = await context.query({
        collection: "review-sessions",
        parent: "clip:sessions",
        limit: 100,
        after,
      });
      for (const row of page.records) {
        if (row.revision === HELD_CLIP_SESSION_REVISION) continue;
        const candidate = restoreSession(row.value);
        if (
          matches(candidate) &&
          (!oldest || candidate.session.started_at < oldest.session.started_at)
        )
          oldest = candidate;
      }
      after = page.next ?? undefined;
    } while (after);
    if (oldest?.failure) throw sessionFailure(oldest);
    return oldest;
  }
  async function unattempted(
    context: LocalReadContext,
    preparation: PodcastClipPreparation,
  ) {
    const items: PodcastClipPreparation["items"] = [];
    for (const item of preparation.items) {
      const answer = await readRecord(
        context,
        "review-items",
        answerId(item.clip_id),
      );
      if (
        (answer?.value as { basis?: string } | undefined)?.basis !== item.basis
      )
        items.push(item);
    }
    return items;
  }
  async function loadPrepared(queue: Queue, episodeId?: number) {
    const value = await readLocalResource(
      runtime,
      preparationResource(queue, episodeId),
    );
    runtime.wakeRecipe(`clip:audio:${queue}`);
    return value;
  }
  async function start(
    queue: Queue,
    limit: number,
    episodeId?: number,
    preferredClipId?: number,
    recoverSessionId?: string,
  ): Promise<PodcastReviewSessionResponse> {
    const context = await runtime.context();
    return serial(context, queue, async () => {
      const activeFence = {
        id: fenceId(activeId(queue, episodeId)),
        snapshot:
          (await context.checkpoint(fenceId(activeId(queue, episodeId))))
            ?.snapshot ?? null,
      };
      let recovering: Session | undefined;
      try {
        const active = await resume(context, queue, episodeId);
        if (active) return active.session;
      } catch (error) {
        if (
          !(error instanceof PodcastReviewScopeConflict) ||
          !error.canRecover ||
          error.localSessionId !== recoverSessionId ||
          !runtime.canSynchronize()
        )
          throw error;
        recovering = await readSession(context, error.localSessionId);
      }
      // A completed batch must acquire a fresh basis before a new selection.
      // Resume above always wins, including locally completed unconfirmed heads.
      if ((episodeId || recovering) && runtime.canSynchronize()) {
        await runtime.synchronize(
          preparationResource(queue, episodeId, preferredClipId),
          true,
        );
      }
      const preparation = await loadPrepared(queue, episodeId);
      // Recovery starts a distinct operation from freshly confirmed ownership.
      // The rejected start and all of its original evidence stay quarantined.
      if (
        recovering &&
        preparation.session_id !== recovering.conflictOwner?.session_id
      )
        throw sessionFailure(recovering);
      const candidates = await unattempted(context, preparation);
      const requestedLimit =
        Number.isSafeInteger(limit) && limit > 0 ? Math.min(100, limit) : 20;
      const leases: PodcastClipAudioLease[] = [];
      try {
        const ready = new Set<number>();
        const pin = async (item: PodcastClipPreparation["items"][number]) => {
          leases.push(
            await audio.open(context, item.clip, { localOnly: true }),
          );
          ready.add(item.clip_id);
        };
        for (const item of candidates) {
          try {
            await pin(item);
          } catch (error) {
            if (!(error instanceof LocalDataError) || error.code !== "missing")
              throw error;
          }
          if (!preparation.session_id && ready.size >= requestedLimit) break;
        }
        if (
          runtime.canSynchronize() &&
          (preparation.session_id || !ready.size)
        ) {
          // Foreground acquisition stays bounded; the recipe prepares the rest.
          // Gather readiness separately so a missing earlier asset cannot reorder
          // the exact pending selection of an existing server session.
          for (const item of candidates
            .filter((item) => !ready.has(item.clip_id))
            .slice(0, 3)) {
            try {
              await audio.prepare(context, item.clip);
              await pin(item);
              if (!preparation.session_id) break;
            } catch (error) {
              if (context.signal.aborted) throw error;
            }
          }
        }
        if (
          preparation.session_id &&
          !(episodeId && runtime.canSynchronize()) &&
          (ready.size !== preparation.items.length ||
            candidates.length !== preparation.items.length)
        )
          throw new LocalDataError("missing");
        const availableCandidates = candidates.filter(
          (item) =>
            (episodeId && runtime.canSynchronize()) || ready.has(item.clip_id),
        );
        let available = availableCandidates.slice(
          0,
          preparation.session_id ? 100 : requestedLimit,
        );
        const preferred = preferredClipId
          ? availableCandidates.find((item) => item.clip_id === preferredClipId)
          : undefined;
        if (
          !preparation.session_id &&
          preferred &&
          !available.includes(preferred)
        ) {
          available = [
            ...available.slice(0, requestedLimit - 1),
            preferred,
          ].sort(
            (a, b) =>
              a.clip.start_seconds - b.clip.start_seconds ||
              a.clip.end_seconds - b.clip.end_seconds ||
              a.clip_id - b.clip_id,
          );
        }
        if (!available.length) throw new LocalDataError("missing");
        const operation = newLocalEvidenceId(),
          id = `local:${operation}`;
        const selection = available.map(token);
        const command: PodcastClipCommand = {
          type: "clip.start",
          queue_kind: queue,
          expected_session_id: preparation.session_id ?? null,
          ...(preparation.episode_id
            ? { episode_id: preparation.episode_id }
            : {}),
          selection,
        };
        const value: Session = {
          selection,
          startOperation: operation,
          head: operation,
          session: {
            id,
            queue_kind: queue,
            scope_key: preparation.episode_id
              ? `episode:${preparation.episode_id}`
              : "global",
            status: "active",
            started_at: new Date().toISOString(),
            completed_at: null,
            current_position: 0,
            total_count: available.length,
            items: available.map((item, position) => ({
              id: item.clip_id,
              position,
              status: "pending",
              clip: item.clip,
            })),
          },
        };
        await context.commit({
          origin: "local",
          ifCheckpoint: activeFence,
          checkpoint: marker(activeId(queue, episodeId), operation),
          upserts: [
            sessionRecord(value),
            ...(recovering
              ? [sessionRecord({ ...recovering, recoveredBy: id })]
              : []),
            projectedRecord(
              "resource-snapshots",
              activeId(queue, episodeId),
              { id },
              { parent: "clip:active" },
            ),
          ],
          operation: {
            id: operation,
            command: "podcast-clip.evidence",
            collection: "review-sessions",
            entityId: id,
            basis: null,
            payload: { protocol_version: 1, command } as never,
          },
        });
        void runtime.flush().catch(() => undefined);
        return value.session;
      } finally {
        leases.forEach((lease) => lease.release());
      }
    });
  }
  async function inventory(
    options: { localOnly?: boolean } = {},
  ): Promise<PodcastReviewInventoryResponse> {
    const context = await runtime.context();
    const dueSaved = await preparationResource("due").read(context);
    const newSaved = await preparationResource("new").read(context);
    let due = dueSaved.data,
      fresh = newSaved.data;
    if (!options.localOnly && (due || fresh)) {
      void loadPrepared("due").catch(() => undefined);
      void loadPrepared("new").catch(() => undefined);
    } else if (!options.localOnly) {
      const acquisitions = await Promise.allSettled([
        loadPrepared("due"),
        loadPrepared("new"),
      ]);
      due =
        acquisitions[0].status === "fulfilled"
          ? acquisitions[0].value
          : undefined;
      fresh =
        acquisitions[1].status === "fulfilled"
          ? acquisitions[1].value
          : undefined;
    }
    const activeDue = await resume(context, "due"),
      activeNew = await resume(context, "new");
    if (!due && !fresh && !activeDue && !activeNew)
      throw new LocalDataError("missing");
    const dueItems = due ? await unattempted(context, due) : [];
    const newItems = fresh ? await unattempted(context, fresh) : [];
    const pendingDue = activeDue ? pending(activeDue) : [];
    const pendingNew = activeNew ? pending(activeNew) : [];
    const latest =
      due && fresh
        ? Date.parse(due.prepared_at) > Date.parse(fresh.prepared_at)
          ? due
          : fresh
        : (due ?? fresh);
    await assertQueueAdmission(context, "due");
    await assertQueueAdmission(context, "new");
    return {
      pending_sync_count: latest?.inventory.pending_sync_count ?? 0,
      upload_failed_count: latest?.inventory.upload_failed_count ?? 0,
      next_due_at: latest?.inventory.next_due_at ?? null,
      due_count: Math.max(
        pendingDue.length,
        due
          ? due.inventory.due_count - (due.items.length - dueItems.length)
          : 0,
      ),
      new_count: Math.max(
        pendingNew.length,
        fresh
          ? fresh.inventory.new_count - (fresh.items.length - newItems.length)
          : 0,
      ),
      first_due_clip: pendingDue[0]?.clip ?? dueItems[0]?.clip ?? null,
      first_new_clip: pendingNew[0]?.clip ?? newItems[0]?.clip ?? null,
    };
  }
  const unbind = bindLocalPodcastClipAccess({
    inventory,
    start,
    async resume(queue, episodeId) {
      return (
        (await resume(await runtime.context(), queue, episodeId))?.session ??
        null
      );
    },
    async retry(queue, episodeId) {
      const context = await runtime.context();
      if (await readRecord(context, "resource-snapshots", admissionId(queue))) {
        await runtime.synchronize(preparationResource(queue, episodeId), true);
        await assertQueueAdmission(context, queue);
      }
      try {
        await resume(context, queue, episodeId);
      } catch (error) {
        if (error instanceof PodcastReviewScopeConflict && error.canRecover) {
          await start(queue, 100, episodeId, undefined, error.localSessionId);
        } else if (error instanceof PodcastReviewScopeConflict) throw error;
        // Existing generic quarantine is deliberately not retried as new work.
      }
      runtime.wakeRecipe(preparedId(queue));
      runtime.wakeRecipe(`clip:audio:${queue}`);
    },
    subscribe(listener) {
      let admission = runtime.getAdmission();
      return runtime.subscribe((change) => {
        const next = runtime.getAdmission();
        if (
          admission?.scope !== next?.scope ||
          admission?.epoch !== next?.epoch
        ) {
          admission = next;
          listener("scope");
        } else if (
          change?.kind === "commit" &&
          change.collections.some((collection) =>
            ["resource-snapshots", "review-items", "review-sessions"].includes(
              collection,
            ),
          )
        ) {
          listener("commit");
        }
      });
    },
    async session(id) {
      const context = await runtime.context();
      if (String(id).startsWith("local:"))
        return (await getSession(context, id)).session;
      for (const queue of ["due", "new"] as const) {
        const row = await readRecord(
          context,
          "resource-snapshots",
          preparedId(queue),
        );
        if (
          (row?.value as unknown as PodcastClipPreparation | undefined)
            ?.session_id === Number(id)
        )
          return start(queue, 100);
      }
      let after;
      do {
        const page = await context.query({
          collection: "resource-snapshots",
          parent: "clip:prepared",
          limit: 100,
          after,
        });
        for (const row of page.records) {
          const prepared = row.value as unknown as PodcastClipPreparation;
          if (prepared.session_id === Number(id))
            return start(
              prepared.queue_kind,
              100,
              prepared.episode_id ?? undefined,
            );
        }
        after = page.next ?? undefined;
      } while (after);
      throw new LocalDataError("missing");
    },
    async answer(id, itemId, answer) {
      const context = await runtime.context(),
        initial = await getSession(context, id);
      return serial(context, initial.session.queue_kind, async () => {
        const fence = {
          id: fenceId(String(id)),
          snapshot:
            (await context.checkpoint(fenceId(String(id))))?.snapshot ?? null,
        };
        const value = await getSession(context, id);
        const item = pending(value).find(
          (candidate) => String(candidate.id) === String(itemId),
        );
        if (!item) throw new LocalDataError("conflict");
        const subject = value.selection.find(
          (selected) => selected.clip_id === item.clip.id,
        );
        if (
          !subject ||
          !["understood", "still_unclear"].includes(answer.outcome) ||
          Object.keys(answer.assistance).length > 20 ||
          Object.values(answer.assistance).some(
            (flag) => typeof flag !== "boolean",
          )
        )
          throw new LocalDataError("invalid-data");
        const operation = newLocalEvidenceId();
        const command: PodcastClipCommand = {
          type: "clip.answer",
          session: value.startOperation,
          subject,
          ...answer,
        };
        item.status = "answered";
        const next = pending(value)[0];
        value.session.current_position =
          next?.position ?? value.session.total_count;
        if (!next) {
          value.session.status = "completed";
          value.session.completed_at = new Date().toISOString();
        }
        value.head = operation;
        await context.commit({
          origin: "local",
          ifCheckpoint: fence,
          checkpoint: marker(String(id), operation),
          upserts: [
            sessionRecord(value),
            projectedRecord("review-items", answerId(subject.clip_id), {
              ...subject,
              operation,
              session_id: String(id),
              answered_at: new Date().toISOString(),
            }),
          ],
          operation: {
            id: operation,
            command: "podcast-clip.evidence",
            collection: "review-sessions",
            entityId: String(id),
            basis: subject.basis,
            payload: { protocol_version: 1, command } as never,
          },
        });
        void runtime.flush().catch(() => undefined);
        return {
          status: "saved-local" as const,
          operation_id: operation,
          session: value.session,
        };
      });
    },
    async audio(clip) {
      const context = await runtime.context();
      return audio.open(context, clip, {
        localOnly: !runtime.canSynchronize(),
      });
    },
  });
  runtime.registerCommand({
    id: "podcast-clip.evidence",
    async execute(operation, context) {
      const payload = operation.payload as unknown as {
        protocol_version: 1;
        command: PodcastClipCommand;
      };
      try {
        const receipt = await runWithRequestDeadline(
          (signal) =>
            apiPost<PodcastClipReceipt>(
              "/api/podcast-review/local/evidence",
              { ...payload, operation_id: operation.id },
              { signal },
            ),
          10_000,
          context.signal,
        );
        if (
          receipt.protocol_version !== 1 ||
          receipt.operation_id !== operation.id ||
          receipt.command_type !== payload.command.type
        )
          throw new LocalDataError("invalid-data");
        const value = await readSession(context, operation.entityId);
        const records =
          value.head === operation.id
            ? [sessionRecord({ ...value, head: null })]
            : [];
        if (payload.command.type === "clip.answer") {
          const accepted = await acceptedReviewRecord(
            context,
            `podcast_clip:${payload.command.subject.clip_id}`,
            receipt.result.transition_id,
            operation.id,
          );
          if (accepted) records.push(accepted);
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
        const failure = [403, 404, 410].includes(error.status)
          ? "restricted"
          : "conflict";
        const fence = {
          id: fenceId(operation.entityId),
          snapshot:
            (await context.checkpoint(fenceId(operation.entityId)))?.snapshot ??
            null,
        };
        const value = await readSession(context, operation.entityId);
        await context.commit({
          origin: "local",
          ifCheckpoint: fence,
          checkpoint: marker(operation.entityId, `${operation.id}:${failure}`),
          upserts: [
            sessionRecord({
              ...value,
              failure,
              conflictOwner:
                error.code === "podcast_review.scope_conflict"
                  ? conflictOwner(error.params)
                  : undefined,
            }),
          ],
        });
        return { status: failure };
      }
    },
  });
  const removers = (["due", "new"] as const).flatMap((queue) => [
    runtime.registerRecipe({
      id: preparedId(queue),
      feature: "podcast-clips",
      kind: "metadata",
      async run() {
        await runtime.synchronize(preparationResource(queue));
        runtime.wakeRecipe(`clip:audio:${queue}`);
        return false;
      },
    }),
    runtime.registerRecipe({
      id: `clip:audio:${queue}`,
      feature: "podcast-clips",
      kind: "asset",
      async run(context) {
        await assertQueueAdmission(context, queue);
        const row = await readRecord(
          context,
          "resource-snapshots",
          preparedId(queue),
        );
        if (!row) return false;
        const preparation = projectPreparation(
          row.value as unknown as PodcastClipPreparation,
          queue,
        );
        for (const item of await unattempted(context, preparation)) {
          const id = `clip:prepare-audio:${item.clip_id}:${item.clip.asset_sha256}`;
          const cursor = (await context.checkpoint(id))?.cursor as {
            retryAt?: number;
            failures?: number;
          } | null;
          if ((cursor?.retryAt ?? 0) > Date.now()) continue;
          let failures = 0;
          // Background windows cannot evict each other's retained assets and
          // repeatedly download them when their combined size exceeds the budget.
          try {
            if (await audio.ready(context, item.clip)) continue;
            await audio.prepare(context, item.clip, { evict: false });
          } catch (error) {
            if (context.signal.aborted) throw error;
            failures = Math.min(8, (cursor?.failures ?? 0) + 1);
          }
          await context.commit({
            origin: "remote",
            checkpoint: {
              id,
              recipe: 1,
              snapshot: item.clip.asset_sha256!,
              cursor: {
                failures,
                retryAt: failures
                  ? Date.now() + Math.min(300_000, 2000 * 2 ** failures)
                  : 0,
              },
              coverage: failures ? "partial" : "complete",
              synchronizedAt: Date.now(),
            },
          });
          return true;
        }
        return false;
      },
    }),
  ]);
  return () => {
    unbind();
    removers.forEach((remove) => remove());
  };
}
