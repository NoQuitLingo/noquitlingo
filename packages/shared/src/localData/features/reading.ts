import {
  bindReadingUnitsReader,
  type ApiMutation,
  type ReadingUnitsOptions,
} from "@lumoralingo/api";
import type { NavigationRequest } from "../../clientCache/resources/navigation";
import type { ReadingCore } from "../../clientCache/resources/readingCore";
import type { ClientReadCache } from "../../clientCache/clientReadCache";
import type { ChapterDeliveryTransport } from "../../clientCache/chapterDelivery";
import type { EpubTocItem } from "../../utils/epubToc";
import { getPlatformAdapter } from "../../platform/adapter";
import { readingBookmarkIdentity } from "../../utils/readingBookmarkController";
import {
  readReadingBookmark,
  type ReadingBookmarkIdentity,
} from "../../utils/readingBookmarkStore";
import { createReadingProgressBinding } from "../../utils/readingProgressBinding";
import {
  LocalDataError,
  type LocalBatch,
  type LocalCursor,
  type LocalReadContext,
  type LocalRecord,
  type LocalResource,
} from "../contracts";
import {
  projectedRecord,
  readRecord,
  readLocalWindow,
  recordObject,
  requestLocalJson,
} from "../records";
import { localInputDigest } from "../identity";
import {
  BACKGROUND_PREPARATION_REFRESH_MS,
  preparationRevision,
  prepareResource,
  requestPreparationRefresh,
} from "../preparation";
import { defineFeatureData } from "../registry";
import { getLocalDataRuntime, type LocalDataRuntime } from "../runtime";
import type { LocalImageOwner } from "./images";
import { prepareReadingMaterial } from "./readingMaterial";
import {
  applyReadingDirectoryProgress,
  readingDirectoryProgressFence,
  readingDirectoryMembership,
} from "./readingDirectoryRefresh";

export const readingData = defineFeatureData({
  id: "reading",
  preparation: {
    mode: "coordinated",
    owner: "registerReadingPreparation",
    detail:
      "Prepare known directories and current/recent/neighbor chapters in both Reading and Study representations with essential images.",
  },
  resources: [
    {
      id: "units",
      policy: "synced-records",
      owner: "reading-directory",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
    },
    {
      id: "chapters",
      policy: "versioned-content",
      owner: "client-content",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
    },
  ],
  commands: [
    { id: "bookmarks", owner: "reading-bookmark", mode: "delegated" },
    { id: "activity", owner: "learning-activity", mode: "delegated" },
  ],
});
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new LocalDataError("invalid-data");
  return value as Record<string, unknown>;
};
const text = (value: unknown): string => {
  if (typeof value !== "string" || value.length > 16000)
    throw new LocalDataError("invalid-data");
  return value;
};
const integer = (value: unknown): number => {
  if (!Number.isSafeInteger(value) || Number(value) < 0)
    throw new LocalDataError("invalid-data");
  return Number(value);
};
const bookId = (item: string) => `reading:book:${item}`;
function toc(value: unknown, depth = 0): EpubTocItem[] {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > 10000 || depth > 20)
    throw new LocalDataError("invalid-data");
  return value.map((entry) => {
    const row = object(entry);
    return {
      id: text(row.id),
      title: text(row.title),
      ...(row.source_id == null ? {} : { source_id: text(row.source_id) }),
      ...(row.chapter_index == null
        ? {}
        : { chapter_index: integer(row.chapter_index) }),
      ...(row.fragment == null ? {} : { fragment: text(row.fragment) }),
      children: toc(row.children, depth + 1),
    };
  });
}
function projectUnit(value: unknown) {
  const row = object(value);
  const result: Record<string, unknown> = {
    source_id: text(row.source_id),
    title: text(row.title),
  };
  if (!/^(epub|plain_text):.+:\d+$/.test(String(result.source_id)))
    throw new LocalDataError("invalid-data");
  for (const key of ["index", "sentence_count", "word_count", "progress_total"])
    if (row[key] != null) result[key] = integer(row[key]);
  for (const key of [
    "source_type",
    "content_profile",
    "progress_unit",
    "preview",
  ])
    if (row[key] != null) result[key] = text(row[key]);
  if (["not_started", "in_progress", "completed"].includes(String(row.status)))
    result.status = row.status;
  for (const key of ["content_progress", "reading_progress", "study_progress"])
    if (row[key] != null) {
      const progress = object(row[key]),
        saved: Record<string, unknown> = {};
      for (const name of ["current_index", "total", "studied_count"])
        if (progress[name] != null) saved[name] = integer(progress[name]);
      if (progress.updated_at != null)
        saved.updated_at = text(progress.updated_at);
      if (progress.anchor != null) {
        const anchor = object(progress.anchor);
        if (["sentence", "page"].includes(String(anchor.kind)))
          saved.anchor = { kind: anchor.kind, index: integer(anchor.index) };
      }
      result[key] = saved;
    }
  return result;
}
interface ReadingLibraryItem {
  source_format?: string;
  open_targets?: {
    reading?: {
      query?: { book_id?: string };
      document_revision?: string;
    };
  };
}
interface BookDirectory {
  item_id: string;
  title: string;
  document_revision: string;
  total_units: number;
  toc: EpubTocItem[];
  parent: string;
  libraryItemId?: string;
}
async function ingestUnits(
  context: LocalReadContext,
  requested: string,
  value: unknown,
  libraryItemId?: string,
  fence: Pick<LocalBatch, "ifRecord" | "ifCheckpoint"> = {},
) {
  const row = object(value),
    revision = row.document_revision;
  // Old/fallback servers without an attested document identity remain transient.
  if (
    typeof revision !== "string" ||
    !/^[a-zA-Z0-9:_@.\-]{1,200}$/.test(revision)
  )
    return;
  const item = text(row.item_id),
    total = integer(row.total_units ?? row.total_articles),
    offset = integer(row.offset ?? 0);
  const units = row.units ?? row.articles;
  if (!Array.isArray(units)) throw new LocalDataError("invalid-data");
  const parent = JSON.stringify([item, revision]);
  if (!libraryItemId) {
    const pointer = recordObject(
      await readRecord(
        context,
        "open-targets",
        `reading:book-item:${requested}`,
      ),
    );
    const previous = recordObject(
      await readRecord(context, "open-targets", bookId(requested)),
    );
    const id = pointer?.itemDbId ?? previous?.libraryItemId;
    if (typeof id === "number" || typeof id === "string")
      libraryItemId = String(id);
  }
  const directory: BookDirectory = {
    item_id: item,
    title: typeof row.title === "string" ? row.title : item,
    document_revision: revision,
    total_units: total,
    toc: toc(row.toc),
    parent,
    ...(libraryItemId ? { libraryItemId } : {}),
  };
  for (let start = 0; start < units.length; start += 100) {
    const saved = await context.commit({
      origin: "remote",
      ...fence,
      upserts: units.slice(start, start + 100).flatMap((unit, index) => {
        const projected = projectUnit(unit);
        return [
          projectedRecord(
            "library-units",
            `${parent}:${projected.source_id}`,
            projected,
            {
              parent,
              revision,
              order: String(offset + start + index).padStart(12, "0"),
              search: String(projected.title),
            },
          ),
          readingDirectoryMembership(
            requested,
            parent,
            revision,
            String(projected.source_id),
            libraryItemId,
          ),
        ];
      }),
    });
    if (saved.status === "obsolete") throw new LocalDataError("retired");
  }
  const saved = await context.commit({
    origin: "remote",
    ...fence,
    upserts: [
      projectedRecord("open-targets", bookId(requested), directory, {
        parent: item,
        revision,
      }),
    ],
    checkpoint: {
      id: `reading:units:${requested}`,
      recipe: 1,
      snapshot: revision,
      cursor: { offset: offset + units.length, total },
      coverage:
        row.has_more === false || offset + units.length >= total
          ? "complete"
          : "partial",
      synchronizedAt: Date.now(),
    },
  });
  if (saved.status === "obsolete") throw new LocalDataError("retired");
}
async function readUnits(
  context: LocalReadContext,
  item: string,
  options: ReadingUnitsOptions,
) {
  const book = (await readRecord(context, "open-targets", bookId(item)))
    ?.value as unknown as BookDirectory | undefined;
  if (!book) return undefined;
  const offset = Math.max(0, options.offset ?? 0),
    limit = options.limit ?? book.total_units;
  const page = await readLocalWindow(
    context,
    { collection: "library-units", parent: book.parent },
    offset + limit,
  );
  const expected = Math.min(limit, Math.max(0, book.total_units - offset));
  // Sort positions are transport positions in this exact revision; sparse pages
  // cannot masquerade as a complete contiguous local window.
  const units = page.records.filter(
    (row) => Number(row.order) >= offset && Number(row.order) < offset + limit,
  );
  if (
    units.length !== expected ||
    units.some((row, index) => Number(row.order) !== offset + index)
  )
    return undefined;
  return {
    ...book,
    filename: item,
    offset,
    limit,
    has_more: offset + units.length < book.total_units,
    units: units.map((row) => row.value),
    articles: units.map((row) => row.value),
    total_articles: book.total_units,
  };
}
const progressProjections = new WeakMap<LocalDataRuntime, Promise<void>>();
/** Project the confirmed chapter position without acquiring its directory.
 * Serialize notifications so async local reads cannot reverse their order. */
export async function requestReadingProgressPreparationRefresh(
  runtime: LocalDataRuntime,
  scope: string,
  target: NonNullable<ApiMutation["contentProgress"]>,
) {
  if (!["epub", "plain_text"].includes(target.sourceType)) return;
  const admission = runtime.getAdmission();
  if (admission?.scope !== scope) return;
  const pending = (progressProjections.get(runtime) ?? Promise.resolve())
    .catch(() => undefined)
    .then(async () => {
      const context = await runtime.context();
      if (
        context.scope !== scope ||
        runtime.getAdmission()?.epoch !== admission.epoch
      )
        return;
      await applyReadingDirectoryProgress(context, target);
      await requestPreparationRefresh(
        runtime,
        scope,
        ["learning"],
        target.sourceId,
        ["learning:study-material"],
      );
    });
  progressProjections.set(runtime, pending);
  try {
    await pending;
  } finally {
    if (progressProjections.get(runtime) === pending)
      progressProjections.delete(runtime);
  }
}

export async function rememberActiveReading(
  core: ReadingCore,
  expectedScope: string,
) {
  const runtime = getLocalDataRuntime();
  if (!runtime) return;
  const revision =
    core.metadata.artifact_key ?? core.metadata.document_revision;
  if (typeof revision !== "string") return;
  const context = await runtime.context();
  if (context.scope !== expectedScope) return;
  await context.commit({
    origin: "remote",
    upserts: [
      projectedRecord(
        "open-targets",
        "reading:active",
        { sourceId: core.id, documentRevision: revision },
        { revision },
      ),
      projectedRecord(
        "open-targets",
        `reading:entry:${core.id}`,
        {
          sourceId: core.id,
          title: core.title,
          // Indexed chapter IDs can differ from the Library's canonical item.
          // Keep its existing reader alias for exact membership checks on Home.
          filename: core.metadata.filename,
          bookmarkIdentity: readingBookmarkIdentity(core),
        },
        {
          parent: "reading:entries",
          revision,
          order: String(8_640_000_000_000_000 - Date.now()),
        },
      ),
    ],
  });
  runtime.wakeRecipe("reading:neighbors");
  runtime.wakeRecipe("learning:study-material");
}

// Recent history is deliberately bounded; prepared neighbors never become new
// roots, so ordinary preparation cannot recursively download a whole book.
function recentReadingEntries(context: LocalReadContext) {
  return context.query({
    collection: "open-targets",
    parent: "reading:entries",
    limit: 20,
  });
}

// A chapter switch can beat both upload and directory refresh. Show the
// durable finish without writing unconfirmed positions into the catalog.
async function withRecentChapterEnds(context: LocalReadContext, data: unknown) {
  const storage = getPlatformAdapter()?.storage;
  const directory = object(data);
  const revision = directory.document_revision;
  if (!storage || !revision || !Array.isArray(directory.units)) return data;
  const units = directory.units.map(object);
  const positions = new Map(
    units.map((unit, index) => [unit.source_id, index]),
  );
  const recent = await recentReadingEntries(context);
  const binding = createReadingProgressBinding(
    context.scope,
    () => !context.signal.aborted,
  );
  for (const entry of recent.records) {
    if (entry.revision !== revision) continue;
    const identity = recordObject(entry)?.bookmarkIdentity as
      ReadingBookmarkIdentity | undefined;
    if (!identity || identity.documentRevision !== revision) continue;
    const index = positions.get(identity.sourceId);
    if (index === undefined) continue;
    const unit = units[index];
    if (unit.status === "completed" || unit.progress_total !== identity.total)
      continue;
    const saved = await readReadingBookmark({
      storage,
      binding,
      identity,
      signal: context.signal,
    }).catch((error) => {
      // A failed bookmark read must not make the entire directory unusable.
      if (context.signal.aborted) throw error;
      return null;
    });
    if (
      saved?.value.completed &&
      saved.value.anchor.index + 1 === identity.total
    )
      units[index] = { ...unit, status: "completed" };
  }
  return { ...directory, units, articles: units };
}

async function readingPreparationRoots(context: LocalReadContext) {
  const active = (await readRecord(context, "open-targets", "reading:active"))
    ?.value as { sourceId?: string; documentRevision?: string } | undefined;
  const recent = await recentReadingEntries(context);
  return [
    ...(active?.sourceId && active.documentRevision
      ? [{ sourceId: active.sourceId, revision: active.documentRevision }]
      : []),
    ...recent.records.flatMap((row) => {
      const sourceId = (row.value as { sourceId?: string }).sourceId;
      return sourceId && row.revision
        ? [{ sourceId, revision: row.revision }]
        : [];
    }),
  ];
}
async function candidatesForRoots(
  context: LocalReadContext,
  roots: Awaited<ReturnType<typeof readingPreparationRoots>>,
) {
  if (!roots.length) return [];
  const revisions = new Set(roots.map((root) => root.revision));
  // Directories share the collection with entries and projections. A single
  // first page can be filled by those unrelated records, so scan with a cursor.
  const directories: LocalRecord[] = [];
  let after: LocalCursor | undefined;
  do {
    const page = await context.query({
      collection: "open-targets",
      after,
      limit: 200,
    });
    directories.push(
      ...page.records.filter(
        (row) =>
          row.id.startsWith("reading:book:") &&
          row.revision &&
          revisions.has(row.revision),
      ),
    );
    after = page.next ?? undefined;
  } while (after);
  const unitsByParent = new Map<string, LocalRecord[]>();
  const candidates = new Map<string, { sourceId: string; revision: string }>();
  const add = (sourceId: string, revision: string) => {
    if (!candidates.has(sourceId))
      candidates.set(sourceId, { sourceId, revision });
  };
  for (const root of roots) {
    // A saved chapter can be prepared even when its directory is unavailable.
    add(root.sourceId, root.revision);
    for (const directory of directories) {
      if (directory.revision !== root.revision) continue;
      const book = directory.value as unknown as BookDirectory;
      let units = unitsByParent.get(book.parent);
      if (!units) {
        units = (
          await readLocalWindow(
            context,
            {
              collection: "library-units",
              parent: book.parent,
            },
            book.total_units,
          )
        ).records;
        unitsByParent.set(book.parent, units);
      }
      const current = units.find(
        (row) =>
          (row.value as { source_id: string }).source_id === root.sourceId,
      );
      if (!current) continue;
      const position = Number(current.order);
      // These are attested directory positions, never source-ID arithmetic.
      // Missing offset pages must not turn distant known units into neighbors.
      for (const delta of [1, 2, -1]) {
        const neighbor = units.find(
          (row) => Number(row.order) === position + delta,
        );
        if (neighbor)
          add(
            (neighbor.value as { source_id: string }).source_id,
            root.revision,
          );
      }
      break;
    }
  }
  return [...candidates.values()];
}
export async function readingPreparationCandidates(context: LocalReadContext) {
  return candidatesForRoots(context, await readingPreparationRoots(context));
}

export function registerReadingPreparation(
  runtime: LocalDataRuntime,
  request: NavigationRequest,
  cache: ClientReadCache,
  delivery?: ChapterDeliveryTransport,
  images?: LocalImageOwner,
  includeSentences = false,
) {
  const unbind = bindReadingUnitsReader(async (item, options, load) => {
    const context = await runtime.context();
    // A successful write queues a targeted local projection before the screen
    // refreshes. Don't let that refresh return a snapshot from before the mark.
    await progressProjections.get(runtime)?.catch(() => undefined);
    const acquire = async (ctx: LocalReadContext) => {
      const progress = await readingDirectoryProgressFence(ctx, item);
      const removal =
        (await ctx.checkpoint("library:removals"))?.snapshot ?? null;
      const response = await load();
      await ingestUnits(ctx, item, response, undefined, {
        ifCheckpoint: [progress, { id: "library:removals", snapshot: removal }],
      });
      return response;
    };
    const id = JSON.stringify([
      "reading:units",
      item,
      options.offset ?? 0,
      options.limit ?? null,
      options.mode ?? "reading",
    ]);
    const resource: LocalResource<unknown> = {
      feature: "reading",
      id,
      collections: ["library-units", "open-targets"],
      read: async (ctx) => ({
        data: await readUnits(ctx, item, options),
        complete: true,
      }),
      synchronize: async (ctx) => {
        await acquire(ctx);
      },
    };
    const local = await readUnits(context, item, options);
    if (local) void runtime.synchronize(resource).catch(() => undefined);
    const data = local ?? (await acquire(context));
    return (options.mode ?? "reading") === "reading"
      ? withRecentChapterEnds(context, data)
      : data;
  });
  const prepareDirectory = async (
    context: LocalReadContext,
    book: string,
    item: ReadingLibraryItem,
    libraryItemId: string,
  ) => {
    const id = `reading:directory:${localInputDigest(book)}`;
    const input = await preparationRevision(
      context,
      "reading",
      localInputDigest(
        JSON.stringify([
          book,
          item.open_targets?.reading?.document_revision,
          item.source_format,
        ]),
      ),
      bookId(book),
    );
    const preparation = await context.checkpoint(id);
    let more = false;
    const result = await prepareResource(
      context,
      id,
      input,
      async () => {
        const progress = await readingDirectoryProgressFence(
          context,
          book,
          libraryItemId,
        );
        const removal = (await context.checkpoint("library:removals"))
          ?.snapshot;
        const previous = await context.checkpoint(`reading:units:${book}`);
        const revision = item.open_targets?.reading?.document_revision;
        const offset =
          previous?.coverage === "partial" &&
          (!preparation || preparation.snapshot === input) &&
          (!revision || previous.snapshot === revision)
            ? Number((previous.cursor as { offset: number }).offset)
            : 0;
        const { json } = await requestLocalJson(
          context,
          request,
          `/api/content/units/epub?${new URLSearchParams({ item_id: book, limit: "50", offset: String(offset), include_status: "true", mode: "reading" })}`,
        );
        await ingestUnits(context, book, json, libraryItemId, {
          ifCheckpoint: [
            progress,
            { id: "library:removals", snapshot: removal ?? null },
          ],
        });
        const saved = await context.checkpoint(`reading:units:${book}`);
        more = saved?.coverage === "partial";
        return saved?.coverage === "complete";
      },
      BACKGROUND_PREPARATION_REFRESH_MS,
    );
    return { ...result, more };
  };
  const removeCatalog = runtime.registerRecipe({
    id: "reading:directories",
    feature: "reading",
    kind: "metadata",
    run: async (context) => {
      const checkpoint = await context.checkpoint(
        "reading:prepare-directories",
      );
      const cursor = checkpoint?.cursor as
        { after?: LocalCursor | null } | undefined;
      const after = cursor?.after ?? undefined;
      const page = await context.query({
        collection: "library-items",
        after,
        limit: 1,
      });
      const item = page.records[0]?.value as unknown as
        ReadingLibraryItem | undefined;
      const book = item?.open_targets?.reading?.query?.book_id;
      // Advance scan ownership before transport. A failed book still owns its
      // partial directory checkpoint, while later books keep making progress.
      await context.commit({
        origin: "remote",
        checkpoint: {
          id: "reading:prepare-directories",
          recipe: 1,
          cursor: {
            after: page.next
              ? { order: page.next.order, id: page.next.id }
              : null,
          },
          snapshot: null,
          coverage: "partial",
          synchronizedAt: Date.now(),
        },
      });
      let more = false;
      // PDF items also publish a Reading target, but use their manifest owner.
      if (
        book &&
        item?.source_format?.trim().toLowerCase() !== "pdf" &&
        !(await readRecord(
          context,
          "library-memberships",
          `removed:${page.records[0].id}`,
        ))
      ) {
        more = (await prepareDirectory(context, book, item, page.records[0].id))
          .more;
      }
      return more || !!page.next;
    },
  });
  // A preparation sweep is a bounded scheduling window, not read authority.
  // Rewalking all historical open targets for each of its chapter variants is
  // quadratic (and especially expensive for IndexedDB cursors). Roots remain
  // live on every turn; directory changes refresh on unit commits or the next
  // sweep. Never retain a plan across an admission change or runtime restart.
  let catalogVersion = 0;
  let plan:
    | {
        signal: AbortSignal;
        roots: string;
        version: number;
        candidates: Awaited<ReturnType<typeof readingPreparationCandidates>>;
      }
    | undefined;
  const removePlan = runtime.subscribe((change) => {
    if (
      !change ||
      change.kind !== "commit" ||
      change.collections.includes("library-units")
    ) {
      catalogVersion++;
      plan = undefined;
    }
  });
  const removeContent = runtime.registerRecipe({
    id: "reading:neighbors",
    feature: "reading",
    kind: "asset",
    run: async (context) => {
      const owner = { request, cache, delivery, images };
      // Reading uses block text; Study uses the explicit sentence array. Both
      // variants have distinct retention identities and must actually be stored.
      const roots = await readingPreparationRoots(context);
      const rootsKey = JSON.stringify(roots);
      if (
        !plan ||
        plan.signal !== context.signal ||
        plan.roots !== rootsKey ||
        plan.version !== catalogVersion
      ) {
        const version = catalogVersion;
        const candidates = await candidatesForRoots(context, roots);
        plan = { signal: context.signal, roots: rootsKey, version, candidates };
      }
      const candidates = plan.candidates.flatMap((candidate) =>
        [includeSentences, !includeSentences].map((sentences) => ({
          ...candidate,
          sentences,
          key: localInputDigest(
            JSON.stringify([candidate.sourceId, candidate.revision, sentences]),
          ),
        })),
      );
      if (!candidates.length) return false;
      const previous = await context.checkpoint("reading:neighbors");
      const last =
        previous?.snapshot === candidates[0].key
          ? (previous.cursor as { after?: string } | null)?.after
          : undefined;
      const start = Math.max(
        0,
        candidates.findIndex((candidate) => candidate.key === last) + 1,
      );
      // Advance after failures and partial chapters too. A large or unavailable
      // active chapter must not monopolize recent books, even across restarts.
      for (let offset = 0; offset < candidates.length; offset++) {
        const candidate = candidates[(start + offset) % candidates.length];
        const result = await prepareReadingMaterial(
          context,
          owner,
          candidate.sourceId,
          candidate.revision,
          candidate.sentences,
        );
        if (result.attempted) {
          await context.commit({
            origin: "remote",
            checkpoint: {
              id: "reading:neighbors",
              recipe: 2,
              snapshot: candidates[0].key,
              cursor: { after: candidate.key },
              coverage: "partial",
              synchronizedAt: Date.now(),
            },
          });
          runtime.wakeRecipe("learning:study-material");
          if ((start + offset) % candidates.length === candidates.length - 1)
            plan = undefined;
          return true;
        }
      }
      plan = undefined;
      return false;
    },
  });
  return () => {
    unbind();
    removeCatalog();
    removeContent();
    removePlan();
  };
}
