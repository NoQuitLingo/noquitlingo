import { describe, expect, it } from "vitest";
import { cacheGenerationScope, cacheInvalidationScopes } from "./generations";
import { createCacheKey, createCacheScope } from "./identity";

const key = (domain: "navigation" | "statistics") =>
  createCacheKey({ domain, id: "test", representation: "test-v1" });

describe("native-safe cache generation identities", () => {
  it("uses a canonical printable namespace with lossless Unicode and control-character identities", () => {
    const scopes = [
      "alice",
      "学习者😀",
      '\0"\\\n',
      "literal\\u0000",
      "é",
      "e\u0301",
      "\ud800",
    ].map((account) =>
      createCacheScope("https://example.test/deploy", account),
    );
    const tombstones = scopes.flatMap((scope) =>
      ["navigation", "statistics"].map((domain) => {
        const encoded = cacheGenerationScope(
          scope,
          key(domain as "navigation" | "statistics"),
        );
        expect(encoded).toMatch(/^[\x20-\x7e]+$/);
        expect(JSON.parse(encoded)).toEqual([
          "client-cache-domain-v2",
          scope,
          domain,
        ]);
        expect(encoded.split("\0", 1)[0]).toBe(encoded);
        expect(scopes).not.toContain(encoded);
        return encoded;
      }),
    );
    expect(new Set(tombstones).size).toBe(tombstones.length);
  });

  it("keeps invalidation targets exact and retains conservative fencing for opaque keys", () => {
    const scope = createCacheScope("https://example.test/deploy", "alice");
    const navigation = cacheGenerationScope(scope, key("navigation"));
    const statistics = cacheGenerationScope(scope, key("statistics"));
    expect(
      cacheInvalidationScopes(scope, ["statistics", "statistics"]),
    ).toEqual([scope, statistics]);
    expect(cacheInvalidationScopes(scope, ["statistics"])).not.toContain(
      navigation,
    );
    expect(cacheInvalidationScopes(scope)).toContain(navigation);
    expect(cacheGenerationScope(scope, "legacy-opaque-key")).toBe(scope);
  });
});
