import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  CacheSqlConnection,
  CacheSqlDatabase,
  CacheSqlValue,
} from "@lumoralingo/shared/client-cache";

/** One private connection and serialized statement/transaction queue per
 * rebuildable database. The initializer must verify its application_id. */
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
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    if (closing) return Promise.reject(new Error("Client cache is closed"));
    const task = tail.then(work);
    tail = task.catch(() => undefined);
    return task;
  };
  const driver: CacheSqlDatabase = {
    run: (sql, values) => serial(() => connection.run(sql, values)),
    all: <T>(sql: string, values?: readonly CacheSqlValue[]) =>
      serial(() => connection.all<T>(sql, values)),
    transaction<T>(work: (tx: CacheSqlConnection) => Promise<T>): Promise<T> {
      return serial(async () => {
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
