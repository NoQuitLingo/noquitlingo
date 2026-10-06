import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createSqliteLocalDataStorage } from "@lumoralingo/shared/local-data";
import type {
  CacheSqlConnection,
  CacheSqlDatabase,
} from "@lumoralingo/shared/client-cache";

/** Electron owns remote-account records independently of the Python sidecar. */
export async function createDesktopLocalDataStore(path: string) {
  mkdirSync(dirname(path), { recursive: true });
  const database = new DatabaseSync(path);
  let tail: Promise<unknown> = Promise.resolve();
  let closing = false;
  const connection: CacheSqlConnection = {
    async run(sql, parameters = []) {
      database.prepare(sql).run(...parameters);
    },
    async all<T>(sql: string, parameters = []) {
      return database.prepare(sql).all(...parameters) as T[];
    },
  };
  const driver: CacheSqlDatabase = {
    ...connection,
    transaction<T>(work: (tx: CacheSqlConnection) => Promise<T>) {
      if (closing) return Promise.reject(new Error("Local data unavailable"));
      const task = tail.then(async () => {
        database.exec("BEGIN IMMEDIATE");
        try {
          const result = await work(connection);
          database.exec("COMMIT");
          return result;
        } catch (error) {
          database.exec("ROLLBACK");
          throw error;
        }
      });
      tail = task.catch(() => undefined);
      return task;
    },
  };
  try {
    database.exec("PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON");
    const storage = await createSqliteLocalDataStorage(driver);
    database.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL");
    return {
      ...storage,
      async close() {
        closing = true;
        await tail;
        database.close();
      },
    };
  } catch (error) {
    database.close();
    throw error;
  }
}
export type DesktopLocalDataStore = Awaited<
  ReturnType<typeof createDesktopLocalDataStore>
>;
