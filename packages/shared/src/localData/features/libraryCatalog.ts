import type {
  AudiobookLibraryItem,
  AudiobookLibraryResponse,
} from "@noquitlingo/api";
import { CacheReadError } from "../../clientCache/errors";
import type { CacheResource } from "../../clientCache/types";
import type { NavigationRequest } from "../../clientCache/resources/navigation";
import {
  audiobookLibraryResource,
  comicLibraryResource,
  comicLibraryStateResource,
  type CachedComicLibraryItem,
  type CachedComicLibraryState,
} from "../../clientCache/resources/libraryCatalog";
import { newReadingProgressWriteId } from "../../utils/readingProgressOutbox";
import {
  LocalDataError,
  type LocalCursor,
  type LocalReadContext,
  type LocalResource,
} from "../contracts";
import { localInputDigest } from "../identity";
import { projectedRecord, readRecord, readRecords } from "../records";
import type { LocalDataRuntime } from "../runtime";

const PAGE = 50;
const collections = ["library-items", "library-memberships"] as const;
export const AUDIOBOOK_SHELF_ID = "library:audiobook-shelf:v1";
export const COMIC_SHELF_ID = "library:comic-shelf:v1";
export const COMIC_DISPLAY_STATE_ID = "library:comic-display-state:v1";
interface Acquisition {
  run: string;
  offset: number;
  total: number;
  phase: "collect" | "verify";
}
interface Shelf<T> {
  id: string;
  paginated: boolean;
  key(row: T): string;
  title(row: T): string;
  transport(offset: number): CacheResource<{
    items: T[];
    total?: number;
    limit?: number;
    offset?: number;
  }>;
}
const admissionId = (id: string) => `${id}:admission`;
const acquisitionId = (id: string) => `${id}:acquisition`;
const removedId = (id: string, key: string) =>
  `${id}:removed:${localInputDigest(key)}`;
const memberId = (id: string, run: string, index: number) =>
  `${id}:${run}:member:${index}`;
const entityId = (id: string, run: string, key: string) =>
  `${id}:${run}:item:${localInputDigest(key)}`;
const denied = (error: unknown) =>
  error instanceof CacheReadError &&
  (error.code === "forbidden" || error.code === "not-found");

async function readShelf<T>(
  context: LocalReadContext,
  shelf: Shelf<T>,
  attempts = 1,
): Promise<{ data?: { items: T[]; total: number }; complete: boolean }> {
  if (await readRecord(context, "library-memberships", admissionId(shelf.id)))
    throw new LocalDataError("restricted");
  const saved = await context.checkpoint(shelf.id);
  if (!saved?.snapshot) return { complete: false };
  const items: T[] = [];
  let after: LocalCursor | undefined;
  let valid = true;
  let withdrawn = 0;
  do {
    const page = await context.query({
      collection: "library-memberships",
      parent: shelf.id,
      after,
      limit: 200,
    });
    const selected = page.records.filter(
      (row) => row.revision === saved.snapshot,
    );
    const entities = new Map(
      (
        await readRecords(
          context,
          "library-items",
          selected.map((row) => (row.value as { itemId: string }).itemId),
        )
      ).map((row) => [row.id, row]),
    );
    const removals = new Set(
      (
        await readRecords(
          context,
          "library-memberships",
          [...entities.values()].map((row) =>
            removedId(shelf.id, shelf.key(row.value as unknown as T)),
          ),
        )
      ).map((row) => row.id),
    );
    for (const member of selected) {
      const entity = entities.get((member.value as { itemId: string }).itemId);
      if (!entity || entity.revision !== saved.snapshot) {
        valid = false;
        continue;
      }
      // Reuse the strict transport allowlist on restored leaf records too.
      const envelope = shelf.paginated
        ? { items: [entity.value], total: 1, limit: PAGE, offset: 0 }
        : { items: [entity.value] };
      if (!shelf.transport(0).validate(envelope)) {
        valid = false;
        continue;
      }
      if (
        removals.has(
          removedId(shelf.id, shelf.key(entity.value as unknown as T)),
        )
      ) {
        withdrawn++;
        continue;
      }
      items.push(entity.value as unknown as T);
    }
    after = page.next ?? undefined;
  } while (after);
  const current = await context.checkpoint(shelf.id);
  if (JSON.stringify(current) !== JSON.stringify(saved)) {
    if (attempts) return readShelf(context, shelf, attempts - 1);
    throw new LocalDataError("retired");
  }
  return {
    data: {
      items,
      total: Math.max(
        0,
        Number((saved.cursor as { total: number }).total) - withdrawn,
      ),
    },
    complete:
      valid &&
      saved.coverage === "complete" &&
      items.length + withdrawn ===
        Number((saved.cursor as { received: number }).received),
  };
}

async function cleanStaging(
  context: LocalReadContext,
  shelf: Shelf<unknown>,
  run: string,
  fence: { id: string; snapshot: string },
) {
  let removedAfter: LocalCursor | undefined;
  do {
    const removed = await context.query({
      collection: "library-memberships",
      parent: `${shelf.id}:removed`,
      after: removedAfter,
      limit: 200,
    });
    const present = new Set(
      (
        await readRecords(
          context,
          "library-items",
          removed.records.map((row) =>
            entityId(shelf.id, run, (row.value as { key: string }).key),
          ),
        )
      ).map((row) => row.id),
    );
    const removals = removed.records
      .filter((row) =>
        present.has(
          entityId(shelf.id, run, (row.value as { key: string }).key),
        ),
      )
      .map((row) => ({
        collection: "library-memberships" as const,
        id: row.id,
      }));
    if (removals.length)
      await context.commit({ origin: "remote", removals, ifCheckpoint: fence });
    removedAfter = removed.next ?? undefined;
  } while (removedAfter);
  for (const collection of collections) {
    let after: LocalCursor | undefined;
    do {
      const page = await context.query({
        collection,
        parent: shelf.id,
        after,
        limit: 200,
      });
      const removals = page.records
        .filter((row) => row.revision !== run)
        .map((row) => ({ collection, id: row.id }));
      if (removals.length)
        await context.commit({
          origin: "remote",
          removals,
          ifCheckpoint: fence,
        });
      after = page.next ?? undefined;
    } while (after);
  }
}

/** One bounded remote batch. Offset is the actual received count, never a page
 * number. Candidate records cannot replace an admitted catalog before completion.
 * Without a server collection token, multi-page replacement verifies the full
 * ordered membership a second time; moving/overlapping/changed pages fail closed. */
async function synchronizeShelfPage<T>(
  context: LocalReadContext,
  shelf: Shelf<T>,
  restart = false,
): Promise<boolean> {
  if (
    !context.refreshRequested &&
    (await readRecord(context, "library-memberships", admissionId(shelf.id)))
  )
    throw new LocalDataError("restricted");
  const saved = await context.checkpoint(acquisitionId(shelf.id));
  const previous = await context.checkpoint(shelf.id);
  const continuing = !restart && saved?.coverage === "partial";
  const pending: Acquisition = continuing
    ? (saved.cursor as unknown as Acquisition)
    : {
        run: newReadingProgressWriteId(),
        offset: 0,
        total: -1,
        phase: "collect",
      };
  const fence = {
    id: acquisitionId(shelf.id),
    snapshot: saved?.snapshot ?? null,
  };
  const transport = shelf.transport(pending.offset);
  let response: Awaited<ReturnType<typeof transport.fetch>>;
  try {
    response = await transport.fetch({
      signal: context.signal,
      validators: {},
    });
  } catch (error) {
    if (denied(error))
      await context.commit({
        origin: "remote",
        ifCheckpoint: fence,
        upserts: [
          projectedRecord(
            "library-memberships",
            admissionId(shelf.id),
            { restricted: true },
            { parent: `${shelf.id}:admission` },
          ),
        ],
      });
    throw error;
  }
  if (response.status !== "modified" || !transport.validate(response.data))
    throw new CacheReadError("invalid-response");
  const { items } = response.data;
  const total = shelf.paginated ? response.data.total! : items.length;
  if (
    shelf.paginated &&
    (response.data.offset !== pending.offset ||
      response.data.limit !== PAGE ||
      items.length > PAGE)
  )
    throw new CacheReadError("invalid-response");
  if (pending.total >= 0 && total !== pending.total)
    throw new CacheReadError("invalid-response");
  const received = pending.offset + items.length;
  if (received > total || (!items.length && received < total))
    throw new CacheReadError("invalid-response");
  const keys = items.map(shelf.key);
  if (keys.some((key) => !key) || new Set(keys).size !== keys.length)
    throw new CacheReadError("invalid-response");
  if (pending.phase === "verify") {
    const expected = new Map(
      (
        await readRecords(
          context,
          "library-memberships",
          items.map((_, index) =>
            memberId(shelf.id, pending.run, pending.offset + index),
          ),
        )
      ).map((row) => [row.id, row.value as { itemId: string }]),
    );
    if (
      items.some(
        (row, index) =>
          expected.get(memberId(shelf.id, pending.run, pending.offset + index))
            ?.itemId !== entityId(shelf.id, pending.run, shelf.key(row)),
      )
    )
      throw new CacheReadError("invalid-response");
  } else {
    const duplicates = new Set(
      (
        await readRecords(
          context,
          "library-items",
          keys.map((key) => entityId(shelf.id, pending.run, key)),
        )
      ).map((row) => row.id),
    );
    const existingMembers = new Map(
      (
        await readRecords(
          context,
          "library-memberships",
          items.map((_, index) =>
            memberId(shelf.id, pending.run, pending.offset + index),
          ),
        )
      ).map((row) => [row.id, (row.value as { itemId: string }).itemId]),
    );
    // Retrying an interrupted Comic envelope is idempotent at the same ordinal;
    // an overlapping offset page cannot count a previously received item twice.
    if (
      keys.some(
        (key, index) =>
          duplicates.has(entityId(shelf.id, pending.run, key)) &&
          existingMembers.get(
            memberId(shelf.id, pending.run, pending.offset + index),
          ) !== entityId(shelf.id, pending.run, key),
      )
    )
      throw new CacheReadError("invalid-response");
  }
  const collected = received === total;
  const verify =
    pending.phase === "collect" &&
    collected &&
    pending.offset > 0 &&
    previous?.snapshot &&
    previous.snapshot !== pending.run;
  const more = !collected || Boolean(verify);
  const token = newReadingProgressWriteId();
  const checkpoint = {
    id: acquisitionId(shelf.id),
    recipe: 1,
    snapshot: token,
    coverage: more ? ("partial" as const) : ("complete" as const),
    synchronizedAt: Date.now(),
    cursor: {
      run: pending.run,
      total,
      offset: verify ? 0 : received,
      phase: verify ? "verify" : pending.phase,
    },
  };
  // Each Audiobook batch and its offset commit atomically. Comic's unpaged,
  // byte-bounded envelope stages chunks; only its last chunk advances coverage.
  for (
    let start = 0;
    start < items.length && pending.phase === "collect";
    start += 100
  ) {
    await context.commit({
      origin: "remote",
      ifCheckpoint: fence,
      ...(start + 100 >= items.length ? { checkpoint } : {}),
      upserts: items.slice(start, start + 100).flatMap((row, index) => {
        const itemId = entityId(shelf.id, pending.run, shelf.key(row));
        return [
          projectedRecord("library-items", itemId, row, {
            parent: shelf.id,
            revision: pending.run,
            search: shelf.title(row),
          }),
          projectedRecord(
            "library-memberships",
            memberId(shelf.id, pending.run, pending.offset + start + index),
            { itemId },
            {
              parent: shelf.id,
              revision: pending.run,
              order: `${pending.run}:${String(pending.offset + start + index).padStart(16, "0")}`,
            },
          ),
        ];
      }),
    });
  }
  if (!items.length || pending.phase === "verify")
    await context.commit({ origin: "remote", ifCheckpoint: fence, checkpoint });
  const currentFence = { id: acquisitionId(shelf.id), snapshot: token };
  if (
    !more ||
    ((!previous?.snapshot || previous.snapshot === pending.run) &&
      pending.phase === "collect")
  ) {
    await context.commit({
      origin: "remote",
      ifCheckpoint: currentFence,
      ...(!more
        ? {
            removals: [
              {
                collection: "library-memberships" as const,
                id: admissionId(shelf.id),
              },
            ],
          }
        : {}),
      checkpoint: {
        id: shelf.id,
        recipe: 1,
        cursor: { total, received },
        snapshot: pending.run,
        coverage: more ? "partial" : "complete",
        synchronizedAt: Date.now(),
      },
    });
  }
  if (!more)
    await cleanStaging(
      context,
      shelf as Shelf<unknown>,
      pending.run,
      currentFence,
    );
  return more;
}

/** Explicit successful Library Entry deletion withdraws just these card hints,
 * retaining Source items, chapter ownership, learning records and media bytes. */
export async function withdrawDedicatedShelfItem(
  context: LocalReadContext,
  kind: string,
  itemId: string,
) {
  const ids =
    kind === "audiobook"
      ? [AUDIOBOOK_SHELF_ID]
      : kind === "comic"
        ? [COMIC_SHELF_ID, COMIC_DISPLAY_STATE_ID]
        : [];
  for (const id of ids) {
    const active = await context.checkpoint(id);
    if (!active?.snapshot) continue;
    let after: LocalCursor | undefined;
    do {
      const page = await context.query({
        collection: "library-items",
        parent: id,
        after,
        limit: 200,
      });
      const matches = page.records.filter(
        (row) =>
          row.revision === active.snapshot &&
          (row.value as { id: string }).id === itemId &&
          (kind !== "audiobook" ||
            (row.value as { source_kind: string }).source_kind !== "rss"),
      );
      if (matches.length) {
        const previous = await context.checkpoint(acquisitionId(id));
        await context.commit({
          origin: "remote",
          ifCheckpoint: {
            id: acquisitionId(id),
            snapshot: previous?.snapshot ?? null,
          },
          upserts: matches.map((row) => {
            const item = row.value as unknown as
              AudiobookLibraryItem | CachedComicLibraryItem;
            const key =
              kind === "audiobook"
                ? JSON.stringify([
                    (item as AudiobookLibraryItem).source_kind,
                    item.id,
                  ])
                : (item as CachedComicLibraryItem).source_id;
            return projectedRecord(
              "library-memberships",
              removedId(id, key),
              { key },
              { parent: `${id}:removed` },
            );
          }),
          checkpoint: {
            id: acquisitionId(id),
            recipe: 1,
            snapshot: newReadingProgressWriteId(),
            cursor: null,
            coverage: "complete",
            synchronizedAt: Date.now(),
          },
        });
      }
      after = page.next ?? undefined;
    } while (after);
  }
}

function shelfResource<T>(
  shelf: Shelf<T>,
): LocalResource<{ items: T[]; total: number }> {
  return {
    feature: "library",
    id: shelf.id,
    collections,
    checkpoints: [shelf.id],
    // Staged candidates and old-run cleanup cannot change the admitted shelf.
    // Publication, authoritative denial and explicit removal still reach it.
    shouldReread: (change) =>
      change.records === undefined ||
      Boolean(change.checkpoints?.includes(shelf.id)) ||
      change.records.some(
        (row) =>
          row.collection === "library-memberships" &&
          (row.id === admissionId(shelf.id) ||
            row.id.startsWith(`${shelf.id}:removed:`)),
      ),
    read: (context) => readShelf(context, shelf),
    async synchronize(context) {
      let first = true;
      while (
        await synchronizeShelfPage(
          context,
          shelf,
          first && context.refreshRequested,
        )
      )
        first = false;
    },
  };
}
function audiobookShelf(
  request: NavigationRequest,
): Shelf<AudiobookLibraryItem> {
  return {
    id: AUDIOBOOK_SHELF_ID,
    paginated: true,
    key: (row) => (row.id ? JSON.stringify([row.source_kind, row.id]) : ""),
    title: (row) => row.title,
    transport: (offset) =>
      audiobookLibraryResource(request, "en-US", { limit: PAGE, offset }),
  };
}
function comicShelf(request: NavigationRequest): Shelf<CachedComicLibraryItem> {
  return {
    id: COMIC_SHELF_ID,
    paginated: false,
    key: (row) => row.source_id,
    title: (row) => row.title,
    transport: () => comicLibraryResource(request, "en-US"),
  };
}
function comicState(
  request: NavigationRequest,
): Shelf<CachedComicLibraryState> {
  return {
    id: COMIC_DISPLAY_STATE_ID,
    paginated: false,
    key: (row) => row.source_id,
    title: () => "",
    transport: () => comicLibraryStateResource(request, "en-US"),
  };
}
export function audiobookShelfLocalResource(
  request: NavigationRequest,
): LocalResource<AudiobookLibraryResponse> {
  const resource = shelfResource(audiobookShelf(request));
  return {
    ...resource,
    async read(context) {
      const result = await resource.read(context);
      return {
        ...result,
        data: result.data
          ? { ...result.data, limit: result.data.items.length, offset: 0 }
          : undefined,
      };
    },
  };
}
export const comicShelfLocalResource = (request: NavigationRequest) =>
  shelfResource(comicShelf(request));
/** Display hints only. Reader resume/download/learning owners never read this ID. */
export const comicDisplayStateLocalResource = (request: NavigationRequest) =>
  shelfResource(comicState(request));

export function registerDedicatedShelfPreparation(
  runtime: LocalDataRuntime,
  request: NavigationRequest,
) {
  const removers = [
    audiobookShelf(request),
    comicShelf(request),
    comicState(request),
  ].map((shelf) =>
    runtime.registerRecipe({
      id: shelf.id,
      feature: "library",
      kind: "metadata",
      async run() {
        let more = false;
        await runtime.synchronize(
          {
            feature: "library",
            id: shelf.id,
            collections,
            read: async () => ({ complete: false }),
            synchronize: async (context) => {
              more = await synchronizeShelfPage(
                { ...context, refreshRequested: false },
                shelf as Shelf<unknown>,
              );
            },
          },
          true,
        );
        return more;
      },
    }),
  );
  return () => removers.forEach((remove) => remove());
}
