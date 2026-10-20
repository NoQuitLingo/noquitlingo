import {
  createSqliteLocalDataStorage,
  type LocalDataStorage,
} from "@lumoralingo/shared/local-data";
import { openMobileSqlite } from "./mobileSqliteDriver";
import { observeLibraryStorage } from "../features/diagnostics/libraryReadTrace";

let opening: Promise<LocalDataStorage> | undefined;
/** User records belong in documents, never the OS-reclaimable cache directory. */
export function openMobileLocalData(): Promise<LocalDataStorage> {
  if (opening) return opening;
  opening = (async () => {
    const files = await import("expo-file-system/legacy");
    if (!files.documentDirectory) throw new Error("Local data unavailable");
    const root = `${files.documentDirectory}client-data/`;
    const url = new URL(root);
    if (url.protocol !== "file:" || url.hostname || url.search || url.hash)
      throw new Error("Local data unavailable");
    await files.makeDirectoryAsync(root, { intermediates: true });
    const diagnostics = process.env.EXPO_PUBLIC_PREVIEW_DIAGNOSTICS === "true";
    const lease = await openMobileSqlite(
      {
        directory: decodeURIComponent(url.pathname).replace(/\/$/, ""),
        name: "client-data.sqlite",
      },
      diagnostics ? observeLibraryStorage : undefined,
      diagnostics,
    );
    try {
      await lease.database.run("PRAGMA busy_timeout = 5000");
      await lease.database.run("PRAGMA foreign_keys = ON");
      const storage = await createSqliteLocalDataStorage(lease.database);
      // FULL rollback journal also supports older engine versions. Business
      // commits do not inherit the disposable cache's WAL/NORMAL tradeoff.
      await lease.database.run("PRAGMA journal_mode = DELETE");
      await lease.database.run("PRAGMA synchronous = FULL");
      return storage;
    } catch (error) {
      await lease.close().catch(() => undefined);
      throw error;
    }
  })().catch((error) => {
    opening = undefined;
    throw error;
  });
  return opening;
}
