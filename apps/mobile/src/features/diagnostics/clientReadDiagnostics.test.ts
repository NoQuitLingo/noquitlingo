import { QueryClient, CancelledError } from "@tanstack/react-query";
import { clientReadQueryMeta } from "@noquitlingo/shared";
import {
  CacheReadError,
  ClientReadCache,
  createMemoryCacheStorage,
} from "@noquitlingo/shared/client-cache";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bindMobileClientReadDiagnostics } from "./clientReadDiagnostics";

const fixture = vi.hoisted(() => ({
  enabled: true,
  begin: vi.fn(),
  handles: [] as Array<{
    record: ReturnType<typeof vi.fn>;
    end: ReturnType<typeof vi.fn>;
  }>,
}));
vi.mock("./previewDiagnostics", () => ({
  get PREVIEW_DIAGNOSTICS_ENABLED() {
    return fixture.enabled;
  },
  beginPreviewDiagnostics: fixture.begin,
}));
let client: QueryClient;
let cache: ClientReadCache;
let stop: (() => void) | undefined;
const scope = "https://private-backend.test/base:private-account";
const key = ["private-title", { token: "never-include-this-token" }];
const options = (
  error?: unknown,
  domain = "reading-core",
  owner = scope,
  shape: Parameters<typeof clientReadQueryMeta>[2] = "single",
) => ({
  queryKey: key,
  meta: {
    noQuitLingoClientRead: {
      ...clientReadQueryMeta(owner, "reading-core", shape)
        .noQuitLingoClientRead,
      domain,
    },
  },
  retry: false as const,
  queryFn: async () => {
    if (error) throw error;
    return {
      result: { data: { body: "private-learning-text" }, refreshFailed: false },
    };
  },
});
beforeEach(() => {
  fixture.enabled = true;
  fixture.handles = [];
  fixture.begin.mockReset().mockImplementation(() => {
    const handle = { record: vi.fn(), end: vi.fn(async () => undefined) };
    fixture.handles.push(handle);
    return handle;
  });
  client = new QueryClient();
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope(scope);
});
afterEach(() => {
  stop?.();
  stop = undefined;
  client.clear();
  cache.dispose();
  vi.restoreAllMocks();
});
const evidence = () =>
  JSON.stringify({
    begin: fixture.begin.mock.calls,
    events: fixture.handles.map((handle) => handle.record.mock.calls),
  });

describe("Preview cache query diagnostics", () => {
  it("is absent without the build flag and does not upload successful reads", async () => {
    fixture.enabled = false;
    const subscribe = vi.spyOn(cache, "subscribe");
    stop = bindMobileClientReadDiagnostics(client, cache);
    await client
      .fetchQuery(options(new CacheReadError("obsolete")))
      .catch(() => undefined);
    expect(subscribe).not.toHaveBeenCalled();
    expect(fixture.begin).not.toHaveBeenCalled();
    stop();
    fixture.enabled = true;
    client.clear();
    stop = bindMobileClientReadDiagnostics(client, cache);
    await client.fetchQuery(options());
    expect(fixture.begin).not.toHaveBeenCalled();
  });

  it("captures bounded invalidation/error context and an actual successful retry without retrying itself", async () => {
    stop = bindMobileClientReadDiagnostics(client, cache);
    for (let index = 0; index < 25; index++)
      await cache.invalidate(["navigation"]);
    const failed = options(new CacheReadError("obsolete"));
    const fetcher = vi.fn(failed.queryFn);
    await client
      .fetchQuery({ ...failed, queryFn: fetcher })
      .catch(() => undefined);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fixture.begin).toHaveBeenCalledTimes(1);
    const handle = fixture.handles[0];
    expect(handle.record.mock.calls).toHaveLength(17);
    expect(handle.record).toHaveBeenLastCalledWith(
      "query.failure",
      expect.objectContaining({
        dimensions: expect.objectContaining({
          source_type: "reading-core",
          error_kind: "obsolete",
        }),
        measurements: expect.objectContaining({
          has_snapshot: false,
          has_result: false,
        }),
      }),
    );
    expect(handle.end).not.toHaveBeenCalled();
    await client.fetchQuery(options());
    expect(handle.record).toHaveBeenCalledWith(
      "query.recovered",
      expect.objectContaining({
        measurements: expect.objectContaining({
          has_snapshot: true,
          has_result: true,
        }),
      }),
    );
    expect(handle.end).toHaveBeenCalledWith("recovered");
    for (const privateValue of [
      scope,
      "private-title",
      "never-include-this-token",
      "private-learning-text",
    ])
      expect(evidence()).not.toContain(privateValue);
  });

  it.each([
    [new CacheReadError("invalid-response"), "invalid-response"],
    [new Error("private failure /storage/private.db?token=secret"), "UNKNOWN"],
    [
      Object.assign(new Error("private cancellation"), { name: "AbortError" }),
      "cancelled",
    ],
    [new CancelledError(), "cancelled"],
  ])(
    "allowlists error categories without messages",
    async (error, expected) => {
      stop = bindMobileClientReadDiagnostics(client, cache);
      await client.fetchQuery(options(error)).catch(() => undefined);
      expect(fixture.handles[0].record).toHaveBeenLastCalledWith(
        "query.failure",
        expect.objectContaining({
          dimensions: expect.objectContaining({ error_kind: expected }),
        }),
      );
      expect(evidence()).not.toContain(error.message);
    },
  );

  it.each([
    ["cancelled", "cancelled"],
    ["runtime-fence", "runtime-fence"],
    ["storage-fence", "storage-fence"],
    ["page-publish", "page-publish"],
    ["private-stage-token-secret", "UNKNOWN"],
  ])(
    "allowlists failure stages independently of messages",
    async (stage, expected) => {
      stop = bindMobileClientReadDiagnostics(client, cache);
      const failure = Object.assign(new CacheReadError("obsolete"), { stage });
      await client.fetchQuery(options(failure)).catch(() => undefined);
      expect(fixture.handles[0].record).toHaveBeenLastCalledWith(
        "query.failure",
        expect.objectContaining({
          dimensions: expect.objectContaining({
            error_kind: "obsolete",
            trigger: expected,
          }),
        }),
      );
      expect(evidence()).not.toContain("private-stage-token-secret");
    },
  );

  it.each([{ pageIndex: 2, completed: false, confirmationEpoch: 1 }, null])(
    "records recovery when a live query retries to %j",
    async (resume) => {
      stop = bindMobileClientReadDiagnostics(client, cache);
      const failure = new CacheReadError("unavailable");
      const fetcher = vi.fn(async () => resume).mockRejectedValueOnce(failure);
      const live = {
        ...options(undefined, "visual-content"),
        meta: clientReadQueryMeta(scope, "visual-content"),
        queryFn: fetcher,
      };
      await expect(client.fetchQuery(live)).rejects.toBe(failure);
      const handle = fixture.handles[0];
      expect(handle.record).toHaveBeenLastCalledWith(
        "query.failure",
        expect.objectContaining({
          dimensions: expect.objectContaining({ error_kind: "unavailable" }),
        }),
      );
      await expect(client.fetchQuery(live)).resolves.toEqual(resume);
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(handle.record).toHaveBeenLastCalledWith(
        "query.recovered",
        expect.objectContaining({
          measurements: expect.objectContaining({ has_result: true }),
        }),
      );
      expect(handle.end).toHaveBeenCalledExactlyOnceWith("recovered");
    },
  );

  it("never inspects live payload fields that resemble cache envelopes", async () => {
    stop = bindMobileClientReadDiagnostics(client, cache);
    const readPayload = vi.fn(() => {
      throw new Error("private-live-payload-must-not-be-read");
    });
    const payload = Object.defineProperties(
      {},
      {
        error: { get: readPayload },
        result: { get: readPayload },
        pages: { get: readPayload },
        toJSON: { get: readPayload },
      },
    );
    const fetcher = vi
      .fn(async () => payload)
      .mockRejectedValueOnce(new CacheReadError("unavailable"));
    const live = {
      ...options(),
      meta: clientReadQueryMeta(scope, "user-state-preview"),
      queryFn: fetcher,
      structuralSharing: false,
    };
    await client.fetchQuery(live).catch(() => undefined);
    await expect(client.fetchQuery(live)).resolves.toBe(payload);
    expect(fixture.handles[0].end).toHaveBeenCalledExactlyOnceWith("recovered");
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(readPayload).not.toHaveBeenCalled();
    expect(evidence()).not.toContain("private-live-payload");
  });

  it.each([undefined, "future-shape"])(
    "ignores unrecognized shape metadata %s",
    async (shape) => {
      stop = bindMobileClientReadDiagnostics(client, cache);
      const queryOptions = options(new CacheReadError("unavailable"));
      await client
        .fetchQuery({
          ...queryOptions,
          meta: {
            noQuitLingoClientRead: {
              ...queryOptions.meta.noQuitLingoClientRead,
              shape,
            },
          },
        })
        .catch(() => undefined);
      expect(fixture.begin).not.toHaveBeenCalled();
    },
  );

  it("captures envelope denials and refresh failures even when Query status is success", () => {
    stop = bindMobileClientReadDiagnostics(client, cache);
    const query = client.getQueryCache().build(client, options());
    query.setData({
      result: null,
      error: new CacheReadError("forbidden"),
    } as never);
    expect(fixture.handles[0].record).toHaveBeenLastCalledWith(
      "query.failure",
      expect.objectContaining({
        dimensions: expect.objectContaining({
          phase: "success",
          error_kind: "forbidden",
        }),
      }),
    );
    query.setData({
      result: { data: "private-text", refreshFailed: true },
    } as never);
    expect(fixture.handles[0].end).not.toHaveBeenCalledWith("recovered");
  });

  it.each([0, 1])(
    "does not report recovery while retained infinite page %i has a failed refresh",
    (failedIndex) => {
      stop = bindMobileClientReadDiagnostics(client, cache);
      const query = client
        .getQueryCache()
        .build(client, options(undefined, "navigation", scope, "infinite"));
      query.setState({
        status: "error",
        error: new CacheReadError("unavailable"),
      });
      const handle = fixture.handles[0];
      const readPayload = vi.fn(() => {
        throw new Error("diagnostics must not read private content");
      });
      const page = (refreshFailed: boolean) => ({
        lineage: 1,
        result: {
          refreshFailed,
          get data() {
            return readPayload();
          },
        },
      });
      const pages = [page(failedIndex === 0), page(failedIndex === 1)];
      query.setData({
        pages,
        pageParams: ["private-cursor-0", "private-cursor-1"],
      } as never);
      expect(query.state.status).toBe("success");
      expect(handle.record).toHaveBeenLastCalledWith(
        "query.state",
        expect.objectContaining({
          dimensions: expect.objectContaining({
            error_kind: "unavailable",
            phase: "success",
          }),
          measurements: expect.objectContaining({ has_result: true }),
        }),
      );
      expect(handle.end).not.toHaveBeenCalledWith("recovered");
      // A new successful page does not heal a failed retained page.
      query.setData({
        pages: [...pages, page(false)],
        pageParams: [],
      } as never);
      expect(handle.end).not.toHaveBeenCalledWith("recovered");
      // Denial/expiry can empty the envelope without making the hook ready.
      query.setData({ pages: [], pageParams: [] } as never);
      expect(handle.end).not.toHaveBeenCalledWith("recovered");
      query.setData({
        pages: [page(false), page(false)],
        pageParams: [],
      } as never);
      expect(handle.record).toHaveBeenLastCalledWith(
        "query.recovered",
        expect.objectContaining({
          dimensions: expect.objectContaining({ error_kind: "none" }),
        }),
      );
      expect(handle.end).toHaveBeenCalledExactlyOnceWith("recovered");
      expect(readPayload).not.toHaveBeenCalled();
      expect(evidence()).not.toContain("private-cursor");
    },
  );

  it("starts failure evidence for an infinite stale success without a preceding Query error", () => {
    stop = bindMobileClientReadDiagnostics(client, cache);
    const query = client
      .getQueryCache()
      .build(client, options(undefined, "navigation", scope, "infinite"));
    query.setData({
      pages: [
        {
          result: { refreshFailed: true, data: "private-source-items" },
          lineage: 2,
        },
      ],
      pageParams: [],
    } as never);
    expect(fixture.begin).toHaveBeenCalledTimes(1);
    expect(fixture.handles[0].record).toHaveBeenLastCalledWith(
      "query.failure",
      expect.objectContaining({
        dimensions: expect.objectContaining({
          error_kind: "unavailable",
          phase: "success",
        }),
      }),
    );
    expect(evidence()).not.toContain("private-source-items");
  });

  it("ignores foreign scopes and unknown domains, resets on ABA and disposes both subscriptions", async () => {
    stop = bindMobileClientReadDiagnostics(client, cache);
    await client
      .fetchQuery(options(new Error("private"), "private-domain"))
      .catch(() => undefined);
    await client
      .fetchQuery(options(new Error("private"), "reading-core", "other-owner"))
      .catch(() => undefined);
    expect(fixture.begin).not.toHaveBeenCalled();
    await client
      .fetchQuery(options(new CacheReadError("unavailable")))
      .catch(() => undefined);
    const oldQuery = client.getQueryCache().find({ queryKey: key })!;
    const oldHandle = fixture.handles[0];
    cache.setScope("owner-b");
    expect(oldHandle.end).toHaveBeenCalledWith("scope_changed");
    client.clear();
    cache.setScope(scope);
    oldQuery.setState({
      error: new CacheReadError("obsolete"),
      status: "error",
    });
    expect(fixture.begin).toHaveBeenCalledTimes(1);
    await client
      .fetchQuery(options(new CacheReadError("invalid-response")))
      .catch(() => undefined);
    expect(fixture.begin).toHaveBeenCalledTimes(2);
    expect(fixture.handles[1].record.mock.calls).toHaveLength(4);
    stop();
    expect(fixture.handles[1].end).toHaveBeenCalledWith("unmount");
    const count = fixture.handles[1].record.mock.calls.length;
    await cache.invalidate(["reading-core"]);
    await client.fetchQuery(options()).catch(() => undefined);
    expect(fixture.handles[1].record.mock.calls).toHaveLength(count);
  });

  it("bounds failed sessions and closes a removed query", async () => {
    stop = bindMobileClientReadDiagnostics(client, cache);
    for (let index = 0; index < 6; index++) {
      await client
        .fetchQuery({
          ...options(new CacheReadError("unavailable")),
          queryKey: [index],
        })
        .catch(() => undefined);
    }
    expect(fixture.begin).toHaveBeenCalledTimes(3);
    client.removeQueries({ queryKey: [2] });
    expect(fixture.handles[2].end).toHaveBeenCalledWith("detached");
  });

  it("does not change query outcomes when optional diagnostics fail", async () => {
    fixture.begin.mockImplementation(() => {
      throw new Error("native diagnostics unavailable");
    });
    stop = bindMobileClientReadDiagnostics(client, cache);
    const failure = new CacheReadError("invalid-response");
    await expect(client.fetchQuery(options(failure))).rejects.toBe(failure);
    await expect(client.fetchQuery(options())).resolves.toMatchObject({
      result: { refreshFailed: false },
    });
  });
});
