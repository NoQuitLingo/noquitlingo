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
  type SetLexicalMasteryRequest,
  parseHighlightStateResponse,
  lexicalMasteryIdentity,
  matchesLexicalMasteryReceipt,
  publishApiMutation,
} from "@lumoralingo/api";
import {
  DEFAULT_LEARNING_LANGUAGE,
  enabledLanguages,
  isLearningLanguage,
  type LearningLanguage,
  type LexicalIdentity,
} from "@lumoralingo/language-core";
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
export function masteryKey({
  learningLanguage,
  itemType,
  canonicalText,
}: LexicalIdentity) {
  return `mastery:${learningLanguage}:${localInputDigest([learningLanguage, itemType, canonicalText])}`;
}

/** Read only the explicit overrides needed by a retained Review window. */
export async function readMasteredTerms(
  context: LocalReadContext,
  keys: readonly string[],
) {
  const rows = await readRecords(context, "vocabulary", [...new Set(keys)]);
  const mastered = new Set<string>();
  for (const row of rows) {
    const value = row.value as unknown as LexicalMasteryResponse;
    if (
      value.mastered &&
      isLearningLanguage(value.learning_language) &&
      row.id ===
        masteryKey({
          learningLanguage: value.learning_language,
          itemType: value.item_type,
          canonicalText: value.canonical_text,
        })
    )
      mastered.add(row.id);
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
      representation: 3,
      platforms: ["mobile", "desktop", "browser"],
    },
    {
      id: "wordbooks",
      policy: "synced-records",
      owner: "wordbooks",
      representation: 2,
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
  learning_language: LearningLanguage;
  book_id: number;
  book_lifetime_id: string;
  revision: string;
  next_offset: number | null;
}
const bookKey = (language: LearningLanguage, id: number) =>
  `book:${language}:${id}`;
const bookPageKey = (book: WordbookSummary) =>
  `${book.learning_language}:${book.id}:${book.lifetime_id}`;
const editId = (language: LearningLanguage) => `vocabulary:edits:${language}`;
const editMarker = (language: LearningLanguage, id: string) => ({
  id: editId(language),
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
  return projectedRecord(
    "wordbooks",
    bookKey(value.item.learning_language, value.item.id),
    value,
    {
      parent: `books:${value.item.learning_language}`,
      search: value.item.name,
      revision: localInputDigest(value),
    },
  );
}
function validLifetime(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)
  );
}
function projectBook(
  value: WordbookSummary,
  language: LearningLanguage,
): WordbookSummary {
  if (
    !isLearningLanguage(language) ||
    value.learning_language !== language ||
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
    learning_language: language,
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
export function wordbooksLocalResource(
  language: LearningLanguage = DEFAULT_LEARNING_LANGUAGE,
): LocalResource<{
  learning_language: LearningLanguage;
  items: WordbookSummary[];
}> {
  if (!isLearningLanguage(language)) throw new LocalDataError("invalid-data");
  const booksId = `vocabulary:wordbooks:${language}`,
    editsId = editId(language);
  return {
    id: booksId,
    feature: "vocabulary",
    collections: ["wordbooks"],
    checkpoints: [booksId],
    shouldReread: (change) =>
      change.records === undefined ||
      Boolean(change.checkpoints?.includes(booksId)) ||
      change.records.some(
        (row) =>
          row.collection === "wordbooks" &&
          row.id.startsWith(`book:${language}:`),
      ),
    async read(context) {
      const rows = await all(context, "wordbooks", `books:${language}`),
        checkpoint = await context.checkpoint(booksId);
      return {
        data:
          rows.length || checkpoint
            ? {
                learning_language: language,
                items: rows
                  .map((row) => row.value as unknown as Book)
                  .filter((row) => !row.deleted)
                  .map((row) => projectBook(row.item, language)),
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
        `/api/settings/wordbooks?learning_language=${language}`,
        { signal: context.signal },
      );
      // Only an explicit complete list can retire saved membership. A missing
      // optional schema field is not evidence that every wordbook was deleted.
      const remoteItems = response?.items;
      if (
        response?.learning_language !== language ||
        !Array.isArray(remoteItems)
      )
        throw new LocalDataError("invalid-data");
      const items = remoteItems.map((item) => projectBook(item, language)),
        ids = new Set(items.map((item) => item.id));
      if (ids.size !== items.length) throw new LocalDataError("invalid-data");
      const previous = await all(context, "wordbooks", `books:${language}`);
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
    `wordbook:active:${bookPageKey(book)}`,
  );
  if (
    !marker?.snapshot ||
    marker.coverage !== "complete" ||
    !marker.snapshot.startsWith(`wordbook:${bookPageKey(book)}:`)
  )
    return;
  const pages = await all(context, "wordbooks", marker.snapshot);
  const cursor = marker.cursor as { pages: number; revision: string };
  if (
    pages.length !== cursor?.pages ||
    pages.some((page) => page.revision !== cursor.revision)
  )
    return;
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
  language: LearningLanguage,
  checkpoints?: string[],
): Promise<HighlightEntries | undefined> {
  const list = await wordbooksLocalResource(language).read(context);
  if (!list.data || !list.complete) return;
  const words = new Set<string>(),
    phrases = new Set<string>();
  for (const book of list.data.items) {
    if (!book.is_active) continue;
    // Register before awaiting the read: publication during restoration must
    // schedule a fresh pass, including the first complete empty entry set.
    checkpoints?.push(`wordbook:active:${bookPageKey(book)}`);
    const saved = await savedBookEntries(context, book);
    if (!saved) return;
    saved.words.forEach((word) => words.add(word));
    saved.phrases.forEach((phrase) => phrases.add(phrase));
  }
  return { words: [...words].sort(), phrases: [...phrases].sort() };
}
async function prepareBook(context: LocalReadContext, book: WordbookSummary) {
  const key = `wordbook:pending:${bookPageKey(book)}`,
    pending = await context.checkpoint(key);
  const cursor = pending?.cursor as
    { offset: number; revision: string } | undefined;
  const offset = pending?.coverage === "partial" ? (cursor?.offset ?? 0) : 0;
  const expected = offset ? cursor?.revision : undefined;
  if (
    offset &&
    (!expected ||
      offset % 200 ||
      !pending?.snapshot?.startsWith(`wordbook:${bookPageKey(book)}:`))
  )
    throw new LocalDataError("invalid-data");
  const ifRecord = {
    collection: "wordbooks" as const,
    id: bookKey(book.learning_language, book.id),
    revision: localInputDigest({ item: book, deleted: false }),
  };
  const edits = editId(book.learning_language);
  const fence = {
    id: edits,
    snapshot: (await context.checkpoint(edits))?.snapshot ?? null,
  };
  const response = await apiGet<EntryPage>(
    `/api/settings/wordbooks/${book.id}/entries?learning_language=${book.learning_language}&book_lifetime_id=${encodeURIComponent(book.lifetime_id)}&offset=${offset}&limit=200${expected ? `&revision=${encodeURIComponent(expected)}` : ""}`,
    { signal: context.signal },
  );
  if (
    response.learning_language !== book.learning_language ||
    response.book_id !== book.id ||
    response.book_lifetime_id !== book.lifetime_id ||
    typeof response.revision !== "string" ||
    !response.revision ||
    !Array.isArray(response.words) ||
    !Array.isArray(response.phrases) ||
    response.words.length + response.phrases.length > 200 ||
    [...response.words, ...response.phrases].some(
      (word) => typeof word !== "string" || !word,
    ) ||
    (offset > 0 && !response.words.length && !response.phrases.length) ||
    (response.next_offset !== null &&
      (response.next_offset !== offset + 200 ||
        response.words.length + response.phrases.length !== 200)) ||
    (expected && expected !== response.revision)
  )
    throw new LocalDataError("invalid-data");
  const snapshot = offset
    ? pending!.snapshot!
    : `wordbook:${bookPageKey(book)}:${newReadingProgressWriteId()}`;
  await context.commit({
    origin: "remote",
    ifRecord,
    ifCheckpoint: [fence, { id: key, snapshot: pending?.snapshot ?? null }],
    upserts: [
      projectedRecord(
        "wordbooks",
        `${snapshot}:${offset}`,
        { words: response.words, phrases: response.phrases },
        { parent: snapshot, revision: response.revision },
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
    `wordbook:active:${bookPageKey(book)}`,
  );
  await context.commit({
    origin: "remote",
    ifRecord,
    ifCheckpoint: [fence, { id: key, snapshot }],
    checkpoint: {
      id: `wordbook:active:${bookPageKey(book)}`,
      recipe: 1,
      cursor: { revision: response.revision, pages: offset / 200 + 1 },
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
      if (id.startsWith("wordbooks:entries:cursor:")) return false;
      const pending = /^wordbook:pending:[^:]+:[1-9]\d*:([^:]+)$/.exec(id);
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
        const page = /^wordbook:[^:]+:[1-9]\d*:([^:]+):.+:\d+$/.exec(id);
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

export function highlightsLocalResource(
  language: LearningLanguage | null = DEFAULT_LEARNING_LANGUAGE,
): LocalResource<HighlightStateResponse> {
  const highlightsId = `vocabulary:highlights:v3:${language}`,
    booksId = `vocabulary:wordbooks:${language}`,
    parent = `mastery:${language}`;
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
          (row.collection === "vocabulary" &&
            row.id.startsWith(`mastery:${language}:`)) ||
          (row.collection === "wordbooks" &&
            row.id.startsWith(`book:${language}:`)),
      ),
    async read(context) {
      if (!isLearningLanguage(language)) return { complete: false };
      const marker = await context.checkpoint(highlightsId);
      const overrides = await all(context, "vocabulary", parent);
      if (!marker?.snapshot && !overrides.length) return { complete: false };
      const groups = {
        wordbook: { words: [] as string[], phrases: [] as string[] },
        unfamiliar: { words: [] as string[], phrases: [] as string[] },
        mastered: { words: [] as string[], phrases: [] as string[] },
      };
      if (marker?.snapshot) {
        const pages = await all(context, "vocabulary", marker.snapshot);
        if (
          marker.recipe !== 3 ||
          marker.coverage !== "complete" ||
          !marker.snapshot.startsWith(`highlights:${language}:`) ||
          pages.length !== (marker.cursor as { pages: number })?.pages
        )
          throw new LocalDataError("invalid-data");
        for (const row of pages) {
          const value = row.value as unknown as {
            group: keyof typeof groups;
            entries: HighlightEntries;
          };
          groups[value.group].words.push(...value.entries.words);
          groups[value.group].phrases.push(...value.entries.phrases);
        }
      }
      // Apply every override to one set per touched field, rather than copying
      // the entire mastered vocabulary for every pending/local mastery row.
      const mastery = new Map<"words" | "phrases", Set<string>>();
      for (const row of overrides) {
        const value = row.value as unknown as LexicalMasteryResponse;
        if (
          value.learning_language !== language ||
          (value.item_type !== "word" && value.item_type !== "phrase") ||
          typeof value.mastered !== "boolean"
        )
          throw new LocalDataError("invalid-data");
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
      const wordbook = await activeEntries(context, language, checkpoints);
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
          schema_version: 3,
          learning_language: language,
          revision: `v3:sha256:${localInputDigest([3, language, groups])}`,
          generated_at: new Date(marker?.synchronizedAt ?? 0).toISOString(),
          ...groups,
        },
        complete: !!marker?.snapshot,
      };
    },
    async synchronize(context) {
      if (!isLearningLanguage(language)) return;
      const editsId = editId(language);
      const previous = await context.checkpoint(highlightsId);
      const fence = [
        { id: highlightsId, snapshot: previous?.snapshot ?? null },
        {
          id: editsId,
          snapshot: (await context.checkpoint(editsId))?.snapshot ?? null,
        },
      ];
      // Only delivery-complete overrides at request start may reconcile. An ACK
      // received during this fetch is not proof of inclusion in its snapshot.
      const overrides = (await all(context, "vocabulary", parent)).filter(
        (row) => !row.pendingOperation,
      );
      const response = await highlightStateApi.fetchRemote(
        language,
        context.signal,
      );
      const value = parseHighlightStateResponse(response.snapshot, language),
        snapshot = `highlights:${language}:${newReadingProgressWriteId()}`;
      let pages = 0;
      for (const group of ["wordbook", "unfamiliar", "mastered"] as const) {
        for (const field of ["words", "phrases"] as const) {
          const entries = value[group][field];
          for (let offset = 0; offset < entries.length; offset += 100) {
            pages++;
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
      }
      // These are explicit server mastery sets, not a due-queue authority. A
      // pending mastery intent is protected by the repository transaction.
      const mastered = {
        word: new Set(value.mastered.words),
        phrase: new Set(value.mastered.phrases),
      };
      await commitRows(
        context,
        overrides.map((row) => {
          const saved = row.value as unknown as LexicalMasteryResponse;
          if (saved.learning_language !== language)
            throw new LocalDataError("invalid-data");
          return projectedRecord(
            "vocabulary",
            row.id,
            {
              ...saved,
              mastered: mastered[saved.item_type].has(saved.canonical_text),
            },
            { parent },
          );
        }),
        fence,
      );
      await context.commit({
        origin: "remote",
        ifCheckpoint: fence,
        checkpoint: {
          id: highlightsId,
          recipe: 3,
          cursor: { revision: value.revision, pages },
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
    const identity = lexicalMasteryIdentity(input);
    if (!identity) return Promise.reject(new LocalDataError("invalid-data"));
    const {
      learningLanguage: language,
      itemType: item_type,
      canonicalText: canonical_text,
    } = identity;
    const id = masteryKey(identity);
    const operationId = input.operation_id ?? newReadingProgressWriteId();
    // Capture original display text and locator before waiting on earlier edits.
    const payload = {
      text: input.text,
      learning_language: language,
      item_type,
      mastered: input.mastered,
      ...(input.reading_target
        ? { reading_target: { ...input.reading_target } }
        : {}),
    };
    return serialized(id, async (context) => {
      const value: LexicalMasteryResponse = {
        operation_id: operationId,
        learning_language: language,
        canonical_text,
        item_type,
        mastered: payload.mastered,
      };
      await context.commit({
        origin: "local",
        checkpoint: editMarker(language, operationId),
        upserts: [
          projectedRecord("vocabulary", id, value, {
            parent: `mastery:${language}`,
          }),
        ],
        operation: {
          id: operationId,
          command: "vocabulary.mastery",
          collection: "vocabulary",
          entityId: id,
          payload,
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
        const payload =
          operation.payload as unknown as SetLexicalMasteryRequest;
        const identity = lexicalMasteryIdentity(payload);
        if (
          !identity ||
          "operation_id" in payload ||
          operation.collection !== "vocabulary" ||
          masteryKey(identity) !== operation.entityId
        )
          return { status: "conflict" };
        const language = identity.learningLanguage;
        const current = authService.captureRuntimeGuard();
        const result = await apiPut<LexicalMasteryResponse>(
          "/api/vocabulary/mastery",
          { ...(operation.payload as object), operation_id: operation.id },
          { signal: context.signal, mutationNotification: "none" },
        );
        if (
          !matchesLexicalMasteryReceipt(
            result,
            operation.id,
            identity,
            payload.mastered,
          )
        )
          throw new LocalDataError("invalid-data");
        if (!current() || context.signal.aborted)
          throw new LocalDataError("retired");
        publishApiMutation(context.scope, "PUT", "/api/vocabulary/mastery");
        return {
          status: "acknowledged",
          checkpoint: editMarker(language, `${operation.id}:ack`),
          records: [
            projectedRecord("vocabulary", operation.entityId, result, {
              parent: `mastery:${language}`,
            }),
          ],
        };
      } catch (error) {
        return classified(error);
      }
    },
  });
  const editBook = (
    language: LearningLanguage,
    bookId: number,
    lifetimeId: string,
    action: "active" | "delete",
    active = false,
  ) =>
    serialized(bookKey(language, bookId), async (context) => {
      const saved = await readRecord(
        context,
        "wordbooks",
        bookKey(language, bookId),
      );
      const old = saved?.value as unknown as Book | undefined;
      if (!old || old.deleted) throw new LocalDataError("missing");
      if (
        old.item.learning_language !== language ||
        !validLifetime(lifetimeId) ||
        old.item.lifetime_id !== lifetimeId
      )
        throw new LocalDataError("invalid-data");
      // Only the resulting active set needs material to recompute highlights.
      // Turning off or deleting a book must not require its removed entries.
      for (const book of (await wordbooksLocalResource(language).read(context))
        .data?.items ?? []) {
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
        checkpoint: editMarker(language, operationId),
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
          entityId: bookKey(language, bookId),
          payload: {
            learning_language: language,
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
          learning_language: LearningLanguage;
          book_id: number;
          book_lifetime_id: string;
          action: string;
          is_active: boolean;
        };
        const language = payload?.learning_language;
        // Never bind an older queued command to a replacement row's identity.
        if (
          !isLearningLanguage(language) ||
          "operation_id" in payload ||
          operation.collection !== "wordbooks" ||
          !Number.isSafeInteger(payload.book_id) ||
          payload.book_id < 1 ||
          typeof payload.is_active !== "boolean" ||
          !validLifetime(payload.book_lifetime_id) ||
          operation.entityId !== bookKey(language, payload.book_id) ||
          !["active", "delete"].includes(payload.action)
        )
          return { status: "conflict" };
        const current = authService.captureRuntimeGuard();
        const result = await apiPost<{
          operation_id: string;
          learning_language: LearningLanguage;
          book_id: number;
          book_lifetime_id: string;
          item?: WordbookSummary | null;
          deleted: boolean;
        }>(
          "/api/settings/wordbooks/local-command",
          { ...(operation.payload as object), operation_id: operation.id },
          { signal: context.signal, mutationNotification: "none" },
        );
        if (
          result.operation_id !== operation.id ||
          result.learning_language !== language ||
          result.book_id !== payload.book_id ||
          result.book_lifetime_id !== payload.book_lifetime_id ||
          result.deleted !== (payload.action === "delete")
        )
          throw new LocalDataError("invalid-data");
        if (result.deleted) {
          if (result.item != null) throw new LocalDataError("invalid-data");
        } else {
          if (!result.item) throw new LocalDataError("invalid-data");
          const item = projectBook(result.item, language);
          if (
            item.id !== payload.book_id ||
            item.lifetime_id !== payload.book_lifetime_id ||
            item.is_active !== payload.is_active
          )
            throw new LocalDataError("invalid-data");
        }
        if (!current() || context.signal.aborted)
          throw new LocalDataError("retired");
        publishApiMutation(
          context.scope,
          "POST",
          "/api/settings/wordbooks/local-command",
        );
        // The optimistic projection is already committed. A late receipt must
        // retire only its command, not overwrite a newer lifetime or intent.
        return {
          status: "acknowledged",
          checkpoint: editMarker(language, `${operation.id}:ack`),
        };
      } catch (error) {
        return classified(error);
      }
    },
  });
  const unbindBooks = bindLocalWordbooks({
    list: (language) =>
      readLocalResource(runtime, wordbooksLocalResource(language)),
    async ingest(item) {
      const epoch = runtime.getAdmission()?.epoch;
      const context = await runtime.context();
      if (epoch !== runtime.getAdmission()?.epoch)
        throw new LocalDataError("retired");
      await context.commit({
        origin: "remote",
        checkpoint: editMarker(
          item.learning_language,
          newReadingProgressWriteId(),
        ),
        upserts: [
          bookRecord({
            item: projectBook(item, item.learning_language),
            deleted: false,
          }),
        ],
      });
      runtime.requestRefresh();
    },
    active: async (id, lifetimeId, active, language) => ({
      item: await editBook(language, id, lifetimeId, "active", active),
    }),
    remove: async (id, lifetimeId, language) => {
      await editBook(language, id, lifetimeId, "delete");
      return { status: "saved", book_id: id };
    },
    async entries(language) {
      const context = await runtime.context();
      const entries =
        (await activeEntries(context, language)) ??
        (await readLocalResource(runtime, highlightsLocalResource(language)))
          .wordbook;
      return {
        notModified: false,
        etag: null,
        snapshot: {
          ...entries,
          learning_language: language,
          total: entries.words.length + entries.phrases.length,
        },
      };
    },
  });
  const unbindHighlights = bindLocalHighlights(async (language) => ({
    notModified: false,
    etag: null,
    snapshot: await readLocalResource(
      runtime,
      highlightsLocalResource(language),
    ),
  }));
  const highlights = enabledLanguages.map((language) =>
    highlightsLocalResource(language),
  );
  // Online lookup logs bypass local learning commands. Refresh the shared
  // snapshot on acknowledgement, even if the dictionary has already closed.
  const removeLookupRefresh = subscribeApiMutations((event) => {
    if (
      event.scope === runtime.getAdmission()?.scope &&
      event.method === "POST" &&
      (event.path === "/api/vocabulary/log" ||
        event.path === "/api/learning/local/evidence")
    )
      for (const resource of highlights)
        runtime.requestResourceRefresh(resource);
  });
  const resources: LocalResource<unknown>[] = [
    ...enabledLanguages.map((language) => wordbooksLocalResource(language)),
    ...highlights,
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
  for (const language of enabledLanguages)
    removers.push(
      runtime.registerRecipe({
        id: `wordbooks:entries:${language}`,
        feature: "vocabulary",
        kind: "metadata",
        async run(context) {
          const books =
            (await wordbooksLocalResource(language).read(context)).data
              ?.items ?? [];
          const cursorId = `wordbooks:entries:cursor:${language}`;
          const previous = await context.checkpoint(cursorId);
          const start =
            books.findIndex((book) => book.id === previous?.cursor) + 1;
          const candidates = [...books.slice(start), ...books.slice(0, start)];
          for (const book of candidates) {
            const active = await context.checkpoint(
              `wordbook:active:${bookPageKey(book)}`,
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
                    id: `wordbook:pending:${bookPageKey(book)}`,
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
