import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  CacheSqlConnection,
  CacheSqlDatabase,
} from "@lumoralingo/shared/client-cache";

/** One private connection and serialized short transaction queue per rebuildable
 * database. The schema initializer must verify its application_id before use. */
export async function createDesktopCacheDatabase<T>(
  databasePath: string,
  initialize: (driver: CacheSqlDatabase) => Promise<T>,
) {
  mkdirSync(dirname(databasePath), { recursive: true });
  const database = new DatabaseSync(databasePath);
  let tail: Promise<unknown> = Promise.resolve();
  let closing = false;
  const connection: CacheSqlConnection = {
    async run(sql, values = []) {
      database.prepare(sql).run(...values);
    },
    async all<T>(sql: string, values = []) {
      return database.prepare(sql).all(...values) as T[];
    },
  };
  const driver: CacheSqlDatabase = {
    ...connection,
    transaction<T>(work: (tx: CacheSqlConnection) => Promise<T>): Promise<T> {
      if (closing) return Promise.reject(new Error("Client cache is closed"));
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
    const storage = await initialize(driver);
    // Verify ownership before changing the file's journal mode. NORMAL is only
    // for disposable data, never an implicit durability choice for business DBs.
    database.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL");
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
