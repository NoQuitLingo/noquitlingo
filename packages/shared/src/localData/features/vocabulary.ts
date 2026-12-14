import {
  apiGet,
  apiPost,
  apiPut,
  ApiError,
  authService,
  bindLocalHighlights,
  bindLocalLexicalMastery,
  bindLocalWordbooks,
  highlightStateApi,
  subscribeApiMutations,
  type HighlightStateResponse,
  type HighlightEntries,
  type WordbookSummary,
  type WordbookListResponse,
  type LexicalMasteryResponse,
} from "@lumoralingo/api";
import { canonicalizeLexicalText } from "../../utils/lexicalIdentity";
import { newReadingProgressWriteId } from "../../utils/readingProgressOutbox";
import {
  LocalDataError,
  type LocalBatch,
  type LocalChange,
  type LocalCursor,
  type LocalReadContext,
  type LocalRecord,
  type LocalResource,
} from "../contracts";
import { projectedRecord, readRecord, readRecords } from "../records";
import { readLocalResource, type LocalDataRuntime } from "../runtime";
import { defineFeatureData } from "../registry";
import { localInputDigest } from "../identity";
const masteryKey = (text: string) => `mastery:${localInputDigest(text)}`;

/** Read only the explicit overrides needed by a retained Review window. */
export async function readMasteredTerms(
  context: LocalReadContext,
  terms: Iterable<string>,
) {
  const rows = await readRecords(
    context,
    "vocabulary",
    Array.from(new Set(terms), masteryKey),
  );
  const mastered = new Set<string>();
  for (const row of rows) {
    const value = row.value as unknown as LexicalMasteryResponse;
    if (value.mastered) mastered.add(value.canonical_text);
  }
  return mastered;
}

export const vocabularyData = defineFeatureData({
  id: "vocabulary",
  preparation: {
    mode: "coordinated",
    owner: "registerVocabulary",
    detail:
      "Sync highlights and wordbooks; publish wordbook entries only after a complete same-revision acquisition.",
  },
  resources: [
    {
      id: "highlights",
      policy: "synced-records",
      owner: "vocabulary",
      representation: 2,
      platforms: ["mobile", "desktop", "browser"],
    },
    {
      id: "wordbooks",
      policy: "synced-records",
      owner: "wordbooks",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
    },
  ],
  commands: [
    { id: "vocabulary.mastery", mode: "local", owner: "vocabulary" },
    { id: "wordbooks.edit", mode: "local", owner: "wordbooks" },
    { id: "wordbook-import", mode: "delegated", owner: "content-upload" },
  ],
});
interface Book {
  item: WordbookSummary;
  deleted: boolean;
}
interface EntryPage extends HighlightEntries {
  book_id: number;
  book_lifetime_id: string;
  revision: string;
  next_offset: number | null;
}
const booksId = "vocabulary:wordbooks",
  highlightsId = "vocabulary:highlights",
  editsId = "vocabulary:edits";
const editMarker = (id: string) => ({
  id: editsId,
  recipe: 1,
  cursor: null,
  snapshot: id,
  coverage: "complete" as const,
  synchronizedAt: Date.now(),
});
async function all(
  context: LocalReadContext,
  collection: "vocabulary" | "wordbooks",
  parent: string,
) {
  const records: LocalRecord[] = [];
  let after: LocalCursor | undefined;
  do {
    const page = await context.query({ collection, parent, after, limit: 200 });
    records.push(...page.records);
    after = page.next ?? undefined;
  } while (after);
  return records;
}
function bookRecord(value: Book) {
  return projectedRecord("wordbooks", `book:${value.item.id}`, value, {
    parent: "books",
    search: value.item.name,
    revision: localInputDigest(value),
  });
}
function validLifetime(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)
  );
}
function projectBook(value: WordbookSummary): WordbookSummary {
  if (
    !Number.isSafeInteger(value.id) ||
    value.id < 1 ||
    !validLifetime(value.lifetime_id) ||
    typeof value.name !== "string" ||
    typeof value.is_active !== "boolean" ||
    ![value.word_count, value.phrase_count, value.entry_count].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    ) ||
    !Number.isFinite(Date.parse(value.updated_at))
  )
    throw new LocalDataError("invalid-data");
  return {
    id: value.id,
    lifetime_id: value.lifetime_id,
    name: value.name,
    is_active: value.is_active,
    word_count: value.word_count,
    phrase_count: value.phrase_count,
    entry_count: value.entry_count,
    created_at: value.created_at,
    updated_at: value.updated_at,
  };
}
async function commitRows(
  context: LocalReadContext,
  rows: LocalRecord[],
  ifCheckpoint?: LocalBatch["ifCheckpoint"],
) {
  for (let offset = 0; offset < rows.length; offset += 200)
    await context.commit({
      origin: "remote",
      upserts: rows.slice(offset, offset + 200),
      ifCheckpoint,
    });
}
export function wordbooksLocalResource(): LocalResource<{
  items: WordbookSummary[];
}> {
  return {
    id: booksId,
    feature: "vocabulary",
    collections: ["wordbooks"],
    checkpoints: [booksId],
    shouldReread: (change) =>
      change.records === undefined ||
      Boolean(change.checkpoints?.includes(booksId)) ||
      change.records.some(
        (row) => row.collection === "wordbooks" && row.id.startsWith("book:"),
      ),
    async read(context) {
      const rows = await all(context, "wordbooks", "books"),
        checkpoint = await context.checkpoint(booksId);
      return {
        data:
          rows.length || checkpoint
            ? {
                items: rows
                  .map((row) => row.value as unknown as Book)
                  .filter((row) => !row.deleted)
                  .map((row) => row.item),
              }
            : undefined,
        complete: !!checkpoint,
      };
    },
    async synchronize(context) {
      const fence = {
        id: editsId,
        snapshot: (await context.checkpoint(editsId))?.snapshot ?? null,
      };
      const response = await apiGet<WordbookListResponse>(
        "/api/settings/wordbooks",
        { signal: context.signal },
      );
      // Only an explicit complete list can retire saved membership. A missing
      // optional schema field is not evidence that every wordbook was deleted.
      const remoteItems = response?.items;
      if (!Array.isArray(remoteItems)) throw new LocalDataError("invalid-data");
      const items = remoteItems.map(projectBook),
        ids = new Set(items.map((item) => item.id));
      const previous = await all(context, "wordbooks", "books");
      await commitRows(
        context,
        items.map((item) => bookRecord({ item, deleted: false })),
        fence,
      );
      await commitRows(
        context,
        previous.flatMap((row) => {
          const value = row.value as unknown as Book;
          return ids.has(value.item.id)
            ? []
            : [bookRecord({ ...value, deleted: true })];
        }),
        fence,
      );
      await context.commit({
        origin: "remote",
        ifCheckpoint: fence,
        checkpoint: {
          id: booksId,
          recipe: 1,
          cursor: null,
          snapshot: null,
          coverage: "complete",
          synchronizedAt: Date.now(),
        },
      });
    },
  };
}
async function savedBookEntries(
  context: LocalReadContext,
  book: WordbookSummary,
): Promise<HighlightEntries | undefined> {
  const marker = await context.checkpoint(
    `wordbook:active:${book.id}:${book.lifetime_id}`,
  );
  if (!marker?.snapshot) return;
  const pages = await all(context, "wordbooks", marker.snapshot);
  return {
    words: pages.flatMap(
      (page) => (page.value as unknown as HighlightEntries).words,
    ),
    phrases: pages.flatMap(
      (page) => (page.value as unknown as HighlightEntries).phrases,
    ),
  };
}
async function activeEntries(
  context: LocalReadContext,
  checkpoints?: string[],
): Promise<HighlightEntries | undefined> {
  const list = await wordbooksLocalResource().read(context);
  if (!list.data || !list.complete) return;
  const words = new Set<string>(),
    phrases = new Set<string>();
  for (const book of list.data.items) {
    if (!book.is_active) continue;
    // Register before awaiting the read: publication during restoration must
    // schedule a fresh pass, including the first complete empty entry set.
    checkpoints?.push(`wordbook:active:${book.id}:${book.lifetime_id}`);
    const saved = await savedBookEntries(context, book);
    if (!saved) return;
    saved.words.forEach((word) => words.add(word));
    saved.phrases.forEach((phrase) => phrases.add(phrase));
  }
  return { words: [...words].sort(), phrases: [...phrases].sort() };
}
async function prepareBook(context: LocalReadContext, book: WordbookSummary) {
  const key = `wordbook:pending:${book.id}:${book.lifetime_id}`,
    pending = await context.checkpoint(key);
  const cursor = pending?.cursor as
    { offset: number; revision: string } | undefined;
  const offset = pending?.coverage === "partial" ? (cursor?.offset ?? 0) : 0;
  const expected = offset ? cursor?.revision : undefined;
  const response = await apiGet<EntryPage>(
    `/api/settings/wordbooks/${book.id}/entries?book_lifetime_id=${encodeURIComponent(book.lifetime_id)}&offset=${offset}&limit=200${expected ? `&revision=${encodeURIComponent(expected)}` : ""}`,
    { signal: context.signal },
  );
  if (
    response.book_id !== book.id ||
    response.book_lifetime_id !== book.lifetime_id ||
    typeof response.revision !== "string" ||
    !Array.isArray(response.words) ||
    !Array.isArray(response.phrases) ||
    response.words.length + response.phrases.length > 200 ||
    [...response.words, ...response.phrases].some(
      (word) => typeof word !== "string",
    ) ||
    (response.next_offset !== null && response.next_offset !== offset + 200) ||
    (expected && expected !== response.revision)
  )
    throw new LocalDataError("invalid-data");
  const snapshot = offset
    ? pending!.snapshot!
    : `wordbook:${book.id}:${book.lifetime_id}:${newReadingProgressWriteId()}`;
  await context.commit({
    origin: "remote",
    upserts: [
      projectedRecord(
        "wordbooks",
        `${snapshot}:${offset}`,
        { words: response.words, phrases: response.phrases },
        { parent: snapshot },
      ),
    ],
    checkpoint: {
      id: key,
      recipe: 1,
      cursor: {
        offset: response.next_offset ?? 0,
        revision: response.revision,
      },
      snapshot,
      coverage: response.next_offset === null ? "complete" : "partial",
      synchronizedAt: Date.now(),
    },
  });
  if (response.next_offset !== null) return true;
  const previous = await context.checkpoint(
    `wordbook:active:${book.id}:${book.lifetime_id}`,
  );
  await context.commit({
    origin: "remote",
    checkpoint: {
      id: `wordbook:active:${book.id}:${book.lifetime_id}`,
      recipe: 1,
      cursor: { revision: response.revision },
      snapshot,
      coverage: "complete",
      synchronizedAt: Date.now(),
    },
  });
  if (previous?.snapshot && previous.snapshot !== snapshot)
    await removePages(context, "wordbooks", previous.snapshot);
  return false;
}
async function removePages(
  context: LocalReadContext,
  collection: "wordbooks" | "vocabulary",
  parent: string,
) {
  for (;;) {
    const page = await context.query({ collection, parent, limit: 200 });
    if (!page.records.length) return;
    await context.commit({
      origin: "remote",
      removals: page.records.map((row) => ({ collection, id: row.id })),
    });
  }
}
/** Conservative commit relevance for imperative readers without learned active
 * book dependencies. Callers still own scope/admission checks. Private pages
 * become visible only through publication; unknown identities remain relevant. */
export function canChangeHighlightSnapshot(change: LocalChange): boolean {
  if (
    change.checkpoints?.some((id) => {
      if (id === "wordbooks:entries:cursor") return false;
      const pending = /^wordbook:pending:[1-9]\d*:([^:]+)$/.exec(id);
      if (pending && validLifetime(pending[1])) return false;
      return (
        id.startsWith("vocabulary:") ||
        id.startsWith("wordbook:") ||
        id.startsWith("wordbooks:")
      );
    })
  )
    return true;
  if (change.records === undefined) {
    if (
      change.collections.some(
        (collection) =>
          collection === "vocabulary" || collection === "wordbooks",
      )
    )
      return true;
  } else if (
    change.records.some(({ collection, id }) => {
      if (collection === "vocabulary")
        return !/^highlights:.+:(wordbook|unfamiliar|mastered):(words|phrases):\d+$/.test(
          id,
        );
      if (collection === "wordbooks") {
        // A run ID is opaque and can itself contain colons.
        const page = /^wordbook:[1-9]\d*:([^:]+):.+:\d+$/.exec(id);
        return !page || !validLifetime(page[1]);
      }
      return false;
    })
  )
    return true;
  return (
    change.collections.length === 0 &&
    !change.records?.length &&
    !change.checkpoints?.length
  );
}

export function highlightsLocalResource(): LocalResource<HighlightStateResponse> {
  const checkpoints = [highlightsId, booksId];
  return {
    id: highlightsId,
    feature: "vocabulary",
    collections: ["vocabulary", "wordbooks"],
    checkpoints,
    shouldReread: (change) =>
      change.records === undefined ||
      Boolean(change.checkpoints?.some((id) => checkpoints.includes(id))) ||
      change.records.some(
        (row) =>
          (row.collection === "vocabulary" && row.id.startsWith("mastery:")) ||
          (row.collection === "wordbooks" && row.id.startsWith("book:")),
      ),
    async read(context) {
      const marker = await context.checkpoint(highlightsId);
      const overrides = await all(context, "vocabulary", "mastery");
      if (!marker?.snapshot && !overrides.length) return { complete: false };
      const groups = {
        wordbook: { words: [] as string[], phrases: [] as string[] },
        unfamiliar: { words: [] as string[], phrases: [] as string[] },
        mastered: { words: [] as string[], phrases: [] as string[] },
      };
      if (marker?.snapshot)
        for (const row of await all(context, "vocabulary", marker.snapshot)) {
          const value = row.value as unknown as {
            group: keyof typeof groups;
            entries: HighlightEntries;
          };
          groups[value.group].words.push(...value.entries.words);
          groups[value.group].phrases.push(...value.entries.phrases);
        }
      // Apply every override to one set per touched field, rather than copying
      // the entire mastered vocabulary for every pending/local mastery row.
      const mastery = new Map<"words" | "phrases", Set<string>>();
      for (const row of overrides) {
        const value = row.value as unknown as LexicalMasteryResponse;
        const field = value.item_type === "word" ? "words" : "phrases";
        let set = mastery.get(field);
        if (!set) {
          set = new Set(groups.mastered[field]);
          mastery.set(field, set);
        }
        if (value.mastered) set.add(value.canonical_text);
        else set.delete(value.canonical_text);
      }
      // Immutable highlight/entry pages are staged privately. Only publication,
      // book metadata or mastery edits can change the displayed projection.
      checkpoints.splice(2);
      const wordbook = await activeEntries(context, checkpoints);
      if (wordbook) groups.wordbook = wordbook;
      for (const field of ["words", "phrases"] as const) {
        const mastered = mastery.get(field) ?? new Set(groups.mastered[field]);
        if (mastery.has(field)) groups.mastered[field] = [...mastered];
        groups.unfamiliar[field] = groups.unfamiliar[field].filter(
          (item) => !mastered.has(item),
        );
      }
      // This digest identifies the local projection, never a server HTTP ETag.
      return {
        data: {
          schema_version: 2,
          revision: `v2:sha256:${localInputDigest(groups)}`,
          generated_at: new Date(marker?.synchronizedAt ?? 0).toISOString(),
          ...groups,
        },
        complete: !!marker,
      };
    },
    async synchronize(context) {
      const fence = {
        id: editsId,
        snapshot: (await context.checkpoint(editsId))?.snapshot ?? null,
      };
      // Only delivery-complete overrides at request start may reconcile. An ACK
      // received during this fetch is not proof of inclusion in its snapshot.
      const overrides = (await all(context, "vocabulary", "mastery")).filter(
        (row) => !row.pendingOperation,
      );
      const response = await highlightStateApi.fetchRemote(
        null,
        context.signal,
      );
      if (!response.snapshot) throw new LocalDataError("invalid-data");
      const value = response.snapshot,
        snapshot = `highlights:${newReadingProgressWriteId()}`;
      for (const group of ["wordbook", "unfamiliar", "mastered"] as const) {
        for (const field of ["words", "phrases"] as const) {
          const entries = value[group][field];
          for (let offset = 0; offset < entries.length; offset += 100)
            await context.commit({
              origin: "remote",
              upserts: [
                projectedRecord(
                  "vocabulary",
                  `${snapshot}:${group}:${field}:${offset}`,
                  {
                    group,
                    entries: {
                      words: [],
                      phrases: [],
                      [field]: entries.slice(offset, offset + 100),
                    },
                  },
                  { parent: snapshot },
                ),
              ],
            });
        }
      }
      // These are explicit server mastery sets, not a due-queue authority. A
      // pending mastery intent is protected by the repository transaction.
      const mastered = new Set([
        ...value.mastered.words,
        ...value.mastered.phrases,
      ]);
      await commitRows(
        context,
        overrides.map((row) =>
          projectedRecord(
            "vocabulary",
            row.id,
            {
              ...(row.value as object),
              mastered: mastered.has(
                (row.value as unknown as LexicalMasteryResponse).canonical_text,
              ),
            },
            { parent: "mastery" },
          ),
        ),
        fence,
      );
      const previous = await context.checkpoint(highlightsId);
      await context.commit({
        origin: "remote",
        ifCheckpoint: fence,
        checkpoint: {
          id: highlightsId,
          recipe: 2,
          cursor: { revision: value.revision },
          snapshot,
          coverage: "complete",
          synchronizedAt: Date.now(),
        },
      });
      if (previous?.snapshot)
        await removePages(context, "vocabulary", previous.snapshot);
    },
  };
}
export function registerVocabulary(runtime: LocalDataRuntime) {
  const flights = new Map<string, Promise<unknown>>();
  function serialized<T>(
    key: string,
    action: (context: LocalReadContext) => Promise<T>,
  ): Promise<T> {
    const guard = authService.captureLocalAdmissionGuard(),
      epoch = runtime.getAdmission()?.epoch;
    const work = (flights.get(key) ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => {
        const context = await runtime.context();
        if (!guard() || epoch !== runtime.getAdmission()?.epoch)
          throw new LocalDataError("retired");
        return action(context);
      })
      .finally(() => {
        if (flights.get(key) === work) flights.delete(key);
      });
    flights.set(key, work);
    return work;
  }
  const unbindMastery = bindLocalLexicalMastery((input) => {
    const text = canonicalizeLexicalText(input.text),
      mastered = input.mastered;
    if (
      !text ||
      [...text].length > 2048 ||
      typeof mastered !== "boolean" ||
      (mastered && input.reading_target)
    )
      return Promise.reject(new LocalDataError("invalid-data"));
    return serialized(`mastery:${text}`, async (context) => {
      const value: LexicalMasteryResponse = {
        canonical_text: text,
        item_type: text.includes(" ") ? "phrase" : "word",
        mastered,
      };
      const id = masteryKey(text),
        operationId = newReadingProgressWriteId();
      await context.commit({
        origin: "local",
        checkpoint: editMarker(operationId),
        upserts: [
          projectedRecord("vocabulary", id, value, { parent: "mastery" }),
        ],
        operation: {
          id: operationId,
          command: "vocabulary.mastery",
          collection: "vocabulary",
          entityId: id,
          payload: {
            text,
            mastered,
            ...(input.reading_target
              ? { reading_target: input.reading_target }
              : {}),
          },
          basis: null,
        },
      });
      void runtime.flush().catch(() => undefined);
      return value;
    });
  });
  runtime.registerCommand({
    id: "vocabulary.mastery",
    async execute(operation, context) {
      try {
        const result = await apiPut<LexicalMasteryResponse>(
          "/api/vocabulary/mastery",
          { ...(operation.payload as object), operation_id: operation.id },
          { signal: context.signal },
        );
        if (
          masteryKey(result.canonical_text) !== operation.entityId ||
          typeof result.mastered !== "boolean"
        )
          throw new LocalDataError("invalid-data");
        return {
          status: "acknowledged",
          checkpoint: editMarker(`${operation.id}:ack`),
          records: [
            projectedRecord("vocabulary", operation.entityId, result, {
              parent: "mastery",
            }),
          ],
        };
      } catch (error) {
        return classified(error);
      }
    },
  });
  const editBook = (
    bookId: number,
    lifetimeId: string,
    action: "active" | "delete",
    active = false,
  ) =>
    serialized(`book:${bookId}`, async (context) => {
      const saved = await readRecord(context, "wordbooks", `book:${bookId}`);
      const old = saved?.value as unknown as Book | undefined;
      if (!old || old.deleted) throw new LocalDataError("missing");
      if (!validLifetime(lifetimeId) || old.item.lifetime_id !== lifetimeId)
        throw new LocalDataError("invalid-data");
      // Only the resulting active set needs material to recompute highlights.
      // Turning off or deleting a book must not require its removed entries.
      for (const book of (await wordbooksLocalResource().read(context)).data
        ?.items ?? []) {
        const remainsActive =
          book.id === bookId ? action === "active" && active : book.is_active;
        if (remainsActive && !(await savedBookEntries(context, book)))
          throw new LocalDataError("missing");
      }
      const value: Book = {
        item: { ...old.item, is_active: action === "delete" ? false : active },
        deleted: action === "delete",
      };
      const operationId = newReadingProgressWriteId();
      await context.commit({
        origin: "local",
        checkpoint: editMarker(operationId),
        ifRecord: {
          collection: "wordbooks",
          id: saved!.id,
          revision: saved!.revision,
        },
        upserts: [bookRecord(value)],
        operation: {
          id: operationId,
          command: "wordbooks.edit",
          collection: "wordbooks",
          entityId: `book:${bookId}`,
          payload: {
            book_id: bookId,
            book_lifetime_id: lifetimeId,
            action,
            is_active: active,
          },
          basis: null,
        },
      });
      void runtime.flush().catch(() => undefined);
      return value.item;
    });
  runtime.registerCommand({
    id: "wordbooks.edit",
    async execute(operation, context) {
      try {
        const payload = operation.payload as {
          book_id: number;
          book_lifetime_id: string;
          action: string;
          is_active: boolean;
        };
        // Never bind an older queued command to a replacement row's identity.
        if (
          !validLifetime(payload.book_lifetime_id) ||
          operation.entityId !== `book:${payload.book_id}` ||
          !["active", "delete"].includes(payload.action)
        )
          return { status: "conflict" };
        const result = await apiPost<{
          operation_id: string;
          book_id: number;
          book_lifetime_id: string;
          item?: WordbookSummary | null;
          deleted: boolean;
        }>(
          "/api/settings/wordbooks/local-command",
          { ...(operation.payload as object), operation_id: operation.id },
          { signal: context.signal },
        );
        if (
          result.operation_id !== operation.id ||
          result.book_id !== payload.book_id ||
          result.book_lifetime_id !== payload.book_lifetime_id ||
          result.deleted !== (payload.action === "delete")
        )
          throw new LocalDataError("invalid-data");
        if (result.deleted) {
          if (result.item != null) throw new LocalDataError("invalid-data");
        } else {
          if (!result.item) throw new LocalDataError("invalid-data");
          const item = projectBook(result.item);
          if (
            item.id !== payload.book_id ||
            item.lifetime_id !== payload.book_lifetime_id ||
            item.is_active !== payload.is_active
          )
            throw new LocalDataError("invalid-data");
        }
        // The optimistic projection is already committed. A late receipt must
        // retire only its command, not overwrite a newer lifetime or intent.
        return {
          status: "acknowledged",
          checkpoint: editMarker(`${operation.id}:ack`),
        };
      } catch (error) {
        return classified(error);
      }
    },
  });
  const unbindBooks = bindLocalWordbooks({
    list: () => readLocalResource(runtime, wordbooksLocalResource()),
    async ingest(item) {
      const epoch = runtime.getAdmission()?.epoch;
      const context = await runtime.context();
      if (epoch !== runtime.getAdmission()?.epoch)
        throw new LocalDataError("retired");
      await context.commit({
        origin: "remote",
        upserts: [bookRecord({ item: projectBook(item), deleted: false })],
      });
      runtime.requestRefresh();
    },
    active: async (id, lifetimeId, active) => ({
      item: await editBook(id, lifetimeId, "active", active),
    }),
    remove: async (id, lifetimeId) => {
      await editBook(id, lifetimeId, "delete");
      return { status: "saved", book_id: id };
    },
    async entries() {
      const context = await runtime.context();
      const entries =
        (await activeEntries(context)) ??
        (await readLocalResource(runtime, highlightsLocalResource())).wordbook;
      return {
        notModified: false,
        etag: null,
        snapshot: {
          ...entries,
          total: entries.words.length + entries.phrases.length,
        },
      };
    },
  });
  const unbindHighlights = bindLocalHighlights(async () => ({
    notModified: false,
    etag: null,
    snapshot: await readLocalResource(runtime, highlightsLocalResource()),
  }));
  const highlights = highlightsLocalResource();
  // Online lookup logs bypass local learning commands. Refresh the shared
  // snapshot on acknowledgement, even if the dictionary has already closed.
  const removeLookupRefresh = subscribeApiMutations((event) => {
    if (
      event.scope === runtime.getAdmission()?.scope &&
      event.method === "POST" &&
      event.path === "/api/vocabulary/log"
    )
      runtime.requestResourceRefresh(highlights);
  });
  const resources: LocalResource<unknown>[] = [
    wordbooksLocalResource(),
    highlights,
  ];
  const removers = resources.map((resource) =>
    runtime.registerRecipe({
      id: resource.id,
      feature: "vocabulary",
      kind: "metadata",
      async run() {
        await runtime.synchronize(resource);
        return false;
      },
    }),
  );
  removers.push(
    runtime.registerRecipe({
      id: "wordbooks:entries",
      feature: "vocabulary",
      kind: "metadata",
      async run(context) {
        const books =
          (await wordbooksLocalResource().read(context)).data?.items ?? [];
        const cursorId = "wordbooks:entries:cursor";
        const previous = await context.checkpoint(cursorId);
        const start =
          books.findIndex((book) => book.id === previous?.cursor) + 1;
        const candidates = [...books.slice(start), ...books.slice(0, start)];
        for (const book of candidates) {
          const active = await context.checkpoint(
            `wordbook:active:${book.id}:${book.lifetime_id}`,
          );
          if (active && Date.now() - active.synchronizedAt < 5 * 60_000)
            continue;
          // Advance before the request, including failed or interrupted turns.
          // One missing/conflicted book must not starve peers after restart.
          // This is a scheduling cursor, not entry readiness or a command ACK.
          await context.commit({
            origin: "remote",
            checkpoint: {
              id: cursorId,
              recipe: 1,
              cursor: book.id,
              snapshot: null,
              coverage: "partial",
              synchronizedAt: Date.now(),
            },
          });
          try {
            return (await prepareBook(context, book)) || books.length > 1;
          } catch (error) {
            if (error instanceof ApiError && error.status === 409)
              await context.commit({
                origin: "remote",
                checkpoint: {
                  id: `wordbook:pending:${book.id}:${book.lifetime_id}`,
                  recipe: 1,
                  cursor: null,
                  snapshot: null,
                  coverage: "complete",
                  synchronizedAt: 0,
                },
              });
            throw error;
          }
        }
        return false;
      },
    }),
  );
  return () => {
    unbindMastery();
    unbindBooks();
    unbindHighlights();
    removeLookupRefresh();
    removers.forEach((remove) => remove());
  };
}
function classified(error: unknown): { status: "conflict" | "restricted" } {
  if (
    error instanceof ApiError &&
    [400, 403, 404, 409, 410, 422].includes(error.status)
  )
    return { status: error.status === 403 ? "restricted" : "conflict" };
  throw error;
}
