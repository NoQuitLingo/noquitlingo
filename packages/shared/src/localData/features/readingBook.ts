import type { SourceOpenResponse, SourceShelfItem } from "@noquitlingo/api";
import type { NavigationRequest } from "../../clientCache/resources/navigation";
import { sourceLibraryPageResource } from "../../clientCache/resources/sourceLibrary";
import { LocalDataError, type LocalResource } from "../contracts";
import {
  projectedRecord,
  readRecord,
  readRecords,
  recordObject,
} from "../records";

export const bookPointerId = (itemId: string) => `reading:book-item:${itemId}`;
export const removedReadingItemId = (itemId: string) =>
  `removed:reading:${itemId}`;

/** The admitted Library target already links its canonical identity and reader
 * filename. Retain that bounded link without duplicating the book metadata. */
export function readingBookIdentityRecords(
  itemDbId: number,
  target: SourceOpenResponse | undefined,
) {
  if (
    target?.path !== "/reading" ||
    !target.document_revision ||
    !target.canonical_source_id ||
    !target.query?.book_id
  )
    return [];
  return [...new Set([target.canonical_source_id, target.query.book_id])].map(
    (itemId) =>
      projectedRecord("open-targets", bookPointerId(itemId), {
        itemDbId,
        canonicalItemId: target.canonical_source_id,
      }),
  );
}

/** Resolve one canonical book, not a chapter title or an unbounded shelf scan.
 * The pointer is retained; the artwork/title still live in the Library owner. */
export function readingBookLocalResource(
  request: NavigationRequest,
  itemId: string,
  filename?: string,
): LocalResource<SourceShelfItem | null> {
  const id = bookPointerId(itemId);
  const pointerIds = [
    ...new Set([id, ...(filename ? [bookPointerId(filename)] : [])]),
  ];
  const resource: LocalResource<SourceShelfItem | null> = {
    feature: "library",
    id,
    collections: ["open-targets", "library-items", "library-memberships"],
    checkpoints: [id],
    recordIds: { "open-targets": pointerIds },
    refreshMs: 60_000,
    async read(context) {
      const pointers = (
        await readRecords(context, "open-targets", pointerIds)
      ).map(recordObject);
      const pointer = pointers.find(
        (value) => typeof value?.itemDbId === "number",
      );
      if (!pointer)
        return pointers.some((value) => value?.itemDbId === null)
          ? { data: null, complete: true }
          : { complete: false };
      const key = String(pointer.itemDbId);
      const [item, removed] = await Promise.all([
        readRecord(context, "library-items", key),
        readRecord(context, "library-memberships", `removed:${key}`),
      ]);
      if (removed) return { data: null, complete: true };
      return item && recordObject(item)?.item_id === pointer.canonicalItemId
        ? { data: item.value as unknown as SourceShelfItem, complete: true }
        : { complete: false };
    },
    async synchronize(context) {
      // Library owns refresh and withdrawal for known identities. A missing
      // pointer alone needs the bounded compatibility lookup; retained artwork
      // must not create an extra request on every chapter entry.
      if ((await resource.read(context)).data) return;
      const removalFence = (await context.checkpoint("library:removals"))
        ?.snapshot;
      const response = await sourceLibraryPageResource(request, {
        sourceId: "builtin:reading:local",
        itemId,
        pageSize: 1,
        offset: 0,
        index: 0,
        locale: "en",
      }).fetch({ signal: context.signal, validators: {} });
      if (response.status !== "modified")
        throw new LocalDataError("invalid-data");
      if (
        (await context.checkpoint("library:removals"))?.snapshot !==
        removalFence
      )
        throw new LocalDataError("retired");
      const item = response.data.source?.items[0];
      const prior = item
        ? await readRecord(context, "library-items", String(item.item_db_id))
        : null;
      await context.commit({
        origin: "remote",
        upserts: [
          projectedRecord("open-targets", id, {
            itemDbId: item?.item_db_id ?? null,
            canonicalItemId: item?.item_id ?? null,
          }),
          ...(item
            ? [
                projectedRecord(
                  "library-items",
                  String(item.item_db_id),
                  { ...recordObject(prior), ...item },
                  {
                    parent: "builtin:reading:local",
                    order: item.title,
                    search: [
                      item.title,
                      item.summary,
                      item.source_format,
                      item.library_folder?.rel_path,
                      ...(item.library_folder?.parent_dirs ?? []),
                    ]
                      .filter(Boolean)
                      .join(" ")
                      .slice(0, 16000),
                  },
                ),
              ]
            : []),
        ],
        checkpoint: {
          id,
          recipe: 1,
          cursor: null,
          coverage: "complete",
          snapshot: null,
          synchronizedAt: Date.now(),
        },
      });
    },
  };
  return resource;
}
