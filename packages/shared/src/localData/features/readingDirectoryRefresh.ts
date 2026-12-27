import type { ApiMutation } from "@noquitlingo/api";
import {
  LOCAL_DATA_LIMITS,
  type LocalCursor,
  type LocalReadContext,
} from "../contracts";
import { localInputDigest, newLocalEvidenceId } from "../identity";
import { projectedRecord, readRecord, recordObject } from "../records";

const memberParent = (sourceId: string) =>
  `reading:unit-owners:${localInputDigest(sourceId)}`;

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

/** Capture before transport. Retained aliases share their Library identity, so
 * a response through another filename cannot overwrite a confirmed position. */
export async function readingDirectoryProgressFence(
  context: LocalReadContext,
  book: string,
  libraryItemId?: string,
) {
  if (!libraryItemId) {
    const pointer = recordObject(
      await readRecord(context, "open-targets", `reading:book-item:${book}`),
    );
    const directory = recordObject(
      await readRecord(context, "open-targets", `reading:book:${book}`),
    );
    const itemId = pointer?.itemDbId ?? directory?.libraryItemId;
    if (typeof itemId === "number" || typeof itemId === "string")
      libraryItemId = String(itemId);
  }
  const id = `reading:directory-progress:${localInputDigest(JSON.stringify(libraryItemId ? ["library", libraryItemId] : ["book", book]))}`;
  return { id, snapshot: (await context.checkpoint(id))?.snapshot ?? null };
}

export async function applyReadingDirectoryProgress(
  context: LocalReadContext,
  target: NonNullable<ApiMutation["contentProgress"]>,
) {
  const accepted = target.accepted;
  if (!accepted || !target.documentRevision) return;
  const updated = new Set<string>();
  for (const owner of await readingDirectoriesForProgress(context, target)) {
    const unitId = `${owner.parent}:${owner.sourceId}`;
    if (updated.has(unitId)) continue;
    const fence = await readingDirectoryProgressFence(
      context,
      owner.book,
      owner.libraryItemId,
    );
    const removal =
      (await context.checkpoint("library:removals"))?.snapshot ?? null;
    if (!(await currentReadingDirectoryOwner(context, owner))) continue;
    const unit = await readRecord(context, "library-units", unitId);
    const value = recordObject(unit);
    if (!unit || unit.revision !== owner.documentRevision || !value) continue;
    const previous = value.content_progress as
      { total?: number; updated_at?: string } | undefined;
    const total = value.progress_total ?? previous?.total;
    if (!Number.isSafeInteger(total) || Number(total) < 0) continue;
    if (
      previous?.updated_at &&
      (Date.parse(previous.updated_at) > Date.parse(accepted.updatedAt) ||
        (Date.parse(previous.updated_at) === Date.parse(accepted.updatedAt) &&
          (previous.updated_at.match(/\.(\d+)/)?.[1] ?? "").padEnd(9, "0") >
            (accepted.updatedAt.match(/\.(\d+)/)?.[1] ?? "").padEnd(9, "0")))
    )
      continue;
    const current =
      Number(total) > 0
        ? Math.min(accepted.anchor.index + 1, Number(total))
        : 0;
    const progress = {
      anchor: { ...accepted.anchor },
      current_index: current,
      total: Number(total),
      updated_at: accepted.updatedAt,
    };
    const saved = await context.commit({
      origin: "remote",
      ifRecord: {
        collection: "open-targets",
        id: owner.directoryId,
        revision: owner.documentRevision,
      },
      ifCheckpoint: [fence, { id: "library:removals", snapshot: removal }],
      upserts: [
        {
          ...unit,
          value: {
            ...value,
            content_progress: progress,
            ...(value.reading_progress ? { reading_progress: progress } : {}),
            status:
              accepted.isCompleted ||
              (Number(total) > 0 && current >= Number(total))
                ? "completed"
                : current > 0
                  ? "in_progress"
                  : "not_started",
          },
        },
      ],
      checkpoint: {
        id: fence.id,
        recipe: 1,
        cursor: null,
        snapshot: newLocalEvidenceId(),
        coverage: "complete",
        synchronizedAt: Date.now(),
      },
    });
    if (saved.status === "committed") updated.add(unitId);
  }
}
