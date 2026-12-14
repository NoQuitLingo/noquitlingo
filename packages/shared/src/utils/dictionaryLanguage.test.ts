import { describe, expect, it, vi } from "vitest";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import { lookupPronunciationCapability } from "../speech/lookupPronunciation";
import {
  createCachedDictionaryReader,
  observeDictionaryLookup,
  type DictionaryLookupState,
} from "./dictionaryLookupReader";

// Isolated manifest. Production input/configuration still cannot enable Spanish.
vi.mock("../../../language-core/src/generated", async (importOriginal) => {
  const { rules } =
    await importOriginal<
      typeof import("../../../language-core/src/generated")
    >();
  return { rules: { ...rules, enabled: ["en", "es"] } };
});

describe("language-scoped dictionary and speech resources", () => {
  it("keeps the same spelling and source ID separate and does not require a matching voice", async () => {
    const cache = new ClientReadCache(createMemoryCacheStorage());
    cache.setScope("https://server/account");
    const request = vi.fn(async (path: string) => {
      const url = new URL(path, "https://server");
      const headwordLanguage =
        url.searchParams.get("learning_language") ?? "en";
      const source = {
        source_id: "free_dictionary",
        display_name: "Definitions",
        status: "ready",
        format: "sqlite",
        artifact_version: 1,
        kind: "free",
        capabilities: ["entry"],
        headword_language: headwordLanguage,
        entry_languages: ["en"],
        pronunciation_languages: ["en"],
      };
      return Response.json(
        url.pathname.endsWith("/sources")
          ? {
              items: [source],
              runtime: {
                state: "ready",
                source_count: 1,
                queryable_source_count: 1,
              },
            }
          : {
              word: "pan",
              found: true,
              results: [
                {
                  source_id: source.source_id,
                  word: "pan",
                  found: true,
                  entry: {
                    source_id: source.source_id,
                    word: "pan",
                    headword: "pan",
                    language: headwordLanguage,
                    audio: [{ api_url: "/dict/audio/en.mp3" }],
                    definitions: [
                      {
                        text:
                          headwordLanguage === "en"
                            ? "a cooking utensil"
                            : "bread",
                      },
                    ],
                  },
                },
              ],
            },
      );
    });
    const reader = createCachedDictionaryReader(cache, request);
    async function lookup(learningLanguage: string) {
      const settled = Promise.withResolvers<DictionaryLookupState>();
      const owner = observeDictionaryLookup({
        word: "pan",
        reader,
        learningLanguage,
        explanationLocale: "en-US",
        onChange: (state) => {
          if (!state.pending) settled.resolve(state);
        },
        onScopeRetired: () => settled.reject(new Error("Scope retired")),
      });
      try {
        return (await settled.promise).data?.sources[0]?.entry;
      } finally {
        owner.dispose();
      }
    }
    try {
      const english = await lookup("en");
      expect(english?.definitions[0].text).toBe("a cooking utensil");
      expect(english?.audio).toHaveLength(1);
      const spanish = await lookup("es");
      expect(spanish?.definitions[0].text).toBe("bread");
      expect(spanish?.audio).toEqual([]);
      expect(
        lookupPronunciationCapability("es", "client", "eleanor").reason,
      ).toBe("missing_resource");
      expect(
        lookupPronunciationCapability("es", "server", "eleanor").reason,
      ).toBe("missing_resource");
    } finally {
      cache.dispose();
    }
  });
});
