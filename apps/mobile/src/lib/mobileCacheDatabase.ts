import type {
  CacheSqlConnection,
  CacheSqlDatabase,
  CacheSqlValue,
} from "@lumoralingo/shared/client-cache";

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
    await database.execAsync(
      "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL",
    );
    return storage;
  } catch (error) {
    await database.closeAsync();
    throw error;
  }
}
