import {
  authFetch,
  isReadingTargetId,
  reviewWorkspacePath,
  type PodcastReviewClipResponse,
  type ReviewWorkspacePage,
  type ReviewWorkspaceRows,
  type ReviewWorkspaceScope,
  type ReviewWorkspaceTask,
  type ReviewWorkspaceView,
  type ReviewWorkspaceContribution,
} from "@noquitlingo/api";
import { fetchConditionalCacheJson } from "../../clientCache/conditionalJson";
import { CacheReadError } from "../../clientCache/errors";
import {
  cacheSafeResourceUrl,
  type NavigationRequest,
} from "../../clientCache/resources/navigation";
import {
  LocalDataError,
  type LocalReadContext,
  type LocalResource,
} from "../contracts";
import { localInputDigest } from "../identity";
import { projectedRecord, readRecord, readRecords } from "../records";
import { readLearningTaskStates } from "./learning";
import { readPodcastTaskStates } from "./podcastClips";
import { reviewCountCandidates } from "./reviewEligibility";
import { masteryKey, readMasteredTerms } from "./vocabulary";
import {
  canonicalizeText,
  isLearningLanguage,
  type LearningLanguage,
} from "@noquitlingo/language-core";

// Keep the server's target kind, even if an older item's display text
// would be classified differently by the current processor.
export function reviewMasteryKey(
  entry: ReviewWorkspaceRows["entries"],
): string {
  const language = entry.task.learning_language;
  if (
    !isLearningLanguage(language) ||
    entry.task.kind !== "reading_target" ||
    entry.material_status === "unresolved" ||
    (entry.kind !== "word" && entry.kind !== "phrase")
  )
    return "";
  return masteryKey({
    learningLanguage: language,
    itemType: entry.kind,
    canonicalText: canonicalizeText(entry.text, language),
  });
}

type Row = Record<string, unknown>;
const invalid = (): never => {
  throw new LocalDataError("invalid-data");
};
const object = (value: unknown): Row =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Row)
    : invalid();
const text = (value: unknown): string =>
  typeof value === "string" && value.length <= 65_536 ? value : invalid();
const count = (value: unknown): number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : invalid();
const optionalText = (value: unknown) => (value == null ? null : text(value));
const bool = (value: unknown): boolean =>
  typeof value === "boolean" ? value : invalid();
const seconds = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : invalid();
const oneOf = <T extends string>(value: unknown, values: readonly T[]): T =>
  values.includes(value as T) ? (value as T) : invalid();

function clip(
  value: unknown,
  owner: ReviewWorkspaceTask,
): PodcastReviewClipResponse {
  const row = object(value);
  if (
    owner.kind !== "podcast_clip" ||
    row.id !== owner.item_id ||
    row.learning_language !== owner.learning_language
  )
    return invalid();
  const asset = row.asset_id == null ? null : count(row.asset_id);
  const sha = optionalText(row.asset_sha256);
  if (sha && !/^[a-f0-9]{64}$/.test(sha)) invalid();
  if (!Array.isArray(row.reasons) || row.reasons.length > 50) invalid();
  return {
    id: count(row.id),
    learning_language: owner.learning_language,
    transcript_revision: optionalText(row.transcript_revision),
    episode_id: count(row.episode_id),
    candidate_key: text(row.candidate_key),
    title: text(row.title),
    source_title: optionalText(row.source_title),
    start_seconds: seconds(row.start_seconds),
    end_seconds: seconds(row.end_seconds),
    duration_seconds: seconds(row.duration_seconds),
    transcript: text(row.transcript),
    previous_context: optionalText(row.previous_context),
    next_context: optionalText(row.next_context),
    reasons: (row.reasons as unknown[]).map(text),
    is_manual: bool(row.is_manual),
    status: oneOf(row.status, [
      "awaiting_upload",
      "ready_new",
      "scheduled",
      "upload_failed",
    ]),
    asset_id: asset,
    asset_sha256: sha,
    source_sha256: optionalText(row.source_sha256),
    asset_url: asset ? `/api/podcast-review/assets/${asset}` : null,
    upload_error: optionalText(row.upload_error),
  };
}
function task(
  value: unknown,
  language?: LearningLanguage,
): ReviewWorkspaceTask {
  const row = object(value);
  const kind = oneOf(row.kind, ["reading_target", "podcast_clip"]);
  const itemId =
    kind === "reading_target"
      ? isReadingTargetId(row.item_id)
        ? row.item_id
        : invalid()
      : count(row.item_id);
  const key = text(row.key);
  if (
    key !== `${kind}:${itemId}` ||
    !isLearningLanguage(row.learning_language) ||
    (language != null && language !== row.learning_language)
  )
    return invalid();
  return {
    learning_language: row.learning_language,
    key,
    kind,
    item_id: itemId,
    source_id: text(row.source_id),
    unit_id: text(row.unit_id),
    eligible: bool(row.eligible),
    due_at: optionalText(row.due_at),
    cycle: row.cycle === undefined ? 0 : count(row.cycle),
    queue_kind:
      row.queue_kind == null
        ? null
        : oneOf(row.queue_kind, ["new", "due"] as const),
  };
}
function unit(value: unknown): ReviewWorkspaceRows["units"] {
  const row = object(value);
  if (
    typeof row.unit_index !== "number" ||
    !Number.isSafeInteger(row.unit_index)
  )
    return invalid();
  return {
    id: text(row.id),
    material_status: oneOf(
      row.material_status === undefined ? "canonical" : row.material_status,
      ["canonical", "unresolved"],
    ),
    title: text(row.title),
    cover_url: cacheSafeResourceUrl(row.cover_url),
    entry_count: count(row.entry_count),
    eligible_task_count: count(row.eligible_task_count),
    source_id: text(row.source_id),
    source_title: text(row.source_title),
    source_type: text(row.source_type),
    unit_index: row.unit_index,
    revision: optionalText(row.revision),
    preview: text(row.preview),
    episode_id: row.episode_id == null ? null : count(row.episode_id),
  };
}
export function projectReviewWorkspacePage<V extends ReviewWorkspaceView>(
  view: V,
  input: unknown,
  language?: LearningLanguage,
): ReviewWorkspacePage<ReviewWorkspaceRows[V]> {
  const page = object(input);
  if (!Array.isArray(page.items) || page.items.length > 100) invalid();
  const items = (page.items as unknown[]).map((value) => {
    const row = object(value);
    if (view === "tasks") return task(row, language);
    if (view === "units") return unit(row);
    const base = {
      id: text(row.id),
      material_status: oneOf(
        row.material_status === undefined ? "canonical" : row.material_status,
        ["canonical", "unresolved"],
      ),
    };
    if (view === "entries") {
      const owner = task(row.task, language);
      return {
        ...base,
        task: owner,
        kind: oneOf(row.kind, ["word", "phrase", "sentence", "clip"]),
        text: text(row.text),
        context: text(row.context),
        revision: optionalText(row.revision),
        sentence_index:
          row.sentence_index == null ? null : count(row.sentence_index),
        start_seconds:
          row.start_seconds == null ? null : seconds(row.start_seconds),
        end_seconds: row.end_seconds == null ? null : seconds(row.end_seconds),
        clip: row.clip == null ? null : clip(row.clip, owner),
      };
    }
    const summary = {
      ...base,
      title: text(row.title),
      cover_url: cacheSafeResourceUrl(row.cover_url),
      entry_count: count(row.entry_count),
      eligible_task_count: count(row.eligible_task_count),
    };
    const source = {
      ...summary,
      index_initial: oneOf(row.index_initial, [
        ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ",
        "#",
      ]),
      sort_key: text(row.sort_key),
      unit_count: count(row.unit_count),
    };
    if (view === "sources") return source;
    if (
      !Array.isArray(row.units) ||
      row.units.length === 0 ||
      row.units.length !== source.unit_count
    )
      invalid();
    // The page limit counts books. A complete bundled book can have >100 units.
    const units = (row.units as unknown[]).map(unit);
    if (
      units.some((item) => item.source_id !== source.id) ||
      new Set(units.map((item) => item.id)).size !== units.length
    )
      invalid();
    return { ...source, units };
  }) as ReviewWorkspaceRows[V][];
  if (
    page.contributions !== undefined &&
    (!Array.isArray(page.contributions) || page.contributions.length > 100)
  )
    invalid();
  const initials: Record<string, number> = {};
  for (const [key, value] of Object.entries(object(page.initials ?? {}))) {
    if (/^[A-Z#]$/.test(key)) initials[key] = count(value);
  }
  return {
    items,
    total_count: count(page.total_count),
    entry_count: count(page.entry_count),
    eligible_task_count: count(page.eligible_task_count),
    next_cursor: optionalText(page.next_cursor),
    version: text(page.version),
    complete: bool(page.complete),
    initials,
    contributions: ((page.contributions ?? []) as unknown[]).map((value) => {
      const row = object(value);
      const key = text(row.key);
      const counted = bool(row.counted);
      const owner = row.task == null ? null : task(row.task, language);
      if (
        (counted && (!owner || !owner.eligible || owner.key !== key)) ||
        (!counted && owner)
      )
        invalid();
      return { key, counted, task: owner };
    }),
  };
}

interface Membership {
  ids: string[];
  page: Omit<ReviewWorkspacePage<never>, "items">;
}
export interface ReviewWorkspaceWindow<T> extends ReviewWorkspacePage<T> {
  hasMore: boolean;
  /** A retained partial window never claims to be a complete offline directory. */
  retained: boolean;
  eligibleCountReady?: boolean;
  countSignature?: string;
  /** Suppressed rows still occupy slots in the server's paginated window. */
  masteredTaskKeys?: string[];
  /** Server-ineligible, retained Reading targets only, before local suppression. */
  retainedBrowseTaskKeys?: string[];
}

export function loadedReviewRows(page: ReviewWorkspaceWindow<unknown>) {
  return page.items.length + (page.masteredTaskKeys?.length ?? 0);
}

/** Committed, bounded catalog windows. Membership is separate from task evidence.
 * Expanding a local window shares one acquisition and never prepares all bodies. */
export function reviewWorkspaceResource<V extends ReviewWorkspaceView>(
  request: NavigationRequest = authFetch,
  view: V,
  scope: ReviewWorkspaceScope & { learning_language?: LearningLanguage },
  windowSize: number,
  pageSize = view === "sources"
    ? 8
    : view === "units" || view === "books"
      ? 6
      : 40,
): LocalResource<ReviewWorkspaceWindow<ReviewWorkspaceRows[V]>> {
  if (
    scope.learning_language !== undefined &&
    !isLearningLanguage(scope.learning_language)
  )
    invalid();
  const identity = reviewWorkspacePath(view, scope, null, pageSize);
  // Reading navigation only consumes the per-row eligibility. Reconcile the
  // full scope count where it is displayed or gates the toolbar, not on each
  // agenda/window read while moving through targets.
  const readingEntries = scope.category === "reading" && view === "entries";
  const reconcileCount =
    scope.category !== "reading" || (view !== "entries" && view !== "tasks");
  const id = `learning:workspace:v4:${localInputDigest(identity)}`;
  const admissionId = `${id}:admission`;
  const rowId = (key: string) => `${id}:row:${localInputDigest(key)}`;
  let transient:
    | {
        scope: string;
        signal: AbortSignal;
        data: ReviewWorkspaceWindow<ReviewWorkspaceRows[V]>;
      }
    | undefined;
  async function membership(context: LocalReadContext) {
    return (await readRecord(context, "resource-snapshots", id))
      ?.value as unknown as Membership | undefined;
  }
  async function fetchPage(
    context: LocalReadContext,
    cursor: string | null | undefined,
    limit: number,
    keys: readonly string[],
  ) {
    try {
      return await fetchConditionalCacheJson({
        signal: context.signal,
        validators: {},
        maxResponseBytes: 1_500_000,
        request: (init) =>
          request(reviewWorkspacePath(view, scope, cursor, limit, keys), init),
        project: (value) =>
          projectReviewWorkspacePage(view, value, scope.learning_language),
      });
    } catch (error) {
      if (
        error instanceof CacheReadError &&
        ["forbidden", "not-found"].includes(error.code)
      ) {
        transient = undefined;
        await context.commit({
          origin: "remote",
          upserts: [
            projectedRecord(
              "resource-snapshots",
              admissionId,
              { restricted: true },
              { parent: id },
            ),
          ],
        });
      }
      throw error;
    }
  }
  return {
    feature: "learning",
    id,
    queryKey: `${id}:window:${windowSize}`,
    collections: [
      "resource-snapshots",
      "review-items",
      "review-sessions",
      ...(readingEntries ? (["vocabulary"] as const) : []),
    ],
    checkpoints: [id],
    // Membership, admission and all stored rows belong to this workspace.
    // Keep journal, mixed and unknown notifications conservative.
    shouldReread(change) {
      return (
        !change.records?.length ||
        change.checkpoints?.includes(id) === true ||
        change.collections.some(
          (collection) =>
            collection !== "resource-snapshots" && collection !== "vocabulary",
        ) ||
        change.records.some(
          (record) =>
            record.id === id ||
            record.id.startsWith(`${id}:`) ||
            (readingEntries && record.id.startsWith("mastery:")),
        )
      );
    },
    refreshMs: 30_000,
    async isSynchronizationComplete(context) {
      const saved = await membership(context);
      if (!saved || (saved.page.next_cursor && saved.ids.length < windowSize))
        return false;
      if (!reconcileCount) return true;
      const proven = new Set(
        saved.page.contributions?.map((proof) => proof.key),
      );
      return (await reviewCountCandidates(context, scope.category)).every(
        (key) => proven.has(key),
      );
    },
    async read(context) {
      const state = await readRecords(context, "resource-snapshots", [
        id,
        admissionId,
      ]);
      if (state.some((row) => row.id === admissionId))
        throw new LocalDataError("restricted");
      const volatile =
        transient?.scope === context.scope && !transient.signal.aborted
          ? transient.data
          : undefined;
      const saved = state.find((row) => row.id === id)?.value as unknown as
        Membership | undefined;
      if (!saved && !volatile) return { complete: false };
      const ids = saved?.ids.slice(0, windowSize) ?? [];
      const rows = volatile
        ? []
        : await readRecords(context, "resource-snapshots", ids);
      const byId = new Map(rows.map((row) => [row.id, row]));
      let items =
        volatile?.items ??
        ids.flatMap((key) => {
          const row = byId.get(key);
          return row ? [row.value as unknown as ReviewWorkspaceRows[V]] : [];
        });
      const summary = (volatile ?? saved?.page)!;
      const proofs = new Map(
        (reconcileCount ? (summary.contributions ?? []) : []).map((proof) => [
          proof.key,
          proof,
        ]),
      );
      const visibleTasks =
        view === "entries" || view === "tasks"
          ? items.map((row) =>
              view === "tasks"
                ? (row as ReviewWorkspaceTask)
                : (row as ReviewWorkspaceRows["entries"]).task,
            )
          : [];
      for (const task of visibleTasks)
        proofs.set(task.key, {
          key: task.key,
          counted: task.eligible,
          task: task.eligible ? task : null,
        });
      const tasks = [
        ...new Map(
          [...proofs.values()].flatMap((proof) =>
            proof.task ? [[proof.key, proof.task] as const] : [],
          ),
        ).values(),
      ];
      // The mastery outbox can be ahead of a cached (or freshly fetched)
      // directory. Hide the exact lexical entries, not their sentence siblings.
      const terms = readingEntries
        ? (items as ReviewWorkspaceRows["entries"][]).map(reviewMasteryKey)
        : [];
      const [learning, podcast, mastered] = await Promise.all([
        // Not-due rows don't contribute to counts, but a local restriction
        // still disqualifies them from retained chapter browsing.
        readLearningTaskStates(context, readingEntries ? visibleTasks : tasks),
        readPodcastTaskStates(
          context,
          tasks.flatMap((task) =>
            task.kind === "podcast_clip" && typeof task.item_id === "number"
              ? [{ ...task, item_id: task.item_id }]
              : [],
          ),
        ),
        readMasteredTerms(context, terms.filter(Boolean)),
      ]);
      const masteredTaskKeys = visibleTasks.flatMap((task, index) =>
        mastered.has(terms[index]) ? [task.key] : [],
      );
      const local = new Set([...learning, ...podcast, ...masteredTaskKeys]);
      const blocked = tasks.filter((task) => local.has(task.key));
      const blockedSources = new Map<string, number>();
      const blockedUnits = new Map<string, number>();
      for (const task of blocked) {
        blockedSources.set(
          task.source_id,
          (blockedSources.get(task.source_id) ?? 0) + 1,
        );
        blockedUnits.set(
          task.unit_id,
          (blockedUnits.get(task.unit_id) ?? 0) + 1,
        );
      }
      const candidates = reconcileCount
        ? await reviewCountCandidates(context, scope.category)
        : null;
      const eligibleCountReady =
        candidates?.every((key) => proofs.has(key)) ?? false;
      items = items.map((row, index) => {
        if (view === "entries" || view === "tasks") {
          const current = visibleTasks[index];
          if (!local.has(current.key)) return row;
          const next = { ...current, eligible: false };
          return (
            view === "tasks" ? next : { ...row, task: next }
          ) as ReviewWorkspaceRows[V];
        }
        const summary = row as
          ReviewWorkspaceRows["sources"] | ReviewWorkspaceRows["units"];
        const suppressed =
          (view === "sources" || view === "books"
            ? blockedSources
            : blockedUnits
          ).get(summary.id) ?? 0;
        return {
          ...summary,
          eligible_task_count: Math.max(
            0,
            summary.eligible_task_count - suppressed,
          ),
          ...(view === "books"
            ? {
                units: (row as ReviewWorkspaceRows["books"]).units.map(
                  (unit) => ({
                    ...unit,
                    eligible_task_count: Math.max(
                      0,
                      unit.eligible_task_count -
                        (blockedUnits.get(unit.id) ?? 0),
                    ),
                  }),
                ),
              }
            : {}),
        } as ReviewWorkspaceRows[V];
      });
      const hasMore =
        volatile?.hasMore ??
        (saved!.ids.length > windowSize || Boolean(saved!.page.next_cursor));
      return {
        data: {
          ...summary,
          items: masteredTaskKeys.length
            ? items.filter((_, index) => !mastered.has(terms[index]))
            : items,
          ...(masteredTaskKeys.length && {
            masteredTaskKeys,
            total_count: Math.max(
              0,
              summary.total_count - masteredTaskKeys.length,
            ),
            entry_count: Math.max(
              0,
              summary.entry_count - masteredTaskKeys.length,
            ),
          }),
          hasMore,
          retained: !volatile,
          ...(readingEntries &&
            !volatile && {
              retainedBrowseTaskKeys: visibleTasks
                .filter((task) => !task.eligible && !local.has(task.key))
                .map((task) => task.key),
            }),
          eligible_task_count: Math.max(
            0,
            summary.eligible_task_count - blocked.length,
          ),
          eligibleCountReady,
          ...(candidates
            ? { countSignature: localInputDigest(candidates) }
            : {}),
        },
        complete:
          !hasMore && (Boolean(volatile) || items.length === saved!.ids.length),
      };
    },
    async synchronize(context) {
      const state = await readRecords(context, "resource-snapshots", [
        id,
        admissionId,
      ]);
      if (
        !context.refreshRequested &&
        state.some((row) => row.id === admissionId)
      )
        throw new LocalDataError("restricted");
      let saved = state.find((row) => row.id === id)?.value as unknown as
        Membership | undefined;
      const [candidates, checkpoint] = await Promise.all([
        reconcileCount ? reviewCountCandidates(context, scope.category) : [],
        context.checkpoint(id),
      ]);
      const probeKeys = candidates.slice(0, 100);
      const refreshHead =
        context.refreshRequested ||
        !saved ||
        saved.ids.length >= windowSize ||
        !saved.page.next_cursor;
      let cursor = refreshHead ? null : saved?.page.next_cursor;
      let reset = refreshHead;
      let restarts = 0;
      acquire: while (true) {
        let response;
        try {
          response = await fetchPage(context, cursor, pageSize, probeKeys);
        } catch (error) {
          // A changed scope/page must restart from the head; do not append a stale tail.
          if (
            cursor &&
            error instanceof CacheReadError &&
            error.code === "revision-changed"
          ) {
            if (++restarts > 2) throw error;
            cursor = null;
            reset = true;
            continue;
          }
          throw error;
        }
        if (response.status !== "modified")
          throw new LocalDataError("invalid-data");
        const page = response.data;
        const proofs = new Map<string, ReviewWorkspaceContribution>([
          ...(reconcileCount && saved?.page.version === page.version
            ? (saved.page.contributions ?? []).map(
                (proof) => [proof.key, proof] as const,
              )
            : []),
          ...(page.contributions ?? []).map(
            (proof) => [proof.key, proof] as const,
          ),
        ]);
        let cacheable = response.cacheable !== false;
        const missing = candidates.filter((key) => !proofs.has(key));
        for (let offset = 0; offset < missing.length; offset += 100) {
          const supplement = await fetchPage(
            context,
            null,
            1,
            missing.slice(offset, offset + 100),
          );
          if (supplement.status !== "modified")
            throw new LocalDataError("invalid-data");
          if (supplement.data.version !== page.version) {
            if (++restarts > 2) throw new CacheReadError("revision-changed");
            cursor = null;
            reset = true;
            continue acquire;
          }
          cacheable &&= supplement.cacheable !== false;
          for (const proof of supplement.data.contributions ?? [])
            proofs.set(proof.key, proof);
        }
        page.contributions = [...proofs.values()];
        const { items, ...summary } = page;
        if (!cacheable) {
          // A no-store response is a complete in-memory window, not a durable
          // first page. Reacquire earlier pages when a growing window changes owner.
          let volatile = cursor ? null : page;
          let nextCursor = cursor ? null : page.next_cursor;
          while (
            !volatile ||
            (nextCursor && volatile.items.length < windowSize)
          ) {
            const next = await fetchPage(
              context,
              nextCursor,
              pageSize,
              probeKeys,
            );
            if (next.status !== "modified")
              throw new LocalDataError("invalid-data");
            if (page.version !== next.data.version) {
              if (++restarts > 2) throw new CacheReadError("revision-changed");
              cursor = null;
              reset = true;
              continue acquire;
            }
            volatile = volatile
              ? {
                  ...next.data,
                  contributions: [...proofs.values()],
                  items: [...volatile.items, ...next.data.items],
                }
              : { ...next.data, contributions: [...proofs.values()] };
            nextCursor = next.data.next_cursor;
          }
          transient = {
            scope: context.scope,
            signal: context.signal,
            data: {
              ...volatile,
              hasMore: Boolean(volatile.next_cursor),
              retained: false,
            },
          };
          await context.commit({
            origin: "remote",
            removals: [id, admissionId, ...(saved?.ids ?? [])].map((key) => ({
              collection: "resource-snapshots" as const,
              id: key,
            })),
            checkpoint: {
              id,
              recipe: 1,
              cursor: null,
              coverage: "partial",
              snapshot: null,
              synchronizedAt: Date.now(),
            },
          });
          return;
        }
        const replacing = reset;
        const base = reset ? [] : (saved?.ids ?? []);
        const rows = items.map((item) =>
          projectedRecord(
            "resource-snapshots",
            rowId("key" in item ? item.key : item.id),
            item,
            { parent: id, revision: page.version },
          ),
        );
        const ids = [...new Set([...base, ...rows.map((row) => row.id)])];
        const next: Membership = { ids, page: summary };
        const removed = replacing
          ? (saved?.ids ?? []).filter((key) => !ids.includes(key))
          : [];
        const committed = await context.commit({
          origin: "remote",
          upserts: [
            ...rows,
            projectedRecord("resource-snapshots", id, next, {
              parent: `learning:workspace:${scope.category}`,
              revision: page.version,
            }),
          ],
          removals: [...removed, admissionId].map((key) => ({
            collection: "resource-snapshots" as const,
            id: key,
          })),
          checkpoint: {
            id,
            recipe: 1,
            cursor: page.next_cursor ?? null,
            coverage: page.next_cursor ? "partial" : "complete",
            snapshot: page.version,
            synchronizedAt: Date.now(),
          },
          ...(saved && !reset
            ? { ifCheckpoint: { id, snapshot: saved.page.version } }
            : checkpoint && reset
              ? { ifCheckpoint: { id, snapshot: checkpoint.snapshot } }
              : {}),
        });
        if (committed.status === "obsolete")
          throw new LocalDataError("retired");
        transient = undefined;
        saved = next;
        cursor = page.next_cursor;
        reset = false;
        if (!cursor || (saved?.ids.length ?? 0) >= windowSize) break;
      }
    },
  };
}
