import type { ApiMutation } from "@lumoralingo/api";
import {
  LOCAL_DATA_LIMITS,
  type LocalCursor,
  type LocalReadContext,
  type LocalRecord,
} from "../contracts";
import { localInputDigest, newLocalEvidenceId } from "../identity";
import { projectedRecord, readRecord, recordObject } from "../records";

const memberParent = (sourceId: string) =>
  `reading:unit-owners:${localInputDigest(sourceId)}`;
const pendingParent = "reading:directory-refreshes";

export interface ReadingDirectoryOwner {
  book: string;
  directoryId: string;
  parent: string;
  sourceId: string;
  documentRevision: string;
  libraryItemId?: string;
}

/** Stored atomically with each acquired unit, using only attested identities. */
export function readingDirectoryMembership(
  book: string,
  parent: string,
  documentRevision: string,
  sourceId: string,
  libraryItemId?: string,
) {
  return projectedRecord(
    "open-targets",
    `reading:unit-owner:${localInputDigest(JSON.stringify([sourceId, documentRevision, book]))}`,
    {
      book,
      directoryId: `reading:book:${book}`,
      parent,
      sourceId,
      documentRevision,
      ...(libraryItemId ? { libraryItemId } : {}),
    },
    { parent: memberParent(sourceId), revision: documentRevision },
  );
}

/** Recheck live Library ownership as retained mappings can outlive removal or a
 * document replacement. All lookups are exact IDs, never a catalog search. */
export async function currentReadingDirectoryOwner(
  context: LocalReadContext,
  owner: ReadingDirectoryOwner,
): Promise<ReadingDirectoryOwner | undefined> {
  const directory = await readRecord(
    context,
    "open-targets",
    owner.directoryId,
  );
  if (
    directory?.revision !== owner.documentRevision ||
    recordObject(directory)?.parent !== owner.parent
  )
    return;
  const unit = await readRecord(
    context,
    "library-units",
    `${owner.parent}:${owner.sourceId}`,
  );
  if (unit?.revision !== owner.documentRevision) return;
  const pointer = owner.libraryItemId
    ? undefined
    : recordObject(
        await readRecord(
          context,
          "open-targets",
          `reading:book-item:${owner.book}`,
        ),
      );
  const itemId = owner.libraryItemId ?? pointer?.itemDbId;
  if (typeof itemId !== "string" && typeof itemId !== "number") return;
  const item = recordObject(
    await readRecord(context, "library-items", String(itemId)),
  );
  if (
    !item ||
    (await readRecord(context, "library-memberships", `removed:${itemId}`))
  )
    return;
  const target = (
    item.open_targets as {
      reading?: { query?: { book_id?: string }; document_revision?: string };
    }
  )?.reading;
  const book = target?.query?.book_id;
  if (
    !book ||
    (typeof item.source_format === "string" &&
      item.source_format.trim().toLowerCase() === "pdf") ||
    (target.document_revision &&
      target.document_revision !== owner.documentRevision)
  )
    return;
  return { ...owner, book, libraryItemId: String(itemId) };
}

export async function readingDirectoriesForProgress(
  context: LocalReadContext,
  target: NonNullable<ApiMutation["contentProgress"]>,
) {
  const owners = new Map<string, ReadingDirectoryOwner>();
  let after: LocalCursor | undefined;
  do {
    const page = await context.query({
      collection: "open-targets",
      parent: memberParent(target.sourceId),
      after,
      limit: LOCAL_DATA_LIMITS.page,
    });
    for (const row of page.records) {
      if (target.documentRevision && row.revision !== target.documentRevision)
        continue;
      const owner = row.value as unknown as ReadingDirectoryOwner;
      if (owner.sourceId !== target.sourceId) continue;
      const current = await currentReadingDirectoryOwner(context, owner);
      if (current) owners.set(owner.directoryId, current);
    }
    after = page.next ?? undefined;
  } while (after);
  return [...owners.values()];
}

export async function queueReadingDirectory(
  context: LocalReadContext,
  owner: ReadingDirectoryOwner,
) {
  await context.commit({
    origin: "remote",
    upserts: [
      projectedRecord(
        "open-targets",
        `reading:directory-refresh:${localInputDigest(owner.book)}`,
        owner,
        {
          parent: pendingParent,
          order: String(Date.now()).padStart(16, "0"),
          revision: newLocalEvidenceId(),
        },
      ),
    ],
  });
}

export async function nextReadingDirectoryRefresh(context: LocalReadContext) {
  return (
    await context.query({
      collection: "open-targets",
      parent: pendingParent,
      limit: 1,
    })
  ).records[0];
}

export async function settleReadingDirectoryRefresh(
  context: LocalReadContext,
  pending: LocalRecord,
  complete: boolean,
) {
  const owner = pending.value as unknown as ReadingDirectoryOwner;
  const retry = complete
    ? undefined
    : await context.checkpoint(
        `reading:directory:${localInputDigest(owner.book)}`,
      );
  const retryAt = Number((retry?.cursor as { retryAt?: number })?.retryAt ?? 0);
  // A newer accepted position replaces the row's revision. The old attempt may
  // finish, but cannot remove or postpone that newer request.
  await context.commit({
    origin: "remote",
    ifRecord: {
      collection: "open-targets",
      id: pending.id,
      revision: pending.revision,
    },
    ...(complete
      ? { removals: [{ collection: "open-targets" as const, id: pending.id }] }
      : {
          upserts: [
            {
              ...pending,
              order: String(Math.max(Date.now() + 1000, retryAt)).padStart(
                16,
                "0",
              ),
            },
          ],
        }),
  });
}

export async function readingDirectoryContinuation(
  context: LocalReadContext,
  more: boolean,
) {
  const pending = await nextReadingDirectoryRefresh(context);
  if (!pending) return more;
  const due = Number(pending.order);
  return more || due <= Date.now()
    ? true
    : {
        nextRunAt: Math.min(
          due,
          Date.now() + LOCAL_DATA_LIMITS.metadataRefreshMs,
        ),
      };
}
