import { authService } from "@noquitlingo/api";
import { afterEach, describe, expect, it } from "vitest";

import {
  buildScopedCacheKey,
  buildScopedCacheName,
  buildScopedStorageKey,
} from "./podcastOfflineScope";

afterEach(() => authService.setSessionScope(null));

describe("podcast offline identity", () => {
  it.each([
    "https://cdn.example.com/audio/1.mp3",
    "/api/podcast/episode/20599/download",
  ])("keeps request keys URL-compatible: %s", (key) => {
    expect(buildScopedCacheKey(key)).toBe(key);
  });

  it("uses exactly the same full scope for cache containers, download indexes and clip outboxes", () => {
    const scopes = [
      "https://backend.example/deploy-a::profile-a",
      "https://backend.example/deploy-b::profile-a",
      "https://backend.example/deploy-b::profile-b",
      "local-profile:device-a",
    ];
    const keys = scopes.map((scope) => {
      authService.setSessionScope(scope);
      const suffix = `::${encodeURIComponent(scope)}`;
      expect(buildScopedCacheName("podcast-audio-cache")).toBe(
        `podcast-audio-cache${suffix}`,
      );
      expect(buildScopedStorageKey("podcast-clip-upload")).toBe(
        `podcast-clip-upload${suffix}`,
      );
      return buildScopedStorageKey("offline_episodes");
    });
    expect(new Set(keys).size).toBe(scopes.length);
  });

  it("fails closed without identity instead of sharing anonymous storage", () => {
    authService.setSessionScope(null);
    expect(() => buildScopedStorageKey("offline_episodes")).toThrow();
    expect(() => buildScopedCacheName("podcast-audio-cache")).toThrow();
  });
});
