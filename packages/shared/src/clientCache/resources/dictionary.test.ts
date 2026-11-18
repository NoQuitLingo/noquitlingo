import { describe, expect, it, vi } from "vitest";
import { ClientReadCache } from "../clientReadCache";
import { createMemoryCacheStorage } from "../memoryStorage";
import { createCacheKey } from "../identity";
import { CLIENT_CACHE_LIMITS } from "../policies";
import { toDictionaryDisplayEntry } from "../../utils/dictionaryDisplay";
import {
  dictionaryLookupResource,
  dictionarySourcesResource,
  projectDictionaryLookup,
  projectDictionarySources,
} from "./dictionary";

const source = {
  source_id: "free_dictionary",
  display_name: "Dictionary",
  kind: "free",
  format: "sqlite",
  status: "ready",
  capabilities: ["entry"],
  artifact_version: 1,
  translation_languages: [],
  is_synthetic: false,
  license: { name: "Open", url: "https://license.test", redistributable: true },
};
const sources = {
  items: [source],
  runtime: {
    state: "ready",
    source_count: 1,
    queryable_source_count: 1,
    issues: [],
  },
};
const lookup = {
  word: "learn",
  found: true,
  results: [
    {
      source_id: source.source_id,
      word: "learn",
      found: true,
      artifact_version: 1,
      source_record_hash: "abc123",
      coverage: { raw_html: "private audit" },
      entry: {
        source_id: source.source_id,
        word: "learn",
        headword: "learn",
        language: "en",
        pronunciations: [
          {
            value: "lɜːn",
            region: "uk",
            audio: {
              api_url:
                "/api/dictionary/sources/free_dictionary/resource?path=learn.mp3",
              original_path: "E:/private/audio",
            },
          },
        ],
        forms: [
          {
            form: "learned",
            tags: ["past"],
            metadata: { source_path: "private" },
          },
        ],
        senses: [
          {
            index: 1,
            part_of_speech: "verb",
            definitions: [{ text: "gain knowledge" }],
            examples: [
              {
                text: "We learn.",
                metadata: { grammar_pattern: "verb", raw_html: "private" },
              },
            ],
            note: {
              text: "Usage note",
              examples: [{ text: "Keep learning." }],
            },
            metadata: { domain: "education", source_path: "private" },
          },
        ],
        phrases: [
          {
            phrase: "learn by heart",
            type: "phrase",
            definitions: [{ text: "memorize" }],
          },
        ],
        assets: [
          {
            type: "image",
            api_url: "https://image.test?signature=private",
            original_path: "private",
          },
        ],
        links: [
          {
            type: "entry",
            target: "study",
            href: "entry://study",
            metadata: { token: "private" },
          },
        ],
        metadata: {
          source: "ecdict",
          audit_html: "private",
          access_token: "private",
        },
        raw_html: "private",
      },
    },
  ],
};
const options = { signal: new AbortController().signal, validators: {} };

describe("bounded canonical dictionary representations", () => {
  it("retains rendered definitions, notes, morphology and approved audio without compiler metadata or signed assets", () => {
    const data = projectDictionaryLookup(lookup);
    expect(JSON.stringify(data)).not.toContain("private");
    const display = toDictionaryDisplayEntry(data.results[0].entry)!;
    expect(display.headword).toBe("learn");
    expect(display.pronunciation_uk).toBe("lɜːn");
    expect(display.audio_uk?.api_url).toContain("path=learn.mp3");
    expect(display.inflections).toEqual([
      expect.objectContaining({ form: "learned" }),
    ]);
    expect(display.senses[0]).toMatchObject({
      definition: "gain knowledge",
      note: "Usage note",
      domain: "education",
    });
    expect(display.phrases[0].phrase).toBe("learn by heart");
    const resource = dictionaryLookupResource(vi.fn(), "learn", [
      source.source_id,
    ]);
    expect(resource.validate(data)).toBe(true);
    expect(resource.validate({ ...data, raw_error: "private" })).toBe(false);
    expect(
      resource.validate({
        ...data,
        results: [{ ...data.results[0], found: false }],
      }),
    ).toBe(false);
  });

  it("keeps sources and artifact format versions without caching server diagnostic payloads", () => {
    const data = projectDictionarySources({
      ...sources,
      token: "private",
      runtime: { ...sources.runtime, issues: [{ code: "private detail" }] },
    });
    expect(data.items[0]).toEqual(source);
    expect(data.runtime).toEqual(sources.runtime);
    expect(dictionarySourcesResource(vi.fn()).validate(data)).toBe(true);
    expect(() =>
      projectDictionarySources({ ...sources, items: [source, source] }),
    ).toThrow();
  });

  it("uses exact terms and canonical source selections in keys and accepts a conditional update even when artifact_version stays 1", async () => {
    const request = vi.fn(async () =>
      Response.json(lookup, { headers: { ETag: '"new-record"' } }),
    );
    const resource = dictionaryLookupResource(request, "learn", [
      source.source_id,
    ]);
    const result = await resource.fetch({
      ...options,
      validators: { etag: '"old-record"' },
    });
    expect(result).toMatchObject({
      status: "modified",
      etag: '"new-record"',
      data: {
        results: [{ artifact_version: 1, source_record_hash: "abc123" }],
      },
    });
    expect(request).toHaveBeenCalledWith(
      "/api/dictionary/sources/lookup/learn?source_id=free_dictionary&retained_result=true",
      expect.objectContaining({ headers: { "If-None-Match": '"old-record"' } }),
    );
    const key = (word: string, ids?: string[]) =>
      createCacheKey(dictionaryLookupResource(request, word, ids));
    expect(key("learn")).not.toBe(key("learn", [source.source_id]));
    expect(key("learn")).not.toBe(key("learned"));
    expect(key("learn", ["free_dictionary", "local_dictionary"])).toBe(
      key("learn", ["local_dictionary", "free_dictionary", "free_dictionary"]),
    );
    expect(key("learn")).toBe(key("learn", []));
  });

  it("rejects mismatched terms, foreign sources and found entries with a different identity", async () => {
    const resource = dictionaryLookupResource(
      async () => Response.json({ ...lookup, word: "other" }),
      "learn",
      [source.source_id],
    );
    await expect(resource.fetch(options)).rejects.toMatchObject({
      code: "invalid-response",
    });
    const projected = projectDictionaryLookup(lookup);
    expect(
      dictionaryLookupResource(vi.fn(), "learn", ["local_dictionary"]).validate(
        projected,
      ),
    ).toBe(false);
    expect(() =>
      projectDictionaryLookup({
        ...lookup,
        results: [
          {
            ...lookup.results[0],
            entry: {
              ...lookup.results[0].entry,
              source_id: "local_dictionary",
            },
          },
        ],
      }),
    ).toThrow();
  });

  it("retains legitimate bounded misses and never turns a transient source outage into an empty authoritative catalogue", async () => {
    const missing = {
      word: "missing",
      found: false,
      results: [
        {
          source_id: source.source_id,
          word: "missing",
          found: false,
          entry: null,
        },
      ],
    };
    expect(
      dictionaryLookupResource(vi.fn(), "missing", [source.source_id]).validate(
        projectDictionaryLookup(missing),
      ),
    ).toBe(true);
    const unavailable = {
      items: [],
      runtime: {
        state: "unavailable",
        source_count: 0,
        queryable_source_count: 0,
        issues: [],
      },
    };
    const resource = dictionarySourcesResource(async () =>
      Response.json(unavailable),
    );
    expect(resource.validate(projectDictionarySources(unavailable))).toBe(
      false,
    );
    await expect(resource.fetch(options)).rejects.toMatchObject({
      code: "unavailable",
    });
  });

  it("restores a prior process's entry before a held validation, honors its absolute display limit, and never crosses accounts", async () => {
    const storage = createMemoryCacheStorage();
    let now = 1_000;
    const cache = new ClientReadCache(storage, { now: () => now });
    cache.setScope("server-a/account-a");
    await cache.read(
      dictionaryLookupResource(async () => Response.json(lookup), "learn"),
    );
    const next = new ClientReadCache(storage, { now: () => now });
    next.setScope("server-a/account-a");
    now += CLIENT_CACHE_LIMITS.domains.dictionary.freshMs + 1;
    let release!: (response: Response) => void;
    const request = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    const onCached = vi.fn();
    const reading = next.read(dictionaryLookupResource(request, "learn"), {
      onCached,
    });
    await vi.waitFor(() => expect(onCached).toHaveBeenCalledTimes(1));
    expect(onCached.mock.calls[0][0].data.word).toBe("learn");
    release(new Response(null, { status: 503 }));
    expect(await reading).toMatchObject({
      source: "disk",
      refreshFailed: true,
    });
    now += CLIENT_CACHE_LIMITS.domains.dictionary.displayMs;
    await expect(
      next.read(
        dictionaryLookupResource(
          async () => new Response(null, { status: 503 }),
          "learn",
        ),
      ),
    ).rejects.toMatchObject({ code: "unavailable" });
    next.setScope("server-a/account-b");
    onCached.mockClear();
    await expect(
      next.read(
        dictionaryLookupResource(
          async () => new Response(null, { status: 503 }),
          "learn",
        ),
        { onCached },
      ),
    ).rejects.toMatchObject({ code: "unavailable" });
    expect(onCached).not.toHaveBeenCalled();
    cache.dispose();
    next.dispose();
  });
});
