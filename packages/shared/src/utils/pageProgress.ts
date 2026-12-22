import { runWithRequestDeadline } from "@noquitlingo/api";
export type PageProgressTransport = (
  path: string,
  init: RequestInit & {
    signal: AbortSignal;
    headers: Record<string, string>;
  },
) => Promise<Response>;

export type PageProgressIdentity = {
  scope: string;
  sourceType: "comic" | "pdf";
  sourceId: string;
  revision: string;
  pageCount: number;
};
export interface PageBookmark extends PageProgressIdentity {
  schema: 1;
  pageIndex: number;
  completed: boolean;
  pending: boolean;
  writeId: string;
  baseVersion: string | null;
  sent?: {
    writeId: string;
    pageIndex: number;
    completed: boolean;
    baseVersion: string;
  };
}
/** Business storage, never ClientReadCache. CAS is atomic across local writers.
 * Implementations must reject unavailable storage, not manufacture an empty row. */
export interface PageProgressStore {
  read(key: string): Promise<string | null>;
  compareAndSet(
    key: string,
    expected: string | null,
    next: string,
  ): Promise<boolean>;
  keys(): Promise<string[]>;
}
export const PAGE_PROGRESS_PREFIX = "lumoralingo:page-bookmark:v1:";
export function pageProgressKey(identity: PageProgressIdentity): string {
  return (
    PAGE_PROGRESS_PREFIX +
    JSON.stringify([
      identity.scope,
      identity.sourceType,
      identity.sourceId,
      identity.revision,
    ])
  );
}
export function parsePageBookmark(
  key: string,
  raw: string | null,
): PageBookmark | null {
  if (raw === null) return null;
  const row = JSON.parse(raw) as PageBookmark;
  if (
    !row ||
    row.schema !== 1 ||
    typeof row.scope !== "string" ||
    !row.scope ||
    !["comic", "pdf"].includes(row.sourceType) ||
    typeof row.sourceId !== "string" ||
    !row.sourceId.startsWith(`${row.sourceType}:`) ||
    !/^sha256:[a-f0-9]{64}$/.test(row.revision) ||
    !Number.isSafeInteger(row.pageCount) ||
    row.pageCount < 1 ||
    !Number.isSafeInteger(row.pageIndex) ||
    row.pageIndex < 0 ||
    row.pageIndex >= row.pageCount ||
    typeof row.completed !== "boolean" ||
    typeof row.pending !== "boolean" ||
    typeof row.writeId !== "string" ||
    !row.writeId ||
    (row.baseVersion !== null && !/^[a-f0-9]{64}$/.test(row.baseVersion)) ||
    pageProgressKey(row) !== key
  )
    throw new Error("Invalid page bookmark");
  if (
    row.sent &&
    (!row.pending ||
      typeof row.sent.writeId !== "string" ||
      !row.sent.writeId ||
      !Number.isSafeInteger(row.sent.pageIndex) ||
      row.sent.pageIndex < 0 ||
      row.sent.pageIndex >= row.pageCount ||
      typeof row.sent.completed !== "boolean" ||
      !/^[a-f0-9]{64}$/.test(row.sent.baseVersion))
  )
    throw new Error("Invalid sent page bookmark");
  return row;
}

interface RemotePosition {
  pageIndex: number | null;
  completed: boolean;
  version: string;
}
export interface PageProgressState {
  ready: boolean;
  resume: { pageIndex: number } | undefined;
  /** A failed first lookup is different from a pending one, never a page-zero bookmark. */
  resumeUnavailable: boolean;
  completed: boolean;
  localSaveFailed: boolean;
  revisionChanged: boolean;
  denied:
    "unauthorized" | "forbidden" | "not-found" | "revision-changed" | null;
  conflict: { localPage: number; remotePage: number } | null;
}
class RemoteFailure extends Error {
  constructor(readonly status: number) {
    super("Page progress unavailable");
  }
}
let sequence = 0;
const writer = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
const newWriteId = () => `${writer}:${++sequence}`;

/** One exact-document reader. Local persistence precedes HTTP and is independent
 * of connectivity. A frozen base is never silently rebased after a conflict. */
export function createPageProgressController(options: {
  identity: PageProgressIdentity;
  store: PageProgressStore;
  request: PageProgressTransport;
  isCurrent(): boolean;
  onSynced?: () => void;
}) {
  const { identity, store, request } = options;
  const key = pageProgressKey(identity);
  let alive = true;
  let interacted = false;
  let unsavedPage: number | null = null;
  let unsavedWriteId: string | null = null;
  let state: PageProgressState = {
    ready: false,
    resume: undefined,
    resumeUnavailable: false,
    completed: false,
    localSaveFailed: false,
    revisionChanged: false,
    denied: null,
    conflict: null,
  };
  const listeners = new Set<() => void>();
  let writes: Promise<unknown> = Promise.resolve();
  const commits = new Set<Promise<void>>();
  let disposal: Promise<void> | null = null;
  let flight: Promise<void> | null = null;
  const abort = new AbortController();
  const current = () => alive && options.isCurrent();
  const publish = (patch: Partial<PageProgressState>) => {
    if (!current()) return;
    state = { ...state, ...patch };
    listeners.forEach((listener) => listener());
  };
  const canRecoverLocal = () =>
    current() && !state.denied && !state.revisionChanged;
  const readLocal = () => runWithRequestDeadline(() => store.read(key), 2_000);
  const read = async (stillNeeded?: () => boolean) => {
    let raw;
    try {
      raw = await readLocal();
    } catch (error) {
      if (!canRecoverLocal() || stillNeeded?.() === false) throw error;
      raw = await readLocal();
    }
    const row = parsePageBookmark(key, raw);
    if (row && row.pageCount !== identity.pageCount)
      throw new Error("Page count changed");
    return { raw, row };
  };
  const replace = async (
    raw: string | null,
    row: PageBookmark,
    stillNeeded?: () => boolean,
  ) => {
    const next = JSON.stringify(row);
    const commit = () =>
      runWithRequestDeadline(() => {
        const result = store.compareAndSet(key, raw, next);
        // A local deadline is not a storage ACK. Retirement must also observe
        // actual CAS settlement, including a late commit or rejection.
        const settled = result.then(
          () => undefined,
          () => undefined,
        );
        commits.add(settled);
        void settled.then(() => commits.delete(settled));
        return result;
      }, 2_000);
    const stillCurrent = () => canRecoverLocal() && stillNeeded?.() !== false;
    const readBack = async () => {
      if (!stillCurrent()) return;
      // A native CAS may have succeeded before losing its reply. Use exact
      // row equality for sync receipts. Navigation writes own a new write ID.
      const observed = await readLocal();
      if (!stillCurrent()) return;
      if (
        observed === next ||
        (stillNeeded &&
          parsePageBookmark(key, observed)?.writeId === row.writeId)
      )
        return true;
      // A different durable row may have won while the reply was in flight.
      if (observed !== raw) return stillNeeded ? "superseded" : false;
    };
    try {
      return await commit();
    } catch (error) {
      const observed = await readBack();
      if (observed !== undefined) return observed;
      if (!stillCurrent()) throw error;
    }
    let retried: boolean;
    try {
      retried = await commit();
    } catch (error) {
      const observed = await readBack();
      if (observed !== undefined) return observed;
      throw error;
    }
    // The first attempt can land between readback and the retry's CAS check.
    if (!retried && stillNeeded) return (await readBack()) ?? "superseded";
    return retried;
  };
  const remote = async (
    method = "GET",
    row?: PageBookmark,
  ): Promise<RemotePosition> => {
    if (!current() || abort.signal.aborted)
      throw new Error("Retired page reader");
    return runWithRequestDeadline(
      async (signal) => {
        const params = new URLSearchParams({
          source_type: identity.sourceType,
          source_id: identity.sourceId,
          document_revision: identity.revision,
        });
        const response = await request(
          method === "GET"
            ? `/api/content/progress?${params}`
            : "/api/content/progress/sync",
          {
            method,
            signal,
            cache: "no-store",
            headers: row ? { "Content-Type": "application/json" } : {},
            ...(row
              ? {
                  body: JSON.stringify({
                    source_type: identity.sourceType,
                    source_id: identity.sourceId,
                    document_revision: identity.revision,
                    anchor: { kind: "page", index: row.pageIndex },
                    progress_version: row.baseVersion,
                    is_completed: row.completed,
                  }),
                }
              : {}),
          },
        );
        if (!response.ok) {
          await response.body?.cancel();
          throw new RemoteFailure(response.status);
        }
        const value = await response.json();
        if (
          value.source_type !== identity.sourceType ||
          value.source_id !== identity.sourceId ||
          value.document_revision !== identity.revision ||
          typeof value.progress_version !== "string" ||
          !/^[a-f0-9]{64}$/.test(value.progress_version) ||
          (value.anchor !== null &&
            (value.anchor?.kind !== "page" ||
              !Number.isSafeInteger(value.anchor.index) ||
              value.anchor.index < 0 ||
              value.anchor.index >= identity.pageCount))
        )
          throw new Error("Invalid page progress response");
        return {
          pageIndex: value.anchor?.index ?? null,
          completed: value.is_completed === true,
          version: value.progress_version,
        };
      },
      15_000,
      abort.signal,
    );
  };
  const record = (position: RemotePosition): PageBookmark => ({
    ...identity,
    schema: 1,
    pageIndex: position.pageIndex ?? 0,
    completed: position.completed,
    baseVersion: position.version,
    pending: false,
    writeId: newWriteId(),
  });
  const terminal = (error: unknown) => {
    if (!(error instanceof RemoteFailure)) return;
    // Only a revision-bound GET reaches here with 409. A sync write conflict
    // is re-read below before it can withdraw an offline PDF directory.
    if (error.status === 409)
      publish({
        revisionChanged: true,
        denied: identity.sourceType === "pdf" ? "revision-changed" : null,
      });
    if ([401, 403, 404, 410].includes(error.status))
      publish({
        denied:
          error.status === 401
            ? "unauthorized"
            : error.status === 403
              ? "forbidden"
              : "not-found",
      });
  };
  const sync = (): Promise<void> => {
    if (flight) return flight;
    if (!current() || state.revisionChanged || state.denied)
      return Promise.resolve();
    let followup = false;
    flight = (async () => {
      await writes.catch(() => undefined);
      let snapshot: Awaited<ReturnType<typeof read>>;
      try {
        snapshot = await read();
      } catch {
        publish({ localSaveFailed: true });
        return;
      }
      if (!current()) return;
      let server: RemotePosition;
      try {
        server = await remote();
      } catch (error) {
        terminal(error);
        if (
          !state.resume &&
          !state.resumeUnavailable &&
          !state.denied &&
          !state.revisionChanged
        )
          publish({ resumeUnavailable: true });
        return;
      }
      if (!current()) return;
      let row = snapshot.row;
      if (!row?.pending) {
        const next = record(server);
        try {
          if (await replace(snapshot.raw, next))
            publish({
              ready: true,
              resume: interacted ? state.resume : { pageIndex: next.pageIndex },
              resumeUnavailable: false,
              completed: next.completed,
              localSaveFailed: unsavedWriteId !== null,
            });
          else followup = true;
        } catch {
          publish({ localSaveFailed: true });
        }
        return;
      }
      const equal = (position: RemotePosition, target: PageBookmark) =>
        position.pageIndex === target.pageIndex &&
        (!target.completed || position.completed);
      let target = row.sent ? { ...row, ...row.sent } : row;
      if (!row.sent && !equal(server, target)) {
        if (
          row.baseVersion !== server.version &&
          server.pageIndex !== row.pageIndex &&
          (row.baseVersion !== null || server.pageIndex !== null)
        ) {
          if (!interacted)
            publish({
              conflict: {
                localPage: row.pageIndex,
                remotePage: server.pageIndex ?? 0,
              },
            });
          return;
        }
        // Persist the exact sent ancestor as well as the latest bookmark. After
        // process death, a newer local page can recover this ancestor's lost ACK.
        row = {
          ...row,
          baseVersion: server.version,
          sent: {
            writeId: row.writeId,
            pageIndex: row.pageIndex,
            completed: row.completed,
            baseVersion: server.version,
          },
        };
        try {
          if (!(await replace(snapshot.raw, row))) {
            followup = true;
            return;
          }
          target = { ...row, ...row.sent };
        } catch {
          publish({ localSaveFailed: true });
          return;
        }
      }
      if (!current()) return;
      if (!equal(server, target)) {
        try {
          server = await remote("POST", target);
        } catch (error) {
          if (error instanceof RemoteFailure && error.status === 409) {
            // GET distinguishes another position from replaced document bytes.
            try {
              const newer = await remote();
              if (!interacted)
                publish({
                  conflict: {
                    localPage: row.pageIndex,
                    remotePage: newer.pageIndex ?? 0,
                  },
                });
            } catch (readError) {
              terminal(readError);
            }
          } else terminal(error);
          return;
        }
      }
      if (!current() || !equal(server, target)) return;
      try {
        for (let attempt = 0; attempt < 4; attempt++) {
          const latest = await read();
          if (!current()) return;
          if (
            !latest.row?.pending ||
            (latest.row.sent
              ? latest.row.sent.writeId !== target.writeId
              : latest.row.writeId !== target.writeId)
          )
            return;
          const pending = latest.row.writeId !== target.writeId;
          const next = {
            ...latest.row,
            pending,
            baseVersion: server.version,
            completed: latest.row.completed || server.completed,
          };
          delete next.sent;
          if (await replace(latest.raw, next)) {
            followup = pending;
            publish({ conflict: null });
            if (current()) options.onSynced?.();
            break;
          }
        }
      } catch {
        publish({ localSaveFailed: true });
      }
    })().finally(() => {
      flight = null;
      if (followup && current()) return sync();
    });
    return flight;
  };
  const save = (pageIndex: number): Promise<void> => {
    if (!current() || state.denied || state.revisionChanged)
      return Promise.resolve();
    if (
      !Number.isSafeInteger(pageIndex) ||
      pageIndex < 0 ||
      pageIndex >= identity.pageCount
    )
      return Promise.reject(new Error("Invalid page position"));
    interacted = true;
    unsavedPage = pageIndex;
    // Capture an identity for this precise action, not after awaiting another write.
    const writeId = newWriteId();
    unsavedWriteId = writeId;
    const stillNeeded = () => unsavedWriteId === writeId;
    const operation = writes
      .catch(() => undefined)
      .then(async () => {
        for (let attempt = 0; attempt < 4; attempt++) {
          const { row, raw } = await read(stillNeeded);
          const next: PageBookmark = {
            ...identity,
            schema: 1,
            pageIndex,
            completed: Boolean(
              row?.completed || pageIndex === identity.pageCount - 1,
            ),
            pending: true,
            writeId,
            baseVersion: row?.baseVersion ?? null,
            ...(row?.sent ? { sent: row.sent } : {}),
          };
          // Already-requested local writes may finish under the captured old scope;
          // they never send through a replacement account's transport.
          const saved =
            row?.writeId === writeId || (await replace(raw, next, stillNeeded));
          if (saved) {
            if (stillNeeded()) {
              unsavedPage = null;
              unsavedWriteId = null;
            }
            if (saved === "superseded") {
              if (unsavedWriteId === null) publish({ localSaveFailed: false });
              return;
            }
            publish({
              ready: true,
              resume: { pageIndex },
              completed: next.completed,
              localSaveFailed: false,
              conflict: null,
            });
            return;
          }
        }
        throw new Error("Page bookmark contention");
      })
      .catch((error: unknown) => {
        if (stillNeeded()) publish({ localSaveFailed: true });
        throw error;
      });
    writes = operation;
    void operation.then(
      () => sync(),
      () => undefined,
    );
    return operation;
  };
  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async open() {
      try {
        const { row } = await read();
        if (!interacted)
          publish({
            ready: true,
            resume: row ? { pageIndex: row.pageIndex } : undefined,
            completed: row?.completed ?? false,
            localSaveFailed: false,
          });
      } catch {
        publish({ localSaveFailed: true });
        return;
      }
      void sync();
    },
    save,
    sync,
    canWrite: () =>
      current() && state.ready && !state.denied && !state.revisionChanged,
    markRevisionChanged() {
      publish({ revisionChanged: true });
      abort.abort();
    },
    async retry() {
      if (unsavedPage !== null) await save(unsavedPage);
      else {
        try {
          const { row } = await read();
          publish({
            ready: true,
            resume:
              state.resume ?? (row ? { pageIndex: row.pageIndex } : undefined),
            localSaveFailed: false,
          });
        } catch {
          publish({ localSaveFailed: true });
          return;
        }
      }
      await sync();
    },
    async choose(choice: "local" | "remote") {
      if (!current() || !state.conflict) return;
      const snapshot = await read();
      const server = await remote();
      if (!current() || !snapshot.row) return;
      const next =
        choice === "local"
          ? {
              ...snapshot.row,
              baseVersion: server.version,
              writeId: newWriteId(),
              pending: true,
            }
          : {
              ...record(server),
              completed: snapshot.row.completed || server.completed,
              pending: snapshot.row.completed && !server.completed,
            };
      delete next.sent;
      if (!(await replace(snapshot.raw, next))) return;
      publish({
        conflict: null,
        resume: { pageIndex: next.pageIndex },
        completed: next.completed,
      });
      void sync();
      return next.pageIndex;
    },
    dispose(): Promise<void> {
      if (disposal) return disposal;
      alive = false;
      abort.abort();
      listeners.clear();
      // Drain accepted saves (including queued ones), never the remote flight.
      // Both failure and success release the caller's retirement handoff.
      disposal = writes
        .then(
          () => undefined,
          () => undefined,
        )
        .then(async () => {
          await Promise.all(commits);
        });
      return disposal;
    },
  };
}
