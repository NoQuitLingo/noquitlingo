// @vitest-environment jsdom
import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { publishApiMutation } from "@noquitlingo/api";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import { createClientReadQueryClient } from "./clientReadQueryLifecycle";
import { useAudiobookSubtitleUpdates } from "./useAudiobookSubtitleUpdates";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
let cache: ClientReadCache;
let runtime: ReturnType<typeof createClientReadQueryClient>;
let request: ReturnType<
  typeof vi.fn<(path: string, init: RequestInit) => Promise<Response>>
>;
let refresh: ReturnType<typeof vi.fn<() => unknown>>;
let renderer: ReactTestRenderer | undefined;
let model: ReturnType<typeof useAudiobookSubtitleUpdates>;
let revision: string | undefined;
let refreshing: boolean;
const before = "a".repeat(64),
  after = "b".repeat(64);
const body = (status = "completed", revision = after) => ({
  subtitle_revision: revision,
  job: { id: "job", status, remote_url: "private provider", error: "secret" },
});
function View() {
  model = useAudiobookSubtitleUpdates({
    cache,
    request,
    bookId: "book",
    track: 2,
    currentRevision: revision,
    isCoreRefreshing: refreshing,
    refreshCore: refresh,
    queryClient: runtime.client,
  });
  return null;
}
async function flush(ms = 10) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
async function mount() {
  await act(async () => {
    renderer = create(<View />);
  });
  await flush();
}
beforeEach(() => {
  vi.useFakeTimers();
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope("account-a");
  runtime = createClientReadQueryClient(cache);
  revision = before;
  refreshing = false;
  refresh = vi.fn();
  request = vi.fn(async () => Response.json(body()));
});
afterEach(async () => {
  await act(async () => renderer?.unmount());
  renderer = undefined;
  runtime.dispose();
  cache.dispose();
  vi.useRealTimers();
});

describe("audiobook live subtitle revisions", () => {
  it("polls only active jobs, refreshes changed content once and never persists jobs", async () => {
    const catalog = {
      domain: "navigation" as const,
      representation: "catalog-test",
      id: "book",
      validate: (value: unknown): value is { has_subtitles: boolean } =>
        Boolean(value),
      fetch: async () => ({
        status: "modified" as const,
        data: { has_subtitles: false },
      }),
    };
    await cache.read(catalog);
    request.mockResolvedValueOnce(Response.json(body("running", before)));
    const invalidate = vi.spyOn(cache, "refreshScope");
    await mount();
    expect(refresh).not.toHaveBeenCalled();
    await flush(5_010);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledExactlyOnceWith("account-a", [
      "navigation",
    ]); // retain player core during refresh
    await act(async () => renderer?.update(<View />));
    await flush(10_000);
    expect(request).toHaveBeenCalledTimes(2);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(model.data.status).toBe("completed");
    expect(await cache.usage()).toMatchObject({ entries: 0 });
    expect(
      JSON.stringify(
        runtime.client
          .getQueryCache()
          .getAll()
          .map((q) => q.state.data),
      ),
    ).not.toMatch(/private|secret/);
    expect(request.mock.calls[0]).toEqual([
      "/api/content/audiobook/book/transcription?track=2",
      expect.objectContaining({
        cache: "no-store",
        signal: expect.any(AbortSignal),
      }),
    ]);
  });
  it("does not refetch the full transcript on every reopen when revision matches", async () => {
    revision = after;
    await mount();
    expect(refresh).not.toHaveBeenCalled();
    await act(async () => renderer?.unmount());
    renderer = undefined;
    await mount();
    expect(request).toHaveBeenCalledTimes(2);
    expect(refresh).not.toHaveBeenCalled();
  });
  it("refreshes the catalog after observed completion even when the player already has the new revision", async () => {
    request.mockResolvedValueOnce(Response.json(body("running", before)));
    const invalidate = vi.spyOn(cache, "refreshScope");
    await mount();
    refreshing = true;
    revision = after;
    await act(async () => renderer?.update(<View />));
    await flush(5_010);
    refreshing = false;
    await act(async () => renderer?.update(<View />));
    expect(invalidate).toHaveBeenCalledExactlyOnceWith("account-a", [
      "navigation",
    ]);
    expect(refresh).not.toHaveBeenCalled();
    await flush(10_000);
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledTimes(2);
  });
  it("waits for core restoration but upgrades a pre-version cached core", async () => {
    revision = undefined;
    await mount();
    expect(refresh).not.toHaveBeenCalled();
    revision = "unknown";
    await act(async () => renderer?.update(<View />));
    expect(refresh).toHaveBeenCalledTimes(1);
  });
  it("starts polling after accepted transcription without treating acceptance as completed content", async () => {
    request.mockResolvedValueOnce(
      Response.json({ subtitle_revision: before, job: null }),
    );
    await mount();
    request.mockResolvedValueOnce(Response.json(body("queued", before)));
    await act(async () =>
      publishApiMutation(
        "account-a",
        "POST",
        "/api/content/audiobook/book/transcribe?track=2",
      ),
    );
    await flush();
    expect(request).toHaveBeenCalledTimes(2);
    expect(refresh).not.toHaveBeenCalled();
    await flush(5_010);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
  it("ignores another account's late response and commands", async () => {
    let finish!: (response: Response) => void;
    request.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await mount();
    request.mockResolvedValue(Response.json(body("completed", before)));
    await act(async () => cache.setScope("account-b"));
    await act(async () => finish(Response.json(body())));
    await flush();
    const count = request.mock.calls.length;
    await act(async () =>
      publishApiMutation(
        "account-a",
        "POST",
        "/api/content/audiobook/book/transcribe",
      ),
    );
    await flush();
    expect(request).toHaveBeenCalledTimes(count);
    expect(request.mock.calls[0][1].signal?.aborted).toBe(true);
    expect(refresh).not.toHaveBeenCalled();
  });
  it("fences an old A response and Retry after A to B to A without suppressing the new A owner", async () => {
    let finish!: (response: Response) => void;
    request.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await mount();
    const retiredRetry = model.actions.retry;
    request.mockImplementation(async () =>
      Response.json(body("completed", before)),
    );
    await act(async () => {
      cache.setScope("account-b");
      cache.setScope("account-a");
    });
    await flush();
    const count = request.mock.calls.length;
    await act(async () => {
      finish(Response.json(body()));
      await retiredRetry();
    });
    await flush();
    expect(request).toHaveBeenCalledTimes(count);
    expect(request.mock.calls[0][1].signal?.aborted).toBe(true);
    expect(refresh).not.toHaveBeenCalled();
    request.mockImplementation(async () => Response.json(body()));
    await act(async () => {
      void model.actions.retry();
    });
    await flush();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("bounded status errors do not clear cached subtitles or enter a retry loop", async () => {
    request.mockImplementation(() => new Promise(() => {}));
    const invalidate = vi.spyOn(cache, "invalidateScope");
    await mount();
    await flush(15_010);
    expect(model.data.error).toBeTruthy();
    expect(refresh).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledTimes(1);
    request.mockResolvedValue(Response.json(body()));
    await act(async () => {
      void model.actions.retry();
    });
    await flush();
    expect(refresh).toHaveBeenCalledTimes(1);
  });
  it.each([401, 403, 404, 410])(
    "confirmed %i clears protected content once",
    async (status) => {
      request.mockImplementation(async () => new Response(null, { status }));
      const invalidate = vi.spyOn(cache, "invalidateScope");
      await mount();
      await flush(20_000);
      expect(invalidate).toHaveBeenCalledTimes(1);
      expect(invalidate).toHaveBeenCalledWith(
        "account-a",
        ["player-core"],
        status === 401
          ? "unauthorized"
          : status === 403
            ? "forbidden"
            : "not-found",
      );
      expect(refresh).not.toHaveBeenCalled();
      expect(request).toHaveBeenCalledTimes(1);
    },
  );
});
