import {
  isCancelledError,
  type Query,
  type QueryClient,
} from "@tanstack/react-query";
import {
  CacheReadError,
  CacheStorageNotStartedError,
  type ClientReadCache,
} from "@lumoralingo/shared/client-cache";
import {
  getLocalDataRuntime,
  LocalDataError,
} from "@lumoralingo/shared/local-data";
import {
  beginPreviewDiagnostics,
  PREVIEW_DIAGNOSTICS_ENABLED,
  type PreviewDiagnosticEventInput,
  type PreviewDiagnosticsHandle,
} from "./previewDiagnostics";
import { subscribeLibraryReadTrace } from "./libraryReadTrace";
import type { NativeSqliteProfile } from "../../lib/mobileSqliteProfile";

const MAX_HISTORY = 40;
const MAX_CAPTURES = 3;
const MAX_CAPTURE_EVENTS = 150;
const CAPTURE_MS = 15_000;
const ERROR_CODES = new Set([
  "unavailable",
  "unauthorized",
  "forbidden",
  "not-found",
  "invalid-response",
  "revision-changed",
  "obsolete",
  "missing",
  "storage-unavailable",
  "invalid-data",
  "retired",
  "conflict",
  "restricted",
]);
const errorKind = (error: unknown): string => {
  if (!error) return "none";
  if (error instanceof CacheStorageNotStartedError)
    return "storage-not-started";
  if (
    (error instanceof CacheReadError || error instanceof LocalDataError) &&
    ERROR_CODES.has(error.code)
  )
    return error.code;
  if (
    isCancelledError(error) ||
    (error instanceof Error && error.name === "AbortError")
  )
    return "cancelled";
  return "UNKNOWN";
};

function profileInput(
  profile?: NativeSqliteProfile,
): PreviewDiagnosticEventInput {
  if (!profile) return {};
  return {
    dimensions: {
      source_type: profile.work,
      trigger: profile.activeStatement,
      outcome: profile.slowestStatement,
    },
    measurements: {
      queue_ms: profile.queueMs,
      execution_ms: profile.executionMs,
      statement_count: profile.statements,
      statement_await_ms: profile.statementAwaitMs,
      active_statement_ms: profile.activeStatementMs,
      slowest_statement_ms: profile.slowestStatementMs,
      max_bindings: profile.maxBindings,
      max_result_rows: profile.maxResultRows,
      result_chars: profile.resultChars,
    },
  };
}

/** Decode only the local-query identity protocol. Never emit the decoded ID,
 * collection, search string, scope, query hash, or any payload field. */
function resourceIdentity(value: unknown) {
  if (typeof value !== "string") return null;
  const fixed: Record<string, string> = {
    "library:directory": "directory",
    "library:audiobook-shelf": "audiobooks",
    "library:comic-shelf": "comics",
    "library:comic-display-state": "comic-state",
  };
  if (Object.prototype.hasOwnProperty.call(fixed, value))
    return { id: value, kind: fixed[value] };
  try {
    const window: unknown = JSON.parse(value);
    if (!Array.isArray(window) || typeof window[0] !== "string") return null;
    const identity: unknown = JSON.parse(window[0]);
    if (Array.isArray(identity) && identity[0] === "library")
      return { id: window[0], kind: "books-page" };
  } catch {
    // Unknown resource shapes are not diagnostic identities.
  }
  return null;
}

/** Preview-only passive trace, triggered by the actual Books error branch.
 * Captures the original local error before the view model maps it to copy. */
export function bindMobileLibraryReadDiagnostics(
  client: QueryClient,
  cache: ClientReadCache,
) {
  if (!PREVIEW_DIAGNOSTICS_ENABLED) return () => undefined;
  let scope = cache.getScope();
  let tracked = new WeakMap<
    Query,
    {
      id: number;
      signature: string;
      fetching: boolean;
      began: number;
      elapsed: number;
    }
  >();
  let sequence = 0,
    captures = 0,
    lastView = "";
  let history: Array<{
    name: string;
    input: PreviewDiagnosticEventInput;
    at: number;
  }> = [];
  let active: PreviewDiagnosticsHandle | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let captured = 0,
    dropped = 0;
  const storage = new Set<number>();
  let running: number | undefined;
  const safely = (work: () => void) => {
    try {
      work();
    } catch {
      /* Diagnostic failure cannot become a product failure. */
    }
  };
  const pressure = () => ({
    storage_queued: storage.size,
    storage_running: running === undefined ? 0 : 1,
  });
  const append = (name: string, input: PreviewDiagnosticEventInput) => {
    if (!active) return;
    if (captured >= MAX_CAPTURE_EVENTS) {
      dropped++;
      return;
    }
    captured++;
    active.record(name, input);
  };
  const remember = (name: string, input: PreviewDiagnosticEventInput) => {
    history.push({ name, input, at: Date.now() });
    if (history.length > MAX_HISTORY) history.shift();
    append(name, input);
  };
  const finish = (outcome: string) => {
    clearTimeout(timer);
    timer = undefined;
    const handle = active;
    active = null;
    if (!handle) return;
    safely(() =>
      handle.record("trace.summary", {
        measurements: { dropped_events: dropped },
      }),
    );
    safely(() => {
      void handle.end(outcome).catch(() => undefined);
    });
  };
  const start = () => {
    if (active || captures >= MAX_CAPTURES) return;
    const handle = beginPreviewDiagnostics({
      module: "library_local_data",
      subjectType: "library",
      subjectId: `open-${captures + 1}`,
      observeApiRequests: false,
    });
    if (!handle) return;
    active = handle;
    captures++;
    captured = 0;
    dropped = 0;
    timer = setTimeout(() => finish("time_limit"), CAPTURE_MS);
    const now = Date.now();
    for (const event of history)
      append(event.name, {
        ...event.input,
        measurements: {
          ...event.input.measurements,
          preceding_ms: Math.max(0, now - event.at),
        },
      });
  };
  const inspect = (query: Query, force = false) => {
    const key = query.queryKey;
    if (
      !scope ||
      key[0] !== "local-data" ||
      key[1] !== scope ||
      key[3] !== "library"
    )
      return;
    const resource = resourceIdentity(key[4]);
    if (!resource) return;
    const runtime = getLocalDataRuntime(cache);
    const admission = runtime?.getAdmission();
    if (admission && (admission.scope !== scope || admission.epoch !== key[2]))
      return;
    let state = tracked.get(query);
    if (!state) {
      state = {
        id: ++sequence,
        signature: "",
        fetching: false,
        began: 0,
        elapsed: 0,
      };
      tracked.set(query, state);
    }
    const fetching = query.state.fetchStatus === "fetching";
    if (fetching && !state.fetching) state.began = Date.now();
    if (!fetching && state.fetching)
      state.elapsed = Math.max(0, Date.now() - state.began);
    state.fetching = fetching;
    // This is a LocalReadResult envelope, not a live/cache response. Only its
    // value presence and completeness are inspected, never the value itself.
    const envelope = query.state.data as
      { data?: unknown; complete?: boolean } | undefined;
    const input: PreviewDiagnosticEventInput = {
      dimensions: {
        source_type: resource.kind,
        phase: query.state.status,
        network_state: query.state.fetchStatus,
        error_kind: errorKind(query.state.error),
        capture_state: runtime?.refreshState(resource.id) ?? "unknown",
      },
      measurements: {
        query_sequence: state.id,
        observer_count: query.getObserversCount(),
        has_snapshot: envelope !== undefined,
        has_value: envelope?.data !== undefined,
        complete: envelope?.complete === true,
        read_ms: fetching ? 0 : state.elapsed,
        local_admitted: !!admission,
        ...pressure(),
      },
    };
    const signature = JSON.stringify(input);
    if (!force && state.signature === signature) return;
    state.signature = signature;
    remember("local.query", input);
  };
  const inspectCurrent = (force = false) => {
    const queries = client.getQueryCache().getAll();
    // Native failures can fill the preceding ring before React commits its
    // banner. Re-snapshot current reads, keeping mounted observers last so old
    // pagination windows cannot evict the visible view's original error.
    if (force)
      queries.sort((a, b) => a.getObserversCount() - b.getObserversCount());
    queries.forEach((query) => inspect(query, force));
  };
  const stopQueries = client.getQueryCache().subscribe((event) =>
    safely(() => {
      if (
        event.type === "updated" &&
        client.getQueryCache().get(event.query.queryHash) === event.query
      )
        inspect(event.query);
    }),
  );
  const stopTrace = subscribeLibraryReadTrace((event) =>
    safely(() => {
      if (!scope) return;
      if (event.kind === "storage") {
        const value = event.value;
        const phase = value.phase;
        const before = pressure();
        if (phase === "native-queued") {
          if (storage.size < 64) storage.add(value.operation);
        } else if (phase === "native-started") {
          storage.delete(value.operation);
          // One native slot. Drain starts its successor before reporting the
          // previous completion; that notification order is not native overlap.
          running = value.operation;
        } else {
          storage.delete(value.operation);
          if (running === value.operation) running = undefined;
        }
        const failed =
          phase === "native-not-started" ||
          phase === "native-failed" ||
          phase === "native-deadline" ||
          phase === "native-late-failed";
        const slow =
          (phase === "native-completed" || phase === "native-late-completed") &&
          value.elapsedMs >= 250;
        if (failed || slow) {
          const details = profileInput(value.profile);
          remember("local.storage", {
            elapsedMs: value.elapsedMs,
            dimensions: {
              ...details.dimensions,
              phase,
              error_kind: failed ? "storage-failure" : "none",
            },
            measurements: {
              ...details.measurements,
              operation_sequence: value.operation,
              ...before,
            },
          });
        }
        if (failed && value.blocker) {
          const { operation, profile } = value.blocker;
          const details = profileInput(profile);
          remember("local.blocker", {
            ...details,
            elapsedMs: profile.queueMs + profile.executionMs,
            dimensions: { ...details.dimensions, phase: "native-running" },
            measurements: {
              ...details.measurements,
              operation_sequence: operation,
              waiting_operation: value.operation,
              ...before,
            },
          });
        }
        return;
      }
      const view = event.value;
      if (view.scope !== scope) return;
      const input: PreviewDiagnosticEventInput = {
        dimensions: { error_kind: errorKind(view.failure) },
        measurements: {
          focused: view.focused,
          loading: view.loading,
          refreshing: view.refreshing,
          has_directory: view.hasDirectory,
          has_page: view.hasPage,
          cache_banner: view.cacheBanner,
          action_banner: view.actionBanner,
        },
      };
      const signature = JSON.stringify(input);
      if (signature === lastView) return;
      lastView = signature;
      inspectCurrent(view.focused && view.cacheBanner && !active);
      remember("books.view", input);
      if (view.focused && view.cacheBanner) start();
      else if (!view.focused) finish("blurred");
      else if (
        !view.cacheBanner &&
        !view.actionBanner &&
        view.hasDirectory &&
        view.hasPage &&
        !view.loading
      )
        finish("recovered");
    }),
  );
  const stopScope = cache.subscribe((change) =>
    safely(() => {
      if (change.kind !== "scope") return;
      finish("scope_changed");
      scope = change.scope;
      tracked = new WeakMap();
      history = [];
      storage.clear();
      running = undefined;
      sequence = 0;
      captures = 0;
      lastView = "";
    }),
  );
  safely(inspectCurrent);
  return () => {
    stopQueries();
    stopTrace();
    stopScope();
    finish("unmount");
    history = [];
    storage.clear();
  };
}
