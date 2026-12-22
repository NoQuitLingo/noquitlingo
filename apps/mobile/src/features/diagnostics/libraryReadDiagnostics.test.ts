import { QueryClient } from "@tanstack/react-query";
import {
  CacheReadError,
  ClientReadCache,
  createMemoryCacheStorage,
  createStorageDeadline,
} from "@noquitlingo/shared/client-cache";
import { libraryPageLocalResource } from "@noquitlingo/shared/local-data";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bindMobileLibraryReadDiagnostics } from "./libraryReadDiagnostics";
import {
  observeLibraryStorage,
  observeLibraryView,
  type LibraryViewObservation,
} from "./libraryReadTrace";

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
const scope = "private-server:private-account";
const page = libraryPageLocalResource(
  async () => {
    throw new Error("must not request");
  },
  {
    sourceId: "private-source",
    collectionKey: "private-collection",
    locale: "en-US",
    limit: 36,
    search: "private-search",
  },
);
let cache: ClientReadCache;
let client: QueryClient;
let stop: (() => void) | undefined;
const view = (changes: Partial<LibraryViewObservation> = {}) =>
  observeLibraryView({
    scope,
    focused: true,
    loading: false,
    refreshing: false,
    hasDirectory: false,
    hasPage: false,
    cacheBanner: true,
    actionBanner: false,
    failure: new CacheReadError("unavailable"),
    ...changes,
  });
const queryKey = (owner = scope) => [
  "local-data",
  owner,
  1,
  page.feature,
  page.queryKey,
];
const evidence = () =>
  JSON.stringify({
    begin: fixture.begin.mock.calls,
    events: fixture.handles.map((handle) => handle.record.mock.calls),
  });

beforeEach(() => {
  fixture.enabled = true;
  fixture.handles = [];
  fixture.begin.mockReset().mockImplementation(() => {
    const handle = { record: vi.fn(), end: vi.fn(async () => undefined) };
    fixture.handles.push(handle);
    return handle;
  });
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope(scope);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => {
  stop?.();
  stop = undefined;
  client.clear();
  cache.dispose();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Preview Library local-read trace", () => {
  it("does no observation without the flag and does not upload healthy or hidden views", async () => {
    fixture.enabled = false;
    const subscribe = vi.spyOn(cache, "subscribe");
    stop = bindMobileLibraryReadDiagnostics(client, cache);
    view();
    expect(subscribe).not.toHaveBeenCalled();
    expect(fixture.begin).not.toHaveBeenCalled();
    stop();
    fixture.enabled = true;
    stop = bindMobileLibraryReadDiagnostics(client, cache);
    await client.fetchQuery({
      queryKey: queryKey(),
      queryFn: async () => ({ data: {}, complete: true }),
    });
    view({
      cacheBanner: false,
      hasDirectory: true,
      hasPage: true,
      failure: null,
    });
    view({ focused: false });
    view({ cacheBanner: false, actionBanner: true });
    expect(fixture.begin).not.toHaveBeenCalled();
  });

  it("preserves the real queue-admission failure before generic copy, then records UI recovery without retrying", async () => {
    vi.useFakeTimers();
    stop = bindMobileLibraryReadDiagnostics(client, cache);
    const execute = createStorageDeadline(2000, {
      maxPending: 1,
      executionDeadline: false,
    });
    const began = Date.now();
    const observe =
      (operation: number) =>
      (phase: Parameters<NonNullable<Parameters<typeof execute>[3]>>[0]) =>
        observeLibraryStorage({
          operation,
          family: "json-storage",
          phase: `native-${phase}`,
          elapsedMs: Date.now() - began,
        });
    let release!: () => void;
    const blocker = execute(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      undefined,
      undefined,
      observe(1),
    );
    const read = vi.fn(() =>
      execute(
        async () => ({ data: { title: "private-title" }, complete: true }),
        undefined,
        undefined,
        observe(2),
      ),
    );
    const options = { queryKey: queryKey(), queryFn: read };
    const failure = client.fetchQuery(options).catch((error) => error);
    await vi.advanceTimersByTimeAsync(2000);
    expect((await failure).name).toBe("CacheStorageNotStartedError");
    expect(fixture.begin).not.toHaveBeenCalled();
    view();
    const handle = fixture.handles[0];
    expect(handle.record).toHaveBeenCalledWith(
      "local.query",
      expect.objectContaining({
        dimensions: expect.objectContaining({
          source_type: "books-page",
          phase: "error",
          error_kind: "storage-not-started",
        }),
        measurements: expect.objectContaining({
          has_value: false,
          read_ms: 2000,
        }),
      }),
    );
    expect(handle.record).toHaveBeenCalledWith(
      "local.storage",
      expect.objectContaining({
        elapsedMs: 2000,
        dimensions: expect.objectContaining({ phase: "native-not-started" }),
        measurements: expect.objectContaining({
          storage_queued: 1,
          storage_running: 1,
        }),
      }),
    );
    expect(handle.record).toHaveBeenCalledWith(
      "books.view",
      expect.objectContaining({
        dimensions: { error_kind: "unavailable" },
        measurements: expect.objectContaining({ cache_banner: true }),
      }),
    );
    release();
    await blocker;
    await client.fetchQuery(options);
    expect(read).toHaveBeenCalledTimes(2);
    // A successful query alone is not proof that the error banner disappeared.
    expect(handle.end).not.toHaveBeenCalled();
    view({
      cacheBanner: false,
      hasDirectory: true,
      hasPage: true,
      failure: null,
    });
    expect(handle.end).toHaveBeenCalledExactlyOnceWith("recovered");
    for (const privateValue of [
      scope,
      "private-source",
      "private-collection",
      "private-search",
      "private-title",
    ])
      expect(evidence()).not.toContain(privateValue);
  });

  it("captures the running blocker before it completes, with only tags and counters", () => {
    stop = bindMobileLibraryReadDiagnostics(client, cache);
    observeLibraryStorage({
      operation: 119,
      family: "json-storage",
      phase: "native-started",
      elapsedMs: 0,
    });
    observeLibraryStorage({
      operation: 149,
      family: "json-storage",
      phase: "native-queued",
      elapsedMs: 0,
    });
    observeLibraryStorage({
      operation: 149,
      family: "json-storage",
      phase: "native-not-started",
      elapsedMs: 2000,
      blocker: {
        operation: 119,
        profile: {
          work: "transaction",
          queueMs: 300,
          executionMs: 2200,
          statements: 4,
          statementAwaitMs: 2150,
          activeStatement: "commit",
          activeStatementMs: 2100,
          slowestStatement: "records-write.statistics",
          slowestStatementMs: 50,
          maxBindings: 880,
          maxResultRows: 1,
          resultChars: 0,
        },
      },
    });
    view();
    expect(fixture.handles[0].record).toHaveBeenCalledWith(
      "local.blocker",
      expect.objectContaining({
        elapsedMs: 2500,
        dimensions: {
          phase: "native-running",
          source_type: "transaction",
          trigger: "commit",
          outcome: "records-write.statistics",
        },
        measurements: expect.objectContaining({
          operation_sequence: 119,
          waiting_operation: 149,
          queue_ms: 300,
          execution_ms: 2200,
          statement_count: 4,
          statement_await_ms: 2150,
          active_statement_ms: 2100,
          slowest_statement_ms: 50,
          max_bindings: 880,
          max_result_rows: 1,
          result_chars: 0,
        }),
      }),
    );
  });

  it("distinguishes a successful empty read from a thrown storage error and ignores arbitrary errors and keys", async () => {
    stop = bindMobileLibraryReadDiagnostics(client, cache);
    await client.fetchQuery({
      queryKey: queryKey(),
      queryFn: async () => ({ complete: false }),
    });
    await client
      .fetchQuery({
        queryKey: ["local-data", scope, 1, "library", "private-unknown-key"],
        queryFn: async () => {
          throw new Error("private-message");
        },
      })
      .catch(() => undefined);
    // Unrelated slow native work can evict query events before React commits
    // the banner. Its current query evidence must still enter the capture.
    for (let operation = 0; operation < 80; operation++)
      observeLibraryStorage({
        operation,
        family: "json-storage",
        phase: "native-completed",
        elapsedMs: 500,
      });
    expect(fixture.begin).not.toHaveBeenCalled();
    view();
    expect(fixture.handles[0].record).toHaveBeenCalledWith(
      "local.query",
      expect.objectContaining({
        dimensions: expect.objectContaining({
          source_type: "books-page",
          phase: "success",
          error_kind: "none",
        }),
        measurements: expect.objectContaining({
          has_snapshot: true,
          has_value: false,
        }),
      }),
    );
    await client
      .fetchQuery({
        queryKey: queryKey(),
        queryFn: async () => {
          throw Object.assign(new Error("private-message"), {
            code: "private-code",
          });
        },
      })
      .catch(() => undefined);
    expect(fixture.handles[0].record).toHaveBeenCalledWith(
      "local.query",
      expect.objectContaining({
        dimensions: expect.objectContaining({ error_kind: "UNKNOWN" }),
      }),
    );
    expect(evidence()).not.toContain("private-");
  });

  it("fences prior-account callbacks and clears their context on scope change", async () => {
    stop = bindMobileLibraryReadDiagnostics(client, cache);
    await client
      .fetchQuery({
        queryKey: queryKey(),
        queryFn: async () => {
          throw new CacheReadError("forbidden");
        },
      })
      .catch(() => undefined);
    view();
    cache.setScope("next-private-account");
    expect(fixture.handles[0].end).toHaveBeenCalledWith("scope_changed");
    view();
    expect(fixture.begin).toHaveBeenCalledTimes(1);
    view({ scope: "next-private-account" });
    const second = fixture.handles[1];
    expect(
      second.record.mock.calls.some(([name]) => name === "local.query"),
    ).toBe(false);
    expect(JSON.stringify(second.record.mock.calls)).not.toContain("forbidden");
    stop();
    expect(second.end).toHaveBeenCalledWith("unmount");
    view({ scope: "next-private-account", loading: true });
    expect(fixture.begin).toHaveBeenCalledTimes(2);
  });

  it("bounds preceding context, capture events, lifetime and repeated captures", async () => {
    vi.useFakeTimers();
    stop = bindMobileLibraryReadDiagnostics(client, cache);
    const storageFailure = (operation: number) =>
      observeLibraryStorage({
        operation,
        family: "json-storage",
        phase: "native-not-started",
        elapsedMs: 2000,
      });
    for (let i = 0; i < 80; i++) storageFailure(i);
    view();
    const first = fixture.handles[0];
    expect(first.record.mock.calls.length).toBeLessThanOrEqual(40);
    for (let i = 80; i < 280; i++) storageFailure(i);
    expect(first.record.mock.calls.length).toBeLessThanOrEqual(150);
    await vi.advanceTimersByTimeAsync(15000);
    expect(first.end).toHaveBeenCalledWith("time_limit");
    expect(first.record).toHaveBeenLastCalledWith("trace.summary", {
      measurements: { dropped_events: expect.any(Number) },
    });
    expect(
      first.record.mock.lastCall?.[1].measurements.dropped_events,
    ).toBeGreaterThan(0);
    for (let i = 0; i < 4; i++) {
      view({ focused: false });
      view();
    }
    expect(fixture.begin).toHaveBeenCalledTimes(3);
  });

  it("isolates uploader exceptions from reads and view/storage producers", async () => {
    fixture.begin.mockImplementation(() => {
      throw new Error("diagnostics unavailable");
    });
    stop = bindMobileLibraryReadDiagnostics(client, cache);
    expect(() => view()).not.toThrow();
    expect(() =>
      observeLibraryStorage({
        operation: 1,
        family: "json-storage",
        phase: "native-failed",
        elapsedMs: 10,
      }),
    ).not.toThrow();
    const read = vi.fn(async () => ({ data: {}, complete: true }));
    await expect(
      client.fetchQuery({ queryKey: queryKey(), queryFn: read }),
    ).resolves.toEqual({ data: {}, complete: true });
    expect(read).toHaveBeenCalledTimes(1);
  });
});
