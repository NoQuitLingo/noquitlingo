import type {
  CacheSqlConnection,
  CacheSqlDatabase,
  CacheSqlValue,
} from "@lumoralingo/shared/client-cache";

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
): Promise<T> {
  const FileSystem = await import("expo-file-system/legacy");
  const SQLite = await import("expo-sqlite");
  if (!FileSystem.cacheDirectory) throw new Error("Client cache unavailable");
  const directory = `${FileSystem.cacheDirectory}${directoryName}/`;
  await FileSystem.makeDirectoryAsync(directory, { intermediates: true });
  const database = await SQLite.openDatabaseAsync(filename, {}, directory);
  let tail: Promise<unknown> = Promise.resolve();
  const connection: CacheSqlConnection = {
    async run(sql, values = []) {
      await database.runAsync(sql, [...values]);
    },
    all<T>(sql: string, values: readonly CacheSqlValue[] = []) {
      return database.getAllAsync<T>(sql, [...values]);
    },
  };
  const driver: CacheSqlDatabase = {
    ...connection,
    transaction<T>(work: (tx: CacheSqlConnection) => Promise<T>): Promise<T> {
      const operation = tail.then(async () => {
        await database.execAsync("BEGIN IMMEDIATE");
        try {
          const result = await work(connection);
          await database.execAsync("COMMIT");
          return result;
        } catch (error) {
          await database.execAsync("ROLLBACK");
          throw error;
        }
      });
      tail = operation.catch(() => undefined);
      return operation;
    },
  };
  try {
    await database.execAsync(
      "PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON",
    );
    const storage = await initialize(driver);
    // Old native shells can outlive JS updates. Select by the actual native
    // engine, after the schema owner has rejected foreign databases.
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
    return storage;
  } catch (error) {
    await database.closeAsync();
    throw error;
  }
}
