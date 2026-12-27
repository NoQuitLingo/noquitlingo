import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createSqliteLocalDataStorage } from "@noquitlingo/shared/local-data/sqlite";
import type {
  CacheSqlConnection,
  CacheSqlDatabase,
} from "@noquitlingo/shared/client-cache";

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
  // Reads share transaction ownership too: a second caller must never observe
  // intermediate rows on this same connection. Transaction work uses the private
  // connection directly, rather than recursively queueing behind itself.
  const schedule = <T>(work: () => Promise<T>): Promise<T> => {
    if (closing) return Promise.reject(new Error("Local data unavailable"));
    const task = tail.then(work);
    tail = task.catch(() => undefined);
    return task;
  };
  const driver: CacheSqlDatabase = {
    run: (sql, parameters) => schedule(() => connection.run(sql, parameters)),
    all: <T>(
      sql: string,
      parameters?: Parameters<CacheSqlConnection["all"]>[1],
    ) => schedule(() => connection.all<T>(sql, parameters)),
    transaction<T>(work: (tx: CacheSqlConnection) => Promise<T>) {
      return schedule(async () => {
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
