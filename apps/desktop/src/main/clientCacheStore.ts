import { createSqliteCacheStorage } from "@noquitlingo/shared/client-cache";
import { createDesktopCacheDatabase } from "./cacheDatabase";

/** Owns a separate rebuildable database; never opens the local business/profile DB. */
export async function createDesktopClientCacheStore(databasePath: string) {
  return createDesktopCacheDatabase(databasePath, createSqliteCacheStorage);
}

export type DesktopClientCacheStore = Awaited<
  ReturnType<typeof createDesktopClientCacheStore>
>;
