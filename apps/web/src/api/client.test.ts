import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@lumoralingo/api", () => ({
  lexicalMasteryApi: { set: vi.fn() },
}));

vi.mock("./auth", () => ({
  apiDelete: vi.fn(),
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPut: vi.fn(),
  getAuthBaseUrl: vi.fn(),
}));

vi.mock("../auth/accountProfiles", () => ({
  LEGACY_ACCESS_TOKEN_KEY: "access_token",
  readAccountRegistry: vi.fn(),
}));

import { lexicalMasteryApi } from "@lumoralingo/api";
import {
  LEGACY_ACCESS_TOKEN_KEY,
  readAccountRegistry,
  type AccountRegistry,
} from "../auth/accountProfiles";
import {
  apiDelete,
  apiGet,
  apiPost as authApiPost,
  getAuthBaseUrl,
} from "./auth";
import {
  apiPost as clientApiPost,
  deleteVocabularyLookup,
  explainInContext,
  getUnfamiliarItems,
  getVocabularyLookupLogs,
  getWordContexts,
  getWordUsages,
  invalidateUnfamiliarItemsCache,
  setLexicalMastery,
  type UnfamiliarItemsResponse,
  type UnfamiliarItemType,
  type UnfamiliarSortType,
} from "./client";

const mockedApiDelete = vi.mocked(apiDelete);
const mockedApiGet = vi.mocked(apiGet);
const mockedApiPost = vi.mocked(authApiPost);
const mockedGetAuthBaseUrl = vi.mocked(getAuthBaseUrl);
const mockedReadAccountRegistry = vi.mocked(readAccountRegistry);
type GetUnfamiliarItemsArgs = [
  type: UnfamiliarItemType,
  sort: UnfamiliarSortType,
  limit: number,
  offset: number,
  query: string,
];

const cacheKeySensitivityCases: Array<{
  field: string;
  baseArgs: GetUnfamiliarItemsArgs;
  variantArgs: GetUnfamiliarItemsArgs;
  baseUrl: string;
  variantUrl: string;
}> = [
  {
    field: "item_type",
    baseArgs: ["word", "recent", 30, 3, "key-type"],
    variantArgs: ["phrase", "recent", 30, 3, "key-type"],
    baseUrl:
      "/api/vocabulary/unfamiliar-items?item_type=word&sort=recent&limit=30&offset=3&q=key-type",
    variantUrl:
      "/api/vocabulary/unfamiliar-items?item_type=phrase&sort=recent&limit=30&offset=3&q=key-type",
  },
  {
    field: "sort",
    baseArgs: ["all", "recent", 31, 4, "key-sort"],
    variantArgs: ["all", "count", 31, 4, "key-sort"],
    baseUrl:
      "/api/vocabulary/unfamiliar-items?item_type=all&sort=recent&limit=31&offset=4&q=key-sort",
    variantUrl:
      "/api/vocabulary/unfamiliar-items?item_type=all&sort=count&limit=31&offset=4&q=key-sort",
  },
  {
    field: "limit",
    baseArgs: ["all", "recent", 32, 5, "key-limit"],
    variantArgs: ["all", "recent", 33, 5, "key-limit"],
    baseUrl:
      "/api/vocabulary/unfamiliar-items?item_type=all&sort=recent&limit=32&offset=5&q=key-limit",
    variantUrl:
      "/api/vocabulary/unfamiliar-items?item_type=all&sort=recent&limit=33&offset=5&q=key-limit",
  },
  {
    field: "offset",
    baseArgs: ["all", "recent", 34, 6, "key-offset"],
    variantArgs: ["all", "recent", 34, 7, "key-offset"],
    baseUrl:
      "/api/vocabulary/unfamiliar-items?item_type=all&sort=recent&limit=34&offset=6&q=key-offset",
    variantUrl:
      "/api/vocabulary/unfamiliar-items?item_type=all&sort=recent&limit=34&offset=7&q=key-offset",
  },
  {
    field: "q",
    baseArgs: ["all", "recent", 35, 8, "key-q-a"],
    variantArgs: ["all", "recent", 35, 8, "key-q-b"],
    baseUrl:
      "/api/vocabulary/unfamiliar-items?item_type=all&sort=recent&limit=35&offset=8&q=key-q-a",
    variantUrl:
      "/api/vocabulary/unfamiliar-items?item_type=all&sort=recent&limit=35&offset=8&q=key-q-b",
  },
];

function createRegistry(
  activeAccountId: string | null,
  backendBaseUrl = "https://api.example.test",
  accessToken = "",
): AccountRegistry {
  return {
    version: 1,
    activeAccountId,
    accounts: activeAccountId
      ? [
          {
            id: activeAccountId,
            email: `${activeAccountId}@example.test`,
            backendBaseUrl,
            status: "active",
            createdAt: "2026-06-19T00:00:00.000Z",
            lastUsedAt: "2026-06-19T00:00:00.000Z",
          },
        ]
      : [],
    tokensByAccountId:
      activeAccountId && accessToken
        ? {
            [activeAccountId]: {
              accessToken,
              tokenExpiry: 4102444800000,
            },
          }
        : {},
    migratedLegacy: false,
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, reject, resolve };
}

function createResponse(text: string): UnfamiliarItemsResponse {
  return {
    items: [
      {
        text,
        item_type: "word",
        encounter_count: 1,
        last_seen_at: null,
        source_types: [],
        in_review_queue: false,
        next_review_at: null,
        review_repetition: 0,
        sample_contexts: [],
      },
    ],
    total: 1,
    limit: 100,
    offset: 0,
  };
}

function createMemoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key: string) => items.get(key) ?? null,
    key: (index: number) => Array.from(items.keys())[index] ?? null,
    removeItem: (key: string) => {
      items.delete(key);
    },
    setItem: (key: string, value: string) => {
      items.set(key, value);
    },
  } as Storage;
}

describe("getUnfamiliarItems request cache", () => {
  beforeEach(() => {
    vi.useRealTimers();
    vi.stubGlobal("window", { localStorage: createMemoryStorage() });
    vi.mocked(lexicalMasteryApi.set).mockReset();
    mockedApiDelete.mockReset();
    mockedApiGet.mockReset();
    mockedApiPost.mockReset();
    mockedGetAuthBaseUrl.mockReset();
    mockedReadAccountRegistry.mockReset();
    mockedGetAuthBaseUrl.mockReturnValue("https://api.example.test");
    mockedReadAccountRegistry.mockReturnValue(
      createRegistry("acct-default", "https://api.example.test"),
    );
    invalidateUnfamiliarItemsCache();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("deduplicates concurrent identical requests", async () => {
    const response = createResponse("focus");
    const deferred = createDeferred<UnfamiliarItemsResponse>();
    mockedApiGet.mockReturnValueOnce(deferred.promise);

    const first = getUnfamiliarItems("word", "count", 25, 5, "focus");
    const second = getUnfamiliarItems("word", "count", 25, 5, "focus");

    expect(mockedApiGet).toHaveBeenCalledTimes(1);
    expect(mockedApiGet).toHaveBeenCalledWith(
      "/api/vocabulary/unfamiliar-items?item_type=word&sort=count&limit=25&offset=5&q=focus",
    );

    deferred.resolve(response);

    await expect(Promise.all([first, second])).resolves.toEqual([
      response,
      response,
    ]);
  });

  it("loads word contexts and usages through vocabulary endpoints", async () => {
    mockedApiGet.mockResolvedValue([]);

    await getWordContexts("focus", {
      limit: 5,
      excludeSentence: "Skip this focus sentence.",
      sourceType: "epub",
      sourceId: "epub:book-a:1",
      scope: "current_book",
    });
    await getWordUsages("focus", {
      limit: 10,
      sourceType: "podcast",
    });

    expect(mockedApiGet).toHaveBeenCalledWith(
      "/api/vocabulary/contexts?word=focus&limit=5&exclude_sentence=Skip+this+focus+sentence.&source_type=epub&source_id=epub%3Abook-a%3A1&scope=current_book",
    );
    expect(mockedApiGet).toHaveBeenCalledWith(
      "/api/vocabulary/usages?word=focus&limit=10&source_type=podcast",
    );
  });

  it("refreshes identical requests after the TTL expires", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-19T00:00:00Z"));

    const firstResponse = createResponse("ttl-before-expiry");
    const refreshedResponse = createResponse("ttl-after-expiry");
    mockedApiGet
      .mockResolvedValueOnce(firstResponse)
      .mockResolvedValueOnce(refreshedResponse);

    await expect(
      getUnfamiliarItems("all", "recent", 10, 0, "ttl-case"),
    ).resolves.toBe(firstResponse);
    await expect(
      getUnfamiliarItems("all", "recent", 10, 0, "ttl-case"),
    ).resolves.toBe(firstResponse);
    expect(mockedApiGet).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date("2026-06-19T00:01:01Z"));

    await expect(
      getUnfamiliarItems("all", "recent", 10, 0, "ttl-case"),
    ).resolves.toBe(refreshedResponse);
    expect(mockedApiGet).toHaveBeenCalledTimes(2);
  });

  it.each(cacheKeySensitivityCases)(
    "keeps separate request cache entries when only $field differs",
    async ({ baseArgs, variantArgs, baseUrl, variantUrl }) => {
      mockedApiGet.mockImplementation(async (url) => createResponse(String(url)));

      await expect(getUnfamiliarItems(...baseArgs)).resolves.toEqual(
        createResponse(baseUrl),
      );
      await expect(getUnfamiliarItems(...baseArgs)).resolves.toEqual(
        createResponse(baseUrl),
      );
      expect(mockedApiGet).toHaveBeenCalledTimes(1);

      const firstVariant = getUnfamiliarItems(...variantArgs);
      const secondVariant = getUnfamiliarItems(...variantArgs);

      expect(mockedApiGet).toHaveBeenCalledTimes(2);
      await expect(Promise.all([firstVariant, secondVariant])).resolves.toEqual([
        createResponse(variantUrl),
        createResponse(variantUrl),
      ]);
      expect(mockedApiGet).toHaveBeenNthCalledWith(1, baseUrl);
      expect(mockedApiGet).toHaveBeenNthCalledWith(2, variantUrl);
    },
  );

  it("does not reuse cached data after the active account changes", async () => {
    const firstAccountResponse = createResponse("account-a");
    const secondAccountResponse = createResponse("account-b");
    mockedApiGet
      .mockResolvedValueOnce(firstAccountResponse)
      .mockResolvedValueOnce(secondAccountResponse);

    mockedReadAccountRegistry.mockReturnValue(
      createRegistry("acct-a", "https://api.shared.example.test"),
    );
    await expect(
      getUnfamiliarItems("all", "recent", 10, 0, "scope"),
    ).resolves.toBe(firstAccountResponse);

    mockedReadAccountRegistry.mockReturnValue(
      createRegistry("acct-b", "https://api.shared.example.test"),
    );
    await expect(
      getUnfamiliarItems("all", "recent", 10, 0, "scope"),
    ).resolves.toBe(secondAccountResponse);

    expect(mockedApiGet).toHaveBeenCalledTimes(2);
  });

  it("does not reuse cached data after the active account access token changes", async () => {
    const firstTokenResponse = createResponse("active-token-a");
    const secondTokenResponse = createResponse("active-token-b");
    mockedApiGet
      .mockResolvedValueOnce(firstTokenResponse)
      .mockResolvedValueOnce(secondTokenResponse);
    mockedGetAuthBaseUrl.mockReturnValue("https://api.shared.example.test");

    mockedReadAccountRegistry.mockReturnValue(
      createRegistry(
        "acct-a",
        "https://api.shared.example.test",
        "active-token-a",
      ),
    );
    await expect(
      getUnfamiliarItems("all", "recent", 10, 0, "scope"),
    ).resolves.toBe(firstTokenResponse);

    mockedReadAccountRegistry.mockReturnValue(
      createRegistry(
        "acct-a",
        "https://api.shared.example.test",
        "active-token-b",
      ),
    );
    await expect(
      getUnfamiliarItems("all", "recent", 10, 0, "scope"),
    ).resolves.toBe(secondTokenResponse);

    expect(mockedApiGet).toHaveBeenCalledTimes(2);
  });

  it("does not reuse cached data after the backend origin changes", async () => {
    const firstBackendResponse = createResponse("backend-a");
    const secondBackendResponse = createResponse("backend-b");
    mockedApiGet
      .mockResolvedValueOnce(firstBackendResponse)
      .mockResolvedValueOnce(secondBackendResponse);
    mockedReadAccountRegistry.mockReturnValue(createRegistry(null));

    mockedGetAuthBaseUrl.mockReturnValue("https://api-a.example.test");
    await expect(
      getUnfamiliarItems("all", "recent", 10, 0, "scope"),
    ).resolves.toBe(firstBackendResponse);

    mockedGetAuthBaseUrl.mockReturnValue("https://api-b.example.test");
    await expect(
      getUnfamiliarItems("all", "recent", 10, 0, "scope"),
    ).resolves.toBe(secondBackendResponse);

    expect(mockedApiGet).toHaveBeenCalledTimes(2);
  });

  it("does not reuse cached data after the legacy access token changes", async () => {
    const firstTokenResponse = createResponse("token-a");
    const secondTokenResponse = createResponse("token-b");
    mockedApiGet
      .mockResolvedValueOnce(firstTokenResponse)
      .mockResolvedValueOnce(secondTokenResponse);
    mockedReadAccountRegistry.mockReturnValue(createRegistry(null));
    mockedGetAuthBaseUrl.mockReturnValue("https://api.example.test");

    window.localStorage.setItem(LEGACY_ACCESS_TOKEN_KEY, "token-a");
    await expect(
      getUnfamiliarItems("all", "recent", 10, 0, "scope"),
    ).resolves.toBe(firstTokenResponse);

    window.localStorage.setItem(LEGACY_ACCESS_TOKEN_KEY, "token-b");
    await expect(
      getUnfamiliarItems("all", "recent", 10, 0, "scope"),
    ).resolves.toBe(secondTokenResponse);

    expect(mockedApiGet).toHaveBeenCalledTimes(2);
  });

  it("invalidates cached unfamiliar items after deleting a vocabulary lookup", async () => {
    const cachedResponse = createResponse("before-delete");
    const refreshedResponse = createResponse("after-delete");
    mockedApiGet
      .mockResolvedValueOnce(cachedResponse)
      .mockResolvedValueOnce(refreshedResponse);
    mockedApiDelete.mockResolvedValueOnce({
      status: "deleted",
      deleted_log_id: 42,
      review_item_updated: false,
      review_item_deleted: true,
    });

    await expect(
      getUnfamiliarItems("all", "recent", 10, 0, "mutation"),
    ).resolves.toBe(cachedResponse);
    await expect(deleteVocabularyLookup(42)).resolves.toMatchObject({
      deleted_log_id: 42,
    });
    await expect(
      getUnfamiliarItems("all", "recent", 10, 0, "mutation"),
    ).resolves.toBe(refreshedResponse);

    expect(mockedApiGet).toHaveBeenCalledTimes(2);
    expect(mockedApiDelete).toHaveBeenCalledWith("/api/vocabulary/logs/42");
  });

  it("sends the canonical source when deleting hydrated lookup history", async () => {
    mockedApiDelete.mockResolvedValueOnce({
      status: "deleted",
      deleted_log_id: 42,
      review_item_updated: true,
      review_item_deleted: false,
    });

    await deleteVocabularyLookup(42, " epub:0123456789abcdef@u4:7 ", 4);

    expect(mockedApiDelete).toHaveBeenCalledWith(
      "/api/vocabulary/logs/42?current_source_id=epub%3A0123456789abcdef%40u4%3A7&current_sentence_index=4",
    );
  });

  it("requests EPUB lookup history across unit-model versions", async () => {
    mockedApiGet.mockResolvedValueOnce([]);

    await getVocabularyLookupLogs(
      "epub:0123456789abcdef@u4:7",
      500,
      0,
      "current_book",
    );

    expect(mockedApiGet).toHaveBeenCalledWith(
      "/api/vocabulary/logs?limit=500&offset=0&source_id=epub%3A0123456789abcdef%40u4%3A7&scope=current_book",
    );
  });

  it("invalidates cached unfamiliar items after context lookups write vocabulary data", async () => {
    const cachedResponse = createResponse("before-context");
    const refreshedResponse = createResponse("after-context");
    mockedApiGet
      .mockResolvedValueOnce(cachedResponse)
      .mockResolvedValueOnce(refreshedResponse);
    mockedApiPost.mockResolvedValueOnce({ explanation: "defined" });

    await expect(
      getUnfamiliarItems("all", "recent", 10, 0, "context"),
    ).resolves.toBe(cachedResponse);
    await expect(explainInContext("focus", "Keep focus.")).resolves.toEqual({
      explanation: "defined",
    });
    await expect(
      getUnfamiliarItems("all", "recent", 10, 0, "context"),
    ).resolves.toBe(refreshedResponse);

    expect(mockedApiGet).toHaveBeenCalledTimes(2);
    expect(mockedApiPost).toHaveBeenCalledWith("/api/dictionary/context", {
      word: "focus",
      sentence: "Keep focus.",
    });
  });

  it("invalidates cached unfamiliar items after a successful vocabulary log post", async () => {
    const cachedResponse = createResponse("before-log-post");
    const refreshedResponse = createResponse("after-log-post");
    mockedApiGet
      .mockResolvedValueOnce(cachedResponse)
      .mockResolvedValueOnce(refreshedResponse);
    mockedApiPost.mockResolvedValueOnce({ id: 123 });

    await expect(
      getUnfamiliarItems("all", "recent", 10, 0, "log-post"),
    ).resolves.toBe(cachedResponse);
    await expect(
      clientApiPost("/api/vocabulary/log", {
        word: "focus",
        source_type: "reading",
      }),
    ).resolves.toEqual({ id: 123 });
    await expect(
      getUnfamiliarItems("all", "recent", 10, 0, "log-post"),
    ).resolves.toBe(refreshedResponse);

    expect(mockedApiGet).toHaveBeenCalledTimes(2);
    expect(mockedApiPost).toHaveBeenCalledWith("/api/vocabulary/log", {
      word: "focus",
      source_type: "reading",
    });
  });

  it("sets one lexical mastery override and invalidates unfamiliar cache", async () => {
    const cachedResponse = createResponse("before-mastery");
    const refreshedResponse = createResponse("after-mastery");
    mockedApiGet
      .mockResolvedValueOnce(cachedResponse)
      .mockResolvedValueOnce(refreshedResponse);
    vi.mocked(lexicalMasteryApi.set).mockResolvedValueOnce({
      canonical_text: "focus",
      item_type: "word",
      mastered: true,
    });

    await expect(
      getUnfamiliarItems("all", "recent", 10, 0, "mastery"),
    ).resolves.toBe(cachedResponse);
    await expect(
      setLexicalMastery({ text: "Focus", mastered: true }),
    ).resolves.toEqual({
      canonical_text: "focus",
      item_type: "word",
      mastered: true,
    });
    await expect(
      getUnfamiliarItems("all", "recent", 10, 0, "mastery"),
    ).resolves.toBe(refreshedResponse);

    expect(lexicalMasteryApi.set).toHaveBeenCalledWith({
      text: "Focus",
      mastered: true,
    });
    expect(mockedApiGet).toHaveBeenCalledTimes(2);
  });

  it("does not invalidate cached unfamiliar items after a failed vocabulary log post", async () => {
    const cachedResponse = createResponse("before-failed-log-post");
    const error = new Error("log failed");
    mockedApiGet.mockResolvedValueOnce(cachedResponse);
    mockedApiPost.mockRejectedValueOnce(error);

    await expect(
      getUnfamiliarItems("all", "recent", 10, 0, "failed-log-post"),
    ).resolves.toBe(cachedResponse);
    await expect(
      clientApiPost("/api/vocabulary/log", {
        word: "focus",
        source_type: "reading",
      }),
    ).rejects.toThrow("log failed");
    await expect(
      getUnfamiliarItems("all", "recent", 10, 0, "failed-log-post"),
    ).resolves.toBe(cachedResponse);

    expect(mockedApiGet).toHaveBeenCalledTimes(1);
  });

  it("does not let invalidated in-flight unfamiliar responses repopulate the cache", async () => {
    const staleResponse = createResponse("stale-in-flight");
    const refreshedResponse = createResponse("fresh-after-in-flight");
    const staleDeferred = createDeferred<UnfamiliarItemsResponse>();
    mockedApiGet
      .mockReturnValueOnce(staleDeferred.promise)
      .mockResolvedValueOnce(refreshedResponse);
    mockedApiDelete.mockResolvedValueOnce({
      status: "deleted",
      deleted_log_id: 42,
      review_item_updated: false,
      review_item_deleted: true,
    });

    const staleRequest = getUnfamiliarItems(
      "all",
      "recent",
      10,
      0,
      "in-flight",
    );
    await deleteVocabularyLookup(42);

    staleDeferred.resolve(staleResponse);
    await expect(staleRequest).resolves.toBe(staleResponse);
    await expect(
      getUnfamiliarItems("all", "recent", 10, 0, "in-flight"),
    ).resolves.toBe(refreshedResponse);

    expect(mockedApiGet).toHaveBeenCalledTimes(2);
  });

  it("does not let stale invalidated cleanup remove a newer in-flight request", async () => {
    const staleResponse = createResponse("stale-race");
    const sharedResponse = createResponse("shared-newer");
    const staleDeferred = createDeferred<UnfamiliarItemsResponse>();
    const newerDeferred = createDeferred<UnfamiliarItemsResponse>();
    mockedApiGet
      .mockReturnValueOnce(staleDeferred.promise)
      .mockReturnValueOnce(newerDeferred.promise);
    mockedApiDelete.mockResolvedValueOnce({
      status: "deleted",
      deleted_log_id: 42,
      review_item_updated: false,
      review_item_deleted: true,
    });

    const requestA = getUnfamiliarItems("all", "recent", 10, 0, "race");
    await deleteVocabularyLookup(42);
    const requestB = getUnfamiliarItems("all", "recent", 10, 0, "race");

    staleDeferred.resolve(staleResponse);
    await expect(requestA).resolves.toBe(staleResponse);

    const requestC = getUnfamiliarItems("all", "recent", 10, 0, "race");
    expect(mockedApiGet).toHaveBeenCalledTimes(2);

    newerDeferred.resolve(sharedResponse);
    await expect(Promise.all([requestB, requestC])).resolves.toEqual([
      sharedResponse,
      sharedResponse,
    ]);
  });

  it("does not cache rejected requests", async () => {
    const error = new Error("network failed");
    const response = createResponse("after-error");
    mockedApiGet.mockRejectedValueOnce(error).mockResolvedValueOnce(response);

    await expect(
      getUnfamiliarItems("all", "recent", 10, 0, "error-case"),
    ).rejects.toThrow("network failed");
    await expect(
      getUnfamiliarItems("all", "recent", 10, 0, "error-case"),
    ).resolves.toBe(response);

    expect(mockedApiGet).toHaveBeenCalledTimes(2);
  });

  it("keeps at most 20 cached responses", async () => {
    mockedApiGet.mockImplementation(async (url) => createResponse(String(url)));

    for (let index = 0; index < 21; index += 1) {
      await getUnfamiliarItems("all", "recent", 10, index, `max-${index}`);
    }
    const callsAfterFill = mockedApiGet.mock.calls.length;

    await getUnfamiliarItems("all", "recent", 10, 20, "max-20");
    expect(mockedApiGet).toHaveBeenCalledTimes(callsAfterFill);

    await getUnfamiliarItems("all", "recent", 10, 0, "max-0");
    expect(mockedApiGet).toHaveBeenCalledTimes(callsAfterFill + 1);
  });
});
