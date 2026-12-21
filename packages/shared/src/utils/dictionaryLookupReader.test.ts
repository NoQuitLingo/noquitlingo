import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { focusManager } from "@tanstack/react-query";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import {
  dictionaryLookupResource,
  dictionarySourcesResource,
} from "../clientCache/resources/dictionary";
import { CLIENT_CACHE_LIMITS } from "../clientCache/policies";
import {
  createCachedDictionaryReader,
  observeDictionaryLookup,
  type DictionaryLookupState,
} from "./dictionaryLookupReader";

const source = (id = "free_dictionary") => ({
  source_id: id,
  display_name: id,
  kind: "free",
  format: "sqlite",
  status: "ready",
  capabilities: ["entry"],
  artifact_version: 1,
  license: { redistributable: true },
});
const catalogue = (id = "free_dictionary") => ({
  items: [source(id)],
  runtime: {
    state: "ready" as const,
    source_count: 1,
    queryable_source_count: 1,
    issues: [],
  },
});
const lookup = (
  word: string,
  definition = "old definition",
  id = "free_dictionary",
  found = true,
) => ({
  word,
  found,
  results: [
    {
      source_id: id,
      word,
      found,
      entry: found
        ? {
            source_id: id,
            word,
            headword: word,
            language: "en",
            definitions: [{ text: definition }],
          }
        : null,
    },
  ],
});
const flush = async () => {
  for (let i = 0; i < 80; i++) await Promise.resolve();
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
let cleanup: (() => void)[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(10_000);
  focusManager.setFocused(true);
});
afterEach(() => {
  cleanup.reverse().forEach((dispose) => dispose());
  cleanup = [];
  focusManager.setFocused(undefined);
  vi.useRealTimers();
});
async function setup(words = ["learn"]) {
  const storage = createMemoryCacheStorage();
  const warm = new ClientReadCache(storage);
  warm.setScope("https://server/account-a");
  await warm.read(
    dictionarySourcesResource(async () => Response.json(catalogue())),
  );
  for (const word of words)
    await warm.read(
      dictionaryLookupResource(async () => Response.json(lookup(word)), word, [
        "free_dictionary",
      ]),
    );
  warm.dispose();
  const cache = new ClientReadCache(storage);
  cache.setScope("https://server/account-a");
  cleanup.push(() => cache.dispose());
  const sourceRead = deferred<Response>();
  const termRead = deferred<Response>();
  const request = vi.fn((path: string) =>
    path === "/api/dictionary/sources" ? sourceRead.promise : termRead.promise,
  );
  let state: DictionaryLookupState = { data: null, pending: true };
  const retired = vi.fn();
  const start = (word = words[0], keyWord?: string) => {
    const owner = observeDictionaryLookup({
      reader: createCachedDictionaryReader(cache, request),
      word,
      keyWord,
      sourceIds: undefined,
      onChange: (value) => {
        state = value;
      },
      onScopeRetired: retired,
    });
    cleanup.push(() => owner.dispose());
    return owner;
  };
  return {
    cache,
    request,
    sourceRead,
    termRead,
    start,
    retired,
    state: () => state,
  };
}
describe("visible dictionary lookup owner", () => {
  it.each([null, "es"])(
    "never consults English catalogs for unsupported material (%s)",
    (learningLanguage) => {
      const reader = { sources: vi.fn(), lookup: vi.fn() };
      const onChange = vi.fn();
      const owner = observeDictionaryLookup({
        reader,
        learningLanguage,
        word: "pan",
        onChange,
        onScopeRetired: vi.fn(),
      });
      owner.retry();
      expect(reader.sources).not.toHaveBeenCalled();
      expect(reader.lookup).not.toHaveBeenCalled();
      expect(onChange).toHaveBeenCalledWith(
        expect.objectContaining({
          pending: false,
          data: expect.objectContaining({
            dictionaryReason: "unsupported_language",
          }),
        }),
      );
      owner.dispose();
    },
  );
  it("keeps standalone queries exact and does not replay them on focus", async () => {
    const sources = vi.fn(async () => ({ data: catalogue() }));
    const read = vi.fn(async (word: string) => ({
      data: lookup(word, "", "free_dictionary", false),
    }));
    const changes = vi.fn();
    const owner = observeDictionaryLookup({
      reader: { sources, lookup: read },
      word: "in spite of",
      keyWord: "spite",
      exactQuery: true,
      refreshOnLifecycle: false,
      onChange: changes,
      onScopeRetired: vi.fn(),
    });
    cleanup.push(() => owner.dispose());
    await flush();
    expect(read.mock.calls.map(([word]) => word)).toEqual(["in spite of"]);
    expect(changes.mock.lastCall?.[0]).toMatchObject({
      data: { word: "in spite of", found: false },
      pending: false,
    });
    vi.setSystemTime(Date.now() + 31_000);
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await flush();
    expect(sources).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it.each(["warm", "cold"])(
    "applies the selected source order to a %s cached result without rewriting it",
    async (lifecycle) => {
      const storage = createMemoryCacheStorage();
      const warm = new ClientReadCache(storage);
      warm.setScope("https://server/account-a");
      cleanup.push(() => warm.dispose());
      const ids = ["free_alpha", "free_beta"];
      await warm.read(
        dictionarySourcesResource(async () =>
          Response.json({ ...catalogue(), items: ids.map(source) }),
        ),
      );
      const request = vi.fn(async () =>
        Response.json({
          word: "learn",
          found: true,
          results: ids.flatMap((id) => lookup("learn", id, id).results),
        }),
      );
      const resource = dictionaryLookupResource(request, "learn", ids);
      await warm.read(resource);
      request.mockClear();
      const cache = lifecycle === "cold" ? new ClientReadCache(storage) : warm;
      if (lifecycle === "cold") {
        warm.dispose();
        cache.setScope("https://server/account-a");
        cleanup.push(() => cache.dispose());
      }
      const changes = vi.fn();
      const owner = observeDictionaryLookup({
        reader: createCachedDictionaryReader(cache, request),
        word: "learn",
        sourceIds: [...ids].reverse(),
        onChange: changes,
        onScopeRetired: vi.fn(),
      });
      cleanup.push(() => owner.dispose());
      await flush();
      const visible = changes.mock.lastCall?.[0].data;
      expect(
        visible.sources.map((item: { sourceId: string }) => item.sourceId),
      ).toEqual([...ids].reverse());
      expect(visible.sources[0].entry.definitions[0].text).toBe("free_beta");
      expect(
        (await cache.read(resource)).data.results.map((item) => item.source_id),
      ).toEqual(ids);
      expect(request).not.toHaveBeenCalled();
    },
  );

  it("starts restored term reads while source validation is held and accepts new text without waiting for it", async () => {
    const fixture = await setup();
    vi.setSystemTime(
      Date.now() + CLIENT_CACHE_LIMITS.domains.dictionary.freshMs + 1,
    );
    fixture.start();
    await flush();
    expect(fixture.state()).toMatchObject({
      data: { found: true },
      pending: true,
    });
    expect(fixture.state().data?.sources[0].entry?.definitions[0].text).toBe(
      "old definition",
    );
    expect(fixture.request).toHaveBeenCalledTimes(2);
    fixture.termRead.resolve(Response.json(lookup("learn", "new definition")));
    await flush();
    expect(fixture.state().data?.sources[0].entry?.definitions[0].text).toBe(
      "new definition",
    );
    expect(fixture.state().pending).toBe(true);
    fixture.sourceRead.resolve(Response.json(catalogue()));
    await flush();
    expect(fixture.state().pending).toBe(false);
  });

  it("withdraws removed source content immediately and ignores its late response while loading the new selection", async () => {
    const fixture = await setup();
    vi.setSystemTime(
      Date.now() + CLIENT_CACHE_LIMITS.domains.dictionary.freshMs + 1,
    );
    const newTerm = deferred<Response>();
    fixture.request.mockImplementation((path) =>
      path === "/api/dictionary/sources"
        ? fixture.sourceRead.promise
        : path.includes("free_replacement")
          ? newTerm.promise
          : fixture.termRead.promise,
    );
    fixture.start();
    await flush();
    expect(fixture.state().data?.found).toBe(true);
    fixture.sourceRead.resolve(Response.json(catalogue("free_replacement")));
    await flush();
    expect(fixture.state().data).toBeNull();
    fixture.termRead.resolve(
      Response.json(lookup("learn", "late retired source")),
    );
    await flush();
    expect(fixture.state().data).toBeNull();
    newTerm.resolve(
      Response.json(lookup("learn", "new source", "free_replacement")),
    );
    await flush();
    expect(fixture.state().data?.sources[0].sourceId).toBe("free_replacement");
  });

  it("withdraws a forbidden entry, blocks focus/denial retry loops, and permits an explicit read-only retry", async () => {
    const fixture = await setup();
    vi.setSystemTime(
      Date.now() + CLIENT_CACHE_LIMITS.domains.dictionary.freshMs + 1,
    );
    const owner = fixture.start();
    await flush();
    fixture.termRead.resolve(new Response(null, { status: 403 }));
    await flush();
    expect(fixture.state().data).toMatchObject({
      found: false,
      dictionaryState: "unavailable",
    });
    const count = fixture.request.mock.calls.length;
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await flush();
    expect(fixture.request).toHaveBeenCalledTimes(count);
    fixture.request.mockImplementation(async (path) =>
      Response.json(
        path === "/api/dictionary/sources"
          ? catalogue()
          : lookup("learn", "restored"),
      ),
    );
    owner.retry();
    await flush();
    expect(fixture.state()).toMatchObject({
      data: { found: true },
      pending: false,
    });
  });

  it("retires an ABA-switched owner instead of reopening the old term in the new account", async () => {
    const fixture = await setup();
    vi.setSystemTime(
      Date.now() + CLIENT_CACHE_LIMITS.domains.dictionary.freshMs + 1,
    );
    const owner = fixture.start();
    await flush();
    fixture.cache.setScope("https://server/account-b");
    fixture.cache.setScope("https://server/account-a");
    fixture.termRead.resolve(Response.json(lookup("learn", "late")));
    fixture.sourceRead.resolve(Response.json(catalogue()));
    await flush();
    expect(fixture.state().data).toBeNull();
    expect(fixture.retired).toHaveBeenCalledTimes(1);
    const count = fixture.request.mock.calls.length;
    owner.retry();
    await flush();
    expect(fixture.request).toHaveBeenCalledTimes(count);
  });

  it("shows restored phrases without waiting for validation and preserves per-source keyword fallback", async () => {
    const fixture = await setup(["learn by heart", "learn"]);
    vi.setSystemTime(
      Date.now() + CLIENT_CACHE_LIMITS.domains.dictionary.freshMs + 1,
    );
    fixture.start("learn by heart", "learn");
    await flush();
    expect(fixture.state().data?.word).toBe("learn by heart");
    expect(fixture.state().data?.found).toBe(true);
    expect(fixture.request).toHaveBeenCalledTimes(3);
  });

  it("does not let an unavailable background validation extend the display lease", async () => {
    const fixture = await setup();
    vi.setSystemTime(
      Date.now() + CLIENT_CACHE_LIMITS.domains.dictionary.displayMs - 1_000,
    );
    fixture.request.mockImplementation(
      async () => new Response(null, { status: 503 }),
    );
    fixture.start();
    await flush();
    expect(fixture.state().data).toMatchObject({
      found: true,
      refreshFailed: true,
    });
    await vi.advanceTimersByTimeAsync(1_001);
    await flush();
    expect(fixture.state().data).toMatchObject({
      found: false,
      dictionaryState: "unavailable",
    });
  });

  it("invalidates visible data on a dictionary mutation but not on learning/logging writes, and ignores work after disposal", async () => {
    const fixture = await setup();
    const owner = fixture.start();
    await flush();
    expect(fixture.request).not.toHaveBeenCalled();
    await fixture.cache.invalidate(["statistics"]);
    await flush();
    expect(fixture.state().data?.found).toBe(true);
    await fixture.cache.invalidate(["dictionary"]);
    await flush();
    expect(fixture.state().data).toBeNull();
    owner.dispose();
    fixture.sourceRead.resolve(Response.json(catalogue()));
    fixture.termRead.resolve(Response.json(lookup("learn", "after disposal")));
    await flush();
    expect(fixture.state().data).toBeNull();
  });
});
