// @vitest-environment jsdom
import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { publishApiMutation } from "@noquitlingo/api";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import { createClientReadQueryClient } from "./clientReadQueryLifecycle";
import { usePodcastSubtitleUpdates } from "./useAudiobookSubtitleUpdates";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
let cache: ClientReadCache;
let runtime: ReturnType<typeof createClientReadQueryClient>;
let renderer: ReactTestRenderer | undefined;
let request: ReturnType<
  typeof vi.fn<(path: string, init: RequestInit) => Promise<Response>>
>;
let refresh: ReturnType<typeof vi.fn<() => unknown>>;
let revision: string | undefined;
let refreshing: boolean;
let model: ReturnType<typeof usePodcastSubtitleUpdates>;
const first = "a".repeat(64),
  second = "b".repeat(64);
const body = (revision = second, status?: string) => ({
  transcripts: { 7: { revision, available: revision !== "missing" } },
  jobs: status
    ? {
        7: {
          id: "job",
          episode_id: 7,
          status,
          error_message: "private provider",
        },
      }
    : {},
});
function View() {
  model = usePodcastSubtitleUpdates({
    cache,
    request,
    episodeId: 7,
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
  cache.setScope("backend-a/account-a");
  runtime = createClientReadQueryClient(cache);
  refresh = vi.fn();
  revision = first;
  refreshing = false;
  request = vi.fn(async () => Response.json(body()));
});
afterEach(async () => {
  await act(async () => renderer?.unmount());
  renderer = undefined;
  runtime.dispose();
  cache.dispose();
  vi.useRealTimers();
});
describe("podcast published subtitle revisions", () => {
  it("waits for an existing core refresh and does not restart it if it already fetched the new publication", async () => {
    refreshing = true;
    await mount();
    expect(refresh).not.toHaveBeenCalled();
    refreshing = false;
    revision = second;
    await act(async () => renderer?.update(<View />));
    await flush();
    expect(refresh).not.toHaveBeenCalled();
  });
  it("rejects a mismatched job identity without replacing the readable core", async () => {
    request.mockResolvedValueOnce(
      Response.json({
        ...body(),
        jobs: { 7: { id: "foreign", episode_id: 8, status: "queued" } },
      }),
    );
    const invalidate = vi.spyOn(cache, "invalidateScope");
    await mount();
    expect(model.data.error?.code).toBe("invalid-response");
    expect(refresh).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
  });
  it("revalidates after another feed owner's completion without clearing the readable player core", async () => {
    request.mockResolvedValueOnce(Response.json(body(first)));
    await mount();
    expect(refresh).not.toHaveBeenCalled();
    await act(async () => {
      await cache.invalidate(["podcast-catalog"]);
    });
    await flush();
    expect(request).toHaveBeenCalledTimes(2);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
  it("does not revive the core after a separate playback request denies access", async () => {
    request.mockResolvedValueOnce(Response.json(body(first)));
    await mount();
    await act(async () => {
      await cache.invalidateScope(
        "backend-a/account-a",
        ["player-core"],
        "forbidden",
      );
    });
    revision = "missing";
    await act(async () => renderer?.update(<View />));
    await flush();
    expect(refresh).not.toHaveBeenCalled();
  });
  it("stops a running status job and every automatic publication trigger after denial until Retry", async () => {
    request.mockResolvedValueOnce(Response.json(body(first, "running")));
    await mount();
    expect(request).toHaveBeenCalledTimes(1);
    await act(async () => {
      await cache.invalidateScope(
        "backend-a/account-a",
        ["player-core"],
        "forbidden",
      );
    });
    await act(async () => {
      await cache.invalidate(["podcast-catalog"]);
      publishApiMutation(
        "backend-a/account-a",
        "POST",
        "/api/podcast/episode/7/transcription-job",
      );
    });
    await flush(20_000);
    expect(request).toHaveBeenCalledTimes(1);
    expect(refresh).not.toHaveBeenCalled();
    expect(model.data.status).toBeUndefined();
    await act(async () => {
      void model.actions.retry();
    });
    await flush();
    expect(request).toHaveBeenCalledTimes(2);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("detects content published while away even without an owned job, then avoids another full fetch on reopen", async () => {
    for (const domain of ["navigation", "podcast-catalog"] as const)
      await cache.read({
        domain,
        representation: "catalog-test",
        id: "7",
        validate: (
          value: unknown,
        ): value is { transcript_available: boolean } => Boolean(value),
        fetch: async () => ({
          status: "modified" as const,
          data: { transcript_available: false },
        }),
      });
    const invalidate = vi.spyOn(cache, "refreshScope");
    await mount();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledExactlyOnceWith("backend-a/account-a", [
      "navigation",
      "podcast-catalog",
    ]);
    revision = second;
    await act(async () => renderer?.unmount());
    renderer = undefined;
    await mount();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(request.mock.calls[0][1].body))).toEqual({
      episode_ids: [7],
    });
    expect(await cache.usage()).toMatchObject({ entries: 0 });
  });
  it("keeps a running task on the published revision and refreshes only on publication", async () => {
    request.mockResolvedValueOnce(Response.json(body(first, "running")));
    await mount();
    expect(refresh).not.toHaveBeenCalled();
    await flush(5_010);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(
      JSON.stringify(
        runtime.client
          .getQueryCache()
          .getAll()
          .map((q) => q.state.data),
      ),
    ).not.toContain("private provider");
  });
  it("retires a removed transcript and can fetch newly generated content from an empty core", async () => {
    request.mockResolvedValueOnce(Response.json(body("missing", "queued")));
    const invalidate = vi.spyOn(cache, "invalidateScope");
    await mount();
    expect(invalidate).toHaveBeenCalledWith("backend-a/account-a", [
      "player-core",
    ]);
    expect(refresh).not.toHaveBeenCalled();
    revision = "missing";
    await act(async () => renderer?.update(<View />));
    await flush(5_010);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
  it("restarts the live check after accepting a command, not a full content reload", async () => {
    request.mockResolvedValueOnce(Response.json(body(first)));
    await mount();
    request.mockResolvedValueOnce(Response.json(body(first, "queued")));
    await act(async () =>
      publishApiMutation(
        "backend-a/account-a",
        "POST",
        "/api/podcast/episode/7/transcription-job",
      ),
    );
    await flush();
    expect(refresh).not.toHaveBeenCalled();
    expect(model.data.status).toBe("queued");
    await flush(5_010);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
  it("does not substitute absent episode metadata with another episode's version", async () => {
    request.mockResolvedValueOnce(
      Response.json({
        jobs: {},
        transcripts: { 8: { revision: second, available: true } },
      }),
    );
    const invalidate = vi.spyOn(cache, "invalidateScope");
    await mount();
    expect(refresh).not.toHaveBeenCalled();
    expect(invalidate).toHaveBeenCalledWith(
      "backend-a/account-a",
      ["player-core"],
      "not-found",
    );
  });
});
