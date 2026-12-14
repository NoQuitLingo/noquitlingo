import { createRequire } from "node:module";
import type {
  CacheSqlConnection,
  CacheSqlDatabase,
} from "../../clientCache/sqliteStorage";
import { createSqliteLocalDataStorage } from "../sqliteStorage";

// Node 22 exposes SQLite at runtime, but Vite's builtin inventory does not
// recognize it. Keep this Node-only fixture outside the bundler's import graph.
export const { DatabaseSync } = createRequire(import.meta.url)(
  "node:sqlite",
) as typeof import("node:sqlite");

/** Real SQL schema/transactions, with the native owner's serialized connection. */
export async function createLocalSqliteFixture(filename = ":memory:") {
  const database = new DatabaseSync(filename);
  const sql: CacheSqlConnection = {
    async run(query, values = []) {
      database.prepare(query).run(...values);
    },
    async all<T>(query: string, values = []) {
      return database.prepare(query).all(...values) as T[];
    },
  };
  let tail: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const result = tail.catch(() => undefined).then(work);
    tail = result;
    return result;
  };
  const driver: CacheSqlDatabase = {
    run: (query, values) => serial(() => sql.run(query, values)),
    all: <T>(
      query: string,
      values?: Parameters<CacheSqlConnection["all"]>[1],
    ) => serial(() => sql.all<T>(query, values)),
    transaction: (work) =>
      serial(async () => {
        database.exec("BEGIN IMMEDIATE");
        try {
          const result = await work(sql);
          database.exec("COMMIT");
          return result;
        } catch (error) {
          database.exec("ROLLBACK");
          throw error;
        }
      }),
  };
  return {
    driver,
    storage: await createSqliteLocalDataStorage(driver),
    close: () => database.close(),
  };
}
