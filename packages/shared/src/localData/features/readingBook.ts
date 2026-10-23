import type { SourceShelfItem } from "@lumoralingo/api";
import type { NavigationRequest } from "../../clientCache/resources/navigation";
import { sourceLibraryPageResource } from "../../clientCache/resources/sourceLibrary";
import { LocalDataError, type LocalResource } from "../contracts";
import { projectedRecord, readRecord, recordObject } from "../records";

/** Resolve one canonical book, not a chapter title or an unbounded shelf scan.
 * The pointer is retained; the artwork/title still live in the Library owner. */
export function readingBookLocalResource(
  request: NavigationRequest,
  itemId: string,
): LocalResource<SourceShelfItem | null> {
  const id = `reading:book-item:${itemId}`;
  return {
    feature: "library",
    id,
    collections: ["open-targets", "library-items", "library-memberships"],
    checkpoints: [id],
    recordIds: { "open-targets": [id] },
    refreshMs: 60_000,
    async read(context) {
      const pointer =
        recordObject(await readRecord(context, "open-targets", id)) ?? {};
      if (pointer.itemDbId === null) return { data: null, complete: true };
      if (typeof pointer.itemDbId !== "number") return { complete: false };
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
}
