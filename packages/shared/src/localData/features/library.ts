import {
  subscribeApiMutations,
  type LocalSourceLibrarySource,
} from "@noquitlingo/api";
import { newReadingProgressWriteId } from "../../utils/readingProgressOutbox";
import type { NavigationRequest } from "../../clientCache/resources/navigation";
import {
  sourceLibraryDirectoryResource,
  sourceLibraryPageResource,
  type CachedSourceLibraryDirectory,
} from "../../clientCache/resources/sourceLibrary";
import {
  type LocalReadContext,
  type LocalResource,
  LocalDataError,
  LOCAL_DATA_LIMITS,
} from "../contracts";
import {
  projectedRecord,
  publishMembershipPage,
  readCheckpointRecords,
  readLocalWindow,
  readRecords,
  readRecord,
  recordObject,
} from "../records";
import { defineFeatureData } from "../registry";
import type { LocalDataRuntime } from "../runtime";
import {
  readingBookIdentityRecords,
  removedReadingItemId,
} from "./readingBook";

import {
  registerDedicatedShelfPreparation,
  withdrawDedicatedShelfItem,
} from "./libraryCatalog";

// Each EPUB can add two identity pointers, an item and a membership. Reserve
// one more record for the source so the page and checkpoint still save atomically.
export const LIBRARY_SYNC_PAGE_SIZE = Math.min(
  50,
  Math.floor((LOCAL_DATA_LIMITS.batchRecords - 1) / 4),
);
const PAGE = LIBRARY_SYNC_PAGE_SIZE;
const itemSearch = (item: LocalSourceLibrarySource["items"][number]) =>
  [
    item.title,
    item.summary,
    item.source_format,
    item.library_folder?.rel_path,
    ...(item.library_folder?.parent_dirs ?? []),
  ]
    .filter(Boolean)
    .join(" ")
    .slice(0, 16000);
const directoryId = "library:directory";
const collections = [
  "library-sources",
  "library-items",
  "library-memberships",
] as const;
const collectionId = (sourceId: string, collectionKey?: string | null) =>
  JSON.stringify(["library", sourceId, collectionKey ?? null]);
export const libraryData = defineFeatureData({
  id: "library",
  preparation: {
    mode: "coordinated",
    owner: "registerLibraryPreparation/registerThumbnailPreparation",
    detail:
      "Sync directory/catalog/open targets and bounded thumbnails; source originals and indexing keep their existing owners.",
  },
  resources: [
    {
      id: "audiobook-shelf",
      policy: "synced-records",
      owner: "dedicated-library-catalog",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
    },
    {
      id: "comic-shelf",
      policy: "synced-records",
      owner: "dedicated-library-catalog",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
    },
    {
      id: "comic-display-state",
      policy: "synced-records",
      owner: "dedicated-library-catalog",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
    },
    {
      id: "directory",
      policy: "synced-records",
      owner: "library-records",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
    },
    {
      id: "catalog",
      policy: "synced-records",
      owner: "library-records",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
    },
    {
      id: "open-targets",
      policy: "synced-records",
      owner: "library-open-targets",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
    },
    {
      id: "reading-book-item",
      policy: "synced-records",
      owner: "library-records",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
    },
    {
      id: "covers",
      policy: "versioned-content",
      owner: "client-media",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
    },
  ],
  commands: [
    { id: "imports", owner: "content-upload", mode: "delegated" },
    {
      id: "organization",
      owner: "library-classification",
      mode: "online",
      reason:
        "Indexing and AI organization run on the selected content backend.",
    },
  ],
});
export function libraryDirectoryLocalResource(
  request: NavigationRequest,
  locale: string,
): LocalResource<CachedSourceLibraryDirectory> {
  return {
    feature: "library",
    id: directoryId,
    collections: ["library-sources"],
    checkpoints: [directoryId],
    async read(context) {
      const { checkpoint, records } = await readCheckpointRecords(
        context,
        directoryId,
        "library-sources",
      );
      if (!checkpoint) return { complete: false };
      const ids = (checkpoint.cursor as { ids: string[] }).ids;
      const rows = new Map(
        records.map((row) => [
          row.id,
          row.value as unknown as LocalSourceLibrarySource,
        ]),
      );
      return {
        data: {
          sources: ids.flatMap((id) => (rows.has(id) ? [rows.get(id)!] : [])),
        },
        complete: rows.size === ids.length,
      };
    },
    async synchronize(context) {
      const response = await sourceLibraryDirectoryResource(
        request,
        locale,
      ).fetch({ signal: context.signal, validators: {} });
      if (response.status !== "modified")
        throw new LocalDataError("invalid-data");
      const sources = response.data.sources;
      const sourceRows = (offset: number) =>
        sources.slice(offset, offset + 100).map((source) =>
          projectedRecord("library-sources", source.source_id, source, {
            search: source.title,
            order: source.title,
          }),
        );
      let offset = 0;
      for (; offset + 100 < sources.length; offset += 100)
        await context.commit({ origin: "remote", upserts: sourceRows(offset) });
      // Publish the final (usually only) directory rows with their membership.
      // Books needn't reread an unadmitted directory before the useful commit.
      await publishMembershipPage(context, sourceRows(offset), {
        id: directoryId,
        recipe: 1,
        cursor: { ids: sources.map((source) => source.source_id) },
        coverage: "complete",
        snapshot: null,
        synchronizedAt: Date.now(),
      });
    },
  };
}
/** Repair cover pointers on one acquired page without changing membership,
 * pagination, open targets or personal records. Missing items are not revived. */
export async function refreshLibraryCoverMetadata(
  context: LocalReadContext,
  request: NavigationRequest,
  options: {
    sourceId: string;
    collectionKey?: string | null;
    locale: string;
    offset: number;
  },
): Promise<LocalSourceLibrarySource["items"]> {
  const removalFence = (await context.checkpoint("library:removals"))?.snapshot;
  const response = await sourceLibraryPageResource(request, {
    ...options,
    collectionKey: options.collectionKey ?? undefined,
    pageSize: PAGE,
    index: Math.floor(options.offset / PAGE),
  }).fetch({ signal: context.signal, validators: {} });
  if (response.status !== "modified") throw new LocalDataError("invalid-data");
  if ((await context.checkpoint("library:removals"))?.snapshot !== removalFence)
    throw new LocalDataError("retired");
  const items = response.data.source?.items ?? [];
  const existing = new Map(
    (
      await readRecords(
        context,
        "library-items",
        items.map((item) => String(item.item_db_id)),
      )
    ).map((row) => [row.id, row]),
  );
  const upserts = items.flatMap((item) => {
    const row = existing.get(String(item.item_db_id));
    if (!row || row.parent !== options.sourceId) return [];
    const value = { ...recordObject(row) };
    delete value.cover;
    delete value.cover_url;
    if (item.cover != null) value.cover = item.cover;
    if (item.cover_url != null) value.cover_url = item.cover_url;
    return [projectedRecord("library-items", row.id, value, row)];
  });
  if (upserts.length) {
    const result = await context.commit({
      origin: "remote",
      ifCheckpoint: { id: "library:removals", snapshot: removalFence ?? null },
      upserts,
    });
    if (result.status === "obsolete") throw new LocalDataError("retired");
  }
  return items;
}

export async function synchronizeLibraryPage(
  context: LocalReadContext,
  request: NavigationRequest,
  options: {
    sourceId: string;
    collectionKey?: string | null;
    locale: string;
    head?: boolean;
  },
): Promise<boolean> {
  const id = collectionId(options.sourceId, options.collectionKey);
  const saved = await context.checkpoint(id);
  const offset =
    options.head || saved?.coverage === "complete"
      ? 0
      : Number((saved?.cursor as { offset?: number } | undefined)?.offset ?? 0);
  let removalFence = (await context.checkpoint("library:removals"))?.snapshot;
  const response = await sourceLibraryPageResource(request, {
    sourceId: options.sourceId,
    collectionKey: options.collectionKey ?? undefined,
    locale: options.locale,
    offset,
    pageSize: PAGE,
    // This is the nominal page bucket, not the next offset. Short transport
    // batches continue inside a bucket; the acquisition resource fences their
    // exact offsets separately while committed SQL memberships accumulate.
    index: Math.floor(offset / PAGE),
  }).fetch({ signal: context.signal, validators: {} });
  if (response.status !== "modified") throw new LocalDataError("invalid-data");
  if ((await context.checkpoint("library:removals"))?.snapshot !== removalFence)
    throw new LocalDataError("retired");
  const source = response.data.source;
  // Missing in a single/filtered response is not an authoritative deletion.
  if (!source) return false;
  const previous = new Map(
    (
      await readRecords(
        context,
        "library-items",
        source.items.map((item) => String(item.item_db_id)),
      )
    ).map((row) => [row.id, row]),
  );
  const records = source.items.flatMap((item, index) => [
    ...(source.source_id === "builtin:reading:local"
      ? readingBookIdentityRecords(item.item_db_id, item.open_targets?.reading)
      : []),
    projectedRecord(
      "library-items",
      String(item.item_db_id),
      { ...recordObject(previous.get(String(item.item_db_id))), ...item },
      {
        parent: source.source_id,
        order: item.title,
        search: itemSearch(item),
      },
    ),
    projectedRecord(
      "library-memberships",
      `${id}:${item.item_db_id}`,
      { itemId: String(item.item_db_id) },
      {
        parent: id,
        order: String(offset + index).padStart(12, "0"),
        search: itemSearch(item),
      },
    ),
  ]);
  const prior = saved?.cursor as
    { offset?: number; total?: number } | undefined;
  const received = offset + source.items.length;
  // A page gap only nominates candidates. Verify each against an exact,
  // unfiltered canonical lookup before withdrawing any membership.
  const incoming = new Set(source.items.map((item) => String(item.item_db_id)));
  const candidates = new Set<string>();
  const end =
    received < (source.item_count ?? received)
      ? String(received).padStart(12, "0")
      : null;
  let after = { order: String(offset).padStart(12, "0"), id };
  if (source.items.length || end === null) {
    for (;;) {
      const page = await context.query({
        collection: "library-memberships",
        parent: id,
        after,
        limit: PAGE,
      });
      for (const row of page.records) {
        const itemId = (row.value as { itemId: string }).itemId;
        if ((!end || row.order < end) && !incoming.has(itemId))
          candidates.add(itemId);
      }
      if (!page.next || (end && page.next.order >= end)) break;
      after = page.next;
    }
  }
  const removed = new Set(
    (
      await readRecords(
        context,
        "library-memberships",
        [...candidates].map((itemId) => `removed:${itemId}`),
      )
    ).map((row) => row.id.slice(8)),
  );
  const withdrawn: string[] = [];
  for (const row of await readRecords(context, "library-items", [
    ...candidates,
  ])) {
    if (removed.has(row.id)) {
      withdrawn.push(row.id);
      continue;
    }
    const item =
      row.value as unknown as LocalSourceLibrarySource["items"][number];
    if (!item.item_id) continue;
    const exact = await sourceLibraryPageResource(request, {
      sourceId: options.sourceId,
      itemId: item.item_id,
      locale: options.locale,
      pageSize: 1,
      offset: 0,
      index: 0,
    }).fetch({ signal: context.signal, validators: {} });
    if (
      exact.status === "modified" &&
      exact.data.source?.item_count === 0 &&
      exact.data.source.items.length === 0
    )
      withdrawn.push(row.id);
  }
  if (withdrawn.length) {
    const snapshot = newReadingProgressWriteId();
    const result = await context.commit({
      origin: "remote",
      ifCheckpoint: { id: "library:removals", snapshot: removalFence ?? null },
      upserts: withdrawn.map((itemId) =>
        projectedRecord(
          "library-memberships",
          `removed:${itemId}`,
          { removed: true },
          { parent: "removed" },
        ),
      ),
      removals: withdrawn.map((itemId) => ({
        collection: "library-memberships",
        id: `${id}:${itemId}`,
      })),
      checkpoint: {
        id: "library:removals",
        recipe: 1,
        cursor: null,
        coverage: "complete",
        snapshot,
        synchronizedAt: Date.now(),
      },
    });
    if (result.status === "obsolete") throw new LocalDataError("retired");
    removalFence = snapshot;
  }
  const next =
    options.head && prior && prior.total === source.item_count
      ? Math.max(received, prior.offset ?? 0)
      : received;
  const incomplete = next < (source.item_count ?? next);
  // An empty acquisition cannot attest completion while the known total is
  // larger. Retain partial coverage, without scheduling an immediate spin.
  const more = source.items.length > 0 && incomplete;
  const existingSource = recordObject(
    await readRecord(context, "library-sources", source.source_id),
  );
  records.push(
    projectedRecord(
      "library-sources",
      source.source_id,
      {
        ...existingSource,
        source_db_id: source.source_db_id,
        source_id: source.source_id,
        source_type: source.source_type,
        title: source.title,
        summary: source.summary,
        cover_url: source.cover_url,
        items: [],
        // Filtered page totals cannot replace the unfiltered directory's total.
        ...(!options.collectionKey
          ? { item_count: source.item_count, has_more_items: incomplete }
          : {}),
      },
      { order: source.title, search: source.title },
    ),
  );
  const committed = await context.commit({
    origin: "remote",
    ifCheckpoint: { id: "library:removals", snapshot: removalFence ?? null },
    upserts: records,
    removals: source.items.flatMap((item) => [
      {
        collection: "library-memberships" as const,
        id: `removed:${item.item_db_id}`,
      },
      ...(source.source_id === "builtin:reading:local"
        ? [
            {
              collection: "library-memberships" as const,
              id: removedReadingItemId(item.item_id),
            },
          ]
        : []),
    ]),
    checkpoint: {
      id,
      recipe: 1,
      cursor: { offset: next, total: source.item_count ?? next },
      coverage: incomplete ? "partial" : "complete",
      snapshot: null,
      synchronizedAt: Date.now(),
    },
  });
  if (committed.status === "obsolete") throw new LocalDataError("retired");
  return more;
}
export interface LocalLibraryPage {
  source?: LocalSourceLibrarySource;
  hasMoreLocal: boolean;
  hasMoreRemote: boolean;
}
export function libraryPageLocalResource(
  request: NavigationRequest,
  options: {
    sourceId: string;
    collectionKey?: string | null;
    locale: string;
    limit: number;
    search?: string;
  },
): LocalResource<LocalLibraryPage> {
  const id = collectionId(options.sourceId, options.collectionKey);
  const checkpoints = [id, directoryId, "library:removals"];
  let itemIds: Set<string> | undefined;
  return {
    feature: "library",
    id,
    queryKey: JSON.stringify([id, options.limit, options.search ?? ""]),
    collections,
    checkpoints,
    recordIds: { "library-sources": [options.sourceId] },
    shouldReread: (change) =>
      change.records === undefined ||
      Boolean(change.checkpoints?.some((key) => checkpoints.includes(key))) ||
      change.records.some(
        (row) =>
          (row.collection === "library-sources" &&
            row.id === options.sourceId) ||
          (row.collection === "library-memberships" &&
            (row.id.startsWith(`${id}:`) || row.id.startsWith("removed:"))) ||
          (row.collection === "library-items" &&
            (itemIds === undefined || itemIds.has(row.id))),
      ),
    async read(context) {
      // Keep ordinary entry windows on one storage snapshot. Larger accumulated
      // windows and adapters without the fast path retain the paged reader.
      const snapshot =
        context.libraryPageSnapshot &&
        options.limit > 0 &&
        options.limit <= LOCAL_DATA_LIMITS.page
          ? await context.libraryPageSnapshot({
              sourceId: options.sourceId,
              collectionId: id,
              limit: options.limit,
              search: options.search,
            })
          : undefined;
      const source = snapshot
        ? snapshot.source
        : await readRecord(context, "library-sources", options.sourceId);
      const marker = snapshot
        ? snapshot.checkpoint
        : await context.checkpoint(id);
      const members = snapshot
        ? {
            records: snapshot.members.records,
            hasMore: snapshot.members.next !== null,
          }
        : await readLocalWindow(
            context,
            {
              collection: "library-memberships",
              parent: id,
              search: options.search,
            },
            options.limit,
          );
      if (!source && !marker && !members.records.length) {
        // Only the complete account directory can attest an absent source.
        // A missing page alone remains unknown, not an empty library.
        const directory = await libraryDirectoryLocalResource(
          request,
          options.locale,
        ).read(context);
        if (
          directory.complete &&
          directory.data &&
          !directory.data.sources.some(
            (entry) => entry.source_id === options.sourceId,
          )
        ) {
          return {
            data: { hasMoreLocal: false, hasMoreRemote: false },
            complete: true,
          };
        }
        return { complete: false };
      }
      // Directory metadata can arrive before this shelf (or collection) has
      // ever been acquired. It is not a usable empty page. Likewise, an empty
      // partial acquisition cannot attest emptiness while more items are known.
      if (
        !members.records.length &&
        marker?.coverage !== "complete" &&
        (!marker ||
          Number(
            (marker.cursor as { offset?: number } | undefined)?.offset ?? 0,
          ) === 0)
      )
        return { complete: false };
      const removed = new Set(
        (snapshot
          ? []
          : await readRecords(
              context,
              "library-memberships",
              members.records.map(
                (row) => `removed:${(row.value as { itemId: string }).itemId}`,
              ),
            )
        ).map((row) => row.id.slice(8)),
      );
      const ids = snapshot
        ? snapshot.itemIds
        : members.records
            .map((row) => (row.value as { itemId: string }).itemId)
            .filter((id) => !removed.has(id));
      const rows = new Map(
        (snapshot
          ? snapshot.items
          : await readRecords(context, "library-items", ids)
        ).map((row) => [row.id, row.value]),
      );
      // Item-only changes affect this window; new membership is observed above.
      itemIds = new Set(ids);
      return {
        data: {
          source: source
            ? {
                ...(source.value as unknown as LocalSourceLibrarySource),
                items: ids.flatMap((id) =>
                  rows.has(id) ? [rows.get(id)!] : [],
                ) as unknown as LocalSourceLibrarySource["items"],
                has_more_items:
                  members.hasMore || marker?.coverage !== "complete",
                items_offset: 0,
                items_limit: options.limit,
                item_count: Number(
                  (marker?.cursor as { total?: number } | undefined)?.total ??
                    rows.size,
                ),
              }
            : undefined,
          hasMoreLocal: members.hasMore,
          hasMoreRemote: marker?.coverage !== "complete",
        },
        complete: marker?.coverage === "complete" && !members.hasMore,
      };
    },
    synchronize: async (context) => {
      await synchronizeLibraryPage(context, request, {
        ...options,
        head: true,
      });
    },
  };
}
export function registerLibraryPreparation(
  runtime: LocalDataRuntime,
  request: NavigationRequest,
) {
  const removeMutation = subscribeApiMutations((event) => {
    if (
      event.scope !== runtime.getAdmission()?.scope ||
      event.method !== "DELETE"
    )
      return;
    const match =
      /^\/api\/content\/library-entries\/(reading|comic|audiobook)\/([^/]+)$/.exec(
        event.path,
      );
    if (!match) return;
    const initiatingEpoch = runtime.getAdmission()?.epoch;
    void (async () => {
      const context = await runtime.context();
      if (
        context.scope !== event.scope ||
        runtime.getAdmission()?.epoch !== initiatingEpoch
      )
        return;
      const itemId = decodeURIComponent(match[2]);
      await withdrawDedicatedShelfItem(context, match[1], itemId);
      let after;
      do {
        const page = await context.query({
          collection: "library-items",
          limit: 100,
          after,
        });
        const removed = page.records.filter(
          (row) => (row.value as { item_id: string }).item_id === itemId,
        );
        const markers = removed.map((row) => `removed:${row.id}`);
        // A chapter bookmark may predate any saved shelf page or DB-ID pointer.
        if (!after && match[1] === "reading")
          markers.push(removedReadingItemId(itemId));
        if (markers.length)
          await context.commit({
            origin: "remote",
            upserts: markers.map((id) =>
              projectedRecord(
                "library-memberships",
                id,
                { removed: true },
                { parent: "removed" },
              ),
            ),
            checkpoint: {
              id: "library:removals",
              recipe: 1,
              cursor: null,
              coverage: "complete",
              snapshot: newReadingProgressWriteId(),
              synchronizedAt: Date.now(),
            },
          });
        after = page.next ?? undefined;
      } while (after);
    })().catch(() => undefined);
  });
  const directory = libraryDirectoryLocalResource(request, "en-US");
  const removeDirectory = runtime.registerRecipe({
    id: directoryId,
    feature: "library",
    kind: "metadata",
    run: async () => {
      await runtime.synchronize(directory);
      return false;
    },
  });
  const removePages = runtime.registerRecipe({
    id: "library:catalog",
    feature: "library",
    kind: "metadata",
    run: async (context) => {
      const sources = (await directory.read(context)).data?.sources ?? [];
      if (!sources.length) return false;
      const saved = await context.checkpoint("library:prepare");
      const position =
        Number(
          (saved?.cursor as { position?: number } | undefined)?.position ?? 0,
        ) % sources.length;
      const source = sources[position];
      const resource = libraryPageLocalResource(request, {
        sourceId: source.source_id,
        locale: "en-US",
        limit: PAGE,
      });
      let more = false;
      await runtime.synchronize(
        {
          ...resource,
          synchronize: async (ctx) => {
            more = await synchronizeLibraryPage(ctx, request, {
              sourceId: source.source_id,
              locale: "en-US",
            });
          },
        },
        true,
      );
      await context.commit({
        origin: "remote",
        checkpoint: {
          id: "library:prepare",
          recipe: 1,
          cursor: { position: (position + 1) % sources.length },
          coverage: "partial",
          snapshot: null,
          synchronizedAt: Date.now(),
        },
      });
      return more || position + 1 < sources.length;
    },
  });
  const removeDedicatedShelves = registerDedicatedShelfPreparation(
    runtime,
    request,
  );
  return () => {
    removeDedicatedShelves();
    removeMutation();
    removeDirectory();
    removePages();
  };
}
