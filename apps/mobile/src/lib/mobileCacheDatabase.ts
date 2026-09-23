import {
  createStorageDeadline,
  type CacheSqlConnection,
  type CacheSqlDatabase,
  type CacheSqlValue,
  type CachePersistenceObservation,
} from "@lumoralingo/shared/client-cache";

type Executor = ReturnType<typeof createStorageDeadline>;
let diagnosticSequence = 0;
// Expo may reuse a native connection across JS owners. Retain its executor
// across Fast Refresh too; module-local transaction tails are not sufficient.
const runtime = globalThis as typeof globalThis & {
  __lumoraCacheSqlExecutorsV1?: Map<string, Executor>;
};
function executorFor(path: string): Executor {
  const executors = (runtime.__lumoraCacheSqlExecutorsV1 ??= new Map());
  let executor = executors.get(path);
  if (!executor) {
    executor = createStorageDeadline(undefined, {
      maxPending: 1,
      executionDeadline: false,
    });
    executors.set(path, executor);
  }
  return executor;
}

function supportsSafeWal(version: unknown): boolean {
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version))
    return false;
  const [major, minor, patch] = version.split(".").map(Number);
  if (![major, minor, patch].every(Number.isSafeInteger)) return false;
  return (
    major > 3 ||
    (major === 3 &&
      (minor > 51 ||
        (minor === 51 && patch >= 3) ||
        (minor === 50 && patch >= 7) ||
        (minor === 44 && patch >= 6)))
  );
}

/** Keep loading lazy so an old native client can still fall back to online reads. */
export async function createMobileCacheDatabase<T>(
  directoryName: "client-read" | "client-media" | "client-page-images",
  filename: "client-read.sqlite" | "media-index.sqlite",
  initialize: (driver: CacheSqlDatabase) => Promise<T>,
  observe?: (event: CachePersistenceObservation) => void,
): Promise<T> {
  const FileSystem = await import("expo-file-system/legacy");
  const SQLite = await import("expo-sqlite");
  if (!FileSystem.cacheDirectory) throw new Error("Client cache unavailable");
  const directory = `${FileSystem.cacheDirectory}${directoryName}/`;
  await FileSystem.makeDirectoryAsync(directory, { intermediates: true });
  const nativeExecutor = executorFor(`${directory}${filename}`);
  const execute: Executor = (work, onLate, signal, observer) => {
    const operation = ++diagnosticSequence;
    const started = Date.now();
    return nativeExecutor(work, onLate, signal, (phase) => {
      observer?.(phase);
      observe?.({
        operation,
        family: "json-storage",
        phase: `native-${phase}`,
        elapsedMs: Math.max(0, Date.now() - started),
      });
    });
  };
  const database = await execute(() =>
    SQLite.openDatabaseAsync(filename, {}, directory),
  );
  const connection: CacheSqlConnection = {
    async run(sql, values = []) {
      await database.runAsync(sql, [...values]);
    },
    all<T>(sql: string, values: readonly CacheSqlValue[] = []) {
      return database.getAllAsync<T>(sql, [...values]);
    },
  };
  const driver: CacheSqlDatabase = {
    run: (sql, values) => execute(() => connection.run(sql, values)),
    all: <T>(sql: string, values?: readonly CacheSqlValue[]) =>
      execute(() => connection.all<T>(sql, values)),
    transaction<T>(
      work: (tx: CacheSqlConnection) => Promise<T>,
      signal?: AbortSignal,
    ): Promise<T> {
      return execute(
        async () => {
          await database.execAsync("BEGIN IMMEDIATE");
          try {
            const result = await work(connection);
            await database.execAsync("COMMIT");
            return result;
          } catch (error) {
            await database.execAsync("ROLLBACK");
            throw error;
          }
        },
        undefined,
        signal,
      );
    },
  };
  try {
    await execute(() =>
      database.execAsync(
        "PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON",
      ),
    );
    const storage = await initialize(driver);
    // Old native shells can outlive JS updates. Select by the actual native
    // engine, after the schema owner has rejected foreign databases.
    await execute(async () => {
      const runtime = await database.getFirstAsync<{ version: string }>(
        "SELECT sqlite_version() AS version",
      );
      const journalMode = supportsSafeWal(runtime?.version) ? "WAL" : "DELETE";
      await database.execAsync(
        `PRAGMA journal_mode = ${journalMode}; PRAGMA synchronous = ${journalMode === "WAL" ? "NORMAL" : "FULL"}`,
      );
      const applied = await database.getFirstAsync<{ journal_mode: string }>(
        "PRAGMA journal_mode",
      );
      if (applied?.journal_mode !== journalMode.toLowerCase()) {
        throw new Error("Client cache journal unavailable");
      }
    });
    return storage;
  } catch (error) {
    // Never close over an unresolved statement/transaction from this executor.
    await execute(() => database.closeAsync());
    throw error;
  }
}
