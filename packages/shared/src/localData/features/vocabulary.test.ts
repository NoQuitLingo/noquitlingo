import { afterEach, describe, expect, it, vi } from "vitest";
import {
  apiGet,
  apiPost,
  apiPut,
  authService,
  highlightStateApi,
  lexicalMasteryApi,
  publishApiMutation,
  userSettingsApi,
} from "@noquitlingo/api";
import { createLocalSqliteFixture } from "../testing/sqliteFixture";
import { LocalDataRuntime } from "../runtime";
import { createCacheScope } from "../../clientCache/identity";
import { canonicalizeLexicalText } from "../../utils/lexicalIdentity";
import { projectedRecord } from "../records";
import type { LocalBatch, LocalChange, LocalCommand } from "../contracts";
import { localBatchChanges } from "../changes";
import {
  canChangeHighlightSnapshot,
  highlightsLocalResource,
  registerVocabulary,
  wordbooksLocalResource,
} from "./vocabulary";

vi.mock("@noquitlingo/api", async (original) => ({
  ...(await original<typeof import("@noquitlingo/api")>()),
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPut: vi.fn(),
}));
const dispose: Array<() => void> = [];
afterEach(() => {
  dispose
    .splice(0)
    .reverse()
    .forEach((fn) => fn());
  vi.restoreAllMocks();
  vi.mocked(apiGet).mockReset();
  vi.mocked(apiPost).mockReset();
  vi.mocked(apiPut).mockReset();
});
async function fixture() {
  const { storage, close } = await createLocalSqliteFixture();
  dispose.push(close);
  const runtime = new LocalDataRuntime(async () => storage);
  runtime.setAvailable(false);
  dispose.push(() => runtime.dispose());
  runtime.setScope(createCacheScope("https://vocabulary.test", "a"));
  await runtime.context();
  vi.spyOn(authService, "captureLocalAdmissionGuard").mockReturnValue(
    () => true,
  );
  const commands = new Map<string, LocalCommand>();
  const register = runtime.registerCommand.bind(runtime);
  vi.spyOn(runtime, "registerCommand").mockImplementation((command) => {
    commands.set(command.id, command);
    return register(command);
  });
  dispose.push(registerVocabulary(runtime));
  return { runtime, storage, commands };
}
const lifetime = "11111111-1111-4111-8111-111111111111";
const snapshot = () => ({
  schema_version: 3 as const,
  learning_language: "en" as const,
  revision: `v3:sha256:${"1".repeat(64)}`,
  generated_at: "2026-10-04T00:00:00Z",
  wordbook: { words: ["word"], phrases: [] },
  unfamiliar: { words: ["word"], phrases: [] },
  mastered: { words: [], phrases: [] },
});

describe("local vocabulary", () => {
  it("refreshes a warm highlight snapshot after this account's online lookup", async () => {
    const { runtime } = await fixture();
    const resource = highlightsLocalResource();
    const remote = vi
      .spyOn(highlightStateApi, "fetchRemote")
      .mockResolvedValue({
        notModified: false,
        etag: null,
        snapshot: snapshot(),
      });
    vi.mocked(apiGet).mockResolvedValue({ learning_language: "en", items: [] });
    runtime.setAvailable(true);
    await runtime.synchronize(resource);
    const readWords = async () =>
      (await resource.read(await runtime.context())).data?.unfamiliar.words;

    remote.mockResolvedValue({
      notModified: false,
      etag: null,
      snapshot: {
        ...snapshot(),
        revision: `v3:sha256:${"2".repeat(64)}`,
        unfamiliar: { words: ["word", "resilient"], phrases: [] },
      },
    });
    publishApiMutation(
      createCacheScope("https://vocabulary.test", "other"),
      "POST",
      "/api/vocabulary/log",
    );
    await runtime.synchronize(resource);
    expect(await readWords()).toEqual(["word"]);

    publishApiMutation(
      runtime.getAdmission()!.scope,
      "POST",
      "/api/vocabulary/log",
    );
    await vi.waitFor(async () => {
      expect(await readWords()).toEqual(["word", "resilient"]);
    }, 2_000);
  });

  it("binds queued edits and receipts to their lifetime without applying late projections", async () => {
    const { runtime, storage, commands } = await fixture();
    const book = {
      id: 1,
      learning_language: "en",
      lifetime_id: lifetime,
      name: "Original",
      is_active: false,
      word_count: 0,
      phrase_count: 0,
      entry_count: 0,
      created_at: "2026-10-04T00:00:00Z",
      updated_at: "2026-10-04T00:00:00Z",
    };
    const resource = wordbooksLocalResource(),
      context = await runtime.context();
    vi.mocked(apiGet).mockResolvedValueOnce({
      learning_language: "en",
      items: [book],
    });
    await resource.synchronize(context);
    await expect(
      userSettingsApi.deleteWordbook(1, "22222222-2222-4222-8222-222222222222"),
    ).rejects.toThrow("invalid-data");
    await userSettingsApi.deleteWordbook(1, lifetime);
    const [operation] = await storage.operations(
      runtime.getAdmission()!.scope,
      10,
    );
    expect(operation.payload).toMatchObject({ book_lifetime_id: lifetime });
    const execute = commands.get("wordbooks.edit")!.execute;
    const unbound = { ...operation, payload: { book_id: 1, action: "delete" } };
    expect(await execute(unbound, context)).toEqual({ status: "conflict" });
    expect(apiPost).not.toHaveBeenCalled();
    const receipt = {
      operation_id: operation.id,
      learning_language: "en",
      book_id: 1,
      book_lifetime_id: lifetime,
      deleted: true,
      item: null,
    };
    vi.mocked(apiPost).mockResolvedValueOnce({
      ...receipt,
      book_lifetime_id: "22222222-2222-4222-8222-222222222222",
    });
    await expect(execute(operation, context)).rejects.toThrow("invalid-data");
    vi.mocked(apiPost).mockResolvedValueOnce(receipt);
    expect(await execute(operation, context)).toEqual({
      status: "acknowledged",
      checkpoint: expect.objectContaining({ snapshot: `${operation.id}:ack` }),
    });
  });
  it("does not turn an omitted wordbook list into deletion of saved books", async () => {
    const { runtime } = await fixture();
    const book = {
      id: 1,
      learning_language: "en",
      lifetime_id: lifetime,
      name: "Saved",
      is_active: true,
      word_count: 1,
      phrase_count: 0,
      entry_count: 1,
      created_at: "2026-10-04T00:00:00Z",
      updated_at: "2026-10-04T00:00:00Z",
    };
    const resource = wordbooksLocalResource(),
      context = await runtime.context();
    vi.mocked(apiGet).mockResolvedValueOnce({
      learning_language: "en",
      items: [book],
    });
    await resource.synchronize(context);
    vi.mocked(apiGet).mockResolvedValueOnce({});
    await expect(resource.synchronize(context)).rejects.toThrow("invalid-data");
    expect((await resource.read(context)).data?.items).toEqual([book]);
  });
  it.each(["deactivate", "delete"])(
    "can %s a saved book without acquiring its removed entries",
    async (action) => {
      const { runtime, storage } = await fixture();
      const book = {
        id: 1,
        learning_language: "en",
        lifetime_id: lifetime,
        name: "Imported",
        is_active: true,
        word_count: 1,
        phrase_count: 0,
        entry_count: 1,
        created_at: "2026-10-04T00:00:00Z",
        updated_at: "2026-10-04T00:00:00Z",
      };
      const resource = wordbooksLocalResource();
      const context = await runtime.context();
      vi.mocked(apiGet).mockResolvedValueOnce({
        learning_language: "en",
        items: [book],
      });
      await resource.synchronize(context);
      vi.spyOn(highlightStateApi, "fetchRemote").mockResolvedValue({
        notModified: false,
        etag: null,
        snapshot: snapshot(),
      });
      await highlightsLocalResource().synchronize(context);

      if (action === "delete")
        await userSettingsApi.deleteWordbook(book.id, book.lifetime_id);
      else
        await userSettingsApi.setWordbookActive(
          book.id,
          book.lifetime_id,
          false,
        );

      expect((await resource.read(context)).data?.items).toEqual(
        action === "delete" ? [] : [{ ...book, is_active: false }],
      );
      expect(
        (await highlightsLocalResource().read(context)).data?.wordbook,
      ).toEqual({
        words: [],
        phrases: [],
      });
      expect(
        await storage.operations(runtime.getAdmission()!.scope, 10),
      ).toMatchObject([
        {
          command: "wordbooks.edit",
          payload: {
            book_id: 1,
            action: action === "delete" ? "delete" : "active",
            is_active: false,
          },
        },
      ]);
      expect(apiGet).toHaveBeenCalledTimes(1);
    },
  );
  it.each(["activate", "remaining-active"])(
    "still requires entries for the next active set (%s)",
    async (action) => {
      const { runtime, storage } = await fixture();
      const book = {
        id: 1,
        learning_language: "en",
        lifetime_id: lifetime,
        name: "Saved",
        is_active: action === "remaining-active",
        word_count: 1,
        phrase_count: 0,
        entry_count: 1,
        created_at: "2026-10-04T00:00:00Z",
        updated_at: "2026-10-04T00:00:00Z",
      };
      const books =
        action === "remaining-active" ? [book, { ...book, id: 2 }] : [book];
      const resource = wordbooksLocalResource();
      const context = await runtime.context();
      vi.mocked(apiGet).mockResolvedValueOnce({
        learning_language: "en",
        items: books,
      });
      await resource.synchronize(context);
      await expect(
        userSettingsApi.setWordbookActive(
          book.id,
          book.lifetime_id,
          action === "activate",
        ),
      ).rejects.toThrow("missing");
      expect((await resource.read(context)).data?.items).toEqual(books);
      expect(
        await storage.operations(runtime.getAdmission()!.scope, 10),
      ).toEqual([]);
    },
  );
  it("keeps an offline mastery override after restoration and excludes it from unfamiliar highlights", async () => {
    const { runtime } = await fixture();
    vi.spyOn(highlightStateApi, "fetchRemote").mockResolvedValue({
      notModified: false,
      etag: null,
      snapshot: snapshot(),
    });
    const resource = highlightsLocalResource(),
      context = await runtime.context();
    await resource.synchronize(context);
    await lexicalMasteryApi.set({
      learning_language: "en",
      item_type: "word",
      text: "WORD",
      mastered: true,
    });
    const read = await resource.read(context);
    expect(read.data?.mastered.words).toContain("word");
    expect(read.data?.unfamiliar.words).not.toContain("word");
    runtime.setScope(createCacheScope("https://vocabulary.test", "b"));
    expect((await resource.read(await runtime.context())).data).toBeUndefined();
    runtime.setScope(createCacheScope("https://vocabulary.test", "a"));
    expect(
      (await resource.read(await runtime.context())).data?.mastered.words,
    ).toContain("word");
  });
  it("freezes display text and locator while acknowledging only the same language, type, operation and action", async () => {
    const { runtime, storage, commands } = await fixture();
    const context = await runtime.context();
    const locator = {
      source_id: "epub:book:1",
      content_revision: "rev-a",
      sentence_index: 0,
      sentence_text: "Look Up!",
    };
    const saving = lexicalMasteryApi.set({
      learning_language: "en",
      item_type: "phrase",
      text: "Look  Up",
      mastered: false,
      reading_target: locator,
    });
    locator.content_revision = "rev-b";
    const saved = await saving;
    const [operation] = await storage.operations(context.scope, 10);
    expect(operation.payload).toMatchObject({
      learning_language: "en",
      item_type: "phrase",
      text: "Look  Up",
      reading_target: { content_revision: "rev-a" },
    });
    expect(saved).toMatchObject({
      canonical_text: "look up",
      operation_id: operation.id,
    });
    const execute = commands.get("vocabulary.mastery")!.execute;
    for (const difference of [
      { learning_language: "es" },
      { item_type: "word" },
      { operation_id: "different" },
      { mastered: true },
    ]) {
      vi.mocked(apiPut).mockResolvedValueOnce({ ...saved, ...difference });
      await expect(execute(operation, context)).rejects.toThrow("invalid-data");
    }
    expect(await storage.operations(context.scope, 10)).toEqual([operation]);
    await expect(
      execute(
        { ...operation, payload: { text: "look up", mastered: false } },
        context,
      ),
    ).resolves.toEqual({ status: "conflict" });
    expect(apiPut).toHaveBeenCalledTimes(4);
    expect(
      (await highlightsLocalResource(null).read(context)).data,
    ).toBeUndefined();
  });
  it("applies bulk mastery overrides without rebuilding the whole mastered set per item", async () => {
    const { runtime } = await fixture();
    const words = Array.from({ length: 500 }, (_, i) => `known-${i}`);
    const incoming = Array.from({ length: 100 }, (_, i) => `new-${i}`);
    vi.spyOn(highlightStateApi, "fetchRemote").mockResolvedValue({
      notModified: false,
      etag: null,
      snapshot: {
        ...snapshot(),
        wordbook: { words: [], phrases: [] },
        unfamiliar: {
          words: [...words, ...incoming],
          phrases: ["known phrase", "unknown phrase"],
        },
        mastered: { words, phrases: ["known phrase", "known phrase"] },
      },
    });
    const resource = highlightsLocalResource(),
      context = await runtime.context();
    await resource.synchronize(context);
    await context.commit({
      origin: "remote",
      upserts: Array.from({ length: 100 }, (_, i) =>
        projectedRecord(
          "vocabulary",
          `mastery:${String(i).padStart(3, "0")}`,
          {
            learning_language: "en",
            canonical_text: i < 50 ? words[i] : incoming[i],
            item_type: "word",
            mastered: i >= 50,
          },
          { parent: "mastery:en" },
        ),
      ),
    });
    const OriginalSet = globalThis.Set;
    let largeCopies = 0;
    class ObservedSet<T> extends OriginalSet<T> {
      constructor(values?: Iterable<T> | null) {
        super(values);
        if (
          Array.isArray(values) &&
          values.length >= 400 &&
          values.some(
            (value) => typeof value === "string" && value.startsWith("known-"),
          )
        )
          largeCopies++;
      }
    }
    let read: Awaited<ReturnType<typeof resource.read>>;
    globalThis.Set = ObservedSet;
    try {
      read = await resource.read(context);
    } finally {
      globalThis.Set = OriginalSet;
    }
    expect(largeCopies).toBe(1);
    expect(read.data?.mastered.words).toEqual([
      ...words.slice(50),
      ...incoming.slice(50),
    ]);
    expect(read.data?.unfamiliar.words).toEqual([
      ...words.slice(0, 50),
      ...incoming.slice(0, 50),
    ]);
    expect(read.data?.mastered.phrases).toEqual([
      "known phrase",
      "known phrase",
    ]);
    expect(read.data?.unfamiliar.phrases).toEqual(["unknown phrase"]);
  });
  it("rejects a pre-edit snapshot even when the new edit has already been acknowledged", async () => {
    const { runtime, storage } = await fixture();
    let release!: (value: unknown) => void;
    vi.spyOn(highlightStateApi, "fetchRemote").mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }) as never,
    );
    const resource = highlightsLocalResource(),
      context = await runtime.context();
    const refreshing = resource.synchronize(context);
    await vi.waitFor(() => expect(release).toBeDefined());
    await lexicalMasteryApi.set({
      learning_language: "en",
      item_type: "word",
      text: "word",
      mastered: true,
    });
    const [pending] = await storage.operations(context.scope, 1);
    vi.mocked(apiPut).mockResolvedValue({
      learning_language: "en",
      operation_id: pending.id,
      canonical_text: "word",
      item_type: "word",
      mastered: true,
    });
    runtime.setAvailable(true);
    await runtime.flush();
    runtime.setAvailable(false);
    expect(await storage.operations(runtime.getAdmission()!.scope, 20)).toEqual(
      [],
    );
    release({ notModified: false, etag: null, snapshot: snapshot() });
    await expect(refreshing).rejects.toThrow("conflict");
    expect((await resource.read(context)).data?.mastered.words).toContain(
      "word",
    );
  });
  it.each([
    [" Straße ", "strasse"],
    ["ΟΣ", "οσ"],
    ["‘ＳＴＵＤＹ’\u0085ＴＩＭＥ", "'study' time"],
    ["\ufeffword", "\ufeffword"],
  ])("uses server lexical identity for %s", (input, expected) => {
    expect(canonicalizeLexicalText(input)).toBe(expected);
  });
});

describe("imperative highlight commit relevance", () => {
  const highlightPage = projectedRecord(
    "vocabulary",
    "highlights:en:process:7:mastered:words:0",
    {},
  );
  const bookPage = projectedRecord(
    "wordbooks",
    `wordbook:en:1:${lifetime}:process:7:0`,
    {},
  );
  const change = (batch: Omit<LocalBatch, "origin">): LocalChange => ({
    kind: "commit",
    scope: "account-a",
    generation: 1,
    collections: [
      ...new Set(
        [...(batch.upserts ?? []), ...(batch.removals ?? [])].map(
          (row) => row.collection,
        ),
      ),
    ],
    ...localBatchChanges({ origin: "remote", ...batch }),
  });
  const checkpoint = (id: string) => ({
    id,
    recipe: 1,
    cursor: null,
    snapshot: null,
    coverage: "complete" as const,
    synchronizedAt: 0,
  });

  it.each<[string, LocalChange, boolean]>([
    [
      "highlight publication",
      change({ checkpoint: checkpoint("vocabulary:highlights:v3:en") }),
      true,
    ],
    [
      "book list publication",
      change({ checkpoint: checkpoint("vocabulary:wordbooks:en") }),
      true,
    ],
    [
      "unlearned active-book publication",
      change({ checkpoint: checkpoint(`wordbook:active:en:2:${lifetime}`) }),
      true,
    ],
    [
      "publication with private and foreign rows",
      change({
        upserts: [
          highlightPage,
          projectedRecord("podcast-feeds", "feed:1", {}),
        ],
        checkpoint: checkpoint(`wordbook:active:en:1:${lifetime}`),
      }),
      true,
    ],
    ["private highlight staging", change({ upserts: [highlightPage] }), false],
    [
      "private wordbook staging",
      change({
        upserts: [bookPage],
        checkpoint: checkpoint(`wordbook:pending:en:1:${lifetime}`),
      }),
      false,
    ],
    [
      "private page cleanup",
      change({ removals: [highlightPage, bookPage] }),
      false,
    ],
    [
      "entry scheduling",
      change({ checkpoint: checkpoint("wordbooks:entries:cursor:en") }),
      false,
    ],
    [
      "book metadata mixed with private pages",
      change({
        upserts: [bookPage, projectedRecord("wordbooks", "book:1", {})],
      }),
      true,
    ],
    [
      "mastery mixed with private pages",
      change({
        upserts: [
          highlightPage,
          projectedRecord("vocabulary", "mastery:word", {}),
        ],
      }),
      true,
    ],
    [
      "unknown vocabulary record",
      change({ upserts: [projectedRecord("vocabulary", "future:1", {})] }),
      true,
    ],
    [
      "unknown wordbook record",
      change({
        upserts: [projectedRecord("wordbooks", "wordbook:unrecognized", {})],
      }),
      true,
    ],
    [
      "unknown owned checkpoint",
      change({ checkpoint: checkpoint("vocabulary:future") }),
      true,
    ],
    [
      "unrecognized pending form",
      change({
        checkpoint: checkpoint(`wordbook:pending:en:1:${lifetime}:future`),
      }),
      true,
    ],
    [
      "unknown receipt effects",
      change({
        upserts: [highlightPage],
        receipt: { id: "operation", sequence: 1 },
      }),
      true,
    ],
    [
      "legacy relevant collection",
      { ...change({}), collections: ["wordbooks"], records: undefined },
      true,
    ],
    [
      "unscoped legacy notification",
      { ...change({}), records: undefined },
      true,
    ],
    [
      "unrelated explicit changes",
      change({
        upserts: [projectedRecord("podcast-feeds", "feed:1", {})],
        checkpoint: checkpoint("podcast:feeds"),
      }),
      false,
    ],
  ])("classifies %s", (_label, event, expected) => {
    expect(canChangeHighlightSnapshot(event)).toBe(expected);
  });
});
