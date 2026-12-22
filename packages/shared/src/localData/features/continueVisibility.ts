import { ApiError, authService, setContinueVisibility } from "@noquitlingo/api";
import type {
  NavigationContinueItem,
  NavigationContinueResponse,
} from "../../clientCache/resources/navigation";
import {
  LocalDataError,
  type LocalReadContext,
  type LocalRecord,
  type LocalResource,
} from "../contracts";
import { newLocalEvidenceId } from "../identity";
import {
  projectedRecord,
  readRecord,
  readRecords,
  recordObject,
} from "../records";
import { getLocalDataRuntime, type LocalDataRuntime } from "../runtime";
import { snapshotRevisionFence } from "../snapshot";
import { bookPointerId, removedReadingItemId } from "./readingBook";

type ContinueSnapshot = LocalResource<NavigationContinueResponse>;
export type ContinueBookState = {
  hidden: boolean;
  reopenedAt: string | null;
  shelf?: { id: string; itemId: string };
};
type BookVisibility = {
  revision: number;
  hidden_by: string | null;
  reopened_at: string | null;
};
const owners = new WeakMap<
  LocalDataRuntime,
  {
    snapshot: ContinueSnapshot;
    writes: Map<string, Promise<void>>;
  }
>();

// Chapter IDs from different unit-model versions share one visibility decision.
export function continueBookId(sourceId: string) {
  return /^(epub:[^:]+?)(?:@u[1-9]\d*)?:(?:0|[1-9]\d*)$/.exec(sourceId)?.[1];
}
export function continueItemBookId(item: NavigationContinueItem) {
  if (item.source_type !== "epub") return;
  const source =
    item.source_id ?? item.next_chapter_handoff?.completed_source_id;
  if (source) return continueBookId(source);
  const id = item.source_card_id || item.content_id;
  if (!id.includes(":")) return `epub:${id}`;
  return /^epub:[^:]+$/.test(id) ? id : continueBookId(id);
}
const visibilityId = (bookId: string) => `navigation:continue:${bookId}`;

/** Pending intent owns its book only. A newer full snapshot can supersede an
 * acknowledged hide (including by absence), but never an unacknowledged edit. */
function bookVisibility(
  bookId: string,
  row: LocalRecord | undefined,
  remote: NavigationContinueResponse["visibility"],
): BookVisibility {
  const local = row?.value as BookVisibility | undefined;
  if (
    local &&
    (row?.pendingOperation || !remote || local.revision >= remote.revision)
  )
    return local;
  const hidden = remote?.hidden[bookId] ?? null;
  return {
    revision: remote?.revision ?? 0,
    hidden_by: hidden,
    reopened_at: hidden ? null : (local?.reopened_at ?? null),
  };
}

/** Resolve only candidate books, in bounded batches. A missing shelf is not a
 * removal. Explicit withdrawal wins independently of Continue visibility. */
export async function continueBookStates(
  context: LocalReadContext,
  remote: NavigationContinueResponse["visibility"],
  books: Map<string, string | undefined>,
): Promise<Map<string, ContinueBookState>> {
  const itemId = (key: string) => key.slice("epub:".length);
  const targets = [...books].flatMap(([key, filename]) => [
    visibilityId(key),
    bookPointerId(itemId(key)),
    ...(filename ? [bookPointerId(filename)] : []),
  ]);
  const saved = await readRecords(context, "open-targets", targets);
  const rows = new Map(saved.map((row) => [row.id, row]));
  const pointer = (id: string) => {
    const row = recordObject(rows.get(bookPointerId(id)));
    if (
      typeof row?.itemDbId === "number" &&
      typeof row.canonicalItemId === "string"
    )
      return { id: String(row.itemDbId), itemId: row.canonicalItemId };
  };
  const candidates = [...books].map(([key, filename]) => {
    const item = itemId(key);
    const shelf = pointer(item) ?? (filename ? pointer(filename) : undefined);
    const markers = [removedReadingItemId(item)];
    if (shelf) {
      markers.push(`removed:${shelf.id}`);
      if (shelf.itemId !== item)
        markers.push(removedReadingItemId(shelf.itemId));
    }
    return { key, shelf, markers };
  });
  const withdrawn = await readRecords(
    context,
    "library-memberships",
    candidates.flatMap(({ markers }) => markers),
  );
  const removed = new Set(withdrawn.map((row) => row.id));
  return new Map(
    candidates.map(({ key, shelf, markers }) => {
      const state = bookVisibility(key, rows.get(visibilityId(key)), remote);
      return [
        key,
        {
          hidden:
            Boolean(state.hidden_by) || markers.some((id) => removed.has(id)),
          reopenedAt: state.reopened_at,
          shelf,
        },
      ];
    }),
  );
}

async function editVisibility(sourceId: string, action: "hide" | "reopen") {
  const bookId = continueBookId(sourceId);
  if (!bookId) return;
  const runtime = getLocalDataRuntime();
  const owner = runtime && owners.get(runtime);
  if (!runtime || !owner) throw new LocalDataError("storage-unavailable");
  const { snapshot, writes } = owner;
  const guard = authService.captureLocalAdmissionGuard();
  const epoch = runtime.getAdmission()?.epoch;
  const id = visibilityId(bookId);
  // Serialize just the local read + write, never wait for transport. A rapid
  // offline reopen must name the exact hide that was committed ahead of it.
  const work = (writes.get(id) ?? Promise.resolve())
    .catch(() => undefined)
    .then(async () => {
      const context = await runtime.context();
      if (!guard() || epoch !== runtime.getAdmission()?.epoch)
        throw new LocalDataError("retired");
      const [row, remote] = await Promise.all([
        readRecord(context, "open-targets", id),
        snapshot.read(context),
      ]);
      const prior = bookVisibility(bookId, row, remote.data?.visibility);
      if (action === "reopen" && !prior.hidden_by) return;
      if (action === "hide" && prior.hidden_by) return;
      const operationId = newLocalEvidenceId();
      const next: BookVisibility = {
        revision: prior.revision,
        hidden_by: action === "hide" ? operationId : null,
        reopened_at: action === "reopen" ? new Date().toISOString() : null,
      };
      if (!guard()) throw new LocalDataError("retired");
      await context.commit({
        origin: "local",
        upserts: [projectedRecord("open-targets", id, next)],
        operation: {
          id: operationId,
          collection: "open-targets",
          entityId: id,
          command: "navigation.continue-visibility",
          basis: prior.hidden_by,
          payload: { source_id: sourceId, action },
        },
      });
      runtime.requestResourceRefresh(snapshot);
      void runtime.flush().catch(() => undefined);
    })
    .finally(() => {
      if (writes.get(id) === work) writes.delete(id);
    });
  writes.set(id, work);
  return work;
}

export function hideContinueBook(sourceId: string): Promise<void> {
  return editVisibility(sourceId, "hide");
}
export function reopenContinueBook(sourceId: string): Promise<void> {
  return editVisibility(sourceId, "reopen");
}

export function registerContinueVisibility(
  runtime: LocalDataRuntime,
  snapshot: ContinueSnapshot,
) {
  owners.set(runtime, { snapshot, writes: new Map() });
  runtime.registerCommand({
    id: "navigation.continue-visibility",
    async execute(operation, context) {
      const { action, source_id } = operation.payload as {
        action: "hide" | "reopen";
        source_id: string;
      };
      try {
        const result = await setContinueVisibility(
          {
            operation_id: operation.id,
            source_id,
            action,
            ...(action === "reopen" && { hide_id: operation.basis }),
          },
          { signal: context.signal },
        );
        if (context.signal.aborted) throw new LocalDataError("retired");
        const { revision, hidden_by, reopened_at } = result;
        if (
          result.operation_id !== operation.id ||
          result.book_id !== continueBookId(source_id) ||
          !Number.isSafeInteger(revision) ||
          revision < 0 ||
          (action === "hide" && hidden_by !== operation.id) ||
          (hidden_by !== null &&
            (typeof hidden_by !== "string" || !hidden_by)) ||
          (reopened_at !== null &&
            (typeof reopened_at !== "string" ||
              !Number.isFinite(Date.parse(reopened_at))))
        )
          throw new LocalDataError("invalid-data");
        const fence = await snapshotRevisionFence(
          context,
          snapshot.id,
          revision,
        );
        runtime.requestResourceRefresh(snapshot);
        // The store protects a newer pending edit on this entity when retiring
        // the receipt. A conditional reopen may report a different active hide.
        return {
          status: "acknowledged",
          ...fence,
          records: [
            projectedRecord("open-targets", operation.entityId, {
              revision,
              hidden_by,
              reopened_at,
            }),
          ],
        };
      } catch (error) {
        if (error instanceof ApiError) {
          if ([403, 404, 410].includes(error.status))
            return { status: "restricted" };
          if ([409, 422].includes(error.status)) return { status: "conflict" };
        }
        throw error;
      }
    },
  });
  return () => owners.delete(runtime);
}
