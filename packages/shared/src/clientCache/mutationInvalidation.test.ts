import { describe, expect, it, vi } from "vitest";
import { publishApiMutation, type ApiMutation } from "@lumoralingo/api";
import {
  bindClientCacheMutations,
  cacheDomainsForMutation,
} from "./mutationInvalidation";
import { ClientReadCache } from "./clientReadCache";
import { createMemoryCacheStorage } from "./memoryStorage";

describe("explicit mutation to cache-domain map", () => {
  it.each([
    ["PUT", "/api/content/progress", "user-state-preview"],
    ["POST", "/api/content/progress/replay", "statistics"],
    ["POST", "/api/content/activity", "statistics"],
    ["POST", "/api/podcast/session/ingest-v2", "statistics"],
    ["PUT", "/api/content/audiobook/book/progress", "user-state-preview"],
    ["POST", "/api/reading-review/sessions/3/complete", "review-preview"],
    ["POST", "/api/content-review/podcast/5/enqueue", "review-preview"],
    ["POST", "/api/sentence-study/record", "review-preview"],
    ["POST", "/api/podcast/subscribe", "podcast-catalog"],
    ["DELETE", "/api/podcast/feed/42", "navigation"],
    ["POST", "/api/podcast/opml/import/stream", "podcast-catalog"],
    ["POST", "/api/content/library-collections/ai/pending/apply", "navigation"],
    ["POST", "/api/content/index/refresh", "reading-core"],
    ["POST", "/api/content/uploads", "reading-core"],
    ["POST", "/api/content/uploads/sessions/session-1/complete", "player-core"],
    ["DELETE", "/api/content/library-entries/reading/book-7", "navigation"],
    ["DELETE", "/api/content/library-entries/comic/comic-7", "visual-content"],
    ["DELETE", "/api/content/library-entries/audiobook/audio-7", "player-core"],
    ["POST", "/api/shelf/items/175/prepare-mode", "visual-content"],
    ["POST", "/api/shelf/items/175/download", "player-core"],
    ["DELETE", "/api/downloads/175", "navigation"],
    ["POST", "/api/content/ocr/jobs", "ocr-result"],
    ["POST", "/api/content/ocr/scan", "ocr-result"],
    ["POST", "/api/dictionary/local-imports/jobs", "dictionary"],
    ["PATCH", "/api/settings/preferences", "dictionary"],
    ["POST", "/api/analytics/events/batch", "statistics"],
    ["PUT", "/api/voice-session/heartbeat", "statistics"],
    ["POST", "/api/voice-session/end", "statistics"],
  ])("maps %s %s to its read model", (method, path, domain) => {
    expect(
      cacheDomainsForMutation({
        method: method as ApiMutation["method"],
        path,
      }),
    ).toContain(domain);
  });

  it.each([
    "/api/podcast/episodes/batch",
    "/api/shelf/items/175/open",
    "/api/podcast/preview",
    "/api/content/library-collections/ai/preview",
    "/api/dictionary/lookup",
    "/api/sentence-study/detect-collocations",
    "/api/unknown",
    "/api/voice-session/start",
    "/api/voice-session/heartbeat",
  ])(
    "does not confuse a query or generation call with a read-model mutation: %s",
    (path) => {
      expect(cacheDomainsForMutation({ method: "POST", path })).toEqual([]);
    },
  );

  it("keeps audiobook upload completion out of Reading-only cache domains", () => {
    const domains = cacheDomainsForMutation({
      method: "POST",
      path: "/api/content/uploads/sessions/session-1/complete",
    });
    expect(domains).toEqual([
      "navigation",
      "player-core",
      "user-state-preview",
    ]);
    expect(domains).not.toContain("reading-core");
  });

  it("clears unmounted data in the original account without clearing the new account", async () => {
    const storage = createMemoryCacheStorage();
    const cache = new ClientReadCache(storage);
    const resource = {
      domain: "navigation" as const,
      representation: "test-v1",
      id: "home",
      validate: (value: unknown): value is string => typeof value === "string",
      fetch: async () => ({ status: "modified" as const, data: "saved" }),
    };
    cache.setScope("account-a");
    await cache.read(resource);
    cache.setScope("account-b");
    await cache.read(resource);
    const remove = bindClientCacheMutations(cache);
    try {
      publishApiMutation("account-a", "POST", "/api/podcast/subscribe");
      await vi.waitFor(async () =>
        expect((await storage.usage("account-a")).entries).toBe(0),
      );
      expect((await storage.usage("account-b")).entries).toBe(1);
      expect(cache.getScope()).toBe("account-b");
    } finally {
      remove();
      cache.dispose();
    }
  });

  it("uses refresh hints for migrated catalog edits and leaves journal-owned changes to their owners", async () => {
    const cache = new ClientReadCache(createMemoryCacheStorage());
    const refresh = vi.spyOn(cache, "refreshScope").mockResolvedValue(true);
    const invalidate = vi
      .spyOn(cache, "invalidateScope")
      .mockResolvedValue(true);
    const remove = bindClientCacheMutations(cache, { localRecords: true });
    try {
      publishApiMutation("account-a", "POST", "/api/content/index/refresh");
      publishApiMutation(
        "account-a",
        "DELETE",
        "/api/content/library-entries/reading/book-7",
      );
      publishApiMutation("account-a", "DELETE", "/api/podcast/feed/42");
      expect(refresh).toHaveBeenCalledTimes(3);
      expect(invalidate).not.toHaveBeenCalled();
      for (const [method, path] of [
        ["PUT", "/api/vocabulary/mastery"],
        ["PATCH", "/api/settings/preferences"],
        ["POST", "/api/settings/wordbooks/local-command"],
        ["POST", "/api/podcast/local-list-command"],
        ["POST", "/api/content/notes/local-command"],
        ["POST", "/api/learning/local/evidence"],
        ["POST", "/api/podcast-review/local/evidence"],
      ])
        publishApiMutation("account-a", method, path);
      expect(refresh).toHaveBeenCalledTimes(3);
      expect(invalidate).not.toHaveBeenCalled();
      publishApiMutation(
        "account-a",
        "DELETE",
        "/api/dictionary/sources/custom",
      );
      expect(invalidate).toHaveBeenCalledExactlyOnceWith("account-a", [
        "dictionary",
      ]);
    } finally {
      remove();
      cache.dispose();
    }
  });

  it("keeps audiobook progress out of the retained library state while still refreshing statistics", () => {
    const cache = new ClientReadCache(createMemoryCacheStorage());
    const refresh = vi.spyOn(cache, "refreshScope").mockResolvedValue(true);
    const remove = bindClientCacheMutations(cache, { localRecords: true });
    try {
      publishApiMutation(
        "account-a",
        "PUT",
        "/api/content/audiobook/book/progress",
      );
      expect(refresh).toHaveBeenCalledExactlyOnceWith("account-a", [
        "statistics",
      ]);
      publishApiMutation(
        "account-a",
        "POST",
        "/api/content/library-collections/ai/pending/apply",
      );
      expect(refresh).toHaveBeenLastCalledWith("account-a", [
        "navigation",
        "user-state-preview",
      ]);
    } finally {
      remove();
      cache.dispose();
    }
  });

  it("does not treat OCR reads or nonexistent artifact routes as mutations", () => {
    expect(
      cacheDomainsForMutation({
        method: "POST",
        path: "/api/content/ocr/artifacts",
      }),
    ).toEqual([]);
    expect(
      cacheDomainsForMutation({
        method: "DELETE",
        path: "/api/content/ocr/jobs",
      }),
    ).toEqual([]);
  });
});
