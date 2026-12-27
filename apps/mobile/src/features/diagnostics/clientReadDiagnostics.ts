import {
  isCancelledError,
  type Query,
  type QueryClient,
} from "@tanstack/react-query";
import {
  CacheReadError,
  CLIENT_CACHE_LIMITS,
  type ClientReadCache,
} from "@noquitlingo/shared/client-cache";
import {
  beginPreviewDiagnostics,
  PREVIEW_DIAGNOSTICS_ENABLED,
  type PreviewDiagnosticEventInput,
  type PreviewDiagnosticsHandle,
} from "./previewDiagnostics";

const MAX_CONTEXT = 16;
const MAX_FAILURE_SESSIONS = 3;
const ERROR_CODES = new Set([
  "unavailable",
  "unauthorized",
  "forbidden",
  "not-found",
  "invalid-response",
  "revision-changed",
  "obsolete",
]);
const ERROR_STAGES = new Set([
  "cancelled",
  "runtime-fence",
  "storage-fence",
  "page-publish",
]);
const domainName = (value: unknown) =>
  typeof value === "string" &&
  Object.prototype.hasOwnProperty.call(CLIENT_CACHE_LIMITS.domains, value)
    ? value
    : "UNKNOWN";
const errorCode = (error: unknown): string => {
  if (error instanceof CacheReadError && ERROR_CODES.has(error.code))
    return error.code;
  if (
    isCancelledError(error) ||
    (error instanceof Error && error.name === "AbortError")
  )
    return "cancelled";
  return "UNKNOWN";
};
const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : undefined;

/** Failure-only Preview evidence. Never reads payload fields beyond the shared
 * query envelope, and never changes query/cache ownership or retry behavior. */
export function bindMobileClientReadDiagnostics(
  client: QueryClient,
  cache: ClientReadCache,
) {
  if (!PREVIEW_DIAGNOSTICS_ENABLED) return () => undefined;
  let scope = cache.getScope();
  let queryIds = new WeakMap<Query, { id: number; signature: string }>();
  let nextId = 0;
  let started = 0;
  let history: Array<{
    name: string;
    input: PreviewDiagnosticEventInput;
    at: number;
  }> = [];
  let active: { query: Query; handle: PreviewDiagnosticsHandle } | undefined;

  const safely = (operation: () => void) => {
    try {
      operation();
    } catch {
      // Optional diagnostics must never turn a successful query into a failure.
    }
  };

  const finish = (outcome: string) => {
    const previous = active;
    active = undefined;
    if (previous)
      safely(() => {
        void previous.handle.end(outcome).catch(() => undefined);
      });
  };
  const remember = (name: string, input: PreviewDiagnosticEventInput) => {
    history.push({ name, input, at: Date.now() });
    if (history.length > MAX_CONTEXT) history.shift();
    active?.handle.record(name, input);
  };
  const inspect = (query: Query) => {
    const meta = record(query.meta?.noQuitLingoClientRead);
    if (!scope || meta?.scope !== scope) return;
    const domain = domainName(meta.domain);
    if (domain === "UNKNOWN") return;
    const shape = meta.shape;
    if (shape !== "live" && shape !== "single" && shape !== "infinite") return;
    let tracked = queryIds.get(query);
    if (!tracked) {
      tracked = { id: ++nextId, signature: "" };
      queryIds.set(query, tracked);
    }
    // Live queries return domain data, including null. Their fields are never
    // diagnostic envelopes; only the owning hook's metadata selects a shape.
    const snapshot = shape === "live" ? undefined : record(query.state.data);
    const result = shape === "single" ? record(snapshot?.result) : undefined;
    const pages =
      shape === "infinite" && Array.isArray(snapshot?.pages)
        ? snapshot.pages
        : [];
    // Infinite queries wrap each cache result in { result, lineage }. The
    // Query may succeed while any retained page still reports refreshFailed.
    const pageResults = pages.map((page) => record(record(page)?.result));
    const hasResult =
      shape === "live"
        ? query.state.data !== undefined
        : !!result || pageResults.some(Boolean);
    const refreshFailed =
      result?.refreshFailed || pageResults.some((page) => page?.refreshFailed);
    const failure =
      (shape === "single" ? snapshot?.error : undefined) ?? query.state.error;
    const code = failure
      ? errorCode(failure)
      : refreshFailed
        ? "unavailable"
        : "none";
    const input: PreviewDiagnosticEventInput = {
      dimensions: {
        source_type: domain,
        phase: query.state.status,
        network_state: query.state.fetchStatus,
        error_kind: code,
        trigger:
          failure instanceof CacheReadError &&
          failure.stage &&
          ERROR_STAGES.has(failure.stage)
            ? failure.stage
            : "UNKNOWN",
      },
      measurements: {
        query_sequence: tracked.id,
        has_snapshot: query.state.data !== undefined,
        has_result: hasResult,
        observer_count: query.getObserversCount(),
      },
    };
    const signature = JSON.stringify(input);
    if (tracked.signature === signature) return;
    tracked.signature = signature;
    remember("query.state", input);
    if (code !== "none" && query.state.fetchStatus === "idle") {
      if (active?.query === query || started >= MAX_FAILURE_SESSIONS) return;
      finish("superseded");
      // Only an ephemeral local sequence is hashed; no raw query/source/scope ID.
      const handle = beginPreviewDiagnostics({
        module: "client_read_cache",
        subjectType: "query",
        subjectId: `query-${tracked.id}`,
        observeApiRequests: false,
      });
      if (!handle) return;
      started += 1;
      active = { query, handle };
      const now = Date.now();
      for (const event of history)
        handle.record(event.name, {
          ...event.input,
          measurements: {
            ...event.input.measurements,
            preceding_ms: Math.max(0, now - event.at),
          },
        });
      handle.record("query.failure", input);
    } else if (
      active?.query === query &&
      code === "none" &&
      hasResult &&
      query.state.status === "success" &&
      query.state.fetchStatus === "idle"
    ) {
      active.handle.record("query.recovered", input);
      finish("recovered");
    }
  };
  const stopCache = cache.subscribe((change) =>
    safely(() => {
      if (change.kind === "scope") {
        finish("scope_changed");
        scope = change.scope;
        queryIds = new WeakMap();
        history = [];
        nextId = 0;
        started = 0;
        return;
      }
      if (!scope || change.scope !== scope) return;
      for (const domain of change.domains ?? ["all"])
        remember("cache.invalidation", {
          dimensions: {
            source_type: domain === "all" ? "all" : domainName(domain),
            phase: change.kind,
            error_kind:
              change.reason && ERROR_CODES.has(change.reason)
                ? change.reason
                : "none",
          },
        });
    }),
  );
  const stopQueries = client.getQueryCache().subscribe((event) => {
    safely(() => {
      if (event.type === "removed") {
        if (active?.query === event.query) finish("detached");
      } else if (
        (event.type === "updated" || event.type === "added") &&
        client.getQueryCache().get(event.query.queryHash) === event.query
      )
        inspect(event.query);
    });
  });
  // Child effects can start queries before this root effect subscribes.
  client
    .getQueryCache()
    .getAll()
    .forEach((query) => safely(() => inspect(query)));
  return () => {
    stopQueries();
    stopCache();
    finish("unmount");
    history = [];
    queryIds = new WeakMap();
  };
}
