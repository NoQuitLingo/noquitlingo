// @vitest-environment jsdom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authService } from "@lumoralingo/api";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import { createCacheScope } from "../clientCache/identity";
import { createReadingNavigationIntent } from "../clientCache/readingNavigationIntent";
import type { ArticleReaderTrackingOwner } from "../utils/articleReaderModel";
import { useReadingContentReadModel } from "./useReadingContentReadModel";
import { useCachedArticleReader } from "./useCachedArticleReader";

vi.mock("./useReadingContentReadModel", () => ({
  useReadingContentReadModel: vi.fn(),
}));
vi.mock("./useReadingTracker", () => ({
  useReadingTracker: vi.fn(() => ({})),
}));
vi.mock("../platform/adapter", () => ({ getPlatformAdapter: () => undefined }));

let cache: ClientReadCache;
const sourceId = "epub:book@u8:1";
beforeEach(() => {
  cache = new ClientReadCache(createMemoryCacheStorage());
  const scope = createCacheScope("https://reading.test", "a");
  cache.setScope(scope);
  vi.spyOn(authService, "getSessionScope").mockReturnValue(scope);
  vi.spyOn(authService, "captureRuntimeGuard").mockReturnValue(() => true);
  vi.mocked(useReadingContentReadModel).mockReturnValue({
    data: {
      article: undefined,
      core: undefined,
      stateReady: false,
      learningStateReady: false,
      bookmark: undefined,
      bookmarkState: {
        ready: false,
        initialAnchor: null,
        localFailure: false,
        restriction: null,
      },
      scope,
      isLoading: true,
      isRefreshing: false,
      error: null,
    },
    actions: { retry: vi.fn(async () => {}) },
  });
});
afterEach(() => {
  cleanup();
  cache.dispose();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("cached article navigation intent", () => {
  it.each([undefined, "reading", "review"] as const)(
    "passes intent only for normal Reading (owner %s)",
    (trackingOwner) => {
      const navigationIntent = createReadingNavigationIntent({
        cache,
        previousSourceId: "epub:book@u8:0",
        previousRevision: "a".repeat(64),
        nextSourceId: sourceId,
        targetSourceId: sourceId,
        isCurrent: () => true,
      })!;
      const retired = vi.spyOn(navigationIntent, "retire");
      const { rerender } = renderHook(
        ({ owner }: { owner?: ArticleReaderTrackingOwner }) =>
          useCachedArticleReader(sourceId, {
            cache,
            request: vi.fn(),
            locale: "en-US",
            trackingOwner: owner,
            navigationIntent,
          }),
        { initialProps: { owner: trackingOwner } },
      );
      expect(
        vi.mocked(useReadingContentReadModel).mock.lastCall?.[0]
          .navigationIntent,
      ).toBe(trackingOwner === "review" ? undefined : navigationIntent);
      if (trackingOwner === "review") {
        expect(retired).toHaveBeenCalled();
        rerender({ owner: "reading" });
        expect(
          navigationIntent.take(sourceId, new AbortController().signal),
        ).toBeUndefined();
      } else {
        expect(retired).not.toHaveBeenCalled();
      }
    },
  );
});
