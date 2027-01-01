// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import { authService } from "@noquitlingo/api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import { createCacheScope } from "../clientCache/identity";
import type { ChapterDeliveryTransport } from "../clientCache/chapterDelivery";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import { useReadingContentReadModel } from "./useReadingContentReadModel";
import { useSentenceStudyReadModel } from "./useSentenceStudyReadModel";

vi.mock("./useReadingContentReadModel", () => ({
  useReadingContentReadModel: vi.fn(),
}));
vi.mock("../platform/adapter", () => ({ getPlatformAdapter: () => undefined }));

let cache: ClientReadCache;
let queryClient: QueryClient;
let runtimeEpoch: number;
const sourceId = "epub:book@u8:1";
const edgeUrl = "https://edge.test/v1/read";
const readOptions = () =>
  vi.mocked(useReadingContentReadModel).mock.lastCall![0];
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function retireAdmission() {
  const scope = cache.getScope();
  act(() => {
    cache.setScope(createCacheScope("https://reading.test", "b"));
    cache.setScope(scope);
  });
}
beforeEach(() => {
  cache = new ClientReadCache(createMemoryCacheStorage());
  queryClient = new QueryClient();
  const scope = createCacheScope("https://reading.test", "a");
  cache.setScope(scope);
  runtimeEpoch = 0;
  vi.spyOn(authService, "getSessionScope").mockReturnValue(scope);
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
  queryClient.clear();
  cache.dispose();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("Sentence Study chapter delivery ownership", () => {
  it("keeps delivery optional", () => {
    renderHook(() =>
      useSentenceStudyReadModel({
        cache,
        queryClient,
        sourceId,
        request: vi.fn(),
        locale: "en-US",
      }),
    );
    expect(readOptions().delivery).toBeUndefined();
  });

  it("memoizes the pass-through without treating a core response as live study state", async () => {
    const response = new Response("core with sentences");
    const request = vi.fn<NavigationRequest>();
    const delivery = {
      allowEmptyInitialChunk: true,
      edgeRequest: vi
        .fn<ChapterDeliveryTransport["edgeRequest"]>()
        .mockResolvedValue(response),
    };
    const { result, rerender } = renderHook(
      ({ locale }) =>
        useSentenceStudyReadModel({
          cache,
          queryClient,
          sourceId,
          request,
          delivery,
          locale,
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
    expect(readOptions().includeSentences).toBe(true);
    expect(readOptions().createBookmark).toBeUndefined();
    expect(result.current.data.ready).toBeNull();
    expect(request).not.toHaveBeenCalled();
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
      useSentenceStudyReadModel({
        cache,
        queryClient,
        sourceId,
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
        useSentenceStudyReadModel({
          cache,
          queryClient,
          sourceId,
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
      useSentenceStudyReadModel({
        cache,
        queryClient,
        sourceId,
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
    "fences old transport before dispatch after %s A -> B -> A",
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
        useSentenceStudyReadModel({
          cache,
          queryClient,
          sourceId,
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
        previous.request("/api/sentence-study/progress", init),
      ).rejects.toMatchObject({ code: "obsolete" });
      expect(delivery.edgeRequest).not.toHaveBeenCalled();
      expect(request).not.toHaveBeenCalled();
      expect(readOptions().delivery).not.toBe(previous.delivery);
      await readOptions().delivery!.edgeRequest(edgeUrl, init);
      expect(delivery.edgeRequest).toHaveBeenCalledOnce();
    },
  );

  it.each(["delivery", "request"] as const)(
    "awaits late %s cancellation before rejecting a retired owner",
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
        useSentenceStudyReadModel({
          cache,
          queryClient,
          sourceId,
          request,
          delivery,
          locale: "en-US",
        }),
      );
      const previous = readOptions();
      const init = { signal: new AbortController().signal, headers: {} };
      let settled = false;
      const pending = (
        kind === "delivery"
          ? previous.delivery!.edgeRequest(edgeUrl, init)
          : previous.request("/api/progress", init)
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
        useSentenceStudyReadModel({
          cache,
          queryClient,
          sourceId,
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
          : bound.request("/api/progress", init);
      await expect(invoke()).rejects.toBe(error);
      const pending = invoke();
      runtimeEpoch += 2;
      received.reject(error);
      await expect(pending).rejects.toMatchObject({ code: "obsolete" });
    },
  );
});
