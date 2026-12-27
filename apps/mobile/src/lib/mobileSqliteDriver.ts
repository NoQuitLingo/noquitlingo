import type { DB } from "@op-engineering/op-sqlite";
import {
  createStorageDeadline,
  type CacheSqlConnection,
  type CacheSqlDatabase,
  type CacheSqlValue,
  type CacheStorageOperation,
} from "@noquitlingo/shared/client-cache";
import {
  createNativeSqliteTrace,
  type MobileSqliteObservation,
  type NativeSqliteWork,
} from "./mobileSqliteProfile";

type Executor = ReturnType<typeof createStorageDeadline>;
type NativeExecutor = <T>(
  kind: NativeSqliteWork,
  work: () => Promise<T>,
  signal?: AbortSignal,
) => CacheStorageOperation<T>;
type NativeDatabase = Pick<DB, "execute" | "close">;
type Location =
  | {
      directory: string;
      name: "client-read.sqlite" | "media-index.sqlite" | "client-data.sqlite";
    }
  | { memory: true };
type Owner = {
  execute: Executor;
  database?: NativeDatabase;
  leases: number;
  pending: Set<Promise<unknown>>;
  closeFailed: boolean;
  activeTrace?: ReturnType<typeof createNativeSqliteTrace>;
};

// OP does not pool connections for us. Both the connection and its executor
// must survive Fast Refresh; module-local transaction tails are insufficient.
const runtime = globalThis as typeof globalThis & {
  __noQuitLingoMobileSqliteOwnersV1?: Map<string, Owner>;
};
let diagnosticSequence = 0;
function createOwner(): Owner {
  return {
    execute: createStorageDeadline(undefined, {
      maxPending: 1,
      executionDeadline: false,
    }),
    leases: 0,
    pending: new Set(),
    closeFailed: false,
  };
}
function ownerFor(location: Location): Owner {
  // Identical names with location ':memory:' still create independent databases.
  if ("memory" in location) return createOwner();
  const owners = (runtime.__noQuitLingoMobileSqliteOwnersV1 ??= new Map());
  const key = `${location.directory}/${location.name}`;
  let owner = owners.get(key);
  if (!owner) {
    owner = createOwner();
    owners.set(key, owner);
  }
  return owner;
}

/** Internal native seam for the three cache roots and the independent probe.
 * Successful cache owners keep their lease for the app lifetime. Closing a
 * failed initializer/probe retires only that lease, never another live owner. */
export async function openMobileSqlite(
  location: Location,
  observe?: (event: MobileSqliteObservation) => void,
  detailed = false,
): Promise<{ database: CacheSqlDatabase; close: () => Promise<void> }> {
  const owner = ownerFor(location);
  owner.leases++;
  let retired = false;
  let closing: Promise<void> | undefined;
  const schedule: NativeExecutor = (kind, work, signal) => {
    const operation = ++diagnosticSequence;
    const started = Date.now();
    const trace =
      detailed && observe
        ? createNativeSqliteTrace(operation, kind)
        : undefined;
    const result = owner.execute(work, undefined, signal, (phase) => {
      if (phase === "started") {
        trace?.start();
        owner.activeTrace = trace;
      }
      const blocker =
        trace && phase === "not-started" && owner.activeTrace !== trace
          ? owner.activeTrace
          : undefined;
      // The successor may already have started before this completion report.
      if (
        owner.activeTrace === trace &&
        [
          "completed",
          "failed",
          "late-completed",
          "late-failed",
          "not-started",
        ].includes(phase)
      )
        owner.activeTrace = undefined;
      observe?.({
        operation,
        family: "json-storage",
        phase: `native-${phase}`,
        elapsedMs: Math.max(0, Date.now() - started),
        ...(trace ? { profile: trace.snapshot() } : {}),
        ...(blocker
          ? {
              blocker: {
                operation: blocker.operation,
                profile: blocker.snapshot(),
              },
            }
          : {}),
      });
    });
    owner.pending.add(result.completion);
    void result.completion.then(
      () => owner.pending.delete(result.completion),
      () => owner.pending.delete(result.completion),
    );
    return result;
  };
  const execute: NativeExecutor = (kind, work, signal) =>
    schedule(
      kind,
      async () => {
        if (retired || owner.closeFailed)
          throw new Error("Client cache unavailable");
        return work();
      },
      signal,
    );
  const close = (): Promise<void> => {
    if (closing) return closing;
    retired = true;
    owner.leases--;
    closing = (async () => {
      if (owner.leases !== 0) return;
      // Completion, not a caller's timeout, authorizes native close. Queued
      // work belonging to this retired lease fails before executing SQL.
      await Promise.allSettled([...owner.pending]);
      if (owner.leases !== 0 || !owner.database) return;
      const database = owner.database;
      await schedule("close", async () => {
        if (owner.leases !== 0 || owner.database !== database) return;
        try {
          database.close();
          owner.database = undefined;
        } catch (error) {
          // An uncertain native close must not yield a supposedly healthy
          // connection or an unbounded series of replacement connections.
          owner.closeFailed = true;
          throw error;
        }
      }).completion;
    })();
    return closing;
  };

  try {
    const native = await execute("open", async () => {
      if (!owner.database) {
        // Old native shells without OP can still use the online fallback.
        const { open } = await import("@op-engineering/op-sqlite");
        owner.database = open(
          "memory" in location
            ? { name: "client-cache-probe", location: ":memory:" }
            : { name: location.name, location: location.directory },
        );
      }
      return owner.database;
    });
    const statement = (sql: string, values: readonly CacheSqlValue[]) => {
      const trace = owner.activeTrace;
      if (!trace) return native.execute(sql, [...values]);
      const finish = trace.statement(sql, values);
      // Observation cannot replace a native result or failure, even if a
      // malformed diagnostic result shape cannot be counted.
      const record = (rows?: unknown) => {
        try {
          finish(rows);
        } catch {
          /* Diagnostics never own SQL. */
        }
      };
      try {
        return native.execute(sql, [...values]).then(
          (result) => {
            record(result.rows);
            return result;
          },
          (error: unknown) => {
            record();
            throw error;
          },
        );
      } catch (error) {
        record();
        throw error;
      }
    };
    const connection: CacheSqlConnection = {
      async run(sql, values = []) {
        await statement(sql, values);
      },
      async all<T>(sql: string, values: readonly CacheSqlValue[] = []) {
        // execute materializes ordinary JS rows. Do not leak lazy HostObjects
        // into shared validators, equality checks or serialization.
        return (await statement(sql, values)).rows as T[];
      },
    };
    const database: CacheSqlDatabase = {
      run: (sql, values) => execute("run", () => connection.run(sql, values)),
      all: <T>(sql: string, values?: readonly CacheSqlValue[]) =>
        execute("all", () => connection.all<T>(sql, values)),
      transaction<T>(
        work: (tx: CacheSqlConnection) => Promise<T>,
        signal?: AbortSignal,
      ): Promise<T> {
        return execute(
          "transaction",
          async () => {
            // OP's transaction helper uses synchronous BEGIN/COMMIT. Retain
            // our existing executor and asynchronous statement path instead.
            await connection.run("BEGIN IMMEDIATE");
            try {
              const result = await work(connection);
              await connection.run("COMMIT");
              return result;
            } catch (error) {
              await connection.run("ROLLBACK");
              throw error;
            }
          },
          signal,
        );
      },
    };
    return { database, close };
  } catch (error) {
    await close().catch(() => undefined);
    throw error;
  }
}
