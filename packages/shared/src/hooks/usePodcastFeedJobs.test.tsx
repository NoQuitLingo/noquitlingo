// @vitest-environment jsdom
import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import { createClientReadQueryClient } from "./clientReadQueryLifecycle";
import { usePodcastFeedJobs } from "./usePodcastFeedJobs";
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
let cache: ClientReadCache;
let storage: ReturnType<typeof createMemoryCacheStorage>;
let runtime: ReturnType<typeof createClientReadQueryClient>;
let request: ReturnType<
  typeof vi.fn<(path: string, init: RequestInit) => Promise<Response>>
>;
let model: ReturnType<typeof usePodcastFeedJobs>;
let renderer: ReactTestRenderer | undefined;
let ids: number[];
const body = (status: string) => ({
  jobs: {
    1: {
      id: "job-1",
      episode_id: 1,
      status,
      provider: "private",
      error_message: "private error",
      updated_at: "2026-09-07",
    },
  },
});
function View() {
  model = usePodcastFeedJobs({
    cache,
    request,
    episodeIds: ids,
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
  ids = [1];
  storage = createMemoryCacheStorage();
  cache = new ClientReadCache(storage);
  cache.setScope("account-a");
  runtime = createClientReadQueryClient(cache);
  request = vi.fn(async () => Response.json(body("processing")));
});
afterEach(async () => {
  await act(async () => renderer?.unmount());
  renderer = undefined;
  runtime.dispose();
  cache.dispose();
  vi.useRealTimers();
});

describe("live podcast feed jobs", () => {
  it("uses shared published availability even without an owned job, and does not call an empty result ready", async () => {
    ids = [1, 2];
    request.mockImplementation(async () =>
      Response.json({
        jobs: { 1: { id: "empty", episode_id: 1, status: "completed" } },
        transcripts: { 1: { available: false }, 2: { available: true } },
      }),
    );
    await mount();
    expect(model.data.statuses).toEqual({ 1: "none", 2: "completed" });
  });
  it("does not invalidate full content for an already-completed job on each mount", async () => {
    request.mockImplementation(async () => Response.json(body("completed")));
    const invalidate = vi.spyOn(cache, "invalidateScope");
    await mount();
    await act(async () => renderer?.unmount());
    renderer = undefined;
    await mount();
    expect(model.data.statuses).toEqual({ 1: "completed" });
    expect(invalidate).not.toHaveBeenCalled();
  });
  it.each(["interrupted", "cancelled"])(
    "maps a %s terminal job to a retryable failure and stops polling",
    async (status) => {
      request.mockImplementation(async () => Response.json(body(status)));
      await mount();
      expect(model.data.statuses).toEqual({ 1: "failed" });
      await flush(10_000);
      expect(request).toHaveBeenCalledTimes(1);
    },
  );
  it("polls running jobs, publishes terminal invalidation once and never persists job payloads", async () => {
    const invalidate = vi.spyOn(cache, "invalidateScope");
    await mount();
    expect(model.data.statuses).toEqual({ 1: "processing" });
    expect(invalidate).not.toHaveBeenCalled();
    request.mockImplementation(async () => Response.json(body("completed")));
    await flush(5_010);
    expect(model.data.statuses).toEqual({ 1: "completed" });
    expect(invalidate).toHaveBeenCalledExactlyOnceWith("account-a", [
      "podcast-catalog",
      "navigation",
    ]);
    await flush(10_000);
    expect(request).toHaveBeenCalledTimes(2);
    expect(
      JSON.stringify(
        runtime.client
          .getQueryCache()
          .getAll()
          .map((query) => query.state.data),
      ),
    ).not.toMatch(/private/);
    expect(await cache.usage()).toMatchObject({ entries: 0 });
  });
  it("does not restore jobs across an owner restart or publish another account's late completion", async () => {
    await mount();
    await act(async () => renderer!.unmount());
    renderer = undefined;
    let finish!: (response: Response) => void;
    request.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await mount();
    expect(model.data.statuses).toEqual({});
    const invalidate = vi.spyOn(cache, "invalidateScope");
    const oldFinish = finish;
    await act(async () => cache.setScope("account-b"));
    await flush();
    await act(async () => oldFinish(Response.json(body("completed"))));
    await flush();
    expect(model.data.statuses).toEqual({});
    expect(invalidate).not.toHaveBeenCalled();
  });
  it("stops polling after a failed check and offers an explicit retry without stale running badges", async () => {
    await mount();
    request.mockRejectedValue(new TypeError("offline"));
    await flush(5_010);
    expect(model.data.statuses).toEqual({});
    expect(model.data.failure).toBeTruthy();
    const calls = request.mock.calls.length;
    await flush(10_000);
    expect(request).toHaveBeenCalledTimes(calls);
    request.mockImplementation(async () => Response.json({ jobs: {} }));
    await act(async () => {
      await model.actions.retry();
    });
    await flush();
    expect(model.data.failure).toBeNull();
  });
  it("uses sequential batches of at most 100 IDs", async () => {
    ids = Array.from({ length: 201 }, (_, index) => index + 1);
    request.mockImplementation(async () => Response.json({ jobs: {} }));
    await mount();
    expect(
      request.mock.calls.map(
        ([, init]) => JSON.parse(String(init.body)).episode_ids.length,
      ),
    ).toEqual([100, 100, 1]);
  });
});
