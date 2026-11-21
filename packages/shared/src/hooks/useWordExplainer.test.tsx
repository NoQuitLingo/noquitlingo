import * as React from "react";
import { setImmediate } from "node:timers/promises";
import { act, create as createRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authService } from "@lumoralingo/api";

const { apiGet, apiPost, authFetch } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  authFetch: vi.fn(),
}));

vi.mock("../../../api/src/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../api/src/auth")>()),
  apiGet,
  apiPost,
  authFetch,
}));

vi.mock("@lumoralingo/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lumoralingo/api")>()),
  apiGet,
  apiPost,
  authFetch,
}));

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

import type {
  ContextualLookupStreamClient,
  ContextualLookupStreamHandlers,
  ContextualLookupTurnRequest,
} from "../contextualLookup";
import { useWordExplainer, type LookupObservation } from "./useWordExplainer";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import {
  dictionarySourcesResource,
  dictionaryLookupResource,
} from "../clientCache/resources/dictionary";
import { createCachedDictionaryReader } from "../utils/dictionaryLookupReader";
import { createLinkedDictionaryReader } from "../localDictionaries/reader";
import type {
  LocalDictionaryPort,
  LocalDictionaryRequest,
  LocalDictionaryResponse,
} from "../localDictionaries/types";
import { createHookLocalDataFixture } from "./testing/localDataFixture";
import { createCacheScope } from "../clientCache/identity";
import {
  learningSubjectResource,
  registerLearning,
} from "../localData/features/learning";
import { snapshotLocalResource } from "../localData/snapshot";
const scopeA = createCacheScope("https://server.test", "account-a");
const scopeB = createCacheScope("https://server.test", "account-b");
const contentRevision = "a".repeat(64);
const lookupSourceId = "epub:book@u2:1";
let local: Awaited<ReturnType<typeof createHookLocalDataFixture>>;
let fixtureCache: ClientReadCache;
let unbindLearning: () => void;
const trees: ReturnType<typeof createRenderer>[] = [];
const create: typeof createRenderer = (...args) => {
  const tree = createRenderer(...args);
  trees.push(tree);
  return tree;
};

const flushPromises = async () => {
  // Let the serialized SQLite reads/commits settle before asserting React's
  // resulting frame; no network timing or artificial persistence success.
  await setImmediate();
};

afterEach(async () => {
  await act(async () => {
    for (const tree of trees.splice(0)) tree.unmount();
  });
  unbindLearning();
  local.dispose();
  fixtureCache.dispose();
  vi.useRealTimers();
});

describe("useWordExplainer lookup logging", () => {
  it("continues dictionary reads without generating or prefetching explanations when permission is Off", async () => {
    const stream = vi.fn();
    const prefetch = vi.fn();
    const sources = vi.fn(async () => ({ data: { items: [] } }));
    const dictionaryReader = { sources, lookup: vi.fn() };
    let hook!: ReturnType<typeof useWordExplainer>;
    function Harness() {
      hook = useWordExplainer({
        aiPermission: { allowed: false, canUse: () => false },
        streamExplanation: stream,
        prefetchExplanation: prefetch,
        dictionaryReader,
        logLookups: false,
      });
      return null;
    }
    await act(async () => {
      create(<Harness />);
    });
    await act(async () => {
      hook.prefetchContextExplanation("granted", "Don't take it for granted.");
      hook.openLookup({
        text: "granted",
        sentence: "Don't take it for granted.",
      });
      hook.changeExplainStyle("simple");
      await flushPromises();
    });
    expect(sources).toHaveBeenCalled();
    expect(hook.contextExplanation).toBe("");
    expect(stream).not.toHaveBeenCalled();
    expect(prefetch).not.toHaveBeenCalled();
  });

  it("silently pauses denied prefetch, ignores retired failures and permits another explicit lookup", async () => {
    let rejectRetired!: (error: unknown) => void;
    const prefetch = vi
      .fn()
      .mockReturnValueOnce(
        new Promise<void>((_resolve, reject) => {
          rejectRetired = reject;
        }),
      )
      .mockRejectedValueOnce({ code: "usage.quota_exhausted" })
      .mockResolvedValue(undefined);
    const stream = vi.fn();
    let hook!: ReturnType<typeof useWordExplainer>;
    function Harness() {
      hook = useWordExplainer({
        prefetchExplanation: prefetch,
        streamExplanation: stream,
        logLookups: false,
      });
      return null;
    }
    await act(async () => {
      create(<Harness />);
    });
    await act(async () => {
      hook.prefetchContextExplanation("first", "The first context.");
    });
    await act(async () => {
      hook.openLookup({ text: "second", sentence: "A new context." });
    });
    await act(async () => {
      rejectRetired({ code: "usage.quota_exhausted" });
    });
    await act(async () => {
      hook.prefetchContextExplanation("second", "The second context.");
    });
    expect(prefetch).toHaveBeenCalledTimes(2);
    const explanation = hook.contextExplanation;
    await act(async () => {
      hook.prefetchContextExplanation("third", "The third context.");
    });
    expect(prefetch).toHaveBeenCalledTimes(2);
    expect(hook.contextExplanation).toBe(explanation);
    await act(async () => {
      hook.openLookup({ text: "third", sentence: "An explicit lookup." });
      await flushPromises();
    });
    await act(async () => {
      hook.prefetchContextExplanation("fourth", "The fourth context.");
    });
    expect(prefetch).toHaveBeenCalledTimes(3);
    expect(stream).toHaveBeenCalled();
  });

  it("retires a deferred lookup before any reads or logs when the account changes, including ABA", async () => {
    vi.useFakeTimers();
    const cache = new ClientReadCache(createMemoryCacheStorage());
    cache.setScope(scopeA);
    await local.rebind(cache);
    const request = vi.fn();
    const reader = createCachedDictionaryReader(cache, request);
    let hook!: ReturnType<typeof useWordExplainer>;
    function Harness() {
      hook = useWordExplainer({
        dictionaryReader: reader,
        deferDictionaryLookup: true,
        dictionaryLookupDelayMs: 350,
      });
      return null;
    }
    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(<Harness />);
    });
    try {
      await act(async () => {
        hook.handleWordClick("Private", "An account-private context.");
      });
      expect(hook.selectedWord).toBe("private");
      expect(request).not.toHaveBeenCalled();
      expect(apiPost).not.toHaveBeenCalled();
      await act(async () => {
        cache.setScope(scopeB);
        cache.setScope(scopeA);
      });
      expect(hook.selectedWord).toBeNull();
      await act(async () => {
        vi.advanceTimersByTime(1_000);
        await flushPromises();
      });
      expect(request).not.toHaveBeenCalled();
      expect(apiPost).not.toHaveBeenCalled();
    } finally {
      await act(async () => {
        renderer.unmount();
      });
      cache.dispose();
    }
  });

  it("records each user lookup once, not cached restoration, source refresh or explicit read retries, and closes on account retirement", async () => {
    const cache = new ClientReadCache(createMemoryCacheStorage());
    cache.setScope(scopeA);
    await local.rebind(cache);
    let definition = "Saved meaning";
    const request = vi.fn(async (path: string) =>
      Response.json(
        path === "/api/dictionary/sources"
          ? {
              items: [
                {
                  source_id: "free_demo",
                  display_name: "Demo",
                  kind: "free",
                  format: "sqlite",
                  status: "ready",
                  capabilities: ["entry"],
                  artifact_version: 1,
                  license: { redistributable: true },
                },
              ],
              runtime: {
                state: "ready",
                source_count: 1,
                queryable_source_count: 1,
                issues: [],
              },
            }
          : {
              word: "hello",
              found: true,
              results: [
                {
                  source_id: "free_demo",
                  word: "hello",
                  found: true,
                  entry: {
                    source_id: "free_demo",
                    word: "hello",
                    headword: "hello",
                    language: "en",
                    definitions: [{ text: definition }],
                  },
                },
              ],
            },
      ),
    );
    await local.runtime.synchronize(
      snapshotLocalResource(
        "saved-results",
        dictionarySourcesResource(request),
      ),
      true,
    );
    await cache.read(dictionaryLookupResource(request, "hello", ["free_demo"]));
    request.mockClear();
    local.runtime.setAvailable(false);
    const reader = createCachedDictionaryReader(cache, request);
    let hook!: ReturnType<typeof useWordExplainer>;
    const drain = async () => {
      for (let i = 0; i < 100; i++) await Promise.resolve();
    };
    function Harness() {
      hook = useWordExplainer({ dictionaryReader: reader });
      return null;
    }
    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(<Harness />);
    });
    try {
      await act(async () => {
        hook.handleWordClick("Hello", "Hello there.");
        await drain();
      });
      expect(hook.inspectorData?.found).toBe(true);
      expect(request).not.toHaveBeenCalled();
      expect(apiPost).toHaveBeenCalledTimes(1);
      definition = "Updated meaning";
      await act(async () => {
        await cache.invalidate(["dictionary"]);
        await drain();
      });
      expect(hook.inspectorData?.sources[0].entry?.definitions[0].text).toBe(
        "Updated meaning",
      );
      await act(async () => {
        hook.retryDictionary();
        await drain();
      });
      expect(apiPost).toHaveBeenCalledTimes(1);
      await act(async () => {
        hook.closeInspector();
        await drain();
      });
      await act(async () => {
        hook.handleWordClick("Hello", "A new lookup.");
        await drain();
      });
      expect(apiPost).toHaveBeenCalledTimes(2);
      await act(async () => {
        cache.setScope(scopeB);
        await drain();
      });
      expect(hook.selectedWord).toBeNull();
      expect(hook.inspectorData).toBeNull();
    } finally {
      await act(async () => {
        renderer.unmount();
      });
      cache.dispose();
    }
  });
  beforeEach(async () => {
    vi.clearAllMocks();
    if (typeof window !== "undefined") {
      window.localStorage.clear();
    }
    apiGet.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/learning/local/prepare/study/"))
        return {
          protocol_version: 1,
          domain: "study",
          target: decodeURIComponent(url.split("/").at(-1)!),
          content_revision: contentRevision,
          basis: `sha256:${"b".repeat(64)}`,
          data: {
            sentence_total: 10,
            progress: {
              studied_count: 0,
              clear_count: 0,
              unclear_count: 0,
              current_index: 0,
            },
            studied_indexes: [],
            studied_responses: {},
            highlights: {
              word_clicks: [],
              phrase_clicks: [],
              unclear_sentences: [],
            },
          },
        };
      if (url === "/api/dictionary/sources") {
        return {
          items: [
            {
              source_id: "free_ecdict",
              display_name: "Free ECDICT",
              kind: "free",
              status: "ready",
              capabilities: ["entry"],
            },
          ],
        };
      }
      if (url.includes("/api/dictionary/sources/lookup/")) {
        return { results: [] };
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    apiPost.mockResolvedValue({ id: 99 });
    authFetch.mockResolvedValue(new Response("", { status: 200 }));
    fixtureCache = new ClientReadCache(createMemoryCacheStorage());
    fixtureCache.setScope(scopeA);
    local = await createHookLocalDataFixture(fixtureCache);
    local.runtime.setAvailable(false);
    unbindLearning = registerLearning(local.runtime);
    await learningSubjectResource("study", lookupSourceId).synchronize(
      await local.runtime.context(),
    );
    apiGet.mockClear();
  });

  it.each(["US", "us", "A", "a"])(
    "routes the actual popup action %s exactly and suppresses automatic local-only network effects",
    async (word) => {
      const requests: LocalDictionaryRequest[] = [];
      const port: LocalDictionaryPort = {
        subscribe: () => () => undefined,
        async request(r): Promise<LocalDictionaryResponse> {
          requests.push(r);
          if (r.operation === "catalog")
            return {
              status: "ok",
              data: {
                supported: true,
                qualified: false,
                folders: [],
                sources: [
                  {
                    installationId: "opaque",
                    folderId: "folder",
                    revision: "r1",
                    title: "Device",
                    enabled: true,
                    order: 0,
                    status: "ready",
                    warnings: [],
                    contentBytes: "100",
                    indexBytes: "0",
                    themeMode: "app",
                  },
                ],
              },
            };
          if (r.operation === "lookup")
            return {
              status: "ok",
              data: {
                source: { origin: "device", installationId: "opaque" },
                status: "found",
                revision: "r1",
                body: {
                  kind: "html",
                  total: 1,
                  documents: [{ documentId: "record", headword: r.query }],
                },
              },
            };
          return { status: "ok", data: null };
        },
      };
      const remote = { sources: vi.fn(), lookup: vi.fn() };
      const reader = createLinkedDictionaryReader(port, remote);
      const stream = vi.fn();
      const prefetch = vi.fn();
      const logged = vi.fn();
      const observation = vi.fn();
      let hook!: ReturnType<typeof useWordExplainer>;
      function Harness() {
        hook = useWordExplainer({
          dictionaryReader: reader,
          lookupPolicy: "local-only",
          dictionarySourceIds: ["online"],
          streamExplanation: stream,
          prefetchExplanation: prefetch,
          onLookupLogged: logged,
          onLookupObservation: observation,
        });
        return null;
      }
      await act(async () => {
        create(<Harness />);
      });
      await act(async () => {
        hook.handleWordClick(
          word,
          "An original reading context.",
          undefined,
          undefined,
          {
            sourceTerm: "US",
            relation: "dictionary-entry",
            dictionarySourceId: "device:opaque",
          },
        );
        await flushPromises();
      });
      expect(requests.find((r) => r.operation === "lookup")).toMatchObject({
        query: word,
      });
      expect(hook.inspectorData?.preferredSourceId).toBe("device:opaque");
      expect(hook.currentSentenceContext).toBe("An original reading context.");
      expect(hook.inspectorData?.sources[0].body).toMatchObject({
        kind: "html",
        documents: [{ headword: word }],
      });
      act(() => {
        hook.prefetchContextExplanation(word, "A sentence.");
        hook.recordLookupInteraction({
          type: "section_viewed",
          section: "history",
        });
      });
      expect(stream).not.toHaveBeenCalled();
      expect(prefetch).not.toHaveBeenCalled();
      expect(logged).not.toHaveBeenCalled();
      expect(observation).not.toHaveBeenCalled();
      expect(remote.sources).not.toHaveBeenCalled();
      expect(remote.lookup).not.toHaveBeenCalled();
      expect(apiGet).not.toHaveBeenCalled();
      expect(apiPost).not.toHaveBeenCalled();
    },
  );

  it("can open lookup data without posting a global vocabulary log", async () => {
    const onLookupLogged = vi.fn();
    let hook!: ReturnType<typeof useWordExplainer>;

    function Harness() {
      hook = useWordExplainer({ logLookups: false, onLookupLogged });
      return null;
    }

    await act(async () => {
      create(<Harness />);
    });

    act(() => {
      hook.handleWordClick("Sanitized", "The text was sanitized.", undefined, {
        sourceType: "epub",
        sourceId: "epub:book:0",
      });
    });
    await act(async () => {
      await flushPromises();
    });

    expect(apiPost).not.toHaveBeenCalledWith(
      "/api/vocabulary/log",
      expect.anything(),
    );
    expect(apiGet).toHaveBeenCalledWith(
      "/api/dictionary/sources/lookup/sanitized?source_id=free_ecdict",
    );
    expect(onLookupLogged).toHaveBeenCalledWith(
      expect.objectContaining({
        id: undefined,
        selectedText: "sanitized",
        sourceType: "epub",
        sourceId: "epub:book:0",
      }),
    );
  });

  it("exposes an unconfigured dictionary state without attempting a lookup", async () => {
    apiGet.mockImplementation(async (url: string) => {
      if (url === "/api/dictionary/sources") {
        return {
          items: [],
          runtime: { state: "unconfigured" },
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    let hook!: ReturnType<typeof useWordExplainer>;

    function Harness() {
      hook = useWordExplainer({ logLookups: false });
      return null;
    }

    await act(async () => {
      create(<Harness />);
    });

    act(() => {
      hook.handleWordClick("Clarity", "Clarity matters.");
    });
    await act(async () => {
      await flushPromises();
    });

    expect(hook.inspectorData).toEqual({
      word: "clarity",
      sources: [],
      found: false,
      dictionaryState: "unconfigured",
    });
    expect(apiGet).toHaveBeenCalledTimes(1);
  });

  it("uses an injected dictionary lookup client instead of remote dictionary APIs", async () => {
    const dictionaryLookupClient = {
      listSources: vi.fn(async () => ({
        items: [
          {
            source_id: "local_demo",
            display_name: "Local Demo",
            kind: "local",
            status: "ready",
            capabilities: ["entry"],
          },
        ],
      })),
      lookupSources: vi.fn(async (word: string, sourceIds?: string[]) => ({
        word,
        found: true,
        results: [
          {
            source_id: sourceIds?.[0] || "local_demo",
            word,
            found: true,
            entry: { headword: word },
          },
        ],
      })),
    };
    let hook!: ReturnType<typeof useWordExplainer>;

    function Harness() {
      hook = useWordExplainer({
        logLookups: false,
        dictionarySourceIds: ["local_demo"],
        dictionaryLookupClient,
      });
      return null;
    }

    await act(async () => {
      create(<Harness />);
    });

    act(() => {
      hook.handleWordClick("Offline", "Offline lookup works.");
    });
    await act(async () => {
      await flushPromises();
    });

    expect(dictionaryLookupClient.listSources).toHaveBeenCalled();
    expect(dictionaryLookupClient.lookupSources).toHaveBeenCalledWith(
      "offline",
      ["local_demo"],
    );
    expect(apiGet).not.toHaveBeenCalledWith(
      expect.stringContaining("/api/dictionary/sources"),
    );
  });

  it("keeps global vocabulary logging enabled by default", async () => {
    let hook!: ReturnType<typeof useWordExplainer>;

    function Harness() {
      hook = useWordExplainer();
      return null;
    }

    await act(async () => {
      create(<Harness />);
    });

    act(() => {
      hook.handleWordClick("Clarity", "Clarity matters.");
    });
    await act(async () => {
      await flushPromises();
    });

    expect(apiPost).toHaveBeenCalledWith("/api/vocabulary/log", {
      word: "clarity",
      context_sentence: "Clarity matters.",
      source_type: "sentence_study",
      source_id: undefined,
    });
  });

  it("persists source and chapter title snapshots with reading lookups once per action, not dictionary or style refresh", async () => {
    let hook!: ReturnType<typeof useWordExplainer>;
    const onLookupLogged = vi.fn();
    function Harness() {
      hook = useWordExplainer({ contentRevision, onLookupLogged });
      return null;
    }

    await act(async () => {
      create(<Harness />);
    });

    act(() => {
      hook.handleWordClick("Clarity", "Clarity matters.", undefined, {
        sourceType: "epub",
        sourceId: lookupSourceId,
        sourceTitle: "Example Book",
        chapterTitle: "Chapter Two",
        sentenceIndex: 1,
      });
    });
    await act(async () => {
      await flushPromises();
    });

    expect(apiPost).not.toHaveBeenCalled();
    const operations = await local.storage.operations(scopeA, 100);
    expect(operations).toHaveLength(1);
    expect(operations[0].payload).toMatchObject({
      domain: "study",
      target: lookupSourceId,
      content_revision: contentRevision,
      command: {
        type: "reading.lookup",
        value: {
          word: "clarity",
          context_sentence: "Clarity matters.",
          source_type: "epub",
          source_id: lookupSourceId,
          source_title: "Example Book",
          chapter_title: "Chapter Two",
          sentence_index: 1,
        },
      },
    });
    expect(onLookupLogged).toHaveBeenCalledOnce();
    expect(onLookupLogged).toHaveBeenCalledWith(
      expect.objectContaining({
        id: undefined,
        sourceId: lookupSourceId,
        sentenceIndex: 1,
      }),
    );
    await act(async () => {
      hook.retryDictionary();
      hook.changeExplainStyle("simple");
      await flushPromises();
    });
    expect(await local.storage.operations(scopeA, 100)).toHaveLength(1);
    expect(onLookupLogged).toHaveBeenCalledOnce();
    await act(async () => {
      hook.closeInspector();
      hook.handleWordClick("Clarity", "A new context.", undefined, {
        sourceType: "epub",
        sourceId: lookupSourceId,
        sourceTitle: "Example Book",
        chapterTitle: "Chapter Two",
        sentenceIndex: 2,
      });
      await flushPromises();
    });
    const next = await local.storage.operations(scopeA, 100);
    expect(next).toHaveLength(2);
    expect(next[1].basis).toBe(`after:${next[0].id}`);
    expect(onLookupLogged).toHaveBeenCalledTimes(2);
  });

  it("queries only explicitly configured dictionary sources", async () => {
    apiGet.mockImplementation(async (url: string) => {
      if (url === "/api/dictionary/sources") {
        return {
          items: [
            {
              source_id: "local_collins",
              display_name: "Collins",
              status: "ready",
              capabilities: ["entry"],
            },
            {
              source_id: "free_ecdict",
              display_name: "Free ECDICT",
              status: "ready",
              capabilities: ["entry"],
            },
          ],
        };
      }
      if (
        url === "/api/dictionary/sources/lookup/clarity?source_id=free_ecdict"
      ) {
        return {
          results: [
            {
              source_id: "free_ecdict",
              found: true,
              entry: { headword: "clarity" },
            },
          ],
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    let hook!: ReturnType<typeof useWordExplainer>;

    function Harness() {
      hook = useWordExplainer({
        logLookups: false,
        dictionarySourceIds: ["free_ecdict"],
      });
      return null;
    }

    await act(async () => {
      create(<Harness />);
    });

    act(() => {
      hook.handleWordClick("Clarity", "Clarity matters.");
    });
    await act(async () => {
      await flushPromises();
    });

    expect(apiGet).toHaveBeenCalledWith(
      "/api/dictionary/sources/lookup/clarity?source_id=free_ecdict",
    );
    expect(hook.inspectorData?.sources[0]?.sourceId).toBe("free_ecdict");
  });

  it("waits for phrase lookup and prefers the phrase result over a faster keyword result", async () => {
    let finishPhraseLookup!: (value: unknown) => void;
    apiGet.mockImplementation((url: string) => {
      if (url === "/api/dictionary/sources") {
        return Promise.resolve({
          items: [
            {
              source_id: "free_ecdict",
              display_name: "Free ECDICT",
              kind: "free",
              status: "ready",
              capabilities: ["entry"],
            },
          ],
        });
      }
      if (
        url ===
        "/api/dictionary/sources/lookup/take%20into%20account?source_id=free_ecdict"
      ) {
        return new Promise((resolve) => {
          finishPhraseLookup = resolve;
        });
      }
      if (
        url === "/api/dictionary/sources/lookup/account?source_id=free_ecdict"
      ) {
        return Promise.resolve({
          results: [
            {
              source_id: "free_ecdict",
              found: true,
              entry: { headword: "account" },
            },
          ],
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    let hook!: ReturnType<typeof useWordExplainer>;

    function Harness() {
      hook = useWordExplainer({ logLookups: false });
      return null;
    }

    await act(async () => {
      create(<Harness />);
    });

    act(() => {
      hook.handleWordClick(
        "take into account",
        "Take this into account.",
        "account",
      );
    });
    await act(async () => {
      await flushPromises();
    });

    expect(apiGet).toHaveBeenCalledWith(
      "/api/dictionary/sources/lookup/take%20into%20account?source_id=free_ecdict",
    );
    expect(apiGet).toHaveBeenCalledWith(
      "/api/dictionary/sources/lookup/account?source_id=free_ecdict",
    );
    expect(hook.inspectorData).toBeNull();

    await act(async () => {
      finishPhraseLookup({
        results: [
          {
            source_id: "free_ecdict",
            found: true,
            entry: { headword: "take into account" },
          },
        ],
      });
      await flushPromises();
    });

    expect(hook.inspectorData?.found).toBe(true);
    expect(hook.inspectorData?.word).toBe("take into account");
    expect(hook.inspectorData?.sources[0]?.entry?.headword).toBe(
      "take into account",
    );
  });

  it("falls back to the keyword result when the phrase lookup misses", async () => {
    apiGet.mockImplementation(async (url: string) => {
      if (url === "/api/dictionary/sources") {
        return {
          items: [
            {
              source_id: "free_ecdict",
              display_name: "Free ECDICT",
              kind: "free",
              status: "ready",
              capabilities: ["entry"],
            },
          ],
        };
      }
      if (
        url ===
        "/api/dictionary/sources/lookup/take%20into%20account?source_id=free_ecdict"
      ) {
        return {
          results: [
            {
              source_id: "free_ecdict",
              found: false,
              entry: null,
            },
          ],
        };
      }
      if (
        url === "/api/dictionary/sources/lookup/account?source_id=free_ecdict"
      ) {
        return {
          results: [
            {
              source_id: "free_ecdict",
              found: true,
              entry: { headword: "account" },
            },
          ],
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    let hook!: ReturnType<typeof useWordExplainer>;

    function Harness() {
      hook = useWordExplainer({ logLookups: false });
      return null;
    }

    await act(async () => {
      create(<Harness />);
    });

    act(() => {
      hook.handleWordClick(
        "take into account",
        "Take this into account.",
        "account",
      );
    });
    await act(async () => {
      await flushPromises();
    });

    expect(apiGet).toHaveBeenCalledWith(
      "/api/dictionary/sources/lookup/take%20into%20account?source_id=free_ecdict",
    );
    expect(apiGet).toHaveBeenCalledWith(
      "/api/dictionary/sources/lookup/account?source_id=free_ecdict",
    );
    expect(hook.inspectorData?.found).toBe(true);
    expect(hook.inspectorData?.word).toBe("account");
  });

  it("falls back per source when only one dictionary has the phrase result", async () => {
    apiGet.mockImplementation(async (url: string) => {
      if (url === "/api/dictionary/sources") {
        return {
          items: [
            {
              source_id: "free_ecdict",
              display_name: "Free ECDICT",
              kind: "free",
              status: "ready",
              capabilities: ["entry"],
            },
            {
              source_id: "free_wiktextract_en",
              display_name: "Wiktextract",
              kind: "free",
              status: "ready",
              capabilities: ["entry"],
            },
          ],
        };
      }
      if (
        url ===
        "/api/dictionary/sources/lookup/perverse%20incentives?source_id=free_ecdict&source_id=free_wiktextract_en"
      ) {
        return {
          results: [
            {
              source_id: "free_ecdict",
              found: false,
              entry: null,
            },
            {
              source_id: "free_wiktextract_en",
              found: true,
              entry: { headword: "perverse incentives" },
            },
          ],
        };
      }
      if (
        url ===
        "/api/dictionary/sources/lookup/incentives?source_id=free_ecdict&source_id=free_wiktextract_en"
      ) {
        return {
          results: [
            {
              source_id: "free_ecdict",
              found: true,
              entry: { headword: "incentives" },
            },
            {
              source_id: "free_wiktextract_en",
              found: true,
              entry: { headword: "incentives" },
            },
          ],
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    let hook!: ReturnType<typeof useWordExplainer>;

    function Harness() {
      hook = useWordExplainer({ logLookups: false });
      return null;
    }

    await act(async () => {
      create(<Harness />);
    });

    act(() => {
      hook.handleWordClick(
        "perverse incentives",
        "The system created perverse incentives.",
        "incentives",
      );
    });
    await act(async () => {
      await flushPromises();
    });

    expect(hook.inspectorData?.found).toBe(true);
    expect(hook.inspectorData?.word).toBe("perverse incentives");
    expect(
      hook.inspectorData?.sources.map((source) => [
        source.sourceId,
        source.entry?.headword,
      ]),
    ).toEqual([
      ["free_ecdict", "incentives"],
      ["free_wiktextract_en", "perverse incentives"],
    ]);
  });

  it("defaults to redistributable free dictionary sources before local sources", async () => {
    apiGet.mockImplementation(async (url: string) => {
      if (url === "/api/dictionary/sources") {
        return {
          items: [
            {
              source_id: "local_collins",
              display_name: "Collins",
              kind: "local",
              status: "ready",
              capabilities: ["entry"],
            },
            {
              source_id: "local_ldoce",
              display_name: "Longman",
              kind: "local",
              status: "ready",
              capabilities: ["entry"],
            },
            {
              source_id: "free_ecdict",
              display_name: "Free ECDICT",
              kind: "free",
              status: "ready",
              capabilities: ["entry"],
            },
            {
              source_id: "free_wiktextract_en",
              display_name: "Wiktextract",
              kind: "free",
              status: "ready",
              capabilities: ["entry"],
            },
          ],
        };
      }
      if (
        url ===
        "/api/dictionary/sources/lookup/clarity?source_id=free_ecdict&source_id=free_wiktextract_en"
      ) {
        return {
          results: [
            {
              source_id: "free_ecdict",
              found: true,
              entry: { headword: "clarity" },
            },
            {
              source_id: "free_wiktextract_en",
              found: false,
              entry: null,
            },
          ],
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    let hook!: ReturnType<typeof useWordExplainer>;

    function Harness() {
      hook = useWordExplainer({ logLookups: false });
      return null;
    }

    await act(async () => {
      create(<Harness />);
    });

    act(() => {
      hook.handleWordClick("Clarity", "Clarity matters.");
    });
    await act(async () => {
      await flushPromises();
    });

    expect(apiGet).toHaveBeenCalledWith(
      "/api/dictionary/sources/lookup/clarity?source_id=free_ecdict&source_id=free_wiktextract_en",
    );
    expect(apiGet).not.toHaveBeenCalledWith(
      expect.stringContaining("local_collins"),
    );
    expect(hook.inspectorData?.sources[0]?.sourceId).toBe("free_ecdict");
  });

  it("marks deferred dictionary lookups as inspecting before the timer fires", async () => {
    vi.useFakeTimers();
    let hook!: ReturnType<typeof useWordExplainer>;

    function Harness() {
      hook = useWordExplainer({
        deferDictionaryLookup: true,
        dictionaryLookupDelayMs: 350,
      });
      return null;
    }

    await act(async () => {
      create(<Harness />);
    });

    await act(async () => {
      hook.handleWordClick("Hello", "Hello from OCR.");
      await flushPromises();
    });

    expect(hook.isInspecting).toBe(true);
    expect(apiGet).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(350);
      await flushPromises();
    });

    expect(apiGet).toHaveBeenCalledWith(
      "/api/dictionary/sources/lookup/hello?source_id=free_ecdict",
    );
  });

  it("exposes definitions immediately but keeps history waiting for the lookup log", async () => {
    let finishLog!: (value: { id: number }) => void;
    apiGet.mockImplementation(async (url: string) => {
      if (url === "/api/dictionary/sources") {
        return {
          items: [
            {
              source_id: "free_ecdict",
              display_name: "Free ECDICT",
              kind: "free",
              status: "ready",
              capabilities: ["entry"],
            },
          ],
        };
      }
      if (
        url === "/api/dictionary/sources/lookup/hello?source_id=free_ecdict"
      ) {
        return {
          results: [
            {
              source_id: "free_ecdict",
              found: true,
              entry: {
                source_id: "free_ecdict",
                headword: "hello",
                definitions: [{ text: "hello" }],
              },
            },
          ],
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    apiPost.mockReturnValue(
      new Promise((resolve) => {
        finishLog = resolve;
      }),
    );
    let hook!: ReturnType<typeof useWordExplainer>;

    function Harness() {
      hook = useWordExplainer();
      return null;
    }

    await act(async () => {
      create(<Harness />);
    });

    await act(async () => {
      hook.handleWordClick("Hello", "Hello from OCR.");
      await flushPromises();
    });

    expect(hook.inspectorData?.found).toBe(true);
    expect(hook.isInspecting).toBe(true);

    await act(async () => {
      finishLog({ id: 100 });
      await flushPromises();
    });

    expect(hook.inspectorData?.found).toBe(true);
    expect(hook.isInspecting).toBe(false);
  });

  it("does not publish a held lookup receipt after local admission retires", async () => {
    let finishLog!: (value: { id: number }) => void;
    apiPost.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishLog = resolve;
        }),
    );
    const onLookupLogged = vi.fn();
    let hook!: ReturnType<typeof useWordExplainer>;
    function Harness() {
      hook = useWordExplainer({ onLookupLogged });
      return null;
    }
    await act(async () => {
      create(<Harness />);
    });
    await act(async () => {
      hook.handleWordClick("Hello", "Private account context.");
      await flushPromises();
    });
    expect(hook.isInspecting).toBe(true);
    authService.invalidateRuntime();
    await act(async () => {
      finishLog({ id: 1 });
      await flushPromises();
    });
    expect(onLookupLogged).not.toHaveBeenCalled();
    expect(apiPost).toHaveBeenCalledOnce();
  });

  it("uses freshly supplied adjacent context without starting a duplicate explanation stream", async () => {
    const streamExplanation = vi.fn().mockResolvedValue(undefined);
    let hook!: ReturnType<typeof useWordExplainer>;

    function Harness() {
      hook = useWordExplainer({ streamExplanation, logLookups: false });
      return null;
    }

    await act(async () => {
      create(<Harness />);
    });

    await act(async () => {
      hook.setExtraContext({
        prevSentence: "Obsession is motivation's poltergeist.",
        nextSentence: "The reason obsession is powerful is simple.",
      });
      hook.handleWordClick("toxic ex", "A toxic ex can be destructive.");
      await flushPromises();
    });

    expect(streamExplanation).toHaveBeenCalledTimes(1);
    expect(streamExplanation).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "toxic ex",
        sentence: "A toxic ex can be destructive.",
        prev_sentence: "Obsession is motivation's poltergeist.",
        next_sentence: "The reason obsession is powerful is simple.",
      }),
      expect.anything(),
    );
    const first = streamExplanation.mock.calls[0][1];
    const firstId = hook.explanationResponseId;
    expect(firstId).toEqual(expect.any(String));
    expect(first.responseId).toBe(firstId);
    await act(async () => {
      first.onChunk("First ");
      first.onChunk("response");
    });
    expect(hook.contextExplanation).toBe("First response");
    expect(hook.explanationResponseId).toBe(firstId);
    await act(async () => {
      hook.setExtraContext({
        prevSentence: "Different grounding.",
        nextSentence: null,
      });
      await flushPromises();
    });
    expect(streamExplanation).toHaveBeenCalledTimes(2);
    expect(hook.explainStyle).toBe("default");
    expect(hook.explanationResponseId).not.toBe(firstId);
    expect(hook.contextExplanation).toBe("");
    await act(async () => {
      first.onChunk("stale completion");
      first.onDone();
    });
    expect(hook.contextExplanation).toBe("");
    await act(async () => hook.closeInspector());
    expect(hook.explanationResponseId).toBeNull();
  });

  it("restores successful terminal explanation text through the same SQLite storage after runtime recreation", async () => {
    const streamExplanation = vi.fn((_payload, handlers) => {
      handlers.onChunk("Saved explanation");
      handlers.onDone();
    });
    let hook!: ReturnType<typeof useWordExplainer>;
    function Harness() {
      hook = useWordExplainer({ streamExplanation, logLookups: false });
      return null;
    }
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(<Harness />);
    });
    await act(async () => {
      hook.handleWordClick("Remember", "Remember this sentence.");
      await flushPromises();
    });
    expect(hook.contextExplanation).toBe("Saved explanation");
    expect(
      (
        await (
          await local.runtime.context()
        ).query({ collection: "generated-results", limit: 100 })
      ).records,
    ).toHaveLength(1);
    await act(async () => tree.unmount());
    fixtureCache.dispose();
    fixtureCache = new ClientReadCache(createMemoryCacheStorage());
    fixtureCache.setScope(scopeA);
    await local.rebind(fixtureCache);
    local.runtime.setAvailable(false);
    streamExplanation.mockImplementation(() => {
      throw new Error("provider offline");
    });
    await act(async () => {
      create(<Harness />);
    });
    await act(async () => {
      hook.handleWordClick("Remember", "Remember this sentence.");
      await flushPromises();
    });
    expect(hook.contextExplanation).toBe("Saved explanation");
    expect(hook.isExplaining).toBe(false);
    expect(streamExplanation).toHaveBeenCalledOnce();
  });

  it.each(["partial", "error"])(
    "does not persist a %s explanation, even if an error is followed by done",
    async (kind) => {
      const onActionFailure = vi.fn();
      const streamExplanation = vi.fn((_payload, handlers) => {
        handlers.onChunk("Partial explanation");
        if (kind === "error") {
          handlers.onError(new Error("private provider error"));
          handlers.onDone();
        }
      });
      let hook!: ReturnType<typeof useWordExplainer>;
      function Harness() {
        hook = useWordExplainer({
          streamExplanation,
          logLookups: false,
          onActionFailure,
        });
        return null;
      }
      await act(async () => {
        create(<Harness />);
      });
      await act(async () => {
        hook.handleWordClick("Remember", "Remember this sentence.");
        await flushPromises();
      });
      expect(hook.contextExplanation).toBe("Partial explanation");
      if (kind === "error")
        expect(onActionFailure).toHaveBeenCalledWith(
          expect.any(Error),
          "explanation",
        );
      expect(
        (
          await (
            await local.runtime.context()
          ).query({ collection: "generated-results", limit: 100 })
        ).records,
      ).toEqual([]);
    },
  );

  it("passes dictionary lookup origin into the explanation stream", async () => {
    const streamExplanation = vi.fn().mockResolvedValue(undefined);
    let hook!: ReturnType<typeof useWordExplainer>;

    function Harness() {
      hook = useWordExplainer({ streamExplanation, logLookups: false });
      return null;
    }

    await act(async () => {
      create(<Harness />);
    });

    await act(async () => {
      hook.handleWordClick(
        "bulk up",
        "Use extra vegetables to bulk up the omelette.",
        undefined,
        undefined,
        { sourceTerm: "bulk", relation: "phrasal_verb" },
      );
      await flushPromises();
    });

    expect(streamExplanation).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "bulk up",
        lookup_origin: {
          source_term: "bulk",
          relation: "phrasal_verb",
        },
      }),
      expect.anything(),
    );
  });

  it("keeps the legacy positional facade while creating a contextual session", async () => {
    let hook!: ReturnType<typeof useWordExplainer>;

    function Harness() {
      hook = useWordExplainer({ logLookups: false });
      return null;
    }

    await act(async () => {
      create(<Harness />);
    });
    await act(async () => {
      hook.handleWordClick("Opaque", "The rule was opaque.", undefined, {
        sourceType: "epub",
        sourceId: "article-1:2",
      });
      await flushPromises();
    });

    expect(hook.contextualLookupSession?.context).toMatchObject({
      target: { text: "opaque" },
      source: {
        type: "epub",
        id: "article-1:2",
        locator_id: "article-1:2",
      },
      selection: { sentence: "The rule was opaque." },
    });
  });

  it("freezes object input and cancels/reset the conversation on locator switch", async () => {
    const turns: Array<{
      request: ContextualLookupTurnRequest;
      handlers: ContextualLookupStreamHandlers;
      cleanup: ReturnType<typeof vi.fn>;
    }> = [];
    const contextualLookupStreamClient: ContextualLookupStreamClient = {
      streamTurn(request, handlers) {
        const cleanup = vi.fn();
        turns.push({ request, handlers, cleanup });
        return cleanup;
      },
    };
    const streamExplanation = vi.fn((_payload, handlers) => {
      handlers.onDone();
    });
    let hook!: ReturnType<typeof useWordExplainer>;

    function Harness() {
      hook = useWordExplainer({
        contextualLookupStreamClient,
        streamExplanation,
        logLookups: false,
      });
      return null;
    }

    await act(async () => {
      create(<Harness />);
    });
    await act(async () => {
      hook.openLookup({
        text: "opaque",
        sentence: "The first rule was opaque.",
        sceneKind: "reading",
        source: {
          sourceType: "epub",
          resourceId: "article-1",
          sourceId: "article-1:2",
        },
        location: { sentenceIndex: 2 },
      });
      await flushPromises();
    });
    const firstKey = hook.contextualLookupSession?.key;
    act(() => hook.conversation.actions.submit("What is the tone?"));
    expect(turns).toHaveLength(1);

    await act(async () => {
      hook.openLookup({
        text: "opaque",
        sentence: "The next rule was opaque.",
        sceneKind: "reading",
        source: {
          sourceType: "epub",
          resourceId: "article-1",
          sourceId: "article-1:3",
        },
        location: { sentenceIndex: 3 },
      });
      await flushPromises();
    });

    expect(turns[0].cleanup).toHaveBeenCalledTimes(1);
    expect(hook.contextualLookupSession?.key).not.toBe(firstKey);
    expect(hook.conversation.data.messages).toEqual([]);
  });

  it("does not create a follow-up session for a standalone lookup", async () => {
    let hook!: ReturnType<typeof useWordExplainer>;

    function Harness() {
      hook = useWordExplainer({ logLookups: false });
      return null;
    }

    await act(async () => {
      create(<Harness />);
    });
    await act(async () => {
      hook.handleWordClick("dictionary", "");
      await flushPromises();
    });

    expect(hook.contextualLookupSession).toBeNull();
    expect(hook.conversation.data.canSubmit).toBe(false);
  });

  it("emits ordered semantic observations and preserves mutation provenance after close", async () => {
    const observations: LookupObservation[] = [];
    const sessionIds = ["lookup-session-1", "lookup-session-2"];
    let hook!: ReturnType<typeof useWordExplainer>;

    function Harness() {
      hook = useWordExplainer({
        logLookups: false,
        createLookupSessionId: () => sessionIds.shift() || "lookup-fallback",
        onLookupObservation: (observation) => observations.push(observation),
      });
      return null;
    }

    await act(async () => {
      create(<Harness />);
    });
    await act(async () => {
      hook.openLookup({
        text: "Tenacious",
        sentence: "She remained tenacious.",
        sceneKind: "reading",
        source: {
          sourceType: "epub",
          resourceId: "book-1",
          sourceId: "book-1:2",
        },
        location: { sentenceIndex: 2 },
      });
      await flushPromises();
    });

    const recordOutcome = hook.recordLookupInteraction;
    act(() => {
      hook.recordLookupInteraction({ type: "pronunciation_requested" });
      hook.recordLookupInteraction({
        type: "section_viewed",
        section: "usages",
      });
      hook.changeExplainStyle("simple");
      hook.closeInspector();
    });
    act(() => {
      recordOutcome({
        type: "vocabulary_mastery_changed",
        mastered: true,
      });
    });

    expect(observations.map((item) => item.type)).toEqual([
      "pronunciation_requested",
      "section_viewed",
      "explanation_style_selected",
      "vocabulary_mastery_changed",
    ]);
    expect(observations.map((item) => item.sequence)).toEqual([1, 2, 3, 4]);
    expect(observations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          inspectorSessionId: "lookup-session-1",
          sceneKind: "reading",
          term: "tenacious",
          sourceType: "epub",
          resourceId: "book-1",
        }),
      ]),
    );
  });

  it("emits requested and terminal visualization observations", async () => {
    const observations: LookupObservation[] = [];
    const streamExplanation = vi.fn((_payload, handlers) => {
      handlers.onImagePrompt("A bounded image prompt");
      handlers.onDone();
    });
    apiPost
      .mockResolvedValueOnce({
        image_url: "/api/generated-images/opaque?context_hash=0123456789abcdef",
      })
      .mockRejectedValueOnce(new Error("provider unavailable"));
    let hook!: ReturnType<typeof useWordExplainer>;

    function Harness() {
      hook = useWordExplainer({
        logLookups: false,
        streamExplanation,
        createLookupSessionId: () => "lookup-session-visual",
        onLookupObservation: (observation) => observations.push(observation),
      });
      return null;
    }

    await act(async () => {
      create(<Harness />);
    });
    await act(async () => {
      hook.openLookup({
        text: "opaque",
        sentence: "The rule was opaque.",
        sceneKind: "reading",
      });
      await flushPromises();
    });
    await act(async () => {
      await hook.generateImage();
      await hook.generateImage();
    });

    expect(observations.map((item) => item.type)).toEqual([
      "visualization_requested",
      "visualization_completed",
      "visualization_requested",
      "visualization_failed",
    ]);
    expect(observations.at(-1)).toMatchObject({
      errorCode: "request_failed",
    });
  });

  it("keeps an in-flight visualization bound to its originating inspector", async () => {
    const observations: LookupObservation[] = [];
    let resolveImage!: (value: { image_url: string }) => void;
    apiPost.mockReturnValueOnce(
      new Promise<{ image_url: string }>((resolve) => {
        resolveImage = resolve;
      }),
    );
    const sessionIds = ["lookup-session-old", "lookup-session-new"];
    const streamExplanation = vi.fn((_payload, handlers) => {
      handlers.onImagePrompt("A bounded image prompt");
      handlers.onDone();
    });
    let hook!: ReturnType<typeof useWordExplainer>;

    function Harness() {
      hook = useWordExplainer({
        logLookups: false,
        streamExplanation,
        createLookupSessionId: () => sessionIds.shift() || "lookup-fallback",
        onLookupObservation: (observation) => observations.push(observation),
      });
      return null;
    }

    await act(async () => {
      create(<Harness />);
    });
    await act(async () => {
      hook.openLookup({
        text: "opaque",
        sentence: "The rule was opaque.",
        sceneKind: "reading",
      });
      await flushPromises();
    });
    let generation!: Promise<void>;
    act(() => {
      generation = hook.generateImage();
    });
    await act(async () => {
      hook.closeInspector();
      hook.openLookup({
        text: "lucid",
        sentence: "The explanation was lucid.",
        sceneKind: "reading",
      });
      await flushPromises();
    });
    await act(async () => {
      resolveImage({
        image_url: "/api/generated-images/opaque?context_hash=0123456789abcdef",
      });
      await generation;
    });

    expect(observations).toEqual([
      expect.objectContaining({
        type: "visualization_requested",
        inspectorSessionId: "lookup-session-old",
        sequence: 1,
      }),
    ]);
    expect(hook.lookupObservationContext?.inspectorSessionId).toBe(
      "lookup-session-new",
    );
    expect(hook.generatedImage).toBeNull();
  });

  const imagePath =
    "/api/generated-images/opaque?context_hash=0123456789abcdef";
  function deferredImage() {
    let resolve!: (value: { image_url: string }) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<{ image_url: string }>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }
  async function mountVisualization() {
    const cache = new ClientReadCache(createMemoryCacheStorage());
    cache.setScope(scopeA);
    await local.rebind(cache);
    const reader = createCachedDictionaryReader(cache, async () =>
      Response.json({ items: [] }),
    );
    const observations = vi.fn();
    let hook!: ReturnType<typeof useWordExplainer>;
    function Harness() {
      hook = useWordExplainer({
        dictionaryReader: reader,
        logLookups: false,
        createLookupSessionId: () => "reused-session-id",
        onLookupObservation: observations,
        streamExplanation: (_payload, handlers) => {
          handlers.onImagePrompt("Private provider prompt");
          handlers.onDone();
        },
      });
      return null;
    }
    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(<Harness />);
    });
    await act(async () => {
      hook.handleWordClick("opaque", "Private learning context");
    });
    return {
      get hook() {
        return hook;
      },
      cache,
      observations,
      unmount: async () => {
        await act(async () => renderer.unmount());
        cache.dispose();
      },
    };
  }

  it("claims duplicate generation before awaiting and keeps only the canonical path", async () => {
    const pending = deferredImage();
    apiPost.mockReturnValueOnce(pending.promise);
    const owner = await mountVisualization();
    try {
      let first!: Promise<void>;
      await act(async () => {
        first = owner.hook.generateImage();
        void owner.hook.generateImage();
      });
      expect(apiPost).toHaveBeenCalledTimes(1);
      expect(owner.hook.isGeneratingImage).toBe(true);
      expect(apiPost).toHaveBeenCalledWith(
        "/api/generated-images/generate",
        expect.objectContaining({ word: "opaque" }),
        { signal: expect.any(AbortSignal) },
      );
      await act(async () => {
        pending.resolve({ image_url: imagePath });
        await first;
      });
      expect(owner.hook.generatedImage).toBe(imagePath);
      expect(owner.hook.isGeneratingImage).toBe(false);
      expect(
        owner.observations.mock.calls.map(([event]) => event.type),
      ).toEqual(["visualization_requested", "visualization_completed"]);
      expect(JSON.stringify(owner.observations.mock.calls)).not.toContain(
        "Private provider prompt",
      );
      expect(JSON.stringify(owner.observations.mock.calls)).not.toContain(
        "Private learning context",
      );
    } finally {
      await owner.unmount();
    }
  });

  it.each(["close", "selection", "account", "unmount"])(
    "aborts on %s and rejects late completion, including reused inspector IDs",
    async (retirement) => {
      const pending = deferredImage();
      apiPost.mockReturnValueOnce(pending.promise);
      const owner = await mountVisualization();
      let generation!: Promise<void>;
      await act(async () => {
        generation = owner.hook.generateImage();
      });
      const oldAction = owner.hook.generateImage;
      const signal = apiPost.mock.calls[0][2].signal as AbortSignal;
      if (retirement === "unmount") await owner.unmount();
      else
        await act(async () => {
          if (retirement === "close") owner.hook.closeInspector();
          if (retirement === "selection")
            owner.hook.handleWordClick("lucid", "A new context");
          if (retirement === "account") {
            owner.cache.setScope(scopeB);
            owner.cache.setScope(scopeA);
          }
        });
      expect(signal.aborted).toBe(true);
      await act(async () => {
        pending.resolve({ image_url: imagePath });
        await generation;
        await oldAction();
      });
      expect(apiPost).toHaveBeenCalledTimes(1);
      expect(
        owner.observations.mock.calls.map(([event]) => event.type),
      ).toEqual(["visualization_requested"]);
      if (retirement !== "unmount") {
        expect(owner.hook.generatedImage).toBeNull();
        await owner.unmount();
      }
    },
  );

  it("cannot let retired errors or finally clear a newer attempt", async () => {
    const old = deferredImage();
    const next = deferredImage();
    apiPost.mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
    const owner = await mountVisualization();
    try {
      let oldWork!: Promise<void>;
      let nextWork!: Promise<void>;
      await act(async () => {
        oldWork = owner.hook.generateImage();
      });
      await act(async () => owner.hook.handleWordClick("lucid", "New context"));
      await act(async () => {
        nextWork = owner.hook.generateImage();
      });
      await act(async () => {
        old.reject(new Error("secret provider error"));
        await oldWork;
      });
      expect(owner.hook.isGeneratingImage).toBe(true);
      expect(
        owner.observations.mock.calls.map(([event]) => event.type),
      ).toEqual(["visualization_requested", "visualization_requested"]);
      await act(async () => {
        next.resolve({ image_url: imagePath });
        await nextWork;
      });
      expect(owner.hook.isGeneratingImage).toBe(false);
      expect(owner.hook.generatedImage).toBe(imagePath);
    } finally {
      await owner.unmount();
    }
  });

  it("rejects runtime ABA even before dictionary admission delivers a notification", async () => {
    const old = deferredImage();
    apiPost.mockReturnValueOnce(old.promise);
    const owner = await mountVisualization();
    try {
      let generation!: Promise<void>;
      await act(async () => {
        generation = owner.hook.generateImage();
      });
      authService.invalidateRuntime();
      authService.invalidateRuntime();
      await act(async () => {
        old.resolve({ image_url: imagePath });
        await generation;
      });
      expect(owner.hook.generatedImage).toBeNull();
      expect(
        owner.observations.mock.calls.map(([event]) => event.type),
      ).toEqual(["visualization_requested"]);
    } finally {
      await owner.unmount();
    }
  });

  it.each([
    "https://provider.test/private.png",
    "data:image/png;base64,private",
    imagePath + "&access_token=secret",
  ])("does not publish an untrusted generated result %s", async (image_url) => {
    apiPost.mockResolvedValueOnce({ image_url });
    const owner = await mountVisualization();
    try {
      await act(async () => owner.hook.generateImage());
      expect(owner.hook.generatedImage).toBeNull();
      expect(
        owner.observations.mock.calls.map(([event]) => event.type),
      ).toEqual(["visualization_requested", "visualization_failed"]);
    } finally {
      await owner.unmount();
    }
  });

  it("bounds generation, aborts the provider wait, and ignores a late result", async () => {
    vi.useFakeTimers();
    const pending = deferredImage();
    apiPost.mockReturnValueOnce(pending.promise);
    const owner = await mountVisualization();
    try {
      let generation!: Promise<void>;
      await act(async () => {
        generation = owner.hook.generateImage();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(90_000);
        await generation;
      });
      expect(apiPost.mock.calls[0][2].signal.aborted).toBe(true);
      expect(owner.hook.isGeneratingImage).toBe(false);
      await act(async () => pending.resolve({ image_url: imagePath }));
      expect(owner.hook.generatedImage).toBeNull();
      expect(
        owner.observations.mock.calls.map(([event]) => event.type),
      ).toEqual(["visualization_requested", "visualization_failed"]);
    } finally {
      await owner.unmount();
    }
  });

  it("projects contextual conversation telemetry through the lookup seam", async () => {
    const observations: LookupObservation[] = [];
    const turns: Array<{
      handlers: ContextualLookupStreamHandlers;
    }> = [];
    const contextualLookupStreamClient: ContextualLookupStreamClient = {
      streamTurn(_request, handlers) {
        turns.push({ handlers });
        return vi.fn();
      },
    };
    let hook!: ReturnType<typeof useWordExplainer>;

    function Harness() {
      hook = useWordExplainer({
        logLookups: false,
        contextualLookupStreamClient,
        createLookupSessionId: () => "lookup-session-1",
        onLookupObservation: (observation) => observations.push(observation),
      });
      return null;
    }

    await act(async () => {
      create(<Harness />);
    });
    await act(async () => {
      hook.openLookup({
        text: "opaque",
        sentence: "The rule was opaque.",
        sceneKind: "reading",
        source: { sourceType: "epub", resourceId: "book-1" },
      });
      await flushPromises();
    });
    act(() => hook.conversation.actions.submit("What tone does it have?"));
    expect(turns).toHaveLength(1);
    act(() => {
      turns[0].handlers.onEvent({ type: "chunk", content: "It is formal." });
      turns[0].handlers.onEvent({ type: "done" });
    });

    expect(observations.map((item) => item.type)).toEqual([
      "follow_up_submitted",
      "follow_up_completed",
    ]);
    expect(observations[1]).toMatchObject({
      inspectorSessionId: "lookup-session-1",
      turnIndex: 1,
      isRetry: false,
      responseChars: 13,
    });
  });
});
