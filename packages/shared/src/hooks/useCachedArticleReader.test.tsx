// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authService } from "@noquitlingo/api";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import { createCacheScope } from "../clientCache/identity";
import { createReadingNavigationIntent } from "../clientCache/readingNavigationIntent";
import type { ChapterDeliveryTransport } from "../clientCache/chapterDelivery";
import type { NavigationRequest } from "../clientCache/resources/navigation";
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
let runtimeEpoch: number;
const sourceId = "epub:book@u8:1";
beforeEach(() => {
  cache = new ClientReadCache(createMemoryCacheStorage());
  const scope = createCacheScope("https://reading.test", "a");
  cache.setScope(scope);
  vi.spyOn(authService, "getSessionScope").mockReturnValue(scope);
  runtimeEpoch = 0;
  vi.spyOn(authService, "captureLocalAdmissionGuard").mockImplementation(() => {
    const captured = runtimeEpoch;
    return () => captured === runtimeEpoch;
  });
  vi.mocked(useReadingContentReadModel).mockReturnValue({
    data: {
      article: undefined,
      core: undefined,
      stateReady: false,
      learningStateReady: false,
      retainedTextOnly: false,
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

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const readOptions = () =>
  vi.mocked(useReadingContentReadModel).mock.lastCall![0];
const edgeUrl = "https://edge.test/v1/read";
function retireAdmission() {
  const scope = cache.getScope();
  act(() => {
    cache.setScope(createCacheScope("https://reading.test", "b"));
    cache.setScope(scope);
  });
}

describe("cached article delivery ownership", () => {
  it("leaves delivery optional", () => {
    renderHook(() =>
      useCachedArticleReader(sourceId, {
        cache,
        request: vi.fn(),
        locale: "en-US",
      }),
    );
    expect(readOptions().delivery).toBeUndefined();
  });

  it("memoizes and forwards the edge transport without involving personal-state requests", async () => {
    const response = new Response("core");
    const request = vi.fn<NavigationRequest>();
    const delivery = {
      allowEmptyInitialChunk: true,
      edgeRequest: vi
        .fn<ChapterDeliveryTransport["edgeRequest"]>()
        .mockResolvedValue(response),
    };
    const { rerender } = renderHook(
      ({ locale }) =>
        useCachedArticleReader(sourceId, {
          cache,
          request,
          delivery,
          locale,
          trackingOwner: "reading",
          includeSentences: false,
        }),
      { initialProps: { locale: "en-US" } },
    );
    const bound = readOptions().delivery!;
    rerender({ locale: "zh-CN" });
    expect(readOptions().delivery).toBe(bound);
    expect(bound).not.toBe(delivery);
    expect(bound.sha256).toBeUndefined();
    expect(bound.allowEmptyInitialChunk).toBe(true);
    const init = {
      signal: new AbortController().signal,
      headers: { "X-NoQuitLingo-Delivery-Capability": "synthetic" },
    };
    expect(await bound.edgeRequest(edgeUrl, init)).toBe(response);
    expect(delivery.edgeRequest).toHaveBeenCalledExactlyOnceWith(edgeUrl, init);
    expect(request).not.toHaveBeenCalled();
    expect(readOptions().includeSentences).toBe(false);
  });

  it("passes exact byte views to a memoized optional native hasher", async () => {
    const bytes = new Uint8Array([99, 0, 255, 128, 99]).subarray(1, 4);
    const digest = "ab".repeat(32);
    const delivery = {
      edgeRequest: vi.fn<ChapterDeliveryTransport["edgeRequest"]>(),
      sha256: vi
        .fn<NonNullable<ChapterDeliveryTransport["sha256"]>>()
        .mockResolvedValue(digest),
    };
    const request = vi.fn<NavigationRequest>();
    const { rerender } = renderHook(() =>
      useCachedArticleReader(sourceId, {
        cache,
        request,
        delivery,
        locale: "en-US",
      }),
    );
    const bound = readOptions().delivery!;
    rerender();
    expect(readOptions().delivery?.sha256).toBe(bound.sha256);
    expect(await bound.sha256!(bytes)).toBe(digest);
    expect(delivery.sha256).toHaveBeenCalledExactlyOnceWith(bytes);
    expect(delivery.sha256.mock.calls[0][0]).toBe(bytes);
    expect(delivery.edgeRequest).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it.each(["runtime", "admission"])(
    "fences native digest completion and redispatch after %s retirement",
    async (kind) => {
      const physical = deferred<string>();
      const delivery = {
        edgeRequest: vi.fn<ChapterDeliveryTransport["edgeRequest"]>(),
        sha256: vi
          .fn<NonNullable<ChapterDeliveryTransport["sha256"]>>()
          .mockReturnValue(physical.promise),
      };
      renderHook(() =>
        useCachedArticleReader(sourceId, {
          cache,
          request: vi.fn(),
          delivery,
          locale: "en-US",
        }),
      );
      const bound = readOptions().delivery!;
      const bytes = new Uint8Array([0, 255]);
      let settled = false;
      const pending = bound.sha256!(bytes)
        .catch((error: unknown) => error)
        .finally(() => {
          settled = true;
        });
      if (kind === "runtime") runtimeEpoch += 2;
      else retireAdmission();
      await expect(bound.sha256!(bytes)).rejects.toMatchObject({
        code: "obsolete",
      });
      expect(delivery.sha256).toHaveBeenCalledOnce();
      expect(settled).toBe(false);
      physical.resolve("ab".repeat(32));
      expect(await pending).toMatchObject({ code: "obsolete" });
    },
  );

  it("preserves current digest errors but normalizes a retired digest rejection", async () => {
    const failure = new Error("synthetic digest failure");
    const physical = deferred<string>();
    const delivery = {
      edgeRequest: vi.fn<ChapterDeliveryTransport["edgeRequest"]>(),
      sha256: vi
        .fn<NonNullable<ChapterDeliveryTransport["sha256"]>>()
        .mockRejectedValueOnce(failure)
        .mockReturnValue(physical.promise),
    };
    renderHook(() =>
      useCachedArticleReader(sourceId, {
        cache,
        request: vi.fn(),
        delivery,
        locale: "en-US",
      }),
    );
    const bound = readOptions().delivery!;
    const bytes = new Uint8Array([128]);
    await expect(bound.sha256!(bytes)).rejects.toBe(failure);
    const pending = bound.sha256!(bytes);
    runtimeEpoch += 2;
    physical.reject(failure);
    await expect(pending).rejects.toMatchObject({ code: "obsolete" });
  });

  it.each(["runtime", "admission"])(
    "does not revive an old capability after %s A -> B -> A",
    async (kind) => {
      const delivery = {
        edgeRequest: vi
          .fn<ChapterDeliveryTransport["edgeRequest"]>()
          .mockResolvedValue(new Response("core")),
      };
      const request = vi
        .fn<NavigationRequest>()
        .mockResolvedValue(new Response("state"));
      const { rerender } = renderHook(() =>
        useCachedArticleReader(sourceId, {
          cache,
          request,
          delivery,
          locale: "en-US",
        }),
      );
      const previous = readOptions();
      if (kind === "runtime") runtimeEpoch += 2;
      else retireAdmission();
      rerender();
      const init = { signal: new AbortController().signal, headers: {} };
      await expect(
        previous.delivery!.edgeRequest(edgeUrl, init),
      ).rejects.toMatchObject({ code: "obsolete" });
      await expect(
        previous.request("/api/content/reading/state", init),
      ).rejects.toMatchObject({ code: "obsolete" });
      expect(delivery.edgeRequest).not.toHaveBeenCalled();
      expect(request).not.toHaveBeenCalled();
      expect(readOptions().delivery).not.toBe(previous.delivery);
      await readOptions().delivery!.edgeRequest(edgeUrl, init);
      expect(delivery.edgeRequest).toHaveBeenCalledOnce();
    },
  );

  it.each(["delivery", "request"] as const)(
    "awaits a retired %s body before rejecting",
    async (kind) => {
      const received = deferred<Response>();
      const drain = deferred<void>();
      const response = new Response("late");
      const cancel = vi
        .spyOn(response.body!, "cancel")
        .mockReturnValue(drain.promise);
      const delivery = {
        edgeRequest: vi
          .fn<ChapterDeliveryTransport["edgeRequest"]>()
          .mockReturnValue(received.promise),
      };
      const request = vi
        .fn<NavigationRequest>()
        .mockReturnValue(received.promise);
      renderHook(() =>
        useCachedArticleReader(sourceId, {
          cache,
          request,
          delivery,
          locale: "en-US",
        }),
      );
      const bound = readOptions();
      const init = { signal: new AbortController().signal, headers: {} };
      let settled = false;
      const pending = (
        kind === "delivery"
          ? bound.delivery!.edgeRequest(edgeUrl, init)
          : bound.request("/api/state", init)
      )
        .catch((error: unknown) => error)
        .finally(() => {
          settled = true;
        });
      retireAdmission();
      received.resolve(response);
      await waitFor(() => expect(cancel).toHaveBeenCalledOnce());
      expect(settled).toBe(false);
      drain.resolve();
      expect(await pending).toMatchObject({ code: "obsolete" });
    },
  );

  it.each(["delivery", "request"] as const)(
    "normalizes late %s rejections without masking live errors",
    async (kind) => {
      const received = deferred<Response>();
      const error = new TypeError("synthetic network failure");
      const delivery = {
        edgeRequest: vi
          .fn<ChapterDeliveryTransport["edgeRequest"]>()
          .mockRejectedValueOnce(error)
          .mockReturnValue(received.promise),
      };
      const request = vi
        .fn<NavigationRequest>()
        .mockRejectedValueOnce(error)
        .mockReturnValue(received.promise);
      renderHook(() =>
        useCachedArticleReader(sourceId, {
          cache,
          request,
          delivery,
          locale: "en-US",
        }),
      );
      const bound = readOptions();
      const init = { signal: new AbortController().signal, headers: {} };
      const invoke = () =>
        kind === "delivery"
          ? bound.delivery!.edgeRequest(edgeUrl, init)
          : bound.request("/api/state", init);
      await expect(invoke()).rejects.toBe(error);
      const pending = invoke();
      runtimeEpoch += 2;
      received.reject(error);
      await expect(pending).rejects.toMatchObject({ code: "obsolete" });
    },
  );
});
